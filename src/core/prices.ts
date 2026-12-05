import { getKnownChain } from "./chains.ts";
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
const MISS_TTL_MS = 30 * 60_000; // 30 min, no-price tokens stay no-price

function cacheGet(key: string): number | null | undefined {
  const v = cache.get(key);
  if (!v) return undefined;
  if (Date.now() - v.ts > v.ttl) {
    cache.delete(key);
    return undefined;
  }
  return v.usd;
}

function cachePut(key: string, usd: number | null): void {
  cache.set(key, { usd, ts: Date.now(), ttl: usd === null ? MISS_TTL_MS : HIT_TTL_MS });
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

async function coingeckoNativePrice(symbol: string): Promise<number | null> {
  const id = COINGECKO_NATIVE[symbol.toUpperCase()];
  if (!id) return null;
  try {
    const resp = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=usd`, { signal: AbortSignal.timeout(5_000) });
    if (!resp.ok) return null;
    const j = (await resp.json()) as Record<string, { usd?: number }>;
    const n = j[id]?.usd;
    return typeof n === "number" && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export async function priceBySymbol(symbol: string): Promise<number | null> {
  const k = `sym:${symbol}`;
  const cached = cacheGet(k);
  if (cached !== undefined) return cached;
  const viaProvider = (await ankrNativePrice(symbol)) ?? (await alchemyPriceBySymbol(symbol)) ?? (await coingeckoNativePrice(symbol));
  cachePut(k, viaProvider);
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

export async function priceByAddress(chainId: number, address: string): Promise<number | null> {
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
        cachePut(`${chainId}:${lc}`, null);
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
          cachePut(`${chainId}:${lc}`, null);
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
        cachePut(`${chainId}:${lc}`, null);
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
