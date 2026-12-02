// Contrôleur de la carte 3D : une seule instance MapLibre partagée par tous les écrans.
import maplibregl, { type GeoJSONSource, type Map as MlMap, type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { api, type Vehicle } from "../api";
import { angleDiff, type LngLat } from "../nav/geometry";
import { buildingLayer, localStyle } from "./localStyle";
import { VehicleLayer } from "./vehicle";

export type StopState = "pending" | "next" | "delivered" | "absent" | "start";

export interface StopMarker {
  key: string;
  lngLat: LngLat;
  label: string;
  state: StopState;
  late?: boolean;
  color?: string; // couleur du livreur (répartition)
  onClick?: () => void;
}

export const driverColor = (userId: number | null | undefined): string => DRIVER_COLORS[(userId ?? 0) % DRIVER_COLORS.length];
export const DRIVER_COLORS = ["#2f8cff", "#b07cff", "#ff8a3d", "#2fd08a", "#ff5fa2", "#ffd23d", "#3dd6e0", "#9aa7b5"];

export interface Pose { lng: number; lat: number; bearing: number }

const MONCTON: LngLat = [-64.7782, 46.0878];
const REMOTE_STYLE: string = import.meta.env.VITE_MAP_STYLE ?? "https://tiles.openfreemap.org/styles/dark";
const EMPTY: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

function line(coords: LngLat[] | null): GeoJSON.FeatureCollection {
  if (!coords || coords.length < 2) return EMPTY;
  return { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: coords } }] };
}

function circle(center: LngLat, radiusM: number, n = 20): number[][] {
  const kx = 1 / (111320 * Math.cos((center[1] * Math.PI) / 180));
  const ky = 1 / 110540;
  const out: number[][] = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    out.push([center[0] + Math.cos(a) * radiusM * kx, center[1] + Math.sin(a) * radiusM * ky]);
  }
  return out;
}

