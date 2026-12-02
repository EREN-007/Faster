import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Image, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import * as Haptics from "expo-haptics";
import * as ImagePicker from "expo-image-picker";
import * as Location from "expo-location";
import * as Speech from "expo-speech";
import { useKeepAwake } from "expo-keep-awake";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { haversine, type LngLat } from "@shared/nav/geometry";
import { NavSession } from "@shared/nav/session";
import { Voice } from "@shared/nav/voice";
import { api, socketUrl, type Delivery, type DeliveryStatus, type Tour, type TrafficInfo } from "../api";
import { useApp } from "../AppContext";
import { Button, Field, Muted, Sheet, styles as ui } from "../components/ui";
import type { MapSceneRef, Pin, Pose } from "../components/MapScene";
import { pins } from "../tour";
import { C, R } from "../theme";

export interface NavScene { ahead: LngLat[]; done: LngLat[]; vehicle: Pose | null; pins: Pin[] }

const ARROWS: Record<string, string> = {
  straight: "↑", "slight right": "↗", right: "→", "sharp right": "↘", "slight left": "↖", left: "←", "sharp left": "↙", uturn: "↶",
};

interface Hud { arrow: string; dist: number; street: string; speedKmh: number; limit: number; remainingS: number; remainingM: number; stop: number }

