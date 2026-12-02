import { useCallback, useEffect, useRef, useState } from "react";
import { api, auth, type Dispatch, type DeliveryInput, type Point, type Tour, type TrafficInfo, type User } from "./api";
import { useApp } from "./app-context";
import { MapController } from "./map/controller";
import Home from "./screens/Home";
import Planner from "./screens/Planner";
import Result from "./screens/Result";
import Navigate from "./screens/Navigate";
import Summary from "./screens/Summary";
import SettingsSheet from "./screens/Settings";
import Track from "./screens/Track";
import Snow from "./screens/Snow";
import Login from "./screens/Login";
import DispatchResult from "./screens/DispatchResult";
import Board from "./screens/Board";

export interface Draft {
  name: string;
  start: Point | null;
  deliveries: DeliveryInput[];
  replaces?: number; // tournée à remplacer quand on modifie
}

type Screen = "home" | "plan" | "result" | "nav" | "summary" | "track" | "dispatch" | "board";

const emptyDraft = (): Draft => ({ name: "", start: null, deliveries: [] });

function routeFromHash(): { screen: Screen; id?: number; t?: string } {
  const m = location.hash.match(/^#\/(suivi|tournee)\/(\d+)(?:\?t=([\w-]+))?/);
  if (m) return { screen: m[1] === "suivi" ? "track" : "result", id: Number(m[2]), t: m[3] };
  return { screen: "home" };
}

export default function App() {
  const { settings, t, toast, update } = useApp();
  const mapEl = useRef<HTMLDivElement>(null);
  const [ctl, setCtl] = useState<MapController | null>(null);
  const initial = useRef(routeFromHash());
  const [screen, setScreen] = useState<Screen>(initial.current.screen);
  const [tour, setTour] = useState<Tour | null>(null);
  const [dispatch, setDispatch] = useState<Dispatch | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [showSettings, setShowSettings] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [traffic, setTraffic] = useState<TrafficInfo | null>(null);
  const publicTrack = initial.current.screen === "track" && !!initial.current.t;

  useEffect(() => {
    const c = new MapController();
    let alive = true;
    c.init(mapEl.current!)
      .then(() => { if (alive) setCtl(c); })
      .catch((e) => setMapError(String(e)));
    return () => { alive = false; c.destroy(); };
  }, []);

  // Session : jeton enregistré → profil.
  useEffect(() => {
    auth.onUnauthorized(() => { setUser(null); setScreen("home"); });
    if (!auth.token) { setAuthChecked(true); return; }
    api.me().then((u) => { setUser(u); update({ vehicle: u.vehicle }); })
      .catch(() => auth.set(null))
      .finally(() => setAuthChecked(true));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { ctl?.setBattery(settings.battery); }, [ctl, settings.battery]);
  useEffect(() => { ctl?.setVehicleKind(settings.vehicle); }, [ctl, settings.vehicle]);

  // Circulation en temps réel : rafraîchie toutes les 60 s.
  const refreshTraffic = useCallback(() => {
    api.traffic().then((tr) => { setTraffic(tr); ctl?.setTraffic(tr); }).catch(() => undefined);
  }, [ctl]);
  useEffect(() => {
    if (!ctl || !user) return;
    refreshTraffic();
    const id = setInterval(refreshTraffic, 60_000);
    return () => clearInterval(id);
  }, [ctl, user, refreshTraffic]);

  // Lien partagé : #/tournee/12, ou #/suivi/12?t=… (suivi client, sans connexion)
  useEffect(() => {
    const r = initial.current;
    if (!r.id) return;
    if (r.t) api.track(r.id, r.t).then(setTour).catch(() => toast(t.error));
    else if (user) api.tour(r.id).then(setTour).catch(() => { setScreen("home"); toast(t.error); });
  }, [user]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = useCallback((s: Screen, tr?: Tour | null) => {
    if (tr !== undefined) setTour(tr);
    setScreen(s);
    if (s === "home") history.replaceState(null, "", "#/");
    else if (s === "result" && tr) history.replaceState(null, "", `#/tournee/${tr.id}`);
  }, []);

  const editTour = useCallback((tr: Tour) => {
    setDraft({
      name: tr.name,
      start: tr.start,
      deliveries: [...tr.deliveries]
        .sort((a, b) => (a.optimized_rank ?? 0) - (b.optimized_rank ?? 0))
        .map(({ address, lat, lon, customer_name, phone, note, window_start, window_end, priority, service_s }) => ({
          address, lat, lon, customer_name, phone, note, window_start, window_end, priority, service_s,
        })),
      replaces: tr.status === "planned" ? tr.id : undefined,
    });
    setScreen("plan");
  }, []);

  // Les listes ne contiennent pas le plan : on recharge la tournée complète avant de l'ouvrir.
  const openTour = useCallback((tr: Tour) => {
    api.tour(tr.id).then((full) => go(full.status === "done" ? "summary" : "result", full)).catch(() => toast(t.error));
  }, [go, toast, t]);

  const logout = () => {
    auth.set(null);
    setUser(null);
    setShowSettings(false);
    go("home", null);
  };

  const needLogin = authChecked && !user && !publicTrack;

  return (
    <div className="app">
      <div ref={mapEl} className="map" />
      {settings.snowFx && <Snow />}
      {(!ctl || !authChecked) && !mapError && <div className="overlay-center"><div className="spinner" /></div>}
      {mapError && <div className="overlay-center"><div className="sheet" style={{ position: "static" }}>{t.error}: {mapError}</div></div>}

      {ctl && needLogin && <Login ctl={ctl} onLogged={(u) => { setUser(u); update({ vehicle: u.vehicle }); }} />}
      {ctl && user && screen === "home" && (
        <Home ctl={ctl} user={user} onNew={() => { setDraft(emptyDraft()); setScreen("plan"); }}
          onOpen={openTour}
          onBoard={() => setScreen("board")}
          onSettings={() => setShowSettings(true)} />
      )}
      {ctl && user && screen === "plan" && (
        <Planner ctl={ctl} user={user} draft={draft} setDraft={setDraft} onBack={() => go("home")}
          onOptimized={(tr) => go("result", tr)}
          onDispatched={(d) => { setDispatch(d); setScreen("dispatch"); }} />
      )}
      {ctl && user && screen === "result" && tour && (
        <Result ctl={ctl} tour={tour} onStart={(tr) => go("nav", tr)} onEdit={() => editTour(tour)} onBack={() => go("home")} />
      )}
      {ctl && user && screen === "nav" && tour && (
        <Navigate ctl={ctl} tour={tour} setTour={setTour} traffic={traffic} onTrafficChanged={refreshTraffic}
          onFinish={(tr) => go("summary", tr)} onSettings={() => setShowSettings(true)} onExit={() => go("result")} />
      )}
      {ctl && user && screen === "summary" && tour && <Summary ctl={ctl} tour={tour} onHome={() => go("home", null)} />}
      {ctl && user && screen === "dispatch" && dispatch && (
        <DispatchResult ctl={ctl} dispatch={dispatch} onOpen={openTour} onBoard={() => setScreen("board")} onHome={() => go("home")} />
      )}
      {ctl && user && screen === "board" && <Board ctl={ctl} onOpen={openTour} onBack={() => go("home")} />}
      {ctl && screen === "track" && tour && <Track ctl={ctl} tour={tour} trackToken={initial.current.t} />}

      {showSettings && (
        <SettingsSheet onClose={() => setShowSettings(false)} demo={ctl?.isDemo() ?? false} styleSource={ctl?.styleSource}
          user={user} onLogout={logout} />
      )}
    </div>
  );
}
