import { useEffect, useRef, useState } from "react";
import { api, type DeliveryInput, type Dispatch, type Suggestion, type User } from "../api";
import { useApp } from "../app-context";
import type { Draft } from "../App";
import type { MapController, StopMarker } from "../map/controller";
import { Back, Grip, Pin, Trash, Upload } from "../icons";
import AddressSearch from "./AddressSearch";
import { parseCsv } from "./csv";

const SAMPLE_START = "Hôtel de ville de Moncton";
const SAMPLE = [
  "Université de Moncton", "CF Champlain", "Hôpital Dr-Georges", "Aéroport international",
  "Hôtel de ville de Riverview", "Parc Centennial", "Trinity Drive", "Gare VIA Rail",
  "Parc Mapleton", "Hôtel de ville de Dieppe",
];
const NAMES = ["Émilie Cormier", "Jacques Leblanc", "Sarah MacDonald", "Luc Gallant", "Nadia Richard",
  "Tom Steeves", "Julie Arsenault", "Marc Bourque", "Anne Goguen", "Paul Landry"];

function newDelivery(s: Suggestion): DeliveryInput {
  return { address: s.label, lat: s.lat, lon: s.lon, customer_name: "", phone: "", note: "", window_start: null, window_end: null, priority: 0, service_s: 180 };
}

