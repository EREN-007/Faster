// Client de l'API (mêmes points d'entrée que l'application web).
import * as SecureStore from "expo-secure-store";
import { server } from "./config";
import type {
  Delivery, DeliveryInput, DeliveryStatus, Point, Suggestion, Tour, TrafficInfo, User, Vehicle, Winter,
} from "@shared/api";

export type { Delivery, DeliveryInput, DeliveryStatus, Point, Suggestion, Tour, TrafficInfo, User, Vehicle, Winter };

const TOKEN_KEY = "tournee.token";
let token: string | null = null;
let onUnauthorized: () => void = () => undefined;

export const session = {
  async load(): Promise<string | null> {
    token = await SecureStore.getItemAsync(TOKEN_KEY);
    return token;
  },
  async set(t: string | null): Promise<void> {
    token = t;
    if (t) await SecureStore.setItemAsync(TOKEN_KEY, t);
    else await SecureStore.deleteItemAsync(TOKEN_KEY);
  },
  get token() { return token; },
  onUnauthorized(cb: () => void) { onUnauthorized = cb; },
};

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  if (!server.url) throw new Error("Adresse du serveur non configurée");
  const res = await fetch(server.url + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  if (res.status === 401 && token && !path.startsWith("/api/auth/login")) {
    await session.set(null);
    onUnauthorized();
  }
  if (!res.ok) {
    let msg = String(res.status);
    try {
      const j = await res.json();
      msg = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail);
    } catch { /* corps non JSON */ }
    throw new Error(msg);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export const api = {
  login: (email: string, password: string) => req<{ token: string; user: User }>("POST", "/api/auth/login", { email, password }),
  register: (b: { name: string; email: string; password: string; phone?: string }) =>
    req<{ token: string; user: User }>("POST", "/api/auth/register", b),
  me: () => req<User>("GET", "/api/auth/me"),
  updateMe: (p: Partial<Pick<User, "name" | "vehicle" | "phone" | "lang">> & { push_token?: string }) => req<User>("PATCH", "/api/auth/me", p),
  network: () => req<GeoJSON.FeatureCollection>("GET", "/api/network"),
  geocode: (q: string) => req<Suggestion[]>("GET", `/api/geocode?q=${encodeURIComponent(q)}`),
  tours: () => req<Tour[]>("GET", "/api/tours?limit=30"),
  tour: (id: number) => req<Tour>("GET", `/api/tours/${id}`),
  createTour: (t: { name: string; start: Point; deliveries: DeliveryInput[]; return_to_start: boolean; vehicle: Vehicle }) =>
    req<Tour>("POST", "/api/tours", t),
  optimize: (id: number, o: { winter: Winter; start_time?: string }) => req<Tour>("POST", `/api/tours/${id}/optimize`, o),
  reroute: (id: number, lat: number, lon: number, winter: Winter) => req<Tour>("POST", `/api/tours/${id}/reroute`, { lat, lon, winter }),
  start: (id: number) => req<Tour>("POST", `/api/tours/${id}/start`),
  finish: (id: number) => req<Tour>("POST", `/api/tours/${id}/finish`),
  updateDelivery: (id: number, status: DeliveryStatus, proof?: { photo?: string; code?: string }) =>
    req<Delivery>("PATCH", `/api/deliveries/${id}`, { status, proof }),
  traffic: () => req<TrafficInfo>("GET", "/api/traffic"),
  reportTraffic: (r: { lat: number; lon: number; level: "moderate" | "heavy" | "closed"; radius_m?: number; minutes?: number }) =>
    req<unknown>("POST", "/api/traffic/reports", r),
};

export function socketUrl(tourId: number): string {
  return `${server.url.replace(/^http/, "ws")}/ws/tours/${tourId}?token=${encodeURIComponent(token ?? "")}`;
}
