import { createPublicClient, fallback, http, defineChain, type Chain, type PublicClient } from "viem";
import {
  mainnet,
  base,
  arbitrum,
  bsc,
  sepolia,
} from "viem/chains";
import type { KuraChainConfig, RpcRoute } from "./types.ts";
import { getKnownChain } from "./chains.ts";
import { clearProviderKeys, refreshRpcSettings, ankrUrl, chainRoutes, rpcSettingsGeneration } from "./providers.ts";

const VIEM_BUILTIN: Record<number, Chain> = {
  1: mainnet,
  8453: base,
  42161: arbitrum,
  56: bsc,
  11155111: sepolia,
};

function chainToViem(chain: KuraChainConfig, rpcUrl: string): Chain {
  const builtin = VIEM_BUILTIN[chain.id];
  if (builtin) {
    return {
      ...builtin,
      rpcUrls: { default: { http: [rpcUrl] }, public: { http: [rpcUrl] } },
    };
  }
  return defineChain({
    id: chain.id,
    name: chain.name,
    nativeCurrency: { name: chain.symbol, symbol: chain.symbol, decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] }, public: { http: [rpcUrl] } },
    blockExplorers: chain.explorer ? { default: { name: chain.name, url: chain.explorer } } : undefined,
  });
}

// A local copy of a big network fetches what it needs on first use. A node on
// this machine that is not there says so at once.
export const LOCAL_PATIENCE = { timeout: 60_000, retryCount: 0 };

const clientCache = new Map<number, { client: PublicClient; built: string }>();
let builtForGeneration = -1;

export async function getClient(chainId: number, patience?: { timeout: number; retryCount: number }): Promise<PublicClient> {
  // rpc.toml changed (kura rpc set/provider, or a hand edit): rebuild clients.
  await refreshRpcSettings();
  if (builtForGeneration !== rpcSettingsGeneration()) {
    clientCache.clear();
    fit.clear();
    builtForGeneration = rpcSettingsGeneration();
  }
  const chain = getKnownChain(chainId);
  if (!chain) throw new Error(`unknown chain ${chainId}`);
  const routes = await fitRoutes(chain);
  const built = routes.map((r) => r.url).join(" ");
  const cached = patience ? undefined : clientCache.get(chainId);
  if (cached?.built === built) return cached.client;
  const viemChain = chainToViem(chain, routes[0]!.url);
  // viem's http transport defaults to no timeout (relies on fetch defaults),
  // so when Alchemy hangs (sticky DNS, idle connection close, slow upstream)
  // a single eth_getBalance can block portfolio loads for 30-60+ seconds.
  // Cap at 5s and retry twice with 200ms backoff so transient blips self-heal
  // but the worst case stays bounded (~5.5s total: 5s + 0.2s + 0.3s of retry).
  const client = createPublicClient({
    chain: viemChain,
    transport: routes.length > 1
      // The next one is asked when one does not answer. What a contract says
      // when it reverts is an answer.
      ? fallback(routes.map(({ url }) => http(url, { timeout: 4_000, retryCount: 0 })), { retryCount: 1, retryDelay: 200 })
      : http(routes[0]!.url, patience ?? { timeout: 5_000, retryCount: 2, retryDelay: 200 }),
  }) as PublicClient;
  if (!patience) clientCache.set(chainId, { client, built });
  return client;
}

// More than this behind the newest block is old data.
const BEHIND_S = 30;
const COMPARE_MS = 700;
// The same by the clock, for one that has nothing to compare with.
const STALE_S = 120;
// A block from the future says nothing about how fresh an address is. Less than
// BEHIND_S, so that one a little ahead makes no other one look old.
const AHEAD_S = 15;

interface Seen { route: RpcRoute; id?: number; time?: number; err?: Error }
async function see(route: RpcRoute): Promise<Seen> {
  const client = createPublicClient({ transport: http(route.url, { timeout: 3_000, retryCount: 1, retryDelay: 200 }) });
  try {
    const [id, block] = await Promise.all([client.getChainId(), client.getBlock({ includeTransactions: false })]);
    return { route, id, time: Number(block.timestamp) };
  } catch (err) {
    return { route, err: err as Error };
  }
}

