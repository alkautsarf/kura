// Under 78 x 24 there are no cards: one column of words that wraps, moves with
// j and k, and keeps the keys at the bottom. Nothing is left out or cut.
import { Canvas, windowOf, type Window } from "./canvas.ts";
import type { Look } from "./look.ts";
import type { Palette } from "./palette.ts";
import { footer, where, type Keys, type Place } from "./parts.ts";
import { clip, width, wrap } from "./safe.ts";

export type Tone = keyof Pick<Palette, "text" | "second" | "dim" | "good" | "danger" | "agents">;
export interface Line {
  s: string; tone: Tone; bold?: boolean;
  chip?: { s: string; kind: "danger" | "careful" | "agent" | "plain" };
  right?: string; rightTone?: Tone;
  row?: number;   // which entry of a list it belongs to
  field?: string; // he types here: the id, and `s` is what is in it
}
export class Flow {
  readonly lines: Line[] = [];
  add(s: string, tone: Tone = "text", more: Omit<Line, "s" | "tone"> = {}): this { this.lines.push({ s, tone, ...more }); return this; }
  gap(): this { if (this.lines.length) this.lines.push({ s: "", tone: "text" }); return this; }
  fact(label: string, value: string, bold = true): this { return this.add(label, "second").add(value, "text", { bold }); }
}

// `row` is the chosen entry, `from` the first line where nothing is chosen. With a
// `place` the first row says where he is, and stays. Keys can depend on the window.
export interface PlainState { row?: number; from?: number; place?: Place }
export function plain(look: Look, flow: Flow, keys: Keys | ((win: Window) => Keys), state: PlainState = {}): Canvas {
  const cv = new Canvas(look), { p } = cv, x = 1, w = look.width - 2;
  if (cv.lone) cv.fill(0, 0, look.width, look.height, p.quiet);
  // Every line as rows on the screen.
  const rows: (Line & { first: boolean })[] = [];
  for (const l of flow.lines) {
    const chip = l.chip ? width(l.chip.s) + 3 : 0, side = l.right ? width(l.right) + 2 : 0;
    // What stands at the right gets a row of its own when both would be squeezed.
    const own = side > 0 && w - chip - side < Math.min(width(l.s), 12);
    (l.field ? [l.s] : wrap(l.s, w - chip - (own ? 0 : side))).forEach((s, i) => rows.push({ ...l, s, right: own ? undefined : l.right, first: i === 0 }));
    if (own) for (const s of wrap(l.right!, w)) rows.push({ s: "", tone: "text", right: s, rightTone: l.rightTone, row: l.row, first: true });
  }
  // The keys can take two rows or three; what they say can depend on the window.
  const of = (win: Window) => (typeof keys === "function" ? keys(win) : keys);
  const high = (win: Window) => footer(new Canvas(look), of(win), x, w, look.height - 1);
  const foot = Math.max(high({ at: 0, end: 1, step: 1 }), high({ at: 1, end: 1, step: 1 }));
  const top = state.place ? 1 : 0, room = Math.max(1, look.height - foot - 1 - top);
  const chosen = rows.findIndex((r) => r.row !== undefined && r.row === state.row);
  // It starts at the top as long as the chosen line and some under it fit.
  const want = chosen < 0 ? (state.from ?? 0) : chosen <= room - 6 ? 0 : chosen - Math.floor(room / 2);
  const win = windowOf(want, rows.length, room), from = win.at, to = Math.min(rows.length, from + room);
  if (state.place) {
    const left = where(cv, x + w, 0, state.place, { room: w - Math.min(width(state.place.wallet), 8) - 2 });
    cv.text(x, 0, clip(state.place.wallet, left - x - 2), p.text, { bold: true });
  }
  rows.slice(from, to).forEach((r, n) => {
    const y = top + n;
    if (r.row !== undefined && r.row === state.row) { cv.fill(0, y, look.width, 1, p.field); cv.fill(0, y, 1, 1, p.accent); }
    let c = x;
    if (r.chip) {
      const [fg, bg] = { danger: [p.onBand, p.band], careful: [p.onWarn, p.warnFill], agent: [p.onAgents, p.agentsFill], plain: [p.text, p.field] }[r.chip.kind] as [string, string];
      if (r.first) cv.text(c, y, ` ${r.chip.s} `, fg, { bold: true, bg });
      c += width(r.chip.s) + 3;
    }
    if (r.field) cv.field(r.field, c, y, w - (r.right ? width(r.right) + 2 : 0), r.s);
    else cv.text(c, y, r.s, p[r.tone], { bold: r.bold });
    if (r.right && r.first) cv.right(x + w, y, r.right, p[r.rightTone ?? "text"]);
  });
  cv.window = win;
  const more = rows.length > room ? [from > 0 ? "more above" : "", to < rows.length ? "more below" : ""].filter(Boolean).join(", ") : "";
  const y = look.height - foot - 1;
  if (more) cv.right(x + w, y, more, p.second);
  if (state.place?.toast) cv.text(x, y, clip(state.place.toast, w - width(more) - 2), p.text, { bold: true });
  footer(cv, of(win), x, w, look.height - 1);
  return cv;
}