function timeToIso(hhmm: string): string | null {
  if (!hhmm) return null;
  const [h, m] = hhmm.split(":").map(Number);
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.toISOString();
}
function isoToTime(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export default function Planner({ ctl, user, draft, setDraft, onBack, onOptimized, onDispatched }: {
  ctl: MapController;
  user: User;
  draft: Draft;
  setDraft: (f: (d: Draft) => Draft) => void;
  onBack: () => void;
  onOptimized: (t: import("../api").Tour) => void;
  onDispatched: (d: Dispatch) => void;
}) {
  const { t, settings, update, toast, fmtTime } = useApp();
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState<{ from: number; to: number; y0: number } | null>(null);
  // Répartiteur : livreurs sélectionnés (aucun = moi-même).
  const [drivers, setDrivers] = useState<User[]>([]);
  const [picked, setPicked] = useState<number[]>([]);
  useEffect(() => {
    if (user.role === "dispatcher") api.users("driver").then(setDrivers).catch(() => undefined);
  }, [user.role]);

  // Marqueurs numérotés qui apparaissent sur la carte au fur et à mesure.
  useEffect(() => {
    const m: StopMarker[] = [];
    if (draft.start) m.push({ key: "start", lngLat: [draft.start.lon, draft.start.lat], label: "D", state: "start" });
    draft.deliveries.forEach((d, i) => m.push({ key: `n${i}`, lngLat: [d.lon, d.lat], label: String(i + 1), state: "pending", onClick: () => setOpen(i) }));
    ctl.setStops(m);
    ctl.setRoute(null);
    ctl.leaveNavigation();
    const pts = m.map((x) => x.lngLat);
    if (pts.length === 1) ctl.map.flyTo({ center: pts[0], zoom: 14.5, pitch: 45, padding: { bottom: 300, top: 0, left: 0, right: 0 } });
    else if (pts.length > 1) ctl.fit(pts, { bottom: 380 });
  }, [ctl, draft.start, draft.deliveries]);

  const addMany = async (queries: string[], makeStart = false) => {
    setBusy(t.optimizing.replace("…", ""));
    const found: DeliveryInput[] = [];
    let start = draft.start;
    for (const [i, q] of queries.entries()) {
      try {
        const r = await api.geocode(q);
        if (!r[0]) continue;
        if (makeStart && i === 0) start = { lat: r[0].lat, lon: r[0].lon, label: r[0].label };
        else found.push(newDelivery(r[0]));
      } catch { /* adresse ignorée */ }
    }
    setBusy(null);
    setDraft((d) => ({ ...d, start: start ?? d.start, deliveries: [...d.deliveries, ...found] }));
    toast(`${found.length} / ${queries.length - (makeStart ? 1 : 0)}`);
    return found;
  };

  const loadSample = async () => {
    const found = await addMany([SAMPLE_START, ...SAMPLE], true);
    setDraft((d) => ({
      ...d,
      name: d.name || "Tournée exemple",
      deliveries: d.deliveries.map((x, i) =>
        found.includes(x) ? { ...x, customer_name: NAMES[i % NAMES.length], phone: `506-555-01${String(i).padStart(2, "0")}`, note: i === 2 ? "Laisser à la porte arrière" : "" } : x,
      ),
    }));
  };

  const importCsv = async (file: File) => {
    const rows = parseCsv(await file.text());
    setBusy("CSV…");
    const out: DeliveryInput[] = [];
    for (const r of rows) {
      let lat = r.lat, lon = r.lon, address = r.address;
      if (lat == null || lon == null) {
        const g = await api.geocode(r.address).catch(() => []);
        if (!g[0]) continue;
        lat = g[0].lat; lon = g[0].lon; address = address || g[0].label;
      }
      out.push({
        address, lat, lon, customer_name: r.name, phone: r.phone, note: r.note,
        window_start: timeToIso(r.start), window_end: timeToIso(r.end), priority: r.priority, service_s: 180,
      });
    }
    setBusy(null);
    setDraft((d) => ({ ...d, deliveries: [...d.deliveries, ...out] }));
    toast(`CSV : ${out.length} / ${rows.length}`);
  };

  const patch = (i: number, p: Partial<DeliveryInput>) =>
    setDraft((d) => ({ ...d, deliveries: d.deliveries.map((x, j) => (j === i ? { ...x, ...p } : x)) }));
  const remove = (i: number) => {
    setDraft((d) => ({ ...d, deliveries: d.deliveries.filter((_, j) => j !== i) }));
    setOpen(null);
  };

  const optimize = async () => {
    if (!draft.start || draft.deliveries.length === 0) { toast(t.needTwo); return; }
    setBusy(t.optimizing);
    const name = draft.name || `${t.appName} ${fmtTime(new Date())}`;
    try {
      if (picked.length >= 2) {
        // Plusieurs livreurs : répartition automatique, une tournée chacun.
        const d = await api.dispatch({
          name, start: draft.start, deliveries: draft.deliveries, driver_ids: picked,
          return_to_start: settings.returnToStart, vehicle: settings.vehicle, winter: settings.winter,
          start_time: new Date().toISOString(),
        });
        if (draft.replaces) api.deleteTour(draft.replaces).catch(() => undefined);
        onDispatched(d);
        return;
      }
      const created = await api.createTour({
        name,
        start: draft.start,
        deliveries: draft.deliveries,
        return_to_start: settings.returnToStart,
        vehicle: settings.vehicle,
        driver_id: picked[0],
      });
      const tour = await api.optimize(created.id, { winter: settings.winter, start_time: new Date().toISOString() });
      if (draft.replaces) api.deleteTour(draft.replaces).catch(() => undefined);
      onOptimized(tour);
    } catch (e) {
      toast(`${t.error} : ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  // Réordonner en glissant la poignée.
  const onGripDown = (i: number, e: React.PointerEvent) => {
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({ from: i, to: i, y0: e.clientY });
  };
  const onGripMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const to = Math.max(0, Math.min(draft.deliveries.length - 1, drag.from + Math.round((e.clientY - drag.y0) / 58)));
    if (to !== drag.to) setDrag({ ...drag, to });
  };
  const onGripUp = () => {
    if (drag && drag.to !== drag.from) {
      setDraft((d) => {
        const arr = [...d.deliveries];
        const [x] = arr.splice(drag.from, 1);
        arr.splice(drag.to, 0, x);
        return { ...d, deliveries: arr };
      });
    }
    setDrag(null);
  };

  return (
    <>
      <div className="topbar">
        <button className="icon-btn" onClick={onBack} aria-label="Retour"><Back /></button>
      </div>
      <div className="sheet" style={{ maxHeight: "84%" }}>
        <div className="grabber" />
        <input className="input" style={{ fontSize: 20, fontWeight: 700, background: "transparent", border: 0, padding: 0 }}
          value={draft.name} placeholder={t.newTour} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} />

        <label className="lbl">{t.startPoint}</label>
        {draft.start ? (
          <div className="item" style={{ borderBottom: 0, paddingTop: 0 }}>
            <div className="pill start">D</div>
            <div className="grow"><div className="title">{draft.start.label}</div></div>
            <button className="btn sm ghost" onClick={() => setDraft((d) => ({ ...d, start: null }))}>{t.edit}</button>
          </div>
        ) : (
          <div className="stack">
            <AddressSearch placeholder={t.startPoint} onPick={(s) => setDraft((d) => ({ ...d, start: { lat: s.lat, lon: s.lon, label: s.label } }))} />
            <button className="btn sm" onClick={() => navigator.geolocation?.getCurrentPosition(
              (p) => setDraft((d) => ({ ...d, start: { lat: p.coords.latitude, lon: p.coords.longitude, label: "Ma position" } })),
              () => toast("GPS indisponible"),
            )}><Pin size={18} /> Ma position</button>
          </div>
        )}

        <div className="row" style={{ marginTop: 12 }}>
          <h2 className="grow" style={{ margin: 0 }}>{t.deliveries} <span className="muted num">({draft.deliveries.length})</span></h2>
          <button className="btn sm ghost" onClick={() => fileRef.current?.click()}><Upload size={18} /> {t.importCsv}</button>
          <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={(e) => e.target.files?.[0] && importCsv(e.target.files[0])} />
        </div>
        <div style={{ margin: "8px 0" }}>
          <AddressSearch onPick={(s) => {
            if (!draft.start) setDraft((d) => ({ ...d, start: { lat: s.lat, lon: s.lon, label: s.label } }));
            else setDraft((d) => ({ ...d, deliveries: [...d.deliveries, newDelivery(s)] }));
          }} onPasteMany={(lines) => addMany(lines)} />
        </div>

        <div className="sheet-scroll" style={{ flex: 1 }}>
          {draft.deliveries.length === 0 && (
            <button className="btn sm ghost block" onClick={loadSample}>{t.addSample}</button>
          )}
          <ul className="list" onPointerMove={onGripMove} onPointerUp={onGripUp}>
            {draft.deliveries.map((d, i) => {
              const shift = drag ? (i === drag.from ? (drag.to - drag.from) * 58 : (drag.from < i && i <= drag.to ? -58 : drag.to <= i && i < drag.from ? 58 : 0)) : 0;
              return (
                <li key={`${d.address}-${i}`} style={{ transform: `translateY(${shift}px)`, zIndex: drag?.from === i ? 2 : 0 }}>
                  <SwipeRow onDelete={() => remove(i)}>
                    <div className="item" onClick={() => setOpen(open === i ? null : i)}>
                      <div className={`pill ${d.priority ? "warn" : ""}`}>{i + 1}</div>
                      <div className="grow">
                        <div className="title">{d.customer_name || d.address}</div>
                        <div className="sub">{d.customer_name ? d.address : d.phone || d.note || " "}</div>
                      </div>
                      {(d.window_start || d.window_end) && <span className="tag blue num">{isoToTime(d.window_start)}–{isoToTime(d.window_end)}</span>}
                      {d.priority > 0 && <span className="tag">{d.priority === 2 ? t.prioUrgent : t.prioHigh}</span>}
                      <span className="drag" onPointerDown={(e) => { e.stopPropagation(); onGripDown(i, e); }} onClick={(e) => e.stopPropagation()} aria-label="Réordonner"><Grip size={20} /></span>
                    </div>
                  </SwipeRow>
                  {open === i && (
                    <div className="stack" style={{ padding: "4px 0 14px" }}>
                      <div className="row">
                        <input className="input" placeholder={t.customer} value={d.customer_name} onChange={(e) => patch(i, { customer_name: e.target.value })} />
                        <input className="input" placeholder={t.phone} type="tel" value={d.phone} onChange={(e) => patch(i, { phone: e.target.value })} />
                      </div>
                      <textarea className="input" placeholder={t.note} value={d.note} onChange={(e) => patch(i, { note: e.target.value })} />
                      <label className="lbl">{t.window}</label>
                      <div className="row">
                        <span className="muted small">{t.from}</span>
                        <input className="input" type="time" value={isoToTime(d.window_start)} onChange={(e) => patch(i, { window_start: timeToIso(e.target.value) })} />
                        <span className="muted small">{t.to}</span>
                        <input className="input" type="time" value={isoToTime(d.window_end)} onChange={(e) => patch(i, { window_end: timeToIso(e.target.value) })} />
                      </div>
                      <label className="lbl">{t.priority}</label>
                      <div className="seg">
                        {[t.prioNormal, t.prioHigh, t.prioUrgent].map((lbl, p) => (
                          <button key={p} className={d.priority === p ? "on" : ""} onClick={() => patch(i, { priority: p })}>{lbl}</button>
                        ))}
                      </div>
                      <div className="row">
                        <label className="lbl grow">{t.stopTime}</label>
                        <input className="input num" style={{ width: 90 }} type="number" min={0} max={60} value={Math.round(d.service_s / 60)}
                          onChange={(e) => patch(i, { service_s: Math.max(0, Number(e.target.value)) * 60 })} />
                      </div>
                      <button className="btn sm danger" onClick={() => remove(i)}><Trash size={18} /> {t.delete}</button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>

        {user.role === "dispatcher" && drivers.length > 0 && (
          <div style={{ marginTop: 10 }}>
            <label className="lbl">{t.assignTo}</label>
            <div className="chips" role="group" aria-label={t.drivers}>
              <button type="button" className={`chip ${picked.length === 0 ? "on" : ""}`} onClick={() => setPicked([])}>{t.myself}</button>
              {drivers.map((d) => (
                <button type="button" key={d.id} className={`chip ${picked.includes(d.id) ? "on" : ""}`} aria-pressed={picked.includes(d.id)}
                  onClick={() => setPicked((p) => (p.includes(d.id) ? p.filter((x) => x !== d.id) : [...p, d.id]))}>
                  {d.name}{d.has_push ? " ·" : ""}
                </button>
              ))}
            </div>
          </div>
        )}
        <label className="row small" style={{ margin: "10px 0", gap: 10, minHeight: 32 }}>
          <input type="checkbox" checked={settings.returnToStart} onChange={(e) => update({ returnToStart: e.target.checked })} style={{ width: 20, height: 20 }} />
          {t.returnToStart}
        </label>
        <button className="btn primary block" disabled={!draft.start || !draft.deliveries.length || !!busy} onClick={optimize}>
          {picked.length >= 2 ? t.dispatchBtn(picked.length) : t.optimize}
        </button>
      </div>
      {busy && (
        <div className="overlay-center">
          <div className="stack" style={{ alignItems: "center" }}><div className="spinner" /><div>{busy}</div></div>
        </div>
      )}
    </>
  );
}

/** Ligne qu'on glisse vers la gauche pour supprimer. */
function SwipeRow({ children, onDelete }: { children: React.ReactNode; onDelete: () => void }) {
  const [dx, setDx] = useState(0);
  const start = useRef<{ x: number; y: number } | null>(null);
  return (
    <div style={{ position: "relative", overflow: "hidden" }}
      onTouchStart={(e) => { start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }}
      onTouchMove={(e) => {
        if (!start.current) return;
        const ddx = e.touches[0].clientX - start.current.x;
        if (Math.abs(ddx) > Math.abs(e.touches[0].clientY - start.current.y)) setDx(Math.min(0, ddx));
      }}
      onTouchEnd={() => { if (dx < -120) onDelete(); setDx(0); start.current = null; }}>
      <div style={{ position: "absolute", inset: 0, background: "var(--err)", display: "flex", alignItems: "center", justifyContent: "flex-end", paddingRight: 16, opacity: dx < 0 ? 1 : 0 }}>
        <Trash />
      </div>
      <div style={{ transform: `translateX(${dx}px)`, background: "var(--surface)" }}>{children}</div>
    </div>
  );
}
