import { describe, expect, it } from "vitest";
import { NavSession } from "@shared/nav/session";
import { Voice } from "@shared/nav/voice";
import { ordered, pins } from "./tour";
import type { Tour } from "./api";

const base = { lat: 46.09, lon: -64.78, customer_name: "", phone: "", note: "", window_start: null, window_end: null,
  priority: 0, service_s: 180, eta: null, proof: null, completed_at: null };

const tour = {
  id: 1, start: { lat: 46.088, lon: -64.778, label: "D" },
  deliveries: [
    { ...base, id: 10, address: "A", optimized_rank: 2, status: "pending" },
    { ...base, id: 11, address: "B", optimized_rank: 1, status: "delivered" },
    { ...base, id: 12, address: "C", optimized_rank: 3, status: "pending" },
  ],
  plan: { delivery_ids: [12, 10], legs: [] },
} as unknown as Tour;

describe("tournée mobile", () => {
  it("met les livraisons faites d'abord, puis l'ordre du plan recalculé", () => {
    expect(ordered(tour).map((d) => d.id)).toEqual([11, 12, 10]);
  });
  it("produit les épingles avec le bon état", () => {
    const p = pins(tour, 12);
    expect(p.map((x) => [x.label, x.state])).toEqual([["D", "start"], ["✓", "delivered"], ["2", "next"], ["3", "pending"]]);
  });
  it("utilise le moteur vocal natif fourni", () => {
    const said: string[] = [];
    const v = new Voice((text, lang) => said.push(`${lang}:${text}`));
    v.speak("Bonjour");
    expect(said).toEqual(["fr-CA:Bonjour"]);
    expect(NavSession).toBeTypeOf("function");
  });
});
