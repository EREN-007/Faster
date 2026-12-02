import { describe, expect, it } from "vitest";
import { Polyline, angleDiff, haversine, type LngLat } from "./geometry";
import { NavSession } from "./session";
import { parseCsv } from "../screens/csv";
import type { Plan } from "../api";

const line: LngLat[] = [[-64.78, 46.08], [-64.78, 46.09], [-64.77, 46.09]];

describe("Polyline", () => {
  const p = new Polyline(line);
  it("mesure la longueur", () => {
    expect(p.length).toBeCloseTo(haversine(line[0], line[1]) + haversine(line[1], line[2]), 3);
  });
  it("interpole une position et un cap", () => {
    const mid = p.at(haversine(line[0], line[1]) / 2);
    expect(mid.pos[1]).toBeCloseTo(46.085, 4);
    expect(mid.bearing).toBeCloseTo(0, 0);
  });
  it("projette un point proche", () => {
    const r = p.project([-64.7801, 46.085]);
    expect(r.offset).toBeLessThan(10);
    expect(r.along).toBeGreaterThan(500);
  });
  it("calcule les écarts d'angle", () => {
    expect(angleDiff(350, 10)).toBe(20);
    expect(angleDiff(10, 350)).toBe(-20);
  });
});

describe("NavSession", () => {
  const plan = {
    delivery_ids: [7],
    legs: [{
      duration: 120, distance: 1800, geometry: line,
      steps: [
        { type: "depart", modifier: "straight", street: "Rue A", distance: 1100, duration: 80, location: line[0], bearing_after: 0, instruction_fr: "Départ", instruction_en: "Head", speed_limit: 50 },
        { type: "turn", modifier: "right", street: "Rue B", distance: 770, duration: 40, location: line[1], bearing_after: 90, instruction_fr: "Tournez à droite", instruction_en: "Turn right", speed_limit: 40 },
        { type: "arrive", modifier: "straight", street: "", distance: 0, duration: 0, location: line[2], bearing_after: 0, instruction_fr: "Arrivé", instruction_en: "Arrived", speed_limit: 0 },
      ],
    }],
  } as unknown as Plan;

  it("annonce la prochaine manœuvre et avance jusqu'à l'arrivée", () => {
    const s = new NavSession(plan);
    expect(s.nextStep()?.step.modifier).toBe("right");
    expect(s.currentStep()?.speed_limit).toBe(50);
    s.advance(1200);
    expect(s.nextStep()?.step.type).toBe("arrive");
    expect(s.currentStep()?.speed_limit).toBe(40);
    s.advance(10000);
    expect(s.atEnd()).toBe(true);
    expect(s.currentDeliveryId).toBe(7);
    s.nextLeg();
    expect(s.finished).toBe(true);
  });
});

describe("parseCsv", () => {
  it("reconnaît les colonnes françaises et les guillemets", () => {
    const rows = parseCsv('adresse;nom;téléphone;note;priorité\n"655 rue Main, Moncton";Alice;506-555-0101;"porte ""arrière""";urgent\n');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ address: "655 rue Main, Moncton", name: "Alice", note: 'porte "arrière"', priority: 2 });
  });
  it("accepte des coordonnées", () => {
    const rows = parseCsv("address,lat,lon\nA,46.1,-64.8\n");
    expect(rows[0].lat).toBe(46.1);
    expect(rows[0].lon).toBe(-64.8);
  });
});
