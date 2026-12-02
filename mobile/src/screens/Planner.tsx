import { useEffect, useRef, useState } from "react";
import { Alert, FlatList, Pressable, Text, View } from "react-native";
import * as Location from "expo-location";
import { api, type DeliveryInput, type Point, type Suggestion, type Tour } from "../api";
import { useApp } from "../AppContext";
import { Button, Field, H1, Muted, Pill, Sheet, styles } from "../components/ui";
import type { Pin } from "../components/MapScene";
import { C } from "../theme";

export default function Planner({ onBack, onOptimized, setPins }: {
  onBack: () => void; onOptimized: (t: Tour) => void; setPins: (p: Pin[]) => void;
}) {
  const { t, settings, fmtTime } = useApp();
  const [start, setStart] = useState<Point | null>(null);
  const [items, setItems] = useState<DeliveryInput[]>([]);
  const [q, setQ] = useState("");
  const [sugg, setSugg] = useState<Suggestion[]>([]);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    if (q.trim().length < 2) { setSugg([]); return; }
    const id = ++seq.current;
    const timer = setTimeout(() => api.geocode(q.trim()).then((r) => id === seq.current && setSugg(r)).catch(() => undefined), 200);
    return () => clearTimeout(timer);
  }, [q]);

  useEffect(() => {
    const pins: Pin[] = [];
    if (start) pins.push({ key: "start", lngLat: [start.lon, start.lat], label: "D", state: "start" });
    items.forEach((d, i) => pins.push({ key: `n${i}`, lngLat: [d.lon, d.lat], label: String(i + 1), state: "pending" }));
    setPins(pins);
  }, [start, items, setPins]);

  const pick = (s: Suggestion) => {
    if (!start) setStart({ lat: s.lat, lon: s.lon, label: s.label });
    else setItems((x) => [...x, { address: s.label, lat: s.lat, lon: s.lon, customer_name: "", phone: "", note: "", window_start: null, window_end: null, priority: 0, service_s: 180 }]);
    setQ("");
    setSugg([]);
  };

  const here = async () => {
    const perm = await Location.requestForegroundPermissionsAsync();
    if (perm.status !== "granted") return;
    const p = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
    setStart({ lat: p.coords.latitude, lon: p.coords.longitude, label: "Ma position" });
  };

  const optimize = async () => {
    if (!start || !items.length) return;
    setBusy(true);
    try {
      const created = await api.createTour({ name: `${t.appName} ${fmtTime(new Date())}`, start, deliveries: items,
        return_to_start: settings.returnToStart, vehicle: settings.vehicle });
      onOptimized(await api.optimize(created.id, { winter: settings.winter, start_time: new Date().toISOString() }));
    } catch (e) {
      Alert.alert(t.error, (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet style={{ maxHeight: "88%" }}>
      <View style={styles.row}><View style={{ flex: 1 }}><H1>{t.newTour}</H1></View><Button small title="←" onPress={onBack} /></View>
      {start ? (
        <View style={styles.item}>
          <Pill label="D" color={C.text} fg={C.bg} />
          <Text style={[styles.title, { flex: 1 }]} numberOfLines={1}>{start.label}</Text>
          <Button small kind="ghost" title={t.edit} onPress={() => setStart(null)} />
        </View>
      ) : (
        <View style={[styles.row, { marginBottom: 6 }]}>
          <Muted style={{ flex: 1 }}>{t.startPoint}</Muted>
          <Button small title="Ma position" onPress={here} />
        </View>
      )}
      <Field placeholder={start ? t.searchAddress : t.startPoint} value={q} onChangeText={setQ} autoCorrect={false} />
      {sugg.map((s, i) => (
        <Pressable key={`${s.label}${i}`} onPress={() => pick(s)} style={[styles.item, { paddingHorizontal: 6 }]} accessibilityRole="button">
          <Text style={{ color: C.text, flex: 1 }}>{s.label}</Text>
        </Pressable>
      ))}
      <Text style={[styles.title, { marginTop: 10 }]}>{t.deliveries} ({items.length})</Text>
      <FlatList
        style={{ maxHeight: 220 }}
        data={items}
        keyExtractor={(_, i) => String(i)}
        renderItem={({ item, index }) => (
          <View style={styles.item}>
            <Pill label={String(index + 1)} />
            <Text style={[styles.title, { flex: 1 }]} numberOfLines={1}>{item.address}</Text>
            <Button small kind="ghost" title="✕" onPress={() => setItems((x) => x.filter((_, j) => j !== index))} />
          </View>
        )}
      />
      <Button kind="primary" title={busy ? t.optimizing : t.optimize} onPress={optimize} disabled={busy || !start || !items.length} style={{ marginTop: 10 }} />
    </Sheet>
  );
}
