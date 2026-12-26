// What he has on all networks at once, and the tokens of the one he is on.
import type { AllChainsPortfolio } from "../../core/portfolio.ts";
import type { Portfolio } from "../../core/types.ts";
import { answer, answerSize, beside, BIG_ROWS, type Canvas, card, cards, clip, days, Flow, type Inner, type Keys, large, type Look, mark, page, type Page, type Place, plain, total, under, where, width, wrap, type Box } from "../../look/index.ts";
import { money } from "../numbers.ts";
import { held, type Held, hidden, rows, valueOf } from "./coins.ts";

export interface Net { id: number; name: string; group: "Real money" | "Test coins only" | "No answer"; has?: Held; error?: string }
export interface AllData {
  place: Place;
  nets: Net[] | null | undefined; // null: nothing could be loaded, undefined: it is still asked
  asking: boolean;
}
export interface AllState { on: number; open: boolean; coin: number }

// In the order he goes through them. On test networks every token counts, none of
// them has a price.
export function nets(all: AllChainsPortfolio, nameOf: (id: number) => string): Net[] {
  const one = (test: boolean) => (p: Portfolio): Net => ({ id: p.chainId, name: nameOf(p.chainId), group: test ? "Test coins only" : "Real money", has: held(p, { test, unverified: test }) });
  return [...all.chains.map(one(false)), ...all.testnets.map(one(true)), ...all.errors.map((e): Net => ({ id: e.chainId, name: e.name, group: "No answer", error: e.error }))];
}

const count = (n: number): string => `${n} token${n === 1 ? "" : "s"}`;
// All real money together. Without a sum nobody knows it, and why: a 0 would be a
// claim. `without`: what the sum leaves out.
export function together(all: readonly Net[]): { sum?: number; why: string; without: string } {
  const real = all.flatMap((n) => (n.group === "Real money" && n.has ? [n.has] : [])), silent = all.filter((n) => n.group === "No answer").length;
  const sums = real.flatMap((h) => (h.sum === undefined ? [] : [h.sum])), known = sums.length > 0 || (real.length > 0 && real.every((h) => h.nothing));
  const names = [...new Set(real.flatMap((h) => h.coins.filter((c) => c.usd === undefined && !c.unverified && c.amount !== "0").map((c) => clip(c.symbol, 12))))];
  const coins = names.length > 2 ? `${names[0]} and ${names.length - 1} other coins` : names.join(" and ");
  return {
    ...(known ? { sum: sums.reduce((a, b) => a + b, 0) } : {}), why: real.length ? "No price known" : "No real network answered",
    without: [real.length && silent ? `without ${silent} network${silent === 1 ? "" : "s"} that gave no answer` : "", known && coins ? `without ${coins}, no price known` : ""].filter(Boolean).join(", "),
  };
}
// What stands at the right of a network. The first coin is its own.
function worth(n: Net): string {
  if (!n.has) return "no answer";
  const first = n.has.coins[0];
  if (n.has.sum !== undefined) return money(n.has.sum);
  return first ? `${first.amount} ${clip(first.symbol, 10)}` : n.group !== "Real money" ? "nothing" : n.has.nothing ? money(0) : "no price";
}

function tokens(pg: Page, box: Box, n: Net, s: AllState): void {
  const { cv, p } = pg, i = card(pg, box, p.quiet), test = n.group === "Test coins only";
  const right = n.has?.sum !== undefined ? cv.right(i.r, i.t, money(n.has.sum), p.text, { bold: true }) : i.r;
  const at = cv.text(i.l, i.t, clip(n.name, right - i.l - (test ? 16 : 2)), p.text, { bold: true });
  if (test) mark(cv, at + 2, i.t, { s: "test coins", kind: "test" });
  let y = i.t + (pg.tall ? 2 : 1);
  if (!n.has) { wrap(n.error || "It gave no answer.", i.w).slice(0, i.b - y + 1).forEach((l, k) => cv.text(i.l, y + k, l, p.text)); return; }
  if (!n.has.coins.length) { cv.text(i.l, y, "Nothing here.", p.second); return; }
  const hides = hidden(n.has, test);
  y = rows(pg, i, y, i.b - (hides ? pg.tall ? 2 : 1 : 0), n.has, s.open ? s.coin : -1, pg.tall);
  if (hides) cv.text(i.l + 2, y + (pg.tall ? 1 : 0), hides, p.dim);
}

