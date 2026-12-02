// Carte 3D native (MapLibre React Native) : même rendu que l'application web.
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  Camera, GeoJSONSource, Layer, Map, Marker, type CameraRef, type LayerProps, type LngLatBounds, type StyleSpecification,
} from "@maplibre/maplibre-react-native";
import { buildingLayer, localStyle } from "@shared/map/localStyle";
import type { LngLat } from "@shared/nav/geometry";
import { api } from "../api";
import { MAP_STYLE } from "../config";
import { C } from "../theme";

export interface Pin { key: string; lngLat: LngLat; label: string; state: "pending" | "next" | "delivered" | "absent" | "start" }
export interface Pose { lng: number; lat: number; bearing: number }

export interface MapSceneRef {
  follow(pose: Pose, zoom: number, pitch: number): void;
  fit(points: LngLat[], bottomPadding?: number): void;
  overview(center: LngLat, zoom: number): void;
}

const EMPTY: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };
const line = (c: LngLat[] | null | undefined): GeoJSON.FeatureCollection =>
  c && c.length > 1 ? { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: c } }] } : EMPTY;

/** Rectangle orienté (mètres) autour d'un point : sert à extruder le véhicule en 3D. */
function box(p: Pose, along: number, across: number, offset = 0): number[][] {
  const kx = 1 / (111320 * Math.cos((p.lat * Math.PI) / 180));
  const ky = 1 / 110540;
  const b = (p.bearing * Math.PI) / 180;
  const ux = Math.sin(b), uy = Math.cos(b); // avant
  const nx = Math.cos(b), ny = -Math.sin(b); // droite
  const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([a, c]) => {
    const fx = (a * along) / 2 + offset, sx = (c * across) / 2;
    return [p.lng + (fx * ux + sx * nx) * kx, p.lat + (fx * uy + sx * ny) * ky];
  });
  return pts;
}

function circle(p: Pose, r: number, n = 24): number[][] {
  const kx = 1 / (111320 * Math.cos((p.lat * Math.PI) / 180));
  const ky = 1 / 110540;
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    return [p.lng + Math.cos(a) * r * kx, p.lat + Math.sin(a) * r * ky];
  });
}

function vehicleShape(p: Pose | null, scale: number): GeoJSON.FeatureCollection {
  if (!p) return EMPTY;
  const s = scale;
  const f = (coords: number[][], base: number, h: number, color: string, kind: string): GeoJSON.Feature => ({
    type: "Feature", properties: { base, h, color, kind }, geometry: { type: "Polygon", coordinates: [coords] },
  });
  return {
    type: "FeatureCollection",
    features: [
      f(circle(p, 4.5 * s), 0, 0, C.route, "halo"),
      f(box(p, 4.7 * s, 1.9 * s), 0.3 * s, 1.1 * s, "#E9EEF4", "body"),
      f(box(p, 2.4 * s, 1.6 * s, -0.2 * s), 1.1 * s, 1.75 * s, "#0D1520", "cabin"),
      f(box(p, 0.3 * s, 1.5 * s, 2.3 * s), 0.6 * s, 0.85 * s, "#FFFFFF", "lights"),
    ],
  };
}

