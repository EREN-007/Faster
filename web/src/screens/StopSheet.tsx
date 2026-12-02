import { useEffect, useRef, useState } from "react";
import type { Delivery } from "../api";
import { useApp } from "../app-context";
import { Alert, Camera, Check, Phone } from "../icons";

async function shrink(file: File, max = 900): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * k);
    c.height = Math.round(img.height * k);
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.72);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function SignaturePad({ onChange }: { onChange: (dataUrl: string | null) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const dirty = useRef(false);
  const { t } = useApp();

  useEffect(() => {
    const c = ref.current!;
    c.width = c.clientWidth * devicePixelRatio;
    c.height = c.clientHeight * devicePixelRatio;
    const g = c.getContext("2d")!;
    g.scale(devicePixelRatio, devicePixelRatio);
    g.lineWidth = 2.4;
    g.lineCap = "round";
    g.strokeStyle = "#0b0f14";
  }, []);

  const pos = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  return (
    <div>
      <canvas ref={ref} className="sig" aria-label={t.signature}
        onPointerDown={(e) => { drawing.current = true; ref.current!.setPointerCapture(e.pointerId); const [x, y] = pos(e); const g = ref.current!.getContext("2d")!; g.beginPath(); g.moveTo(x, y); }}
        onPointerMove={(e) => { if (!drawing.current) return; const [x, y] = pos(e); const g = ref.current!.getContext("2d")!; g.lineTo(x, y); g.stroke(); dirty.current = true; }}
        onPointerUp={() => { drawing.current = false; if (dirty.current) onChange(ref.current!.toDataURL("image/png")); }} />
      <button className="btn sm ghost" onClick={() => {
        const c = ref.current!;
        c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
        dirty.current = false;
        onChange(null);
      }}>{t.clear}</button>
    </div>
  );
}

export default function StopSheet({ delivery, index, total, onDelivered, onAbsent }: {
  delivery: Delivery;
  index: number;
  total: number;
  onDelivered: (proof: { photo?: string; signature?: string; code?: string }) => void;
  onAbsent: () => void;
}) {
  const { t } = useApp();
  const [photo, setPhoto] = useState<string | null>(null);
  const [signature, setSignature] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [showSig, setShowSig] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  return (
    <div className="sheet" style={{ zIndex: 12 }} role="dialog" aria-label={t.arrivedAt}>
      <div className="grabber" />
      <div className="muted small">{t.arrivedAt} · {t.stopOf(index, total)}</div>
      <div className="sheet-scroll">
        <div className="stop-card">
          <div className="name">{delivery.customer_name || delivery.address}</div>
          <div className="muted" style={{ marginTop: 4 }}>{delivery.address}</div>
          {delivery.phone && <div className="muted num small" style={{ marginTop: 2 }}>{delivery.phone}</div>}
          {delivery.note && <div className="note">{delivery.note}</div>}
        </div>

        <div className="actions3">
          <button className="btn ok" onClick={() => onDelivered({ photo: photo ?? undefined, signature: signature ?? undefined, code: code || undefined })}>
            <Check size={26} /> {t.delivered}
          </button>
          <button className="btn warn" onClick={onAbsent}><Alert size={26} /> {t.absent}</button>
          <a className="btn primary" href={delivery.phone ? `tel:${delivery.phone.replace(/[^\d+]/g, "")}` : undefined}
            aria-disabled={!delivery.phone} style={{ textDecoration: "none", opacity: delivery.phone ? 1 : 0.45 }}>
            <Phone size={26} /> {t.call}
          </a>
        </div>

        <h2>{t.proof}</h2>
        <div className="row">
          <button className="btn sm" onClick={() => fileRef.current?.click()}><Camera size={18} /> {t.photo}</button>
          <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden
            onChange={async (e) => { const f = e.target.files?.[0]; if (f) setPhoto(await shrink(f)); }} />
          {photo && <img className="photo-thumb" src={photo} alt={t.photo} />}
          <button className="btn sm" onClick={() => setShowSig((v) => !v)}>{t.signature}{signature ? " ✓" : ""}</button>
        </div>
        {showSig && <div style={{ marginTop: 8 }}><SignaturePad onChange={setSignature} /></div>}
        <label className="lbl">{t.code}</label>
        <input className="input num" inputMode="numeric" maxLength={8} value={code} onChange={(e) => setCode(e.target.value)} />
      </div>
    </div>
  );
}
