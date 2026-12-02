// Client de l'API (backend FastAPI).

export type Vehicle = "car" | "van" | "bike" | "foot";
export type Winter = "none" | "snow" | "ice";
export type DeliveryStatus = "pending" | "delivered" | "absent" | "skipped";

export interface Point { lat: number; lon: number; label: string }

export interface DeliveryInput {
  address: string;
  lat: number;
  lon: number;
  customer_name: string;
  phone: string;
  note: string;
  window_start: string | null;
  window_end: string | null;
  priority: number;
  service_s: number;
}

export interface Delivery extends DeliveryInput {
  id: number;
  optimized_rank: number | null;
  eta: string | null;
  status: DeliveryStatus;
  proof: Record<string, string> | null;
  completed_at: string | null;
}

export interface Step {
  type: "depart" | "turn" | "continue" | "arrive";
  modifier: string;
  street: string;
  distance: number;
  duration: number;
  location: [number, number];
  bearing_after: number;
  instruction_fr: string;
  instruction_en: string;
  speed_limit: number;
}

export interface Leg {
  duration: number;
  distance: number;
  geometry: [number, number][];
  steps: Step[];
}

export interface Plan {
  engine: string;
  method: string;
  order: number[];
  delivery_ids: number[];
  stops: { input_index: number; rank: number; eta: string; arrival_offset_s: number; late: boolean }[];
  legs: Leg[];
  summary: { drive_time_s: number; total_time_s: number; distance_m: number; lateness_s: number; end_time: string };
  baseline: { drive_time_s: number; total_time_s: number; distance_m: number };
  savings: { time_s: number; distance_m: number };
  timings_ms: { matrix: number; solve: number; geometry: number; total: number };
  start_time: string;
  rerouted_from?: { lat: number; lon: number };
}

export interface Tour {
  id: number;
  name: string;
  created_at: string;
  start: Point;
  return_to_start: boolean;
  vehicle: Vehicle;
  status: "draft" | "planned" | "active" | "done";
  total_distance_m: number | null;
  total_duration_s: number | null;
  started_at: string | null;
  finished_at: string | null;
  deliveries: Delivery[];
  plan: Plan | null;
}

export interface Suggestion { label: string; lat: number; lon: number; source: string }

export interface Health { status: string; engine: string; graph: string | null; nodes: number; edges: number; bbox: [number, number, number, number] | null }

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let msg = `${res.status}`;
    try {
      const j = await res.json();
      msg = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail);
    } catch { /* corps non JSON */ }
    throw new Error(msg);
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

export const api = {
  health: () => req<Health>("GET", "/api/health"),
  geocode: (q: string) => req<Suggestion[]>("GET", `/api/geocode?q=${encodeURIComponent(q)}`),
  network: () => req<GeoJSON.FeatureCollection>("GET", "/api/network"),
  tours: () => req<Tour[]>("GET", "/api/tours"),
  tour: (id: number) => req<Tour>("GET", `/api/tours/${id}`),
  createTour: (t: { name: string; start: Point; deliveries: DeliveryInput[]; return_to_start: boolean; vehicle: Vehicle }) =>
    req<Tour>("POST", "/api/tours", t),
  deleteTour: (id: number) => req<void>("DELETE", `/api/tours/${id}`),
  optimize: (id: number, o: { winter: Winter; start_time?: string }) => req<Tour>("POST", `/api/tours/${id}/optimize`, o),
  reroute: (id: number, lat: number, lon: number, winter: Winter) =>
    req<Tour>("POST", `/api/tours/${id}/reroute`, { lat, lon, winter }),
  start: (id: number) => req<Tour>("POST", `/api/tours/${id}/start`),
  finish: (id: number) => req<Tour>("POST", `/api/tours/${id}/finish`),
  updateDelivery: (id: number, status: DeliveryStatus, proof?: { photo?: string; signature?: string; code?: string }) =>
    req<Delivery>("PATCH", `/api/deliveries/${id}`, { status, proof }),
};

export function socketUrl(tourId: number): string {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${location.host}/ws/tours/${tourId}`;
}
