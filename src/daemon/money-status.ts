import { erc20Abi } from "viem";
import { fmtAddr } from "../cli/format.ts";
import { readAgentsLog, type AgentsEntry } from "../core/agents.ts";
import { errorWords } from "../core/error-words.ts";
import { fmtCompact } from "../core/format-amount.ts";
import { readItem } from "../core/money/item.ts";
import { DAY, left, lostLately, nextFree, stillUsable, takenLately, used, waiting } from "../core/money/ledger.ts";
import { lockHeld, OTHER_DAEMON } from "../core/money/lock.ts";
import { moneyNetworks, moneyToken } from "../core/money/networks.ts";
import { ankrOf, centsUp, COIN, MOST_TOKENS, priceOf, reader, same, tokenOf, worth, type Around } from "../core/money/price.ts";
import { noWallet } from "../core/money/key.ts";
import { place } from "../core/money/programs.ts";
import { FIRST, purse, withName, type MoneyWallet, type Purse } from "../core/money/purse.ts";
import type { Item, MoneyStatus, Rule } from "../core/money/types.ts";
import { withTimeout } from "../core/promise.ts";
import { ankrAdvanced } from "../core/providers.ts";
import type { Address } from "../core/types.ts";
import { unsureWords, type Look } from "./money-chain.ts";
import { isLost, recovered } from "./money-lost.ts";
import { aroundOf, everyMoney, everyPurse, keptAside, offline, state, theMoney, turnedOff, type State } from "./money.ts";

const words = (err: unknown) => errorWords(err);

// Why there can be no money wallet here at all.
const nowhere = (): string | undefined => { try { place(); return undefined; } catch (err) { return words(err); } };

const countOf = ({ item, now }: State) => { const { day, all } = typeof item === "string" ? { day: 0, all: 0 } : used(item, now); return { day, all: typeof item !== "string" && item.totalled ? all : 0 }; };
const roomOf = ({ item, now, off }: State): number | undefined => {
  const room = typeof item === "string" || off ? 0 : left(item, now);
  return room === Infinity ? undefined : Math.max(0, room);
};
const freeOf = ({ item, now }: State) => (typeof item === "string" ? undefined : nextFree(item, now)?.at);

// --- GET /agents -----------------------------------------------------------

export interface RealNetworks {
  on: boolean;
  rule: "off" | "total" | "daily" | "total+daily" | "none";
  address?: Address;
  // The daily one.
  limitUsd?: number;
  totalUsd?: number;
  usedUsd: number;
  leftUsd?: number;
  freeAt?: string;
  until?: string;
  networks: number[];
  error?: string;
}

const iso = (at: number | undefined) => (at === undefined ? undefined : new Date(at * 1000).toISOString());
const kindOf = ({ rule, daily, total }: Rule): RealNetworks["rule"] => (rule !== "limit" ? rule : daily && total ? "total+daily" : daily ? "daily" : "total");

// Programs ask this before anything else, also for test networks. So it waits
// only a moment for the network, and then says what is written down.
const SOON_MS = 1_000;

// Of the first one, and of each there is.
export async function everyRealNetworks(): Promise<{ realNetworks: RealNetworks; wallets: (RealNetworks & { name: string })[] }> {
  const [first, ...others] = await Promise.all([purse(FIRST), ...everyPurse().filter((it) => it.name !== FIRST)].map(async (of) => ({ name: of.name, ...(await realNetworks(of)) })));
  const { name: _, silent: __, ...realNetworks_ } = first!;
  return { realNetworks: realNetworks_, wallets: [first!, ...others].filter((it) => it.address || it.silent).map(({ silent: _, ...it }) => it) };
}

async function realNetworks(of: Purse): Promise<RealNetworks & { silent?: true }> {
  const none = { on: false, rule: "off" as const, usedUsd: 0, networks: [] };
  try {
    const wallet = await withTimeout(theMoney(of), SOON_MS, "the Keychain does not answer in time");
    if (!wallet) return { ...none, error: nowhere() };
    const { address } = wallet, set = await readItem(of), on = typeof set === "string" ? [] : set.on;
    const now = await withTimeout(state(wallet, on), SOON_MS).catch(() => state(wallet, on, { quick: true }));
    void keptAside(now);
    const { item, off, silent } = now, { day, all } = countOf(now);
    if (typeof item === "string" || off || !lockHeld()) {
      const why = typeof item === "string" || item.rule !== "off" ? off?.words : undefined;
      return { ...none, address, usedUsd: day / 100, error: lockHeld() ? why && withName(why, of) : OTHER_DAEMON };
    }
    const room = roomOf(now);
    return {
      on: true, rule: kindOf(item), address,
      limitUsd: item.daily && item.daily / 100, totalUsd: item.total && item.total / 100,
      usedUsd: (item.rule === "limit" && !item.daily ? all : day) / 100, leftUsd: room === undefined ? undefined : room / 100,
      freeAt: iso(freeOf(now)), until: iso(item.until), networks: item.on, error: [...silent.values()][0]?.message,
    };
  } catch (err) {
    return { ...none, error: words(err), silent: true };
  }
}

