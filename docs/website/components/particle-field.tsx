"use client";

import { useEffect, useRef } from "react";

type Point = { x: number; y: number };

type Dot = {
  hx: number;
  hy: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  shade: number;
};

type Rect = { left: number; top: number; right: number; bottom: number };

const LIGHT = ["#146b32", "#1ea446", "#27b853", "#3ecf72"];
const DARK = ["#1ea446", "#2fbe62", "#3ee07a", "#8af3b4"];

const HOLES = ".lp-nav, .lp-main h1, .lp-actions, .lp-meta, .lp-stage, .lp-config, .lp-footer";

function bezier(a: Point, b: Point, c: Point, d: Point, t: number): Point {
  const u = 1 - t;
  return {
    x: u * u * u * a.x + 3 * u * u * t * b.x + 3 * u * t * t * c.x + t * t * t * d.x,
    y: u * u * u * a.y + 3 * u * u * t * b.y + 3 * u * t * t * c.y + t * t * t * d.y,
  };
}

function leaf(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  length: number,
  width: number,
) {
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  g.beginPath();
  g.moveTo(0, 0);
  g.bezierCurveTo(length * 0.28, -width, length * 0.72, -width * 0.42, length, 0);
  g.bezierCurveTo(length * 0.72, width * 0.42, length * 0.28, width, 0, 0);
  g.fill();
  g.restore();
}

function drawFrond(
  g: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  length: number,
  rotation: number,
) {
  const p0 = { x: 0, y: 0 };
  const p1 = { x: length * 0.26, y: -length * 0.3 };
  const p2 = { x: length * -0.08, y: -length * 0.64 };
  const p3 = { x: length * 0.02, y: -length };
  g.save();
  g.translate(ox, oy);
  g.rotate(rotation);
  g.strokeStyle = "#fff";
  g.fillStyle = "#fff";
  g.lineWidth = Math.max(16, length * 0.042);
  g.lineCap = "round";
  g.lineJoin = "round";
  g.beginPath();
  g.moveTo(p0.x, p0.y);
  g.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
  g.stroke();

  for (let i = 0; i < 8; i++) {
    const t = 0.14 + i * 0.1;
    const pt = bezier(p0, p1, p2, p3, t);
    const prev = bezier(p0, p1, p2, p3, t - 0.04);
    const angle = Math.atan2(pt.y - prev.y, pt.x - prev.x);
    const side = i % 2 === 0 ? 1 : -1;
    const size = length * (0.11 + Math.sin(t * Math.PI) * 0.1);
    leaf(g, pt.x, pt.y, angle + side * 1.05, size, size * 0.32);
  }
  g.restore();
}

function holes(): Rect[] {
  const pad = 22;
  const rects = [...document.querySelectorAll(HOLES)].map((node) => {
    const box = node.getBoundingClientRect();
    return {
      left: box.left - pad,
      top: box.top - pad,
      right: box.right + pad,
      bottom: box.bottom + pad,
    };
  });
  const frame = document.querySelector(".lp-main .lp-frame");
  const title = document.querySelector(".lp-main h1");
  const meta = document.querySelector(".lp-meta");
  const stage = document.querySelector(".lp-stage");
  if (frame && title) {
    const column = frame.getBoundingClientRect();
    const heading = title.getBoundingClientRect();
    rects.push({
      left: column.left,
      top: 0,
      right: column.right,
      bottom: heading.top + 8,
    });
  }
  if (frame && meta && stage) {
    const column = frame.getBoundingClientRect();
    const above = meta.getBoundingClientRect();
    const below = stage.getBoundingClientRect();
    rects.push({
      left: column.left,
      top: above.bottom,
      right: column.right,
      bottom: below.top,
    });
  }
  return rects;
}

function inside(rects: Rect[], x: number, y: number) {
  for (const rect of rects) {
    if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return true;
  }
  return false;
}

