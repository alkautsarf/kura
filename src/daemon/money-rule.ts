import { encodeFunctionData, erc20Abi, isHex, parseAbi, type Hex } from "viem";
import { privateKeyToAddress } from "viem/accounts";
import { fmtAddr } from "../cli/format.ts";
import { agentsWallet, logAgents, type AgentsEntry } from "../core/agents.ts";
import { BUNDLED_CHAINS, getBundledChain, listHotChains, networkKind } from "../core/chains.ts";
import { listWallets } from "../core/config.ts";
import { errorWords } from "../core/error-words.ts";
import { withTimeout } from "../core/promise.ts";
import { fmtCompact } from "../core/format-amount.ts";
import { lost, readItem, writeItem } from "../core/money/item.ts";
import { makeKey, noWallet } from "../core/money/key.ts";
import { allowances, allowsMore, day, dollars, ended, fits, lasts, LONGEST, lostLately, moment, newItem, openCents, round, setRule, soundRule, stillUsable, switchOff, used, waiting } from "../core/money/ledger.ts";
import { moneyNetwork, moneyNetworks, moneyToken } from "../core/money/networks.ts";
import { centsOf, COIN, reader, tokenOf } from "../core/money/price.ts";
import { finger, ownKey, place } from "../core/money/programs.ts";
import { EVERY, FIRST, MOST_PURSES, purse, withName, type MoneyWallet, type Purse } from "../core/money/purse.ts";
import { PERMIT2 } from "../core/money/read.ts";
import { feeCents, feeOf } from "../core/money/trial.ts";
import { MoneyRefusal, type Item, type MoneyStatus, type Open, type Rule } from "../core/money/types.ts";
import { shortName } from "../core/message.ts";
import { quoted } from "../core/token-meta.ts";
import type { Address } from "../core/types.ts";
import { json, type JsonHandler } from "./handlers.ts";
import { allowanceAt, clockOf, filled, isSilent, look, nameOf, refreshed, unsureWords, type Look, type Wanted } from "./money-chain.ts";
import { isLost, recovered } from "./money-lost.ts";
import { balanceOf, forgetIndex, lastOnes, moneyLog, moneyStatus, noStatus, statusOf, tokensOf } from "./money-status.ts";
import { aroundOf, everyMoney, everyPurse, inLine, kept, leastOf, lookAgain, myTurn, needLock, offerOf, OWN, sent, state, theMoney, type State } from "./money.ts";
import { Refusal, refusalFor } from "./refusal.ts";

// What the user does with the agents' real money: make the wallet, set the rule,
// take back what is allowed, take everything out. For kura's own command line
// and window only.

// Which one is meant: /agents/money is the first one, /agents/money/NAME another
// one, and a name that is not known is a no. It stands in the path so that a daemon
// from before there were names says no too, and does nothing with the first one.
const nameOfPath = ({ pathname }: URL): string => { const name = pathname.split("/")[3]; return name === undefined ? FIRST : decodeURIComponent(name); };

export const handleMoney: JsonHandler = async (_req, url) => {
  try {
    return json(await moneyStatus(purse(nameOfPath(url))));
  } catch (err) {
    if (!(err instanceof MoneyRefusal)) throw err;
    return json(noStatus(err.message));
  }
};

class HisNo extends Error {}

export const handleMoneyChange: JsonHandler = async (req, url) => {
  const body = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  let of: Purse | undefined;
  try {
    place();
    needLock();
    // Every one of them, which only turning off can be asked for.
    if ("wallet" in body) throw new Refusal("bad_request", "the name of the wallet stands in the path: /agents/money/NAME");
    if (nameOfPath(url) === EVERY) {
      if (body.do !== "limit" || body.rule !== "off") throw new Refusal("bad_request", "all of them together can only be turned off");
      let unread: unknown;
      const offs = await Promise.allSettled(everyPurse((err) => { unread = err; }).map(turnOff)), { wallets, silent } = await everyMoney();
      const why = offs.find((it) => it.status === "rejected")?.reason ?? silent[0]?.why ?? unread;
      // It holds as long as this daemon runs, and that is not what he asked for.
      if (why) throw new Refusal("unreachable", `not every wallet could be written off: ${plainWords(why)}. Do it again, or stop the agents: that holds in any case`);
      if (!wallets.length) throw new Refusal("no_such_wallet", noWallet(purse(FIRST)));
      const all = await Promise.all(wallets.map((it) => atOnce(it.of)));
      return json({ ok: true, money: all[0], all });
    }
    of = purse(nameOfPath(url));
    const done = await act(of, body, req.signal);
    return json({ ok: true, ...done, money: await (body.rule === "off" ? atOnce(of) : moneyStatus(of)) });
  } catch (thrown) {
    // His own no has no reason, as everywhere.
    if (thrown instanceof HisNo) return json({ ok: false, error: thrown.message });
    const err = thrown instanceof MoneyRefusal ? thrown : new Refusal("bad_request", `kura could not do this: ${errorWords(thrown)}`);
    return json({ ok: false, reason: err.reason, error: of ? withName(err.message, of) : err.message, ...err.more });
  }
};

