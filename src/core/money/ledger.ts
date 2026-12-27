import pkg from "../../../package.json" with { type: "json" };
import type { AgentsEntry } from "../agents.ts";
import type { Address } from "../types.ts";
import { nameIn } from "./purse.ts";
import { MoneyRefusal, type Cost, type Item, type Open, type Rule } from "./types.ts";

// used = what went + what is signed and can still happen. Nothing here changes
// the item it is given, asks anybody or looks at a clock: `now` is the time of
// the newest block, in seconds.

export const DAY = 86_400, SLOT = 1_800;
// So many allowances are looked after at once.
export const MOST_OPEN = 8;

const total = (list: { [1]: number }[]) => list.reduce((sum, it) => sum + it[1], 0);
export const openCents = (item: Item, of: Open[] = item.open): number => of.reduce((sum, it) => sum + it[5], 0);
export const allowances = (item: Item): Open[] => item.open.filter(([kind]) => kind === "a" || kind === "p");
// Transactions that no block took yet. Those that hold nothing are the user's own.
export const waiting = (item: Item): Open[] => item.open.filter(([kind, , , , , cents]) => kind === "t" && cents > 0);
// The transactions on a network whose numbers were still free when it counted so many.
export const onTheirWay = (item: Item, chain: number, count: number): Open[] => item.open.filter(([kind, on, , , , , x]) => kind === "t" && on === chain && x >= count);

// A slot counts until its end is 24 hours old.
const freed = (slot: number) => (slot + 1) * SLOT + DAY;
const counting = (item: Pick<Item, "slots">, now: number) => item.slots.filter(([slot]) => freed(slot) > now);

export function used(item: Item, now: number): { day: number; all: number } {
  const open = openCents(item);
  return { day: total(counting(item, now)) + open, all: item.sum + open };
}

// Below 0 after a lowering. Without a limit there is no end to it.
export function left(item: Item, now: number): number {
  if (item.rule !== "limit") return item.rule === "none" ? Infinity : 0;
  const { day, all } = used(item, now);
  return Math.min((item.daily ?? Infinity) - day, (item.total ?? Infinity) - all);
}

type Slots = Item["slots"];
export const slotOf = (at: number) => Math.floor(at / SLOT);
const plus = (slots: Slots, slot: number, cents: number): Slots => (cents > 0 ? [...slots.filter(([it]) => it !== slot), [slot, cents + (slots.find(([it]) => it === slot)?.[1] ?? 0)] as [number, number]].sort(([a], [b]) => a - b) : slots);

// Never into an older slot than the newest, whatever a block says. `at` when it
// is known that nothing went later than that. `by`: others took so much of it.
function went(item: Item, now: number, cents: number, at?: number, by = 0): Item {
  const slot = slotOf(at ?? Math.max(now, ...item.slots.map(([it]) => it * SLOT)));
  const next = { ...item, sum: item.sum + cents, slots: plus(item.slots, slot, cents) }, taken = counting({ slots: plus(item.taken ?? [], slot, by) }, now);
  delete next.taken;
  return { ...next, slots: counting(next, now), ...(taken.length && { taken }) };
}

// These can happen no more, and may have a moment ago.
export const ended = (item: Item, now: number, of: Open[]): Item => ({ ...went(item, now, openCents(item, of)), open: without(item.open, of) });
export const without = (open: Open[], of: Open[]): Open[] => { const gone = new Set(of.map(String)); return open.filter((it) => !gone.has(String(it))); };

export const takenLately = (item: Item, now: number): number => total(counting({ slots: item.taken ?? [] }, now));

// What can be used until `end`. Those that end in one slot share an entry.
export function holdUntil(open: Open[], chain: number, cents: number, end: number): Open[] {
  if (cents <= 0) return open;
  const same = open.find((it) => it[0] === "s" && !it[2] && it[1] === chain && slotOf(it[6]) === slotOf(end));
  return [...open.filter((it) => it !== same), ["s", chain, "", "", String(1 + Number(same?.[4] ?? 0)), cents + (same?.[5] ?? 0), Math.max(end, same?.[6] ?? 0)]];
}