// --- what is in it ---------------------------------------------------------

// Which tokens it has beside the money: those that came in or were allowed, from
// the log, and what an index knows, which is asked twice an hour at most.
const INDEX_MS = 30 * 60_000;
const index = new Map<string, { at: number; tokens: Promise<Address[] | undefined> }>();
// Undefined when nobody could be asked, or did not answer.
async function indexed(chainId: number, address: Address): Promise<Address[] | undefined> {
  const known = index.get(`${chainId} ${address}`);
  if (known && Date.now() - known.at < INDEX_MS) return known.tokens;
  const ankr = await ankrOf(chainId);
  if (!ankr) return undefined;
  const tokens = ankrAdvanced<{ assets?: { contractAddress?: Address }[] }>("ankr_getAccountBalance", { walletAddress: address, blockchain: [ankr.chain], onlyWhitelisted: true }, undefined, ankr.key)
    .then(({ assets = [] }) => assets.flatMap((a) => a.contractAddress ?? []), () => { index.delete(`${chainId} ${address}`); return undefined; });
  index.set(`${chainId} ${address}`, { at: Date.now(), tokens });
  return tokens;
}
export const forgetIndex = (): void => index.clear();

// Of one wallet.
export const moneyLog = async ({ tag }: Purse): Promise<AgentsEntry[]> => (await readAgentsLog()).filter((e) => e.wallet === tag && e.did !== "made");

// Of a transaction that another one with its number took the place of, only the other one counts.
export const lastOnes = (log: AgentsEntry[]): AgentsEntry[] => [...new Map(log.map((e, i) => [e.did === "sent" && e.nonce !== undefined ? `${e.chainId} ${e.nonce}` : `# ${i}`, e])).values()];

// What somebody sends to the wrong network most likely: the dollars and the coin
// as a token. They are asked for by address, whatever an index knows.
const LIKELY: Record<number, Address[]> = {
  1: ["0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", "0xdAC17F958D2ee523a2206206994597C13D831ec7", "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"],
  8453: ["0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2"],
  42161: ["0xaf88d065e77c8cC2239327C5EDb3A432268e5831", "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1"],
  56: ["0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", "0x55d398326f99059fF775485246999027B3197955", "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c"],
  143: ["0x754704Bc059F8C67012fEd69BC8A327a5aafb603", "0x3bd359C1119dA7Da1D913D1C4D2B7c461115433A"],
};

// `whole`: an index was asked too, and nothing was left out.
export async function tokensOf(chainId: number, address: Address, log: AgentsEntry[]): Promise<{ tokens: Address[]; whole: boolean }> {
  const network = moneyNetworks()[chainId], mine = log.filter((e) => e.chainId === chainId), found = await indexed(chainId, address);
  const others = [...(LIKELY[chainId] ?? []), ...mine.flatMap((e) => [...(e.got ?? []), ...(e.allowed ? [e.allowed[0]] : [])]).reverse(), ...(found ?? [])];
  const seen = new Set<string>([COIN]), all = [...(network ? [...Object.keys(network.tokens), network.wrapped] : []), ...others] as Address[];
  const each = all.filter((it) => { const known = seen.has(it.toLowerCase()); seen.add(it.toLowerCase()); return !known; });
  return { tokens: each.slice(0, MOST_TOKENS), whole: !!found && each.length <= MOST_TOKENS };
}

export const balanceOf = (urls: string[], token: Address, address: Address): Promise<bigint> =>
  same(token, COIN) ? reader(urls).getBalance({ address }) : reader(urls).readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [address] });

const amount = (raw: bigint, decimals: number) => fmtCompact(String(raw), decimals, 8);

// Of money that nobody could read there is no 0: `no` hears it.
async function holdingsOn(around: Around, tokens: Address[], no: (err: unknown) => void): Promise<MoneyStatus["holdings"]> {
  const found = await Promise.all([COIN, ...tokens].map(async (address): Promise<MoneyStatus["holdings"]> => {
    const raw = await balanceOf(around.urls, address, around.wallet).catch((err) => { if (same(address, COIN) || moneyToken(around.chainId, address)) no(err); return undefined; });
    if (raw === undefined || (!raw && !same(address, COIN))) return [];
    const token = await tokenOf(around, address).catch(() => null);
    if (token === null) return [];
    if (!token) return [{ chainId: around.chainId, symbol: `NFT ${fmtAddr(address, 4)}`, amount: String(raw), money: false }];
    const price = await priceOf(around, address).catch(() => null);
    return [{ chainId: around.chainId, symbol: token.symbol, amount: amount(raw, token.decimals), ...(price && { cents: centsUp(worth(raw, token.decimals, price.high, true)) }), money: token.money }];
  }));
  return found.flat();
}

// --- GET /agents/money -----------------------------------------------------

