// Configuration Expo dynamique : un même code, trois profils (voir eas.json).
//   development : client de développement, HTTP autorisé (serveur local)
//   preview     : APK / build interne de test, HTTP autorisé
//   production  : stores (Google Play, App Store), HTTPS uniquement
import type { ExpoConfig } from "expo/config";
import pkg from "./package.json";

const variant = (process.env.APP_VARIANT ?? "development") as "development" | "preview" | "production";
const prod = variant === "production";

const config: ExpoConfig = {
  name: prod ? "Tournée Moncton" : variant === "preview" ? "Tournée (test)" : "Tournée (dev)",
  slug: "tournee-moncton",
  owner: process.env.EXPO_OWNER || undefined,
  scheme: "tournee",
  version: pkg.version,
  runtimeVersion: { policy: "appVersion" },
  orientation: "default",
  userInterfaceStyle: "dark",
  backgroundColor: "#0B0F14",
  icon: "./assets/icon.png",
  splash: { image: "./assets/icon.png", resizeMode: "contain", backgroundColor: "#0B0F14" },
  ios: {
    bundleIdentifier: prod ? "ca.tournee.moncton" : `ca.tournee.moncton.${variant}`,
    supportsTablet: true,
    buildNumber: "1",
    config: { usesNonExemptEncryption: false },
    infoPlist: {
      NSLocationWhenInUseUsageDescription:
        "Votre position sert au guidage et au suivi de la tournée, uniquement pendant la tournée. / Your location is used for guidance and route tracking, only during the route.",
      NSCameraUsageDescription:
        "La caméra sert à photographier la preuve de livraison. / The camera is used to photograph proof of delivery.",
      UIBackgroundModes: ["audio"],
      // Hors production, on autorise un serveur de test en HTTP sur le réseau local.
      ...(prod ? {} : { NSAppTransportSecurity: { NSAllowsArbitraryLoads: true, NSAllowsLocalNetworking: true } }),
    },
  },
  android: {
    package: prod ? "ca.tournee.moncton" : `ca.tournee.moncton.${variant}`,
    versionCode: 1,
    permissions: ["ACCESS_FINE_LOCATION", "ACCESS_COARSE_LOCATION", "CAMERA", "VIBRATE", "POST_NOTIFICATIONS"],
    adaptiveIcon: { foregroundImage: "./assets/icon.png", backgroundColor: "#0B0F14" },
  },
  plugins: [
    "@maplibre/maplibre-react-native",
    ["expo-location", { locationWhenInUsePermission: "Votre position sert au guidage pendant la tournée." }],
    ["expo-notifications", { color: "#2F8CFF" }],
    ["expo-image-picker", { cameraPermission: "La caméra sert à photographier la preuve de livraison." }],
    "expo-secure-store",
    ["expo-build-properties", { android: { usesCleartextTraffic: !prod } }],
  ],
  extra: {
    variant,
    // Adresse du serveur par défaut ; modifiable dans l'application (écran de connexion).
    apiUrl: process.env.EXPO_PUBLIC_API_URL ?? (prod ? "" : "http://10.0.2.2:8000"),
    mapStyle: process.env.EXPO_PUBLIC_MAP_STYLE ?? "https://tiles.openfreemap.org/styles/dark",
    eas: { projectId: process.env.EAS_PROJECT_ID || undefined },
  },
};

export default config;
