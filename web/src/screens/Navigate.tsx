import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, socketUrl, type Delivery, type DeliveryStatus, type Tour, type TrafficInfo } from "../api";
import { useApp } from "../app-context";
import type { MapController } from "../map/controller";
import { haversine, type LngLat } from "../nav/geometry";
import { NavSession } from "../nav/session";
import { Voice } from "../nav/voice";
import { Alert, Compass, Gear, List, ManeuverArrow, Mute, Refresh, Volume, X } from "../icons";
import { markers, ordered, vibrate } from "./common";
import StopSheet from "./StopSheet";

interface Hud {
  type: string;
  modifier: string;
  dist: number;
  street: string;
  then: string;
  speedKmh: number;
  limit: number;
  remainingS: number;
  remainingM: number;
  stopIndex: number;
}

const ARRIVE_M = 25;

export default function Navigate({ ctl, tour, setTour, traffic, onTrafficChanged, onFinish, onSettings, onExit }: {
  ctl: MapController;
  tour: Tour;
  setTour: (t: Tour) => void;
  traffic: TrafficInfo | null;
  onTrafficChanged: () => void;
  onFinish: (t: Tour) => void;
  onSettings: () => void;
  onExit: () => void;
}) {
  const { t, settings, fmtDist, fmtDur, fmtTime, toast, update } = useApp();
  const [hud, setHud] = useState<Hud | null>(null);
  const [arrived, setArrived] = useState<Delivery | null>(null);
  const [showList, setShowList] = useState(false);
  const [rerouting, setRerouting] = useState(false);
  const [following, setFollowing] = useState(true);
  const [jamAhead, setJamAhead] = useState(false);
  const dismissedVersion = useRef(-1);

  const session = useRef<NavSession | null>(null);
  const tourRef = useRef(tour);
  const voice = useRef(new Voice());
  const speed = useRef(0);
  const paused = useRef(true);
  const followRef = useRef(true);
  const gpsFix = useRef<{ pos: LngLat; speed: number; at: number } | null>(null);
  const offRoute = useRef(0);
  const ws = useRef<WebSocket | null>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  tourRef.current = tour;

  const total = tour.deliveries.length;
  const doneCount = useMemo(() => tour.deliveries.filter((d) => d.status !== "pending").length, [tour]);

  voice.current.enabled = settings.voice;
  voice.current.volume = settings.volume;
  voice.current.lang = settings.lang;

  const refreshMarkers = useCallback((tr: Tour) => {
    ctl.setStops(markers(tr, { nextId: session.current?.currentDeliveryId ?? undefined }));
  }, [ctl]);

  const refreshRoute = useCallback(() => {
    const s = session.current;
    if (!s) return;
    ctl.setRoute(s.aheadCoords(), s.doneCoords());
  }, [ctl]);

  // ----------------------------------------------------------- recalcul
  const reroute = useCallback(async (reason?: string) => {
    const s = session.current;
    if (!s || rerouting) return;
    const pending = tourRef.current.deliveries.filter((d) => d.status === "pending");
    if (!pending.length) return;
    setRerouting(true);
    if (reason) toast(reason);
    try {
      const { pos } = s.pose();
      const tr = await api.reroute(tourRef.current.id, pos[1], pos[0], settingsRef.current.winter);
      session.current = new NavSession(tr.plan!);
      voice.current.reset();
      setTour(tr);
      refreshMarkers(tr);
      await ctl.crossfadeRoute(session.current.aheadCoords());
      toast(t.rerouted);
    } catch (e) {
      toast(`${t.error} : ${(e as Error).message}`);
    } finally {
      setRerouting(false);
      offRoute.current = 0;
    }
  }, [ctl, refreshMarkers, rerouting, setTour, t, toast]);

  // ------------------------------------------------------ initialisation
  useEffect(() => {
    if (!tour.plan) return;
    const s = new NavSession(tour.plan);
    session.current = s;
    refreshMarkers(tour);
    refreshRoute();
    const { pos, bearing } = s.pose();
    const night = new Date().getHours() < 7 || new Date().getHours() >= 17;
    ctl.setNight(night);
    ctl.setVehicle({ lng: pos[0], lat: pos[1], bearing });
    ctl.enterNavigation({ lng: pos[0], lat: pos[1], bearing }).then(() => {
      paused.current = false;
      const first = s.leg.steps[0];
      if (first) voice.current.speak(settingsRef.current.lang === "fr" ? first.instruction_fr : first.instruction_en);
    });

    // Position en continu vers le serveur (WebSocket) + notifications client.
    const sock = new WebSocket(socketUrl(tour.id));
    ws.current = sock;
    sock.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type === "notification") toast(`${t.notification} : ${msg.text}`);
    };
    return () => {
      paused.current = true;
      sock.close();
      ctl.leaveNavigation();
      if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------- GPS réel
  useEffect(() => {
    if (settings.simulate || !navigator.geolocation) return;
    const id = navigator.geolocation.watchPosition(
      (p) => { gpsFix.current = { pos: [p.coords.longitude, p.coords.latitude], speed: p.coords.speed ?? 0, at: performance.now() }; },
      () => toast("GPS indisponible"),
      { enableHighAccuracy: true, maximumAge: 1000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [settings.simulate, toast]);

  // ---------------------------------------------------- boucle principale
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let lastHud = 0;
    let lastSend = 0;
    let lastRoute = 0;
    const frameMin = settingsRef.current.battery ? 1000 / 30 : 0; // 30 images/s en économie de batterie

    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (now - last < frameMin) return;
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const s = session.current;
      if (!s || paused.current || s.finished) return;
      const cfg = settingsRef.current;
      const next = s.nextStep();
      const cur = s.currentStep();
      const limitKmh = cur?.speed_limit || 50;

      if (cfg.simulate) {
        // Conduite simulée : vitesse limite, ralentit avant les virages et l'arrivée.
        let target = (limitKmh * 0.95) / 3.6;
        if (next && next.step.type !== "arrive" && next.step.modifier !== "straight") target = Math.min(target, 5 + next.dist * 0.12);
        const left = s.leg.poly.length - s.d;
        target = Math.min(target, 2 + left * 0.18);
        const acc = target > speed.current ? 2.6 : 4.5;
        speed.current += Math.sign(target - speed.current) * Math.min(Math.abs(target - speed.current), acc * dt * cfg.simSpeed);
        s.advance(speed.current * dt * cfg.simSpeed);
      } else if (gpsFix.current) {
        const fix = gpsFix.current;
        const p = s.leg.poly.project(fix.pos, s.d, 600);
        speed.current = fix.speed;
        if (p.offset > 50) {
          if (now - fix.at < 1500) offRoute.current += dt;
          if (offRoute.current > 3) reroute(t.offRoute);
        } else {
          offRoute.current = 0;
          s.d += (p.along - s.d) * Math.min(1, dt * 3); // interpolation entre deux positions GPS
        }
      }

      const { pos, bearing } = s.pose();
      ctl.setVehicle({ lng: pos[0], lat: pos[1], bearing });
      if (followRef.current) ctl.follow({ lng: pos[0], lat: pos[1], bearing }, speed.current, next?.dist ?? 1e9, dt);

      // Approche de l'arrêt : l'épingle grossit et pulse sur les 200 derniers mètres.
      const left = s.leg.poly.length - s.d;
      const id = s.currentDeliveryId;
      ctl.setApproach(id != null ? `d${id}` : null, left < 200 ? 1 - left / 200 : 0);

      if (next) voice.current.guide(`${s.li}:${next.index}`, next.step, next.dist, speed.current, cfg.units);

      if (now - lastRoute > 120) { lastRoute = now; ctl.setRoute(s.aheadCoords(), s.doneCoords()); }

      if (now - lastSend > 2000 && ws.current?.readyState === WebSocket.OPEN) {
        lastSend = now;
        ws.current.send(JSON.stringify({ type: "position", lat: pos[1], lon: pos[0], speed: speed.current, heading: bearing }));
      }

      const arrivedNow = cfg.simulate ? s.atEnd(1) : left < ARRIVE_M || (gpsFix.current && haversine(gpsFix.current.pos, s.leg.poly.coords[s.leg.poly.coords.length - 1]) < ARRIVE_M);
      if (arrivedNow) {
        paused.current = true;
        speed.current = 0;
        vibrate(80);
        const tr = tourRef.current;
        if (s.isReturnLeg || id == null) {
          api.finish(tr.id).then(onFinish).catch(() => onFinish(tr));
          return;
        }
        const d = tr.deliveries.find((x) => x.id === id) ?? null;
        voice.current.speak(cfg.lang === "fr" ? `Vous êtes arrivé. ${d?.customer_name ?? ""}` : `You have arrived. ${d?.customer_name ?? ""}`);
        setArrived(d);
      }

      if (now - lastHud > 100) {
        lastHud = now;
        const tr = tourRef.current;
        const service = (did: number) => tr.deliveries.find((x) => x.id === did)?.service_s ?? 0;
        const rem = s.remaining(service);
        const after = next ? s.stepAfter(next.index) : null;
        const done = tr.deliveries.filter((x) => x.status !== "pending").length;
        setHud({
          type: next?.step.type ?? "arrive",
          modifier: next?.step.modifier ?? "straight",
          dist: next?.dist ?? left,
          street: next ? (next.step.type === "arrive" ? (tr.deliveries.find((x) => x.id === id)?.address ?? "") : next.step.street) : "",
          then: after && after.type !== "arrive" && next && next.dist < 400 ? (cfg.lang === "fr" ? after.instruction_fr : after.instruction_en) : "",
          speedKmh: speed.current * 3.6,
          limit: limitKmh,
          remainingS: rem.duration,
          remainingM: rem.distance,
          stopIndex: Math.min(tr.deliveries.length, done + 1),
        });
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [ctl, onFinish, reroute, t]);

  // ------------------------------------------- circulation sur la route
  // Recalcul proposé quand un ralentissement apparaît sur les prochains kilomètres.
  useEffect(() => {
    const s = session.current;
    if (!traffic || !s || s.finished || traffic.version === dismissedVersion.current) return;
    if (traffic.version === tourRef.current.plan?.traffic_version) return; // déjà pris en compte au calcul
    const ahead = s.leg.poly.slice(s.d, s.d + 5000);
    const hit = traffic.features.some((f) =>
      (f.geometry as GeoJSON.LineString).coordinates.some((c) =>
        ahead.some((p) => haversine(p, c as LngLat) < 30)));
    setJamAhead(hit);
    if (hit) {
      voice.current.speak(settingsRef.current.lang === "fr" ? "Ralentissement signalé sur votre route." : "Slowdown reported on your route.");
    }
  }, [traffic]);

  const reportJam = async () => {
    const s = session.current;
    if (!s) return;
    const { pos } = s.leg.poly.at(s.d + 150);
    try {
      await api.reportTraffic({ lat: pos[1], lon: pos[0], level: "heavy", radius_m: 100, minutes: 45 });
      toast(t.jamReported);
      if (traffic) dismissedVersion.current = traffic.version + 1;
      onTrafficChanged();
    } catch (e) {
      toast(`${t.error} : ${(e as Error).message}`);
    }
  };

  // --------------------------------------------------------- statut arrêt
  const setStatus = async (d: Delivery, status: DeliveryStatus, proof?: { photo?: string; signature?: string; code?: string }) => {
    try {
      const upd = await api.updateDelivery(d.id, status, proof);
      const tr = { ...tourRef.current, deliveries: tourRef.current.deliveries.map((x) => (x.id === d.id ? upd : x)) };
      tourRef.current = tr;
      setTour(tr);
      if (status === "delivered") vibrate([40, 60, 40]);
      return tr;
    } catch (e) {
      toast(`${t.error} : ${(e as Error).message}`);
      return null;
    }
  };

  const completeCurrent = async (status: DeliveryStatus, proof?: { photo?: string; signature?: string; code?: string }) => {
    const d = arrived;
    const s = session.current;
    if (!d || !s) return;
    const tr = await setStatus(d, status, proof);
    if (!tr) return;
    setArrived(null);
    // L'épingle devient verte et s'efface (0,4 s).
    ctl.setStops(markers(tr, {}));
    s.nextLeg();
    voice.current.reset();
    if (s.finished || tr.deliveries.every((x) => x.status !== "pending") && !tr.return_to_start) {
      onFinish(await api.finish(tr.id).catch(() => tr));
      return;
    }
    refreshMarkers(tr);
    refreshRoute();
    paused.current = false;
  };

  /** Action depuis la liste (arrêt qui n'est pas le prochain) : on recalcule ensuite. */
  const listAction = async (d: Delivery, status: DeliveryStatus) => {
    const tr = await setStatus(d, status);
    if (!tr) return;
    if (d.id === session.current?.currentDeliveryId || tr.deliveries.some((x) => x.status === "pending")) await reroute();
    else onFinish(await api.finish(tr.id).catch(() => tr));
  };

  const recenter = () => {
    followRef.current = true;
    setFollowing(true);
  };

  useEffect(() => {
    const stop = () => { followRef.current = false; setFollowing(false); };
    ctl.map.on("dragstart", stop);
    return () => { ctl.map.off("dragstart", stop); };
  }, [ctl]);

  const etaFinal = hud ? new Date(Date.now() + hud.remainingS * 1000) : null;
  const unitSpeed = settings.units === "mi" ? 0.621371 : 1;

  return (
    <>
      {hud && (
        <div className="nav-top" role="status" aria-live="polite">
          <ManeuverArrow type={hud.type} modifier={hud.modifier} />
          <div className="grow">
            <div className="dist">{fmtDist(hud.dist)}</div>
            <div className="street">{hud.street || (hud.type === "arrive" ? t.arrivedAt : "")}</div>
            {hud.then && <div className="then">↳ {hud.then}</div>}
          </div>
        </div>
      )}
      <div className="nav-right-tools">
        <button className="icon-btn" onClick={onExit} aria-label={t.close}><X /></button>
        {!following && <button className="icon-btn" onClick={recenter} aria-label="Recentrer"><Compass /></button>}
        <button className="icon-btn" onClick={() => update({ voice: !settings.voice })} aria-label={t.voice}>
          {settings.voice ? <Volume /> : <Mute />}
        </button>
        <button className="icon-btn" onClick={() => reroute()} disabled={rerouting} aria-label={t.recalc}><Refresh /></button>
        <button className="icon-btn" onClick={reportJam} aria-label={t.reportJam} title={t.reportJam} style={{ color: "var(--warn)" }}><Alert /></button>
        <button className="icon-btn" onClick={onSettings} aria-label={t.settings}><Gear /></button>
      </div>
      {hud && (
        <div className="speedo">
          <div className="speed"><div><b>{Math.round(hud.speedKmh * unitSpeed)}</b><span>{settings.units === "mi" ? "mph" : "km/h"}</span></div></div>
          <div className={`limit ${hud.speedKmh > hud.limit + 5 ? "over" : ""}`}>{Math.round(hud.limit * unitSpeed)}</div>
        </div>
      )}
      {rerouting && <div className="reroute-banner"><Refresh size={18} /> {t.offRoute}</div>}
      {jamAhead && !rerouting && (
        <div className="traffic-banner" role="alert">
          <Alert size={18} /> <span className="grow" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{t.trafficAhead}</span>
          <button className="btn sm" onClick={() => { setJamAhead(false); dismissedVersion.current = traffic?.version ?? -1; reroute(); }}>{t.recalc}</button>
          <button className="icon-btn" style={{ width: 36, height: 36 }} aria-label={t.close}
            onClick={() => { setJamAhead(false); dismissedVersion.current = traffic?.version ?? -1; }}><X size={18} /></button>
        </div>
      )}

      {!arrived && hud && (
        <div className="sheet nav-bottom" onClick={() => setShowList(true)}
          onTouchStart={(e) => { (e.currentTarget as HTMLElement).dataset.y = String(e.touches[0].clientY); }}
          onTouchEnd={(e) => { const y0 = Number((e.currentTarget as HTMLElement).dataset.y); if (y0 - e.changedTouches[0].clientY > 30) setShowList(true); }}>
          <div className="grabber" />
          <div className="bar">
            <div className="grow">
              <div className="eta">{etaFinal ? fmtTime(etaFinal) : "—"}</div>
              <div className="nav-sub"><span>{t.stopOf(hud.stopIndex, total)}</span></div>
            </div>
            <div style={{ textAlign: "right" }}>
              <div className="num" style={{ fontSize: 18, fontWeight: 700 }}>{fmtDur(hud.remainingS)}</div>
              <div className="nav-sub"><span>{fmtDist(hud.remainingM)}</span></div>
            </div>
            <button className="icon-btn" aria-label={t.stops}><List /></button>
          </div>
        </div>
      )}

      {showList && (
        <div className="sheet" style={{ zIndex: 12 }}>
          <div className="grabber" />
          <div className="row"><h2 className="grow" style={{ margin: 0 }}>{t.stops} <span className="muted num">{doneCount}/{total}</span></h2>
            <button className="icon-btn" onClick={() => setShowList(false)} aria-label={t.close}><X /></button></div>
          <div className="sheet-scroll">
            <ul className="list">
              {ordered(tour).map((d, i) => (
                <StopRow key={d.id} d={d} index={i + 1} next={d.id === session.current?.currentDeliveryId}
                  onDelivered={() => listAction(d, "delivered")} onSkip={() => listAction(d, "skipped")} />
              ))}
            </ul>
          </div>
        </div>
      )}

      {arrived && (
        <StopSheet delivery={arrived} index={doneCount + 1} total={total}
          onDelivered={(proof) => completeCurrent("delivered", proof)}
          onAbsent={() => completeCurrent("absent")} />
      )}
    </>
  );
}

function StopRow({ d, index, next, onDelivered, onSkip }: { d: Delivery; index: number; next: boolean; onDelivered: () => void; onSkip: () => void }) {
  const { t, fmtTime } = useApp();
  const [dx, setDx] = useState(0);
  const x0 = useRef(0);
  const pill = d.status === "delivered" ? "ok" : d.status === "pending" ? "" : "err";
  const pending = d.status === "pending";
  return (
    <li className="item" style={{ transform: `translateX(${dx}px)` }}
      onTouchStart={(e) => { x0.current = e.touches[0].clientX; }}
      onTouchMove={(e) => pending && setDx(Math.max(-140, Math.min(140, e.touches[0].clientX - x0.current)))}
      onTouchEnd={() => { if (dx > 110) onDelivered(); else if (dx < -110) onSkip(); setDx(0); }}>
      <div className={`pill ${pill}`} aria-label={d.status}>{d.status === "delivered" ? "✓" : d.status === "pending" ? index : "✕"}</div>
      <div className="grow">
        <div className="title">{d.customer_name || d.address} {next && <span className="tag blue">●</span>}</div>
        <div className="sub">{d.address}</div>
      </div>
      <div className="num muted small">{d.eta && pending ? fmtTime(d.eta) : ""}</div>
      {pending && (
        <div className="row" style={{ gap: 4 }}>
          <button className="btn sm ghost" onClick={onSkip} title={t.skip} aria-label={t.skip}><X size={18} /></button>
          <button className="btn sm ok" onClick={onDelivered} title={t.delivered} aria-label={t.delivered}>✓</button>
        </div>
      )}
    </li>
  );
}
