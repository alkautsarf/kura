// Pixels: the total in real figures, the code to receive with, and the pieces of a
// glass card. Pure, and only used when the terminal draws pictures (pictures.ts).
import { inflateSync } from "node:zlib";
import { BASE, CAP_TOP, INK, ORDER, ROWS, WIDTHS } from "./atlas.ts";
import { mix, rgb, type CellSize, type Mode } from "./look.ts";
import { DOTS, qr, QUIET } from "./qr.ts";

export interface Raster { w: number; h: number; data: Uint8Array } // RGBA

// --- figures ---------------------------------------------------------------

let ink: Uint8Array | undefined;
const starts: Record<string, number> = {};
function atlas(): Uint8Array {
  if (!ink) {
    ink = inflateSync(Buffer.from(INK, "base64"));
    let at = 0;
    for (const c of ORDER) { starts[c] = at; at += WIDTHS[c]! * ROWS; }
  }
  return ink;
}

const CAP = BASE - CAP_TOP;
// In heights of a figure: between two of them, after the sign, and the sign itself,
// which stands small at the top.
const GAP = 0.15, SPACE = 0.16, SIGN = 0.6;
const AIR = 2; // pixels over a figure
// The comma hangs under the line, so a figure is a little lower than its rows.
const capFor = (h: number): number => Math.floor(((h - AIR) * CAP) / (ROWS - CAP_TOP));
export const drawable = (s: string): boolean => s.length > 0 && [...s].every((c) => WIDTHS[c]);
// How many cells wide the figures get when they fill this many rows.
export function figureCols(s: string, rows: number, cell: CellSize): number {
  const cap = capFor(rows * cell.h);
  return Math.ceil([...s].reduce((n, c) => n + ((WIDTHS[c]! / CAP) * (c === "$" ? SIGN : 1) + (c === "$" ? SPACE : GAP)) * cap, -GAP * cap) / cell.w);
}

// The mean ink of the piece of a glyph that one pixel stands for.
function sample(glyph: number, w: number, x0: number, x1: number, y0: number, y1: number): number {
  const all = atlas();
  let sum = 0;
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(ROWS, y1); y++) {
    const high = Math.min(y + 1, y1) - Math.max(y, y0);
    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(w, x1); x++) {
      const part = high * (Math.min(x + 1, x1) - Math.max(x, x0));
      sum += part * all[glyph + y * w + x]!;
    }
  }
  return sum / ((x1 - x0) * (y1 - y0));
}

export function figures(text: string, fg: string, faint: string, w: number, h: number): Raster {
  atlas();
  const data = new Uint8Array(w * h * 4), cap = capFor(h), full = CAP / cap;
  const cents = text.lastIndexOf(".");
  let at = 0;
  [...text].forEach((c, i) => {
    const own = WIDTHS[c]!, step = c === "$" ? full / SIGN : full, wide = own / step;
    const first = c === "$" ? 0 : CAP_TOP;
    const color = rgb(c === "$" || (cents >= 0 && i >= cents) ? faint : fg);
    for (let y = 0; y < h - AIR; y++) for (let x = Math.floor(at); x < Math.min(w, at + wide); x++) {
      const a = Math.round(sample(starts[c]!, own, (x - at) * step, (x + 1 - at) * step, first + y * step, first + (y + 1) * step));
      if (a) data.set([...color, a], ((y + AIR) * w + x) * 4);
    }
    at += wide + (c === "$" ? SPACE : GAP) * cap;
  });
  return { w, h, data };
}

// --- the code --------------------------------------------------------------

// Always dark on white, in both modes: cameras expect it.
export function code(text: string, w: number, h: number): Raster {
  const m = qr(text), dot = Math.floor(Math.min(w, h) / DOTS);
  const data = new Uint8Array(w * h * 4);
  const left = Math.floor((w - dot * DOTS) / 2), top = Math.floor((h - dot * DOTS) / 2);
  for (let y = 0; y < dot * DOTS; y++) for (let x = 0; x < dot * DOTS; x++) {
    const on = m[Math.floor(y / dot) - QUIET]?.[Math.floor(x / dot) - QUIET];
    data.set(on ? [16, 24, 40, 255] : [255, 255, 255, 255], ((y + top) * w + x + left) * 4);
  }
  return { w, h, data };
}

// --- glass -----------------------------------------------------------------

export const TOP = 1, BOTTOM = 2, LEFT = 4, RIGHT = 8;
// One picture for every tone and edge: a pixel where nothing changes, else as
// large as a cell. A thin light line runs along the edge, round at the corners;
// outside of them is the card this one stands on, if any.
export function pane(t: { color: string; alpha: number; edge: number; mode: Mode; behind?: { color: string; alpha: number } }, cell: CellSize): Raster {
  const w = t.edge & (LEFT | RIGHT) ? Math.round(cell.w) : 1, h = t.edge & (TOP | BOTTOM) ? Math.round(cell.h) : 1;
  const data = new Uint8Array(w * h * 4), line = Math.max(1, Math.round(cell.w / 14));
  const radius = Math.min(Math.round(cell.w * 0.9), Math.floor(Math.round(cell.h) / 2));
  const flat = rgb(t.color), rim = rgb(mix(t.color, "#ffffff", t.mode === "dark" ? 0.2 : 0.75));
  const N = 4;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let inside = 0, edge = 0;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const px = x + (i + 0.5) / N, py = y + (j + 0.5) / N;
      // How far it is to each edge that this cell has.
      const dx = Math.min(t.edge & LEFT ? px : Infinity, t.edge & RIGHT ? w - px : Infinity);
      const dy = Math.min(t.edge & TOP ? py : Infinity, t.edge & BOTTOM ? h - py : Infinity);
      const d = dx < radius && dy < radius ? radius - Math.hypot(radius - dx, radius - dy) : Math.min(dx, dy);
      if (d < 0) continue;
      inside++;
      if (d < line) edge++;
    }
    const s = inside && edge / inside, part = inside / (N * N), out = t.behind?.alpha ?? 0, a = t.alpha * part + out * (1 - part);
    if (!a) continue;
    const back = t.behind ? rgb(t.behind.color) : flat, own = (t.alpha * part) / a;
    data.set([...flat.map((v, i) => Math.round((v + (rim[i]! - v) * s) * own + back[i]! * (1 - own))), Math.round(255 * a)], (y * w + x) * 4);
  }
  return { w, h, data };
}
