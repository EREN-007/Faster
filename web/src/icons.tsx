// Jeu d'icônes à trait fin, 24 px (style Lucide).
import type { CSSProperties, ReactNode } from "react";

function Svg({ children, size = 24, style }: { children: ReactNode; size?: number; style?: CSSProperties }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}
      strokeLinecap="round" strokeLinejoin="round" style={style} aria-hidden="true">
      {children}
    </svg>
  );
}

type P = { size?: number; style?: CSSProperties };

export const Plus = (p: P) => <Svg {...p}><path d="M12 5v14M5 12h14" /></Svg>;
export const Gear = (p: P) => <Svg {...p}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></Svg>;
export const Mic = (p: P) => <Svg {...p}><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M19 10a7 7 0 0 1-14 0M12 19v3" /></Svg>;
export const Upload = (p: P) => <Svg {...p}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12" /></Svg>;
export const Clipboard = (p: P) => <Svg {...p}><rect x="8" y="2" width="8" height="4" rx="1" /><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" /></Svg>;
export const Trash = (p: P) => <Svg {...p}><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" /></Svg>;
export const Grip = (p: P) => <Svg {...p}><circle cx="9" cy="6" r="1" /><circle cx="15" cy="6" r="1" /><circle cx="9" cy="12" r="1" /><circle cx="15" cy="12" r="1" /><circle cx="9" cy="18" r="1" /><circle cx="15" cy="18" r="1" /></Svg>;
export const Back = (p: P) => <Svg {...p}><path d="M15 18l-6-6 6-6" /></Svg>;
export const Play = (p: P) => <Svg {...p}><path d="M6 4l14 8-14 8z" /></Svg>;
export const Pencil = (p: P) => <Svg {...p}><path d="M17 3l4 4L7 21H3v-4z" /></Svg>;
export const Share = (p: P) => <Svg {...p}><circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" /><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4" /></Svg>;
export const Phone = (p: P) => <Svg {...p}><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z" /></Svg>;
export const Check = (p: P) => <Svg {...p}><path d="M20 6L9 17l-5-5" /></Svg>;
export const X = (p: P) => <Svg {...p}><path d="M18 6L6 18M6 6l12 12" /></Svg>;
export const Alert = (p: P) => <Svg {...p}><circle cx="12" cy="12" r="10" /><path d="M12 8v4M12 16h.01" /></Svg>;
export const Camera = (p: P) => <Svg {...p}><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" /><circle cx="12" cy="13" r="4" /></Svg>;
export const Compass = (p: P) => <Svg {...p}><circle cx="12" cy="12" r="10" /><path d="M16.2 7.8l-2.1 6.4-6.4 2.1 2.1-6.4z" /></Svg>;
export const Volume = (p: P) => <Svg {...p}><path d="M11 5L6 9H2v6h4l5 4zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" /></Svg>;
export const Mute = (p: P) => <Svg {...p}><path d="M11 5L6 9H2v6h4l5 4zM23 9l-6 6M17 9l6 6" /></Svg>;
export const List = (p: P) => <Svg {...p}><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" /></Svg>;
export const Flag = (p: P) => <Svg {...p}><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1zM4 22v-7" /></Svg>;
export const Refresh = (p: P) => <Svg {...p}><path d="M23 4v6h-6M1 20v-6h6" /><path d="M3.5 9a9 9 0 0 1 14.8-3.4L23 10M1 14l4.6 4.4A9 9 0 0 0 20.5 15" /></Svg>;
export const Pin = (p: P) => <Svg {...p}><path d="M21 10c0 7-9 13-9 13S3 17 3 10a9 9 0 0 1 18 0z" /><circle cx="12" cy="10" r="3" /></Svg>;
export const Clock = (p: P) => <Svg {...p}><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></Svg>;
export const FileDown = (p: P) => <Svg {...p}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6M12 18v-6M9 15l3 3 3-3" /></Svg>;
export const Home = (p: P) => <Svg {...p}><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><path d="M9 22V12h6v10" /></Svg>;

/** Flèche de manœuvre (grande flèche blanche du bandeau du haut). */
export function ManeuverArrow({ type, modifier, size = 56 }: { type: string; modifier: string; size?: number }) {
  if (type === "arrive") {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
        <path d="M24 6c-7 0-12 5-12 11.5C12 26 24 40 24 40s12-14 12-22.5C36 11 31 6 24 6z" fill="#f2f5f8" />
        <circle cx="24" cy="17.5" r="4.5" fill="#0b0f14" />
      </svg>
    );
  }
  const angle: Record<string, number> = {
    straight: 0, "slight right": 40, right: 90, "sharp right": 135,
    "slight left": -40, left: -90, "sharp left": -135, uturn: 180,
  };
  const a = angle[modifier] ?? 0;
  if (modifier === "uturn") {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
        <path d="M30 42V20a8 8 0 0 0-16 0v4" fill="none" stroke="#f2f5f8" strokeWidth="5" strokeLinecap="round" />
        <path d="M7 22l7 8 7-8z" fill="#f2f5f8" />
      </svg>
    );
  }
  // Tige verticale puis branche orientée selon l'angle du virage.
  const r = (a * Math.PI) / 180;
  const bx = 24 + Math.sin(r) * 15;
  const by = 22 - Math.cos(r) * 15;
  const hx = (dx: number, dy: number) => [bx + dx * Math.cos(r) - dy * Math.sin(r), by + dx * Math.sin(r) + dy * Math.cos(r)];
  const tip = hx(0, -6), l = hx(-7, 3), rr = hx(7, 3);
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <path d={`M24 44V24 Q24 22 ${24 + Math.sin(r) * 4} ${22 - Math.cos(r) * 4} L${bx} ${by}`} fill="none" stroke="#f2f5f8" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      <path d={`M${tip[0]} ${tip[1]} L${l[0]} ${l[1]} L${rr[0]} ${rr[1]} z`} fill="#f2f5f8" />
    </svg>
  );
}
