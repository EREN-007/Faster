// Style de carte sombre « console de bord », construit à partir du réseau routier
// servi par notre API. Fonctionne entièrement hors ligne (pas de tuiles externes).
// Types de la spécification de style : partagés avec l'application mobile (MapLibre React Native).
import type { FillExtrusionLayerSpecification, StyleSpecification } from "@maplibre/maplibre-gl-style-spec";

type FC = GeoJSON.FeatureCollection;
type Line = GeoJSON.Feature<GeoJSON.LineString>;

const DOWNTOWN: [number, number] = [-64.778, 46.088];

function hash(n: number): number {
  const x = Math.sin(n * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * Bâtiments procéduraux le long des rues (quand aucune donnée de bâtiment n'est
 * disponible) : volumes gris doux, plus hauts au centre-ville.
 */
export function proceduralBuildings(network: FC, max = 30000): FC {
  const out: GeoJSON.Feature[] = [];
  const kx = (lat: number) => 1 / (111320 * Math.cos((lat * Math.PI) / 180));
  const ky = 1 / 110540;
  let seed = 1;
  for (const f of network.features as Line[]) {
    const hw = f.properties?.highway as string;
    if (!["residential", "secondary", "tertiary", "primary", "unclassified", "living_street"].includes(hw)) continue;
    const pts = f.geometry.coordinates;
    for (let i = 0; i < pts.length - 1; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[i + 1];
      const lat = (y1 + y2) / 2;
      const dx = (x2 - x1) / kx(lat);
      const dy = (y2 - y1) / ky;
      const L = Math.hypot(dx, dy);
      if (L < 60) continue;
      const ux = dx / L, uy = dy / L;      // direction de la rue (mètres)
      const nx = -uy, ny = ux;             // normale
      const spacing = hw === "residential" ? 34 : 46;
      for (let s = 28; s < L - 28; s += spacing) {
        for (const side of [-1, 1]) {
          seed++;
          if (hash(seed) < 0.18) continue; // terrains vagues
          const w = 9 + hash(seed + 0.3) * 8;      // largeur le long de la rue
          const d = 8 + hash(seed + 0.7) * 9;      // profondeur
          const off = 14 + hash(seed + 0.9) * 4;   // recul par rapport à l'axe
          const cx = s * ux + side * (off + d / 2) * nx;
          const cy = s * uy + side * (off + d / 2) * ny;
          const corners = [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2], [-w / 2, -d / 2]].map(([a, b]) => {
            const mx = cx + a * ux + b * nx;
            const my = cy + a * uy + b * ny;
            return [x1 + mx * kx(lat), y1 + my * ky];
          });
          const distCenter = Math.hypot((x1 - DOWNTOWN[0]) / kx(lat), (y1 - DOWNTOWN[1]) / ky);
          const dense = Math.max(0, 1 - distCenter / 1800);
          const height = 5 + hash(seed + 0.5) * 7 + dense * dense * (12 + hash(seed + 0.11) * 45);
          out.push({ type: "Feature", properties: { h: Math.round(height) }, geometry: { type: "Polygon", coordinates: [corners] } });
          if (out.length >= max) return { type: "FeatureCollection", features: out };
        }
      }
    }
  }
  return { type: "FeatureCollection", features: out };
}

/** Rivière Petitcodiac approximative (graphe de démonstration). */
export function demoRiver(): FC {
  const north: [number, number][] = [[-64.90, 46.0792], [-64.80, 46.0790], [-64.76, 46.0785], [-64.745, 46.0770], [-64.735, 46.06], [-64.72, 46.03]];
  const south: [number, number][] = [[-64.70, 46.03], [-64.722, 46.06], [-64.738, 46.0745], [-64.76, 46.0760], [-64.80, 46.0762], [-64.90, 46.0765]];
  return {
    type: "FeatureCollection",
    features: [{ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [[...north, ...south, north[0]]] } }],
  };
}

export function localStyle(network: FC, withRiver: boolean): StyleSpecification {
  return {
    version: 8,
    name: "Console de bord",
    sources: {
      roads: { type: "geojson", data: network },
      buildings: { type: "geojson", data: proceduralBuildings(network) },
      water: { type: "geojson", data: withRiver ? demoRiver() : { type: "FeatureCollection", features: [] } },
    },
    layers: [
      { id: "bg", type: "background", paint: { "background-color": "#0b0f14" } },
      { id: "water", type: "fill", source: "water", paint: { "fill-color": "#0f2236" } },
      {
        id: "roads-casing", type: "line", source: "roads",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#1a222d",
          "line-width": ["interpolate", ["exponential", 1.6], ["zoom"], 11, 1.5, 16, 14, 19, 46],
        },
      },
      {
        id: "roads", type: "line", source: "roads",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": ["match", ["get", "highway"], ["motorway", "trunk", "primary"], "#2b3542", "#232c37"],
          "line-width": [
            "interpolate", ["exponential", 1.6], ["zoom"],
            11, ["match", ["get", "highway"], ["motorway", "trunk", "primary"], 1.6, 0.6],
            16, ["match", ["get", "highway"], ["motorway", "trunk", "primary"], 12, 8],
            19, ["match", ["get", "highway"], ["motorway", "trunk", "primary"], 40, 28],
          ],
        },
      },
      buildingLayer("buildings", "h"),
    ],
  };
}

export function buildingLayer(source: string, heightProp: string, sourceLayer?: string): FillExtrusionLayerSpecification {
  return {
    id: "buildings-3d",
    type: "fill-extrusion" as const,
    source,
    ...(sourceLayer ? { "source-layer": sourceLayer } : {}),
    minzoom: 13,
    paint: {
      "fill-extrusion-color": ["interpolate", ["linear"], ["coalesce", ["get", heightProp], 8], 0, "#1d2530", 40, "#2a3442"],
      "fill-extrusion-height": ["coalesce", ["get", heightProp], 8],
      "fill-extrusion-base": 0,
      "fill-extrusion-opacity": 0.92,
      "fill-extrusion-vertical-gradient": true,
    },
  } as FillExtrusionLayerSpecification;
}
