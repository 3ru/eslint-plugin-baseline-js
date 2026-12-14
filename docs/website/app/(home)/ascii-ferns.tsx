"use client";

import { Pause, Play } from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { branch, frond, grove } from "./ascii-sprig";
import styles from "./landing.module.css";

type FernMotion = {
  paused: boolean;
  toggle: () => void;
};

const FernMotionContext = createContext<FernMotion | null>(null);

type Cell = { row: number; column: number; offset: number };
type Point = Pick<Cell, "row" | "column">;

function grid(text: string) {
  let offset = 0;
  return text.split("\n").map((line, row) => {
    const cells = [...line.matchAll(/\S/g)].map(({ index }) => ({
      row,
      column: index,
      offset: offset + index,
    }));
    offset += line.length + 1;
    return cells;
  });
}

const upright = { name: "frond", text: frond, rows: grid(frond) } as const;
const leaves = [
  { name: "grove", text: grove, rows: grid(grove) },
  upright,
  { name: "branch", text: branch, rows: grid(branch) },
] as const;
type Leaf = (typeof leaves)[number];
type Stroke = { leaf: Leaf; origin: Cell; cells: Cell[]; time: number };

function distanceSquared(a: Point, b: Point) {
  return (a.column - b.column) ** 2 + 2 * (a.row - b.row) ** 2;
}

function nearest(leaf: Leaf, point: Point, radius: number) {
  const start = Math.max(0, Math.floor(point.row - radius));
  const end = Math.max(0, Math.ceil(point.row + radius + 1));
  return leaf.rows
    .slice(start, end)
    .flat()
    .filter((cell) => distanceSquared(cell, point) <= radius * radius)
    .sort((a, b) => distanceSquared(a, point) - distanceSquared(b, point));
}

const vein = Array.from({ length: 34 }, (_, step) => {
  const t = step / 33;
  const base = 1 - t;
  const point = {
    column: -3 * base ** 2 + 38 * base * t + 56 * t ** 2,
    row: 60 * base ** 2 + 48 * base * t + 10 * t ** 2,
  };
  return { point, cells: nearest(upright, point, 3).slice(0, 3) };
});

function brush(leaf: Leaf, origin: Cell) {
  const nearby = nearest(leaf, origin, 5).slice(0, 16);
  if (leaf.name !== "frond") return nearby;
  const start = vein.reduce(
    (best, { point }, i) =>
      distanceSquared(point, origin) < distanceSquared(vein[best].point, origin) ? i : best,
    0,
  );
  return [...new Set([...nearby, ...vein.slice(start).flatMap((step) => step.cells)])];
}

function FernText({ leaf, strokes }: { leaf: Leaf; strokes: Stroke[] }) {
  const active = new Map(
    strokes.flatMap((stroke) =>
      stroke.cells.map((cell, order) => [cell.offset, { cell, stroke, order }] as const),
    ),
  );
  if (!active.size) return leaf.text;
  const content: ReactNode[] = [];
  let offset = 0;
  for (const [at, { cell, stroke, order }] of [...active].sort(([a], [b]) => a - b)) {
    content.push(leaf.text.slice(offset, at));
    const breeze = leaf.name === "branch";
    const style = {
      animationDelay: `${order * (breeze ? 9 : 8)}ms`,
      ...(breeze && {
        "--dx": `${(cell.column - stroke.origin.column) * 2 + ((at % 5) - 2) * 3}px`,
        "--dy": `${-9 - (at % 15)}px`,
        "--turn": `${(at % 31) - 15}deg`,
      }),
    };
    content.push(
      <span className={styles.glyph} key={`${stroke.time}-${at}`} style={style}>
        {leaf.text[at]}
      </span>,
    );
    offset = at + 1;
  }
  content.push(leaf.text.slice(offset));
  return content;
}

function cellAt(axes: NodeListOf<HTMLElement>, pointer: DOMPoint) {
  const [origin, column, row] = Array.from(axes, (axis) => axis.getBoundingClientRect());
  const gridToScreen = new DOMMatrix([
    column.x - origin.x,
    column.y - origin.y,
    row.x - origin.x,
    row.y - origin.y,
    origin.x,
    origin.y,
  ]);
  const { x, y } = gridToScreen.inverse().transformPoint(pointer);
  return { row: y - 0.5, column: x - 0.5 };
}

