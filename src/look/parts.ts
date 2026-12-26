// The few pieces all screens are made of. A screen begins with page(): it draws the
// keys at the bottom and tells where cards may stand. Under 78 x 24 there are no
// cards (cards() says so), use plain.ts there.
import { Canvas } from "./canvas.ts";
import type { Look } from "./look.ts";
import type { Palette } from "./palette.ts";
import { clip, width } from "./safe.ts";

export type Keys = [key: string, does: string][];
export interface Box { x: number; y: number; w: number; h: number }

// Where he is. Every view gets this from the app and shows the wallet, the network
// and the marks (marks()) somewhere.
export interface Place {
  wallet: string; address: string; watchOnly: boolean;
  network: string; coin: string;
  test: boolean;  // test coins only
  asOf: string;   // "14:10" when the numbers are no longer fresh, else ""
  toast: string;  // a short word about the last key, else ""
}

export interface Page {
  look: Look; cv: Canvas; p: Palette;
  body: Box;     // where cards may stand
  pad: number;   // from the edge of a card to its words
  tall: boolean; // room for air
  two: boolean;  // room for two cards beside each other
  wide: boolean; // and for whole sentences in them
}
export const cards = (look: Look): boolean => look.width >= 78 && look.height >= 24;

const keyWidth = ([k, does]: Keys[number]): number => width(k) + 3 + width(does);
const footGap = (w: number): number => (w >= 110 ? 4 : 2);
const footRows = (keys: Keys, w: number): Keys[] => {
  const rows: Keys[] = [[]], gap = footGap(w);
  let used = 0;
  for (const k of keys) {
    const own = keyWidth(k);
    if (used && used + gap + own > w) { rows.push([]); used = 0; }
    used += (used ? gap : 0) + own;
    rows[rows.length - 1]!.push(k);
  }
  return rows;
};
// The keys, at the bottom. They wrap, they are never cut. Returns their rows.
export function footer(cv: Canvas, keys: Keys, x: number, w: number, bottom: number): number {
  const gap = footGap(w), rows = footRows(keys, w);
  rows.forEach((row, i) => {
    let c = x;
    for (const [k, does] of row) c = key(cv, c, bottom - rows.length + 1 + i, k, does) + gap;
  });
  return rows.length;
}

export function page(look: Look, keys: Keys, { toast = "", max = 176 } = {}): Page {
  const cv = new Canvas(look), { p } = cv;
  const margin = look.width >= 100 ? 2 : 1, tall = look.height >= 29;
  const w = Math.min(look.width - margin * 2, max), x = Math.floor((look.width - w) / 2);
  const pad = look.width >= 130 ? 4 : look.width >= 100 ? 3 : 2;
  const top = tall ? 1 : 0;
  const rows = footRows(keys, w - pad * 2).length, h = look.height - top * 2 - rows - 1;
  if (cv.lone) cv.card(x, top + h + 1, w, rows, p.quiet);
  footer(cv, keys, x + pad, w - pad * 2, look.height - 1 - top);
  if (toast) { const s = clip(toast, w - pad * 2 - 2); if (cv.lone) chip(cv, x + pad - 1, top + h, s, p.text, p.field); else cv.text(x + pad, top + h, s, p.text, { bold: true }); }
  return { look, cv, p, pad, tall, two: look.width >= 100, wide: look.width >= 130, body: { x, y: top, w, h } };
}

// A card. What it returns is where words may stand in it: from column l up to
// (not including) r, from row t to row b.
export interface Inner { l: number; r: number; w: number; t: number; b: number; box: Box; tone: string }
export function card(pg: Page, box: Box, tone: string, pad = pg.pad): Inner {
  pg.cv.card(box.x, box.y, box.w, box.h, tone);
  return { l: box.x + pad, r: box.x + box.w - pad, w: box.w - pad * 2, t: box.y + 1, b: box.y + box.h - 2, box, tone };
}
export const beside = (b: Box, left: number): [Box, Box] => [{ ...b, w: left }, { ...b, x: b.x + left + 2, w: b.w - left - 2 }];
export const under = (b: Box, top: number): [Box, Box] => [{ ...b, h: top }, { ...b, y: b.y + top + 1, h: b.h - top - 1 }];

// A key and what it does. Returns the column after it.
export function key(cv: Canvas, x: number, y: number, k: string, does: string, bg = cv.p.field): number {
  const { p } = cv, loud = cv.tone(x, y) === p.field && bg !== p.field;
  return cv.text(cv.text(x, y, ` ${k} `, p.text, { bold: true, bg }) + 1, y, does, loud ? p.text : p.second);
}
export const keySize = (k: string, does: string): number => keyWidth([k, does]);
export const chip = (cv: Canvas, x: number, y: number, s: string, fg: string, bg: string): number => cv.text(x, y, ` ${s} `, fg, { bold: true, bg });

