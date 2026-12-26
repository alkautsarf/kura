import { parseUnits } from "viem";
import { getKnownChain } from "./chains.ts";
import { LIST_TTL_MS } from "./holdings.ts";
import { ankrAdvanced, hasAnkrAdvanced, ankrEnabled, getAlchemyKeyOrNull } from "./providers.ts";

async function getKey(): Promise<string> {
  const key = await getAlchemyKeyOrNull();
  if (!key) throw new Error("no Alchemy key in keychain");
  return key;
}

interface PriceItem {
  symbol?: string;
  address?: string;
  network?: string;
  prices?: { value?: string; currency?: string }[];
}

interface PricesResp {
  data?: PriceItem[];
}

// Cache stores both hits (number) and misses (null) so we don't re-hit
// Alchemy for spam tokens with no price every refresh. Hits use a short TTL
// (prices move); misses use a longer TTL (no point asking again soon).
const cache = new Map<string, { usd: number | null; ts: number; ttl: number }>();
const HIT_TTL_MS = 5 * 60_000;   // 5 min, prices change but not by much
// Those of tokens come with the list of what the wallet has (holdings.ts).
const TOKEN_TTL_MS = LIST_TTL_MS + 5 * 60_000;
const MISS_TTL_MS = 6 * 60 * 60_000; // no-price tokens stay no-price

function cacheGet(key: string): number | null | undefined {
  const v = cache.get(key);
  if (!v) return undefined;
  if (Date.now() - v.ts > v.ttl) {
    cache.delete(key);
    return undefined;
  }
  return v.usd;
}

// `silent`: nobody answered, which says nothing about the token.
function cachePut(key: string, usd: number | null, silent = false): void {
  cache.set(key, { usd, ts: Date.now(), ttl: silent ? HIT_TTL_MS : usd === null ? MISS_TTL_MS : key.startsWith("sym:") ? HIT_TTL_MS : TOKEN_TTL_MS });
}

// Lets the balance fetcher seed prices it already received (Ankr returns
// tokenPrice with balances) so the batch price call is served from cache.
export function primePrice(chainId: number, address: string, usd: number): void {
  cachePut(`${chainId}:${address.toLowerCase()}`, usd);
}

// Native coin -> Ankr Advanced API chain (price of the wrapped native).
const ANKR_NATIVE: Record<string, string> = { ETH: "eth", BNB: "bsc" };
// Native coin -> CoinGecko id, keyless fallback for coins Ankr does not price.
const COINGECKO_NATIVE: Record<string, string> = { ETH: "ethereum", BNB: "binancecoin", MON: "monad", "0G": "zero-gravity" };

