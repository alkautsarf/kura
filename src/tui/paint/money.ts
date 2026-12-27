// The agents' real money: what stands about it in their screen, and the forms to
// make its wallet, set the limit, take back what is open and take everything out.
import { fmtAddr } from "../../cli/format.ts";
import { getKnownChain } from "../../core/chains.ts";
import { toHim } from "../../core/error-words.ts";
import { allowsMore, DAY, dollars, lasts, LONGEST, round } from "../../core/money/ledger.ts";
import type { Item, MoneyStatus, Rule } from "../../core/money/types.ts";
import { clip, Flow, mark, markSize, width, wrap, type Inner, type Keys, type Page } from "../../look/index.ts";
import type { Form } from "./form.ts";
import { clockOf, dayOf } from "./says.ts";

export const START = "kura agents start";
const names = (on: number[]): string => on.map((id) => getKnownChain(id)?.name ?? `network ${id}`).join(" and ");
const seconds = () => Math.floor(Date.now() / 1000);

// "14:05", "tomorrow at 14:05", "December 29 at 14:05".
export function moment(at: number, now = Date.now()): string {
  const t = at * 1000, day = dayOf(t, now);
  return day === "Today" ? clockOf(t) : `${dayOf(t - DAY * 1000, now) === "Today" ? "tomorrow" : day.replace("Yes", "yes")} at ${clockOf(t)}`;
}
export function ruleWords({ rule, daily, total, on, until }: Rule): string {
  if (rule === "off") return "off";
  const most = [daily && `${round(daily)} a day`, total && `${round(total)} in all`].filter(Boolean).join(" and ");
  return `${most || "no limit"} on ${names(on)}${until ? `, until ${moment(until)}` : ""}`;
}

// The daemon speaks of the user, and tells programs which command helps.
export function yours(said: string): string {
  const s = toHim(said).replace("asking you: one question at a time", "asking you something: answer that first").replace(/ with kura agents limit\b(?: --wallet [a-z0-9-]+)?/g, " with l").replace(/: ask again\b/g, ": try again").replace(/: is its node running\?/g, "");
  return `${/^kura/.test(s) ? s : s.charAt(0).toUpperCase() + s.slice(1)}${/[.!?]$/.test(s) ? "" : "."}`;
}

// --- what it is ------------------------------------------------------------

const some = (m: MoneyStatus) => m.holdings.filter((h) => h.amount !== "0");
type Held = MoneyStatus["holdings"];
const listed = (all: Held) => all.map((h) => `${h.amount} ${clip(h.symbol, 16)}`).join(", ");
// Undefined when nobody knows a price for any of it.
const worth = (all: Held): string | undefined => {
  const priced = all.filter((h) => h.cents !== undefined), rest = all.filter((h) => h.cents === undefined);
  return priced.length ? `${dollars(priced.reduce((n, h) => n + h.cents!, 0))}${rest.length ? ` without ${rest.length > 1 ? `${rest.length} others` : clip(rest[0]!.symbol, 16)}` : ""}` : undefined;
};
const held = (all: Held): string => [worth(all), listed(all)].filter(Boolean).join(": ");
const openSum = (m: MoneyStatus) => dollars(m.open.reduce((n, o) => n + o.cents, 0));
const openOne = (o: MoneyStatus["open"][number]) => `${o.amount} ${clip(o.symbol, 16)} to ${fmtAddr(o.spender, 4)}, ${dollars(o.cents)}${o.until ? `, until ${moment(o.until)}` : ""}`;
const approvals = (n: number) => `${n} approval${n === 1 ? "" : "s"}`;

export const closeHint = (m: MoneyStatus): string => `${openSum(m)} can still leave, c takes it back`;
// The same of the others, which a stop is for too.
export const othersOpen = (m: MoneyStatus): string => (m.others ?? []).filter((it) => it.open).map((it) => `${it.name}, ${dollars(it.open)}`).join("; ");

