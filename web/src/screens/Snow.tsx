// Particules de flocons discrètes (hiver, activable dans les réglages).
import { useEffect, useRef } from "react";

export default function Snow() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const g = c.getContext("2d")!;
    let w = 0, h = 0;
    const resize = () => { w = c.width = c.clientWidth; h = c.height = c.clientHeight; };
    resize();
    window.addEventListener("resize", resize);
    const flakes = Array.from({ length: 140 }, () => ({ x: Math.random(), y: Math.random(), r: 0.6 + Math.random() * 1.8, v: 0.02 + Math.random() * 0.05, s: Math.random() * 6 }));
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      g.clearRect(0, 0, w, h);
      g.fillStyle = "rgba(235, 242, 250, 0.75)";
      for (const f of flakes) {
        f.y += f.v * dt * 3;
        f.x += Math.sin(now / 1000 + f.s) * 0.0004;
        if (f.y > 1) { f.y = 0; f.x = Math.random(); }
        g.beginPath();
        g.arc(f.x * w, f.y * h, f.r, 0, Math.PI * 2);
        g.fill();
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); window.removeEventListener("resize", resize); };
  }, []);
  return <canvas ref={ref} className="snow" style={{ width: "100%", height: "100%" }} />;
}
