// Suivi de la progression le long de la tournée (indépendant de l'interface).
import type { Plan, Step } from "../api";
import { Polyline, type LngLat } from "./geometry";

export interface NavStep extends Step { at: number } // distance le long du tronçon

export interface NavLeg {
  poly: Polyline;
  steps: NavStep[];
  duration: number;
  distance: number;
}

export class NavSession {
  legs: NavLeg[];
  li = 0;   // tronçon courant
  d = 0;    // mètres parcourus sur le tronçon courant

  constructor(readonly plan: Plan) {
    this.legs = plan.legs.map((leg) => {
      const poly = new Polyline(leg.geometry as LngLat[]);
      let hint = 0;
      const steps = leg.steps.map((s) => {
        const p = poly.project(s.location as LngLat, hint, 400);
        const at = Number.isFinite(p.offset) ? p.along : poly.project(s.location as LngLat).along;
        hint = at;
        return { ...s, at };
      });
      if (steps.length) steps[steps.length - 1].at = poly.length;
      return { poly, steps, duration: leg.duration, distance: leg.distance };
    });
  }

  get leg(): NavLeg { return this.legs[Math.min(this.li, this.legs.length - 1)]; }
  get finished(): boolean { return this.li >= this.legs.length; }
  /** Nombre de tronçons qui mènent à une livraison (le dernier peut être le retour). */
  get deliveryLegs(): number { return this.plan.delivery_ids.length; }
  get isReturnLeg(): boolean { return this.li >= this.deliveryLegs; }
  get currentDeliveryId(): number | null { return this.plan.delivery_ids[this.li] ?? null; }

  pose(): { pos: LngLat; bearing: number } {
    const leg = this.leg;
    const { pos } = leg.poly.at(this.d);
    return { pos, bearing: leg.poly.headingAhead(this.d, 25) };
  }

  /** Prochaine manœuvre devant le véhicule et distance pour l'atteindre. */
  nextStep(): { step: NavStep; index: number; dist: number } | null {
    const steps = this.leg.steps;
    for (let i = 1; i < steps.length; i++) {
      if (steps[i].at > this.d + 3) return { step: steps[i], index: i, dist: steps[i].at - this.d };
    }
    return null;
  }

  stepAfter(index: number): NavStep | null {
    return this.leg.steps[index + 1] ?? null;
  }

  /** Étape en cours (rue actuelle) — sert à afficher la limite de vitesse. */
  currentStep(): NavStep | null {
    const steps = this.leg.steps;
    let cur: NavStep | null = null;
    for (const s of steps) if (s.at <= this.d + 1 && s.type !== "arrive") cur = s;
    return cur ?? steps[0] ?? null;
  }

  remainingOnLeg(): { distance: number; duration: number } {
    const leg = this.leg;
    const left = Math.max(0, leg.poly.length - this.d);
    const ratio = leg.poly.length > 0 ? left / leg.poly.length : 0;
    return { distance: left, duration: leg.duration * ratio };
  }

  /** Reste de la tournée : distance, durée (conduite + arrêts). */
  remaining(serviceS: (deliveryId: number) => number): { distance: number; duration: number } {
    const cur = this.remainingOnLeg();
    let distance = cur.distance;
    let duration = cur.duration;
    for (let i = this.li; i < this.legs.length; i++) {
      if (i > this.li) { distance += this.legs[i].poly.length; duration += this.legs[i].duration; }
      const id = this.plan.delivery_ids[i];
      if (id != null) duration += serviceS(id);
    }
    return { distance, duration };
  }

  advance(m: number): void {
    this.d = Math.min(this.leg.poly.length, this.d + m);
  }

  atEnd(tolerance = 3): boolean {
    return this.d >= this.leg.poly.length - tolerance;
  }

  nextLeg(): void {
    this.li += 1;
    this.d = 0;
  }

  aheadCoords(): LngLat[] {
    if (this.finished) return [];
    const out = this.leg.poly.slice(this.d, this.leg.poly.length);
    for (let i = this.li + 1; i < this.legs.length; i++) out.push(...this.legs[i].poly.coords);
    return out;
  }

  doneCoords(): LngLat[] {
    const out: LngLat[] = [];
    for (let i = 0; i < Math.min(this.li, this.legs.length); i++) out.push(...this.legs[i].poly.coords);
    if (!this.finished) out.push(...this.leg.poly.slice(0, this.d));
    return out;
  }
}