// The same order for reading, looked at again once a minute while it is used:
// an address that answers with old data is no error, so nothing else notices.
const FIT_MS = 60_000;
const fit = new Map<number, { routes: Promise<RpcRoute[]>; at: number }>();
async function fitRoutes(chain: KuraChainConfig): Promise<RpcRoute[]> {
  const all = await chainRoutes(chain);
  if (all.length < 2) return all;
  const known = fit.get(chain.id);
  if (known && Date.now() - known.at < FIT_MS) return known.routes;
  // One that did not answer goes to the end, it may be back before the next look.
  const next = sorted(chain).then(({ right, silent }) => [...right, ...silent], () => all);
  fit.set(chain.id, { routes: known ? known.routes : next, at: Date.now() });
  if (!known) return next;
  void next.then((routes) => { fit.set(chain.id, { routes: Promise.resolve(routes), at: Date.now() }); });
  return known.routes;
}

// For what the chain was like at an old block. Most public addresses keep only
// the last few minutes.
export async function getArchiveClient(chainId: number): Promise<PublicClient> {
  const url = await ankrUrl(chainId);
  return url ? (createPublicClient({ transport: http(url, { timeout: 5_000, retryCount: 1 }) }) as PublicClient) : getClient(chainId);
}

// `through`: the addresses a transaction can be made and sent with, the best
// first. Its number, its fees and the balance have to come from the same node, so
// it has to be on the right network and up to date. `all`: also those that did
// not answer in time, to ask what became of a transaction. `fresh`: whose word
// counts beside that of the one that sends.
export interface Routes { through: string[]; all: string[]; fresh: string[] }
export async function chooseRoutes(chain: KuraChainConfig): Promise<Routes> {
  const { right, silent, fresh } = await sorted(chain);
  const through = [...right, ...silent.filter((r) => r.paid)].map((r) => r.url);
  return { through, all: [...new Set([...through, ...silent.map((r) => r.url)])], fresh: fresh.map((r) => r.url) };
}

async function sorted(chain: KuraChainConfig): Promise<{ right: RpcRoute[]; silent: RpcRoute[]; fresh: RpcRoute[] }> {
  const all = await chainRoutes(chain);
  // One that costs credit is asked only when the free one has no fresh block.
  const free = all.filter((r) => !r.paid);
  if (free.length && free.length < all.length) {
    const one = await see(free[0]!);
    if (one.id === chain.id && Math.abs(Date.now() / 1000 - one.time!) < STALE_S) return { right: free, silent: all.filter((r) => r.paid), fresh: all };
  }
  const routes = all;
  const seen: Seen[] = [];
  const asked = routes.map(async (route, i) => { seen[i] = await see(route); });
  // The first that is right need not wait long for the others.
  await Promise.race([Promise.all(asked), ...asked.map((a, i) => a.then(async () => {
    if (seen[i]!.id !== chain.id) await Promise.all(asked);
    else await Bun.sleep(COMPARE_MS);
  }))]);
  // Where nothing came back yet there is a hole in the list.
  const came = routes.flatMap((_, n) => seen[n] ?? []);
  const right = came.filter((s) => s.id === chain.id) as { route: RpcRoute; time: number }[];
  if (!right.length) {
    const other = came.find((s) => s.id !== undefined);
    throw other ? new Error(`the RPC of ${chain.name} is for network ${other.id}, not ${chain.id}`) : came[0]!.err!;
  }
  // Only when another one goes by this clock: else the clock may be the wrong one.
  const local = Date.now() / 1000;
  const sound = right.some((s) => Math.abs(s.time - local) <= AHEAD_S) ? right.filter((s) => s.time <= local + AHEAD_S) : right;
  const newest = Math.max(...sound.map((s) => s.time));
  const current = sound.filter((s) => newest - s.time <= BEHIND_S);
  return {
    right: [...current, ...right.filter((s) => !current.includes(s))].map((s) => s.route),
    silent: routes.filter((_, n) => seen[n]?.id === undefined),
    fresh: current.map((s) => s.route),
  };
}

export function clearClientCache(): void {
  clientCache.clear();
  fit.clear();
  clearProviderKeys();
}
