// The approval window: one card, one question, words alone. The places are the same
// in every request: who asks, the question, what leaves and arrives (or what is
// signed), who and where, what was found, the answers. Nothing is ever shortened
// here: what does not fit on the card is asked in one plain column, and what does not
// fit into a part moves with j and k. Every painting says which rows of which part
// stand on it, so that the window knows what he has seen (Seen).
import { answer, answerSize, Canvas, card, chip, clip, key, keySize, page, windowOf, width, wrap, type Box, type Look, type Page, type Palette, type Window } from "../look/index.ts";
import { footer, type Keys } from "../look/parts.ts";
import { glyphs } from "../look/safe.ts";
import type { Question, Side } from "./question.ts";

export interface Part { id: string; rows: number; from: number; to: number }
export interface Painted { canvas: Canvas; id: string; parts: Part[] }

// What was on the screen, in this size. A part with other words is another part.
export class Seen {
  private readonly rows = new Map<string, Set<number>>();
  add({ id, from, to }: Part): void {
    let own = this.rows.get(id);
    if (!own) this.rows.set(id, own = new Set());
    for (let n = from; n < to; n++) own.add(n);
  }
  // Whether something of it is still to be read, once this painting is out.
  misses({ id, rows, from, to }: Part, shown = true): boolean {
    const own = this.rows.get(id);
    let n = own?.size ?? 0;
    if (shown) for (let r = from; r < to; r++) if (!own?.has(r)) n++;
    return n < rows;
  }
  clear(): void { this.rows.clear(); }
}

export interface State {
  from?: number;
  unread?: boolean;    // raw data: whether the question has something to read
  yes?: string | null; // the letters of YES so far, null when he is not typing
  wait?: boolean;      // for a moment no key decides
  done?: { text: string; key?: string };
  toast?: string;
}
export const READ_FIRST = "Read the rest first", WAIT = "One moment", TYPE = "Approve by typing YES", CHECKS_FIRST = "Your yes after the checks";

// Long texts as rows. Nothing is dropped, spaces neither.
const folded = new Map<string, string[]>();
export function fold(text: string, w: number): string[] {
  const id = `${w} ${text}`, known = folded.get(id);
  if (known) return known;
  const out = text.replaceAll("\t", "    ").split(/\r\n|\n/).flatMap((line) => {
    const all = glyphs(line), rows: string[] = [];
    for (let from = 0; ;) {
      let to = from, used = 0, space = 0;
      while (to < all.length && used + all[to]!.w <= w) { used += all[to]!.w; to++; if (all[to - 1]!.ch === " ") space = to; }
      // A word goes to the next row as long as it fits there whole.
      let next = to, long = to >= all.length ? 0 : all.slice(space, to).reduce((n, g) => n + g.w, 0);
      while (long && long <= w && next < all.length && all[next]!.ch !== " ") long += all[next++]!.w;
      const end = to >= all.length ? all.length : all[to]!.ch === " " ? to : space > from && long <= w ? space : Math.max(to, from + 1);
      rows.push(all.slice(from, end).map((g) => g.ch).join(""));
      if (end >= all.length) return rows;
      from = end;
    }
  });
  if (folded.size > 12) folded.clear();
  folded.set(id, out);
  return out;
}

type Tone = "text" | "second" | "good" | "agents";
interface Row { s: string; tone?: Tone; bold?: boolean; which?: string; right?: string; chip?: "danger" | "careful" | "agent"; tag?: string; first?: boolean; theirs?: boolean }
const CHIP = 9;
const paints = (p: Palette, kind: NonNullable<Row["chip"]>): [string, string] => ({ danger: [p.onBand, p.band], careful: [p.onWarn, p.warnFill], agent: [p.onAgents, p.agentsFill] } as const)[kind] as [string, string];

