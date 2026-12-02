import { useEffect } from "react";
import type { Dispatch, Tour } from "../api";
import { useApp } from "../app-context";
import { driverColor, type MapController, type StopMarker } from "../map/controller";
import { Home, List } from "../icons";
import { fullRoute, ordered } from "./common";

export default function DispatchResult({ ctl, dispatch, onOpen, onBoard, onHome }: {
  ctl: MapController; dispatch: Dispatch; onOpen: (t: Tour) => void; onBoard: () => void; onHome: () => void;
}) {
  const { t, fmtDist, fmtDur, fmtTime } = useApp();

  useEffect(() => {
    ctl.leaveNavigation();
    ctl.setRoute(null);
    const marks: StopMarker[] = [];
    const pts: [number, number][] = [];
    dispatch.tours.forEach((tr) => {
      const color = driverColor(tr.user_id);
      ordered(tr).forEach((d, i) => {
        marks.push({ key: `t${tr.id}d${d.id}`, lngLat: [d.lon, d.lat], label: String(i + 1), state: "pending", color });
        pts.push([d.lon, d.lat]);
      });
    });
    const s = dispatch.tours[0]?.start;
    if (s) { marks.push({ key: "start", lngLat: [s.lon, s.lat], label: "D", state: "start" }); pts.push([s.lon, s.lat]); }
    ctl.setStops(marks);
    ctl.setMultiRoutes(dispatch.tours.map((tr) => ({ coords: fullRoute(tr), color: driverColor(tr.user_id) })));
    ctl.fit(pts, { pitch: 30, bottom: 380 });
    return () => ctl.setMultiRoutes([]);
  }, [ctl, dispatch]);

  const lastEnd = dispatch.tours.reduce<string | null>((acc, tr) => {
    const e = tr.plan?.summary.end_time ?? null;
    return !acc || (e && e > acc) ? e : acc;
  }, null);

  return (
    <div className="sheet">
      <div className="grabber" />
      <h1>{t.dispatchDone}</h1>
      <div className="muted small">{dispatch.name} · {t.method} : {dispatch.method} · {t.lastFinish} : {lastEnd ? fmtTime(lastEnd) : "—"}</div>
      <div className="sheet-scroll" style={{ marginTop: 10 }}>
        <ul className="list">
          {dispatch.tours.map((tr) => (
            <li key={tr.id} className="item" style={{ cursor: "pointer" }} onClick={() => onOpen(tr)}>
              <div className="pill" style={{ background: driverColor(tr.user_id), color: "#0b0f14" }}>{tr.deliveries.length}</div>
              <div className="grow">
                <div className="title">{tr.driver_name}</div>
                <div className="sub num">{fmtDur(tr.total_duration_s ?? 0)} · {fmtDist(tr.total_distance_m ?? 0)}</div>
              </div>
              <div className="num muted small">{tr.plan ? fmtTime(tr.plan.summary.end_time) : ""}</div>
            </li>
          ))}
        </ul>
      </div>
      <div className="row" style={{ marginTop: 12 }}>
        <button className="btn" onClick={onHome} aria-label={t.backHome}><Home size={20} /></button>
        <button className="btn primary grow" onClick={onBoard}><List size={20} /> {t.board}</button>
      </div>
    </div>
  );
}
