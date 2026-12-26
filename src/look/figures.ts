// The two large things: the total, and the code to receive with. A picture where
// the terminal draws them, else cells.
import type { Canvas } from "./canvas.ts";
import type { CellSize } from "./look.ts";
import { DOTS, qr, QUIET } from "./qr.ts";
import { drawable, figureCols } from "./raster.ts";
import { clip, width } from "./safe.ts";

// Figures out of cells, three rows high. Quarter blocks round the corners; a
// stroke is one cell.
const GLYPHS: Record<string, [string, string, string]> = {
  "0": ["▟▀▀▀▙", "█   █", "▜▄▄▄▛"],
  "1": ["▗█ ", " █ ", "▄█▄"],
  "2": ["▟▀▀▀▙", "▗▄▄▄▛", "█▄▄▄▄"],
  "3": ["▀▀▀▀▙", " ▄▄▄▛", "▄▄▄▄█"],
  "4": ["█   █", "▜▄▄▄█", "    █"],
  "5": ["█▀▀▀▀", "▀▀▀▀▙", "▄▄▄▄▛"],
  "6": ["▟▀▀▀▘", "█▀▀▀▙", "▜▄▄▄▛"],
  "7": ["▀▀▀▀█", "  ▗▟▘", "  █  "],
  "8": ["▟▀▀▀▙", "▟▀▀▀▙", "▜▄▄▄▛"],
  "9": ["▟▀▀▀▙", "▜▄▄▄█", "▗▄▄▄▛"],
  ".": [" ", " ", "▄"],
  ",": [" ", " ", "▟"],
};
export const BIG_ROWS = 3;
const bigWidth = (s: string): number => [...s].reduce((n, ch) => n + GLYPHS[ch]![0].length + 1, -1);
function big(cv: Canvas, x: number, y: number, s: string, fg: string): number {
  let c = x;
  for (const ch of s) {
    const g = GLYPHS[ch]!;
    g.forEach((line, r) => [...line].forEach((dot, i) => { if (dot !== " ") cv.text(c + i, y + r, dot, fg); }));
    c += g[0].length + 1;
  }
  return c - 1;
}

const figure = (s: string, { look }: Canvas): number | undefined => (look.open && look.cell && drawable(s) ? figureCols(s, BIG_ROWS, look.cell) : undefined);
// Whether an amount finds room as large figures, as a picture or out of cells.
export const large = (cv: Canvas, s: string, room: number): boolean => (figure(s, cv) ?? Infinity) <= room || (/^\$[\d,]+(\.\d+)?$/.test(s) && bigWidth(s.slice(1)) + 2 <= room);

// An amount like "$4,218.64" over BIG_ROWS rows, at most `room` cells wide. A
// longer one, or one with other signs, stands there as normal text. Whoever paints
// it also shows the same amount as text: a picture can be missing. Returns the
// column after it.
export function total(cv: Canvas, x: number, y: number, s: string, room: number, quiet = false): number {
  const { p } = cv, fg = quiet ? p.dim : p.text, cols = figure(s, cv);
  if (cols && cols <= room) { cv.pictures.push({ kind: "figures", text: s, fg, faint: p.dim, x, y, cols, rows: BIG_ROWS }); return x + cols; }
  const [whole = "", cents] = s.slice(1).split(".");
  if (!large(cv, s, room)) return cv.text(x, y + 1, width(s) > room ? clip(s, room) : s, fg, { bold: true });
  cv.text(x, y, "$", p.second, { bold: true });
  const end = big(cv, x + 2, y, whole, fg);
  return cents ? big(cv, end + 1, y, `.${cents}`, p.dim) : end;
}

// Out of half blocks the code is as many cells wide as it has dots, half as high.
const CELL_ROWS = Math.ceil(DOTS / 2);
const MOST_ROWS = 18;
// The largest code for this much room, in cells.
export function codeSize(cell: CellSize | undefined, cols: number, rows: number): { cols: number; rows: number } | undefined {
  if (!cell) return cols >= DOTS && rows >= CELL_ROWS ? { cols: DOTS, rows: CELL_ROWS } : undefined;
  let r = Math.min(rows, MOST_ROWS), c = Math.ceil((r * cell.h) / cell.w);
  if (c > cols) { c = cols; r = Math.floor((c * cell.w) / cell.h); }
  return Math.min(c * cell.w, r * cell.h) >= DOTS * 2 ? { cols: c, rows: r } : undefined;
}
export function code(cv: Canvas, x: number, y: number, text: string, size: { cols: number; rows: number }): void {
  if (cv.look.open && cv.look.cell) { cv.pictures.push({ kind: "code", text, x, y, ...size }); return; }
  const m = qr(text), on = (r: number, c: number) => !!m[r - QUIET]?.[c - QUIET];
  for (let r = 0; r < CELL_ROWS; r++) for (let c = 0; c < DOTS; c++) {
    const a = on(r * 2, c), b = on(r * 2 + 1, c), cell = cv.rows[y + r]?.[x + c];
    if (!cell) { cv.problems.push("code cut"); return; }
    // Dark on white in both modes.
    cell.ch = a === b ? " " : "▀"; cell.bg = (a === b ? a : b) ? "#101828" : "#ffffff"; cell.fg = a ? "#101828" : "#ffffff"; cell.solid = true;
  }
}
