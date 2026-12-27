import type { Hex, TransactionReceipt } from "viem";
import { agentsWallet, logAgents, type AgentsEntry } from "../core/agents.ts";
import { networkKind } from "../core/chains.ts";
import { errorWords } from "../core/error-words.ts";
import { addressSecurity } from "../core/goplus.ts";
import { behind, lost, notAllowed, OVER, readItem, whyOff, writeItem } from "../core/money/item.ts";
import { lookalikeOf, namedIn, namedInTyped, ownAddresses, paidBefore, takesBack } from "../core/lookalike.ts";
import { moneyAccount, moneyAddress, noWallet } from "../core/money/key.ts";
import { count, left, onTheirWay, refusal, setRule, SLOT, switchOff, without } from "../core/money/ledger.ts";
import { lockHeld, OTHER_DAEMON } from "../core/money/lock.ts";
import { moneyNetwork, moneyNetworks, moneyToken } from "../core/money/networks.ts";
import { COIN, priceOf, type Around } from "../core/money/price.ts";
import { asksFor, readTx } from "../core/money/read.ts";
import { allPurses, FIRST, namesSeen, purse, type MoneyWallet, type Purse } from "../core/money/purse.ts";
import { readSignIn, readTyped } from "../core/money/sign.ts";
import { feeCents, trial } from "../core/money/trial.ts";
import type { Cost, Item, MoneyReason, MoneyTx, Rule } from "../core/money/types.ts";
import { shortName } from "../core/message.ts";
import { checkOrigin } from "../core/phishing.ts";
import { withTimeout } from "../core/promise.ts";
import { collectAddressFlags } from "../core/risk/index.ts";
import { signText, Unclear, type SignGuard } from "../core/signer.ts";
import { getContractLabel, isPermit2, quoted } from "../core/token-meta.ts";
import type { Address } from "../core/types.ts";
import { clockOf, counted, filled, look, nameOf, receiptAt, refreshed, sendOut, times, untouched, type Look, type Wanted } from "./money-chain.ts";
import { Refusal, refusalFor } from "./refusal.ts";

// The agents' wallet for real money: from a request to a signature. Everything
// that can leave is counted and written down before anything is signed.

// One thing after the other for a wallet, on all networks. Two wallets wait for
// each other nowhere: they share no key, no number and no count.
export function inLine<T>(of: Purse, act: () => Promise<T>): Promise<T> {
  of.inside++;
  const turn = of.line.then(act).finally(() => { of.inside--; });
  of.line = turn.catch(() => {});
  return turn;
}

export const turnedOff = ({ ahead }: Purse): boolean => [...ahead].some(({ rule }) => rule === "off");
const TURNED_OFF = "the user turned real networks off for agents";
let since = performance.now();

// Tests start a daemon anew. `running`: for how long it has been there, in ms.
export function forgetMoney(running = 0): void {
  for (const of of allPurses()) {
    of.ahead.clear();
    of.last.clear();
    of.quiet.clear();
  }
  lookAgain();
  since = performance.now() - running;
}

// Null without one, and where kura may have none.
export async function theMoney(of: Purse): Promise<MoneyWallet | null> {
  if (of.none) return null;
  const address = await moneyAddress(of).catch((err) => { if ((err as Refusal).reason === "real_networks_off") return null; throw err; });
  of.none = !address;
  return address && { of, address };
}
export const lookAgain = (): void => { for (const of of allPurses()) of.none = false; };

// Every purse that something here speaks of, the first one first and the others by
// name, and those that have a wallet. One whose key cannot be read is none of
// these: `silent` has it. `soon`: how long one may take, in ms.
export const everyPurse = (unread?: (err: unknown) => void): Purse[] => { try { return namesSeen(unread).sort((a, b) => Number(b === FIRST) - Number(a === FIRST) || (a < b ? -1 : 1)).map((name) => purse(name)); } catch { return []; } };
export async function everyMoney(soon?: number): Promise<{ wallets: MoneyWallet[]; silent: { of: Purse; why: unknown }[] }> {
  const silent: { of: Purse; why: unknown }[] = [];
  const all = await Promise.all(everyPurse().map((of) => (soon === undefined ? theMoney(of) : withTimeout(theMoney(of), soon, "the Keychain does not answer in time")).catch((why) => { silent.push({ of, why }); return null; })));
  return { wallets: all.filter((it) => !!it), silent };
}

