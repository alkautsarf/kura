import type { Address, PortfolioToken } from "./types.ts";
import { getKnownChain } from "./chains.ts";
import { getClient } from "./rpc.ts";
import { ankrAdvanced, hasAnkrAdvanced, getAlchemyKeyOrNull } from "./providers.ts";
import { primePrice } from "./prices.ts";
import { holdings } from "./holdings.ts";
import { getTokenMeta } from "./token-meta.ts";

async function getKey(): Promise<string> {
  const key = await getAlchemyKeyOrNull();
  if (!key) throw new Error("no Alchemy key in keychain");
  return key;
}

interface AlchemyBalance {
  contractAddress: string;
  tokenBalance: string;
  error?: string | null;
}

interface AlchemyMetadata {
  name?: string;
  symbol?: string;
  decimals?: number;
  logo?: string;
}

function hasAlchemy(chainId: number): boolean {
  return !!getKnownChain(chainId)?.alchemyNetwork;
}

async function alchemyRpc<T>(chainId: number, method: string, params: unknown[]): Promise<T> {
  const chain = getKnownChain(chainId);
  if (!chain?.alchemyNetwork) throw new Error(`no alchemy network for chain ${chainId}`);
  const key = await getKey();
  const isTestnet = chain.alchemyNetwork.includes("sepolia") || chain.alchemyNetwork.includes("testnet");
  const url = isTestnet
    ? `https://${chain.alchemyNetwork}.g.alchemy.com/v2/${key}`
    : `https://${chain.alchemyNetwork}.g.alchemy.com/v2/${key}`;
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!resp.ok) throw new Error(`alchemy ${method} ${resp.status}`);
  const json = (await resp.json()) as { result?: T; error?: { message: string } };
  if (json.error) throw new Error(`alchemy ${method}: ${json.error.message}`);
  return json.result as T;
}

// Cached per-chain spam contract set. Alchemy maintains a curated list of
// known spam tokens (airdrop scams, fake-USDC, etc.). We fetch once per
// process and use it to filter portfolio + activity rows.
const spamCache = new Map<number, Set<string>>();
export async function getSpamContracts(chainId: number): Promise<Set<string>> {
  const cached = spamCache.get(chainId);
  if (cached) return cached;
  if (!hasAlchemy(chainId)) {
    const empty = new Set<string>();
    spamCache.set(chainId, empty);
    return empty;
  }
  try {
    const result = await alchemyRpc<string[]>(chainId, "alchemy_getSpamContracts", []);
    const set = new Set(result.map((a) => a.toLowerCase()));
    spamCache.set(chainId, set);
    return set;
  } catch {
    spamCache.set(chainId, new Set());
    return new Set();
  }
}

export async function nativeBalance(chainId: number, address: Address): Promise<bigint> {
  const client = await getClient(chainId);
  return client.getBalance({ address });
}

const MAX_TOKENS_WITH_METADATA = 30;

interface AnkrAsset {
  tokenType: string;
  contractAddress?: string;
  tokenSymbol?: string;
  tokenDecimals?: number;
  balanceRawInteger?: string;
  tokenPrice?: string;
}

// Ankr Advanced API: balances, metadata and USD prices in one call.
// onlyWhitelisted drops airdrop spam (replaces the retired Alchemy spam list).
async function ankrTokenBalances(blockchain: string, chainId: number, address: Address): Promise<PortfolioToken[]> {
  const res = await ankrAdvanced<{ assets: AnkrAsset[] }>("ankr_getAccountBalance", {
    walletAddress: address,
    blockchain: [blockchain],
    onlyWhitelisted: true,
  });
  const out: PortfolioToken[] = [];
  for (const a of res.assets ?? []) {
    if (a.tokenType === "NATIVE" || !a.contractAddress || !a.balanceRawInteger) continue;
    if (BigInt(a.balanceRawInteger) === 0n) continue;
    const price = a.tokenPrice ? Number(a.tokenPrice) : NaN;
    if (Number.isFinite(price) && price > 0) primePrice(chainId, a.contractAddress, price);
    const token = a.contractAddress as Address;
    const own = a.tokenDecimals === undefined || !a.tokenSymbol ? await getTokenMeta(chainId, token).catch(() => null) : null;
    // Without them the amount means nothing.
    const decimals = a.tokenDecimals ?? own?.decimals;
    if (decimals === undefined) continue;
    out.push({
      token,
      symbol: a.tokenSymbol || own?.symbol || "?",
      decimals,
      balance: BigInt(a.balanceRawInteger).toString(),
    });
  }
  return out;
}

export async function tokenBalances(chainId: number, address: Address, options: { fresh?: boolean } = {}): Promise<PortfolioToken[]> {
  const ankrChain = await hasAnkrAdvanced(chainId);
  if (ankrChain) {
    try {
      return await holdings(chainId, address, () => ankrTokenBalances(ankrChain, chainId, address), options);
    } catch {
      // fall through to Alchemy
    }
  }
  if (!hasAlchemy(chainId)) return [];
  const result = await alchemyRpc<{ tokenBalances: AlchemyBalance[] }>(chainId, "alchemy_getTokenBalances", [address, "erc20"]);
  const nonZero = result.tokenBalances.filter((b) => b.tokenBalance && BigInt(b.tokenBalance) > 0n);
  nonZero.sort((a, b) => {
    const da = BigInt(a.tokenBalance);
    const db = BigInt(b.tokenBalance);
    return da > db ? -1 : da < db ? 1 : 0;
  });
  const top = nonZero.slice(0, MAX_TOKENS_WITH_METADATA);
  const tail = nonZero.slice(MAX_TOKENS_WITH_METADATA);
  const metas = await Promise.all(
    top.map((b) =>
      alchemyRpc<AlchemyMetadata>(chainId, "alchemy_getTokenMetadata", [b.contractAddress]).catch(() => ({} as AlchemyMetadata)),
    ),
  );
  const out: PortfolioToken[] = top.map((b, i) => {
    const m = metas[i]!;
    return {
      token: b.contractAddress as Address,
      symbol: m.symbol ?? "?",
      decimals: m.decimals ?? 18,
      balance: BigInt(b.tokenBalance).toString(),
    };
  });
  for (const b of tail) {
    out.push({ token: b.contractAddress as Address, symbol: "?", decimals: 18, balance: BigInt(b.tokenBalance).toString() });
  }
  return out;
}
