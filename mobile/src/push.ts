// Notifications push (Expo → FCM / APNs) : nouvelle tournée assignée, etc.
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { api } from "./api";
import { EAS_PROJECT_ID } from "./config";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

/** Demande la permission, récupère le jeton Expo et l'enregistre sur le profil du livreur. */
export async function registerForPush(): Promise<string | null> {
  if (!Device.isDevice) return null; // pas de push sur simulateur
  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync("tournees", {
      name: "Tournées",
      importance: Notifications.AndroidImportance.HIGH,
      lightColor: "#2F8CFF",
    });
  }
  let { status } = await Notifications.getPermissionsAsync();
  if (status !== "granted") status = (await Notifications.requestPermissionsAsync()).status;
  if (status !== "granted") return null;
  try {
    const { data } = await Notifications.getExpoPushTokenAsync(EAS_PROJECT_ID ? { projectId: EAS_PROJECT_ID } : undefined);
    await api.updateMe({ push_token: data });
    return data;
  } catch {
    return null; // projectId EAS manquant : voir README
  }
}

/** Appelle ``cb(tourId)`` quand le livreur touche une notification « nouvelle tournée ». */
export function onTourNotification(cb: (tourId: number) => void): () => void {
  const sub = Notifications.addNotificationResponseReceivedListener((r) => {
    const id = Number(r.notification.request.content.data?.tour_id);
    if (id) cb(id);
  });
  return () => sub.remove();
}