// To turn it off waits for no network.
const SOON_MS = 2_000;
const atOnce = (of: Purse): Promise<MoneyStatus> => withTimeout(moneyStatus(of), SOON_MS).catch(() => moneyStatus(of, true));

async function act(of: Purse, body: Record<string, unknown>, signal: AbortSignal): Promise<object> {
  if (body.do === "create") return create(of, signal);
  const wallet = await theMoney(of);
  if (!wallet) throw new Refusal("no_such_wallet", noWallet(of));
  switch (body.do) {
    case "limit": return limit(wallet, body, signal);
    case "close": return close(wallet, signal);
    case "out": return out(wallet, body.to, signal);
    default: throw new Refusal("bad_request", "`do` is one of create, limit, close and out");
  }
}

// --- his finger ------------------------------------------------------------

const AFTER_NO_MS = 60_000;
let asking = false, saidNoAt = -Infinity;
export const forgetNo = (): void => { saidNoAt = -Infinity; };

async function his<T>(ask: () => Promise<T | false | null>): Promise<T> {
  if (asking) throw new Refusal("bad_request", "kura is already asking the user: one question at a time");
  if (performance.now() - saidNoAt < AFTER_NO_MS) throw new Refusal("bad_request", "the user said no a moment ago: ask again in a minute");
  asking = true;
  try {
    const yes = await ask();
    if (yes === false || yes === null) { saidNoAt = performance.now(); throw new HisNo("the user said no"); }
    return yes;
  } finally {
    asking = false;
  }
}

const called = ({ name }: Purse) => (name === FIRST ? "" : ` "${name}"`);

// Its name, where there are several.
const oneOf = async (of: Purse): Promise<string> => { const { wallets, silent } = await everyMoney(); return of.name !== FIRST || wallets.length + silent.length > 1 ? of.name : ""; };

async function create(of: Purse, signal: AbortSignal): Promise<object> {
  if (!(await agentsWallet())) throw new Refusal("no_such_wallet", "first comes the agents' wallet for test networks: `kura agents create`");
  lookAgain();
  const there = await theMoney(of);
  if (of.name !== FIRST && !there) {
    if ((await listWallets()).some(({ name }) => name.toLowerCase() === of.name)) throw new Refusal("bad_request", `one of the user's own wallets is called ${of.name}: take another name`);
    const { wallets, silent } = await everyMoney();
    if (wallets.length + silent.length >= MOST_PURSES) throw new Refusal("bad_request", `there are ${MOST_PURSES} of them, and more there cannot be: ${wallets.map((it) => it.of.name).join(", ")}`);
  }
  const free = async () => { if (there && !(await unused(there))) throw new Refusal("bad_request", `the agents' wallet${called(of)} for real money is already there: see \`kura agents money\``); };
  await free();
  await his(() => finger(`make a wallet${called(of)} for real money that agents use without you, within a limit you set`, signal));
  await inLine(of, async () => {
    signal.throwIfAborted();
    needLock();
    await free();
    const now = clockOf(), address = there?.address ?? (await makeKey(of).finally(lookAgain));
    // Nobody can say for sure what a key signed that was there before its count.
    await writeItem(of, { ...newItem(address, (await agentsWallet())?.stoppedAt ?? "", now), ...(there && { lostAt: now }) }, true);
    // Also so that its name is known when its count is gone.
    if (of.name !== FIRST) await logAgents({ agent: OWN, wallet: of.tag, did: "made", what: `Make the wallet "${of.name}" for real money` });
  });
  return {};
}

// Its key came into the Keychain too late to be answered for, so it has no count
// yet, and nothing is known that was signed with it.
async function unused(wallet: MoneyWallet): Promise<boolean> {
  if ((await readItem(wallet.of)) !== "missing" || (await moneyLog(wallet.of)).some((e) => e.did !== "refused" || e.usd)) return false;
  const { looks, silent } = await state(wallet, Object.keys(moneyNetworks()).map(Number));
  for (const err of silent.values()) throw err;
  return looks.every((l) => !l.count && !l.pending);
}

