import { useEffect, useState } from "react";
import { api, auth, type User } from "../api";
import { useApp } from "../app-context";
import type { MapController } from "../map/controller";

export default function Login({ ctl, onLogged }: { ctl: MapController; onLogged: (u: User) => void }) {
  const { t, toast } = useApp();
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    ctl.setStops([]);
    ctl.setRoute(null);
    ctl.map.flyTo({ center: [-64.7782, 46.0878], zoom: 13.6, pitch: 55, bearing: 20, duration: 2000 });
  }, [ctl]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = mode === "login" ? await api.login(email, password) : await api.register({ name, email, password });
      auth.set(r.token);
      onLogged(r.user);
    } catch (err) {
      toast((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="topbar"><div className="brand">{t.appName} <b>Moncton</b></div></div>
      <form className="sheet stack" onSubmit={submit} aria-label={mode === "login" ? t.login : t.signup}>
        <div className="grabber" />
        <h1>{mode === "login" ? t.login : t.signup}</h1>
        {mode === "signup" && (
          <input className="input" placeholder={t.fullName} value={name} onChange={(e) => setName(e.target.value)} required autoComplete="name" />
        )}
        <input className="input" type="email" placeholder={t.email} value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        <input className="input" type="password" placeholder={t.password} value={password} minLength={8}
          onChange={(e) => setPassword(e.target.value)} required autoComplete={mode === "login" ? "current-password" : "new-password"} />
        <button className="btn primary block" disabled={busy}>{mode === "login" ? t.signIn : t.signUpBtn}</button>
        <button type="button" className="btn ghost sm block" onClick={() => setMode(mode === "login" ? "signup" : "login")}>
          {mode === "login" ? t.noAccount : t.haveAccount}
        </button>
        {mode === "signup" && <div className="hint">{t.firstAccount}</div>}
      </form>
    </>
  );
}