export function needLock(): void {
  if (!lockHeld()) throw new Refusal("real_networks_off", OTHER_DAEMON);
}

// A stop is the end of every rule, so it is written down as off too. Counts from
// the moment it is seen, and waits for nobody who is in line. One whose key
// nobody needed yet signs nothing before it is needed, and is not waited for.
export async function noticeStop(): Promise<void> {
  const agents = await agentsWallet().catch(() => null);
  if (!agents || !lockHeld()) return;
  await Promise.all(allPurses().filter((it) => it.known).map(async (of) => {
    const seen = await readItem(of);
    if (typeof seen === "string" || seen.rule === "off" || (!agents.stopped && seen.stop === (agents.stoppedAt ?? ""))) return;
    const off: Rule = { rule: "off", on: [] }, busy = of.inside > 0;
    of.ahead.add(off);
    const written = inLine(of, async () => {
      const item = await readItem(of);
      if (typeof item !== "string" && item.setAt === seen.setAt && item.rule !== "off") await writeItem(of, switchOff(item, clockOf()));
    }).catch((err) => console.error(`[daemon] agents' money: ${errorWords(err)}`)).finally(() => of.ahead.delete(off));
    if (!busy) await written;
  }));
}

// --- how it is now ---------------------------------------------------------

export interface State {
  wallet: MoneyWallet;
  // With what the networks said by now, and as it was read.
  item: Item | "missing" | "unreadable";
  read: string;
  looks: Look[];
  // Networks that did not answer, and what is known of them.
  silent: Map<number, Refusal>;
  now: number;
  // `stoppedAt` of the agents' wallet, or "".
  stop: string;
  off?: { reason: MoneyReason; words: string };
}

// The least a network can count: what it said before, or kura signed since.
export const leastOf = (item: Item | string, chainId: number): number => (typeof item === "string" ? 0
  : Math.min(...item.open.filter(([kind, chain]) => kind === "t" && chain === chainId).map((it) => it[6]), item.next.find(([id]) => id === chainId)?.[1] ?? 0));

// Asks these networks and all on which something is open. Writes nothing.
// `quick`: asks none, and says that none answered in time. `patient`: gives an
// address that is a block behind some time.
export async function state(wallet: MoneyWallet, chains: number[] = [], { quick = false, patient = false } = {}): Promise<State> {
  const { of, address } = wallet, read = await readItem(of), agents = await agentsWallet().catch(() => null);
  let item = read;
  const ids = new Set([...chains, ...(typeof read === "string" ? [] : read.open.map((it) => it[1]))]);
  const silent = new Map<number, Refusal>();
  const looks = (await Promise.all([...ids].map((id) => (quick ? Promise.reject(new Refusal("unreachable", `${nameOf(id)} does not answer in time`)) : look(id, address, leastOf(read, id))).catch((err) => { silent.set(id, refusalFor(err, nameOf(id))); })))).filter((l) => !!l);
  for (const seen of looks) if (typeof item !== "string") item = await refreshed(item, seen, address, { patient });
  const newest = typeof item === "string" ? [] : item.slots.map(([slot]) => slot * SLOT);
  const now = looks.length ? Math.max(...looks.map((l) => l.now)) : newest.length ? Math.max(...newest) : clockOf();
  const stop = agents?.stoppedAt ?? "";
  return {
    wallet, item, read: JSON.stringify(read), looks, silent, now, stop,
    off: offNow(of, item, { address, agents: { stopped: agents?.stopped !== false, stoppedAt: stop }, block: now, mac: clockOf(), counts: looks.map((l) => [l.chainId, l.count]) }),
  };
}
const offNow = (of: Purse, ...facts: Parameters<typeof whyOff>): State["off"] => whyOff(...facts) ?? (turnedOff(of) ? { reason: "real_networks_off", words: TURNED_OFF } : undefined);

export const aroundOf = (item: Item, seen: Look, { address: wallet }: MoneyWallet, none = item.rule === "none"): Around => ({ chainId: seen.chainId, wallet, now: seen.now, urls: seen.urls, none });

// Writes down what the networks said: an item nobody could write is none to
// sign with.
export async function kept(of: Purse, item: Item, read: string): Promise<Item> {
  if (JSON.stringify(item) !== read) await writeItem(of, item);
  return item;
}