export const counts = (m: MoneyStatus): boolean => m.rule.rule !== "off" && !m.off;
export const stateOf = (m: MoneyStatus, stopped: boolean): string => (stopped ? "Stopped" : counts(m) ? "On" : "Off");
// The one of the two limits that has less room.
function tight({ rule: { daily, total }, usedDay, usedAll }: MoneyStatus): { used: number; of: number; day: boolean } {
  const day = daily !== undefined && (total === undefined || daily - usedDay <= total - usedAll);
  return day ? { used: usedDay, of: daily, day } : { used: usedAll, of: total ?? 0, day };
}

// All that is to say, in the order it stands there. What has a low `keep` stays
// longest in a small window.
interface Says { keep: number; label?: string; value: string; tone?: "danger" | "second"; bold?: boolean; tile?: 0 | 3; air?: boolean; bar?: boolean }
const LOST = "the count was lost, so this day counts as used up";
export interface MoneyNow { money: MoneyStatus; stopped: boolean; error?: string; busy?: string; tests?: string }
function says({ money: m, stopped, error, busy, tests }: MoneyNow): Says[] {
  const on = counts(m) && !stopped, limit = on && m.rule.rule === "limit", all = some(m), others = all.filter((h) => !h.money), own = all.filter((h) => h.money);
  const { daily, total } = m.rule, used = [
    ...(limit && !daily ? [] : [`${dollars(m.usedDay)}${limit ? ` of ${round(daily!)}` : ""} in 24 hours`]), ...(limit && total ? [`${dollars(m.usedAll)} of ${round(total)} in all`] : []),
  ].join(", ");
  const again = !limit ? "" : tight(m).day ? (m.freeAt ? `, more at ${moment(m.freeAt)}`.replace("at tomorrow", "tomorrow") : "") : m.left ? "" : ", only you can raise it";
  const rule = stopped ? `It signs nothing. After ${START} you set the limit again.` : m.off ? yours(m.off) : on ? ruleWords(m.rule).replace(/^n/, "N") : "It signs nothing until you set a limit.";
  return [
    ...(error ? [{ keep: 1, value: error, tone: "danger" as const, bold: true, air: true }] : []),
    ...(busy ? [{ keep: 1, value: busy, bold: true, air: true }] : []),
    ...(m.address ? [{ keep: 9, value: m.address, tone: on ? "second" as const : undefined, air: true }] : []),
    { keep: 2, value: rule, bold: on, air: true },
    ...(limit ? [{ keep: 6, value: "", bar: true }] : []),
    ...(on || m.usedDay ? [{ keep: 4, label: "Signed for", value: used, ...(limit && { tile: 0 as const }) }] : []),
    ...(limit ? [{ keep: 3, label: "Left", value: `${dollars(m.left ?? 0)}${again}`, bold: true, tile: 3 as const }] : []),
    ...(m.lost && (daily || !on) ? [{ keep: 3.5, value: `${LOST.replace(/^t/, "T")}.` }] : []),
    ...(m.open.length ? [{ keep: 5, label: "Still open", value: m.open.length === 1 ? openOne(m.open[0]!) : `${approvals(m.open.length)}, ${openSum(m)}`, air: true }] : []),
    ...(m.usable.length ? [{ keep: 5.2, label: m.open.length ? "And" : "Still open", value: m.usable.join(", ").replace(/^o/, "O"), air: !m.open.length }] : []),
    { keep: 7, label: "In it", value: own.length ? held(own) : m.holdings.length ? "Nothing yet. Send only ETH, WETH or USDC, on Base." : "not known right now", air: !m.open.length && !m.usable.length },
    ...(others.length ? [{ keep: 11, label: "Not covered", value: `${held(others)}. The limit does not hold for it.` }] : []),
    ...(m.gone || m.into ? [{ keep: 10, label: "Really gone", value: `about ${dollars(m.gone)} in 24 hours${m.into ? `, ${dollars(m.into)} into protocols` : ""}` }] : []),
    ...(named(m) ? [{ keep: 6.5, label: "Others", value: `${m.names.filter((it) => it !== m.name).join(", ")}: w shows the next` }] : []),
    ...(tests ? [{ keep: 8, label: "Test wallet", value: tests }] : []),
    ...(m.error ? [{ keep: 5.5, label: "Not known", value: yours(m.error), tone: "second" as const }] : []),
  ];
}

