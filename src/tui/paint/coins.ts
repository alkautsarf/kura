// What a wallet has on one network, as rows. Home and the list of all networks
// show the same.
import { formatUnits } from "viem";
import type { Portfolio, PortfolioToken } from "../../core/types.ts";
import { clip, pick, total, width, type Canvas, type Inner, type Page } from "../../look/index.ts";
import { amount, money } from "../numbers.ts";

export interface Coin {
  token: PortfolioToken["token"];
  symbol: string;
  amount: string;
  usd?: number;   // left out when nobody knows a price
  share?: number; // percent of all he has here
  one?: number;   // what one of them costs
  unverified: boolean;
}
export interface Held {
  coins: Coin[];
  sum?: number;      // left out for test coins, and when no price is known at all
  without: string[]; // what the sum does not count, though he has some of it
  unverified: number; spam: number;
  nothing: boolean;
}

// Test coins have no price, whatever the real coin of that name costs.
export function held(from: Portfolio, { test = false, unverified = false } = {}): Held {
  const all = from.tokens.filter((t) => !t.spam);
  const coins = all.filter((t) => unverified || !t.unverified).map((t): Coin => {
    const usd = !test && t.usd !== undefined && Number.isFinite(t.usd) ? t.usd : undefined, n = Number(formatUnits(BigInt(t.balance), t.decimals));
    return {
      token: t.token, symbol: t.symbol, amount: amount(t.balance, t.decimals), unverified: !test && !!t.unverified,
      ...(usd === undefined ? {} : { usd, share: from.totalUsd > 0 ? (usd / from.totalUsd) * 100 : 0, ...(n > 0 && usd > 0 ? { one: usd / n } : {}) }),
    };
  });
  const priced = coins.some((c) => c.usd !== undefined);
  return {
    coins,
    ...(priced && Number.isFinite(from.totalUsd) ? { sum: from.totalUsd } : {}),
    without: priced ? coins.filter((c) => c.usd === undefined && !c.unverified && c.amount !== "0").map((c) => c.symbol) : [],
    unverified: all.filter((t) => t.unverified).length, spam: from.tokens.length - all.length,
    nothing: from.tokens.every((t) => BigInt(t.balance) === 0n),
  };
}

// The strongest colours for the largest parts; all the rest shares the last one.
const color = (pg: Page, n: number): string => pg.p.shares[Math.min(n, pg.p.shares.length - 1)]!;

// How the sum is made up. The same colours stand before the names.
export function bar(pg: Page, i: Inner, y: number, h: Held): boolean {
  const parts = h.coins.filter((c) => c.share).map((c) => c.share!), most = pg.p.shares.length;
  if (!parts.length) return false;
  const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
  const own = parts.length > most ? [...parts.slice(0, most - 1), sum(parts.slice(most - 1))] : parts;
  const room = i.w - own.length + 1, cells = own.map((n) => Math.max(1, Math.round((n / sum(own)) * room)));
  cells[cells.indexOf(Math.max(...cells))]! += room - sum(cells);
  let x = i.l;
  cells.forEach((n, k) => { pg.cv.text(x, y, "▄".repeat(n), color(pg, k)); x += n + 1; });
  return true;
}

// The one large thing: the sum, or how much of the coin where there is no sum. It
// can be a picture, so the same number always stands in the rows too.
export function headline(cv: Canvas, x: number, y: number, h: Held, room: number, quiet = false): void {
  if (h.sum !== undefined) { total(cv, x, y, money(h.sum), room, quiet); return; }
  const c = h.coins[0], before = cv.pictures.length;
  if (!c) return;
  const name = clip(c.symbol, Math.min(12, Math.floor(room / 2))), end = total(cv, x, y, c.amount, room - width(name) - 2, quiet);
  cv.text(end + 1, cv.pictures.length > before ? y + 2 : y + 1, name, cv.p.second, { bold: true });
}

const value = (c: Coin): string => (c.unverified ? "not verified" : c.usd === undefined ? "no price" : money(c.usd));

// The rows, the chosen one always among them, with the number of those that find no
// room. `on` is -1 while he chooses somewhere else. Returns the row after it.
export function rows(pg: Page, i: Inner, y: number, last: number, h: Held, on: number, heads = false): number {
  const { cv, p } = pg, list = h.coins, priced = h.sum !== undefined, says = (c: Coin) => (priced || c.unverified ? value(c) : "");
  const values = Math.max(...list.map((c) => width(says(c)))), amounts = Math.max(6, ...list.map((c) => width(c.amount)));
  const gap = i.w >= 60 ? 5 : 2, end = i.r - (values > 0 ? values + gap : 0), share = i.w >= 60 && priced ? end - amounts - gap : 0;
  if (heads) {
    if (priced) cv.right(i.r, y, "Value", p.dim);
    cv.right(end, y, "Amount", p.dim);
    if (share) cv.right(share, y, "Share", p.dim);
    y++;
  }
  const room = last - y + 1, long = list.length > room, full = long ? room - 1 : room;
  if (room < 1) return y;
  const from = Math.max(0, Math.min(list.length - full, on - Math.floor(full / 2)));
  list.slice(from, from + full).forEach((c, k) => {
    const r = y + k, n = from + k;
    if (n === on) pick(pg, i.box, r);
    if (c.share) cv.text(i.l, r, "■", color(pg, n));
    cv.text(i.l + 2, r, clip(c.symbol, (share ? share - 5 : end - amounts) - i.l - 4), c.unverified ? p.second : p.text, { bold: !c.unverified });
    if (share && c.share !== undefined) cv.right(share, r, c.share > 0 && c.share < 1 ? "<1%" : `${Math.round(c.share)}%`, p.second);
    cv.right(end, r, c.amount, c.unverified ? p.second : p.text);
    cv.right(i.r, r, says(c), c.usd === undefined ? p.second : p.text, { bold: c.usd !== undefined });
  });
  if (!long) return y + list.length;
  const below = list.length - from - full;
  cv.text(i.l + 2, y + full, [from ? `${from} more above` : "", below ? `${below} more below` : ""].filter(Boolean).join(", "), p.dim);
  return y + room;
}

// What is not in the rows.
export function hidden(h: Held, shown: boolean): string {
  const own = [!shown && h.unverified ? `${h.unverified} unverified` : "", h.spam ? `${h.spam} spam` : ""].filter(Boolean).join(", ");
  return own && `${own} hidden`;
}
export const valueOf = (h: Held, c: Coin): string => (h.sum !== undefined || c.unverified ? value(c) : "");