// The same for one who only looks. Whoever is in line does it himself.
export async function keptAside({ wallet: { of }, item, read }: State): Promise<void> {
  await noticeStop();
  if (of.inside || !lockHeld() || typeof item === "string") return;
  await inLine(of, async () => { if (JSON.stringify(await readItem(of)) === read) await kept(of, item, read); }).catch(() => {});
}

// --- which wallet answers --------------------------------------------------

// What the money wallet can be asked for.
export interface MoneyRequest {
  kind: string;
  chainId: number;
  agent: string;
  site?: string;
  // The address the page expects.
  named?: string;
  tx?: () => Wanted;
  typed?: unknown;
  message?: string;
}
export type MoneyLog = Partial<Pick<AgentsEntry, "wallet" | "usd" | "gone" | "fee" | "into" | "got" | "until" | "allowed" | "nonce" | "txHash" | "to">> & { what: string };
export interface MoneyAnswer { accounts?: Address[]; signature?: Hex; txHash?: Hex; reason?: "unclear"; error?: string; countedUsd?: number; leftUsd?: number; note?: string }

// The first one, when nobody named a wallet and it answers for this network. A
// transaction and typed data on a network that can be allowed are always for it,
// also when it says no; a connect and a text only while the rule counts.
export async function moneyAnswers({ kind, chainId }: Pick<MoneyRequest, "kind" | "chainId">): Promise<MoneyWallet | undefined> {
  if (!moneyNetwork(chainId)) return undefined;
  const wallet = await theMoney(purse(FIRST));
  if (!wallet || kind === "eth_sendTransaction" || kind === "eth_signTypedData_v4") return wallet ?? undefined;
  const item = await readItem(wallet.of);
  if (!lockHeld() || typeof item === "string" || item.rule === "off" || notAllowed(item, chainId)) return undefined;
  const { off, silent } = await state(wallet, [chainId]);
  if (off) return undefined;
  if (silent.has(chainId)) throw silent.get(chainId)!;
  return wallet;
}

// The one that was named, or a no: nothing else ever answers in its place.
export async function namedMoney(name: string, chainId: number): Promise<MoneyWallet> {
  // What nothing here speaks of costs the Keychain no question.
  const of = everyPurse().find((it) => it.name === name), wallet = of && (await theMoney(of));
  if (!wallet) throw new Refusal("no_such_wallet", noWallet({ name }));
  if (!moneyNetwork(chainId)) throw new Refusal(networkKind(chainId) === "real" ? "real_networks_off" : "bad_request", `the wallet "${name}" is for real money, on ${Object.values(moneyNetworks()).map((it) => it.name).join(" and ")} only, and this is for ${nameOf(chainId)}: leave the wallet out for the one of test networks`);
  return wallet;
}

// --- one request -----------------------------------------------------------

export async function moneyRequest(ask: MoneyRequest, wallet: MoneyWallet, about: MoneyLog, signal: AbortSignal): Promise<{ did: AgentsEntry["did"]; answer: MoneyAnswer }> {
  const { kind, chainId, named } = ask, name = nameOf(chainId), { of, address } = wallet;
  about.wallet = of.tag;
  const wanted = ask.tx?.();
  if (wanted) about.what = asksFor(chainId, wanted);
  else if (kind !== "connect") about.what = `Sign ${ask.typed === undefined ? "a message" : quoted(shortName(String((ask.typed as { primaryType?: unknown } | null)?.primaryType)))}`;
  needLock();
  const came = performance.now();
  await noticeStop();
  // Without the networks, so that a no is quick.
  await allowed(await offline(wallet), chainId);
  if (named && named.toLowerCase() !== address.toLowerCase()) {
    throw new Refusal("bad_request", `this asks for ${named}, and ${of.name === FIRST ? `on ${name} the agents' wallet` : `the agents' wallet "${of.name}"`} is ${address}: connect again`);
  }
  if (kind === "connect") return { did: "connected", answer: { accounts: [address] } };
  return inLine(of, async () => {
    signal.throwIfAborted();
    needLock();
    // Once more: it can have waited for long.
    await allowed(await offline(wallet), chainId);
    if ((of.quiet.get(chainId) ?? -Infinity) > came) throw new Refusal("unreachable", `${name} does not answer in time`);
    const now = await state(wallet, [chainId]), no = now.silent.get(chainId);
    if (no?.silent) of.quiet.set(chainId, performance.now());
    if (no && !now.off) throw no;
    const item = await kept(of, await allowed(now, chainId), now.read);
    const seen = now.looks.find((l) => l.chainId === chainId)!;
    const job: Job = { ask, wallet, about, signal, stop: now.stop, item, seen, came };
    return wanted ? transact(job, wanted) : sign(job);
  });
}

