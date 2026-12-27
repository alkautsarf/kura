import { AbiDecodingDataSizeTooSmallError, BaseError, ContractFunctionRevertedError, ContractFunctionZeroDataError, createPublicClient, erc20Abi, fallback, http, parseAbi, type PublicClient } from "viem";
import { getKnownChain } from "../chains.ts";
import { errorWords } from "../error-words.ts";
import { fmtCompact } from "../format-amount.ts";
import { shortName } from "../message.ts";
import { ankrKeyOf, SVC_ANKR_RPC } from "../keychain.ts";
import { ankrAdvanced, getRpcSettings, refreshRpcSettings } from "../providers.ts";
import { LOCAL_PATIENCE } from "../rpc.ts";
import { quoted } from "../token-meta.ts";
import type { Address } from "../types.ts";
import { moneyNetwork, moneyToken, type MoneyNetwork } from "./networks.ts";
import { entry } from "./programs.ts";
import { MoneyRefusal } from "./types.ts";

// What a request is read and counted with, besides itself.
export interface Around {
  chainId: number;
  wallet: Address;
  // The time of the newest block, in seconds.
  now: number;
  // The addresses of the network, in the order they are asked.
  urls: string[];
  // The rule is "none": a token without a price counts as nothing, whoever is silent.
  none?: boolean;
}

export function networkOf(chainId: number): MoneyNetwork {
  const network = moneyNetwork(chainId);
  if (!network) throw new MoneyRefusal("real_networks_off", `kura signs with real money only on networks it knows well, and ${chainId} is none of them`);
  return network;
}

// A node on this machine that copies a network fetches what it needs on first use.
export const through = (url: string, timeout: number) => http(url, url.startsWith("http://127.0.0.1:") ? LOCAL_PATIENCE : { timeout, retryCount: 0 });

// The next address is asked when one does not answer. What a contract says is
// an answer.
export const reader = (urls: string[]): PublicClient =>
  createPublicClient({ transport: fallback(urls.map((url) => through(url, 4_000)), { retryCount: 1, retryDelay: 200 }) }) as PublicClient;

export async function answered<T>(around: Around, asked: Promise<T>): Promise<T> {
  return asked.catch((err) => {
    throw err instanceof MoneyRefusal ? err : new MoneyRefusal("unreachable", `${networkOf(around.chainId).name} does not answer: ${shortName(errorWords(err), 200)}`);
  });
}

// --- tokens ----------------------------------------------------------------

// How a network names its own coin where it has to be an address.
export const COIN: Address = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
export const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

// So many are looked through in one request.
export const MOST_TOKENS = 30;

export interface Token { address: Address; symbol: string; decimals: number; money: boolean }

const NO_ANSWER_OF_IT = [ContractFunctionRevertedError, ContractFunctionZeroDataError, AbiDecodingDataSizeTooSmallError];

// Undefined for what has no decimals: an NFT, or no token at all.
export async function tokenOf(around: Around, address: Address): Promise<Token | undefined> {
  if (same(address, COIN)) return { address: COIN, symbol: getKnownChain(around.chainId)?.symbol ?? "ETH", decimals: 18, money: true };
  const known = moneyToken(around.chainId, address);
  if (known) return { address, symbol: known.symbol, decimals: known.decimals, money: true };
  const client = reader(around.urls);
  const [decimals, symbol] = await Promise.all([
    answered(around, client.readContract({ address, abi: erc20Abi, functionName: "decimals" }).catch((err) => {
      if (err instanceof BaseError && err.walk((e) => NO_ANSWER_OF_IT.some((kind) => e instanceof kind))) return undefined;
      throw err;
    })),
    client.readContract({ address, abi: erc20Abi, functionName: "symbol" }).catch(() => ""),
  ]);
  // More than any real token has.
  if (decimals === undefined || decimals > 36) return undefined;
  return { address, symbol: quoted(shortName(symbol, 24)) || "an unknown token", decimals, money: false };
}

export const amountOf = (raw: bigint, { decimals, symbol }: Token): string => `${fmtCompact(raw.toString(), decimals, 8)} ${symbol}`;

