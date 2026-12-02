// Guidage vocal en français et en anglais (Web Speech API).
import type { Lang } from "../i18n";
import type { NavStep } from "./session";

/** Moteur de synthèse vocale : Web Speech par défaut, expo-speech sur mobile. */
export type SpeakImpl = (text: string, lang: string, volume: number) => void;

export class Voice {
  enabled = true;
  volume = 0.9;
  lang: Lang = "fr";
  private announced = new Set<string>();

  constructor(private impl?: SpeakImpl) {}

  speak(text: string): void {
    if (!this.enabled) return;
    if (this.impl) {
      this.impl(text, this.lang === "fr" ? "fr-CA" : "en-CA", this.volume);
      return;
    }
    if (typeof speechSynthesis === "undefined") return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = this.lang === "fr" ? "fr-CA" : "en-CA";
    u.volume = this.volume;
    u.rate = 1.02;
    const voice = speechSynthesis.getVoices().find((v) => v.lang.startsWith(this.lang === "fr" ? "fr" : "en"));
    if (voice) u.voice = voice;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  }

  reset(): void {
    this.announced.clear();
  }

  private distText(m: number, units: "km" | "mi"): string {
    if (units === "mi") {
      const ft = m * 3.28084;
      if (ft < 1000) return this.lang === "fr" ? `${Math.round(ft / 50) * 50} pieds` : `${Math.round(ft / 50) * 50} feet`;
      const mi = (m / 1609.34).toFixed(1);
      return this.lang === "fr" ? `${mi} mille` : `${mi} miles`;
    }
    if (m >= 1000) return this.lang === "fr" ? `${(m / 1000).toFixed(1).replace(".", ",")} kilomètre` : `${(m / 1000).toFixed(1)} kilometers`;
    const r = m > 300 ? Math.round(m / 100) * 100 : Math.round(m / 50) * 50;
    return this.lang === "fr" ? `${r} mètres` : `${r} meters`;
  }

  /** Annonces à ~800 m (grands axes), ~250 m et juste avant la manœuvre. */
  guide(key: string, step: NavStep, dist: number, speedMps: number, units: "km" | "mi"): void {
    const instr = this.lang === "fr" ? step.instruction_fr : step.instruction_en;
    const lower = instr.charAt(0).toLowerCase() + instr.slice(1);
    const thresholds: [string, number][] = [
      ["now", Math.max(35, speedMps * 3)],
      ["mid", 250],
      ["far", speedMps > 14 ? 800 : -1],
    ];
    // Le seuil le plus serré atteint ; on marque aussi les seuils plus lointains.
    const idx = thresholds.findIndex(([, th]) => th > 0 && dist <= th);
    if (idx < 0) return;
    const [tag] = thresholds[idx];
    if (this.announced.has(`${key}:${tag}`)) return;
    for (const [t2] of thresholds.slice(idx)) this.announced.add(`${key}:${t2}`);
    if (tag === "now" || step.type === "arrive") this.speak(instr);
    else this.speak(this.lang === "fr" ? `Dans ${this.distText(dist, units)}, ${lower}` : `In ${this.distText(dist, units)}, ${lower}`);
  }
}