export async function offline({ of, address }: MoneyWallet): Promise<Pick<State, "item" | "off">> {
  const item = await readItem(of), agents = await agentsWallet().catch(() => null);
  return { item, off: offNow(of, item, { address, agents: { stopped: agents?.stopped !== false, stoppedAt: agents?.stoppedAt }, block: 0, mac: clockOf(), counts: [] }) };
}

async function allowed({ item, off }: Pick<State, "item" | "off">, chainId: number): Promise<Item> {
  if (off) throw new Refusal(off.reason, off.words);
  if (typeof item === "string") throw new Refusal("real_networks_off", lost(item));
  const no = notAllowed(item, chainId);
  if (no) throw new Refusal("real_networks_off", no);
  return item;
}

interface Job { ask: MoneyRequest; wallet: MoneyWallet; about: MoneyLog; signal: AbortSignal; stop: string; item: Item; seen: Look; came: number }

const usd = (cents: number) => cents / 100;
const leftUsd = (item: Item, now: number) => { const room = left(item, now); return room === Infinity ? {} : { leftUsd: usd(Math.max(0, room)) }; };

// Right before a signature: the caller is still there, and nobody stopped it or
// allowed less since. `before` is the count without this one.
const stillFine = ({ signal, stop, wallet: { of: { ahead }, address }, ask, seen }: Job, before: Item, cents: number, allows: number): SignGuard => ({
  signal,
  claim: async () => {
    signal.throwIfAborted();
    needLock();
    const agents = await agentsWallet();
    if (!agents || agents.stopped || (agents.stoppedAt ?? "") !== stop) throw new Refusal("stopped", "the user stopped the agents' wallet");
    if ([before, ...ahead].some(({ until }) => until !== undefined && clockOf() >= until)) throw new Refusal("real_networks_off", OVER);
    for (const rule of ahead) {
      if (rule.rule === "off") throw new Refusal("real_networks_off", TURNED_OFF);
      const then = setRule(before, rule, { address, stop, now: seen.now, counts: [] });
      const no = notAllowed(then, ask.chainId);
      if (no) throw new Refusal("real_networks_off", no);
      const more = refusal(then, seen.now, cents, allows);
      if (more) throw more;
    }
    return true;
  },
});

// Writes down what it costs, then signs. What was not signed after all is taken
// out again.
export async function writtenFirst<T>(of: Purse, before: Item, next: Item, act: (signed: () => void) => Promise<T>): Promise<T> {
  let signed = false;
  await writeItem(of, next);
  try {
    return await act(() => { signed = true; });
  } catch (err) {
    if (!signed) await writeItem(of, before).catch(() => {});
    throw err;
  }
}

async function sign(job: Job): Promise<{ did: "signed"; answer: MoneyAnswer }> {
  const { ask, wallet, about, item, seen } = job, { chainId } = ask, { of, address } = wallet;
  let cost: Cost, who: Address[] = [];
  if (ask.typed !== undefined) {
    const read = await readTyped(ask.typed, aroundOf(item, seen, wallet));
    [cost, who] = [read, read.who];
  } else cost = readSignIn(ask.message ?? "", { wallet: address, site: ask.site, on: item.on });
  const { cents, allows, until } = cost, [allow] = allows;
  about.what = cost.what;
  await lookalikes(chainId, [...who, ...(ask.typed === undefined ? [] : (namedInTyped(ask.typed) as Address[]))]);
  await lists(ask, who);
  const no = refusal(item, seen.now, cents, allows.length);
  if (no) throw no;
  const next = ask.typed === undefined ? item : count(item, chainId, cost, seen.now), guard = stillFine(job, item, cents, allows.length);
  // Whether it is used, and when, shows no transaction of this wallet.
  const paid = /WithAuthorization$/.test(String((ask.typed as { primaryType?: unknown } | undefined)?.primaryType));
  const made = async (signed: () => void): Promise<Hex> => {
    const account = await moneyAccount(of, address);
    await guard.claim();
    signed();
    return ask.typed === undefined ? signText(account, ask.message!) : account.signTypedData(ask.typed as never);
  };
  const signature = await (next === item ? made(() => {}) : writtenFirst(of, item, next, made));
  Object.assign(about, { usd: usd(cents), gone: paid ? usd(cents) : 0, to: paid ? who[0] : undefined, until, nonce: allow?.nonce, allowed: allow && [allow.token, allow.spender, String(allow.raw)] });
  return { did: "signed", answer: { signature, countedUsd: usd(cents), ...leftUsd(next, seen.now), note: cost.note } };
}

