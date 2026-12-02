import { useApp, type Settings } from "../app-context";
import { X } from "../icons";
import type { User } from "../api";

function Seg<K extends keyof Settings>({ k, options }: { k: K; options: [Settings[K], string][] }) {
  const { settings, update } = useApp();
  return (
    <div className="seg">
      {options.map(([v, label]) => (
        <button key={String(v)} className={settings[k] === v ? "on" : ""} onClick={() => update({ [k]: v } as Partial<Settings>)}>{label}</button>
      ))}
    </div>
  );
}

function Toggle({ k, label }: { k: keyof Settings; label: string }) {
  const { settings, update } = useApp();
  return (
    <label className="row" style={{ minHeight: 48, cursor: "pointer" }}>
      <span className="grow">{label}</span>
      <input type="checkbox" checked={Boolean(settings[k])} onChange={(e) => update({ [k]: e.target.checked } as Partial<Settings>)}
        style={{ width: 22, height: 22, accentColor: "var(--route)" }} />
    </label>
  );
}

export default function SettingsSheet({ onClose, demo, styleSource, user, onLogout }: {
  onClose: () => void; demo: boolean; styleSource?: string; user: User | null; onLogout: () => void;
}) {
  const { t, settings, update } = useApp();
  return (
    <div className="sheet" style={{ zIndex: 25, maxHeight: "88%" }} role="dialog" aria-label={t.settings}>
      <div className="grabber" />
      <div className="row">
        <h1 className="grow">{t.settings}</h1>
        <button className="icon-btn" onClick={onClose} aria-label={t.close}><X /></button>
      </div>
      <div className="sheet-scroll stack" style={{ paddingBottom: 8 }}>
        {user && (
          <div className="item" style={{ borderBottom: 0 }}>
            <div className="pill start">{user.name.slice(0, 1).toUpperCase()}</div>
            <div className="grow">
              <div className="title">{user.name}</div>
              <div className="sub">{user.email} · {user.role === "dispatcher" ? t.roleDispatcher : t.roleDriver}</div>
            </div>
            <button className="btn sm" onClick={onLogout}>{t.logout}</button>
          </div>
        )}
        <label className="lbl">{t.language}</label>
        <Seg k="lang" options={[["fr", "Français"], ["en", "English"]]} />
        <label className="lbl">{t.vehicle}</label>
        <Seg k="vehicle" options={[["car", t.car], ["van", t.van], ["bike", t.bike], ["foot", t.foot]]} />
        <label className="lbl">{t.units}</label>
        <Seg k="units" options={[["km", "km"], ["mi", "milles / miles"]]} />
        <label className="lbl">{t.theme}</label>
        <Seg k="theme" options={[["dark", t.dark], ["light", t.light], ["auto", t.auto]]} />
        <label className="lbl">{t.winter}</label>
        <Seg k="winter" options={[["none", t.wNone], ["snow", t.wSnow], ["ice", t.wIce]]} />
        <Toggle k="voice" label={t.voice} />
        <label className="row" style={{ minHeight: 40 }}>
          <span className="grow muted small">{t.volume}</span>
          <input type="range" min={0} max={1} step={0.05} value={settings.volume} onChange={(e) => update({ volume: Number(e.target.value) })} />
        </label>
        <Toggle k="battery" label={t.battery} />
        <Toggle k="snowFx" label={t.snowFx} />
        <Toggle k="simulate" label={t.simulation} />
        <div className="muted small">{t.simulationHint}</div>
        {settings.simulate && (
          <label className="row" style={{ minHeight: 40 }}>
            <span className="grow muted small">{t.simSpeed} ×{settings.simSpeed}</span>
            <input type="range" min={1} max={12} step={1} value={settings.simSpeed} onChange={(e) => update({ simSpeed: Number(e.target.value) })} />
          </label>
        )}
        <div className="hint">
          {t.engine} : {styleSource === "remote" ? "OpenMapTiles" : demo ? t.demoMap : "OSM (local)"} · v0.1
        </div>
      </div>
    </div>
  );
}
