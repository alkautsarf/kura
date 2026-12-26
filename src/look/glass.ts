// Cards of tinted glass. A painted cell is always solid, so the cells of a card
// stay unpainted and tiny see-through pictures lie under the words. No two of them
// overlap: every cell has exactly one tone, and so one strength. What is small and
// has to be crisp (keys, marks) stays paint.
import type { Canvas, Cell } from "./canvas.ts";
import type { Picture } from "./pictures.ts";
import { BOTTOM, LEFT, RIGHT, TOP } from "./raster.ts";

// How much of a card is tint; the rest is his window. Settled with him.
const TINT = 0.68;
export type Pane = Extract<Picture, { kind: "pane" }>;
const glassy = (cv: Canvas): boolean => cv.look.open && !!cv.look.cell;

// The tones that become glass, and how strong each is.
function tones(cv: Canvas): Map<string, number> {
  const { p, look } = cv, of = (v: number) => Math.min(0.96, v + (look.mode === "light" ? 0.1 : 0));
  return new Map([[p.quiet, of(TINT)], [p.hero, of(TINT)], [p.field, of(TINT + 0.08)], [p.accent, 0.96]]);
}
const isPane = (c: Cell, from: Map<string, number>): boolean => !c.solid && !!c.bg && from.has(c.bg);

// Which cells a card leaves unpainted.
export function under(cv: Canvas): (c: Cell) => boolean {
  if (!glassy(cv)) return () => false;
  const from = tones(cv);
  return (c) => isPane(c, from);
}

export function panes(cv: Canvas): Pane[] {
  if (!glassy(cv)) return [];
  const from = tones(cv), list: Pane[] = [];
  let above = new Map<string, Pane>();
  cv.rows.forEach((row, y) => {
    const here = new Map<string, Pane>();
    let now: Pane | undefined;
    const close = () => {
      if (!now) return;
      const key = `${now.x} ${now.cols} ${now.color} ${now.edge} ${now.behind?.color ?? ""}`, up = above.get(key);
      if (up && !(now.edge & (TOP | BOTTOM))) { up.rows++; here.set(key, up); } else { list.push(now); here.set(key, now); }
      now = undefined;
    };
    row.forEach((c, x) => {
      const is = isPane(c, from);
      if (now && (!is || c.bg !== now.color || c.edge !== now.edge || now.edge & (LEFT | RIGHT))) close();
      if (!is) return;
      if (now) { now.cols++; return; }
      const back = c.edge && c.behind ? from.get(c.behind) : undefined;
      now = { kind: "pane", x, y, cols: 1, rows: 1, color: c.bg!, alpha: from.get(c.bg!)!, edge: c.edge, mode: cv.look.mode, ...(back ? { behind: { color: c.behind!, alpha: back } } : {}) };
    });
    close();
    above = here;
  });
  return list;
}