async function transact(job: Job, wanted: Wanted): Promise<{ did: "sent"; answer: MoneyAnswer }> {
  const { ask, wallet, about, signal, came } = job, { chainId } = ask;
  const { item, seen, replaces } = await myTurn(wallet, job.item, job.seen, { nonce: wanted.nonce, agent: ask.agent, signal, came });
  // Used without kura while this one waited.
  if (behind(item, [[chainId, seen.count]]).length) throw new Refusal("real_networks_off", "the wallet was used without kura just now: ask again");
  const around = aroundOf(item, seen, wallet);
  const tx = await filled(wanted, seen, wallet.address, replaces, offerOf(item, chainId));
  const read = await readTx(tx, around);
  about.what = read.what;
  // To take a permission back is always fine, whoever has it.
  const back = takesBack(tx.data, tx.value);
  if (!back) await lookalikes(chainId, [...read.who, ...(namedIn(tx.data) as Address[])]);
  const [tried, fee] = await Promise.all([trial(tx, read, around, { open: item.open, replaces }), feeCents(tx, around), lists(ask, back ? [] : read.who)]);
  about.what = tried.what;
  const cents = tried.cents + fee, [allow] = tried.allows, opens = tried.allows.filter((it) => it.until === undefined).length, no = refusal(item, seen.now, cents, opens);
  if (no) throw no;
  // Written down before it goes out, and again with what became of it.
  const noted = (txHash: Hex) => {
    Object.assign(about, { usd: usd(cents), txHash, nonce: tx.nonce, to: read.kind === "pays" ? read.who[0] : undefined, gone: usd(tried.gone), into: tried.into, got: tried.got.length ? tried.got : undefined, until: allow?.until, allowed: allow && [allow.token, allow.spender, String(allow.raw)] });
    return logAgents({ site: ask.site, agent: ask.agent, chainId, ...about, did: "sent", reason: "unclear" });
  };
  const { hash, unclear, instead, item: next, now, receipt } = await sent(tx, { item, seen, replaces, cost: tried, fee, agent: ask.agent, wallet, noted, guard: stillFine({ ...job, seen }, item, cents, opens) })
    .catch((err) => { if (about.txHash) Object.assign(about, { gone: 0, into: undefined, got: undefined }); throw err; });
  Object.assign(about, { fee: receipt.fee, ...((receipt.failed || instead) && { gone: 0, into: undefined, got: undefined }), ...(instead && { nonce: undefined }) });
  const answer: MoneyAnswer = { txHash: hash, countedUsd: usd(cents), ...leftUsd(next, now), note: receipt.failed ? `it failed on ${nameOf(chainId)}: only its fee is gone` : tried.note };
  return { did: "sent", answer: unclear ? { ...answer, reason: "unclear", error: unclear } : answer };
}

// --- a transaction ---------------------------------------------------------

// Kura's own, for the user.
export const OWN = "kura";

export const offerOf = (item: Item, chainId: number) => { const [, fee, tip] = item.offers?.find(([id]) => id === chainId) ?? []; return fee && tip ? { fee: BigInt(fee), tip: BigInt(tip) } : undefined; };

