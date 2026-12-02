import { useState } from "react";
import { Alert, FlatList, Text, View } from "react-native";
import { api, type Tour } from "../api";
import { useApp } from "../AppContext";
import { Button, H1, Muted, Pill, Sheet, Stat, styles } from "../components/ui";
import { ordered } from "../tour";
import { C } from "../theme";

export default function Result({ tour, onStart, onBack }: { tour: Tour; onStart: (t: Tour) => void; onBack: () => void }) {
  const { t, fmtDist, fmtDur, fmtTime } = useApp();
  const [busy, setBusy] = useState(false);
  const plan = tour.plan;
  const list = ordered(tour);
  const savedMin = plan ? Math.round(plan.savings.time_s / 60) : 0;

  const start = async () => {
    setBusy(true);
    try { onStart(await api.start(tour.id)); } catch (e) { Alert.alert(t.error, (e as Error).message); setBusy(false); }
  };

  return (
    <Sheet>
      <View style={styles.row}><View style={{ flex: 1 }}><H1>{t.result}</H1></View><Button small title="←" onPress={onBack} /></View>
      <Muted>{tour.name}{plan ? ` · ${plan.method} · ${t.computedIn(plan.timings_ms.total)}` : ""}</Muted>
      {plan && (
        <>
          <View style={[styles.row, { marginVertical: 10 }]}>
            <Stat value={fmtDur(plan.summary.total_time_s)} label={t.totalTime} />
            <Stat value={fmtDist(plan.summary.distance_m)} label={t.distance} />
            <Stat value={savedMin > 0 ? `−${savedMin} min` : "0"} label={t.saved} highlight />
          </View>
          <Text style={{ color: C.ok, fontWeight: "600" }}>
            {savedMin > 0 ? t.youSave(savedMin, fmtDist(plan.savings.distance_m)) : t.alreadyOptimal}
          </Text>
        </>
      )}
      <FlatList
        style={{ maxHeight: 240, marginTop: 8 }}
        data={list}
        keyExtractor={(d) => String(d.id)}
        renderItem={({ item, index }) => (
          <View style={styles.item}>
            <Pill label={item.status === "delivered" ? "✓" : String(index + 1)} color={item.status === "delivered" ? C.ok : item.status === "pending" ? C.stop : C.err} />
            <View style={{ flex: 1 }}>
              <Text style={styles.title} numberOfLines={1}>{item.customer_name || item.address}</Text>
              {!!item.customer_name && <Muted>{item.address}</Muted>}
            </View>
            <Text style={{ color: C.text, fontVariant: ["tabular-nums"] }}>{item.eta ? fmtTime(item.eta) : "—"}</Text>
          </View>
        )}
      />
      <Button kind="primary" title={`▶  ${t.startTour}`} onPress={start} disabled={busy || !plan || tour.status === "done"} style={{ marginTop: 10 }} />
    </Sheet>
  );
}
