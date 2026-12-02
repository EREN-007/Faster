// Composants d'interface : gros boutons (56 px), panneaux semi-transparents (bord 24 px).
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { C, R } from "../theme";

type Kind = "primary" | "ok" | "warn" | "danger" | "default" | "ghost";

const BG: Record<Kind, string> = { primary: C.route, ok: C.ok, warn: C.warn, danger: C.err, default: C.surface, ghost: "transparent" };
const FG: Record<Kind, string> = { primary: "#fff", ok: "#06251A", warn: "#2B1A00", danger: "#fff", default: C.text, ghost: C.text };

export function Button({ title, onPress, kind = "default", disabled, small, style, icon }: {
  title: string; onPress?: () => void; kind?: Kind; disabled?: boolean; small?: boolean; style?: StyleProp<ViewStyle>; icon?: ReactNode;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={onPress} disabled={disabled}
      style={({ pressed }) => [styles.btn, { backgroundColor: BG[kind], height: small ? R.tap : R.btn, opacity: disabled ? 0.45 : 1,
        transform: [{ scale: pressed ? 0.98 : 1 }], borderWidth: kind === "default" ? 1 : 0 }, style]}>
      {icon}
      <Text style={[styles.btnText, { color: FG[kind], fontSize: small ? 14 : 16 }]}>{title}</Text>
    </Pressable>
  );
}

export function Sheet({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.sheet, { paddingBottom: 16 + insets.bottom }, style]}>
      <View style={styles.grabber} />
      {children}
    </View>
  );
}

export function Field(props: TextInputProps) {
  return <TextInput placeholderTextColor={C.text2} {...props} style={[styles.field, props.style]} />;
}

export function H1({ children }: { children: ReactNode }) {
  return <Text style={styles.h1}>{children}</Text>;
}

export function Muted({ children, style }: { children: ReactNode; style?: object }) {
  return <Text style={[styles.muted, style]}>{children}</Text>;
}

export function Pill({ label, color = C.stop, fg = "#032A2D" }: { label: string; color?: string; fg?: string }) {
  return <View style={[styles.pill, { backgroundColor: color }]}><Text style={{ color: fg, fontWeight: "800" }}>{label}</Text></View>;
}

export function Stat({ value, label, highlight }: { value: string; label: string; highlight?: boolean }) {
  return (
    <View style={styles.stat}>
      <Text style={[styles.statV, highlight && { color: C.ok }]}>{value}</Text>
      <Text style={styles.muted}>{label}</Text>
    </View>
  );
}

export function Loading() {
  return <View style={[StyleSheet.absoluteFill, styles.center]}><ActivityIndicator size="large" color={C.route} /></View>;
}

export const styles = StyleSheet.create({
  btn: { borderRadius: R.radius, paddingHorizontal: 18, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, borderColor: C.line },
  btnText: { fontWeight: "700" },
  sheet: {
    position: "absolute", left: 0, right: 0, bottom: 0, maxHeight: "80%",
    backgroundColor: C.glass, borderTopLeftRadius: R.sheet, borderTopRightRadius: R.sheet,
    borderTopWidth: 1, borderColor: C.line, paddingTop: 10, paddingHorizontal: 16,
  },
  grabber: { width: 40, height: 5, borderRadius: 3, backgroundColor: C.routeDone, alignSelf: "center", marginBottom: 10 },
  field: { height: R.btn, borderRadius: R.radius, backgroundColor: C.bg, borderWidth: 1, borderColor: C.line, paddingHorizontal: 14, color: C.text, fontSize: 16 },
  h1: { color: C.text, fontSize: 22, fontWeight: "700", marginVertical: 4 },
  muted: { color: C.text2, fontSize: 13 },
  pill: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  stat: { flex: 1, backgroundColor: C.bg, borderRadius: R.radius, borderWidth: 1, borderColor: C.line, padding: 12 },
  statV: { color: C.text, fontSize: 21, fontWeight: "800", fontVariant: ["tabular-nums"] },
  center: { alignItems: "center", justifyContent: "center", backgroundColor: "rgba(11,15,20,0.5)" },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  item: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, borderBottomWidth: 1, borderColor: C.line, minHeight: R.tap },
  title: { color: C.text, fontWeight: "600", fontSize: 15 },
});