// Before a signature: puts its cost in. `cost.cents` is all of it, with what
// its allowances are worth. A transaction has its number and its fee in cents.
// What lies at Permit2 ends by itself, whether its transaction is counted or not.
export function count(item: Item, chain: number, cost: Cost, now: number, tx?: { nonce: number; fee: number }): Item {
  const allows = cost.allows.filter(({ raw }) => raw > 0n);
  const rest = Math.max(0, cost.cents - allows.reduce((sum, { cents }) => sum + cents, 0));
  const allowed = (x: number) => allows.map(({ token, spender, raw, cents, until, nonce }): Open => (until !== undefined
    ? ["s", chain, token, spender, String(raw), cents, until]
    : [tx ? "a" : "p", chain, token, spender, String(raw), cents, x, ...(nonce === undefined ? [] as [] : [nonce] as [number])]));
  if (!tx) {
    if (cost.until === undefined && cost.cents > 0) throw new MoneyRefusal("unreadable", "kura cannot read until when this holds");
    const { until: end = 0 } = cost;
    return { ...went(item, now, 0), open: [...holdUntil(item.open, chain, rest, end), ...allowed(end)] };
  }
  // One that takes the place of another shares its entry, and both count.
  const { nonce, fee } = tx, same = item.open.find((it) => it[0] === "t" && it[1] === chain && it[6] === nonce);
  const entry: Open = ["t", chain, "", "", "0", rest + fee + (same?.[5] ?? 0), nonce];
  const next = new Map(item.next);
  next.set(chain, Math.max(next.get(chain) ?? 0, nonce + 1));
  return { ...went(item, now, 0), next: [...next], open: [...item.open.filter((it) => it !== same), entry, ...allowed(nonce)] };
}

// What the network knows now: its count of transactions, then the allowances.
export interface Seen {
  now: number;
  count: number;
  // Undefined when not all answered: then it stays as it is.
  allowance: (token: string, spender: string) => bigint | undefined;
  // How many permits of this wallet a token took, by who says the least and who the most.
  permits?: (token: string) => [least: bigint, most: bigint] | undefined;
  // The block both of these are from, when it is another one.
  at?: { now: number; count: number; block: number };
}

// Whether its transaction is counted, its end over or its number used. What was
// seen in a block is not judged by an older one.
export function over([kind, on, token, , , , x, since]: Open, chain: number, { now, count, at = { now, count, block: Infinity }, permits }: Omit<Seen, "allowance">): boolean {
  if (on !== chain) return false;
  if (kind === "s") return now > x;
  if (kind === "t") return count > x;
  return kind === "a" ? at.count > x && at.block >= (since ?? 0) : at.now > x || (since !== undefined && (permits?.(token)?.[0] ?? 0n) > BigInt(since));
}
// A permit whose end came before anybody handed it in.
function unused([kind, , token, , , , , since]: Open, { permits }: Seen): boolean {
  const [, most] = permits?.(token) ?? [];
  return kind === "p" && since !== undefined && most !== undefined && most <= BigInt(since);
}

// The allowances `refresh` needs. A permit always: anybody can hand it in.
export const toAsk = (item: Item, chain: number, seen: Pick<Seen, "now" | "count">): Open[] => allowances(item).filter((it) => it[1] === chain && (it[0] === "p" || over(it, chain, seen)));

// Moves what happened, or can happen no more, from what is open to what went.
export function refresh(item: Item, chain: number, seen: Seen): Item {
  let next = went(item, seen.now, 0);
  const open: Open[] = [];
  // A transaction of this wallet that was just counted explains what went by an allowance.
  const own = item.open.some((it) => it[0] === "t" && over(it, chain, seen));
  for (const it of item.open) {
    const [kind, , token, spender, raw, cents, x] = it;
    if (!over(it, chain, seen)) { open.push(it); continue; }
    if (kind === "s") { next = went(next, seen.now, cents, x); continue; }
    if (kind === "t") { next = went(next, seen.now, cents); continue; }
    const said = seen.allowance(token, spender), was = BigInt(raw);
    if (said === undefined) { open.push(it); continue; }
    const allowance = said < was ? said : was, still = Number((BigInt(cents) * allowance + was - 1n) / was);
    const never = unused(it, seen);
    next = went(next, seen.now, cents - still, never ? x : undefined, own || never ? 0 : cents - still);
    if (allowance > 0n) open.push(["a", chain, token, spender, String(allowance), still, ...(kind === "a" ? it.slice(6) as [number] : [-1, ...(seen.at ? [seen.at.block] as [number] : [] as [])] as [number])]);
  }
  return { ...next, open };
}

// --- when it fits again ----------------------------------------------------

// When the next part of the day is free again.
export function nextFree(item: Item, now: number): { at: number; cents: number } | undefined {
  const [first] = counting(item, now);
  return first && { at: freed(first[0]), cents: first[1] };
}