async function ankrNativePrice(symbol: string): Promise<number | null> {
  const blockchain = ANKR_NATIVE[symbol.toUpperCase()];
  if (!blockchain || !(await ankrEnabled())) return null;
  try {
    const r = await ankrAdvanced<{ usdPrice?: string }>("ankr_getTokenPrice", { blockchain });
    const n = Number(r.usdPrice);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

// All coins in one question, shared by everybody who asks meanwhile.
let coins: Promise<Record<string, { usd?: number }>> | undefined;
async function coingeckoNativePrice(symbol: string): Promise<number | null> {
  const id = COINGECKO_NATIVE[symbol.toUpperCase()];
  if (!id) return null;
  coins ??= fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${Object.values(COINGECKO_NATIVE).join(",")}&vs_currencies=usd`, { signal: AbortSignal.timeout(5_000) })
    .then(async (resp) => (resp.ok ? ((await resp.json()) as Record<string, { usd?: number }>) : {}))
    .catch(() => ({}))
    .finally(() => { setTimeout(() => { coins = undefined; }, 30_000).unref(); });
  const n = (await coins)[id]?.usd;
  return typeof n === "number" && n > 0 ? n : null;
}

const asking = new Map<string, Promise<number | null>>();
export function priceBySymbol(symbol: string): Promise<number | null> {
  const running = asking.get(symbol) ?? findPrice(symbol).finally(() => asking.delete(symbol));
  asking.set(symbol, running);
  return running;
}

async function findPrice(symbol: string): Promise<number | null> {
  const k = `sym:${symbol}`;
  const cached = cacheGet(k);
  if (cached !== undefined) return cached;
  // The free one first.
  const viaProvider = (await coingeckoNativePrice(symbol)) ?? (await ankrNativePrice(symbol)) ?? (await alchemyPriceBySymbol(symbol));
  cachePut(k, viaProvider, viaProvider === null);
  return viaProvider;
}

async function alchemyPriceBySymbol(symbol: string): Promise<number | null> {
  try {
    const apiKey = await getKey();
    const resp = await fetch(`https://api.g.alchemy.com/prices/v1/${apiKey}/tokens/by-symbol?symbols=${encodeURIComponent(symbol)}`);
    if (!resp.ok) return null;
    const j = (await resp.json()) as PricesResp;
    return extractUsd(j);
  } catch {
    return null;
  }
}

// `now` takes no price that was kept: for an amount that is worked out with it.
export async function priceByAddress(chainId: number, address: string, { now = false } = {}): Promise<number | null> {
  if (now) cache.delete(`${chainId}:${address.toLowerCase()}`);
  const map = await priceByAddressBatch(chainId, [address]);
  return map.get(address.toLowerCase()) ?? null;
}

// Batch up to 25 addresses per Alchemy request. Caller can pass any number;
// we de-dup, split into chunks, run them in parallel, and merge results.
// Cached entries (hit or miss) are returned without an API call.
const MAX_BATCH = 25;
export async function priceByAddressBatch(chainId: number, addresses: string[]): Promise<Map<string, number | null>> {
  const result = new Map<string, number | null>();
  const ankrChain = await hasAnkrAdvanced(chainId);
  if (ankrChain) {
    const uniq = [...new Set(addresses.map((a) => a.toLowerCase()))];
    await Promise.all(uniq.map(async (lc) => {
      const cached = cacheGet(`${chainId}:${lc}`);
      if (cached !== undefined) { result.set(lc, cached); return; }
      try {
        const r = await ankrAdvanced<{ usdPrice?: string }>("ankr_getTokenPrice", { blockchain: ankrChain, contractAddress: lc });
        const n = Number(r.usdPrice);
        const usd = Number.isFinite(n) && n > 0 ? n : null;
        cachePut(`${chainId}:${lc}`, usd);
        result.set(lc, usd);
      } catch {
        cachePut(`${chainId}:${lc}`, null, true);
        result.set(lc, null);
      }
    }));
    return result;
  }
  const chain = getKnownChain(chainId);
  if (!chain?.alchemyNetwork) {
    for (const a of addresses) result.set(a.toLowerCase(), null);
    return result;
  }
  const network = chain.alchemyNetwork;
  // De-dup; serve cached first; collect remaining for batch fetch.
  const need: string[] = [];
  const seen = new Set<string>();
  for (const a of addresses) {
    const lc = a.toLowerCase();
    if (seen.has(lc)) continue;
    seen.add(lc);
    const cached = cacheGet(`${chainId}:${lc}`);
    if (cached !== undefined) {
      result.set(lc, cached);
    } else {
      need.push(lc);
    }
  }
  if (need.length === 0) return result;
  const apiKey = await getKey();
  // Chunk into batches of 25 (Alchemy's documented limit).
  const chunks: string[][] = [];
  for (let i = 0; i < need.length; i += MAX_BATCH) chunks.push(need.slice(i, i + MAX_BATCH));
  await Promise.all(chunks.map(async (chunk) => {
    try {
      const resp = await fetch(`https://api.g.alchemy.com/prices/v1/${apiKey}/tokens/by-address`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          addresses: chunk.map((address) => ({ network, address })),
        }),
      });
      if (!resp.ok) {
        // Negative-cache the whole chunk so we don't re-fetch under rate-limit.
        for (const lc of chunk) {
          cachePut(`${chainId}:${lc}`, null, true);
          result.set(lc, null);
        }
        return;
      }
      const j = (await resp.json()) as PricesResp;
      const byAddr = new Map<string, number | null>();
      for (const item of j.data ?? []) {
        if (!item.address) continue;
        const lc = item.address.toLowerCase();
        const usd = item.prices?.find((p) => (p.currency ?? "").toLowerCase() === "usd")?.value;
        const n = usd ? Number(usd) : NaN;
        byAddr.set(lc, Number.isFinite(n) ? n : null);
      }
      for (const lc of chunk) {
        const usd = byAddr.get(lc) ?? null;
        cachePut(`${chainId}:${lc}`, usd);
        result.set(lc, usd);
      }
    } catch {
      for (const lc of chunk) {
        cachePut(`${chainId}:${lc}`, null, true);
        result.set(lc, null);
      }
    }
  }));
  return result;
}

function extractUsd(j: PricesResp): number | null {
  const item = j.data?.[0];
  if (!item) return null;
  const usd = item.prices?.find((p) => (p.currency ?? "").toLowerCase() === "usd")?.value;
  if (!usd) return null;
  const n = Number(usd);
  return Number.isFinite(n) ? n : null;
}

// "$25" as an amount of a coin or token.
export function fromDollars(text: string, price: number | null, decimals: number, symbol: string): bigint {
  const usd = Number(text.trim().replace(/^\$/, "") || NaN);
  if (!Number.isFinite(usd) || usd <= 0) throw new Error(`bad amount: ${text}`);
  if (!price) throw new Error(`no price for ${symbol}, can't convert $`);
  return parseUnits((usd / price).toFixed(decimals), decimals);
}
