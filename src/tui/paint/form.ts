// A form or a question on a card: what it is about, the places he types in, what he
// can choose, what went wrong, and the answers. It takes the airiest shape that fits.
import { answer, answerSize, card, clip, Flow, typed, where, width, wrap, type Box, type Look, type Page, type Place } from "../../look/index.ts";

export interface Asked { id: string; label: string; value: string; hint?: string; more?: string; on: boolean }
export interface Form {
  title: string;
  place?: Place;                                       // shown beside the title
  about?: string;
  facts?: [label: string, value: string][];            // what is settled already
  fields?: Asked[];
  lines?: string[];                                    // a list, cut where there is no room for all of it
  choices?: { s: string; more: string; on: boolean }[];
  busy?: string;
  error?: string;
  answers: { k: string; does: string; usual: boolean }[]; // `usual`: lit, enter does this
  foot?: string;                                       // left out where there is no room
}

const MOST = 88;
interface Shape { tall: boolean; gap: number; foot: boolean; about: boolean }
const SHAPES: Shape[] = [
  { tall: true, gap: 1, foot: true, about: true }, { tall: true, gap: 1, foot: false, about: true },
  { tall: false, gap: 1, foot: true, about: true }, { tall: false, gap: 1, foot: false, about: true },
  { tall: false, gap: 0, foot: false, about: true }, { tall: false, gap: 0, foot: false, about: false },
];

// A label and its value, wrapped beside it.
const factLines = (facts: Form["facts"] = [], w: number) => { const x = Math.max(0, ...facts.map(([l]) => width(l))) + 2; return { x, lines: facts.flatMap(([l, value]) => wrap(value, Math.max(20, w - x)).map((line, n) => [n ? "" : l, line] as const)) }; };
// What a choice means stands beside it, and wraps there.
const moreAt = (choices: { s: string }[]): number => Math.max(0, ...choices.map((c) => width(c.s))) + 3;
const moreOf = (c: { more: string }, w: number): string[] => (w > 12 ? wrap(c.more, w) : [""]);

export function formCard(pg: Page, box: Box, f: Form, tone = pg.p.hero): void {
  const { cv, p } = pg, i = card(pg, box, tone), w = Math.min(i.w, MOST), room = i.b - i.t + 1;
  const fields = f.fields ?? [], choices = f.choices ?? [], col = moreAt(choices);
  const chosen = choices.map((c) => ({ ...c, more: moreOf(c, i.w - col) }));
  const list = (f.lines ?? []).flatMap((l) => wrap(l, w));
  // Every block with its height; `paint` gets the row it begins at. `most` is for the list.
  const blocks = (s: Shape, most = list.length): { h: number; paint: (y: number) => void }[] => {
    const words = (text: string | undefined, fg: string, bold = false) => {
      const lines = text ? wrap(text, w) : [];
      return lines.length ? [{ h: lines.length, paint: (y: number) => lines.forEach((l, n) => cv.text(i.l, y + n, l, fg, { bold })) }] : [];
    };
    const { x: label, lines: facts } = factLines(f.facts, w);
    const own = { ...pg, tall: s.tall };
    let end = i.l;
    const at = f.answers.map((a) => { const x = end, size = answerSize(a.k, a.does, s.tall); end += size + 2; return { ...a, x, size }; });
    return [
      ...(s.about ? words(f.about, p.second) : []),
      ...(facts.length ? [{ h: facts.length, paint: (y: number) => facts.forEach(([l, v], n) => { cv.text(i.l, y + n, l, p.second); cv.text(i.l + label, y + n, v, p.text, { bold: true }); }) }] : []),
      ...(list.length ? [{ h: Math.min(most, list.length), paint: (y: number) => {
        const shown = most < list.length ? [...list.slice(0, most - 1), clip(`${list.length - most + 1} more lines, make the window larger`, w)] : list;
        shown.forEach((l, n) => cv.text(i.l, y + n, l, p.text));
      } }] : []),
      ...fields.map((a) => ({ h: s.tall ? 4 : 2, paint: (y: number) => void typed(own, { ...i, w, r: i.l + w }, y, a, s.tall) })),
      ...(choices.length ? [{ h: chosen.reduce((n, c) => n + c.more.length, 0), paint: (top: number) => chosen.reduce((y, c) => {
        if (c.on) { cv.fill(box.x, y, box.w, c.more.length, p.field); cv.fill(box.x, y, 1, c.more.length, p.accent); }
        cv.text(i.l, y, c.s, p.text, { bold: c.on });
        c.more.forEach((l, n) => cv.text(i.l + col, y + n, l, p.second));
        return y + c.more.length;
      }, top) }] : []),
      ...words(f.error, p.danger, true),
      ...words(f.busy, p.text, true),
      ...(at.length ? [{ h: s.tall ? 3 : 1, paint: (y: number) => at.forEach((a) => void answer(own, a.x, y, a.size, a.k, a.does, a.usual)) }] : []),
      ...(s.foot ? words(f.foot, p.second) : []),
    ];
  };
  const high = (s: Shape, most?: number) => blocks(s, most).reduce((n, b) => n + b.h + s.gap, 1);
  const shape = SHAPES.find((s) => (pg.tall || !s.tall) && high(s) <= room) ?? SHAPES[SHAPES.length - 1]!;
  const end = f.place ? where(cv, i.r, i.t, f.place, { room: i.w - Math.min(24, width(f.title)) - 3 }) - 2 : i.r;
  cv.text(i.l, i.t, clip(f.title, end - i.l), p.text, { bold: true });
  let y = i.t + 1 + shape.gap;
  for (const b of blocks(shape, Math.max(1, list.length - Math.max(0, high(shape) - room)))) {
    if (y + b.h - 1 > i.b) { cv.problems.push(`form cut: ${f.title}`); break; }
    b.paint(y);
    y += b.h + shape.gap;
  }
}