// A short mark beside a name. Agents are only coral words, never a filled box.
export interface Mark { s: string; kind: "waiting" | "failed" | "agent" | "test" | "use" | "old" }
export function mark(cv: Canvas, x: number, y: number, m: Mark): number {
  const { p } = cv;
  if (m.kind === "agent") return cv.text(x, y, m.s, p.agents, { bold: true });
  const [fg, bg] = { waiting: [p.onWarn, p.warnFill], failed: [p.onBand, p.band], test: [p.text, p.field], old: [p.text, p.field], use: [p.onAccent, p.accent] }[m.kind] as [string, string];
  // On the row he is on, a mark in its colour would not show.
  return chip(cv, x, y, m.s, fg, bg === cv.tone(x, y) ? p.quiet : bg);
}
export const markSize = (m: Mark): number => width(m.s) + (m.kind === "agent" ? 0 : 2);

// What he must not miss about where he is.
export const marks = (at: Place): Mark[] => [
  ...(at.test ? [{ s: "test coins", kind: "test" as const }] : []),
  ...(at.asOf ? [{ s: `as of ${at.asOf}`, kind: "old" as const }] : []),
];
// "Base" with its marks, ending before column `x`. With `whose`, "main on Base": for
// screens that do not show the wallet themselves. At most `room` cells; the marks
// stay whole. Returns the column it begins at.
export function where(cv: Canvas, x: number, y: number, at: Place, { whose = false, room = 60 } = {}): number {
  let from = x;
  for (const m of marks(at).reverse()) { from -= markSize(m); mark(cv, from, y, m); from -= 2; }
  const left = room - (x - from), name = whose ? `${clip(at.wallet, Math.max(6, left - width(at.network) - 4))} on ${at.network}` : at.network;
  return cv.right(from, y, clip(name, Math.max(8, left)), whose ? cv.p.second : cv.p.text, { bold: !whose });
}

// An answer: a wide key cap, with air around it where there is room (3 rows when
// the page is tall, else 1).
export const answerSize = (k: string, does: string, tall: boolean): number => width(k) + width(does) + (tall ? 8 : 5);
export function answer(pg: Page, x: number, y: number, w: number, k: string, does: string, usual: boolean): number {
  const { cv, p } = pg, rows = pg.tall ? 3 : 1, r = y + (rows - 1) / 2;
  cv.card(x, y, w, rows, usual ? p.accent : p.field);
  const at = cv.text(x + (pg.tall ? 2 : 0), r, ` ${k} `, usual ? p.accent : p.text, { bold: true, bg: usual ? p.onAccent : p.quiet });
  cv.text(at + 2, r, does, usual ? p.onAccent : p.text, { bold: true });
  return x + w;
}

// The row he is on: a lighter band through the whole card with a blue beginning.
// Paint it before the words of the row.
export function pick(pg: Page, box: Box, y: number, focused = true): void {
  pg.cv.fill(box.x, y, box.w, 1, pg.p.field);
  if (focused) pg.cv.fill(box.x, y, 1, 1, pg.p.accent);
}

// A label and its words, one under the other.
export function fact(pg: Page, x: number, y: number, label: string, value: string, more?: string, bold = true): void {
  pg.cv.text(x, y, label, pg.p.second);
  pg.cv.text(x, y + 1, value, pg.p.text, { bold });
  if (more) pg.cv.text(x, y + 2, more, pg.p.second);
}

// Something he types into: its label, and under it a dark hole with a blue
// beginning while it is the one. `tall` 3 rows, else 1. Returns the row after it.
export function typed(pg: Page, i: Inner, y: number, f: { id: string; label: string; value: string; hint?: string; more?: string; on: boolean }, tall = pg.tall): number {
  const { cv, p } = pg, high = tall ? 3 : 1, r = y + 1 + (high - 1) / 2;
  cv.text(i.l, y, f.label, f.on ? p.text : p.second, { bold: f.on });
  cv.card(i.l, y + 1, i.w, high, f.on || i.tone === p.quiet ? p.field : p.quiet);
  if (f.on) cv.fill(i.l, y + 1, 1, high, p.accent);
  const more = f.more ? clip(f.more, Math.floor(i.w / 2)) : "", end = more ? cv.right(i.r - 2, r, more, p.second) - 2 : i.r - 2;
  cv.field(f.id, i.l + 3, r, end - i.l - 3, f.value, f.hint);
  return y + 1 + high;
}