function sample(width: number, height: number, rects: Rect[]): Dot[] {
  const sheet = document.createElement("canvas");
  sheet.width = Math.max(1, Math.floor(width));
  sheet.height = Math.max(1, Math.floor(height));
  const g = sheet.getContext("2d", { willReadFrequently: true });
  if (!g) return [];

  const stem = Math.max(width, height) * 0.78;
  drawFrond(g, width * 1.04, height * 0.96, stem, -0.42);
  drawFrond(g, width * -0.06, height * 0.2, stem * 0.34, 0.72);

  const image = g.getImageData(0, 0, sheet.width, sheet.height);
  const dots: Dot[] = [];
  const step = width < 760 ? 5 : 4;
  for (let y = 0; y < sheet.height; y += step) {
    for (let x = 0; x < sheet.width; x += step) {
      const alpha = image.data[(y * sheet.width + x) * 4 + 3] ?? 0;
      if (alpha < 48 || inside(rects, x, y)) continue;
      dots.push({
        hx: x,
        hy: y,
        x,
        y,
        vx: 0,
        vy: 0,
        shade: (x * 3 + y * 5) % 4,
      });
    }
  }
  return dots;
}

export function ParticleField() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    let dots: Dot[] = [];
    let width = 0;
    let height = 0;
    let frame = 0;
    let running = false;
    let reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const pointer = { x: -9999, y: -9999, active: false };
    let resizeTimer = 0;

    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");

    const paint = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.clearRect(0, 0, width, height);
      const palette = document.documentElement.classList.contains("dark") ? DARK : LIGHT;
      for (let shade = 0; shade < palette.length; shade++) {
        context.fillStyle = palette[shade] ?? LIGHT[0];
        context.beginPath();
        for (const dot of dots) {
          if (dot.shade === shade) context.rect(dot.x, dot.y, 2.2, 2.2);
        }
        context.fill();
      }
    };

    const settle = () => {
      const radius = 128;
      const radiusSq = radius * radius;
      let energy = 0;
      for (const dot of dots) {
        if (pointer.active) {
          const dx = dot.x - pointer.x;
          const dy = dot.y - pointer.y;
          const distSq = dx * dx + dy * dy;
          if (distSq < radiusSq && distSq > 0.25) {
            const dist = Math.sqrt(distSq);
            const force = (1 - dist / radius) * 34;
            dot.vx += (dx / dist) * force;
            dot.vy += (dy / dist) * force;
          }
        }
        dot.vx += (dot.hx - dot.x) * 0.085;
        dot.vy += (dot.hy - dot.y) * 0.085;
        dot.vx *= 0.68;
        dot.vy *= 0.68;
        dot.x += dot.vx;
        dot.y += dot.vy;
        energy += Math.abs(dot.vx) + Math.abs(dot.vy);
      }
      paint();
      if (energy > dots.length * 0.02) {
        frame = window.requestAnimationFrame(settle);
      } else {
        for (const dot of dots) {
          dot.x = dot.hx;
          dot.y = dot.hy;
          dot.vx = 0;
          dot.vy = 0;
        }
        paint();
        running = false;
      }
    };

    const wake = () => {
      if (reduce || running) return;
      running = true;
      frame = window.requestAnimationFrame(settle);
    };

    const layout = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      dots = sample(width, height, holes());
      paint();
    };

    const onPointer = (event: PointerEvent) => {
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      pointer.active = true;
      wake();
    };

    const onLeave = () => {
      pointer.active = false;
      wake();
    };

    const onScroll = () => {
      if (running) return;
      const rects = holes();
      for (const dot of dots) {
        if (inside(rects, dot.hx, dot.hy)) {
          dot.x = -9999;
          dot.y = -9999;
        } else if (dot.x < -100) {
          dot.x = dot.hx;
          dot.y = dot.hy;
        }
      }
      paint();
    };

    const onResize = () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(layout, 120);
    };

    const onMotion = () => {
      reduce = motion.matches;
      if (reduce) {
        window.cancelAnimationFrame(frame);
        running = false;
        for (const dot of dots) {
          dot.x = dot.hx;
          dot.y = dot.hy;
          dot.vx = 0;
          dot.vy = 0;
        }
      }
      paint();
    };

    const onVisibility = () => {
      if (document.hidden) {
        window.cancelAnimationFrame(frame);
        running = false;
      }
    };

    const theme = new MutationObserver(() => paint());
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

    layout();
    window.addEventListener("pointermove", onPointer, { passive: true });
    window.addEventListener("pointerleave", onLeave);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", onVisibility);
    motion.addEventListener("change", onMotion);

    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(resizeTimer);
      theme.disconnect();
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVisibility);
      motion.removeEventListener("change", onMotion);
    };
  }, []);

  return <canvas ref={ref} className="lp-particles" aria-hidden="true" />;
}
