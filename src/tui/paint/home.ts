// What he has, what happened, and one line about the agents.
import type { Portfolio } from "../../core/types.ts";
import { answer, answerSize, beside, BIG_ROWS, type Box, type Canvas, card, cards, clip, code, codeSize, Flow, key, type Keys, keySize, large, type Look, mark, page, type Page, type Place, plain, under, where, width, wrap } from "../../look/index.ts";
import { fmtAddr } from "../../cli/format.ts";
import { money, price } from "../numbers.ts";
import { bar, headline, held, type Held, hidden, rows, valueOf } from "./coins.ts";
import { type Entry, list, right, when } from "./entry.ts";

export interface Agents { names: string[]; done: number; refused: number; stopped: boolean }
export interface HomeData {
  place: Place;
  has: Portfolio | null | undefined; // null: it could not be loaded, undefined: it is still asked
  past: Entry[] | undefined;         // without dust; undefined: it is still asked
  dust: number;
  note?: string;                     // what is missing in the history
  asking: boolean;                   // again, while something is there already
  unverified: boolean;               // [u]
  explorer: boolean;
  agents?: Agents;                   // left out when there is no wallet for them
}
export interface HomeState { side: "history" | "tokens"; on: number; coin: number }

const keysOf = (look: Look, d: HomeData): Keys => {
  const all: Keys = [["s", "Send"], ["r", "Receive"], ["h", "History"], ["tab", "Next network"]];
  if (look.width >= 130) all.push(["w", "Wallets"], ["N", "Networks"], ["A", "All networks"], ["c", "Sites"]);
  else if (d.past?.length && (look.width >= 100 || !cards(look))) all.push(["enter", "Open"]);
  // A tall page has a button for that.
  const again = (d.has === null || (d.note && !d.past?.length)) && !(look.width >= 130 && look.height >= 29);
  return [...(again ? [["g", "Try again"]] as Keys : []), ...all, ["?", "All keys"]];
};

const bones = (pg: Page, l: number, r: number, y: number, last: number, w: number): void => {
  for (let n = 0; n < 6 && y + n <= last; n++) { const a = 12 + ((n * 7) % 9), b = w - ((n * 5) % 7); pg.cv.text(l, y + n, "▄".repeat(a), pg.p.field); pg.cv.text(r - b, y + n, "▄".repeat(b), pg.p.field); }
};
const FAILED = "What you have could not be loaded.";
const waitingFor = (d: HomeData): string => `Asking ${clip(d.place.network, 24)} what you have`;
const nothing = (d: HomeData): string => `Nothing here yet. What you send to this address on ${d.place.network} shows up here.`;