function Fern({ side, moving }: { side: "left" | "right"; moving: boolean }) {
  const plant = useRef<HTMLDivElement>(null);
  const [strokes, setStrokes] = useState<Stroke[]>([]);

  useEffect(() => {
    const node = plant.current;
    if (!node || !moving) return;
    const layers = leaves
      .map((leaf) => ({
        leaf,
        axes: node.querySelectorAll<HTMLElement>(`.${styles[leaf.name]} > .${styles.axis}`),
      }))
      .reverse();
    const media = matchMedia(
      "(prefers-reduced-motion: no-preference) and (hover: hover) and (pointer: fine)",
    );
    const timers = new Set<number>();
    let last: Stroke | undefined;
    let frame = 0;
    const leave = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      last = undefined;
    };
    const clear = () => {
      leave();
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      setStrokes([]);
    };
    const sample = (point: DOMPoint, time: number) => {
      frame = 0;
      for (const { leaf, axes } of layers) {
        if (!axes[0].getClientRects().length) continue;
        const [origin] = nearest(leaf, cellAt(axes, point), 2);
        if (!origin) continue;
        if (
          last?.leaf === leaf &&
          distanceSquared(last.origin, origin) < 9 &&
          time - last.time < 950
        )
          return;
        const stroke = { leaf, origin, time, cells: brush(leaf, origin) };
        last = stroke;
        setStrokes((all) => [...all, stroke].slice(-3));
        const timer = window.setTimeout(() => {
          timers.delete(timer);
          setStrokes((all) => all.filter((item) => item !== stroke));
        }, 1450);
        timers.add(timer);
        return;
      }
    };
    const move = (event: PointerEvent) => {
      if (
        !media.matches ||
        event.pointerType === "touch" ||
        event.buttons ||
        frame ||
        (last && event.timeStamp - last.time < 175)
      )
        return;
      frame = requestAnimationFrame(() =>
        sample(new DOMPoint(event.clientX, event.clientY), event.timeStamp),
      );
    };
    node.addEventListener("pointermove", move, { passive: true });
    node.addEventListener("pointerleave", leave);
    media.addEventListener("change", clear);
    window.addEventListener("resize", clear);
    return () => {
      clear();
      node.removeEventListener("pointermove", move);
      node.removeEventListener("pointerleave", leave);
      media.removeEventListener("change", clear);
      window.removeEventListener("resize", clear);
    };
  }, [moving]);

  return (
    <div ref={plant} className={styles[side]} aria-hidden="true" translate="no">
      {leaves.map((leaf) => {
        const active = strokes.filter((stroke) => stroke.leaf === leaf);
        return (
          <pre key={leaf.name} className={styles[leaf.name]} data-brushed={active.length > 0}>
            <span className={styles.axis} />
            <span className={styles.axis} style={{ left: "1ch" }} />
            <span className={styles.axis} style={{ top: "1lh" }} />
            <FernText leaf={leaf} strokes={active} />
          </pre>
        );
      })}
      <div className={styles.glints} />
    </div>
  );
}

export function FernMotionProvider({ children }: { children: ReactNode }) {
  const [paused, setPaused] = useState(false);
  return (
    <FernMotionContext.Provider value={{ paused, toggle: () => setPaused((current) => !current) }}>
      {children}
    </FernMotionContext.Provider>
  );
}

export function Ferns() {
  const motion = useContext(FernMotionContext);
  const field = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const scene = field.current;
    if (!scene) return;

    let intersecting = false;
    const updateVisibility = () => setVisible(intersecting && !document.hidden);
    const observer = new IntersectionObserver(([entry]) => {
      intersecting = entry.isIntersecting;
      updateVisibility();
    });
    observer.observe(scene);
    document.addEventListener("visibilitychange", updateVisibility);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", updateVisibility);
    };
  }, []);

  if (!motion) throw new Error("Ferns requires FernMotionProvider.");
  const { paused, toggle } = motion;
  const moving = visible && !paused;

  return (
    <div ref={field} className={styles.field} data-moving={moving}>
      <Fern side="left" moving={moving} />
      <Fern side="right" moving={moving} />
      <button
        className={styles.motionButton}
        aria-label={paused ? "Play motion" : "Pause motion"}
        title={paused ? "Play motion" : "Pause motion"}
        onClick={toggle}
        type="button"
      >
        {paused ? <Play size={13} aria-hidden="true" /> : <Pause size={13} aria-hidden="true" />}
      </button>
    </div>
  );
}
