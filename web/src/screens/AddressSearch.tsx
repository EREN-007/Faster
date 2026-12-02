import { useEffect, useRef, useState } from "react";
import { api, type Suggestion } from "../api";
import { useApp } from "../app-context";
import { Clipboard, Mic, Pin } from "../icons";

type SR = { lang: string; interimResults: boolean; onresult: (e: { results: { 0: { transcript: string } }[] }) => void; onend: () => void; onerror: () => void; start: () => void };

function getRecognition(): (new () => SR) | null {
  const w = window as unknown as { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export default function AddressSearch({ onPick, onPasteMany, placeholder, autoFocus }: {
  onPick: (s: Suggestion) => void;
  onPasteMany?: (lines: string[]) => void;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const { t, settings, toast } = useApp();
  const [q, setQ] = useState("");
  const [items, setItems] = useState<Suggestion[]>([]);
  const [active, setActive] = useState(0);
  const [listening, setListening] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    if (q.trim().length < 2) { setItems([]); return; }
    const id = ++seq.current;
    const timer = setTimeout(() => {
      api.geocode(q.trim()).then((r) => { if (id === seq.current) { setItems(r); setActive(0); } }).catch(() => undefined);
    }, 180);
    return () => clearTimeout(timer);
  }, [q]);

  const pick = (s: Suggestion) => {
    onPick(s);
    setQ("");
    setItems([]);
  };

  const dictate = () => {
    const Rec = getRecognition();
    if (!Rec) { toast("Dictée vocale non disponible sur ce navigateur"); return; }
    const r = new Rec();
    r.lang = settings.lang === "fr" ? "fr-CA" : "en-CA";
    r.interimResults = false;
    r.onresult = (e) => setQ(e.results[0][0].transcript);
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    setListening(true);
    r.start();
  };

  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.length > 1 && onPasteMany) onPasteMany(lines);
      else setQ(lines[0] ?? "");
    } catch {
      toast("Presse-papiers inaccessible");
    }
  };

  return (
    <div>
      <div className="field">
        <Pin size={20} style={{ color: "var(--text-2)" }} />
        <input
          value={q}
          autoFocus={autoFocus}
          placeholder={placeholder ?? t.searchAddress}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { setActive((a) => Math.min(items.length - 1, a + 1)); e.preventDefault(); }
            if (e.key === "ArrowUp") { setActive((a) => Math.max(0, a - 1)); e.preventDefault(); }
            if (e.key === "Enter" && items[active]) pick(items[active]);
          }}
          onPaste={(e) => {
            const text = e.clipboardData.getData("text");
            const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
            if (lines.length > 1 && onPasteMany) { e.preventDefault(); onPasteMany(lines); }
          }}
          aria-label={placeholder ?? t.searchAddress}
        />
        <button className="icon-btn" style={{ width: 40, height: 40, background: listening ? "var(--route)" : undefined }}
          onClick={dictate} aria-label={t.dictate} title={t.dictate}><Mic size={20} /></button>
        {onPasteMany && (
          <button className="icon-btn" style={{ width: 40, height: 40 }} onClick={paste} aria-label={t.paste} title={t.paste}>
            <Clipboard size={20} />
          </button>
        )}
      </div>
      {items.length > 0 && (
        <ul className="suggest" role="listbox">
          {items.map((s, i) => (
            <li key={`${s.label}-${i}`} className={i === active ? "active" : ""} onClick={() => pick(s)} role="option" aria-selected={i === active}>
              <div>{s.label}</div>
              <div className="small muted">{s.source}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
