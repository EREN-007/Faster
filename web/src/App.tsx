import { useCallback, useEffect, useRef, useState } from "react";
import { api, type DeliveryInput, type Point, type Tour } from "./api";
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

export interface Draft {
  name: string;
  start: Point | null;
  deliveries: DeliveryInput[];
  replaces?: number; // tournée à remplacer quand on modifie
}

type Screen = "home" | "plan" | "result" | "nav" | "summary" | "track";

const emptyDraft = (): Draft => ({ name: "", start: null, deliveries: [] });

function routeFromHash(): { screen: Screen; id?: number } {
  const m = location.hash.match(/^#\/(suivi|tournee)\/(\d+)/);
  if (m) return { screen: m[1] === "suivi" ? "track" : "result", id: Number(m[2]) };
  return { screen: "home" };
}

export default function App() {
  const { settings, t, toast } = useApp();
  const mapEl = useRef<HTMLDivElement>(null);
  const [ctl, setCtl] = useState<MapController | null>(null);
  const [screen, setScreen] = useState<Screen>(() => routeFromHash().screen);
  const [tour, setTour] = useState<Tour | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [showSettings, setShowSettings] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);

  useEffect(() => {
    const c = new MapController();
    let alive = true;
    c.init(mapEl.current!)
      .then(() => {
        if (alive) setCtl(c);
      })
      .catch((e) => setMapError(String(e)));
    return () => {
      alive = false;
      c.destroy();
    };
  }, []);

  useEffect(() => { ctl?.setBattery(settings.battery); }, [ctl, settings.battery]);
  useEffect(() => { ctl?.setVehicleKind(settings.vehicle); }, [ctl, settings.vehicle]);

  // Lien partagé : #/tournee/12 ou #/suivi/12
  useEffect(() => {
    const r = routeFromHash();
    if (r.id) api.tour(r.id).then(setTour).catch(() => { setScreen("home"); toast(t.error); });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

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

  return (
    <div className="app">
      <div ref={mapEl} className="map" />
      {settings.snowFx && <Snow />}
      {!ctl && !mapError && <div className="overlay-center"><div className="spinner" /></div>}
      {mapError && <div className="overlay-center"><div className="sheet" style={{ position: "static" }}>{t.error}: {mapError}</div></div>}

      {ctl && screen === "home" && (
        <Home ctl={ctl} onNew={() => { setDraft(emptyDraft()); setScreen("plan"); }}
          onOpen={(tr) => go(tr.status === "done" ? "summary" : "result", tr)}
          onSettings={() => setShowSettings(true)} />
      )}
      {ctl && screen === "plan" && (
        <Planner ctl={ctl} draft={draft} setDraft={setDraft} onBack={() => go("home")}
          onOptimized={(tr) => go("result", tr)} />
      )}
      {ctl && screen === "result" && tour && (
        <Result ctl={ctl} tour={tour} onStart={(tr) => go("nav", tr)} onEdit={() => editTour(tour)} onBack={() => go("home")} />
      )}
      {ctl && screen === "nav" && tour && (
        <Navigate ctl={ctl} tour={tour} setTour={setTour} onFinish={(tr) => go("summary", tr)}
          onSettings={() => setShowSettings(true)} onExit={() => go("result")} />
      )}
      {ctl && screen === "summary" && tour && <Summary ctl={ctl} tour={tour} onHome={() => go("home", null)} />}
      {ctl && screen === "track" && tour && <Track ctl={ctl} tour={tour} />}

      {showSettings && <SettingsSheet onClose={() => setShowSettings(false)} demo={ctl?.isDemo() ?? false} styleSource={ctl?.styleSource} />}
    </div>
  );
}