const sideRows = (s: Side): Row[] => [
  ...s.list.flatMap((a): Row[] => [{ s: a.what, which: a.which, right: a.usd, bold: true, tone: a.good ? "good" : "text" }, ...(a.more ? [{ s: a.more, tone: "second" as const }] : [])]),
  ...(s.list.length ? [] : [{ s: s.none, bold: s.none === "nothing" }]),
  ...(s.note ? [{ s: s.note, tone: s.list.length > 0 && !s.note.startsWith("sends") ? "second" as const : "text" as const }] : []),
];
const checksOf = (q: Question, w: number): Row[] => [
  ...(q.checking ? wrap("still checking, that can take some seconds", w + CHIP + 1).map((s) => ({ s })) : []),
  ...q.findings.flatMap((f) => wrap(f.message, w).map((s, n): Row => (f.level === "safe" ? { s } : { s, bold: f.level === "danger", chip: f.level === "danger" ? "danger" : "careful", first: !n }))),
  ...(!q.checking && !q.findings.length ? wrap("nothing found that speaks against it", w + CHIP + 1).map((s) => ({ s })) : []),
];
const said = (r: Row): string => [r.tag, r.chip, r.s, r.which, r.right].filter(Boolean).join("|");
const partOf = (name: string, lines: string[], win?: Window, room = 0): Part => ({ id: `${name}\n${lines.join("\n")}`, rows: lines.length, from: win?.at ?? 0, to: win ? Math.min(lines.length, win.at + room) : lines.length });
const painted = (canvas: Canvas, parts: Part[]): Painted => ({
  canvas, id: parts.map((x) => `${x.id} ${x.rows}`).join("\n\n"),
  // What was cut was not shown.
  parts: canvas.problems.length ? parts.map((x) => ({ ...x, to: x.from })) : parts,
});
const says = (w: Window, room: number, of: number): string => `line ${w.at + 1} to ${Math.min(of, w.at + room)} of ${of}`;
const worst = (q: Question) => q.findings.find((f) => f.level === "danger");
const begins = (q: Question): string => (q.yes.startsWith("Send") ? "You send" : "You ask this");
const askedBy = (q: Question): string => (q.agent ? `${q.agent}, an agent` : q.site ? "a site, no agent" : "here in kura");
const ending = (done: NonNullable<State["done"]>, w: number): string[] => [...wrap(done.text, w), ...(done.key ? wrap(done.key, w) : [])];
const letters = (yes: string) => `Type YES  ${yes.padEnd(3, "_")}`;

// --- the card --------------------------------------------------------------

