// The screens with a list: what there is, and everything about the one he is on.
// A long list stands at the left over the whole height, with the entry beside it;
// a short one goes over the whole width, with the entry under it.
import type { Canvas } from "./canvas.ts";
import type { Look } from "./look.ts";
import { beside, card, cards, mark, markSize, page, pick, under, where, type Box, type Inner, type Keys, type Mark, type Page, type Place } from "./parts.ts";
import { Flow, plain, type Tone } from "./plain.ts";
import { clip, width, wrap } from "./safe.ts";

// Which rows of a longer list are shown, so that the chosen one always is.
const shown = (on: number, of: number, room: number): number => Math.max(0, Math.min(of - room, on - Math.floor(room / 2)));
export function table<T>(pg: Page, i: Inner, y: number, last: number, list: readonly T[], on: number, line: (e: T, y: number, chosen: boolean) => void, focused = true): void {
  const room = last - y + 1, from = shown(on, list.length, room);
  list.slice(from, from + room).forEach((e, n) => { if (from + n === on) pick(pg, i.box, y + n, focused); line(e, y + n, from + n === on); });
}

// The list with its days (or any other groups), and under it how many more there are
// and whatever else has to be said about it.
export function days<T>(pg: Page, i: Inner, y: number, last: number, list: readonly T[], day: (e: T) => string, on: number, line: (e: T, y: number, chosen: boolean) => void, focused = true, foot = ""): void {
  const { cv, p } = pg, room = last - y + 1;
  if (room < 1) return;
  // As rows: a day has one of its own, and air above it where there is room.
  const rows: ({ day: string } | { n: number } | null)[] = [];
  list.forEach((e, n) => { const own = day(e); if (!n || own !== day(list[n - 1]!)) { if (n && pg.tall) rows.push(null); rows.push({ day: own }); } rows.push({ n }); });
  const at = rows.findIndex((r) => r && "n" in r && r.n === on);
  // The last row says that there is more, with air above it where there is room.
  const air = pg.tall && room > 4 ? 1 : 0, long = rows.length > room - (foot ? 1 + air : 0), full = long ? room - 1 - air : room;
  const from = Math.max(0, Math.min(rows.length - full, at <= full - 2 ? 0 : at - Math.floor(full / 2)));
  // A day stands only over something that happened on it. Where that leaves a row
  // free anyway, it is the air.
  const part = rows.slice(from, from + full + (long ? air : 0)), end = () => part[part.length - 1];
  if (from + full < rows.length) while (part.length > full || (part.length && !(end() && "n" in end()!))) part.pop();
  // And what is the first one says its day too.
  const first = part[0], next = part[1];
  if (first && "n" in first && first.n !== on) part[0] = next && "n" in next ? { day: day(list[first.n]!) } : null;
  part.forEach((r, k) => {
    if (!r) return;
    if ("day" in r) { cv.text(i.l, y + k, clip(r.day, i.w), p.second, { bold: true }); return; }
    if (r.n === on) pick(pg, i.box, y + k, focused);
    line(list[r.n]!, y + k, r.n === on);
  });
  const rest = rows.slice(from + part.length).filter((r) => r && "n" in r).length, says = [rest ? `${rest} more below` : "", foot].filter(Boolean).join(", ");
  if (says) cv.text(i.l, long ? last : y + rows.length + air, clip(says, i.w), p.dim);
}

// Everything about one entry. Leave out what kura does not know. `value` and `more`
// wrap and are never cut.
export interface Row { label: string; value: string; more?: string; tone?: "text" | "good" | "danger" | "second" | "agents"; soft?: boolean }
export interface Detail {
  title: string; mark?: Mark; rows: Row[];
  // What happened with it, newest first. Shown where there is room.
  log?: { title: string; none: string; lines: { at: string; what: string; right: string; tone?: "good" | "danger" | "second" }[] };
}

function titled(pg: Page, i: Inner, d: Detail): void {
  const at = pg.cv.text(i.l, i.t, clip(d.title, i.w - (d.mark ? markSize(d.mark) + 2 : 0)), pg.p.text, { bold: true });
  if (d.mark) mark(pg.cv, at + 2, i.t, d.mark);
}

