// Aides sur les tournées (ordre de passage, épingles), comme dans l'application web.
import type { LngLat } from "@shared/nav/geometry";
import type { Delivery, Tour } from "./api";
import type { Pin } from "./components/MapScene";

export function ordered(tour: Tour): Delivery[] {
  const ids = tour.plan?.delivery_ids ?? [];
  const byId = new Map(tour.deliveries.map((d) => [d.id, d]));
  if (ids.length) {
    const inPlan = new Set(ids);
    const done = tour.deliveries.filter((d) => !inPlan.has(d.id)).sort((a, b) => (a.optimized_rank ?? 1e9) - (b.optimized_rank ?? 1e9));
    return [...done, ...ids.map((id) => byId.get(id)!).filter(Boolean)];
  }
  return [...tour.deliveries].sort((a, b) => (a.optimized_rank ?? 1e9) - (b.optimized_rank ?? 1e9));
}

export function pins(tour: Tour, nextId?: number | null): Pin[] {
  const out: Pin[] = [{ key: "start", lngLat: [tour.start.lon, tour.start.lat], label: "D", state: "start" }];
  ordered(tour).forEach((d, i) =>
    out.push({
      key: `d${d.id}`,
      lngLat: [d.lon, d.lat],
      label: d.status === "delivered" ? "✓" : d.status === "pending" ? String(i + 1) : "!",
      state: d.status === "delivered" ? "delivered" : d.status !== "pending" ? "absent" : d.id === nextId ? "next" : "pending",
    }),
  );
  return out;
}

export function fullRoute(tour: Tour): LngLat[] {
  return (tour.plan?.legs ?? []).flatMap((l) => l.geometry as LngLat[]);
}

export function allPoints(tour: Tour): LngLat[] {
  return [[tour.start.lon, tour.start.lat], ...tour.deliveries.map((d) => [d.lon, d.lat] as LngLat)];
}
