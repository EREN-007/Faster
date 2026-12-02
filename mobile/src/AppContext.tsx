import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import * as SecureStore from "expo-secure-store";
import { strings, type Lang, type Strings } from "@shared/i18n";
import type { Vehicle, Winter } from "./api";

export interface Settings {
  lang: Lang;
  vehicle: Vehicle;
  units: "km" | "mi";
  voice: boolean;
  volume: number;
  winter: Winter;
  simulate: boolean;
  simSpeed: number;
  battery: boolean;
  returnToStart: boolean;
}

const DEFAULTS: Settings = {
  lang: "fr", vehicle: "car", units: "km", voice: true, volume: 1, winter: "none",
  simulate: false, simSpeed: 4, battery: false, returnToStart: false,
};
const KEY = "tournee.settings";

interface Ctx {
  settings: Settings;
  update: (p: Partial<Settings>) => void;
  t: Strings;
  fmtDist: (m: number) => string;
  fmtDur: (s: number) => string;
  fmtTime: (d: string | Date) => string;
}

const AppCtx = createContext<Ctx | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>(DEFAULTS);

  useEffect(() => {
    SecureStore.getItemAsync(KEY).then((raw) => raw && setSettings({ ...DEFAULTS, ...JSON.parse(raw) })).catch(() => undefined);
  }, []);

  const update = useCallback((p: Partial<Settings>) => {
    setSettings((s) => {
      const next = { ...s, ...p };
      SecureStore.setItemAsync(KEY, JSON.stringify(next)).catch(() => undefined);
      return next;
    });
  }, []);

  const value = useMemo<Ctx>(() => {
    const locale = settings.lang === "fr" ? "fr-CA" : "en-CA";
    return {
      settings,
      update,
      t: strings[settings.lang],
      fmtDist: (m) => {
        if (settings.units === "mi") {
          const mi = m / 1609.34;
          return mi < 0.1 ? `${Math.round((m * 3.28084) / 10) * 10} ft` : `${mi.toFixed(mi < 10 ? 1 : 0)} mi`;
        }
        if (m < 1000) return `${Math.max(0, Math.round(m / 10) * 10)} m`;
        return `${(m / 1000).toFixed(m < 10000 ? 1 : 0).replace(".", settings.lang === "fr" ? "," : ".")} km`;
      },
      fmtDur: (s) => {
        const m = Math.round(s / 60);
        return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
      },
      fmtTime: (d) => new Date(d).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }),
    };
  }, [settings, update]);

  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>;
}

export function useApp(): Ctx {
  const c = useContext(AppCtx);
  if (!c) throw new Error("AppProvider manquant");
  return c;
}