// --- the rule --------------------------------------------------------------

function ruleOf({ rule, daily, total, on }: Record<string, unknown>): Rule {
  if (rule === "off") return { rule, on: [] };
  const to = { rule, ...(daily !== undefined && { daily }), ...(total !== undefined && { total }), on } as Rule;
  if (!soundRule(to)) throw new Refusal("bad_request", "a limit is an amount above 0 in whole cents, a day, in all or both, on at least one network");
  const strange = to.on.find((id) => !moneyNetwork(id));
  if (strange !== undefined) throw new Refusal("bad_request", `kura knows ${nameOf(strange)} not well enough for real money of agents, only ${Object.keys(moneyNetworks()).map((id) => `${nameOf(Number(id))} (${id})`).join(", ")}`);
  return to;
}

// What stands beside Touch ID, after "kura-signer is trying to". `went`: of the
// total, before now. `lost`: nobody knows that any more.
// `from`: which wallet, where there are several.
export function fingerWords(to: Rule, { open = 0, went = 0, lost = false, from = "" } = {}): string {
  const where = to.on.map(nameOf).join(" and "), end = to.until && `until ${moment(to.until, clockOf())} (${lasts(to.until - clockOf())})`;
  if (to.rule === "none") return `let agents spend EVERYTHING in their wallet${from && ` "${from}"`} on ${where}, without a limit, ${end || "until you stop it"}`;
  const most = [to.daily && `${round(to.daily)} in any 24 hours`, to.total && `${round(to.total)} in all`].filter(Boolean).join(" and ");
  const before = [
    to.total && (lost ? "what went before is not known any more" : went && `${dollars(went)} of the ${round(to.total)} went before`), open && `${dollars(open)} of it is still open from before`,
  ].filter(Boolean).join(", ");
  return `let agents spend up to ${most} on ${where}${from && ` from their wallet "${from}"`}${end ? `, ${end}` : ""}${before && ` (${before})`}`;
}

const countsOf = ({ looks }: State): [number, number][] => looks.map((l) => [l.chainId, l.count]);
// What must not change while he is asked.
const markOf = ({ item, stop }: State) => JSON.stringify([stop, typeof item === "string" ? item : [item.setAt, item.rule]]);

async function limit(wallet: MoneyWallet, body: Record<string, unknown>, signal: AbortSignal): Promise<object> {
  const to = ruleOf(body), anew = body.anew === true, { forSeconds } = body;
  const { of } = wallet;
  if (to.rule === "off") return turnOff(of);
  if (forSeconds !== undefined && !(Number.isSafeInteger(forSeconds) && (forSeconds as number) > 0 && (forSeconds as number) <= LONGEST)) throw new Refusal("bad_request", `forSeconds is a whole number from 1 to ${LONGEST}, which is ${lasts(LONGEST)}`);
  const before = of.offs, first = await state(wallet, await chainsOf(of, to));
  if (first.off?.reason === "stopped") throw new Refusal("stopped", "the agents' wallet is stopped: the user starts it first with `kura agents start`");
  // Over when either clock says so.
  if (forSeconds !== undefined) to.until = (first.looks.length ? Math.min(first.now, clockOf()) : clockOf()) + (forSeconds as number);
  const item = typeof first.item === "string" ? null : first.item;
  if (!allowsMore(item, !first.off, to, anew)) return lower(wallet, to);
  const silent = to.on.find((id) => first.silent.has(id));
  if (silent !== undefined) throw first.silent.get(silent)!;
  const open = item && to.rule === "limit" && fits(item, to) ? openCents(item) : 0;
  const went = item?.totalled && !anew ? used(item, first.now).all - open : 0;
  const from = await oneOf(of);
  await his(() => finger(fingerWords(to, { from, open, went, lost: isLost(first) || (!!item && !item.totalled && lostLately(item, first.now)) }), signal));

  return inLine(of, async () => {
    signal.throwIfAborted();
    needLock();
    // One that could not be written down ends with this rule.
    const offsBefore = [...of.ahead].filter(({ rule }) => rule === "off"), log = await moneyLog(of), now = await state(wallet, await chainsOf(of, to, log));
    if (now.off?.reason === "stopped" || markOf(now) !== markOf(first) || of.offs !== before) throw new Refusal("bad_request", "the rule or the switch changed while the user was asked, so nothing was set: ask again");
    for (const id of to.on) if (now.silent.has(id)) throw now.silent.get(id)!;
    const gone = isLost(now), work: Work = { wallet, signal, item: gone ? await recovered(now, log) : await kept(of, now.item as Item, now.read) };
    // Also without a limit: a lower rule comes without asking anybody for a price.
    work.item = await priced(work.item, now);
    if (gone) await writeItem(of, work.item, true);
    const closed: Closing = gone || !fits(work.item, to) ? await closeAll(work) : { closed: [], left: [] };
    if (!fits(work.item, to)) {
      throw new Refusal("limit", `${dollars(openCents(work.item))} are still open and do not fit into this limit, so it was not set${closed.left.length ? `: ${closed.left.join("; ")}` : ""}`);
    }
    const { counts, at } = await latest(wallet, now);
    await writeItem(of, setRule(work.item, to, { address: wallet.address, stop: now.stop, now: at, counts, anew, lost: gone }));
    for (const rule of offsBefore) of.ahead.delete(rule);
    return { closed: closed.closed, left: closed.left };
  });
}