type Said = { x: number; s: string; fg: string; bold?: boolean; label?: string } | null;
// The facts as lines, in three ways: one under the other with air; else label and
// words beside each other, with and without the small print. A long address goes
// under its label.
function ways({ p }: Page, i: Pick<Inner, "l" | "r">, d: Detail): [Said[], Said[], Said[]] {
  const words = (r: Row, x: number, bold: boolean): Said[] => wrap(r.value, i.r - x).map((s) => ({ x, s, fg: p[r.tone ?? "text"], bold }));
  const more = (r: Row, x: number): Said[] => (r.more ? wrap(r.more, i.r - x).map((s) => ({ x, s, fg: p.second })) : []);
  const below = d.rows.flatMap((r, n) => [...(n ? [null] : []), { x: i.l, s: r.label, fg: p.second }, ...words(r, i.l, !r.soft), ...more(r, i.l)] as Said[]);
  const w = i.l + Math.max(0, ...d.rows.map((r) => width(r.label))) + 2;
  const next = (small: boolean) => d.rows.flatMap((r): Said[] => {
    const x = Math.max(...r.value.split(" ").map(width)) <= Math.max(i.r - w, 34) && i.r - w >= 34 ? w : i.l;
    const own = [...words(r, x, !r.soft), ...(small ? more(r, x) : [])];
    return x === w ? own.map((l, n) => (n ? l : { ...l!, label: r.label })) : [{ x: i.l, s: r.label, fg: p.second }, ...own];
  });
  return [below, next(true), next(false)];
}

export function detail(pg: Page, box: Box, d: Detail, tone = pg.p.hero, pad = pg.wide ? 4 : 2): void {
  const { cv, p } = pg, i = card(pg, box, tone, pad);
  titled(pg, i, d);
  const room = i.b - i.t, all3 = ways(pg, i, d);
  const fit = all3.find((l) => l.length <= room - 1) ?? all3[2];
  const y = fit.length <= room - 1 ? i.t + 2 : i.t + 1, all = fit.length <= room;
  fit.slice(0, all ? room : room - 1).forEach((l, n) => { if (!l) return; if (l.label) cv.text(i.l, y + n, l.label, p.second); cv.text(l.x, y + n, l.s, l.fg, { bold: l.bold }); });
  // Only what is far longer than usual gets here: it says so.
  if (!all && room > 1) { cv.problems.push(`detail cut: ${d.title}`); cv.text(i.l, y + room - 1, `${fit.length - room + 1} more lines, make the window larger`, p.dim); }
}

// The same over the whole width: the facts in columns, and under them what
// happened with it, down to the end of the card.
function broad(pg: Page, box: Box, d: Detail): void {
  const cols = pg.wide ? 3 : pg.two ? 2 : 1, inner = box.w - pg.pad * 2, gap = 3, w = Math.floor((inner - gap * (cols - 1)) / cols);
  const cells = d.rows.map((r) => ({ r, value: wrap(r.value, w), more: r.more ? wrap(r.more, w) : [] }));
  const lines: (typeof cells)[] = [];
  cells.forEach((c, n) => { if (n % cols) lines[lines.length - 1]!.push(c); else lines.push([c]); });
  const high = lines.map((l) => 1 + Math.max(...l.map((c) => c.value.length + c.more.length)));
  const need = high.reduce((a, b) => a + b + 1, 0) - 1;
  if (cols === 1 || need > box.h - 4) return detail(pg, box, d, pg.p.hero, pg.pad);
  const { cv, p } = pg, i = card(pg, box, p.hero);
  titled(pg, i, d);
  let y = i.t + 2;
  lines.forEach((l, n) => {
    l.forEach(({ r, value, more }, c) => {
      const x = i.l + c * (w + gap);
      cv.text(x, y, r.label, p.second);
      value.forEach((s, k) => cv.text(x, y + 1 + k, s, p[r.tone ?? "text"], { bold: !r.soft }));
      more.forEach((s, k) => cv.text(x, y + 1 + value.length + k, s, p.second));
    });
    y += high[n]! + 1;
  });
  const room = i.b - y;
  if (!d.log || room < 2) return;
  cv.text(i.l, y++, d.log.title, p.second);
  if (!d.log.lines.length) { cv.text(i.l, y, d.log.none, p.text); return; }
  d.log.lines.slice(0, room).forEach((e, n) => {
    cv.text(i.l, y + n, e.at, p.dim);
    const end = cv.right(i.r, y + n, clip(e.right, Math.floor(i.w / 2)), p[e.tone ?? "text"]);
    cv.text(i.l + 15, y + n, clip(e.what, end - i.l - 17), p.text);
  });
}