// What stands under each other in a card, each with its rows. Where not all fit,
// those with the highest `keep` go, and air comes only when nothing went.
export interface Part { keep: number; h: number; air?: boolean; paint: (y: number) => void }
export const rowsOf = (parts: Part[], air: boolean): number => parts.reduce((n, p) => n + p.h + (air && p.air ? 1 : 0), 0);
export function stack(parts: Part[], y: number, room: number): void {
  let left = room;
  const stay = new Set<Part>();
  for (const p of parts.slice().sort((a, b) => a.keep - b.keep)) if (p.h <= left) { stay.add(p); left -= p.h; } else break;
  for (const p of parts) {
    if (!stay.has(p)) continue;
    if (p.air && stay.size === parts.length && left > 0) { y++; left--; }
    p.paint(y);
    y += p.h;
  }
}
// At most so many rows; the last one is cut.
export const shortly = (s: string, w: number, most: number): string[] => { const all = wrap(s, w); return all.length > most ? [...all.slice(0, most - 1), clip(all.slice(most - 1).join(" "), w)] : all; };
export function titlePart(pg: Page, i: Pick<Inner, "l" | "r" | "w">, title: string, state: string, on: boolean, loud: boolean): Part {
  const { cv, p } = pg;
  return { keep: 0, h: 1, paint: (y) => {
    const end = loud ? i.r - markSize({ s: state, kind: "waiting" }) : cv.right(i.r, y, state, on ? p.good : p.second, { bold: true });
    if (loud) mark(cv, end, y, { s: state, kind: "waiting" });
    cv.text(i.l, y, clip(title, end - i.l - 2), p.agents, { bold: true });
  } };
}
const TITLE = "The agents' real money";
// Its name, where there are several.
export const named = ({ name, names = [] }: MoneyStatus): string => (names.length > 1 ? name : "");
const titleOf = (m: MoneyStatus) => (named(m) ? `${TITLE}, ${named(m)}` : TITLE);
const LABEL = 13;
export function moneyParts(pg: Page, i: Pick<Inner, "l" | "r" | "w">, now: MoneyNow): Part[] {
  const { cv, p } = pg, { money: m, stopped } = now, tiles = says(now).some((s) => s.tile !== undefined);
  return [
    // Off by his own word is quiet, off for another reason is not.
    titlePart(pg, i, titleOf(m), stateOf(m, stopped), counts(m) && !stopped, stopped || !!m.off),
    ...says(now).map((s): Part => {
      if (s.bar) return { keep: s.keep, h: 1, paint: (y) => {
        const { used, of } = tight(m), full = used >= of, room = used > 0 && !full ? i.w - 1 : i.w, gone = used <= 0 ? 0 : full ? room : Math.max(1, Math.min(room - 1, Math.round((used / of) * room)));
        if (gone) cv.text(i.l, y, "▄".repeat(gone), p.shares[0]!);
        if (gone < room) cv.text(i.r - (room - gone), y, "▄".repeat(room - gone), p.shares[3]!);
      } };
      const x = s.label ? i.l + LABEL + (tiles ? 2 : 0) : i.l, all = shortly(s.value, i.r - x, s.keep === 11 ? 3 : s.label ? 2 : 3);
      return { keep: s.keep, h: all.length, air: s.air, paint: (y) => {
        if (s.tile !== undefined) cv.text(i.l, y, "■", p.shares[s.tile]!);
        if (s.label) cv.text(i.l + (tiles ? 2 : 0), y, s.label, p.second);
        all.forEach((l, n) => cv.text(x, y + n, l, p[s.tone ?? "text"], { bold: s.bold }));
      } };
    }),
  ];
}
export function moneyFlow(f: Flow, now: MoneyNow): void {
  const { money: m, stopped } = now, on = counts(m) && !stopped;
  f.add(titleOf(m), "agents", { bold: true, right: stateOf(m, stopped), rightTone: on ? "good" : stopped || m.off ? "danger" : "second" });
  // The address last: he needs it only to send something there.
  const all = says(now).filter((s) => !s.bar), order = (s: Says) => (s.keep === 9 ? 100 : s.keep);
  for (const s of all.sort((a, b) => order(a) - order(b))) f.add(s.label ? `${s.label}: ${s.value}` : s.value, s.tone ?? "text", { bold: s.bold });
}

