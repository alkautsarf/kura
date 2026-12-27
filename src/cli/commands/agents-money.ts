import { readAgentsLog } from "../../core/agents.ts";
import { getKnownChain } from "../../core/chains.ts";
import { tooOld, toHim } from "../../core/error-words.ts";
import { allowsMore, clock, dollars, lasts, LONGEST, moment, round, usableByLog } from "../../core/money/ledger.ts";
import { moneyNetworks } from "../../core/money/networks.ts";
import type { MoneyStatus, Rule } from "../../core/money/types.ts";
import type { RealNetworks } from "../../daemon/money-status.ts";
import { checkDaemon, get, post } from "../client.ts";
import { COLOR, fmtAddr } from "../format.ts";
import { ask as askHim } from "../prompt.ts";
import type { AgentsArgs } from "./agents.ts";

// The agents' real money. The daemon does all of it and asks for the finger;
// here is only what is typed and what is shown.

interface Moved { chainId: number; symbol: string; txHash: string; unclear?: true }
interface Answer {
  ok: boolean;
  reason?: string;
  error?: string;
  wallets?: string[];
  money?: MoneyStatus;
  closed?: (Omit<Moved, "symbol"> & { symbol?: string; spender?: string; nonce?: number })[];
  moved?: (Moved & { amount: string })[];
  left?: string[];
  // Of what is left, what should have been sent.
  unsent?: string[];
}

const bold = (text: string) => `${COLOR.bold}${text}${COLOR.reset}`;
const yellow = (text: string) => `${COLOR.yellow}${text}${COLOR.reset}`;
const OK = `${COLOR.green}OK${COLOR.reset}`;
const seconds = () => Math.floor(Date.now() / 1000);

// It takes as long as he needs for his finger, and the networks for the rest.
const change = (body: object, more: RequestInit = { timeout: false } as RequestInit) => post("/agents/money", body, more).catch(old) as Promise<Answer>;
const look = () => get("/agents/money").catch(old) as Promise<MoneyStatus>;
const old = (err: unknown): never => { const why = tooOld(err); throw why ? new Error(why) : err; };

// One line of JSON with --json, else words. Exit code 1 when the answer is no.
function tell(args: AgentsArgs, answer: Answer, words: (answer: Answer) => void): void {
  if (!answer.ok && !args.json) throw new Error(toHim(answer.error ?? "kura could not do this"));
  if (args.json) console.log(JSON.stringify(answer));
  else words(answer);
  if (!answer.ok) process.exitCode = 1;
}

// --- what is typed -----------------------------------------------------------

const AMOUNT = String.raw`\$?(\d+(?:\.\d{1,2})?)`;
const RULE = new RegExp(`^(?:${AMOUNT}/day)?(?:(?:^| )${AMOUNT} total)?$`);
const FORMS = "say 25/day, 100 total, 25/day 100 total, none or off";
const UNITS = { m: 60, h: 3_600, d: 86_400 };

function cents(amount: string | undefined): number | undefined {
  if (amount === undefined) return undefined;
  const n = Math.round(Number(amount) * 100);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`a limit of $${amount} is none: ${FORMS}`);
  return n;
}

export interface Wanted extends Rule { forSeconds?: number; anew?: true }

