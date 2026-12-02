import { useCallback, useEffect, useState } from "react";
import { FlatList, Pressable, RefreshControl, Switch, Text, View } from "react-native";
import { api, type Tour, type User } from "../api";
import { useApp, type Settings } from "../AppContext";
import { Button, H1, Muted, Pill, Sheet, styles } from "../components/ui";
import { C } from "../theme";

export default function Home({ user, onNew, onOpen, onLogout, refreshKey }: {
  user: User; onNew: () => void; onOpen: (t: Tour) => void; onLogout: () => void; refreshKey: number;
}) {
  const { t, fmtDist, fmtDur } = useApp();
  const [tours, setTours] = useState<Tour[]>([]);
  const [loading, setLoading] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    api.tours().then(setTours).catch(() => undefined).finally(() => setLoading(false));
  }, []);
  useEffect(load, [load, refreshKey]);

  if (showSettings) return <SettingsSheet user={user} onClose={() => setShowSettings(false)} onLogout={onLogout} />;

  return (
    <Sheet>
      <View style={styles.row}>
        <View style={{ flex: 1 }}>
          <Text style={{ color: C.text, fontWeight: "800", fontSize: 17 }}>{t.appName} <Text style={{ color: C.route }}>Moncton</Text></Text>
          <Muted>{user.name} · {user.role === "dispatcher" ? t.roleDispatcher : t.roleDriver}</Muted>
        </View>
        <Button small title={t.settings} onPress={() => setShowSettings(true)} />
      </View>
      <Button kind="primary" title={`+ ${t.newTour}`} onPress={onNew} style={{ marginTop: 12 }} />
      <Text style={[styles.title, { fontSize: 17, marginTop: 14 }]}>{t.recentTours}</Text>
      <FlatList
        style={{ maxHeight: 300 }}
        data={tours}
        keyExtractor={(x) => String(x.id)}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={load} tintColor={C.route} />}
        ListEmptyComponent={<Muted style={{ marginTop: 8 }}>{t.noTours}</Muted>}
        renderItem={({ item }) => {
          const done = item.deliveries.filter((d) => d.status !== "pending").length;
          return (
            <Pressable style={styles.item} onPress={() => onOpen(item)} accessibilityRole="button">
              <Pill label={item.status === "done" ? "✓" : String(item.deliveries.length)} color={item.status === "done" ? C.ok : item.status === "active" ? C.route : C.stop} />
              <View style={{ flex: 1 }}>
                <Text style={styles.title} numberOfLines={1}>{item.name}</Text>
                <Muted>{done}/{item.deliveries.length} · {item.total_distance_m ? fmtDist(item.total_distance_m) : "—"} · {item.total_duration_s ? fmtDur(item.total_duration_s) : "—"}</Muted>
              </View>
            </Pressable>
          );
        }}
      />
    </Sheet>
  );
}

function Seg<K extends keyof Settings>({ k, options }: { k: K; options: [Settings[K], string][] }) {
  const { settings, update } = useApp();
  return (
    <View style={{ flexDirection: "row", backgroundColor: C.bg, borderRadius: 12, padding: 3, borderWidth: 1, borderColor: C.line }}>
      {options.map(([v, label]) => (
        <Pressable key={String(v)} onPress={() => update({ [k]: v } as Partial<Settings>)} accessibilityRole="button"
          style={{ flex: 1, height: 40, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: settings[k] === v ? C.surface : "transparent" }}>
          <Text style={{ color: settings[k] === v ? C.text : C.text2, fontWeight: settings[k] === v ? "700" : "400" }}>{label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function Toggle({ k, label }: { k: keyof Settings; label: string }) {
  const { settings, update } = useApp();
  return (
    <View style={[styles.row, { minHeight: 48 }]}>
      <Text style={{ color: C.text, flex: 1 }}>{label}</Text>
      <Switch value={Boolean(settings[k])} onValueChange={(v) => update({ [k]: v } as Partial<Settings>)} trackColor={{ true: C.route }} />
    </View>
  );
}

function SettingsSheet({ user, onClose, onLogout }: { user: User; onClose: () => void; onLogout: () => void }) {
  const { t, settings, update } = useApp();
  return (
    <Sheet style={{ maxHeight: "92%" }}>
      <View style={styles.row}><View style={{ flex: 1 }}><H1>{t.settings}</H1></View><Button small title={t.close} onPress={onClose} /></View>
      <View style={{ gap: 8 }}>
        <Muted>{user.email} {user.has_push ? `· ${t.pushOn}` : ""}</Muted>
        <Muted>{t.language}</Muted>
        <Seg k="lang" options={[["fr", "Français"], ["en", "English"]]} />
        <Muted>{t.vehicle}</Muted>
        <Seg k="vehicle" options={[["car", t.car], ["van", t.van], ["bike", t.bike], ["foot", t.foot]]} />
        <Muted>{t.winter}</Muted>
        <Seg k="winter" options={[["none", t.wNone], ["snow", t.wSnow], ["ice", t.wIce]]} />
        <Seg k="units" options={[["km", "km"], ["mi", "mi"]]} />
        <Toggle k="voice" label={t.voice} />
        <Toggle k="battery" label={t.battery} />
        <Toggle k="simulate" label={t.simulation} />
        {settings.simulate && <Seg k="simSpeed" options={[[1, "×1"], [4, "×4"], [8, "×8"]]} />}
        <Button kind="danger" title={t.logout} onPress={() => { update({}); onLogout(); }} />
      </View>
    </Sheet>
  );
}
