import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { api, session, type Tour, type TrafficInfo, type User } from "./api";
import { AppProvider, useApp } from "./AppContext";
import { MapScene, type MapSceneRef, type Pin } from "./components/MapScene";
import { Loading } from "./components/ui";
import { onTourNotification, registerForPush } from "./push";
import { server } from "./config";
import Home from "./screens/Home";
import Login from "./screens/Login";
import Navigate, { type NavScene } from "./screens/Navigate";
import Planner from "./screens/Planner";
import Result from "./screens/Result";
import Summary from "./screens/Summary";
import { allPoints, fullRoute, pins } from "./tour";
import { C } from "./theme";

type Screen = "home" | "plan" | "result" | "nav" | "summary";

function Root() {
  const { settings, update } = useApp();
  const map = useRef<MapSceneRef>(null);
  const [ready, setReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [screen, setScreen] = useState<Screen>("home");
  const [tour, setTour] = useState<Tour | null>(null);
  const [scenePins, setPins] = useState<Pin[]>([]);
  const [route, setRoute] = useState<{ ahead: NavScene["ahead"] | null; done: NavScene["done"] | null }>({ ahead: null, done: null });
  const [vehicle, setVehicle] = useState<NavScene["vehicle"]>(null);
  const [traffic, setTraffic] = useState<TrafficInfo | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const loggedIn = useCallback((u: User) => {
    setUser(u);
    update({ vehicle: u.vehicle, lang: u.lang });
    registerForPush().catch(() => undefined); // jeton Expo enregistré sur le profil
  }, [update]);

  useEffect(() => {
    session.onUnauthorized(() => setUser(null));
    server.load().then(() => session.load()).then(async (tok) => {
      if (tok) await api.me().then(loggedIn).catch(() => session.set(null));
      setReady(true);
    });
  }, [loggedIn]);

  const open = useCallback(async (id: number) => {
    const full = await api.tour(id);
    setTour(full);
    setScreen(full.status === "done" ? "summary" : full.status === "active" ? "nav" : "result");
  }, []);

  // Toucher la notification « nouvelle tournée » ouvre directement la tournée.
  useEffect(() => onTourNotification((id) => { open(id).catch(() => undefined); }), [open]);

  // Circulation : rafraîchie toutes les 60 s.
  const refreshTraffic = useCallback(() => { api.traffic().then(setTraffic).catch(() => undefined); }, []);
  useEffect(() => {
    if (!user) return;
    refreshTraffic();
    const id = setInterval(refreshTraffic, 60_000);
    return () => clearInterval(id);
  }, [user, refreshTraffic]);

  // Scène de la carte selon l'écran.
  useEffect(() => {
    if (screen === "nav") return;
    setVehicle(null);
    if (screen === "home" || !tour) {
      setPins([]);
      setRoute({ ahead: null, done: null });
      if (screen === "home") setTimeout(() => map.current?.overview([-64.7782, 46.0878], 14), 300);
      return;
    }
    setPins(pins(tour));
    setRoute(screen === "summary" ? { ahead: null, done: fullRoute(tour) } : { ahead: fullRoute(tour), done: null });
    setTimeout(() => map.current?.fit(allPoints(tour)), 300);
  }, [screen, tour]);

  const setScene = useCallback((s: NavScene) => {
    setRoute({ ahead: s.ahead, done: s.done });
    setVehicle(s.vehicle);
    setPins(s.pins);
  }, []);

  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <StatusBar style="light" />
      <MapScene ref={map} routeAhead={route.ahead} routeDone={route.done} traffic={traffic} pins={scenePins}
        vehicle={vehicle} vehicleScale={2.2} battery={settings.battery} />
      {!ready && <Loading />}
      {ready && !user && <Login onLogged={loggedIn} />}
      {user && screen === "home" && (
        <Home user={user} refreshKey={refreshKey} onNew={() => { setPins([]); setScreen("plan"); }}
          onOpen={(tr) => open(tr.id)} onLogout={() => { session.set(null); setUser(null); }} />
      )}
      {user && screen === "plan" && (
        <Planner setPins={setPins} onBack={() => setScreen("home")} onOptimized={(tr) => { setTour(tr); setScreen("result"); }} />
      )}
      {user && screen === "result" && tour && (
        <Result tour={tour} onBack={() => setScreen("home")} onStart={(tr) => { setTour(tr); setScreen("nav"); }} />
      )}
      {user && screen === "nav" && tour && (
        <Navigate tour={tour} setTour={setTour} mapRef={map} setScene={setScene} traffic={traffic} onTrafficChanged={refreshTraffic}
          onFinish={(tr) => { setTour(tr); setScreen("summary"); }} onExit={() => setScreen("result")} />
      )}
      {user && screen === "summary" && tour && (
        <Summary tour={tour} onHome={() => { setTour(null); setRefreshKey((k) => k + 1); setScreen("home"); }} />
      )}
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AppProvider>
        <Root />
      </AppProvider>
    </SafeAreaProvider>
  );
}
