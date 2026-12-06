"use client";

import { useEffect, useRef } from "react";

// The halftone wave behind the market head: a band of dots that drifts slowly. It holds still under
// reduced motion and stops drawing while the head is off screen or the tab is hidden.
export function HeroWave() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const tones = ["#b7ff50", "#493d48", "#20191e"];
    let width = 0;
    let height = 0;
    let phase = 0;
    let frame = 0;
    let visible = true;

    const draw = (t: number) => {
      ctx.clearRect(0, 0, width, height);
      const step = width < 640 ? 14 : 11;
      const cols = Math.ceil(width / step);
      const rows = Math.ceil(height / step);
      const band = height * 0.36;
      const paths = [new Path2D(), new Path2D(), new Path2D()];
      for (let i = 0; i <= cols; i++) {
        const x = i * step;
        const nx = x / Math.max(width, 1);
        const center = height * 0.56 + Math.sin(nx * Math.PI * 2.8 + t) * (height * 0.22) + Math.cos(nx * Math.PI * 1.4 - t * 0.5) * (height * 0.1);
        for (let j = 0; j <= rows; j++) {
          const y = j * step;
          const dist = Math.abs(y - center);
          if (dist > band) continue;
          const intensity = 1 - dist / band;
          const radius = intensity * 2.2;
          if (radius < 0.5) continue;
          const path = paths[intensity > 0.72 ? 0 : intensity > 0.4 ? 1 : 2];
          path.moveTo(x + radius, y);
          path.arc(x, y, radius, 0, Math.PI * 2);
        }
      }
      paths.forEach((p, i) => {
        ctx.fillStyle = tones[i];
        ctx.fill(p);
      });
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = rect.width;
      height = rect.height;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw(phase);
    };

    const tick = () => {
      if (visible && !document.hidden) {
        phase += 0.005;
        draw(phase);
      }
      frame = requestAnimationFrame(tick);
    };

    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    const io = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
    });
    io.observe(canvas);
    resize();
    if (!still) frame = requestAnimationFrame(tick);
    return () => {
      ro.disconnect();
      io.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);

  return <canvas ref={ref} />;
}