export const MapScene = forwardRef<MapSceneRef, {
  routeAhead?: LngLat[] | null;
  routeDone?: LngLat[] | null;
  traffic?: GeoJSON.FeatureCollection | null;
  pins?: Pin[];
  vehicle?: Pose | null;
  vehicleScale?: number;
  battery?: boolean;
  onPinPress?: (key: string) => void;
}>(function MapScene({ routeAhead, routeDone, traffic, pins = [], vehicle, vehicleScale = 2, battery, onPinPress }, ref) {
  const camera = useRef<CameraRef>(null);
  const [style, setStyle] = useState<string | StyleSpecification | null>(null);
  const [remote, setRemote] = useState(false);

  // Style sombre distant si joignable, sinon rendu local construit depuis le graphe de l'API.
  useEffect(() => {
    let alive = true;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    fetch(MAP_STYLE, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((s) => { if (alive) { setStyle(s); setRemote(true); } })
      .catch(async () => {
        const net = await api.network().catch(() => EMPTY);
        if (alive) setStyle(localStyle(net, true) as unknown as StyleSpecification); // même spécification, autre copie du paquet
      })
      .finally(() => clearTimeout(timer));
    return () => { alive = false; ctrl.abort(); };
  }, []);

  useImperativeHandle(ref, () => ({
    follow(p, zoom, pitch) {
      camera.current?.easeTo({ center: [p.lng, p.lat], bearing: p.bearing, zoom, pitch: battery ? 0 : pitch,
        padding: { top: 260, bottom: 0, left: 0, right: 0 }, duration: 220, easing: "linear" });
    },
    fit(points, bottom = 340) {
      if (!points.length) return;
      const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
      const bounds: LngLatBounds = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      camera.current?.fitBounds(bounds, { padding: { top: 90, bottom, left: 40, right: 40 }, pitch: battery ? 0 : 35, bearing: 0, duration: 1000 });
    },
    overview(center, zoom) {
      camera.current?.flyTo({ center, zoom, pitch: battery ? 0 : 55, bearing: -25, duration: 1500 });
    },
  }), [battery]);

  const car = useMemo(() => vehicleShape(vehicle ?? null, vehicleScale), [vehicle, vehicleScale]);

  if (!style) return <View style={[StyleSheet.absoluteFill, { backgroundColor: C.bg }]} />;

  return (
    <Map style={StyleSheet.absoluteFill} mapStyle={style} logo={false} compass={false} attribution attributionPosition={{ bottom: 4, right: 4 }}>
      <Camera ref={camera} initialViewState={{ center: [-64.7782, 46.0878], zoom: 13.5, pitch: 50, bearing: -20 }} />
      {remote && !battery && <Layer {...(buildingLayer("openmaptiles", "render_height", "building") as unknown as LayerProps)} id="buildings-3d-remote" />}

      <GeoJSONSource id="traffic" data={traffic ?? EMPTY}>
        <Layer id="traffic" type="line" layout={{ "line-cap": "round", "line-join": "round" }}
          paint={{ "line-color": ["match", ["get", "level"], "moderate", C.warn, C.err], "line-width": ["interpolate", ["linear"], ["zoom"], 12, 3, 17, 10] }} />
      </GeoJSONSource>
      <GeoJSONSource id="route-done" data={line(routeDone)}>
        <Layer id="route-done" type="line" layout={{ "line-cap": "round", "line-join": "round" }}
          paint={{ "line-color": C.routeDone, "line-width": ["interpolate", ["linear"], ["zoom"], 12, 3, 17, 10] }} />
      </GeoJSONSource>
      <GeoJSONSource id="route" data={line(routeAhead)}>
        {!battery && <Layer id="route-glow" type="line" layout={{ "line-cap": "round", "line-join": "round" }}
          paint={{ "line-color": C.route, "line-width": ["interpolate", ["linear"], ["zoom"], 12, 10, 17, 34], "line-blur": 14, "line-opacity": 0.45 }} />}
        <Layer id="route-core" type="line" layout={{ "line-cap": "round", "line-join": "round" }}
          paint={{ "line-color": C.route, "line-width": ["interpolate", ["exponential", 2], ["zoom"], 12, 3.5, 16, 9, 18, 30, 20, 110] }} />
      </GeoJSONSource>
      <GeoJSONSource id="vehicle" data={car}>
        <Layer id="vehicle-halo" type="fill" filter={["==", ["get", "kind"], "halo"]} paint={{ "fill-color": C.route, "fill-opacity": 0.35 }} />
        <Layer id="vehicle-3d" type="fill-extrusion" filter={["!=", ["get", "kind"], "halo"]}
          paint={{ "fill-extrusion-color": ["get", "color"], "fill-extrusion-base": ["get", "base"], "fill-extrusion-height": ["get", "h"], "fill-extrusion-opacity": 1 }} />
      </GeoJSONSource>

      {pins.map((p) => (
        <Marker key={p.key} id={p.key} lngLat={p.lngLat} anchor="bottom" onPress={() => onPinPress?.(p.key)}>
          <View style={{ alignItems: "center" }}>
            <View style={[styles.pin, { backgroundColor: pinColor(p.state), width: p.state === "next" ? 36 : 30, height: p.state === "next" ? 36 : 30 }]}>
              <Text style={[styles.pinText, { color: p.state === "absent" || p.state === "start" ? (p.state === "start" ? C.bg : "#fff") : "#032A2D" }]}>{p.label}</Text>
            </View>
            <View style={[styles.stem, { backgroundColor: pinColor(p.state) }]} />
          </View>
        </Marker>
      ))}
    </Map>
  );
});

function pinColor(s: Pin["state"]): string {
  return s === "delivered" ? C.ok : s === "absent" ? C.err : s === "start" ? C.text : C.stop;
}

const styles = StyleSheet.create({
  pin: { borderRadius: 18, alignItems: "center", justifyContent: "center", borderWidth: 3, borderColor: "rgba(11,15,20,0.85)" },
  pinText: { fontWeight: "800", fontSize: 14, fontVariant: ["tabular-nums"] },
  stem: { width: 3, height: 10, borderBottomLeftRadius: 2, borderBottomRightRadius: 2 },
});