// The networks a rule is judged with: its own and those on which something was signed.
async function chainsOf(of: Purse, to: Rule, log: AgentsEntry[] = []): Promise<number[]> {
  const item = await readItem(of);
  return [...to.on, ...(typeof item === "string" ? [] : [...item.on, ...item.next.map(([id]) => id)]), ...log.flatMap((e) => ((e.allowed || e.usd) && e.chainId) || [])].filter((id) => moneyNetwork(id));
}

async function latest(wallet: MoneyWallet, was: State): Promise<{ counts: [number, number][]; at: number }> {
  const now = await state(wallet, was.looks.map((l) => l.chainId));
  return { counts: countsOf(now), at: Math.max(now.now, was.now) };
}

// Counts at once, and is written down when nobody is before it. One that could
// not be written holds all the same, as long as this daemon runs.
async function turnOff(of: Purse): Promise<object> {
  const off: Rule = { rule: "off", on: [] };
  of.ahead.add(off);
  of.offs++;
  const written = inLine(of, async () => {
    needLock();
    const item = (await theMoney(of)) ? await readItem(of) : "missing";
    if (typeof item !== "string" && item.rule !== "off") await writeItem(of, switchOff(item, clockOf()));
    of.ahead.delete(off);
  });
  written.catch((err) => console.error(`[daemon] agents' money: ${errorWords(err)}`));
  await Promise.race([written, Bun.sleep(SOON_MS)]);
  return {};
}

// Counts at once too.
async function lower(wallet: MoneyWallet, to: Rule): Promise<object> {
  const { of, address } = wallet;
  of.ahead.add(to);
  try {
    return await inLine(of, async () => {
      needLock();
      const now = await state(wallet, await chainsOf(of, to)), { item } = now;
      if (typeof item === "string" || allowsMore(item, !now.off, to)) throw new Refusal("bad_request", "the rule changed meanwhile, so nothing was set: ask again");
      await writeItem(of, setRule(item, to, { address, stop: now.stop, now: now.now, counts: countsOf(now) }));
      return {};
    });
  } finally {
    of.ahead.delete(to);
  }
}

// Money that is open and was counted as nothing, because nobody said a price.
async function priced(item: Item, { looks, wallet }: State): Promise<Item> {
  const open = await Promise.all(item.open.map(async (it): Promise<Open> => {
    const [kind, chainId, token, spender, raw, cents, x, ...rest] = it, seen = looks.find((l) => l.chainId === chainId);
    if (cents || !token || raw === "0" || !moneyToken(chainId, token)) return it;
    if (!seen) throw new Refusal("unreachable", `${nameOf(chainId)} does not answer: try again in a minute`);
    const around = aroundOf(item, seen, wallet, false);
    return [kind, chainId, token, spender, raw, await centsOf(around, (await tokenOf(around, token as Address))!, BigInt(raw)), x, ...rest];
  }));
  return { ...item, open };
}

// --- transactions of kura's own --------------------------------------------

// `item` is the count as it is on the disk by now, `after` the network once it
// had counted the last one.
interface Work { wallet: MoneyWallet; signal: AbortSignal; item: Item; after?: Look }
interface Moved { chainId: number; symbol: string; amount: string; txHash: Hex; unclear?: true }
// `nonce`: a number that no other transaction can use any more.
interface Closing { closed: { chainId: number; symbol?: string; spender?: Address; nonce?: number; txHash: Hex; unclear?: true }[]; left: string[] }