export default function Navigate({ tour, setTour, mapRef, setScene, traffic, onTrafficChanged, onFinish, onExit }: {
  tour: Tour;
  setTour: (t: Tour) => void;
  mapRef: React.RefObject<MapSceneRef | null>;
  setScene: (s: NavScene) => void;
  traffic: TrafficInfo | null;
  onTrafficChanged: () => void;
  onFinish: (t: Tour) => void;
  onExit: () => void;
}) {
  useKeepAwake(); // l'écran reste allumé pendant la conduite
  const insets = useSafeAreaInsets();
  const { t, settings, fmtDist, fmtDur, fmtTime } = useApp();
  const [hud, setHud] = useState<Hud | null>(null);
  const [arrived, setArrived] = useState<Delivery | null>(null);
  const [jam, setJam] = useState(false);
  const [busy, setBusy] = useState(false);

  const s = useRef<NavSession | null>(null);
  const tourRef = useRef(tour);
  tourRef.current = tour;
  const cfg = useRef(settings);
  cfg.current = settings;
  const voice = useRef(new Voice((text, lang, volume) => Speech.speak(text, { language: lang, volume })));
  const speed = useRef(0);
  const paused = useRef(false);
  const fix = useRef<{ pos: LngLat; speed: number; at: number } | null>(null);
  const offRoute = useRef(0);
  const ws = useRef<WebSocket | null>(null);
  const dismissed = useRef(-1);

  voice.current.enabled = settings.voice;
  voice.current.volume = settings.volume;
  voice.current.lang = settings.lang;

  if (!s.current && tour.plan) s.current = new NavSession(tour.plan);

  const reroute = useCallback(async () => {
    const cur = s.current;
    if (!cur || busy) return;
    setBusy(true);
    try {
      const { pos } = cur.pose();
      const tr = await api.reroute(tourRef.current.id, pos[1], pos[0], cfg.current.winter);
      s.current = new NavSession(tr.plan!);
      voice.current.reset();
      setTour(tr);
      voice.current.speak(cfg.current.lang === "fr" ? "Nouvel itinéraire" : "New route");
    } catch (e) {
      Alert.alert(t.error, (e as Error).message);
    } finally {
      setBusy(false);
      offRoute.current = 0;
    }
  }, [busy, setTour, t]);

  // GPS réel (ou simulation) + envoi de la position au serveur.
  useEffect(() => {
    let sub: Location.LocationSubscription | null = null;
    if (!settings.simulate) {
      Location.requestForegroundPermissionsAsync().then(async ({ status }) => {
        if (status !== "granted") { Alert.alert(t.error, "GPS refusé : activez la simulation dans les réglages."); return; }
        sub = await Location.watchPositionAsync(
          { accuracy: Location.Accuracy.BestForNavigation, distanceInterval: 2, timeInterval: 1000 },
          (p) => { fix.current = { pos: [p.coords.longitude, p.coords.latitude], speed: Math.max(0, p.coords.speed ?? 0), at: Date.now() }; },
        );
      });
    }
    const sock = new WebSocket(socketUrl(tour.id));
    ws.current = sock;
    const first = s.current?.leg.steps[0];
    if (first) voice.current.speak(settings.lang === "fr" ? first.instruction_fr : first.instruction_en);
    return () => { sub?.remove(); sock.close(); Speech.stop(); };
  }, [settings.simulate]); // eslint-disable-line react-hooks/exhaustive-deps

  // Boucle de navigation (10 Hz pour la logique, caméra à ~5 Hz).
  useEffect(() => {
    let last = Date.now();
    let lastCam = 0, lastSend = 0, lastScene = 0;
    const id = setInterval(() => {
      const now = Date.now();
      const dt = Math.min(0.3, (now - last) / 1000);
      last = now;
      const nav = s.current;
      if (!nav || paused.current || nav.finished) return;
      const c = cfg.current;
      const next = nav.nextStep();
      const limit = nav.currentStep()?.speed_limit || 50;
      if (c.simulate) {
        let target = (limit * 0.95) / 3.6;
        if (next && next.step.type !== "arrive" && next.step.modifier !== "straight") target = Math.min(target, 5 + next.dist * 0.12);
        target = Math.min(target, 2 + (nav.leg.poly.length - nav.d) * 0.18);
        const acc = target > speed.current ? 2.6 : 4.5;
        speed.current += Math.sign(target - speed.current) * Math.min(Math.abs(target - speed.current), acc * dt * c.simSpeed);
        nav.advance(speed.current * dt * c.simSpeed);
      } else if (fix.current) {
        const p = nav.leg.poly.project(fix.current.pos, nav.d, 600);
        speed.current = fix.current.speed;
        if (p.offset > 50) {
          offRoute.current += dt;
          if (offRoute.current > 4) { offRoute.current = -30; reroute(); } // hors itinéraire : recalcul automatique
        } else {
          offRoute.current = 0;
          nav.d += (p.along - nav.d) * Math.min(1, dt * 3);
        }
      }
      const { pos, bearing } = nav.pose();
      const pose = { lng: pos[0], lat: pos[1], bearing };
      if (now - lastCam > 200) {
        lastCam = now;
        const zoom = (speed.current > 17 ? 15.6 : speed.current > 12 ? 16.3 : 17) + (next && next.dist < 160 ? 0.35 : 0);
        mapRef.current?.follow(pose, zoom, 60);
      }
      if (now - lastScene > 200) {
        lastScene = now;
        setScene({ ahead: nav.aheadCoords(), done: nav.doneCoords(), vehicle: pose, pins: pins(tourRef.current, nav.currentDeliveryId) });
      }
      if (next) voice.current.guide(`${nav.li}:${next.index}`, next.step, next.dist, speed.current, c.units);
      if (now - lastSend > 2000 && ws.current?.readyState === WebSocket.OPEN) {
        lastSend = now;
        ws.current.send(JSON.stringify({ type: "position", lat: pos[1], lon: pos[0], speed: speed.current, heading: bearing }));
      }
      const left = nav.leg.poly.length - nav.d;
      const end = nav.leg.poly.coords[nav.leg.poly.coords.length - 1];
      const here = c.simulate ? nav.atEnd(1) : left < 25 || (!!fix.current && haversine(fix.current.pos, end) < 25);
      if (here) {
        paused.current = true;
        speed.current = 0;
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        const did = nav.currentDeliveryId;
        if (nav.isReturnLeg || did == null) {
          api.finish(tourRef.current.id).then(onFinish).catch(() => onFinish(tourRef.current));
          return;
        }
        const d = tourRef.current.deliveries.find((x) => x.id === did) ?? null;
        voice.current.speak(c.lang === "fr" ? `Vous êtes arrivé. ${d?.customer_name ?? ""}` : `You have arrived. ${d?.customer_name ?? ""}`);
        setArrived(d);
      }
      const tr = tourRef.current;
      const rem = nav.remaining((x) => tr.deliveries.find((d) => d.id === x)?.service_s ?? 0);
      setHud({
        arrow: next?.step.type === "arrive" ? "◉" : ARROWS[next?.step.modifier ?? "straight"] ?? "↑",
        dist: next?.dist ?? left,
        street: next?.step.type === "arrive" ? tr.deliveries.find((x) => x.id === nav.currentDeliveryId)?.address ?? "" : next?.step.street ?? "",
        speedKmh: speed.current * 3.6,
        limit,
        remainingS: rem.duration,
        remainingM: rem.distance,
        stop: Math.min(tr.deliveries.length, tr.deliveries.filter((x) => x.status !== "pending").length + 1),
      });
    }, 100);
    return () => clearInterval(id);
  }, [mapRef, onFinish, reroute, setScene]);

  // Circulation : recalcul proposé si un ralentissement touche les 5 prochains km.
  useEffect(() => {
    const nav = s.current;
    if (!traffic || !nav || nav.finished || traffic.version === dismissed.current || traffic.version === tour.plan?.traffic_version) return;
    const ahead = nav.leg.poly.slice(nav.d, nav.d + 5000);
    const hit = traffic.features.some((f) => (f.geometry as GeoJSON.LineString).coordinates.some((c) => ahead.some((p) => haversine(p, c as LngLat) < 30)));
    setJam(hit);
    if (hit) voice.current.speak(settings.lang === "fr" ? "Ralentissement signalé sur votre route." : "Slowdown reported on your route.");
  }, [traffic]); // eslint-disable-line react-hooks/exhaustive-deps

  const reportJam = async () => {
    const nav = s.current;
    if (!nav) return;
    const { pos } = nav.leg.poly.at(nav.d + 150);
    await api.reportTraffic({ lat: pos[1], lon: pos[0], level: "heavy", radius_m: 100, minutes: 45 }).catch(() => undefined);
    if (traffic) dismissed.current = traffic.version + 1;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    onTrafficChanged();
  };

  const complete = async (status: DeliveryStatus, proof?: { photo?: string; code?: string }) => {
    const d = arrived;
    const nav = s.current;
    if (!d || !nav) return;
    try {
      const upd = await api.updateDelivery(d.id, status, proof);
      const tr = { ...tourRef.current, deliveries: tourRef.current.deliveries.map((x) => (x.id === d.id ? upd : x)) };
      tourRef.current = tr;
      setTour(tr);
      setArrived(null);
      nav.nextLeg();
      voice.current.reset();
      if (nav.finished || (tr.deliveries.every((x) => x.status !== "pending") && !tr.return_to_start)) {
        onFinish(await api.finish(tr.id).catch(() => tr));
        return;
      }
      paused.current = false;
    } catch (e) {
      Alert.alert(t.error, (e as Error).message);
    }
  };

  const eta = hud ? new Date(Date.now() + hud.remainingS * 1000) : null;

  return (
    <>
      {hud && (
        <View style={[st.top, { top: insets.top + 8 }]} accessibilityLiveRegion="polite">
          <Text style={st.arrow}>{hud.arrow}</Text>
          <View style={{ flex: 1 }}>
            <Text style={st.dist}>{fmtDist(hud.dist)}</Text>
            <Text style={st.street} numberOfLines={1}>{hud.street}</Text>
          </View>
        </View>
      )}
      <View style={[st.tools, { top: insets.top + 100 }]}>
        <Round label="✕" onPress={onExit} />
        <Round label="⟳" onPress={reroute} />
        <Round label="!" color={C.warn} onPress={reportJam} />
      </View>
      {hud && (
        <View style={st.speedo}>
          <View style={st.speed}><Text style={st.speedV}>{Math.round(hud.speedKmh)}</Text><Text style={ui.muted}>km/h</Text></View>
          <View style={[st.limit, hud.speedKmh > hud.limit + 5 && { transform: [{ scale: 1.08 }] }]}><Text style={st.limitV}>{Math.round(hud.limit)}</Text></View>
        </View>
      )}
      {jam && (
        <View style={[st.banner, { top: insets.top + 100 }]}>
          <Text style={{ color: "#fff", fontWeight: "700", flex: 1 }}>{t.trafficAhead}</Text>
          <Button small title={t.recalc} onPress={() => { setJam(false); dismissed.current = traffic?.version ?? -1; reroute(); }} style={{ backgroundColor: "#fff" }} />
          <Button small kind="ghost" title="✕" onPress={() => { setJam(false); dismissed.current = traffic?.version ?? -1; }} />
        </View>
      )}
      {!arrived && hud && (
        <Sheet>
          <View style={ui.row}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: C.text, fontSize: 24, fontWeight: "800", fontVariant: ["tabular-nums"] }}>{eta ? fmtTime(eta) : "—"}</Text>
              <Muted>{t.stopOf(hud.stop, tour.deliveries.length)}</Muted>
            </View>
            <View style={{ alignItems: "flex-end" }}>
              <Text style={{ color: C.text, fontSize: 18, fontWeight: "700" }}>{fmtDur(hud.remainingS)}</Text>
              <Muted>{fmtDist(hud.remainingM)}</Muted>
            </View>
          </View>
        </Sheet>
      )}
      {arrived && <StopSheet d={arrived} index={hud?.stop ?? 1} total={tour.deliveries.length} onDone={complete} />}
    </>
  );
}

