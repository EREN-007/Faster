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
  traffic_version?: number;
}

export interface Tour {
  id: number;
  user_id: number | null;
  driver_name: string | null;
  dispatch_id: number | null;
  track_token: string | null;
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

export interface User {
  id: number;
  name: string;
  email: string;
  role: "driver" | "dispatcher";
  vehicle: Vehicle;
  phone: string;
  lang: "fr" | "en";
  has_push: boolean;
}

export interface TrafficInfo extends GeoJSON.FeatureCollection {
  version: number;
  updated_at: string | null;
  source: string;
  error: string | null;
  incidents: { id: string; level: string; coords: [number, number][]; description: string; source: string; expires_at: string | null }[];
}

export interface Dispatch { id: number; name: string; created_at: string; method: string; makespan_s: number | null; tours: Tour[] }

// ---------------------------------------------------------------- session
const TOKEN_KEY = "tournee.token";
let token: string | null = null;
try { token = localStorage.getItem(TOKEN_KEY); } catch { /* stockage indisponible */ }
let onUnauthorized: () => void = () => undefined;

export const auth = {
  get token() { return token; },
  set(t: string | null) {
    token = t;
    try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
  },
  onUnauthorized(cb: () => void) { onUnauthorized = cb; },
};

// Adresse de l'API. Vide = même domaine que la page (API et web servis ensemble).
// Sur Vercel, l'API est hébergée ailleurs (ex. Fly.io) : VITE_API_URL=https://mon-api.fly.dev
export const API_URL: string = (import.meta.env.VITE_API_URL ?? "").replace(/\/+$/, "");

/** Base des WebSockets : ws(s)://hôte de l'API, ou de la page si l'API est sur le même domaine. */
function wsBase(): string {
  if (API_URL) return API_URL.replace(/^http/, "ws");
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`;
}

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API_URL + url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  if (res.status === 401 && token && !url.startsWith("/api/auth/login")) {
    auth.set(null);
    onUnauthorized();
  }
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
  register: (b: { name: string; email: string; password: string; role?: string; phone?: string }) =>
    req<{ token: string; user: User }>("POST", "/api/auth/register", b),
  login: (email: string, password: string) => req<{ token: string; user: User }>("POST", "/api/auth/login", { email, password }),
  me: () => req<User>("GET", "/api/auth/me"),
  updateMe: (p: Partial<Pick<User, "name" | "vehicle" | "phone" | "lang">> & { push_token?: string }) => req<User>("PATCH", "/api/auth/me", p),
  users: (role?: string) => req<User[]>("GET", `/api/users${role ? `?role=${role}` : ""}`),
  traffic: () => req<TrafficInfo>("GET", "/api/traffic"),
  reportTraffic: (r: { lat: number; lon: number; level: "moderate" | "heavy" | "closed"; radius_m?: number; minutes?: number; description?: string }) =>
    req<unknown>("POST", "/api/traffic/reports", r),
  deleteReport: (id: string) => req<void>("DELETE", `/api/traffic/reports/${id}`),
  dispatch: (b: { name: string; start: Point; deliveries: DeliveryInput[]; driver_ids: number[]; return_to_start: boolean; vehicle: Vehicle; winter: Winter; start_time: string }) =>
    req<Dispatch>("POST", "/api/dispatch", b),
  getDispatch: (id: number) => req<Dispatch>("GET", `/api/dispatch/${id}`),
  track: (id: number, t: string) => req<Tour>("GET", `/api/track/${id}?t=${encodeURIComponent(t)}`),
  health: () => req<Health>("GET", "/api/health"),
  geocode: (q: string) => req<Suggestion[]>("GET", `/api/geocode?q=${encodeURIComponent(q)}`),
  network: () => req<GeoJSON.FeatureCollection>("GET", "/api/network"),
  tours: (q = "") => req<Tour[]>("GET", `/api/tours${q}`),
  tour: (id: number) => req<Tour>("GET", `/api/tours/${id}`),
  createTour: (t: { name: string; start: Point; deliveries: DeliveryInput[]; return_to_start: boolean; vehicle: Vehicle; driver_id?: number }) =>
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

export function socketUrl(tourId: number, trackToken?: string): string {
  const q = trackToken ? `t=${encodeURIComponent(trackToken)}` : `token=${encodeURIComponent(token ?? "")}`;
  return `${wsBase()}/ws/tours/${tourId}?${q}`;
}

export function boardSocketUrl(): string {
  return `${wsBase()}/ws/board?token=${encodeURIComponent(token ?? "")}`;
}
