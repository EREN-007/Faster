import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";

const extra = (Constants.expoConfig?.extra ?? {}) as {
  apiUrl?: string; mapStyle?: string; variant?: string; eas?: { projectId?: string };
};

const DEFAULT_API = (process.env.EXPO_PUBLIC_API_URL ?? extra.apiUrl ?? "").replace(/\/$/, "");
const KEY = "tournee.server";

export const MAP_STYLE = process.env.EXPO_PUBLIC_MAP_STYLE ?? extra.mapStyle ?? "https://tiles.openfreemap.org/styles/dark";
export const EAS_PROJECT_ID = extra.eas?.projectId || undefined;
export const VARIANT = extra.variant ?? "development";

/** Adresse du serveur : choisie dans l'application (écran de connexion), sinon celle du build. */
let current = DEFAULT_API;

export const server = {
  get url(): string { return current; },
  async load(): Promise<string> {
    const saved = await SecureStore.getItemAsync(KEY).catch(() => null);
    if (saved) current = saved;
    return current;
  },
  async set(url: string): Promise<string> {
    let u = url.trim().replace(/\/+$/, "");
    if (u && !/^https?:\/\//.test(u)) u = `https://${u}`;
    current = u;
    if (u) await SecureStore.setItemAsync(KEY, u);
    else await SecureStore.deleteItemAsync(KEY);
    return u;
  },
};