async function fetchJson(url: string, timeoutMs: number): Promise<unknown | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export class MapController {
  map!: MlMap;
  readonly vehicle = new VehicleLayer();
  styleSource: "remote" | "local" = "local";
  private markers = new Map<string, { marker: maplibregl.Marker; el: HTMLElement; state: StopState; label: string }>();
  private stopData = new Map<string, StopMarker>();
  private approach = new Map<string, number>();
  private drawAnim = 0;
  private dashAnim = 0;
  private camBearing = 0;
  private camZoom = 16.5;
  private battery = false;
  private demo = false;

  async init(container: HTMLElement): Promise<void> {
    let style: StyleSpecification | string | null = null;
    if (REMOTE_STYLE && REMOTE_STYLE !== "local") {
      const remote = await fetchJson(REMOTE_STYLE, 3500);
      if (remote) {
        style = remote as StyleSpecification;
        this.styleSource = "remote";
      }
    }
    if (!style) {
      const [network, health] = await Promise.all([api.network().catch(() => EMPTY), api.health().catch(() => null)]);
      this.demo = !!health?.graph?.includes("démo");
      style = localStyle(network, this.demo);
      this.styleSource = "local";
    }

    this.map = new maplibregl.Map({
      container,
      style,
      center: MONCTON,
      zoom: 13.2,
      pitch: 50,
      bearing: -20,
      maxPitch: 72,
      attributionControl: { compact: true, customAttribution: "© OpenStreetMap" },
      canvasContextAttributes: { antialias: true },
    });
    await new Promise<void>((res) => this.map.once("load", () => res()));
    this.addOverlays();
  }

  private addOverlays(): void {
    const m = this.map;
    // Bâtiments 3D extrudés à partir des tuiles vectorielles (schéma OpenMapTiles).
    if (this.styleSource === "remote" && !m.getLayer("buildings-3d")) {
      const style = m.getStyle();
      const src = Object.entries(style.sources).find(([, s]) => s.type === "vector")?.[0];
      if (src) {
        for (const l of style.layers) if (l.type === "fill-extrusion") m.removeLayer(l.id);
        m.addLayer(buildingLayer(src, "render_height", "building") as maplibregl.AddLayerObject);
      }
    }
    const before = m.getLayer("buildings-3d") ? "buildings-3d" : undefined;
    m.addSource("route-done", { type: "geojson", data: EMPTY });
    m.addSource("route", { type: "geojson", data: EMPTY, lineMetrics: true });
    m.addSource("columns", { type: "geojson", data: EMPTY });
    m.addSource("traffic", { type: "geojson", data: EMPTY });
    m.addSource("multi", { type: "geojson", data: EMPTY });

    // Tournées de plusieurs livreurs (répartition), une couleur chacun.
    m.addLayer({
      id: "multi-glow", type: "line", source: "multi",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": ["get", "color"], "line-width": ["interpolate", ["linear"], ["zoom"], 12, 8, 17, 26], "line-blur": 8, "line-opacity": 0.35 },
    }, before);
    m.addLayer({
      id: "multi", type: "line", source: "multi",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": ["get", "color"], "line-width": ["interpolate", ["linear"], ["zoom"], 12, 3, 17, 9] },
    }, before);

    m.addLayer({
      id: "route-done", type: "line", source: "route-done",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#3a4656", "line-width": ["interpolate", ["linear"], ["zoom"], 12, 3, 17, 10], "line-opacity": 0.8 },
    }, before);
    m.addLayer({
      id: "route-glow", type: "line", source: "route",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#2f8cff",
        "line-width": ["interpolate", ["linear"], ["zoom"], 12, 10, 17, 34],
        "line-blur": ["interpolate", ["linear"], ["zoom"], 12, 6, 17, 18],
        "line-opacity": 0.45,
      },
    }, before);
    m.addLayer({
      id: "route-core", type: "line", source: "route",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#2f8cff",
        // Ruban d'environ 12 m de large au niveau de la rue.
        "line-width": ["interpolate", ["exponential", 2], ["zoom"], 12, 3.5, 16, 9, 18, 30, 20, 110],
        "line-gradient": ["interpolate", ["linear"], ["line-progress"], 0, "#6fb2ff", 0.15, "#2f8cff", 1, "#2f8cff"],
      },
    }, before);
    m.addLayer({
      id: "route-arrows", type: "line", source: "route",
      layout: { "line-cap": "butt", "line-join": "round" },
      paint: {
        "line-color": "#e6f1ff",
        "line-width": ["interpolate", ["linear"], ["zoom"], 14, 1.2, 18, 4],
        "line-opacity": 0.55,
        "line-dasharray": [0, 4, 3],
      },
    }, before);
    // Circulation : tronçons teintés orange (dense) ou rouge (bouchon, fermeture).
    m.addLayer({
      id: "traffic", type: "line", source: "traffic",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["match", ["get", "level"], "moderate", "#ffa630", "#ff4d5e"],
        "line-width": ["interpolate", ["linear"], ["zoom"], 12, 3, 17, 10],
        "line-opacity": 0.9,
        "line-dasharray": ["match", ["get", "level"], "closed", ["literal", [1, 1]], ["literal", [1, 0]]],
      },
    }, before);
    // Colonnes de lumière verticales au-dessus des arrêts.
    m.addLayer({
      id: "columns", type: "fill-extrusion", source: "columns",
      paint: {
        "fill-extrusion-color": ["get", "color"],
        "fill-extrusion-height": ["get", "h"],
        "fill-extrusion-opacity": 0.55,
      },
    });
    m.addLayer(this.vehicle as unknown as maplibregl.AddLayerObject);
    this.animateDashes();
  }

  /** Petites flèches animées qui avancent le long de la route. */
  private animateDashes(): void {
    const seq = [
      [0, 4, 3], [0.5, 4, 2.5], [1, 4, 2], [1.5, 4, 1.5], [2, 4, 1], [2.5, 4, 0.5], [3, 4, 0],
      [0, 0.5, 3, 3.5], [0, 1, 3, 3], [0, 1.5, 3, 2.5], [0, 2, 3, 2], [0, 2.5, 3, 1.5], [0, 3, 3, 1], [0, 3.5, 3, 0.5],
    ];
    let step = -1;
    const tick = (ts: number) => {
      const s = Math.floor(ts / 70) % seq.length;
      if (s !== step && this.map.getLayer("route-arrows") && !this.battery) {
        this.map.setPaintProperty("route-arrows", "line-dasharray", seq[s]);
        step = s;
      }
      this.dashAnim = requestAnimationFrame(tick);
    };
    this.dashAnim = requestAnimationFrame(tick);
  }

  isDemo(): boolean { return this.demo; }

  setVehicleKind(kind: Vehicle): void { this.vehicle.setKind(kind); }

  setBattery(on: boolean): void {
    this.battery = on;
    if (!this.map) return;
    for (const id of ["buildings-3d", "columns"]) if (this.map.getLayer(id)) this.map.setLayoutProperty(id, "visibility", on ? "none" : "visible");
    if (this.map.getLayer("route-glow")) this.map.setLayoutProperty("route-glow", "visibility", on ? "none" : "visible");
    if (on) this.map.easeTo({ pitch: 0, duration: 400 });
  }

  // ------------------------------------------------------------ arrêts
  setStops(stops: StopMarker[]): void {
    const keep = new Set(stops.map((s) => s.key));
    for (const [k, v] of this.markers) if (!keep.has(k)) { v.marker.remove(); this.markers.delete(k); this.stopData.delete(k); }
    for (const s of stops) {
      this.stopData.set(s.key, s);
      let entry = this.markers.get(s.key);
      if (!entry) {
        const el = document.createElement("div");
        el.className = "pin";
        el.addEventListener("click", (e) => { e.stopPropagation(); this.stopData.get(s.key)?.onClick?.(); });
        const marker = new maplibregl.Marker({ element: el, anchor: "bottom" }).setLngLat(s.lngLat).addTo(this.map);
        entry = { marker, el, state: s.state, label: s.label };
        this.markers.set(s.key, entry);
      }
      entry.marker.setLngLat(s.lngLat);
      entry.el.dataset.state = s.state;
      entry.el.dataset.late = s.late ? "1" : "";
      if (s.color && (s.state === "pending" || s.state === "next")) entry.el.style.setProperty("--c", s.color);
      else entry.el.style.removeProperty("--c");
      entry.el.innerHTML = `<div class="pin-head"><span>${s.label}</span></div><div class="pin-stem"></div>`;
      entry.state = s.state;
    }
    this.updateColumns();
  }

  /** 0 = loin, 1 = sur place : l'épingle grossit et pulse dans les 200 derniers mètres. */
  setApproach(key: string | null, closeness: number): void {
    this.approach.clear();
    if (key) this.approach.set(key, closeness);
    for (const [k, v] of this.markers) {
      const c = this.approach.get(k) ?? 0;
      v.el.style.setProperty("--grow", String(1 + c * 0.6));
      v.el.classList.toggle("approach", c > 0);
    }
    this.updateColumns();
  }

  private updateColumns(): void {
    const src = this.map?.getSource("columns") as GeoJSONSource | undefined;
    if (!src) return;
    const colors: Record<StopState, string> = { pending: "#3dd6e0", next: "#3dd6e0", delivered: "#2fd08a", absent: "#ff4d5e", start: "#f2f5f8" };
    const feats: GeoJSON.Feature[] = [];
    for (const s of this.stopData.values()) {
      if (s.state === "delivered" || s.state === "start") continue;
      const c = this.approach.get(s.key) ?? 0;
      const base = s.state === "next" ? 70 : 35;
      feats.push({
        type: "Feature",
        properties: { h: base + c * 90, color: colors[s.state] },
        geometry: { type: "Polygon", coordinates: [circle(s.lngLat, s.state === "next" ? 3.2 : 2.4)] },
      });
    }
    src.setData({ type: "FeatureCollection", features: feats });
  }

  // ------------------------------------------------------------- route
  setRoute(ahead: LngLat[] | null, done: LngLat[] | null = null): void {
    cancelAnimationFrame(this.drawAnim);
    (this.map.getSource("route") as GeoJSONSource)?.setData(line(ahead));
    (this.map.getSource("route-done") as GeoJSONSource)?.setData(line(done));
  }

  /** La route se dessine d'un arrêt à l'autre (1,5 s). */
  drawRoute(coords: LngLat[], ms = 1500): Promise<void> {
    cancelAnimationFrame(this.drawAnim);
    (this.map.getSource("route-done") as GeoJSONSource)?.setData(EMPTY);
    return new Promise((resolve) => {
      const t0 = performance.now();
      const tick = (now: number) => {
        const p = Math.min(1, (now - t0) / ms);
        const eased = 1 - Math.pow(1 - p, 3);
        const n = Math.max(2, Math.ceil(coords.length * eased));
        (this.map.getSource("route") as GeoJSONSource)?.setData(line(coords.slice(0, n)));
        if (p < 1) this.drawAnim = requestAnimationFrame(tick);
        else resolve();
      };
      this.drawAnim = requestAnimationFrame(tick);
    });
  }

  /** Ancienne route qui s'estompe, nouvelle qui s'allume (0,8 s). */
  async crossfadeRoute(coords: LngLat[]): Promise<void> {
    const m = this.map;
    const fade = (from: number, to: number, ms: number) =>
      new Promise<void>((res) => {
        const t0 = performance.now();
        const tick = (now: number) => {
          const p = Math.min(1, (now - t0) / ms);
          const o = from + (to - from) * p;
          m.setPaintProperty("route-core", "line-opacity", o);
          m.setPaintProperty("route-glow", "line-opacity", 0.45 * o);
          if (p < 1) requestAnimationFrame(tick);
          else res();
        };
        requestAnimationFrame(tick);
      });
    await fade(1, 0, 400);
    this.setRoute(coords);
    await fade(0, 1, 400);
  }

  setTraffic(fc: GeoJSON.FeatureCollection | null): void {
    (this.map?.getSource("traffic") as GeoJSONSource | undefined)?.setData(fc ?? EMPTY);
  }

  setMultiRoutes(routes: { coords: LngLat[]; color: string }[]): void {
    (this.map?.getSource("multi") as GeoJSONSource | undefined)?.setData({
      type: "FeatureCollection",
      features: routes.filter((r) => r.coords.length > 1).map((r) => ({
        type: "Feature", properties: { color: r.color }, geometry: { type: "LineString", coordinates: r.coords },
      })),
    });
  }

  // ------------------------------------------------------------ caméra
  fit(points: LngLat[], opts: { pitch?: number; bottom?: number; duration?: number } = {}): void {
    if (!points.length) return;
    const b = new maplibregl.LngLatBounds(points[0], points[0]);
    for (const p of points) b.extend(p);
    const narrow = this.map.getContainer().clientWidth < 900;
    this.map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
    this.map.fitBounds(b, {
      padding: {
        top: 90,
        left: narrow ? 40 : 470,
        right: 40,
        bottom: narrow ? (opts.bottom ?? 320) : 60,
      },
      pitch: this.battery ? 0 : opts.pitch ?? 35,
      bearing: 0,
      duration: opts.duration ?? 1200,
      maxZoom: 16,
    });
  }

  setVehicle(pose: Pose | null): void {
    this.vehicle.setPose(pose);
  }

  /** La caméra descend derrière le véhicule (1,2 s). */
  enterNavigation(pose: Pose): Promise<void> {
    const h = this.map.getContainer().clientHeight;
    this.camBearing = pose.bearing;
    this.camZoom = 17;
    this.vehicle.setScaleBoost(5);
    return new Promise((res) => {
      this.map.easeTo({
        center: [pose.lng, pose.lat],
        bearing: pose.bearing,
        pitch: this.battery ? 0 : 60,
        zoom: 17,
        padding: { top: h * 0.42, bottom: 0, left: 0, right: 0 },
        duration: 1200,
        easing: (t) => 1 - Math.pow(1 - t, 3),
      });
      this.map.once("moveend", () => res());
    });
  }

  /**
   * Suit le véhicule : vue 3e personne inclinée à 60°, cap légèrement en retard,
   * zoom plus serré en ville et dans les virages, plus large sur les grands axes.
   */
  follow(pose: Pose, speedMps: number, nextTurnM: number, dt: number): void {
    const k = 1 - Math.exp(-dt * 2.2);
    this.camBearing = (this.camBearing + angleDiff(this.camBearing, pose.bearing) * k + 360) % 360;
    let target = speedMps > 17 ? 15.6 : speedMps > 12 ? 16.3 : 17;
    if (nextTurnM < 160) target += 0.35;
    this.camZoom += (target - this.camZoom) * (1 - Math.exp(-dt * 0.8));
    this.vehicle.setScaleBoost(Math.pow(2, Math.max(0, 17.2 - this.camZoom)) * 5);
    this.map.jumpTo({
      center: [pose.lng, pose.lat],
      bearing: this.camBearing,
      zoom: this.camZoom,
      pitch: this.battery ? 0 : 60,
    });
  }

  leaveNavigation(): void {
    this.map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
    this.vehicle.setPose(null);
    this.vehicle.setScaleBoost(1);
  }

  setNight(night: boolean): void {
    this.vehicle.setNight(night);
  }

  destroy(): void {
    cancelAnimationFrame(this.dashAnim);
    cancelAnimationFrame(this.drawAnim);
    this.map?.remove();
  }
}