// --- prices ----------------------------------------------------------------

// In dollars, from all who answer: the higher for what leaves, the lower for
// what comes back.
export interface Price { high: number; low: number }

const KEPT_MS = 5 * 60_000;
const FEED_S = 2 * 60 * 60;
const PATIENCE_MS = 4_000;
const FEED = parseAbi(["function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)"]);
// How CoinGecko calls the coin of a network, and it and DefiLlama the network
// of its tokens.
const COINGECKO: Record<number, { coin: string; tokens: string }> = { 8453: { coin: "ethereum", tokens: "base" } };

const kept = new Map<string, { price: Promise<Price | null>; at: number; up: number }>();
// Of a coin that nobody names a price for at some moment.
const lastKnown = new Map<number, Price>();
export function forgetPrices(): void {
  kept.clear();
  lastKnown.clear();
  ankrKey = undefined;
}
// Young by the clock and by the time this Mac was up, which stands still while it sleeps.
const young = ({ at, up }: { at: number; up: number }, ms: number) => performance.now() - up < ms && Math.abs(Date.now() - at) < ms;
const stamp = () => ({ at: Date.now(), up: performance.now() });

// The key for Ankr, in turn with all other questions to the Keychain here. None
// while there is no answer.
let ankrKey: { value: Promise<string | undefined>; at: number; up: number } | undefined;
export async function ankrOf(chainId: number): Promise<{ chain: string; key: string } | undefined> {
  const chain = getKnownChain(chainId)?.ankrAdvanced;
  await refreshRpcSettings();
  if (!chain || getRpcSettings().provider === "alchemy") return undefined;
  if (!ankrKey || !young(ankrKey, KEPT_MS)) {
    ankrKey = { value: entry(SVC_ANKR_RPC, "rpc-url", ankrKeyOf).then((said) => (said === "missing" || said === "unreadable" ? undefined : said), () => undefined), ...stamp() };
  }
  const key = await ankrKey.value;
  return key === undefined ? undefined : { chain, key };
}

// Null for a token of which everybody says that it has none, and for a coin when
// nobody says what it costs. As long as somebody does not answer for a token, and
// nobody has a price for it: `unreachable`.
export function priceOf(around: Around, token: Address): Promise<Price | null> {
  const { chainId } = around, money = moneyToken(chainId, token);
  if (money?.usd !== undefined) return Promise.resolve({ high: money.usd, low: money.usd });
  const coin = !!money || same(token, COIN), key = `${chainId} ${coin ? COIN : token.toLowerCase()}`;
  const known = kept.get(key);
  if (known && young(known, KEPT_MS)) return known.price;
  const price = coin ? coinPrice(around) : tokenPrice(around, token.toLowerCase());
  kept.set(key, { price, ...stamp() });
  const forget = () => { if (kept.get(key)?.price === price) kept.delete(key); };
  void price.then((found) => { if (coin && found) lastKnown.set(chainId, found); else if (coin) forget(); }, forget);
  return price;
}

const sane = (usd: unknown): number | null => (typeof usd === "number" && Number.isFinite(usd) && usd > 0 ? usd : null);
const between = (all: (number | null)[]): Price | null => {
  const found = all.filter((n) => n !== null);
  return found.length ? { high: Math.max(...found), low: Math.min(...found) } : null;
};

async function coingecko(question: string, id: string): Promise<number | null> {
  const resp = await fetch(`https://api.coingecko.com/api/v3/simple/${question}&vs_currencies=usd`, { signal: AbortSignal.timeout(PATIENCE_MS) });
  const said = resp.ok ? ((await resp.json()) as Record<string, { usd?: number }>) : undefined;
  if (!said || "status" in said) throw new Error("CoinGecko does not answer");
  return sane(said[id]?.usd);
}

