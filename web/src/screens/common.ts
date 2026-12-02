import type { Delivery, Tour } from "../api";
import type { StopMarker } from "../map/controller";
import type { LngLat } from "../nav/geometry";

export function ordered(tour: Tour): Delivery[] {
  const plan = tour.plan;
  const byId = new Map(tour.deliveries.map((d) => [d.id, d]));
  if (plan?.delivery_ids?.length) {
    // Livraisons terminées (dans l'ordre de passage), puis celles du plan courant.
    const inPlan = new Set(plan.delivery_ids);
    const done = tour.deliveries
      .filter((d) => !inPlan.has(d.id))
      .sort((a, b) => (a.optimized_rank ?? 1e9) - (b.optimized_rank ?? 1e9));
    return [...done, ...plan.delivery_ids.map((id) => byId.get(id)!).filter(Boolean)];
  }
  return [...tour.deliveries].sort((a, b) => (a.optimized_rank ?? 1e9) - (b.optimized_rank ?? 1e9));
}

export function rankOf(tour: Tour, d: Delivery): number {
  return ordered(tour).indexOf(d) + 1;
}

export function markers(tour: Tour, opts: { nextId?: number; onClick?: (d: Delivery) => void } = {}): StopMarker[] {
  const lateIds = new Set<number>();
  tour.plan?.stops.forEach((s, i) => { if (s.late) lateIds.add(tour.plan!.delivery_ids[i]); });
  const list = ordered(tour);
  const out: StopMarker[] = [
    { key: "start", lngLat: [tour.start.lon, tour.start.lat], label: "D", state: "start" },
  ];
  list.forEach((d, i) => {
    out.push({
      key: `d${d.id}`,
      lngLat: [d.lon, d.lat],
      label: d.status === "delivered" ? "✓" : d.status === "absent" ? "!" : String(i + 1),
      state: d.status === "delivered" ? "delivered" : d.status === "absent" || d.status === "skipped" ? "absent" : d.id === opts.nextId ? "next" : "pending",
      late: lateIds.has(d.id),
      onClick: opts.onClick ? () => opts.onClick!(d) : undefined,
    });
  });
  return out;
}

export function fullRoute(tour: Tour): LngLat[] {
  const out: LngLat[] = [];
  for (const leg of tour.plan?.legs ?? []) out.push(...(leg.geometry as LngLat[]));
  return out;
}

export function allPoints(tour: Tour): LngLat[] {
  return [[tour.start.lon, tour.start.lat], ...tour.deliveries.map((d) => [d.lon, d.lat] as LngLat)];
}

export function vibrate(pattern: number | number[]): void {
  try { navigator.vibrate?.(pattern); } catch { /* non pris en charge */ }
}