// --- the limit as he types it ----------------------------------------------

export type Kind = "daily" | "total" | "none";
export type LimitField = "daily" | "total" | "ends";
export interface Typed { kind: Kind; daily: string; total: string; ends: string }
export const fieldsOf = (kind: Kind): LimitField[] => (kind === "daily" ? ["daily", "total", "ends"] : kind === "total" ? ["total", "ends"] : ["ends"]);

const cents = (typed: string): number | undefined => { const n = /^\$?\s*(\d{1,9})(?:\.(\d{1,2}))?$/.exec(typed.trim()); return n ? Number(n[1]) * 100 + Number((n[2] ?? "").padEnd(2, "0")) : undefined; };
const UNITS = { m: 60, h: 3_600, d: 86_400 };
const span = (typed: string): number | undefined => { const n = /^(\d{1,4})\s*([mhd])$/i.exec(typed.trim()); return n && Number(n[1]) > 0 ? Number(n[1]) * UNITS[n[2]!.toLowerCase() as "m"] : undefined; };

// What is set now, to begin with.
export function typedFrom({ rule, daily, total, until }: Rule, now = seconds()): Typed {
  // Never longer than it is, but for the last minute.
  const as = (n?: number) => (n ? round(n).replace(/[$,]/g, "") : ""), rest = until && until > now ? Math.max(60, until - now) : 0, unit = rest < 10_000 * UNITS.m ? "m" : "h";
  return { kind: rule === "none" ? "none" : total && !daily ? "total" : "daily", daily: as(daily), total: as(total), ends: rest ? `${Math.floor(rest / UNITS[unit])}${unit}` : "" };
}
// The rule, or what is wrong with it. `open`: something is still missing, which is no mistake yet.
export function ruleOf(t: Typed, on: number[], now = seconds()): { to?: Rule; forSeconds?: number; bad?: string; open?: boolean; at?: LimitField } {
  const daily = t.kind === "daily" ? cents(t.daily) : undefined, total = t.kind !== "none" && t.total.trim() ? cents(t.total) : undefined, forSeconds = span(t.ends);
  const no = (at: LimitField, bad: string) => ({ at, bad, open: !t[at].trim() });
  if (t.kind === "daily" && !daily) return no("daily", "It needs an amount above 0, like 25 or 12.50.");
  if ((t.kind === "total" || t.total.trim()) && t.kind !== "none" && !total) return no("total", "It needs an amount above 0, like 100 or 12.50.");
  if (t.ends.trim() && !forSeconds) return no("ends", "Say when it ends as 30m, 2h or 1d.");
  if (forSeconds && forSeconds > LONGEST) return no("ends", `At most ${lasts(LONGEST)}.`);
  if (t.kind === "none" && !forSeconds) return no("ends", "Without a limit it needs an end, like 1h.");
  return { to: { rule: t.kind === "none" ? "none" : "limit", ...(daily && { daily }), ...(total && { total }), on, ...(forSeconds && { until: now + forSeconds }) }, forSeconds };
}
// Whether the daemon will ask for his finger.
export const raises = (m: MoneyStatus, to: Rule): boolean => allowsMore(m.rule as Item, counts(m), to);

// --- the forms -------------------------------------------------------------