function top(pg: Page, box: Box, d: HomeData, h: Held | undefined, s: HomeState, bare: boolean): void {
  const { cv, p } = pg, i = card(pg, box, p.hero), { place } = d, mine = s.side === "tokens";
  let y = i.t;
  const from = where(cv, i.r, y, place, { room: i.w - 16 });
  let at = cv.text(i.l, y, clip(place.wallet, from - i.l - 2), p.text, { bold: true }) + 2;
  const look = place.watchOnly ? 18 : 0, address = [place.address, fmtAddr(place.address), fmtAddr(place.address, 4)].find((a) => at + width(a) + look + 2 <= from);
  if (address) at = cv.text(at, y, address, p.second) + 2;
  if (look && at + 16 <= from) mark(cv, at, y, { s: "only looked at", kind: "test" });
  const airy = pg.tall || box.h >= 12;
  y += airy ? 2 : 1;
  if (d.has === null) {
    cv.text(i.l, y, FAILED, p.text, { bold: true });
    const more = wrap(`There was no answer about ${clip(place.network, 24)}.`, i.w);
    more.forEach((l, n) => cv.text(i.l, y + 1 + n, l, p.second));
    if (pg.tall) answer(pg, i.l, y + 2 + more.length, answerSize("g", "Try again", true), "g", "Try again", true);
    return;
  }
  if (!h) {
    cv.text(i.l, y + 1, waitingFor(d), p.text, { bold: true });
    bones(pg, i.l, i.r, y + BIG_ROWS + 1, i.b, 24);
    return;
  }

  // The sum once more as words, where the large one may be a picture.
  const sum = pg.tall || h.sum === undefined ? "" : money(h.sum);
  const says = [h.sum === undefined ? (place.test ? "test coins, worth nothing" : h.nothing ? "" : "no price known") : h.without.length ? `without ${clip(h.without.join(" and "), 12)}, no price known` : "", d.asking ? "asking again" : ""].filter(Boolean);
  if (sum && large(cv, sum, i.w - Math.max(0, ...[sum, ...says].map(width)) - 3)) says.unshift(sum);
  const side = Math.max(0, ...says.map(width));
  headline(cv, i.l, y, h, i.w - side - 3, !!place.asOf || bare);
  says.forEach((l, n) => cv.right(i.r, y + BIG_ROWS - says.length + n, l, l.startsWith("$") ? p.text : p.second, { bold: l.startsWith("$") }));
  y += BIG_ROWS + (pg.tall || airy ? 1 : 0);
  if (bare) {
    if (pg.tall) y++;
    for (const l of wrap(nothing(d), i.w)) if (y <= i.b) cv.text(i.l, y++, l, p.text);
    if (y < i.b) key(cv, i.l, i.b, "w", "Change the wallet");
    return;
  }

  if (pg.tall && bar(pg, i, y, h)) y += 2;
  const chosen = mine ? h.coins[s.coin] : undefined, own = chosen && chosen.token !== "native" ? chosen.token : "";
  const facts = pg.tall ? (own ? 3 : 2) : 0, hides = hidden(h, d.unverified), says2 = hides || (d.unverified && h.unverified > 0) ? 1 : 0;
  const sums = pg.tall && h.sum !== undefined && h.coins.length > 1 ? 2 : 0;
  y = rows(pg, i, y, i.b - facts - says2 - (says2 && pg.tall ? 1 : 0) - sums, h, mine ? s.coin : -1, pg.tall);
  if (sums) { cv.text(i.l + 2, y + 1, "Total", p.second); cv.right(i.r, y + 1, money(h.sum!), p.text, { bold: true }); y += 2; }
  if (says2) {
    y += pg.tall ? 1 : 0;
    const end = hides ? cv.text(i.l + 2, y, hides, p.dim) + 3 : i.l + 2;
    const after = h.unverified ? key(cv, end, y, "u", d.unverified ? "Hide unverified" : "Show unverified") : end, k = keySize("t", "Choose here");
    if (!pg.tall && !mine && after + 2 + k <= i.r) key(cv, i.r - k, y, "t", "Choose here");
  }
  if (!pg.tall) return;
  // The one he is on, and what he can do with it.
  if (!mine) { key(cv, i.r - keySize("t", "Choose here"), i.b, "t", "Choose here"); return; }
  if (!chosen) return;
  const end = d.explorer ? i.r - keySize("enter", "Open in explorer") : i.r;
  if (d.explorer) key(cv, end, i.b, "enter", "Open in explorer");
  const one = chosen.one ? `1 ${clip(chosen.symbol, 12)} is ${price(chosen.one)}` : chosen.unverified ? "Nobody knows a price for it" : "";
  if (own) cv.text(i.l + 2, i.b - 1, own, p.second);
  if (one && i.l + 2 + width(one) + 2 <= end) cv.text(i.l + 2, i.b, one, p.second);
}