// `quick`: asks no network, and says what is written down.
const NOTHING = { exists: false, rule: { rule: "off", on: [] } as Rule, usedDay: 0, usedAll: 0, gone: 0, into: 0, holdings: [], open: [], usable: [] };
// For a name that none can have.
export const noStatus = (error: string): MoneyStatus => ({ ...NOTHING, name: "", names: [], error });

export async function moneyStatus(of: Purse, quick = false): Promise<MoneyStatus> {
  // The one that is meant gets its time, also when nothing here speaks of it. The
  // others hold it up only for a moment, and with `quick` not at all.
  let wallet: MoneyWallet | null = null, bad: unknown;
  const [{ wallets, silent }] = await Promise.all([everyMoney(quick ? 0 : SOON_MS), theMoney(of).then((it) => { wallet = it; }, (err) => { bad = err; })]);
  const there = [...wallets, ...silent].map((it) => it.of), names = everyPurse().filter((it) => (it === of ? wallet || bad : there.includes(it))).map(({ name }) => name);
  const none: MoneyStatus = { ...NOTHING, name: of.name, names };
  if (bad) return { ...none, error: words(bad) };
  if (!wallet) return { ...none, error: nowhere() ?? (of.name === FIRST && !names.length ? undefined : noWallet(of)) };
  const others = await Promise.all(wallets.filter((it) => it.of !== of).map(async (it) => {
    const { item, off } = await offline(it), { rule, daily, total, on, until }: Rule = typeof item === "string" || off ? { rule: "off", on: [] } : item;
    return { name: it.of.name, rule: { rule, daily, total, on, until }, open: typeof item === "string" ? 0 : item.open.filter(([kind, , token]) => kind === "a" || (kind === "s" && token)).reduce((sum, it) => sum + it[5], 0) };
  }));
  const now = await state(wallet, Object.keys(moneyNetworks()).map(Number), { quick, patient: true });
  if (!quick) await keptAside(now);
  return { ...(await statusOf(now)), names, ...(others.length && { others }) };
}

export async function statusOf(now: State): Promise<MoneyStatus> {
  const { wallet, looks, silent, off } = now, { of, address } = wallet, log = await moneyLog(of), lost = isLost(now), turned = turnedOff(of);
  // Without a count, what the log knows to be open.
  const item = lost ? await recovered(now, log, false) : (now.item as Item), problems = [...[...silent.values()].map(words), ...looks.filter((l) => l.unsure).map(unsureWords)];
  if (!lockHeld()) problems.unshift(OTHER_DAEMON);
  const around = (seen: Look): Around => aroundOf(item, seen, wallet, false);
  const known = looks.filter((l) => moneyNetworks()[l.chainId]);
  const unread = new Set<string>();
  const holdings = (await Promise.all(known.map(async (seen) => holdingsOn(around(seen), (await tokensOf(seen.chainId, address, log)).tokens, (err) => unread.add(`kura cannot see all that is in it: ${words(err)}`))))).flat();
  problems.push(...unread);
  const open = await Promise.all(item.open.filter(([kind, , token]) => kind === "a" || (kind === "s" && token)).map(async ([kind, chainId, token, spender, raw, cents, x]) => {
    const seen = known.find((l) => l.chainId === chainId), it = moneyToken(chainId, token) ?? (seen && (await tokenOf(around(seen), token as Address).catch(() => undefined)));
    return { chainId, symbol: it?.symbol ?? fmtAddr(token, 4), amount: it ? amount(BigInt(raw), it.decimals) : raw, spender: spender as Address, cents, ...(kind === "s" && { until: x }) };
  }));
  const today = lastOnes(log).filter((e) => e.did !== "refused" && Date.parse(e.ts) / 1000 > now.now - DAY), sum = (of: AgentsEntry[], what: "gone" | "fee") => Math.round(of.reduce((all, e) => all + (e[what] ?? 0), 0) * 100);
  const { rule, daily, total, on, until }: Rule = typeof now.item === "string" || turned ? { rule: "off", on: [] } : now.item;
  const { day, all } = countOf(now), room = rule !== "limit" ? undefined : roomOf(now);
  return {
    name: of.name, names: [of.name], exists: true, address,
    ...(off && (typeof now.item === "string" || rule !== "off") && { off: withName(off.words, of) }), ...(off?.reason === "stopped" && { stopped: true as const }), ...((lost || lostLately(item, now.now)) && { lost: true as const }),
    rule: { rule, daily, total, on, until }, usedDay: day, usedAll: all, left: room, freeAt: freeOf(now),
    gone: sum(today.filter((e) => !e.into), "gone") + sum(today, "fee") + takenLately(item, now.now), into: sum(today.filter((e) => e.into), "gone"),
    holdings, open, usable: stillUsable(item, now.now),
    ...(waiting(item).length && { waiting: waiting(item).length }),
    ...(known.length && !unread.size && holdings.every((h) => !h.money || h.amount === "0" || h.cents !== undefined) && { whole: true as const }), ...(problems.length && { error: problems.join("; ") }),
  };
}
