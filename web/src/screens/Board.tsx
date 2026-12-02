// Tableau de bord du répartiteur : toutes les tournées en cours, positions en direct.
import { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import { api, boardSocketUrl, type Tour } from "../api";
import { useApp } from "../app-context";
import { driverColor, type MapController } from "../map/controller";
import { Back } from "../icons";
import { fullRoute } from "./common";

interface Live { lat: number; lon: number; speed: number; at: number }

export default function Board({ ctl, onOpen, onBack }: { ctl: MapController; onOpen: (t: Tour) => void; onBack: () => void }) {
  const { t, fmtTime } = useApp();
  const [tours, setTours] = useState<Tour[]>([]);
  const [live, setLive] = useState<Record<number, Live>>({});
  const [feed, setFeed] = useState<string[]>([]);
  const markers = useRef(new Map<number, maplibregl.Marker>());

  const load = () => api.tours("?status=planned,active&limit=100").then(setTours).catch(() => undefined);

  useEffect(() => {
    load();
    ctl.leaveNavigation();
    ctl.setRoute(null);
    ctl.setStops([]);
    const sock = new WebSocket(boardSocketUrl());
    sock.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.type === "position") setLive((l) => ({ ...l, [m.tour_id]: { lat: m.lat, lon: m.lon, speed: m.speed ?? 0, at: Date.now() } }));
      else if (m.type === "notification") setFeed((f) => [`#${m.tour_id} · ${m.text}`, ...f].slice(0, 6));
      else if (m.type === "delivery" || m.type === "status" || m.type === "rerouted") load();
    };
    const mk = markers.current;
    return () => {
      sock.close();
      ctl.setMultiRoutes([]);
      mk.forEach((x) => x.remove());
      mk.clear();
    };
  }, [ctl]); // eslint-disable-line react-hooks/exhaustive-deps

  // Routes de toutes les tournées, colorées par livreur.
  useEffect(() => {
    Promise.all(tours.map((tr) => api.tour(tr.id))).then((full) => {
      ctl.setMultiRoutes(full.map((tr) => ({ coords: fullRoute(tr), color: driverColor(tr.user_id) })));
      const pts = full.flatMap((tr) => tr.deliveries.map((d) => [d.lon, d.lat] as [number, number]));
      if (pts.length) ctl.fit(pts, { pitch: 25, bottom: 340 });
    }).catch(() => undefined);
  }, [ctl, tours]);

  // Un véhicule par livreur, déplacé à chaque position reçue.
  useEffect(() => {
    tours.forEach((tr) => {
      const p = live[tr.id];
      if (!p) return;
      let m = markers.current.get(tr.id);
      if (!m) {
        const el = document.createElement("div");
        el.className = "board-car";
        el.style.setProperty("--c", driverColor(tr.user_id));
        el.textContent = (tr.driver_name ?? "?").slice(0, 1).toUpperCase();
        m = new maplibregl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(ctl.map);
        markers.current.set(tr.id, m);
      }
      m.setLngLat([p.lon, p.lat]);
    });
  }, [ctl, live, tours]);

  return (
    <>
      <div className="topbar"><button className="icon-btn" onClick={onBack} aria-label="Retour"><Back /></button></div>
      <div className="sheet">
        <div className="grabber" />
        <h1>{t.board}</h1>
        <div className="muted small">{t.activeTours} : {tours.length}</div>
        <div className="sheet-scroll" style={{ marginTop: 8, maxHeight: 260 }}>
          {tours.length === 0 && <p className="muted">{t.noActive}</p>}
          <ul className="list">
            {tours.map((tr) => {
              const done = tr.deliveries.filter((d) => d.status !== "pending").length;
              const p = live[tr.id];
              return (
                <li key={tr.id} className="item" style={{ cursor: "pointer" }} onClick={() => onOpen(tr)}>
                  <div className="pill" style={{ background: driverColor(tr.user_id), color: "#0b0f14" }}>{done}/{tr.deliveries.length}</div>
                  <div className="grow">
                    <div className="title">{tr.driver_name ?? "—"}</div>
                    <div className="sub">{tr.name}</div>
                  </div>
                  <div className="num small" style={{ textAlign: "right" }}>
                    {p ? `${Math.round(p.speed * 3.6)} km/h` : tr.status === "active" ? "…" : "—"}
                    {p && <div className="muted">{fmtTime(new Date(p.at))}</div>}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
        {feed.map((f, i) => <div key={i} className="saving small" style={{ marginTop: 6 }}>{f}</div>)}
      </div>
    </>
  );
}
