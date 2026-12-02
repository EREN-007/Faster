import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { strings, type Lang, type Strings } from "./i18n";
import type { Vehicle, Winter } from "./api";

export interface Settings {
  lang: Lang;
  vehicle: Vehicle;
  units: "km" | "mi";
  voice: boolean;
  volume: number;
  battery: boolean;
  theme: "dark" | "light" | "auto";
  winter: Winter;
  snowFx: boolean;
  simulate: boolean;
  simSpeed: number; // multiplicateur de temps
  returnToStart: boolean;
}

const DEFAULTS: Settings = {
  lang: navigator.language?.startsWith("en") ? "en" : "fr",
  vehicle: "car",
  units: "km",
  voice: true,
  volume: 0.9,
  battery: false,
  theme: "dark",
  winter: "none",
  snowFx: false,
  simulate: true,
  simSpeed: 4,
  returnToStart: false,
};

const KEY = "tournee.settings.v1";

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch { /* stockage indisponible */ }
  return DEFAULTS;
}

interface Ctx {
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
  t: Strings;
  toast: (msg: string) => void;
  fmtDist: (m: number) => string;
  fmtDur: (s: number) => string;
  fmtTime: (iso: string | Date) => string;
}

const AppCtx = createContext<Ctx | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const timer = useRef<number>(0);

  const update = useCallback((patch: Partial<Settings>) => {
    setSettings((s) => {
      const next = { ...s, ...patch };
      try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }, []);

  useEffect(() => {
    const night = () => {
      const h = new Date().getHours();
      return h < 7 || h >= 17; // hiver à Moncton : coucher de soleil tôt
    };
    const theme = settings.theme === "auto" ? (night() ? "dark" : "light") : settings.theme;
    document.documentElement.dataset.theme = theme;
    document.documentElement.lang = settings.lang === "fr" ? "fr-CA" : "en-CA";
  }, [settings.theme, settings.lang]);

  const toast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToastMsg(null), 3200);
  }, []);

  const value = useMemo<Ctx>(() => {
    const t = strings[settings.lang];
    const locale = settings.lang === "fr" ? "fr-CA" : "en-CA";
    return {
      settings,
      update,
      t,
      toast,
      fmtDist: (m: number) => {
        if (settings.units === "mi") {
          const mi = m / 1609.34;
          return mi < 0.1 ? `${Math.round(m * 3.28084 / 10) * 10} ft` : `${mi.toFixed(mi < 10 ? 1 : 0)} mi`;
        }
        if (m < 1000) return `${Math.max(0, Math.round(m / 10) * 10)} m`;
        return `${(m / 1000).toFixed(m < 10000 ? 1 : 0).replace(".", settings.lang === "fr" ? "," : ".")} km`;
      },
      fmtDur: (s: number) => {
        const m = Math.round(s / 60);
        if (m < 60) return `${m} min`;
        return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
      },
      fmtTime: (iso: string | Date) =>
        new Date(iso).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }),
    };
  }, [settings, update, toast]);

  return (
    <AppCtx.Provider value={value}>
      {children}
      {toastMsg && <div className="toast" role="status">{toastMsg}</div>}
    </AppCtx.Provider>
  );
}

export function useApp(): Ctx {
  const c = useContext(AppCtx);
  if (!c) throw new Error("AppProvider manquant");
  return c;
}