// The whole rule as it was typed, or an error: nothing is guessed.
export function ruleOf({ _: [, ...words], for: time, on, anew }: AgentsArgs): Wanted {
  const text = words.join(" ");
  if (text === "off") {
    if (time !== undefined || on !== undefined || anew) throw new Error("off takes nothing else");
    return { rule: "off", on: [] };
  }
  const [found, a, b] = RULE.exec(text) ?? [];
  if (text !== "none" && !found) throw new Error(`"${text}" is no limit: ${/^\$?\d+(\.\d+)?$/.test(text) ? "a day or in all? " : ""}${FORMS}`);
  const daily = cents(a), total = cents(b);
  const [, n, unit] = /^(\d+)([mhd])$/.exec(time ?? "") ?? [], forSeconds = Number(n) * UNITS[unit as "m"];
  if (time !== undefined && !(forSeconds > 0 && forSeconds <= LONGEST)) throw new Error(`--for "${time}" is no time: say 30m, 1h or 7d, at most ${LONGEST / UNITS.d}d`);
  const known = Object.entries(moneyNetworks());
  const networks = on === undefined ? [8453] : on.split(",").map((name) => {
    const it = known.find(([id, { name: own }]) => id === name || own.toLowerCase() === name.toLowerCase());
    if (!it) throw new Error(`--on "${name}": real money of agents works on ${known.map(([, { name: own }]) => own).join(", ") || "no network"} only`);
    return Number(it[0]);
  });
  return {
    rule: text === "none" ? "none" : "limit", ...(daily && { daily }), ...(total && { total }), on: [...new Set(networks)],
    ...(time !== undefined && { forSeconds }), ...(anew && { anew }),
  };
}

// --- what is shown -----------------------------------------------------------

const names = (on: number[]) => on.map((id) => getKnownChain(id)?.name ?? `network ${id}`).join(" and ");
const many = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
const sum = (all: { cents?: number }[]) => all.reduce((n, { cents = 0 }) => n + cents, 0);

function most({ rule, daily, total }: Rule): string {
  if (rule !== "limit") return rule === "none" ? "no limit" : "off";
  return [daily && `${round(daily)} a day`, total && `${round(total)} in all`].filter(Boolean).join(" and ");
}
const whole = (rule: Rule) => [most(rule), ...(rule.on.length ? [`on ${names(rule.on)}`] : []), ...(rule.until ? [`until ${moment(rule.until, seconds())}`] : [])].join(", ");
const room = ({ left, freeAt, rule }: MoneyStatus) => (left === undefined ? "" : `${dollars(left)} left${rule.daily && freeAt ? `, more at ${moment(freeAt, seconds())}` : ""}`);

// Why the rule does not count, without what to do about it.
const why = (words: string) => toHim(words.split(": ")[0]!);

const AGAIN = "kura agents limit 25/day";
const LOST = "The count was lost, so this day counts as used up.";

// "10 USDC to 0x0000...00d1", and until when that is so, where it ends by itself.
const openOne = (o: MoneyStatus["open"][number]) => `${o.amount} ${o.symbol} to ${fmtAddr(o.spender, 4)}${o.until ? `, until ${clock(o.until)}` : ""}`;

function show(now: MoneyStatus): string {
  const { rule, holdings, usable } = now, row = (name: string, ...lines: string[]) => lines.map((line, i) => `${COLOR.dim}${(i ? "" : name).padEnd(20)}${COLOR.reset}${line}`);
  const inIt = holdings.filter((h) => h.money), others = holdings.filter((h) => !h.money), list = (all: MoneyStatus["holdings"]) => all.map((h) => `${h.amount} ${h.symbol}`).join(", ");
  const used = [
    ...(rule.daily || !rule.total ? [`${dollars(now.usedDay)}${rule.daily ? ` of ${round(rule.daily)}` : ""} in the last 24 hours`] : []),
    ...(rule.total ? [`${dollars(now.usedAll)} of ${round(rule.total)} in all`] : []),
  ].join(", ");
  const { gone, into } = now, off = !!now.off || rule.rule === "off";
  return [
    `${COLOR.bold}agents' real money${COLOR.reset}  ${now.address}`,
    "",
    ...row("limit", now.stopped ? `${yellow("off")}: you stopped the agents' wallet` : now.off ? `${yellow("off")}: ${why(now.off)}${rule.rule === "off" ? "" : ` (it was ${most(rule)})`}` : off ? "off, agents sign nothing with it" : whole(rule),
      ...(now.stopped ? [`Let it go on: ${bold("kura agents start")}, then ${bold(AGAIN)}`] : off ? [`Turn it on: ${bold(AGAIN)}`] : [])),
    ...row("signed for", ...(now.lost && !now.usedDay ? [] : [[used, off ? "" : room(now)].filter(Boolean).join(". ")]), ...(now.lost ? [LOST] : [])),
    ...row("really gone", gone || into ? [gone ? `about ${dollars(gone)}` : "", into ? `${dollars(into)} went into protocols` : ""].filter(Boolean).join(", and ") : "nothing that kura saw in the last 24 hours"),
    ...row("in the wallet now", !inIt.length ? "not known right now" : sum(inIt) ? `${dollars(sum(inIt))}: ${list(inIt)}` : `nothing: send ETH for the fees and USDC to the address above, on ${names([8453])}`),
    ...(now.open.length ? row("still open", `${many(now.open.length, "approval")}, ${dollars(sum(now.open))} can still leave (kura agents close)`, ...now.open.map(openOne)) : []),
    ...(usable.length ? row(now.open.length ? "" : "still open", ...usable, ...(now.waiting ? ["What stays on its way ends with kura agents close"] : [])) : []),
    ...(others.length ? row("not covered", `${list(others)}: counted when bought, or sent in from outside`) : []),
    ...(now.error ? ["", yellow(now.error)] : []),
  ].join("\n");
}