export function paintAll(look: Look, d: AllData, state: AllState): Canvas {
  const all = d.nets ?? [], on = Math.max(0, Math.min(state.on, all.length - 1)), n = all[on], coins = n?.has?.coins.length ?? 0;
  const s = { on, open: state.open && coins > 0, coin: Math.max(0, Math.min(state.coin, coins - 1)) };
  const place = { ...d.place, network: "all networks", test: false }, small = !cards(look), failed = d.nets === null;
  const enter = small ? (s.open ? "Hide the tokens" : "Show the tokens") : s.open ? "Back to the networks" : "Go into the tokens";
  const keys: Keys = [...(all.length ? [["j k", "Move"], ...(coins ? [["enter", enter]] : [])] as Keys : []), ["g", failed ? "Try again" : "Ask again"], ["esc", "Back"]];
  const none = failed ? "What you have could not be loaded." : d.nets ? "There is no network to ask." : "Asking all networks what you have";
  const later = d.asking && d.nets ? "asking again" : "", { sum, why, without } = together(all), said = sum === undefined ? why : money(sum);
  if (small) {
    const f = new Flow().add("All networks", "text", { bold: true, right: later || undefined, rightTone: "second" });
    if (!all.length) return plain(look, f.gap().add(none, failed ? "text" : "second"), keys, { place });
    f.add(said, "text", { bold: true, right: sum === undefined ? undefined : "real money", rightTone: "second" });
    if (without) f.add(without, "second");
    all.forEach((e, k) => {
      if (e.group !== all[k - 1]?.group) f.gap().add(e.group, "second", { bold: true });
      const here = k === on;
      f.add(e.name, "text", { right: worth(e), rightTone: e.has || here ? "text" : "danger", row: here && s.open ? -1 : k, bold: here });
      if (here && e.error !== undefined) f.add(e.error || "It gave no answer.", "second");
      if (here && s.open) e.has!.coins.forEach((c, m) => f.add(`- ${clip(c.symbol, 16)}  ${c.amount}`, c.unverified ? "second" : "text", { right: valueOf(e.has!, c), rightTone: c.usd === undefined ? "second" : "text", row: 1000 + m, bold: m === s.coin }));
      if (here && s.open && hidden(e.has!, e.group !== "Real money")) f.add(`- ${hidden(e.has!, e.group !== "Real money")}`, "dim");
    });
    return plain(look, f, keys, { place, row: s.open ? 1000 + s.coin : on });
  }

  const pg = page(look, keys, { toast: d.place.toast }), { cv, p, body } = pg;
  const [a, b] = !n ? [body, body] : pg.two ? beside(body, Math.floor((body.w - 2) * 0.5)) : under(body, Math.max(10, Math.min(body.h - 8, Math.floor(body.h * 0.6))));
  const i: Inner = card(pg, a, p.hero), end = where(cv, i.r, i.t, place, { whose: true, room: i.w - 16 });
  if (end - i.l >= 14) cv.text(i.l, i.t, "All networks", p.text, { bold: true });
  let y = i.t + (pg.tall ? 2 : 1);
  if (!n) {
    cv.text(i.l, y, none, p.text, { bold: true });
    if (failed && pg.tall) answer(pg, i.l, y + 2, answerSize("g", "Try again", true), "g", "Try again", true);
    if (!failed && !d.nets) for (let k = 0; k < 6 && y + 2 + k <= i.b; k++) { cv.text(i.l, y + 2 + k, "▄".repeat(12 + ((k * 7) % 9)), p.field); cv.text(i.r - 14, y + 2 + k, "▄".repeat(14), p.field); }
    return cv;
  }
  const says = [without, later].filter(Boolean);
  // The sum once more as words, where the large one may be a picture.
  const side = pg.tall ? 0 : width(said) + 3;
  if (sum !== undefined && (pg.tall || (i.b - i.t > 14 && large(cv, said, i.w - side)))) {
    total(cv, i.l, y, said, i.w - side, !!d.place.asOf);
    if (side) cv.right(i.r, y + 2, said, p.text, { bold: true });
    y += BIG_ROWS;
    for (const l of wrap(says.join(", "), i.w)) if (l) cv.text(i.l, y++, l, p.second);
    if (pg.tall || !says.length) y++;
  } else {
    const at = cv.text(i.l, y, said, p.text, { bold: true }) + 2, more = says.join(", ") || (sum === undefined ? "" : "on the real networks");
    // Beside the sum, or under it where that is too narrow.
    if (at + width(more) <= i.r) cv.text(at, y, more, p.second);
    else for (const l of wrap(more, i.w)) cv.text(i.l, ++y, l, p.second);
    y += pg.tall ? 2 : 1;
  }
  const sums = pg.tall && sum !== undefined ? 2 : 0;
  days(pg, i, y, i.b - sums, all, (e) => e.group, on, (e, r, here) => {
    const from = cv.right(i.r, r, worth(e), e.has || here ? p.text : p.danger, { bold: e.has?.sum !== undefined });
    const many = e.has && i.w >= 56 ? count(e.has.coins.length) : "", mid = many ? cv.right(i.r - 22, r, many, p.second) : from;
    cv.text(i.l, r, clip(e.name, Math.min(mid, from) - i.l - 2), p.text, { bold: here });
  }, !s.open);
  if (sums) { cv.text(i.l, i.b, "All real networks", p.second); cv.right(i.r, i.b, said, p.text, { bold: true }); }
  tokens(pg, b, n, s);
  return cv;
}