type Told = { error?: string; busy?: string };
// What a network says can be long, and the answers have to stay on the card.
const fit = (told: Told): Told => ({ ...told, error: told.error && clip(told.error, 240) });
export const FINGER = "Waiting for Touch ID. Nothing happens without your finger.";
const cancel: Form["answers"] = [{ k: "esc", does: "Cancel", usual: false }];
// While kura waits for him, or for a network, there is only one thing he can do.
const answers = (told: Told, does: string, usual = true): Form["answers"] => (told.busy ? cancel : [{ k: "enter", does, usual }, { k: "esc", does: "Back", usual: false }]);
export const PROTECTS = "The limit holds for what agents do through kura. An agent that runs commands on this Mac could take the key itself, so never keep more in this wallet than you can lose.";
const UNLIMITED = PROTECTS.replace("The limit", "All this");

export const makeForm = (told: Told): Form => ({
  title: "Make a wallet for real money?", ...fit(told),
  about: "Agents use it without asking you, within a limit you set. It has a key of its own, apart from the test wallet and from yours. It starts empty and off. kura asks for Touch ID.",
  answers: answers(told, "Make it"), foot: PROTECTS,
});

export const KINDS: { value: Kind; s: string; more: string }[] = [
  { value: "daily", s: "So much a day", more: "in any 24 hours, and if you like also in all" },
  { value: "total", s: "So much in all", more: "until it is used up, however long that takes" },
  { value: "none", s: "No limit", more: "everything in the wallet can go, until the end you set" },
];
export const kindForm = (kind: Kind, told: Told): Form => ({
  title: "How much may agents sign for?", ...fit(told), choices: KINDS.map((k) => ({ s: k.s, more: k.more, on: k.value === kind })), answers: answers(told, "Go on"),
});

const MUCH = 5_000;
export function limitForm(m: MoneyStatus, t: Typed, at: LimitField, on: number[], told: Told): Form {
  const { to, bad, open } = ruleOf(t, on), all = some(m), sum = all.reduce((n, h) => n + (h.cents ?? 0), 0), kind = KINDS.find((k) => k.value === t.kind)!;
  const lost = m.lost && to?.daily ? [["This day", LOST] as [string, string]] : [];
  const field = { daily: { label: "In any 24 hours", hint: "$25" }, total: { label: t.kind === "daily" ? "And in all" : "In all", hint: t.kind === "daily" ? "no other limit" : "$100" }, ends: { label: "It ends after", hint: t.kind === "none" ? "30m, 2h or 1d" : "no end, or 30m, 2h, 1d" } };
  const went = to?.total && m.usedAll > 0 ? `${dollars(m.usedAll)} of the ${round(to.total)} went before or are still open, ${dollars(Math.max(0, to.total - m.usedAll))} are left` : undefined;
  const besides = (m.others ?? []).filter((it) => it.rule.rule !== "off");
  const risk = !m.whole ? `not all of it is known right now. All of it is at risk${t.kind === "none" ? "" : ", not only the limit"}.` : !all.length ? "nothing yet" : `${worth(all) ?? listed(all)}. ${sum > MUCH ? "This is a lot, and all of it" : "All of it"} is at risk${t.kind === "none" ? "" : ", not only the limit"}.`;
  return {
    title: `${kind.s}${named(m) && `, for the wallet ${named(m)}`}`, ...fit(told), about: t.kind === "none" ? UNLIMITED : PROTECTS,
    fields: fieldsOf(t.kind).map((id) => ({ id, value: t[id], ...field[id], on: !told.busy && id === at })),
    facts: [
      ["They may", to ? (to.rule === "none" ? `sign for everything on ${names(on)}, until ${moment(to.until!)}` : `sign for ${ruleWords(to)}`) : open ? "nothing more than now, until this is complete" : bad!],
      ...(went ? [["The total", went] as [string, string]] : []), ...lost,
      ...(besides.length ? [["On top of", besides.map((it) => `${it.name}, ${ruleWords(it.rule)}`).join("; ")] as [string, string]] : []),
      ["In it", risk],
      ...(t.kind === "none" || told.error ? [] : [["Not covered", "What agents buy with it, like other tokens or deposits: counted once, and can still be lost. So put in only ETH, WETH and USDC."] as [string, string]]),
      ...(to ? [["Touch ID", raises(m, to) ? "asked for, this allows more than now" : "not asked for, this allows no more than now"] as [string, string]] : []),
    ],
    answers: answers(told, "Set it", !!to),
  };
}