// The one line in the status of the agents' wallets.
export function realLine({ rule, address, limitUsd, totalUsd, leftUsd, until, networks = [], error }: Partial<RealNetworks> = {}): string {
  const more = `(${bold("kura agents money")})`;
  if (!address) return `real money: none${error ? `, ${error}` : `, make a wallet for it with ${bold("kura agents money create")}`}`;
  if (!rule || rule === "off") return `real money: off${error ? `, ${why(error)}` : ""} ${more}`;
  const said = whole({ rule: rule === "none" ? "none" : "limit", daily: limitUsd && Math.round(limitUsd * 100), total: totalUsd && Math.round(totalUsd * 100), on: networks, until: until ? Date.parse(until) / 1000 : undefined });
  return `real money: ${said}${leftUsd === undefined ? "" : `, ${dollars(Math.round(leftUsd * 100))} left`} ${more}`;
}

function saySent({ closed = [], moved = [], left = [] }: Answer): void {
  const how = ({ txHash, unclear }: Pick<Moved, "txHash" | "unclear">) => `${COLOR.dim}${txHash}${COLOR.reset}${unclear ? yellow(" not confirmed yet") : ""}`;
  for (const it of closed) console.log(`  taken back  ${it.spender ? `${it.symbol} from ${fmtAddr(it.spender, 4)}` : `transaction number ${it.nonce}`}  ${how(it)}`);
  for (const it of moved) console.log(`  sent  ${it.amount} ${it.symbol}, ${names([it.chainId])}  ${how(it)}`);
  if (left.length) console.log(["What is left:", ...left.map((l) => `  ${l}`)].join("\n"));
}

function sayOpen({ open, usable }: Pick<MoneyStatus, "open" | "usable">): void {
  if (open.length) console.log(yellow(`${many(open.length, "approval")} ${open.length === 1 ? "is" : "are"} still open: ${dollars(sum(open))} can still leave. Take ${open.length === 1 ? "it" : "them"} back: kura agents close`));
  for (const one of usable) console.log(yellow(one));
}

// --- the commands ------------------------------------------------------------

export async function money(args: AgentsArgs): Promise<void> {
  if (args._[1] === "create") {
    return tell(args, await change({ do: "create" }), ({ money }) => console.log(`${OK} the agents' wallet for real money: ${bold(money!.address!)}
It has a new key of its own, and agents sign nothing with it yet.${money!.lost ? `\n${yellow(LOST)}` : ""}
1. Send ETH for the fees and USDC to it, on ${names([8453])}. Never more than you can lose.
2. Set a limit: ${bold(AGAIN)}
What is in it and what agents did: ${bold("kura agents money")}`));
  }
  const now = await look();
  if (args.json) return console.log(JSON.stringify(now));
  if (now.exists) return console.log(show(now));
  if (now.error) throw new Error(now.error);
  console.log(`There is no agents' wallet for real money yet. With one, agents sign without you, within a limit you set.
Make it: ${bold("kura agents money create")}`);
}

