// Suivi en direct pour le répartiteur ou le client (#/suivi/{id}).
import { useEffect, useRef, useState } from "react";
import { api, socketUrl, type Tour } from "../api";
import { useApp } from "../app-context";
import type { MapController } from "../map/controller";
import { allPoints, fullRoute, markers } from "./common";

export default function Track({ ctl, tour: initial, trackToken }: { ctl: MapController; tour: Tour; trackToken?: string }) {
  const { t, fmtTime } = useApp();
  const [tour, setTour] = useState(initial);
  const [last, setLast] = useState<{ lat: number; lon: number; speed: number; at: Date } | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const target = useRef<{ lng: number; lat: number; bearing: number } | null>(null);
  const shown = useRef<{ lng: number; lat: number; bearing: number } | null>(null);

  useEffect(() => {
    ctl.leaveNavigation();
    ctl.setStops(markers(tour));
    ctl.setRoute(fullRoute(tour));
    ctl.fit(allPoints(tour), { pitch: 40, bottom: 260 });
  }, [ctl, tour]);

  useEffect(() => {
    const sock = new WebSocket(socketUrl(initial.id, trackToken));
    sock.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.type === "position") {
        target.current = { lng: m.lon, lat: m.lat, bearing: m.heading ?? 0 };
        setLast({ lat: m.lat, lon: m.lon, speed: m.speed ?? 0, at: new Date() });
      } else if (m.type === "notification") {
        setNotes((n) => [m.text, ...n].slice(0, 5));
      } else if (m.type === "delivery") {
        (trackToken ? api.track(initial.id, trackToken) : api.tour(initial.id)).then(setTour).catch(() => undefined);
      }
    };
    // Interpolation douce entre deux positions reçues.
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const tg = target.current;
      if (!tg) return;
      const s = shown.current ?? tg;
      const k = 0.08;
      const next = { lng: s.lng + (tg.lng - s.lng) * k, lat: s.lat + (tg.lat - s.lat) * k, bearing: tg.bearing };
      shown.current = next;
      ctl.vehicle.setScaleBoost(6);
      ctl.setVehicle(next);
    };
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); sock.close(); };
  }, [ctl, initial.id, trackToken]);

  const done = tour.deliveries.filter((d) => d.status !== "pending").length;

  return (
    <div className="sheet">
      <div className="grabber" />
      <h1>{t.tracking}</h1>
      <div className="muted small">{tour.name} · {done}/{tour.deliveries.length}</div>
      <p className="num">{last ? `${Math.round(last.speed * 3.6)} km/h · ${fmtTime(last.at)}` : t.waitingDriver}</p>
      {notes.map((n, i) => <div key={i} className="saving" style={{ marginTop: 6 }}>{t.notification} : {n}</div>)}
    </div>
  );
}
