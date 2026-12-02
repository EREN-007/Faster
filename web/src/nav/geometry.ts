// Outils géométriques pour suivre la progression le long d'une polyligne [lon, lat].

export type LngLat = [number, number];

const R = 6371008.8;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

export function haversine(a: LngLat, b: LngLat): number {
  const dLat = rad(b[1] - a[1]);
  const dLon = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearing(a: LngLat, b: LngLat): number {
  const y = Math.sin(rad(b[0] - a[0])) * Math.cos(rad(b[1]));
  const x = Math.cos(rad(a[1])) * Math.sin(rad(b[1])) - Math.sin(rad(a[1])) * Math.cos(rad(b[1])) * Math.cos(rad(b[0] - a[0]));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** Différence d'angle signée dans ]-180, 180]. */
export function angleDiff(from: number, to: number): number {
  const d = ((to - from + 540) % 360) - 180;
  return d === -180 ? 180 : d;
}

export class Polyline {
  readonly coords: LngLat[];
  readonly cum: number[];
  readonly length: number;

  constructor(coords: LngLat[]) {
    // Supprime les points dupliqués consécutifs.
    this.coords = coords.filter((c, i) => i === 0 || c[0] !== coords[i - 1][0] || c[1] !== coords[i - 1][1]);
    if (this.coords.length === 1) this.coords.push(this.coords[0]);
    this.cum = [0];
    for (let i = 1; i < this.coords.length; i++) this.cum.push(this.cum[i - 1] + haversine(this.coords[i - 1], this.coords[i]));
    this.length = this.cum[this.cum.length - 1];
  }

  private segmentAt(d: number): number {
    let lo = 0;
    let hi = this.cum.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (this.cum[mid] <= d) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  /** Position et cap à la distance ``d`` (mètres) depuis le début. */
  at(d: number): { pos: LngLat; bearing: number } {
    d = Math.max(0, Math.min(this.length, d));
    const i = this.segmentAt(d);
    const a = this.coords[i];
    const b = this.coords[Math.min(i + 1, this.coords.length - 1)];
    const seg = this.cum[i + 1] - this.cum[i] || 1;
    const t = Math.max(0, Math.min(1, (d - this.cum[i]) / seg));
    return { pos: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], bearing: bearing(a, b) };
  }

  /** Cap moyen lissé entre ``d`` et ``d + ahead`` (évite les à-coups de caméra). */
  headingAhead(d: number, ahead = 40): number {
    const a = this.at(d).pos;
    const b = this.at(Math.min(this.length, d + ahead)).pos;
    if (a[0] === b[0] && a[1] === b[1]) return this.at(d).bearing;
    return bearing(a, b);
  }

  /** Projette un point sur la polyligne : distance parcourue et écart latéral. */
  project(p: LngLat, hint = 0, window = Infinity): { along: number; offset: number } {
    const kx = Math.cos(rad(p[1])) * 111320;
    const ky = 110540;
    let best = { along: 0, offset: Infinity };
    for (let i = 0; i < this.coords.length - 1; i++) {
      if (Math.abs(this.cum[i] - hint) > window && Math.abs(this.cum[i + 1] - hint) > window) continue;
      const a = this.coords[i];
      const b = this.coords[i + 1];
      const ax = (a[0] - p[0]) * kx, ay = (a[1] - p[1]) * ky;
      const bx = (b[0] - p[0]) * kx, by = (b[1] - p[1]) * ky;
      const dx = bx - ax, dy = by - ay;
      const L2 = dx * dx + dy * dy || 1e-9;
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2));
      const x = ax + dx * t, y = ay + dy * t;
      const off = Math.hypot(x, y);
      if (off < best.offset) best = { along: this.cum[i] + (this.cum[i + 1] - this.cum[i]) * t, offset: off };
    }
    return best;
  }

  /** Sous-polyligne entre deux distances. */
  slice(from: number, to: number): LngLat[] {
    from = Math.max(0, from);
    to = Math.min(this.length, to);
    if (to <= from) return [this.at(from).pos, this.at(from).pos];
    const out: LngLat[] = [this.at(from).pos];
    for (let i = 0; i < this.coords.length; i++) if (this.cum[i] > from && this.cum[i] < to) out.push(this.coords[i]);
    out.push(this.at(to).pos);
    return out;
  }
}