class NoFee extends Refusal {
  constructor(readonly chainId: number) { super("would_fail", `no ${coinOf(chainId)} for the fee on ${nameOf(chainId)}`); }
}
// Something else with its number went.
class Instead extends Refusal {
  constructor(chainId: number, nonce: number) { super("unreachable", `another transaction with number ${nonce} went into a block on ${nameOf(chainId)} instead: do it again`); }
}
// It is used up, or was just taken back, and not every address says so.
class Unsure extends Refusal {
  constructor(readonly seen: Look) { super("unreachable", unsureWords(seen)); }
}
const coinOf = (id: number) => getBundledChain(id)?.symbol ?? "ETH";
const plainWords = (err: unknown) => (err instanceof MoneyRefusal ? err.message : errorWords(err));

// The network when it is this wallet's turn there. What an agent left waiting is no reason to wait.
interface Turn { seen: Look; replaces: boolean }
async function turnOn(work: Work, chainId: number): Promise<Turn> {
  work.signal.throwIfAborted();
  const { wallet } = work, seen = await look(chainId, wallet.address, leastOf(work.item, chainId));
  const turn = await myTurn(wallet, await refreshed(work.item, seen, wallet.address), seen, { agent: OWN, signal: work.signal });
  work.item = turn.item;
  return turn;
}

// Whatever the limit says. `free`: its fee does not count.
async function send(work: Work, { seen, replaces }: Turn, wanted: Wanted, what: string, free = false): Promise<{ txHash: Hex; unclear?: true }> {
  const { wallet, signal } = work, { of, address } = wallet, { chainId } = seen, around = aroundOf(work.item, seen, wallet, true);
  const tx = await filled(wanted, seen, address, replaces, offerOf(work.item, chainId));
  if ((await reader(seen.urls).getBalance({ address })) < tx.gas * tx.maxFeePerGas + tx.value) throw new NoFee(chainId);
  // Taking something back waits for no price.
  const fee = free ? 0 : await feeCents(tx, around).catch((err) => { if ((err as MoneyRefusal).reason === "no_price") return 0; throw err; });
  const noted = (txHash: Hex, more: Partial<AgentsEntry> = { reason: "unclear" }) => logAgents({ agent: OWN, wallet: of.tag, chainId, did: "sent", what, txHash, nonce: tx.nonce, usd: fee / 100, ...more });
  const guard = { signal, claim: async () => { signal.throwIfAborted(); needLock(); return true; } };
  try {
    const { hash, unclear, instead, item, after, receipt } = await sent(tx, { item: work.item, seen, replaces, cost: { cents: 0, allows: [], what }, fee, agent: OWN, wallet, noted, guard });
    Object.assign(work, { item, after });
    await noted(hash, { fee: receipt.fee, reason: unclear && "unclear", ...(instead && { nonce: undefined }) }).catch(() => {});
    if (instead) throw new Instead(chainId, tx.nonce);
    if (receipt.failed) throw new Refusal("would_fail", `it failed on ${nameOf(chainId)}`);
    return { txHash: hash, ...(unclear && { unclear: true as const }) };
  } catch (err) {
    // It may be signed, and then it is counted.
    const now = await readItem(of);
    if (typeof now === "string") throw new Refusal("unreachable", lost(now));
    work.item = now;
    throw err;
  }
}

// --- close -----------------------------------------------------------------

async function close(wallet: MoneyWallet, signal: AbortSignal): Promise<object> {
  const { of } = wallet;
  // Undefined when the count is lost: only with his finger another one takes its place.
  const closing = (anew: boolean) => inLine(of, async () => {
    signal.throwIfAborted();
    needLock();
    const log = await moneyLog(of), now = await state(wallet, await chainsOf(of, { rule: "off", on: [] }, log)), gone = isLost(now);
    if (gone && !anew) return undefined;
    const item = gone ? await recovered(now, log, false) : await kept(of, now.item as Item, now.read);
    if (gone) await writeItem(of, item, true);
    return closeAll({ wallet, signal, item });
  });
  const done = await closing(false);
  if (done) return done;
  const from = await oneOf(of);
  await his(() => finger(`take back what agents may still use of their real money${from && ` in the wallet "${from}"`}, and count anew from now on. The limit stays off`, signal));
  return (await closing(true))!;
}

const LOCKDOWN = parseAbi(["function lockdown((address token, address spender)[] approvals)"]);