// Several in one question: those that are asked for at the same moment. Without a
// price it leaves one out. An old one is no answer.
let together: { ids: Set<string>; said: Promise<Record<string, { price?: number; timestamp?: number }>> } | undefined;
async function llama(id: string, now: number): Promise<number | null> {
  together ??= { ids: new Set(), said: Bun.sleep(5).then(async () => {
    const ids = [...together!.ids];
    together = undefined;
    const resp = await fetch(`https://coins.llama.fi/prices/current/${ids.join(",")}`, { signal: AbortSignal.timeout(PATIENCE_MS) });
    const { coins } = (resp.ok ? await resp.json() : {}) as { coins?: Record<string, { price?: number; timestamp?: number }> };
    if (!coins) throw new Error("DefiLlama does not answer");
    return coins;
  }) };
  together.ids.add(id);
  const { price, timestamp = 0 } = (await together.said)[id] ?? {};
  if (sane(price) && now - timestamp > FEED_S) throw new Error("DefiLlama has only an old price");
  return sane(price);
}

async function coinPrice({ chainId, now, urls }: Around): Promise<Price | null> {
  const id = COINGECKO[chainId]?.coin;
  const feed = async () => {
    const [, answer, , updatedAt] = await reader(urls).readContract({ address: networkOf(chainId).feed, abi: FEED, functionName: "latestRoundData" });
    return now - Number(updatedAt) <= FEED_S ? sane(Number(answer) / 1e8) : null;
  };
  return between(await Promise.all([...(id ? [coingecko(`price?ids=${id}`, id), llama(`coingecko:${id}`, now)] : []), feed()].map((asked) => asked.catch(() => null))));
}

async function tokenPrice({ chainId, now }: Around, token: string): Promise<Price | null> {
  const network = COINGECKO[chainId]?.tokens, ankr = await ankrOf(chainId);
  const said = await Promise.allSettled([
    ...(network ? [coingecko(`token_price/${network}?contract_addresses=${token}`, token), llama(`${network}:${token}`, now)] : []),
    ...(ankr ? [ankrAdvanced<{ usdPrice?: string }>("ankr_getTokenPrice", { blockchain: ankr.chain, contractAddress: token }, PATIENCE_MS, ankr.key).then((r) => sane(Number(r.usdPrice)), (err) => {
      // A key that is refused, or has no credit left, is as good as none.
      if ([401, 402, 403].includes((err as { status?: number }).status ?? 0)) return null;
      throw err;
    })] : []),
  ]);
  const heard = said.flatMap((s) => (s.status === "fulfilled" ? [s.value] : [])), price = between(heard);
  // One that is silent may know the price that the others do not have.
  if (!price && heard.length < Math.max(1, said.length)) throw new MoneyRefusal("unreachable", `kura cannot find out right now what ${token} costs: try again in a minute`);
  return price;
}

// --- dollars ---------------------------------------------------------------

const ONE = 10n ** 18n;
// Exact, in dollars of 18 decimals. Up is for what leaves.
export function worth(raw: bigint, decimals: number, usd: number, up: boolean): bigint {
  const price = BigInt((up ? Math.ceil : Math.floor)(usd * 1e18)), unit = 10n ** BigInt(decimals);
  return (raw * price + (up ? unit - 1n : 0n)) / unit;
}
export const centsUp = (dollars: bigint): number => Number((dollars * 100n + ONE - 1n) / ONE);
export const centsDown = (dollars: bigint): number => Number((dollars * 100n) / ONE);

// A price for the count. Under "none" nobody has to answer.
export const priceFor = (around: Around, token: Address): Promise<Price | null> =>
  around.none ? priceOf(around, token).catch(() => null) : priceOf(around, token);

// Of a token nobody has a price for. What bought it was counted then.
export const asNothing = (symbol: string): string => `kura knows no price for ${symbol}, so it counted $0`;

// What an amount costs that leaves, in whole cents. Money never counts as
// nothing: without a limit its last price is enough, and without one it stays.
export async function centsOf(around: Around, token: Token, raw: bigint): Promise<number> {
  if (raw === 0n) return 0;
  const price = (await priceFor(around, token.address)) ?? (around.none && token.money ? lastKnown.get(around.chainId) : undefined);
  if (price) return centsUp(worth(raw, token.decimals, price.high, true));
  if (!token.money) return 0;
  throw new MoneyRefusal("no_price", `nobody says right now what ${token.symbol} costs, so kura cannot count it: try again in a minute`);
}