const MUCH = 5_000;

// All he should have read before his finger.
function before(now: MoneyStatus, to: Wanted): string {
  const rule = { ...to, until: to.forSeconds && seconds() + to.forSeconds }, all = sum(now.holdings), on = names(to.on);
  const end = rule.until ? `until ${moment(rule.until, seconds())} (${lasts(to.forSeconds!)})` : "until you stop it";
  const amounts = [to.daily && `${round(to.daily)} in any 24 hours`, to.total && `${round(to.total)} in all`].filter(Boolean).join(" and ");
  const went = to.total && !to.anew && now.usedAll > 0 && `Of the ${round(to.total)}, ${dollars(now.usedAll)} went before or are still open: ${dollars(Math.max(0, to.total - now.usedAll))} are left. With --anew it starts again at $0.`;
  const risk = to.rule === "none" ? "all of it is at risk" : `all of it is at risk, not only ${most(to)}`;
  return [
    bold(to.rule === "none" ? `Agents may sign for EVERYTHING in their wallet on ${on}, without a limit, ${end}.` : `Agents may sign for up to ${amounts} on ${on}, ${end}.`),
    ...(to.anew ? ["The count of the total starts again at $0."] : []),
    ...(went ? [went] : []),
    ...(now.lost && to.daily ? [yellow(LOST)] : []),
    "",
    !now.whole ? yellow(`kura cannot see right now all that is in it${all ? `, only ${dollars(all)}` : ""}: ${risk}.`) : all > MUCH ? yellow(`${dollars(all)} are in it, and that is a lot: ${risk}.`) : all ? `${dollars(all)} are in it: ${risk}.` : "Nothing is in it yet.",
    ...(to.rule === "none" ? [] : [`For ETH, WETH and USDC the limit holds exactly, so put only those in. What agents
buy with them (other tokens, deposits in a protocol) is counted when they buy it,
and can still be lost later on top of the limit. A token without a known price
counts $0.`]),
    `${to.rule === "none" ? "All this" : "The limit"} holds for what agents do through kura. An agent that runs commands on
this Mac could take the key itself, so never keep more in this wallet than you
can lose.`,
    "",
  ].join("\n");
}

export async function limit(args: AgentsArgs): Promise<void> {
  if (args._.length === 1) {
    if (args.for !== undefined || args.on !== undefined || args.anew) throw new Error(`which limit? ${FORMS}`);
    await money({ _: ["money"], json: args.json });
    if (!args.json) console.log(`\nSet it with ${bold("kura agents limit RULE")}: 25/day, 100 total, 25/day 100 total, none or off`);
    return;
  }
  const to = ruleOf(args);
  if (to.rule === "off") {
    const answer = await change({ do: "limit", rule: "off" }).catch(async (err): Promise<Answer> => {
      if (await checkDaemon()) throw err;
      return { ok: false, error: "kura's daemon is not running, so nothing is signed now. The limit is still set: `kura agents stop` holds without it" };
    });
    tell(args, answer, () => console.log(`${OK} off: agents sign nothing with real money any more`));
    if (!args.json) sayOpen(answer.money!);
    return;
  }
  const now = await look(), more = allowsMore(now.rule, now.rule.rule !== "off" && !now.off, { ...to, until: to.forSeconds && seconds() + to.forSeconds }, to.anew);
  // On the side when the answer is for a program.
  if (now.exists && !now.stopped && more) (args.json ? console.error : console.log)(before(now, to));
  tell(args, await change({ do: "limit", ...to }), (answer) => {
    const { money } = answer;
    console.log(`${OK} ${whole(money!.rule)}${room(money!) && `. ${room(money!)}`}`);
    saySent(answer);
    console.log(`Off again at any time: ${bold("kura agents limit off")}`);
    if (more) console.log(`${COLOR.dim}A browser for agents has to know this wallet to use it on a page; kura agents send and sign work now.${COLOR.reset}`);
  });
}