// The first moment at which so much fits, when nobody uses the permits that are
// still out. Undefined when waiting never helps: nobody knows when an allowance is
// used, or when a block takes a transaction.
export function freeAt(item: Item, now: number, cents: number): number | undefined {
  if (cents <= left(item, now)) return now;
  if (item.rule !== "limit" || cents > (item.total ?? Infinity) - used(item, now).all) return undefined;
  const ends = ([kind]: Open) => kind === "s" || kind === "p";
  const all = item.open.filter(ends).reduce((sum, [, , , , , held, x]) => went(sum, now, held, x), item);
  let day = total(counting(all, now)) + openCents(item, item.open.filter((it) => !ends(it)));
  for (const [slot, gone] of counting(all, now)) {
    day -= gone;
    if (day + cents <= item.daily!) return freed(slot);
  }
  return undefined;
}

export const dollars = (cents: number): string => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const round = (cents: number) => dollars(cents).replace(/\.00$/, "");
export const clock = (at: number) => new Date(at * 1000).toTimeString().slice(0, 5);
// With its year when that is not the one of `now`.
export const day = (at: number, now = at) => new Date(at * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(new Date(at * 1000).getFullYear() !== new Date(now * 1000).getFullYear() && { year: "numeric" }) });
export const moment = (at: number, now: number) => `${clock(at)} ${new Date(at * 1000).toDateString() === new Date(now * 1000).toDateString() ? "today" : `on ${day(at, now)}`}`;
const many = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
// "2 days", "1 hour", "90 minutes".
export function lasts(seconds: number): string {
  const [unit, name] = ([[DAY, "day"], [3_600, "hour"]] as const).find(([unit]) => seconds > unit / 2 && Math.abs(seconds - Math.round(seconds / unit) * unit) <= 60) ?? [60, "minute"];
  return many(Math.round(seconds / unit), name);
}

// What can still happen besides the approvals, which are shown and taken back one by one.
export function stillUsable(item: Item, now: number): string[] {
  return item.open.flatMap(([kind, , token, , raw, cents, x]) => {
    if (kind === "t") return [`one transaction${cents ? ` over ${dollars(cents)}` : ""} is still on its way (number ${x})`];
    if (kind === "a" || x < now || (kind === "s" && token)) return [];
    return [`${kind === "p" || raw === "1" ? "one signature" : `${raw} signatures`} over ${dollars(cents)} can still be used until ${clock(x)}`];
  });
}
// The same from the log, for when nobody can read the count.
export const usableByLog = (log: AgentsEntry[], now: number): string[] =>
  log.filter((e) => nameIn(e.wallet) && e.usd && e.until && e.until >= now).map((e) => `one ${e.did === "signed" ? "signature" : "approval at Permit2"} over ${dollars(Math.round(e.usd! * 100))} can still be used until ${clock(e.until!)}`);

// The words for what does not fit; undefined when it does. `cents` is all of
// it, `allows` how many allowances it would open.
export function refusal(item: Item, now: number, cents: number, allows = 0): MoneyRefusal | undefined {
  const room = left(item, now), leftUsd = room === Infinity ? {} : { leftUsd: Math.max(0, room) / 100 };
  const no = (words: string, more: { freeAt?: string } = {}) => new MoneyRefusal("limit", words, { ...leftUsd, ...more });
  const held = item.open.filter(([kind]) => kind === "a"), sent = waiting(item), { all, day } = used(item, now), { daily = Infinity, total = Infinity } = item;
  // Close takes back approvals. A permit ends by itself.
  const ends = item.open.filter(([kind]) => kind === "p").map((it) => it[6]).sort((a, b) => a - b), tooMany = held.length + ends.length + allows - MOST_OPEN;
  if (allows && tooMany > 0) {
    const what = [held.length && `${many(held.length, "approval")} ${held.length === 1 ? "is" : "are"} open`, ends.length && `${many(ends.length, "signature")} can still be used`].filter(Boolean).join(" and ");
    const at = ends[tooMany - 1], then = at !== undefined && `ask again at ${moment(at + 1, now)}`;
    return no(`${what}, and kura keeps track of no more: ${[held.length && "kura agents close", then].filter(Boolean).join(", or ")}`, at === undefined ? {} : { freeAt: new Date((at + 1) * 1000).toISOString() });
  }
  if (cents <= room) return undefined;
  if (cents > Math.min(daily, total)) return no(`this alone counts ${dollars(cents)}, more than the limit of ${cents > daily ? `${round(daily)} a day` : `${round(total)} in all`}`);
  if (cents > total - all) return no(`this counts ${dollars(cents)} and ${dollars(Math.max(0, total - all))} of ${round(total)} in all are left: only the user can raise it (kura agents limit)`);
  const at = freeAt(item, now, cents);
  if (at !== undefined) return no(`this counts ${dollars(cents)} and ${dollars(Math.max(0, daily - day))} of ${round(daily)} a day are left: it fits again at ${moment(at, now)}`, { freeAt: new Date(at * 1000).toISOString() });
  const by = [held.length && many(held.length, "open approval"), sent.length && `${many(sent.length, "transaction")} still on the way`].filter(Boolean).join(" and ");
  return no(`${dollars(openCents(item, [...held, ...sent]))} are held by ${by}: kura agents close, then they are free again 24 hours later`);
}

