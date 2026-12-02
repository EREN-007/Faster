import { View } from "react-native";
import type { Tour } from "../api";
import { useApp } from "../AppContext";
import { Button, H1, Muted, Sheet, Stat, styles } from "../components/ui";

export default function Summary({ tour, onHome }: { tour: Tour; onHome: () => void }) {
  const { t, fmtDist, fmtDur } = useApp();
  const ok = tour.deliveries.filter((d) => d.status === "delivered").length;
  const failed = tour.deliveries.length - ok;
  const start = tour.started_at ? new Date(tour.started_at).getTime() : null;
  const end = tour.finished_at ? new Date(tour.finished_at).getTime() : Date.now();
  const elapsed = start ? (end - start) / 1000 : tour.total_duration_s ?? 0;
  return (
    <Sheet>
      <H1>{t.tourDone}</H1>
      <Muted>{tour.name}</Muted>
      <View style={[styles.row, { marginVertical: 10 }]}>
        <Stat value={String(ok)} label={t.success} highlight />
        <Stat value={String(failed)} label={t.failed} />
        <Stat value={fmtDur(elapsed)} label={t.totalDuration} />
      </View>
      <View style={[styles.row, { marginBottom: 12 }]}>
        <Stat value={fmtDist(tour.total_distance_m ?? 0)} label={t.distance} />
        <Stat value={fmtDist(tour.plan?.savings.distance_m ?? 0)} label={t.kmSaved} highlight />
      </View>
      <Button kind="primary" title={t.backHome} onPress={onHome} />
    </Sheet>
  );
}