export async function close(args: AgentsArgs): Promise<void> {
  const answer = await change({ do: "close" });
  tell(args, answer, ({ money, closed = [] }) => {
    const { open, usable } = money!, was = (o: MoneyStatus["open"][number]) => closed.findLast((c) => c.chainId === o.chainId && c.spender?.toLowerCase() === o.spender.toLowerCase() && c.symbol === o.symbol);
    const sent = open.filter((o) => was(o)?.unclear).length, taken = open.filter(was).length - sent, stuck = open.length - sent - taken;
    const still = [stuck && `${many(stuck, "approval")} could not be taken back`, sent && `${many(sent, "approval")} ${sent === 1 ? "ends" : "end"} when the network takes what kura sent`, taken && `${many(taken, "approval")} ${taken === 1 ? "is" : "are"} taken back and still counted`].filter(Boolean);
    console.log(open.length ? yellow(still.join(", ")) : `${OK} ${usable.length ? (closed.length ? "every approval is taken back" : "there is no approval to take back") : closed.length ? "nothing is open any more" : "nothing was open"}`);
    saySent(answer);
  });
  if (answer.money?.open.length) process.exitCode = 1;
}

export async function out(args: AgentsArgs): Promise<void> {
  let { to } = args;
  if (to === undefined) {
    // No wallet is taken by itself: the daemon says which there are.
    const answer = await change({ do: "out" }), { wallets = [] } = answer;
    if (args.json || !wallets.length) return tell(args, answer, () => {});
    console.log(`To which of your wallets?\n${wallets.map((name) => `  ${name}`).join("\n")}`);
    to = process.stdin.isTTY ? await askHim("name:") : "";
    if (!to) throw new Error(`nothing was sent: kura agents out --to ${wallets[0]}`);
  }
  tell(args, await change({ do: "out", to }), (answer) => {
    const { moved = [], unsent = [], money } = answer, off = "Agents sign nothing with real money any more";
    if (unsent.length) console.log(`${yellow(moved.length ? `not everything was sent to ${to}` : "nothing was sent")}. ${off}`);
    else console.log(`${OK} ${moved.length ? `sent to ${bold(to)}` : "there was nothing to send"}. ${off}`);
    saySent(answer);
    sayOpen({ open: money!.open, usable: [] });
    if (unsent.length) process.exitCode = 1;
  });
}

// How long a stop waits for the daemon, in ms.
export const patience = { stop: 30_000 };

// The switch holds by itself. This writes the limit off too, and says what can
// still happen.
export async function stopToo(): Promise<void> {
  const answer = await change({ do: "limit", rule: "off" }, { signal: AbortSignal.timeout(patience.stop) }).catch(() => undefined);
  if (answer?.ok) return sayOpen(answer.money!);
  // Nothing to do with a limit was ever there.
  const log = (await readAgentsLog()).filter((e) => e.wallet === "money");
  if (answer?.reason === "no_such_wallet" || (!answer && !log.length)) return;
  for (const one of usableByLog(log, seconds())) console.log(yellow(one));
  if (!answer && (await checkDaemon())) return console.log(yellow("kura's daemon did not answer in time. The stop holds all the same: kura agents money says what is still open"));
  console.log(yellow(`kura could not find out which approvals are still open, and did not write the limit off${answer?.error ? ` (${answer.error})` : ""}: start the daemon, then kura agents limit off and kura agents close`));
}
export const statusNow = async (): Promise<{ realNetworks?: RealNetworks }> => (await get("/agents").catch(() => ({}))) as { realNetworks?: RealNetworks };
export const startToo = async (): Promise<void> => {
  if ((await statusNow()).realNetworks?.address) console.log(`Real money stays off until you set the limit again: ${bold(AGAIN)}`);
};
