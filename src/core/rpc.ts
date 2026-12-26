import { createPublicClient, http, defineChain, type Chain, type PublicClient } from "viem";
import {
  mainnet,
  base,
  arbitrum,
  bsc,
  sepolia,
} from "viem/chains";
import type { KuraChainConfig } from "./types.ts";
import { getKnownChain } from "./chains.ts";
import { clearProviderKeys, refreshRpcSettings, resolveChainRpcUrl, rpcSettingsGeneration } from "./providers.ts";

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

const clientCache = new Map<number, PublicClient>();
let builtForGeneration = -1;

export async function getClient(chainId: number, patience?: { timeout: number; retryCount: number }): Promise<PublicClient> {
  // rpc.toml changed (kura rpc set/provider, or a hand edit): rebuild clients.
  await refreshRpcSettings();
  if (builtForGeneration !== rpcSettingsGeneration()) {
    clientCache.clear();
    builtForGeneration = rpcSettingsGeneration();
  }
  const cached = patience ? undefined : clientCache.get(chainId);
  if (cached) return cached;
  const chain = getKnownChain(chainId);
  if (!chain) throw new Error(`unknown chain ${chainId}`);
  const url = await resolveChainRpcUrl(chain);
  const viemChain = chainToViem(chain, url);
  // viem's http transport defaults to no timeout (relies on fetch defaults),
  // so when Alchemy hangs (sticky DNS, idle connection close, slow upstream)
  // a single eth_getBalance can block portfolio loads for 30-60+ seconds.
  // Cap at 5s and retry twice with 200ms backoff so transient blips self-heal
  // but the worst case stays bounded (~5.5s total: 5s + 0.2s + 0.3s of retry).
  const client = createPublicClient({
    chain: viemChain,
    transport: http(url, patience ?? {
      timeout: 5_000,
      retryCount: 2,
      retryDelay: 200,
    }),
  }) as PublicClient;
  if (!patience) clientCache.set(chainId, client);
  return client;
}

export function clearClientCache(): void {
  clientCache.clear();
  clearProviderKeys();
}