// The rows of the card go first to what has to be there, then to air, then to what
// has more to say than its place holds.
function onCard(q: Question, look: Look, state: State, seen: Seen, raw: boolean): Painted | null {
  if (look.width < 78 || look.height < 17) return null;
  const pg = page(look, [], { max: 116 }), { cv, p } = pg, { x, w } = pg.body, l = x + pg.pad, r = x + w - pg.pad, inner = r - l;
  const two = inner >= 88, half = Math.floor((inner - 2) / 2), { tall } = pg, bad = q.level === "danger";
  let fits = true;
  const fixed: string[] = [];
  // One of the things that always stand there; it has to fit up to `end`.
  const say = (c: number, end: number, y: number, s: string, tone: Tone = "text", bold = false): number => {
    if (width(s) > end - c) fits = false;
    fixed.push(s);
    return fits ? cv.text(c, y, s, p[tone], { bold }) : c;
  };

  const sides = !raw && q.sides ? q.sides.map(sideRows) as [Row[], Row[]] : undefined, tileW = half - 4;
  const cx = l + (two ? 11 : 13), checks = checksOf(q, r - cx - CHIP - 1), head = tall ? 3 : 1, foot = tall ? 3 : 1, facts = two ? (tall ? 6 : q.to ? 4 : 3) : q.to ? 5 : 3, most = tall ? look.height - 2 : look.height;
  const checkLeast = Math.min(checks.length, 3), firm = head + 1 + facts + checkLeast + foot + 1;
  // Two tiles beside each other, or everything in one list where they are too small.
  const deep = sides ? 1 + Math.max(...sides.map((s) => s.length)) : 0;
  const tileFits = (s: Side, rows: Row[]) => rows.every((r) => width(r.s) + (r.which ? width(r.which) + 2 : 0) + (r.right && s.list.length > 1 ? width(r.right) + 2 : 0) <= tileW)
    && width(s.label) + (s.list.length === 1 && s.list[0]!.usd ? width(s.list[0]!.usd) + 2 : 0) <= tileW;
  const tiles = !!sides && q.sides!.every((s, n) => tileFits(s, sides[n]!)) && firm + deep + 2 <= most;
  const list: Row[] = raw ? [...q.raw.facts.flatMap((s) => fold(s, inner - 4).map((f) => ({ s: f, tone: "second" as const }))), { s: "" }, { s: q.raw.label, tone: "second" as const }, ...fold(q.raw.text, inner - 4).map((s) => ({ s }))]
    : tiles ? []
    : sides ? q.sides!.flatMap((s, n) => [{ s: s.label, tone: "second" as const }, ...sides[n]!.flatMap((row) => {
      const beside = (row.which ? width(row.which) + 2 : 0) + (row.right ? width(row.right) + 2 : 0);
      return wrap(row.s, inner - 4 - beside).map((s, k) => ({ ...row, s, ...(k ? { which: undefined, right: undefined } : {}) }));
    })])
    : fold(q.words!.text, inner - 4).map((s) => ({ s }));

  const mainNeeds = tiles ? deep : list.length + 1;
  let mainRows = tiles ? deep : Math.min(mainNeeds, 3), checkRows = checkLeast;
  const H = tall ? Math.max(28, Math.min(most, firm + mainNeeds + checks.length - checkLeast + 8)) : look.height;
  // While something can still be found its place stays free. One row is always empty
  // over the answers.
  let spare = H - firm - mainRows - (q.checking ? 3 - checkRows : 0);
  if (spare < 0) return null;
  const give = (n: number) => { const got = spare >= n ? n : 0; spare -= got; return got; };
  const grow = (have: number, needs: number) => have + give(Math.min(spare, needs - have));
  const closing = tall ? give(1) : 0;
  let afterAsked = give(1);
  const afterHead = give(1);
  let afterMain = give(1);
  const afterFacts = give(1), below = closing || give(1), wants = mainNeeds - mainRows;
  // Air inside does not hide the last lines: then it comes from around the box.
  if (!tiles && spare >= wants && spare - 2 < wants) {
    if (afterAsked) { afterAsked = 0; spare++; }
    if (spare - 2 < wants && afterMain) { afterMain = 0; spare++; }
  }
  const padding = !tiles && spare >= wants && spare - 2 < wants ? 0 : give(2) / 2;
  // An amount stands alone where there is room.
  const airy = tiles && tall && deep < 4 ? give(1) : 0;
  mainRows += airy;
  const between = !tall && two && q.to ? give(1) : 0;
  if (!tiles) mainRows = grow(mainRows, mainNeeds);
  checkRows = grow(checkRows, checks.length);

  const top = Math.floor((look.height - H) / 2), box = { x, y: top, w, h: H };
  cv.fill(0, 0, look.width, look.height, p.ground);
  card(pg, box, bad ? p.dangerCard : p.hero);
  const low = bad ? p.dangerTile : p.quiet;

  // Who asks, or why not to: always on top, in one line.
  cv.fill(x, top, w, head, bad ? p.band : p.field);
  let y = top + (tall ? 1 : 0);
  const wallet = q.wallet?.name;
  if (bad) {
    let end = r;
    if (q.agent) { end = r - 26; chip(cv, r - 24, y, "AN AGENT ASKS, NOT YOU", p.onAgents, p.agentsFill); }
    const why = worst(q)?.message;
    const at = cv.text(l, y, "DANGER", p.onBand, { bold: true }) + 3;
    // Whole under "Checks".
    cv.text(at, y, clip(why ? `Do not approve: ${why}` : "Do not approve", end - at), p.onBand, { bold: true });
  } else if (q.agent) say(chip(cv, l, y, "AN AGENT ASKS, NOT YOU", p.onAgents, p.agentsFill) + 2, r, y, `${q.agent} wants your ${wallet ? `${wallet} ` : ""}wallet`, "text", true);
  else if (q.here) say(l, r, y, `${begins(q)} from your ${wallet ? `${wallet} ` : ""}wallet`, "text", true);
  else say(say(l, r, y, q.site!, "text", true) + 1, r, y, `asks for your ${wallet ? `${wallet} ` : ""}wallet`);

  y = top + head + afterHead;
  say(l, r, y, q.asked, "text", true);
  if (q.agent && fits) { const i = q.asked.indexOf(q.agent); for (let c = i; i >= 0 && c < i + q.agent.length; c++) cv.rows[y]![l + c]!.fg = p.agents; }
  y += 1 + afterAsked;

  const parts: Part[] = [], wide: Box = { x: l, y, w: inner, h: mainRows + padding * 2 };
  let win: Window = { at: 0, end: 0, step: 1 };
  if (tiles) {
    q.sides!.forEach((s, n) => {
      const i = card(pg, { ...wide, x: n ? r - half : l, w: half }, low, 2), rows = sides![n]!, one = s.list.length === 1 ? s.list[0]! : undefined;
      let row = wide.y + padding;
      say(i.l, i.r, row, s.label, "second");
      if (one?.usd) { fixed.push(one.usd); cv.right(i.r, row, one.usd, p.second); }
      row += 1 + airy;
      for (const a of rows) {
        const at = say(i.l, i.r, row, a.s, a.tone, a.bold);
        if (a.which) say(at + 2, i.r, row, a.which, "second");
        if (a.right && !one) { fixed.push(a.right); cv.right(i.r, row, a.right, p.second); }
        row++;
      }
    });
  } else {
    const i = card(pg, wide, low, 2), room = mainRows - 1, y0 = wide.y + padding, label = raw ? "Raw data" : q.words?.label ?? "What moves";
    win = windowOf(state.from ?? 0, list.length, room);
    const hint = win.end ? says(win, room, list.length) : "", hintAt = i.r - (hint ? keySize("j k", hint) : 0);
    if (i.l + width(label) + 3 > hintAt) fits = false;
    if (!fits) return null;
    let c = cv.text(i.l, y0, label, p.second) + 3;
    if (raw) {
      if (state.toast) cv.text(c, y0, state.toast, p.text, { bold: true });
      else c = key(cv, key(cv, c, y0, "c", "Copy", bad ? p.field : p.hero) + 2, y0, "e", "Larger", bad ? p.field : p.hero);
    } else fixed.push(label);
    if (hint) key(cv, hintAt, y0, "j k", hint, bad ? p.field : p.hero);
    list.slice(win.at, win.at + room).forEach((row, n) => {
      const at = cv.text(i.l, y0 + 1 + n, row.s, p[row.tone ?? "text"], { bold: row.bold });
      if (row.which) cv.text(at + 2, y0 + 1 + n, row.which, p.second);
      if (row.right) cv.right(i.r, y0 + 1 + n, row.right, p.second);
    });
    if (!raw) parts.push(partOf(`main ${inner}`, list.map(said), win, room));
  }
  y += wide.h + afterMain;

  // Who and where: beside each other, each address whole and alone on its line.
  const by = askedBy(q), site = q.site ?? "you", byTone: Tone = q.agent ? "agents" : "second";
  const address = q.wallet ? q.wallet.address ?? "its address is not known" : "not chosen yet", mine = (from: string) => (wallet ? `${from} ${wallet} wallet` : "Your wallet");
  if (two) {
    const rx = r - half, end = rx - 2;
    if (q.to) { say(l, end, y, q.to.label, "second"); say(l, end, y + 1, q.to.address, "text", true); say(l, end, y + 2, q.to.name, "second"); }
    else { say(l, end, y, "Asked by", "second"); say(l, end, y + 1, site, "text", true); say(l, end, y + 2, by, byTone); }
    say(rx, r, y, mine(q.to ? "From your" : "Your"), "second");
    say(rx, r, y + 1, address);
    if (tall) {
      const y2 = y + 4;
      if (q.to) { say(l, end, y2, "Asked by", "second"); say(say(l, end, y2 + 1, site, "text", true) + 2, end, y2 + 1, by, byTone); }
      else { say(l, end, y2, "Costs", "second"); say(l, end, y2 + 1, q.cost, "text", true); }
      say(rx, r, y2, `Network${q.chain === undefined ? "" : ` ${q.chain}`}${q.to ? " and fee" : ""}`, "second");
      const at = say(rx, r, y2 + 1, q.network, "text", true);
      if (q.to) say(at + 3, r, y2 + 1, q.cost);
    } else {
      const at = say(rx, r, y + 2, q.numbered, "text", true), y2 = y + 3 + between;
      if (!q.to) say(at + 3, r, y + 2, q.cost);
      else say(Math.max(rx, say(say(say(l, r, y2, "Asked by ", "second"), r, y2, site, "text", true) + 2, r, y2, by, byTone) + 3), r, y2, q.cost);
    }
  } else {
    let n = y;
    const v = l + 13, line = (label: string, s: string, more = "", tone: Tone = "second") => {
      say(l, v, n, label, "second");
      const at = say(v, r, n++, s, "text", true);
      if (more) say(at + 2, r, n - 1, more, tone);
    };
    if (q.to) { line(q.to.label.length < 12 ? q.to.label : "For", q.to.address); say(v, r, n++, q.to.name, "second"); }
    line("From", wallet ?? "your wallet", address);
    line("Asked by", site, by, byTone);
    line("Network", q.numbered, q.cost, "text");
  }
  y += facts + between + afterFacts;

  // The answers. In a danger there is no button for yes: it takes a word, and
  // Touch ID after it. And no yes at all before everything was on the screen.
  const last = top + H - below - foot, mid = last + (tall ? 1 : 0);
  if (state.done) {
    const lines = ending(state.done, inner), from = Math.max(y, Math.min(mid, top + H - below - lines.length));
    lines.slice(0, top + H - from).forEach((s, n) => cv.text(l, from + n, s, p.text, { bold: true }));
    cv.window = win;
    return fits ? painted(cv, []) : null;
  }
  // What was found. With more of it than fits the rest is a key away.
  const found = windowOf(raw ? 0 : (state.from ?? 0) - win.end, checks.length, checkRows);
  cv.text(l, y, "Checks", p.second);
  checks.slice(found.at, found.at + checkRows).forEach((f, n) => {
    if (f.chip && f.first) { const [fg, bg] = paints(p, f.chip); chip(cv, cx, y + n, f.chip === "danger" ? "DANGER " : "CAREFUL", fg, bg); }
    cv.text(cx + (f.chip ? CHIP + 1 : 0), y + n, f.s, p.text, { bold: f.bold });
  });
  if (found.end && checkRows > 2) {
    const upTo = `${found.at + checkRows} of ${checks.length}`;
    if (width(upTo) >= cx - l) return null;
    cv.text(l, y + 1, upTo, p.text);
    key(cv, l, y + 2, "j k", "more");
  }
  if (raw) { cv.window = win; } else {
    parts.push(partOf(`checks ${inner}`, checks.map(said), found, checkRows), partOf("fixed", [...fixed, String(bad)]));
    cv.window = { at: win.at + found.at, end: win.end + found.end, step: Math.min(win.end ? win.step : 99, found.end ? found.step : 99, 99) };
  }
  const unread = raw ? !!state.unread : parts.some((part) => seen.misses(part)), wait = !!state.wait;
  let at = l;
  if (unread) at = raw ? key(cv, l, mid, "tab", `Back, ${READ_FIRST.toLowerCase()}`) : key(cv, l, mid, "j", READ_FIRST);
  else if (!q.ready) at = cv.text(l, mid, q.checking ? CHECKS_FIRST : "One moment, kura is reading it", p.second);
  else if (bad && typeof state.yes === "string") at = cv.text(l, mid, letters(state.yes), p.text, { bold: true });
  else if (bad) at = key(cv, l, mid, "a", (wait ? WAIT : TYPE).padEnd(TYPE.length));
  else at = answer(pg, l, last, answerSize("a", q.yes, tall) + (tall ? 2 : 0), "a", (wait ? WAIT : q.yes).padEnd(q.yes.length), !q.agent && !wait);
  answer(pg, Math.max(at + 2, l + (tall ? 33 : 30)), last, answerSize("r", "Reject", tall) + 2, "r", "Reject", bad && !wait);
  key(cv, r - 14, mid, "tab", raw ? "Back    " : "Raw data");
  return fits ? painted(cv, parts) : null;
}

