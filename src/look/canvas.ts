// A sheet of cells that a screen is painted on. Everything has a fixed place: the
// painter says where, nothing wraps or moves by itself, and the tests can measure
// every letter. All text goes through safe.ts here. What does not work out is
// noted in `problems`; the tests want that list to be empty.
import type { Look } from "./look.ts";
import { palette, type Palette } from "./palette.ts";
import type { Picture } from "./pictures.ts";
import { glyphs, width } from "./safe.ts";

export interface Cell {
  ch: string; // "" is the second half of a wide character
  fg: string;
  bg: string | null; // null: the ground
  bold: boolean;
  solid: boolean;    // paint, also where cards are glass
  edge: number;      // which sides of a card the cell is at (glass.ts)
  behind: string | null; // at an edge: the card this one stands on
}
export interface TextStyle { bold?: boolean; bg?: string }
// A part that shows only some of its rows: the first one shown, the last place it
// can move to, and how far one key moves it, which never skips a row.
export interface Window { at: number; end: number; step: number }
export const windowOf = (from: number, of: number, room: number): Window => {
  const end = Math.max(0, of - room);
  return { at: Math.max(0, Math.min(end, from)), end, step: Math.max(1, Math.floor(room / 2)) };
};
// A place where he types. The canvas only shows what is in it; screen.tsx lays a
// real input over it.
export interface Field { id: string; x: number; y: number; w: number; hint: string }

export class Canvas {
  readonly w: number;
  readonly h: number;
  readonly p: Palette;
  readonly rows: Cell[][];
  readonly problems: string[] = [];
  readonly pictures: Picture[] = [];
  readonly fields: Field[] = [];
  // His window can show anything, also something dark behind a light terminal. There,
  // words that are on no card get a ground of their own: page() and plain() see to it.
  readonly lone: boolean;
  window: Window = { at: 0, end: 0, step: 1 };
  constructor(readonly look: Look) {
    this.w = look.width;
    this.h = look.height;
    this.p = palette(look);
    this.lone = look.open && (look.mode === "light" || this.p.ground !== look.bg);
    const bg = look.open ? null : this.p.ground;
    this.rows = Array.from({ length: this.h }, () => Array.from({ length: this.w }, () => ({ ch: " ", fg: this.p.text, bg, bold: false, solid: false, edge: 0, behind: null })));
  }
  private at(x: number, y: number): Cell | undefined { return this.rows[y]?.[x]; }

  // What stands behind a place.
  tone(x: number, y: number): string | null { return this.at(x, y)?.bg ?? null; }

  fill(x: number, y: number, w: number, h: number, bg: string): void {
    for (let r = y; r < y + h; r++) for (let c = x; c < x + w; c++) { const cell = this.at(c, r); if (cell) { cell.bg = bg; cell.ch = " "; cell.solid = false; } }
  }
  // A raised panel, made of tone alone, in whole rows: no edge can show a gap.
  card(x: number, y: number, w: number, h: number, tone: string): void {
    if (y < 0 || y + h > this.h || x < 0 || x + w > this.w || h < 1 || w < 1) this.problems.push(`card outside: ${x},${y} ${w}x${h}`);
    const under = this.rows.slice(Math.max(0, y), Math.max(0, y + h)).some((row) => row.slice(Math.max(0, x), Math.max(0, x + w)).some((c) => c.ch !== " "));
    if (under) this.problems.push(`card over something: ${x},${y} ${w}x${h}`);
    const behind = this.tone(x, y);
    this.fill(x, y, w, h, tone);
    for (let r = y; r < y + h; r++) for (let c = x; c < x + w; c++) { const cell = this.at(c, r); if (cell) { cell.behind = behind; cell.edge = (r === y ? 1 : 0) | (r === y + h - 1 ? 2 : 0) | (c === x ? 4 : 0) | (c === x + w - 1 ? 8 : 0); } }
  }
  // Returns the column after the text.
  text(x: number, y: number, s: string, fg: string, style: TextStyle = {}): number {
    let c = x, over = false;
    for (const { ch, w } of glyphs(s)) {
      const cell = this.at(c, y), next = this.at(c + 1, y);
      if (!cell || (w === 2 && !next)) { this.problems.push(`cut at ${c},${y}: ${s}`); break; }
      if (!over && ch !== " " && (cell.ch !== " " || (w === 2 && next!.ch !== " "))) { over = true; this.problems.push(`overlap at ${c},${y}: ${s}`); }
      // Half of a wide character cannot stay alone.
      if (cell.ch === "") this.at(c - 1, y)!.ch = " ";
      if (this.at(c + w, y)?.ch === "") this.at(c + w, y)!.ch = " ";
      for (const [part, sign] of w === 2 ? [[cell, ch], [next!, ""]] as const : [[cell, ch]] as const) {
        part.ch = sign; part.fg = fg; part.bold = style.bold ?? false;
        if (style.bg) { part.bg = style.bg; part.solid = true; }
      }
      c += w;
    }
    return c;
  }
  // Ends right before column `x`. Returns the column it begins at.
  right(x: number, y: number, s: string, fg: string, style: TextStyle = {}): number {
    const from = x - width(s);
    this.text(from, y, s, fg, style);
    return from;
  }
  // Where he types, `w` cells wide, with what is in it now (its end, when it is
  // longer) or, while it is empty, a hint.
  field(id: string, x: number, y: number, w: number, value: string, hint = ""): void {
    this.fields.push({ id, x, y, w, hint });
    if (x < 0 || y < 0 || y >= this.h || x + w > this.w || w < 1) this.problems.push(`field outside: ${id}`);
    const all = glyphs(value || hint);
    let from = all.length;
    if (value) for (let used = 0; from > 0 && (used += all[from - 1]!.w) < w; ) from--;
    let used = 0;
    const part = value ? all.slice(from) : all.filter((g) => (used += g.w) <= w);
    this.text(x, y, part.map((g) => g.ch).join(""), value ? this.p.text : this.p.dim, { bold: !!value });
  }
}