export const closable = (m: MoneyStatus): number => m.open.length + (m.waiting ?? 0);
export const closeForm = (m: MoneyStatus, told: Told): Form => ({
  title: `Take back ${[(m.open.length || !m.waiting) && approvals(m.open.length), m.waiting && "what is still on its way"].filter(Boolean).join(" and ")}${named(m) && `, of ${named(m)}`}?`, ...fit(told),
  about: "Each costs a small fee out of this wallet. What was open counts for 24 more hours, since it could have been used until now.",
  lines: [...m.open.map((o) => `${openOne(o)}, on ${names([o.chainId])}`), ...(m.waiting ? m.usable.filter((it) => /on its way/.test(it)).map(yours) : [])],
  answers: answers(told, closable(m) === 1 ? "Take it back" : "Take them back"),
});

export interface Mine { name: string; address: string }
const MOST_SHOWN = 4;
export function outForm(m: MoneyStatus, wallets: Mine[] | undefined, at: number, told: Told): Form {
  const all = some(m), from = Math.max(0, Math.min((wallets?.length ?? 0) - MOST_SHOWN, at - Math.floor(MOST_SHOWN / 2))), to = wallets?.[at];
  return {
    title: `Take everything out${named(m) && ` of ${named(m)}`}`, ...fit(told), busy: told.busy ?? (wallets || told.error ? undefined : "Looking for your wallets"),
    about: wallets && !wallets.length ? "There is no wallet of yours with a key of its own, so there is nowhere to send it." : "It goes to one of your own wallets, from every network kura comes with. The limit is off then, and kura asks for Touch ID.",
    facts: [["What goes", `${all.length ? held(all) : "nothing that kura sees right now"}${m.whole || !all.length ? "" : ", and what kura cannot see right now"}`]],
    choices: (wallets ?? []).slice(from, from + MOST_SHOWN).map((w, n) => ({ s: clip(w.name, 20), more: w.address, on: from + n === at })),
    answers: to || told.busy ? answers(told, "Send it") : [{ k: "esc", does: "Back", usual: true }],
  };
}

// What became of it, where a short word is not enough.
export interface Changed {
  ok: boolean; reason?: string; error?: string; money?: MoneyStatus; all?: MoneyStatus[]; wallets?: string[];
  closed?: { chainId: number; symbol?: string; spender?: string; nonce?: number; unclear?: true }[]; moved?: { chainId: number; symbol: string; amount: string; unclear?: true }[]; left?: string[]; unsent?: string[];
}
export function doneForm(title: string, { moved = [], closed = [], left = [] }: Changed): Form {
  const unsure = (it: { unclear?: true }) => (it.unclear ? ", not confirmed yet" : "");
  return {
    title, lines: [
      ...moved.map((it) => `Sent ${it.amount} ${clip(it.symbol, 16)} on ${names([it.chainId])}${unsure(it)}.`), ...closed.map((it) => `Taken back: ${it.spender ? `${clip(it.symbol ?? "", 16)} from ${fmtAddr(it.spender, 4)}` : `transaction number ${it.nonce}`}${unsure(it)}.`),
      ...left.map(yours),
    ],
    answers: [{ k: "enter", does: "Good", usual: true }],
  };
}

export const FORM_KEYS = {
  make: [["enter", "Make it"], ["esc", "Back"]], kind: [["j k", "Choose"], ["enter", "Go on"], ["esc", "Back"]], limit: [["tab", "Next field"], ["enter", "Set it"], ["esc", "Back"]],
  close: [["enter", "Take back"], ["esc", "Back"]], out: [["j k", "Choose"], ["enter", "Send it there"], ["esc", "Back"]], done: [["enter", "Good"]], busy: [["esc", "Cancel"]],
} satisfies Record<string, Keys>;
