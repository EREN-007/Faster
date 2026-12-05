import { useEffect, useState } from "react";
import { api, type Tour } from "../api";
import { useApp } from "../app-context";
import type { MapController } from "../map/controller";
import { Back, Pencil, Play, Share } from "../icons";
import { allPoints, fullRoute, markers, ordered } from "./common";

export default function Result({ ctl, tour, onStart, onEdit, onBack }: {
  ctl: MapController; tour: Tour; onStart: (t: Tour) => void; onEdit: () => void; onBack: () => void;
}) {
  const { t, fmtDist, fmtDur, fmtTime, toast, settings } = useApp();
  const [starting, setStarting] = useState(false);
  const plan = tour.plan;

  useEffect(() => {
    ctl.leaveNavigation();
    ctl.setStops(markers(tour));
    ctl.fit(allPoints(tour), { pitch: 35, bottom: 360 });
    // Animation : la route se dessine d'un arrêt à l'autre.
    const route = fullRoute(tour);
    if (route.length > 1) setTimeout(() => ctl.drawRoute(route, 1500), 500);
  }, [ctl, tour]);

  if (!plan) {
    return (
      <div className="sheet"><div className="grabber" /><p>{t.optimizing}</p>
        <button className="btn primary block" onClick={() => api.optimize(tour.id, { winter: settings.winter }).then((tr) => onStart(tr))}>{t.optimize}</button>
      </div>
    );
  }

  const savedMin = Math.round(plan.savings.time_s / 60);
  const list = ordered(tour);

  const share = async () => {
    const url = `${location.origin}${import.meta.env.BASE_URL}#/tournee/${tour.id}`;
    const text = t.shareText(list.length, url);
    try {
      if (navigator.share) await navigator.share({ title: tour.name, text, url });
      else { await navigator.clipboard.writeText(url); toast(t.copied); }
    } catch { /* annulé */ }
  };

  const start = async () => {
    setStarting(true);
    try {
      onStart(await api.start(tour.id));
    } catch (e) {
      toast(String(e));
      setStarting(false);
    }
  };

  return (
    <>
      <div className="topbar">
        <button className="icon-btn" onClick={onBack} aria-label="Retour"><Back /></button>
      </div>
      <div className="sheet">
        <div className="grabber" />
        <h1>{t.result}</h1>
        <div className="muted small">{tour.name} · {t.method} : {plan.method} · {t.computedIn(plan.timings_ms.total)}</div>
        <div className="stats">
          <div className="stat"><div className="v">{fmtDur(plan.summary.total_time_s)}</div><div className="k">{t.totalTime}</div></div>
          <div className="stat"><div className="v">{fmtDist(plan.summary.distance_m)}</div><div className="k">{t.distance}</div></div>
          <div className="stat hl"><div className="v">{savedMin > 0 ? `−${savedMin} min` : "0"}</div><div className="k">{t.saved}</div></div>
        </div>
        <div className="saving">
          {savedMin > 0 || plan.savings.distance_m > 50 ? t.youSave(savedMin, fmtDist(plan.savings.distance_m)) : t.alreadyOptimal}
        </div>
        <div className="sheet-scroll" style={{ marginTop: 10, maxHeight: 210 }}>
          <ul className="list">
            <li className="item">
              <div className="pill start">D</div>
              <div className="grow"><div className="title">{tour.start.label}</div></div>
              <div className="num muted">{fmtTime(plan.start_time)}</div>
            </li>
            {list.map((d, i) => {
              const s = plan.stops[plan.delivery_ids.indexOf(d.id)];
              return (
                <li key={d.id} className="item">
                  <div className={`pill ${d.status === "delivered" ? "ok" : d.status !== "pending" ? "err" : s?.late ? "warn" : ""}`}>{d.status === "delivered" ? "✓" : i + 1}</div>
                  <div className="grow">
                    <div className="title">{d.customer_name || d.address}</div>
                    <div className="sub">{d.customer_name ? d.address : d.note}</div>
                  </div>
                  <div className="num" style={{ textAlign: "right" }}>
                    {d.eta ? fmtTime(d.eta) : "—"}
                    {s?.late && <div className="tag">{t.late}</div>}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn" onClick={onEdit} aria-label={t.modify}><Pencil size={20} /></button>
          <button className="btn" onClick={share} aria-label={t.share}><Share size={20} /></button>
          <button className="btn primary grow" onClick={start} disabled={starting || tour.status === "done"}>
            <Play size={20} /> {t.startTour}
          </button>
        </div>
      </div>
    </>
  );
}
