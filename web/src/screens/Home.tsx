import { useEffect, useState } from "react";
import { api, type Tour, type User } from "../api";
import { useApp } from "../app-context";
import type { MapController } from "../map/controller";
import { Gear, List, Plus } from "../icons";

export default function Home({ ctl, user, onNew, onOpen, onBoard, onSettings }: {
  ctl: MapController; user: User; onNew: () => void; onOpen: (t: Tour) => void; onBoard: () => void; onSettings: () => void;
}) {
  const { t, fmtDist, fmtDur, settings } = useApp();
  const [tours, setTours] = useState<Tour[] | null>(null);

  useEffect(() => {
    api.tours().then(setTours).catch(() => setTours([]));
    ctl.setRoute(null);
    ctl.setStops([]);
    ctl.leaveNavigation();
    // Carte 3D de Moncton en arrière-plan, légèrement inclinée.
    ctl.map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
    ctl.map.flyTo({ center: [-64.7782, 46.0878], zoom: 14.2, pitch: settings.battery ? 0 : 55, bearing: -25, duration: 1600 });
  }, [ctl]); // eslint-disable-line react-hooks/exhaustive-deps

  const locale = settings.lang === "fr" ? "fr-CA" : "en-CA";

  return (
    <>
      <div className="topbar">
        <div className="brand">{t.appName} <b>Moncton</b></div>
        <div className="grow" />
        {user.role === "dispatcher" && <button className="icon-btn" onClick={onBoard} aria-label={t.board} title={t.board}><List /></button>}
        <button className="icon-btn" onClick={onSettings} aria-label={t.settings}><Gear /></button>
      </div>
      <button className="fab" onClick={onNew} aria-label={t.addDelivery}><Plus size={30} /></button>
      <div className="sheet">
        <div className="grabber" />
        <button className="btn primary block" onClick={onNew}><Plus /> {t.newTour}</button>
        <h2>{t.recentTours}</h2>
        <div className="sheet-scroll" style={{ maxHeight: 220 }}>
          {tours === null && <div className="spinner" style={{ margin: "12px auto" }} />}
          {tours?.length === 0 && <p className="muted">{t.noTours}</p>}
          <ul className="list">
            {tours?.map((tr) => (
              <li key={tr.id} className="item" onClick={() => onOpen(tr)} style={{ cursor: "pointer" }}>
                <div className={`pill ${tr.status === "done" ? "ok" : ""}`}>{tr.deliveries.length}</div>
                <div className="grow">
                  <div className="title">{tr.name}</div>
                  {user.role === "dispatcher" && tr.driver_name && tr.user_id !== user.id && <div className="sub">{tr.driver_name}</div>}
                  <div className="sub num">
                    {new Date(tr.created_at).toLocaleDateString(locale, { day: "numeric", month: "short" })}
                    {" · "}{tr.total_distance_m ? fmtDist(tr.total_distance_m) : "—"}
                    {" · "}{tr.total_duration_s ? fmtDur(tr.total_duration_s) : "—"}
                  </div>
                </div>
                {tr.status === "active" && <span className="tag blue">●</span>}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </>
  );
}