// --- the column ------------------------------------------------------------

function foot(look: Look, ways: Keys[][]): { keys: Keys[]; rows: number } {
  // The first way whose keys fit and leave more room than they take.
  const high = (keys: Keys) => { const cv = new Canvas(look), rows = footer(cv, keys, 1, look.width - 2, look.height - 1); return cv.problems.length ? 99 : rows; };
  const sized = ways.map((keys) => ({ keys, rows: Math.max(...keys.map(high)) }));
  return sized.find((s) => s.rows * 2 < look.height) ?? sized[sized.length - 1]!;
}

interface Block { name: string; rows: Row[] }
function column(q: Question, look: Look, state: State, seen: Seen, raw: boolean): Painted {
  const cv = new Canvas(look), { p } = cv, x = 1, w = look.width - 2, bad = q.level === "danger", blocks: Block[] = [];
  cv.fill(0, 0, look.width, look.height, p.ground);
  const add = (name: string, rows: Row[]) => {
    if (rows.length) blocks.push({ name, rows: rows.flatMap((row): Row[] => {
      const room = w - (row.chip ? width(row.tag!) + 3 : 0);
      if (row.chip && room < 12) return [{ s: "", chip: row.chip, tag: row.tag, first: true }, ...wrap(row.s, w).map((s) => ({ ...row, s, chip: undefined, tag: undefined }))];
      const beside = (row.which ? width(row.which) + 2 : 0) + (row.right ? width(row.right) + 2 : 0), own = beside > 0 && width(row.s) + beside > room;
      return [
        ...wrap(row.s, room).map((s, n) => ({ ...row, s, first: !n, ...(n || own ? { which: undefined, right: undefined } : {}) })),
        ...(own ? wrap([row.which, row.right].filter(Boolean).join("  "), w).map((s) => ({ s, tone: "second" as const })) : []),
      ];
    }) });
  };
  // What somebody else wrote lies on a ground of its own, so that it cannot pass for
  // what the window says itself.
  const theirs = (text: string): Row[] => fold(text, Math.max(1, w - 2)).map((s) => ({ s, theirs: true }));
  const gap = () => add("gap", [{ s: "" }]), wallet = q.wallet ? `${q.wallet.name} wallet` : "wallet";
  if (raw) {
    add("asked", [{ s: q.asked, bold: true }]);
    blocks.push({ name: "raw", rows: [...q.raw.facts, "", q.raw.label].flatMap((s) => fold(s, w).map((f) => ({ s: f, tone: "second" as const }))) });
    blocks.push({ name: "data", rows: theirs(q.raw.text) });
  } else {
    if (bad) add("danger", [{ s: "Do not approve.", bold: true, chip: "danger", tag: "DANGER" }]);
    if (q.agent) add("who", [{ s: `${q.agent} wants your ${wallet}`, bold: true, chip: "agent", tag: "AN AGENT ASKS" }, { s: `through ${q.site}`, tone: "second" }]);
    else add("who", [{ s: q.here ? `${begins(q)} from your ${wallet}, ${q.here}` : `${q.site} asks for your ${wallet}`, tone: "second" }]);
    add("asked", [{ s: q.asked, bold: true }]);
    if (q.checking) add("checking", [{ s: "still checking, that can take some seconds" }]);
    for (const f of q.findings) add("checks", [f.level === "safe" ? { s: f.message } : { s: f.message, bold: f.level === "danger", chip: f.level === "danger" ? "danger" : "careful", tag: f.level === "danger" ? "DANGER " : "CAREFUL" }]);
    gap();
    for (const s of q.sides ?? []) add(s.label, [{ s: s.label, tone: "second" }, ...sideRows(s)]);
    if (!q.sides && q.words) { add("label", [{ s: q.words.label, tone: "second" }]); blocks.push({ name: "words", rows: theirs(q.words.text) }); }
    gap();
    if (q.to) add("to", [{ s: q.to.label, tone: "second" }, { s: q.to.address, bold: true }, { s: q.to.name, tone: "second" }]);
    add("wallet", [{ s: q.wallet ? `Your ${wallet}` : "Your wallet", tone: "second" }, { s: q.wallet ? q.wallet.address ?? "its address is not known" : "not chosen yet" }]);
    add("network", [{ s: "Network and fee", tone: "second" }, { s: q.numbered, bold: true, which: q.cost }]);
    if (!q.checking && !q.findings.length) add("checks", [{ s: "Checks", tone: "second" }, { s: "nothing found that speaks against it" }]);
  }
  const last = state.done ? ending(state.done, w).slice(0, look.height) : [];
  last.forEach((s, n) => cv.text(x, look.height - last.length + n, s, p.text, { bold: true }));
  const wait = !!state.wait, yes = bad ? (wait ? WAIT : TYPE).padEnd(TYPE.length) : (wait ? WAIT : q.yes).padEnd(Math.max(q.yes.length, WAIT.length));
  const typing = bad && typeof state.yes === "string";
  // Each way has the keys before and after reading, so that the rows stay in place.
  const first = (long: string, back: string): Keys => [raw ? ["tab", back] : ["j", long]];
  const now = (short: boolean): Keys => (typing ? [["YES", `Type it ${state.yes!.padEnd(3, "_")}`]] : [["a", short ? (wait ? WAIT : "Approve").padEnd(WAIT.length) : yes]]);
  const rest: Keys = [["j k", "Move"], ["tab", raw ? "Back" : "Raw data"], ...(raw ? [["c", "Copy"], ...(look.width >= 78 && look.height >= 17 ? [["e", "Smaller"]] : [])] as Keys : [])];
  const reject: Keys = [["r", "Reject"]];
  const { keys, rows: high } = foot(look, [
    [[...first(READ_FIRST, "Back, read the rest first"), ...reject, ...rest.filter(([k]) => !(raw && k === "tab"))], [...now(false), ...reject, ...rest]],
    [[...first(READ_FIRST, "Back, read on"), ...reject], [...now(bad), ...reject]],
    [[...first("Read on", "Back"), ...reject], [...now(true), ...reject]],
  ]);
  const room = Math.max(0, look.height - (state.done ? last.length : high) - 1), count = () => blocks.reduce((n, b) => n + b.rows.length, 0);
  // Better without the empty rows than with something to look for.
  if (count() > room && count() - blocks.filter((b) => b.name === "gap").length <= room) blocks.splice(0, blocks.length, ...blocks.filter((b) => b.name !== "gap"));
  const all = blocks.flatMap((b) => b.rows), win = windowOf(state.from ?? 0, all.length, Math.max(1, room));
  all.slice(win.at, win.at + room).forEach((row, y) => {
    let c = x;
    if (row.theirs) { cv.fill(x, y, w, 1, p.hero); c = Math.min(x + 1, x + w - 1); }
    if (row.chip) {
      const [fg, bg] = paints(p, row.chip);
      if (row.first) chip(cv, c, y, row.tag!, fg, bg);
      c += width(row.tag!) + 3;
    }
    const at = cv.text(c, y, row.s, p[row.tone ?? "text"], { bold: row.bold });
    if (row.which) cv.text(at + 2, y, row.which, p.second);
    if (row.right) cv.right(x + w, y, row.right, p.second);
  });
  cv.window = win;
  const parts: Part[] = [];
  let n = 0;
  for (const [i, b] of blocks.entries()) {
    const from = Math.max(0, win.at - n), to = Math.max(from, Math.min(b.rows.length, win.at + room - n));
    parts.push({ ...partOf(`${b.name} ${b.name === "gap" ? i : ""} ${w}`, b.rows.map(said)), from: Math.min(from, b.rows.length), to: Math.min(to, b.rows.length) });
    n += b.rows.length;
  }
  if (state.done) return painted(cv, parts);
  const y = look.height - high - 1, more = [win.at > 0 ? "more above" : "", win.at + room < all.length ? "more below" : ""].filter(Boolean).join(", ");
  if (more && y >= 0) cv.right(x + w, y, clip(more, w), p.second);
  if (state.toast && y >= 0) cv.text(x, y, clip(state.toast, w - width(more) - 2), p.text, { bold: true });
  const result = painted(cv, parts), unread = raw ? !!state.unread : result.parts.some((part) => seen.misses(part));
  if (q.ready || unread) footer(cv, keys[unread ? 0 : 1]!, x, w, look.height - 1);
  else footer(cv, [["...", clip(q.checking ? "The checks first" : "Reading it", w - 8)], ...reject], x, w, look.height - 1);
  return painted(cv, parts);
}

export function paint(q: Question, look: Look, state: State = {}, seen = new Seen()): Painted {
  return onCard(q, look, state, seen, false) ?? column(q, look, state, seen, false);
}
// The bytes themselves, in the place of what kura says about them or in the whole window.
export function paintRaw(q: Question, look: Look, state: State = {}, whole = false): Painted {
  const seen = new Seen();
  return (whole ? null : onCard(q, look, state, seen, true)) ?? column(q, look, state, seen, true);
}