function latest(pg: Page, box: Box, d: HomeData, s: HomeState, bare: boolean): void {
  const { cv, p } = pg, i = card(pg, box, p.quiet), { place, past } = d, mine = s.side === "history";
  if (bare) {
    const size = codeSize(cv.look.cell, i.w, i.b - i.t - 3);
    // Smaller than that no camera reads it.
    if (size && size.rows >= 10 && i.w >= 42) {
      const high = size.rows + 4, y = i.t + Math.max(0, Math.floor((i.b - i.t + 1 - high) / 2)), mid = (w: number) => i.l + Math.floor((i.w - w) / 2);
      code(cv, mid(size.cols), y, place.address, size);
      cv.text(mid(42), y + size.rows + 1, place.address, p.text, { bold: true });
      key(cv, mid(keySize("y", "Copy address")), y + size.rows + 3, "y", "Copy address");
    } else {
      let y = i.t;
      cv.text(i.l, y++, "Send something to", p.second);
      for (const l of wrap(place.address, i.w)) cv.text(i.l, y++, l, p.text, { bold: true });
      if (y <= i.b) cv.text(i.l, y++, clip(`on ${place.network} only`, i.w), p.second);
      if (y <= i.b) key(cv, i.l, i.b, "y", "Copy address");
    }
    return;
  }
  let y = i.t;
  if (!past) { cv.text(i.l, y, "Asking what happened", p.second); bones(pg, i.l, i.r, y + (pg.tall ? 2 : 1), i.b, 14); return; }
  const room = i.b - i.t + 1;
  if (!past.length) {
    const why = d.note ? "" : d.dust ? `Nothing but dust so far: ${d.dust} hidden. The history has it.` : "Nothing happened here yet.";
    const said = d.note ? wrap(d.note, i.w) : wrap(why, i.w);
    said.slice(0, room).forEach((l, n) => cv.text(i.l, y + n, l, d.note && !n ? p.text : p.second, { bold: !!d.note && said.length === 1 }));
    if (d.note && pg.tall && d.has !== null) answer(pg, i.l, y + said.length + 1, answerSize("g", "Try again", true), "g", "Try again", true);
    return;
  }
  // The whole note stands in the history. The list needs its rows here.
  if (d.note) { const most = room >= 10 ? 3 : 1, said = wrap(d.note, i.w); (said.length > most ? [clip(d.note, i.w * most - 12)].flatMap((l) => wrap(l, i.w)).slice(0, most) : said).forEach((l) => cv.text(i.l, y++, l, p.second)); if (pg.tall) y++; }
  const foot = d.dust ? `${d.dust} dust hidden` : "";
  if (!pg.tall) { list(pg, i, y, i.b, past, mine ? s.on : -1, false, foot); return; }
  list(pg, i, y, i.b - 2, past, mine ? s.on : -1, true, foot);
  key(cv, i.l, i.b, "h", "All of the history");
  const [k, does] = mine ? ["enter", "Open"] as const : ["t", "Choose here"] as const;
  if (i.w >= 40) key(cv, i.r - keySize(k, does), i.b, k, does);
}

const agentsSay = (a: Agents): string => {
  const names = a.names.length > 2 ? `${a.names[0]} and ${a.names.length - 1} others` : a.names.join(" and ");
  const did = names ? `${names} worked today: ${a.done} done, ${a.refused} refused` : "did nothing today";
  return a.stopped ? `stopped, they cannot sign${names ? `. ${did}` : ""}` : did;
};
function agentsLine(pg: Page, box: Box, a: Agents): void {
  const { cv, p } = pg, i = card(pg, box, p.quiet), y = box.y + Math.floor(box.h / 2);
  const at = cv.text(i.l, y, "Agents", p.agents, { bold: true }) + 3, own = "their own wallet, test networks only", door = i.r - keySize("i", "Open");
  const end = cv.text(at, y, clip(agentsSay(a), door - 2 - at), p.text);
  key(cv, door, y, "i", "Open");
  if (end + 6 + own.length <= door) cv.right(door - 3, y, own, p.second);
}