// --- the rule --------------------------------------------------------------

export const soundRule = ({ rule, daily, total, on, until }: Rule): boolean => {
  const some = (n: unknown) => Number.isSafeInteger(n) && (n as number) > 0;
  if (!Array.isArray(on) || !on.every(some) || (until !== undefined && !some(until))) return false;
  if (rule !== "limit") return (rule === "off" || (rule === "none" && on.length > 0)) && daily === undefined && total === undefined;
  return on.length > 0 && (daily ?? total) !== undefined && [daily, total].every((n) => n === undefined || some(n));
};

// Whether it needs his finger. `counts`: the rule there is counts now.
export function allowsMore(item: Rule | null, counts: boolean, to: Rule, anew = false): boolean {
  if (to.rule === "off") return false;
  if (!item || !counts || item.rule === "off" || anew) return true;
  const higher = (was: number | undefined, is: number | undefined) => was !== undefined && (is === undefined || is > was);
  return higher(item.daily, to.daily) || higher(item.total, to.total) || higher(item.until, to.until) || to.on.some((id) => !item.on.includes(id));
}

// Whether what is open leaves the limit whole; else kura closes first.
export const fits = (item: Item | null, { daily = Infinity, total = Infinity }: Rule): boolean => !item || openCents(item) <= Math.min(daily, total);

// Whether the day of now counts as used up, since nobody knows what went.
export const lostLately = ({ lostAt }: Pick<Item, "lostAt">, now: number): boolean => lostAt !== undefined && freed(slotOf(lostAt)) > now;

// The longest a rule can be set for, in seconds.
export const LONGEST = 365 * DAY;

export function newItem(address: Address, stop: string, now: number): Item {
  return { v: 1, by: pkg.version, address, rule: "off", on: [], setAt: now, stop, next: [], sum: 0, slots: [], open: [] };
}

export interface Setting {
  address: Address;
  // `stoppedAt` of the agents' wallet, or "".
  stop: string;
  now: number;
  // The counts of transactions as the networks have them.
  counts: [chain: number, count: number][];
  anew?: boolean;
  // The item was missing, unreadable or an old one: then nobody knows what went
  // before, and for a day every daily limit counts as used up.
  lost?: boolean;
}

// The whole rule anew. What went and what is open stays, whatever the rule. A
// total goes on from the one before, until --anew.
export function setRule(item: Item | null, to: Rule, { address, stop, now, counts, anew, lost = !item }: Setting): Item {
  if (!soundRule(to)) throw new MoneyRefusal("bad_request", "a limit is an amount above 0 a day, in all or both, on at least one network");
  const was = item ?? newItem(address, stop, now), lostAt = lost ? now : lostLately(was, now) ? was.lostAt : undefined;
  const since = lostAt === undefined ? [] : was.slots.filter(([slot]) => slot >= slotOf(lostAt));
  const slots = lostAt === undefined || !to.daily ? was.slots : plus(was.slots, slotOf(lostAt), to.daily - total(since));
  const next = new Map(was.next);
  if (lost) for (const [chain, count] of counts) next.set(chain, Math.max(next.get(chain) ?? 0, count));
  return {
    v: 1, by: pkg.version, address,
    rule: to.rule, ...(to.daily && { daily: to.daily }), ...(to.total && { total: to.total }), on: [...new Set(to.on)], ...(to.until && { until: to.until }),
    // Never the same one twice, so that a change is seen.
    setAt: item ? Math.max(now, item.setAt + 1) : now, stop,
    next: [...next], sum: to.total && (anew || !was.totalled) ? 0 : was.sum, ...((to.total || was.totalled) && { totalled: true as const }),
    slots, ...(was.taken && { taken: was.taken }), open: was.open, ...(lostAt !== undefined && { lostAt }), ...(was.offers && { offers: was.offers }),
  };
}

export function switchOff(item: Item, now: number): Item {
  const { daily, total, until, ...rest } = item;
  return { ...rest, rule: "off", on: [], setAt: Math.max(now, item.setAt + 1) };
}