// Its number is the next one the network counts. While another one holds that,
// only a request that names it may take its place, or one of the user's that of
// an agent. After a while everybody may. `came`: all who wait behind the same
// one wait together. `replaces`: something with its number may still be on its
// way, also when no address shows it any more.
export async function myTurn(wallet: MoneyWallet, item: Item, seen: Look, { nonce, agent, signal, came = performance.now() }: { nonce?: number; agent: string; signal: AbortSignal; came?: number }): Promise<{ item: Item; seen: Look; replaces: boolean }> {
  const { of: { last }, address } = wallet, { chainId } = seen, name = nameOf(chainId), deadline = Math.max(came + times.counted, performance.now() + 4 * times.again);
  for (;;) {
    const was = last.get(chainId), recent = performance.now() - (was?.at ?? since) < times.onItsWay, free = !recent || (agent === OWN && was?.agent !== OWN);
    const there = onTheirWay(item, chainId, seen.count).length > 0, waits = seen.pending > seen.count || (recent && there), turn = { item, seen, replaces: waits || there };
    // An address that is behind counts fewer than kura knows of.
    const behind = recent && seen.count < leastOf(item, chainId);
    if (nonce !== undefined && !behind) {
      if (nonce !== seen.count) throw new Refusal("would_fail", `the next number of the agents' wallet on ${name} is ${seen.count}, not ${nonce}`);
      if (waits && !free && was?.nonce === nonce && was.agent !== agent) throw new Refusal("would_fail", `number ${nonce} on ${name} is a transaction of the agent ${was.agent}: ask again without a number in ${SOON}`);
      return turn;
    }
    if (!behind && (!waits || free)) return turn;
    if (performance.now() >= deadline) throw new Refusal("would_fail", `the transaction before this one is still on its way (number ${seen.count}): ${agent === OWN ? `do it again in ${SOON}` : `ask again in ${SOON}, then this one takes its place${was?.agent === agent ? `, or right away with nonce ${seen.count}` : ""}`}`);
    await Bun.sleep(times.again);
    signal.throwIfAborted();
    seen = await look(chainId, address, leastOf(item, chainId)).catch(() => seen);
    item = await refreshed(item, seen, address);
  }
}

const SOON = "two minutes";

// `after`: the network once it had counted it. `instead`: another one with its
// number went into a block, as far as anybody knows.
export interface Sent { hash: Hex; unclear?: string; instead?: true; item: Item; now: number; after?: Look; receipt: { failed?: boolean; fee?: number } }

// Counts it, signs it, and waits until the network has counted it too. `noted`
// hears its hash before it goes out.
export async function sent(tx: MoneyTx, { item, seen, replaces, cost, fee, agent, wallet, noted, guard }: { item: Item; seen: Look; replaces: boolean; cost: Cost; fee: number; agent: string; wallet: MoneyWallet; noted: (hash: Hex) => Promise<void>; guard: SignGuard }): Promise<Sent> {
  const { of, address } = wallet, { last } = of, { chainId, nonce } = tx, name = nameOf(chainId), before = last.get(chainId), alone = !replaces && !onTheirWay(item, chainId, nonce).length;
  const offers: Item["offers"] = [...(item.offers ?? []).filter(([id]) => id !== chainId), [chainId, String(tx.maxFeePerGas), String(tx.maxPriorityFeePerGas)]];
  let next: Item = { ...count(item, chainId, cost, seen.now, { nonce, fee }), offers }, hash: Hex | undefined, unclear: string | undefined, note: Promise<void> | undefined;
  await writtenFirst(of, item, next, async (signed) => {
    try {
      hash = await sendOut(tx, wallet, seen, guard, (it) => {
        signed();
        hash = it;
        last.set(chainId, { nonce, at: performance.now(), agent });
        note = noted(it).catch((err) => console.error(`[daemon] agents' log: ${errorWords(err)}`));
      });
    } catch (err) {
      if (!(err instanceof Unclear)) {
        const no = refusalFor(err, name);
        if (!hash) throw no;
        // Nobody took it, so its number waits for nothing but the one before it. It stays counted.
        last.set(chainId, replaces && before ? before : { nonce, at: -Infinity, agent });
        await note;
        throw new Refusal(no.reason, `${no.message}. It was signed, so it stays counted`, { ...no.more, countedUsd: usd(cost.cents + fee), ...leftUsd(next, seen.now) });
      }
      unclear = `${name} did not confirm that it took this transaction: look the hash up, do not send it again`;
    }
  });
  await note;
  const counts = await counted(seen, address, nonce);
  if (!counts) return { hash: hash!, unclear: unclear ?? `${name} did not put this transaction into a block yet: look the hash up, do not send it again`, item: next, now: seen.now, receipt: {} };
  // As of a block that has it, for which an address that is behind gets some time.
  const after: Look = { ...counts, common: counts.block }, found = await receiptAt(after, hash!, !alone), instead = !found && !alone;
  const then = await refreshed(instead ? next : await replacedBy(cost, next, after, { address, nonce, hash: hash! }), after, address, { patient: true });
  // It went out. That this could not be written shows at the next request.
  await writeItem(of, then).then(() => { next = then; }, (err) => console.error(`[daemon] agents' money: ${errorWords(err)}`));
  if (instead) return { hash: hash!, unclear: `another transaction with number ${nonce} went into a block on ${name} instead of this one: look the hash up before you send it again`, instead, item: next, now: after.now, after, receipt: {} };
  return { hash: hash!, item: next, now: after.now, after, receipt: found ? await receiptOf(found, after, address) : {} };
}

