// Which tokens a wallet has, and how much of each. An index (Ankr) knows which:
// it is asked seldom, since each question costs credit. How much is read from
// the token contracts themselves, which costs nothing and is always current.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { erc20Abi } from "viem";
import { ensureKuraHome } from "./config.ts";
import { PATH_TOKENS } from "./paths.ts";
import { getClient } from "./rpc.ts";
import type { Address, PortfolioToken } from "./types.ts";

const MULTICALL = "0xcA11bde05977b3631167028862bE2a173976CA11";
// Prices come with the list, so it is also how old a price can be.
export const LIST_TTL_MS = 30 * 60_000;
// After something changed the index can need a while to see it.
const SETTLE_MS = 2 * 60_000;
const AGAIN_MS = 20_000;
// An index that does not answer, or has no credit left.
const SILENT_MS = 10 * 60_000;
const MOST = 200;

type Token = Pick<PortfolioToken, "symbol" | "decimals"> & { token: Address };
// A wallet at one moment.
interface Look { coin: bigint; count: number; held: Map<string, bigint> }
interface List {
  tokens: Token[];
  // Asked, and answered.
  at: number;
  askedAt: number;
  // As it was when it last changed, and as it is.
  since?: Look;
  held: Map<string, bigint>;
  changedAt: number;
  seenAt: number;
  // What the index named last time.
  named?: Set<string>;
  asking?: Promise<void>;
}

const low = (address: string) => address.toLowerCase();
const lists = new Map<string, List>();
const keyOf = (chainId: number, address: Address) => `${chainId}:${low(address)}`;

type Stored = Record<string, Token[]>;
async function fromDisk(): Promise<Stored> {
  try {
    return existsSync(PATH_TOKENS) ? JSON.parse(await readFile(PATH_TOKENS, "utf8")) : {};
  } catch {
    return {};
  }
}

// One after the other, each on top of what is in the file by then.
let saving: Promise<void> = Promise.resolve();
function keep(key: string, tokens: Token[]): Promise<void> {
  saving = saving.then(async () => {
    const all = await fromDisk();
    if (JSON.stringify(all[key]) === JSON.stringify(tokens)) return;
    await ensureKuraHome();
    await mkdir(dirname(PATH_TOKENS), { recursive: true });
    const tmp = `${PATH_TOKENS}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify({ ...all, [key]: tokens }), { mode: 0o600 });
    await rename(tmp, PATH_TOKENS);
  }).catch(() => {});
  return saving;
}

async function listOf(key: string): Promise<List> {
  const known = lists.get(key);
  if (known) return known;
  const list: List = { tokens: (await fromDisk())[key] ?? [], at: 0, askedAt: 0, held: new Map(), changedAt: 0, seenAt: 0 };
  // Somebody else may have made it in the meantime.
  if (!lists.has(key)) lists.set(key, list);
  return lists.get(key)!;
}

// A read that failed is left out: it is not a balance of zero.
async function amounts(chainId: number, address: Address, tokens: Token[]): Promise<Map<string, bigint>> {
  if (!tokens.length) return new Map();
  const client = await getClient(chainId);
  const read = await client.multicall({
    contracts: tokens.map(({ token }) => ({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [address] }) as const),
    multicallAddress: MULTICALL,
    allowFailure: true,
  });
  return new Map(tokens.flatMap(({ token }, i) => (read[i]!.status === "success" ? [[low(token), read[i]!.result as bigint] as const] : [])));
}

// Some tokens grow a little with every block. That is no change of the wallet.
function moved(before: bigint | undefined, after: bigint | undefined): boolean {
  if (before === undefined || after === undefined || before === after) return false;
  if (!before || !after) return true;
  const by = after > before ? after - before : before - after;
  return by * 1_000n > before;
}

// Reads the wallet and notes when it changed: a transaction of its own, coin or
// a known token that came or went.
async function look(chainId: number, address: Address, list: List): Promise<void> {
  const client = await getClient(chainId);
  const [coin, count, held] = await Promise.all([
    client.getBalance({ address }),
    client.getTransactionCount({ address }),
    amounts(chainId, address, list.tokens),
  ]);
  const { since } = list;
  // A node that is behind counts fewer: that is old, not new.
  if (since && count < since.count) return;
  for (const [token, amount] of held) list.held.set(token, amount);
  if (!since) {
    list.since = { coin, count, held };
    list.seenAt = Date.now();
    return;
  }
  if (coin !== since.coin || count !== since.count || [...held].some(([token, amount]) => moved(since.held.get(token), amount))) {
    list.changedAt = Date.now();
    list.since = { coin, count, held };
  } else {
    for (const [token, amount] of held) if (!since.held.has(token)) since.held.set(token, amount);
  }
}

// When the wallet last changed as far as kura saw. The first look counts as one:
// nobody knows what happened right before it.
export async function lastChange(chainId: number, address: Address): Promise<number> {
  const list = await listOf(keyOf(chainId, address));
  await look(chainId, address, list);
  return list.changedAt || list.seenAt;
}

async function ask(key: string, list: List, index: () => Promise<PortfolioToken[]>): Promise<void> {
  list.askedAt = Date.now();
  const found = (await index()).filter((t): t is PortfolioToken & { token: Address } => t.token !== "native");
  const names = new Set(found.map((t) => low(t.token)));
  const known = new Set([...list.tokens.map((t) => low(t.token)), ...(list.named ?? [])]);
  const added = found.some((t) => !known.has(low(t.token)));
  // In the order of the index, then those it does not name now, and last those
  // he has none of any more.
  const others = list.tokens.filter((t) => !names.has(low(t.token)));
  const has = (t: Token) => !!list.held.get(low(t.token));
  list.tokens = [...found.map(({ token, symbol, decimals }) => ({ token, symbol, decimals })), ...others.filter(has), ...others.filter((t) => !has(t))].slice(0, MOST);
  // Until the contract itself is read.
  for (const t of found) if (!list.held.has(low(t.token))) list.held.set(low(t.token), BigInt(t.balance));
  // Something came that no look could see.
  if (added && list.at) list.changedAt = Date.now();
  list.at = Date.now();
  list.named = names;
  await keep(key, list.tokens);
}

export async function holdings(
  chainId: number,
  address: Address,
  index: () => Promise<PortfolioToken[]>,
  { fresh = false } = {},
): Promise<PortfolioToken[]> {
  const key = keyOf(chainId, address);
  const list = await listOf(key);
  await look(chainId, address, list);
  const now = Date.now();
  const settling = now - list.changedAt < SETTLE_MS && now - list.askedAt > AGAIN_MS;
  const silent = !list.asking && list.askedAt > list.at && now - list.askedAt < SILENT_MS;
  if (list.asking || fresh || (!silent && (settling || now - list.at > LIST_TTL_MS))) {
    list.asking ??= ask(key, list, index).finally(() => { list.asking = undefined; });
    try {
      await list.asking;
      await look(chainId, address, list);
    } catch (err) {
      if (!list.tokens.length) throw err;
    }
  } else if (silent && !list.at && !list.tokens.length) {
    throw new Error("nobody says which tokens there are");
  }
  return list.tokens.filter((t) => list.held.get(low(t.token))).map((t) => ({ ...t, balance: list.held.get(low(t.token))!.toString() }));
}