export interface Listed<T> {
  title: string;
  place: Place;
  keys: Keys;
  list: readonly T[];
  on: number;            // the one he is on
  none: string;          // said while the list is empty: loading, failed, nothing yet
  note?: string;         // something he has to know about the whole list
  short?: number;        // rows a short list takes; left out for a long one
  stacked: number;       // the most rows the entry gets where it stands under the list
  // Paints the rows between y and last, usually with table() or days().
  paint: (pg: Page, i: Inner, y: number, last: number, on: number) => void;
  about: (e: T) => Detail;
  // One line for the plain column, and the group it belongs to.
  line: (e: T) => { s: string; right?: string; tone?: Tone };
  day?: (e: T) => string;
  // Something else in the place of the entry: a form, a question.
  instead?: { card: (pg: Page, box: Box) => void; plain: (f: Flow) => void };
}
export function master<T>(look: Look, s: Listed<T>): Canvas {
  const on = Math.max(0, Math.min(s.on, s.list.length - 1)), e = s.list[on];
  if (!cards(look)) {
    const f = new Flow().add(s.title, "text", { bold: true });
    if (s.note) f.add(s.note, "second");
    if (s.instead) { f.gap(); s.instead.plain(f); return plain(look, f, s.keys, { place: s.place }); }
    if (!e) return plain(look, f.gap().add(s.none, "second"), s.keys, { place: s.place });
    let day = "";
    s.list.forEach((e, n) => {
      const l = s.line(e), now = s.day?.(e) ?? "";
      if (now !== day) { f.gap().add(now, "second", { bold: true }); day = now; }
      f.add(l.s, "text", { right: l.right, rightTone: l.tone, row: n, bold: n === on });
      // Everything about the one he is on, right under it.
      if (n === on) for (const r of s.about(e).rows) f.add(`${r.label}: ${r.value}${r.more ? `, ${r.more}` : ""}`, "second");
    });
    return plain(look, f, s.keys, { row: on, place: s.place });
  }
  const pg = page(look, s.keys, { toast: s.place.toast }), { cv, p, body } = pg;
  const own = 3 + (pg.tall ? 1 : 0) + (s.short ?? 0) + (s.note ? 1 : 0);
  // The entry gets its title, its facts and a free row around them, but the list keeps
  // some rows as long as the facts still fit without the small print.
  const need = (): number => {
    if (s.instead || !e) return s.stacked;
    const [, all, least] = ways(pg, { l: body.x + 2, r: body.x + body.w - 2 }, s.about(e));
    return Math.max(least.length + 3, Math.min(s.stacked, all.length + 4, body.h - 10));
  };
  const [a, b] = !e && !s.instead ? [body, body] : s.short ? under(body, Math.min(own, body.h - s.stacked - 1)) : pg.two ? beside(body, pg.wide ? Math.round(body.w * 0.57) : body.w - 48) : under(body, body.h - need() - 1);
  const i = card(pg, a, p.quiet);
  const end = where(cv, i.r, i.t, s.place, { whose: true, room: i.w - width(s.title) - 4 });
  cv.text(i.l, i.t, clip(s.title, end - i.l - 2), p.text, { bold: true });
  let y = i.t + 1 + (pg.tall ? 1 : 0);
  // One line; a longer note belongs into the entry.
  if (s.note) cv.text(i.l, y++, clip(s.note, i.w), p.second);
  if (e) s.paint(pg, i, y, i.b, on);
  else wrap(s.none, i.w).slice(0, i.b - y + 1).forEach((l, n) => cv.text(i.l, y + n, l, p.second));
  if (s.instead) s.instead.card(pg, b);
  else if (e) (s.short ? broad : detail)(pg, b, s.about(e));
  return cv;
}
