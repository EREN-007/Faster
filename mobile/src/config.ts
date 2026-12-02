import Constants from "expo-constants";

const extra = (Constants.expoConfig?.extra ?? {}) as { apiUrl?: string; mapStyle?: string; eas?: { projectId?: string } };

/** URL de l'API : EXPO_PUBLIC_API_URL, sinon app.json → extra.apiUrl (10.0.2.2 = machine hôte depuis l'émulateur Android). */
export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? extra.apiUrl ?? "http://localhost:8000").replace(/\/$/, "");
export const MAP_STYLE = process.env.EXPO_PUBLIC_MAP_STYLE ?? extra.mapStyle ?? "https://tiles.openfreemap.org/styles/dark";
export const EAS_PROJECT_ID = extra.eas?.projectId || undefined;
