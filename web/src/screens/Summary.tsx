import { useEffect } from "react";
import type { Tour } from "../api";
import { useApp } from "../app-context";
import type { MapController } from "../map/controller";
import { FileDown, Flag, Home } from "../icons";
import { allPoints, fullRoute, markers, ordered } from "./common";

export default function Summary({ ctl, tour, onHome }: { ctl: MapController; tour: Tour; onHome: () => void }) {
  const { t, fmtDist, fmtDur, fmtTime, settings } = useApp();
  const ok = tour.deliveries.filter((d) => d.status === "delivered").length;
  const failed = tour.deliveries.length - ok;
  const started = tour.started_at ? new Date(tour.started_at) : null;
  const finished = tour.finished_at ? new Date(tour.finished_at) : new Date();
  const elapsed = started ? (finished.getTime() - started.getTime()) / 1000 : tour.total_duration_s ?? 0;
  const savedKm = tour.plan ? tour.plan.savings.distance_m : 0;
  const locale = settings.lang === "fr" ? "fr-CA" : "en-CA";

  useEffect(() => {
    ctl.leaveNavigation();
    ctl.setStops(markers(tour));
    ctl.setRoute(null, fullRoute(tour));
    ctl.fit(allPoints(tour), { pitch: 30, bottom: 380 });
  }, [ctl, tour]);

  return (
    <>
      <div className="sheet">
        <div className="grabber" />
        <div className="row"><Flag style={{ color: "var(--ok)" }} /><h1>{t.tourDone}</h1></div>
        <div className="muted small">{tour.name}</div>
        <div className="stats">
          <div className="stat hl"><div className="v">{ok}</div><div className="k">{t.success}</div></div>
          <div className="stat"><div className="v" style={{ color: failed ? "var(--err)" : undefined }}>{failed}</div><div className="k">{t.failed}</div></div>
          <div className="stat"><div className="v">{fmtDur(elapsed)}</div><div className="k">{t.totalDuration}</div></div>
          <div className="stat"><div className="v">{fmtDist(tour.total_distance_m ?? 0)}</div><div className="k">{t.distance}</div></div>
          <div className="stat hl" style={{ gridColumn: "span 2" }}><div className="v">{fmtDist(savedKm)}</div><div className="k">{t.kmSaved}</div></div>
        </div>
        <div className="row">
          <button className="btn" onClick={() => window.print()}><FileDown size={20} /> {t.exportPdf}</button>
          <button className="btn primary grow" onClick={onHome}><Home size={20} /> {t.backHome}</button>
        </div>
      </div>

      {/* Rapport imprimable → « Enregistrer en PDF » */}
      <div className="print-only">
        <h1>{t.report} — {tour.name}</h1>
        <p>{t.date} : {new Date(tour.created_at).toLocaleString(locale)} · {t.success} : {ok} · {t.failed} : {failed} · {t.distance} : {fmtDist(tour.total_distance_m ?? 0)} · {t.totalDuration} : {fmtDur(elapsed)}</p>
        <table>
          <thead><tr><th>#</th><th>{t.customer}</th><th>Adresse</th><th>{t.arrival}</th><th>{t.status}</th><th>{t.code}</th></tr></thead>
          <tbody>
            {ordered(tour).map((d, i) => (
              <tr key={d.id}>
                <td>{i + 1}</td><td>{d.customer_name}</td><td>{d.address}</td>
                <td>{d.completed_at ? fmtTime(d.completed_at) : "—"}</td>
                <td>{d.status === "delivered" ? t.delivered : d.status === "pending" ? t.pending : t.absent}</td>
                <td>{d.proof?.code ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