export function paintHome(look: Look, d: HomeData, state: HomeState): Canvas {
  const h = d.has ? held(d.has, { test: d.place.test, unverified: d.unverified }) : undefined, keys = keysOf(look, d);
  const s = { ...state, on: Math.min(state.on, Math.max(0, (d.past?.length ?? 0) - 1)), coin: Math.min(state.coin, Math.max(0, (h?.coins.length ?? 0) - 1)) };
  const bare = !!h?.nothing && !!d.past && !d.past.length && !d.dust && !d.note;
  if (!cards(look)) return small(look, d, h, s, bare, keys);
  const pg = page(look, keys, { toast: d.place.toast }), strip = !d.agents ? 0 : pg.tall ? 3 : 1;
  // One card over the other: air only when both still have their lines.
  if (!pg.wide && look.height < 42) pg.tall = false;
  const [main, last] = strip ? under(pg.body, pg.body.h - strip - 1) : [pg.body];
  if (last) agentsLine(pg, last, d.agents!);
  let a: Box, b: Box;
  if (pg.wide) [a, b] = beside(main, Math.round(main.w * 0.57));
  else {
    const need = !h || bare ? (pg.tall ? 14 : 12) : h.coins.length + (pg.tall ? 18 : 8) + (hidden(h, false) ? 1 : 0);
    [a, b] = under(main, Math.max(8, Math.min(need, main.h - (bare ? 7 : pg.tall ? 16 : 6) - 1)));
  }
  top(pg, a, d, h, s, bare);
  latest(pg, b, d, s, bare);
  return pg.cv;
}

function small(look: Look, d: HomeData, h: Held | undefined, s: HomeState, bare: boolean, keys: Keys): Canvas {
  const f = new Flow().add(d.place.address, "second"), { past, place } = d, mine = s.side === "tokens";
  if (place.watchOnly) f.add("only looked at, it cannot sign", "second");
  f.gap();
  if (d.has === null) f.add(FAILED, "text", { bold: true });
  else if (!h) f.add(waitingFor(d), "text", { bold: true });
  else {
    const first = h.coins[0];
    if (h.sum !== undefined) f.add(money(h.sum), "text", { bold: true, right: d.asking ? "asking again" : undefined, rightTone: "second" });
    else if (first) f.add(`${first.amount} ${clip(first.symbol, 12)}`, "text", { bold: true, right: place.test ? "test coins" : "no price known", rightTone: "second" });
    if (h.without.length) f.add(`without ${clip(h.without.join(" and "), 24)}, no price known`, "second");
    if (bare) f.gap().add(nothing(d)).add("y copies the address.", "second");
    else {
      // All of them only while he chooses among them.
      const coins = mine ? h.coins : h.coins.slice(0, 4);
      coins.forEach((c, n) => f.add(`${clip(c.symbol, 16)}  ${c.amount}`, c.unverified ? "second" : "text", { right: valueOf(h, c), rightTone: c.usd === undefined ? "second" : "text", row: mine ? n : -1 - n, bold: mine && n === s.coin }));
      const more = h.coins.length - coins.length, hides = hidden(h, d.unverified);
      if (more) f.add(`${more} more, t goes there`, "dim");
      if (hides) f.add(`${hides}${h.unverified ? " (u shows the unverified)" : ""}`, "dim");
    }
  }
  if (bare) return plain(look, f, keys, { place });
  f.gap();
  if (d.note) f.add(d.note, "second");
  if (!past) f.add("Asking what happened", "second");
  else if (!past.length && !d.note) f.add(d.dust ? `Nothing but dust so far: ${d.dust} hidden.` : "Nothing happened here yet.", "second");
  (mine ? past?.slice(0, 5) : past)?.forEach((e, n) => { const r = right(e), day = when(e); f.add(`${day.padEnd(9)}  ${clip(e.what, 60)}${e.waits ? ", waiting" : ""}`, "text", { right: r.s, rightTone: r.tone, row: mine ? -100 - n : n, bold: !mine && n === s.on }); });
  if (past?.length && d.dust) f.add(`${d.dust} dust hidden`, "dim");
  if (d.agents) f.gap().add(`Agents: ${agentsSay(d.agents)}`, "agents");
  return plain(look, f, keys, { place, row: mine ? s.coin : s.on });
}