function Round({ label, onPress, color = C.text }: { label: string; onPress: () => void; color?: string }) {
  return (
    <Pressable onPress={onPress} style={st.round} accessibilityRole="button" accessibilityLabel={label}>
      <Text style={{ color, fontSize: 20, fontWeight: "700" }}>{label}</Text>
    </Pressable>
  );
}

function StopSheet({ d, index, total, onDone }: {
  d: Delivery; index: number; total: number; onDone: (s: DeliveryStatus, p?: { photo?: string; code?: string }) => void;
}) {
  const { t } = useApp();
  const [photo, setPhoto] = useState<string | null>(null);
  const [code, setCode] = useState("");

  const takePhoto = async () => {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return;
    const r = await ImagePicker.launchCameraAsync({ quality: 0.5, base64: true, allowsEditing: false });
    const a = r.assets?.[0];
    if (!r.canceled && a?.base64) setPhoto(`data:image/jpeg;base64,${a.base64}`);
  };

  return (
    <Sheet style={{ maxHeight: "85%" }}>
      <Muted>{t.arrivedAt} · {t.stopOf(index, total)}</Muted>
      <View style={st.card}>
        <Text style={{ color: C.text, fontSize: 22, fontWeight: "800" }}>{d.customer_name || d.address}</Text>
        <Muted style={{ marginTop: 4 }}>{d.address}</Muted>
        {!!d.note && <Text style={st.note}>{d.note}</Text>}
      </View>
      <View style={[ui.row, { marginBottom: 10 }]}>
        <Button kind="ok" title={`✓ ${t.delivered}`} style={{ flex: 1, height: 72 }} onPress={() => onDone("delivered", { photo: photo ?? undefined, code: code || undefined })} />
        <Button kind="warn" title={t.absent} style={{ flex: 1, height: 72 }} onPress={() => onDone("absent")} />
        <Button kind="primary" title={t.call} style={{ flex: 1, height: 72 }} disabled={!d.phone} onPress={() => Linking.openURL(`tel:${d.phone.replace(/[^\d+]/g, "")}`)} />
      </View>
      <Text style={[ui.title, { marginBottom: 6 }]}>{t.proof}</Text>
      <View style={ui.row}>
        <Button small title={t.photo} onPress={takePhoto} />
        {photo && <Image source={{ uri: photo }} style={{ width: 56, height: 56, borderRadius: 10 }} />}
        <Field placeholder={t.code} value={code} onChangeText={setCode} keyboardType="number-pad" style={{ flex: 1, height: R.tap }} />
      </View>
    </Sheet>
  );
}