// How many rows the card of this form wants in a window of this size.
export const formRows = (f: Form, look: Look, w = look.width - 8): number => {
  const lines = (s: string | undefined) => (s ? wrap(s, Math.min(w, MOST)).length : 0);
  const blocks = [f.about, f.facts?.length, f.lines?.length, f.choices?.length, f.error, f.busy, f.answers.length].filter(Boolean).length + (f.fields?.length ?? 0);
  return 3 + (look.height >= 29 ? Math.min(blocks + 1, look.height - 22) : 0) + lines(f.about) + (f.lines ?? []).reduce((n, l) => n + lines(l), 0) + factLines(f.facts, Math.min(w, MOST)).lines.length + (f.fields?.length ?? 0) * 2 + (f.choices ?? []).reduce((n, c) => n + moreOf(c, w - moreAt(f.choices!)).length, 0) + lines(f.error) + lines(f.busy) + (f.answers.length ? 1 : 0) + (look.height >= 29 && f.foot ? lines(f.foot) + 1 : 0);
};

// The same in the plain column.
export function formFlow(flow: Flow, f: Form): void {
  flow.add(f.title, "text", { bold: true });
  if (f.about) flow.add(f.about, "second");
  // An address beside its label would tear the label apart.
  for (const [l, value] of f.facts ?? []) if (width(value) > 30) flow.fact(l, value); else flow.add(l, "second", { right: value });
  for (const l of f.lines ?? []) flow.add(l);
  (f.fields ?? []).forEach((a) => {
    flow.add(`${a.label}${a.hint && !a.value ? `, ${a.hint}` : ""}`, a.on ? "text" : "second", { bold: a.on, right: a.more, rightTone: "second" });
    flow.add(a.value, "text", { field: a.id, row: a.on ? 0 : undefined });
  });
  (f.choices ?? []).forEach((c) => flow.add(c.s, "text", { bold: c.on, row: c.on ? 0 : undefined }).add(c.more, "second"));
  if (f.error) flow.add(f.error, "danger", { bold: true });
  if (f.busy) flow.add(f.busy, "text", { bold: true });
  if (f.answers.length) flow.gap();
  for (const a of f.answers) flow.add(a.does, "text", { bold: a.usual, chip: { s: a.k, kind: "plain" }, row: a.usual && ![...(f.fields ?? []), ...(f.choices ?? [])].some((x) => x.on) ? 0 : undefined });
}