// `again`: whether something that went instead is looked at once more.
async function closeAll(work: Work, again = true): Promise<Closing> {
  const { wallet } = work, { of: purseOf, address } = wallet;
  const closed: Closing["closed"] = [], left: string[] = [], unpaid = new Map<number, number>(), unsure = new Set<string>();
  let now = 0, raced = false;
  const each = async (chainId: number, of: Open[], what: () => string, act: () => Promise<void>) => {
    try { await act(); } catch (err) {
      if (work.signal.aborted) throw err;
      raced ||= err instanceof Instead;
      if (err instanceof NoFee) unpaid.set(chainId, (unpaid.get(chainId) ?? 0) + of.length);
      else if (err instanceof Unsure) unsure.add(err.message);
      else left.push(`${what()} stays open: ${plainWords(err)}`);
    }
  };
  const forget = async (of: Open[]) => { work.item = ended(work.item, now, of); await writeItem(purseOf, work.item); };
  const symbolOf = async (seen: Look, token: string) => (await tokenOf(aroundOf(work.item, seen, wallet), token as Address).catch(() => undefined))?.symbol ?? fmtAddr(token, 4);
  const all = new Map(allowances(work.item).map((it) => [`${it[1]} ${it[2]} ${it[3]}`.toLowerCase(), it]));
  for (const one of all.values()) {
    const [, chainId, token, spender] = one;
    let symbol = moneyToken(chainId, token)?.symbol ?? fmtAddr(token, 4);
    await each(chainId, [one], () => `${symbol} to ${fmtAddr(spender, 4)}`, async () => {
      const turn = await turnOn(work, chainId), { seen } = turn, raw = await allowanceAt(seen, address, token, spender);
      now = Math.max(now, seen.now);
      symbol = await symbolOf(seen, token);
      // Those that a block took by now. Another one ends with its number.
      const mine = (count = Infinity, end = 0) => allowances(work.item).filter((it) => it[6] < (it[0] === "a" ? count : end) && String(it.slice(1, 4)).toLowerCase() === String(one.slice(1, 4)).toLowerCase());
      // Some tokens never take it back, or never say so. Money does, and what bought
      // another token was counted then: so it holds nothing for good, and is not tried again.
      const never = async (why: string, of: Open[]) => { await forget(of); throw new Refusal("would_fail", `${why}. The limit does not hold for ${symbol}, so kura does not count it any more`); };
      if (!raw && !moneyToken(chainId, token) && mine(Infinity, seen.now).length && (await isSilent(seen, address, token, spender))) await never("the token does not say what it still allows", mine(Infinity, seen.now));
      if (raw === undefined) throw new Refusal("unreachable", `${nameOf(chainId)} does not say whether it is still open`);
      if (!raw) {
        const newest = { ...seen, common: seen.block };
        if (mine(seen.count).length) work.item = await refreshed(work.item, newest, address, { patient: true });
        if (mine(seen.count).length) throw new Unsure(newest);
        return;
      }
      const data = encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender as Address, 0n] });
      try {
        const done = await send(work, turn, { to: token as Address, data, value: 0n }, `Take back what ${fmtAddr(spender, 4)} may take of ${symbol}`);
        const still = !done.unclear && mine().length ? await allowanceAt(work.after!, address, token, spender) : 0n;
        if (still) throw new Refusal("would_fail", "the token did not take it back");
        closed.push({ chainId, symbol, spender: spender as Address, ...done });
        if (done.unclear || !mine().length) return;
        if (moneyToken(chainId, token) || !(await isSilent(work.after!, address, token, spender))) throw new Unsure(work.after!);
        await forget(mine());
      } catch (err) {
        if (!(err instanceof Refusal) || err.reason !== "would_fail" || err instanceof NoFee || err.more.countedUsd !== undefined || moneyToken(chainId, token)) throw err;
        await never(err.message, mine());
      }
    });
  }
  // Those at Permit2 go in one transaction.
  const atPermit2 = Map.groupBy(work.item.open.filter(([kind, , token]) => kind === "s" && token), ([, chainId]) => chainId);
  for (const [chainId, of] of atPermit2) await each(chainId, of, () => `${of.length === 1 ? "one approval" : `${of.length} approvals`} at Permit2`, async () => {
    const turn = await turnOn(work, chainId), { seen } = turn, still = of.filter(([, , , , , , x]) => x >= seen.now);
    now = Math.max(now, seen.now);
    if (!still.length) return;
    const data = encodeFunctionData({ abi: LOCKDOWN, functionName: "lockdown", args: [still.map(([, , token, spender]) => ({ token: token as Address, spender: spender as Address }))] });
    const done = await send(work, turn, { to: PERMIT2, data, value: 0n }, `Take back ${still.length === 1 ? "an approval" : `${still.length} approvals`} at Permit2`);
    if (!done.unclear) await forget(still);
    for (const [, , token, spender] of still) closed.push({ chainId, symbol: await symbolOf(seen, token), spender: spender as Address, ...done });
  });
  // What no block took holds its amount until its number is used. An empty
  // transaction does that, and with it an approval that never came to be ends too.
  for (const [, chainId, , , , , nonce] of waiting(work.item)) {
    if (closed.some((it) => it.unclear && it.chainId === chainId)) continue;
    await each(chainId, [], () => `number ${nonce}`, async () => {
      const turn = await turnOn(work, chainId);
      if (!waiting(work.item).some((it) => it[1] === chainId && it[6] === nonce)) return;
      closed.push({ chainId, nonce, ...(await send(work, turn, { to: address, data: "0x", value: 0n }, `Use up number ${nonce}`)) });
    });
  }
  // It can have been an approval.
  if (raced && again) { const { closed: more, left } = await closeAll(work, false); return { closed: [...closed, ...more], left }; }
  await writeItem(purseOf, work.item);
  left.push(...unsure);
  for (const [chainId, n] of unpaid) left.push(`no ${coinOf(chainId)} for the fee${n ? `: ${n} approval${n === 1 ? " stays" : "s stay"} open` : ""}`);
  return { closed, left: [...left, ...stillUsable(work.item, now || clockOf())] };
}