const st = StyleSheet.create({
  top: { position: "absolute", left: 12, right: 12, flexDirection: "row", alignItems: "center", gap: 14, padding: 14, borderRadius: 20, backgroundColor: C.glass, borderWidth: 1, borderColor: C.line },
  arrow: { color: C.text, fontSize: 48, fontWeight: "800", width: 56, textAlign: "center" },
  dist: { color: C.text, fontSize: 28, fontWeight: "800", fontVariant: ["tabular-nums"] },
  street: { color: C.text, fontSize: 18, marginTop: 2 },
  tools: { position: "absolute", right: 12, gap: 8 },
  round: { width: R.tap, height: R.tap, borderRadius: 24, backgroundColor: C.glass, borderWidth: 1, borderColor: C.line, alignItems: "center", justifyContent: "center" },
  speedo: { position: "absolute", left: 12, top: "42%", alignItems: "center", gap: 10 },
  speed: { width: 76, height: 76, borderRadius: 38, backgroundColor: C.glass, borderWidth: 1, borderColor: C.line, alignItems: "center", justifyContent: "center" },
  speedV: { color: C.text, fontSize: 28, fontWeight: "800", fontVariant: ["tabular-nums"] },
  limit: { width: 54, height: 54, borderRadius: 27, backgroundColor: "#fff", borderWidth: 5, borderColor: C.err, alignItems: "center", justifyContent: "center" },
  limitV: { color: "#000", fontWeight: "800", fontSize: 19 },
  banner: { position: "absolute", left: 12, right: 72, flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: C.err, borderRadius: 999, paddingLeft: 16, paddingRight: 4, paddingVertical: 4 },
  card: { backgroundColor: C.bg, borderRadius: R.radius, borderWidth: 1, borderColor: C.line, padding: 16, marginVertical: 10 },
  note: { color: C.text, fontWeight: "600", backgroundColor: "rgba(255,166,48,0.12)", borderLeftWidth: 4, borderColor: C.warn, padding: 10, borderRadius: 10, marginTop: 10 },
});