// An approval that nobody used holds nothing any more once another one for the
// same spender took its place.
async function replacedBy({ allows }: Cost, item: Item, seen: Look, { address, nonce, hash }: { address: Address; nonce: number; hash: Hex }): Promise<Item> {
  const [allow] = allows;
  if (!allow || allow.until !== undefined || allow.added) return item;
  const before = item.open.filter(([kind, chain, token, spender, , , x]) => kind === "a" && chain === seen.chainId && x !== nonce && `${token} ${spender}`.toLowerCase() === `${allow.token} ${allow.spender}`.toLowerCase());
  const raw = before.reduce((sum, it) => sum + BigInt(it[4]), 0n);
  return before.length && (await untouched(seen, address, allow.token, allow.spender, raw, hash)) ? { ...item, open: without(item.open, before) } : item;
}

// Whether it failed, and what the fee really was, in dollars.
async function receiptOf({ status, gasUsed, effectiveGasPrice, ...rest }: TransactionReceipt, { urls, chainId, now }: Look, wallet: Address): Promise<Sent["receipt"]> {
  const failed = status === "reverted";
  try {
    const wei = gasUsed * effectiveGasPrice + BigInt((rest as { l1Fee?: Hex }).l1Fee ?? 0);
    const price = moneyNetwork(chainId) ? await priceOf({ chainId, wallet, now, urls }, COIN) : null;
    return { failed, ...(price && { fee: Number(((Number(wei) / 1e18) * price.high).toFixed(4)) }) };
  } catch {
    return { failed };
  }
}

// --- lists of bad sites and addresses --------------------------------------

const LISTS_MS = 1_500;
const danger = (id: string, message: string) => new Refusal("danger", message, { findings: [{ level: "danger", id, message }] });

// Before anything else, and without asking anybody. Whose the other address is
// stays between the user and kura.
async function lookalikes(chainId: number, who: Address[]): Promise<void> {
  const [own, paid] = await Promise.all([ownAddresses(), paidBefore(chainId)]), like = who.find((it) => lookalikeOf(it, own, paid));
  if (like) throw danger("lookalike", `${like} starts and ends like an address the user knows, and is another one: ask the user for the right one`);
}

// No answer does not stop it: the limit holds. That is also why a contract kura
// knows by name needs no list: the large ones stand on some for what others did through them.
async function lists({ site, chainId }: MoneyRequest, who: Address[]): Promise<void> {
  const soon = <T>(asked: Promise<T>): Promise<T | undefined> => withTimeout(asked, LISTS_MS).catch(() => undefined);
  const unknown = [...new Set(who.map((it) => it.toLowerCase() as Address))].filter((it) => !moneyToken(chainId, it) && !isPermit2(it) && !getContractLabel(chainId, it)).slice(0, 8);
  const [verdict, ...known] = await Promise.all([
    site ? soon(checkOrigin(new URL(site).hostname)) : undefined,
    ...unknown.map(async (address) => ({ address, flags: collectAddressFlags((await soon(addressSecurity(address, chainId))) ?? null) })),
  ]);
  if (verdict === "blocked") throw danger("phishing-blocked", `${new URL(site!).host} is on a list of sites that steal`);
  const bad = known.find((it) => it.flags.length);
  if (bad) throw danger("address-flagged", `${bad.address} is on a list of bad addresses: ${bad.flags.join(", ")}`);
}