// --- out -------------------------------------------------------------------

async function out(wallet: MoneyWallet, name: unknown, signal: AbortSignal): Promise<object> {
  const { of, address } = wallet;
  // With a key of their own, that only Touch ID gives.
  const wallets = (await listWallets()).filter((w) => !w.watchOnly && !w.keychainService && w.source !== "keychain-shared");
  const names = wallets.map((w) => w.name), to = wallets.find((w) => w.name === name);
  if (!to) throw new Refusal("bad_request", `${name === undefined ? "to which wallet?" : `${String(name)} is no wallet with a key of its own.`} There ${names.length === 1 ? "is" : "are"} ${names.join(", ") || "none"}`, { wallets: names });
  const networks = [...new Set([...Object.keys(moneyNetworks()).map(Number), ...BUNDLED_CHAINS.map((c) => c.id).filter((id) => networkKind(id) === "real")])];
  const { holdings, whole } = await statusOf(await state(wallet, Object.keys(moneyNetworks()).map(Number)));
  const all = whole ? ` (${dollars(holdings.reduce((sum, h) => sum + (h.cents ?? 0), 0))})` : "";
  const from = await oneOf(of);
  const key = await his(() => ownKey(to.name, `send everything ${from ? `in the agents' wallet "${from}"` : "of the agents"}${all} to ${to.name}, ${fmtAddr(to.address, 4)}`, signal));
  // The key itself says where it goes, and that he can use it there.
  const hex = (key.startsWith("0x") ? key : `0x${key}`) as Hex, payee = isHex(hex) && hex.length === 66 ? privateKeyToAddress(hex) : undefined;
  if (payee?.toLowerCase() !== to.address.toLowerCase()) throw new Refusal("bad_request", `the key of ${to.name} is not the one of its address: nothing was sent`);

  return inLine(of, async () => {
    signal.throwIfAborted();
    needLock();
    forgetIndex();
    const log = await moneyLog(of), now = await state(wallet, networks);
    // Off first, so that nothing else goes on meanwhile.
    const gone = isLost(now), work: Work = { wallet, signal, item: switchOff(gone ? await recovered(now, log, false) : now.item as Item, now.now) };
    await writeItem(of, work.item, gone);
    const { left: open } = await closeAll(work), moved: Moved[] = [], rest: Rest = { unsent: [], unseen: [], notes: [] }, unlisted: string[] = [];
    for (const chainId of networks) {
      if (now.silent.has(chainId)) { rest[moneyNetwork(chainId) ? "unsent" : "unseen"].push(`${nameOf(chainId)} did not answer: nothing was looked for there`); continue; }
      const { tokens, whole } = await tokensOf(chainId, address, log);
      if (!whole) unlisted.push(nameOf(chainId));
      await outOf(work, now.looks.find((l) => l.chainId === chainId)!, payee, tokens, moved, rest);
    }
    const { unsent, unseen, notes } = rest, left = [...unsent, ...open, ...unseen, ...notes];
    if (unlisted.length) left.push(`kura cannot list every token on ${unlisted.join(", ")}: look at ${address} in an explorer`);
    const added = listHotChains().filter(({ id }) => networkKind(id) === "real" && !networks.includes(id)).map(({ name }) => name);
    if (added.length) left.push(`kura did not look on the networks you added: ${added.join(", ")}`);
    for (const [into, { cents, ts }] of putInto(log)) left.push(`${dollars(cents)} went into ${fmtAddr(into, 4)} on ${day(Date.parse(ts) / 1000, clockOf())}`);
    // Nothing to send is only what everybody was asked for.
    return { moved, left, unsent: moved.length ? unsent : [...unsent, ...unseen] };
  });
}

// What is there and did not go, or is money of which nobody says whether it is
// there; other things of which nobody says it; and what is good to know.
interface Rest { unsent: string[]; unseen: string[]; notes: string[] }
async function outOf(work: Work, { chainId, urls }: Look, payee: Address, tokens: Address[], moved: Moved[], { unsent, unseen, notes }: Rest): Promise<void> {
  const { wallet } = work, { address } = wallet, on = nameOf(chainId);
  let there = false;
  const each = async (money: boolean, what: () => string, act: () => Promise<void>) => {
    there = money;
    try { await act(); } catch (err) {
      if (work.signal.aborted) throw err;
      (there ? unsent : refusalFor(err, on).reason === "unreachable" ? unseen : notes).push(`${what()} on ${on}: ${plainWords(err)}`);
    }
  };
  for (const token of tokens) {
    let what = `the token ${fmtAddr(token, 4)}`;
    await each(!!moneyToken(chainId, token), () => what, async () => {
      const client = reader(urls), has = await balanceOf(urls, token, address);
      if (!has) return;
      there = true;
      const [decimals, symbol] = await Promise.all([
        client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }).catch(() => undefined),
        client.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }).then((name) => quoted(shortName(name, 24))).catch(() => "").then((name) => name || fmtAddr(token, 4)),
      ]);
      if (decimals === undefined) return void notes.push(`${has} NFT of ${fmtAddr(token, 4)} on ${on}`);
      what = `${fmtCompact(String(has), decimals, 8)} ${symbol}`;
      const turn = await turnOn(work, chainId), { seen } = turn, raw = await balanceOf(seen.urls, token, address);
      if (!raw) return;
      const amount = fmtCompact(String(raw), decimals, 8);
      what = `${amount} ${symbol}`;
      const data = encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [payee, raw] });
      const done = await send(work, turn, { to: token, data, value: 0n }, `Send ${what} to the user`, true);
      if (!done.unclear && (await balanceOf(seen.urls, token, address)) >= raw) throw new Refusal("would_fail", "it did not move");
      moved.push({ chainId, symbol, amount, ...done });
    });
  }
  let what = coinOf(chainId);
  await each(!!moneyNetwork(chainId), () => what, async () => {
    const before = await balanceOf(urls, COIN, address), say = (wei: bigint) => { what = `${fmtCompact(String(wei), 18, 8)} ${coinOf(chainId)}`; };
    if (!before) return;
    there = true;
    say(before);
    const turn = await turnOn(work, chainId), { seen } = turn, has = await balanceOf(seen.urls, COIN, address);
    if (!has) return;
    say(has);
    const tx = await filled({ to: payee, data: "0x", value: 0n }, seen, address, turn.replaces, offerOf(work.item, chainId));
    const fee = moneyNetwork(chainId) ? await feeOf(tx, aroundOf(work.item, seen, wallet, true)) : tx.gas * tx.maxFeePerGas;
    if (has <= fee) return void notes.push(`${what} on ${on}: it is less than the fee`);
    const amount = fmtCompact(String(has - fee), 18, 8), { gas, maxFeePerGas, maxPriorityFeePerGas } = tx;
    const done = await send(work, turn, { to: payee, data: "0x", value: has - fee, gas, maxFeePerGas, maxPriorityFeePerGas }, `Send ${amount} ${coinOf(chainId)} to the user`, true);
    moved.push({ chainId, symbol: coinOf(chainId), amount, ...done });
  });
}

// What went into contracts that gave nothing with a price back.
function putInto(log: AgentsEntry[]): Map<Address, { cents: number; ts: string }> {
  const all = new Map<Address, { cents: number; ts: string }>();
  for (const { into, gone = 0, ts } of lastOnes(log)) if (into) all.set(into, { cents: (all.get(into)?.cents ?? 0) + Math.round(gone * 100), ts });
  return all;
}
