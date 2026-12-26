import { mkdir, readFile, rename, rmdir, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { existsSync } from "node:fs";
import type { ChainCapabilities, KuraChainConfig } from "./types.ts";
import { PATH_CHAINS } from "./paths.ts";

export const DEFAULT_HOT_CAPABILITIES: ChainCapabilities = {
  history: "rpc-only",
  simulation: "rpc-only",
  risk: "minimal",
  contractSource: "none",
};

export const ALCHEMY_PLACEHOLDER = "${ALCHEMY}";

function alchemyUrl(network: string): string {
  return `https://${network}-mainnet.g.alchemy.com/v2/${ALCHEMY_PLACEHOLDER}`;
}

function alchemyTestnetUrl(network: string): string {
  return `https://${network}.g.alchemy.com/v2/${ALCHEMY_PLACEHOLDER}`;
}

export const BUNDLED_CHAINS: KuraChainConfig[] = [
  {
    id: 1,
    name: "Ethereum",
    symbol: "ETH",
    tier: 1,
    rpcUrl: alchemyUrl("eth"),
    publicRpcs: [
      { url: "https://ethereum-rpc.publicnode.com", by: "PublicNode" },
    ],
    explorer: "https://etherscan.io",
    alchemyNetwork: "eth-mainnet",
    ankrChain: "eth",
    ankrAdvanced: "eth",
    hyperSyncUrl: "https://eth.hypersync.xyz",
    capabilities: {
      history: "ankr",
      simulation: "tenderly",
      risk: "goplus-full",
      contractSource: "etherscan",
    },
  },
  {
    id: 8453,
    name: "Base",
    symbol: "ETH",
    tier: 1,
    rpcUrl: alchemyUrl("base"),
    publicRpcs: [
      { url: "https://mainnet.base.org", by: "Coinbase" },
      { url: "https://base-rpc.publicnode.com", by: "PublicNode" },
    ],
    explorer: "https://basescan.org",
    alchemyNetwork: "base-mainnet",
    ankrChain: "base",
    ankrAdvanced: "base",
    hyperSyncUrl: "https://base.hypersync.xyz",
    capabilities: {
      history: "ankr",
      simulation: "tenderly",
      risk: "goplus-full",
      contractSource: "none",
    },
  },
  {
    id: 42161,
    name: "Arbitrum",
    symbol: "ETH",
    tier: 1,
    rpcUrl: alchemyUrl("arb"),
    publicRpcs: [
      { url: "https://arb1.arbitrum.io/rpc", by: "Offchain Labs" },
      { url: "https://arbitrum-one-rpc.publicnode.com", by: "PublicNode" },
    ],
    explorer: "https://arbiscan.io",
    alchemyNetwork: "arb-mainnet",
    ankrChain: "arbitrum",
    ankrAdvanced: "arbitrum",
    hyperSyncUrl: "https://arbitrum.hypersync.xyz",
    capabilities: {
      history: "ankr",
      simulation: "tenderly",
      risk: "goplus-full",
      contractSource: "etherscan",
    },
  },
  {
    id: 56,
    name: "BSC",
    symbol: "BNB",
    tier: 1,
    rpcUrl: alchemyUrl("bnb"),
    publicRpcs: [
      { url: "https://bsc-dataseed.bnbchain.org", by: "BNB Chain" },
      { url: "https://bsc-rpc.publicnode.com", by: "PublicNode" },
    ],
    explorer: "https://bscscan.com",
    alchemyNetwork: "bnb-mainnet",
    ankrChain: "bsc",
    ankrAdvanced: "bsc",
    hyperSyncUrl: "https://bsc.hypersync.xyz",
    capabilities: {
      history: "ankr",
      simulation: "tenderly",
      risk: "goplus-full",
      contractSource: "none",
    },
  },
  {
    id: 143,
    name: "Monad",
    symbol: "MON",
    tier: 2,
    rpcUrl: alchemyUrl("monad"),
    publicRpcs: [
      { url: "https://rpc.monad.xyz", by: "Monad Foundation" },
      { url: "https://rpc3.monad.xyz", by: "Ankr" },
    ],
    explorer: "https://monadscan.com",
    alchemyNetwork: "monad-mainnet",
    ankrChain: "monad_mainnet",
    hyperSyncUrl: "https://monad.hypersync.xyz",
    capabilities: {
      history: "alchemy",
      simulation: "tenderly",
      risk: "goplus-partial",
      contractSource: "none",
    },
  },
];

export const KNOWN_TESTNETS: KuraChainConfig[] = [
  {
    id: 11155111,
    name: "Sepolia",
    symbol: "ETH",
    tier: 2,
    testnet: true,
    rpcUrl: alchemyTestnetUrl("eth-sepolia"),
    publicRpcs: [
      { url: "https://ethereum-sepolia-rpc.publicnode.com", by: "PublicNode" },
    ],
    explorer: "https://sepolia.etherscan.io",
    alchemyNetwork: "eth-sepolia",
    ankrChain: "eth_sepolia",
    ankrAdvanced: "eth_sepolia",
    hyperSyncUrl: "https://sepolia.hypersync.xyz",
    capabilities: {
      history: "ankr",
      simulation: "tenderly",
      risk: "minimal",
      contractSource: "etherscan",
    },
  },
  {
    id: 10143,
    name: "Monad Testnet",
    symbol: "MON",
    tier: 2,
    testnet: true,
    rpcUrl: alchemyTestnetUrl("monad-testnet"),
    publicRpcs: [
      { url: "https://testnet-rpc.monad.xyz", by: "Monad Foundation" },
      { url: "https://rpc.ankr.com/monad_testnet", by: "Ankr" },
    ],
    explorer: "https://testnet.monadscan.com",
    alchemyNetwork: "monad-testnet",
    ankrChain: "monad_testnet",
    hyperSyncUrl: "https://monad-testnet.hypersync.xyz",
    capabilities: {
      history: "alchemy",
      simulation: "tenderly",
      risk: "minimal",
      contractSource: "none",
    },
  },
];

export type NetworkKind = "test" | "local" | "real";

// The networks on which the agents' wallet may sign: a list in code, so that no
// file and no RPC makes a test out of a real one. Everything else is real.
const TEST_NETWORKS = new Set([
  11155111, 560048, 17000, // Sepolia, Hoodi, Holesky
  84532, 11155420, 421614, // Base, Optimism and Arbitrum Sepolia
  80002, 97, 43113, 10143, 16602, // Polygon Amoy, BSC, Avalanche Fuji, Monad, 0G
  1301, 59141, 534351, 300, 4801, 11142220, 10200, 5042002, // Unichain, Linea, Scroll, ZKsync, World, Celo, Gnosis, Arc
]);
// Chains on this machine. Ten, so that several can run side by side.
export const LOCAL_IDS = { first: 31337, last: 31346 };
export const isLocalChain = (id: number): boolean => Number.isInteger(id) && id >= LOCAL_IDS.first && id <= LOCAL_IDS.last;
export function networkKind(id: number): NetworkKind {
  return isLocalChain(id) ? "local" : TEST_NETWORKS.has(id) ? "test" : "real";
}

export function isTestnet(chain: KuraChainConfig | undefined): boolean {
  return !!chain?.testnet;
}

const KNOWN_BY_ID = new Map<number, KuraChainConfig>(
  [...BUNDLED_CHAINS, ...KNOWN_TESTNETS].map((c) => [c.id, c]),
);

// Hot chains live on disk in chains.toml. Sync callers (rpc.ts, signer.ts,
// balance.ts, etc.) need them visible without an await, so we mirror the file
// in-memory. Each entry point (daemon, TUI, CLI, popup) calls reloadHotChains
// once at startup to populate it; writeHotChains refreshes it after a write.
const hotCache = new Map<number, KuraChainConfig>();

export function getKnownChain(id: number): KuraChainConfig | undefined {
  return KNOWN_BY_ID.get(id) ?? hotCache.get(id);
}

export function getBundledChain(id: number): KuraChainConfig | undefined {
  return KNOWN_BY_ID.get(id);
}

// RPC URL resolution (provider choice, Ankr, per-chain overrides) lives in
// providers.ts resolveChainRpcUrl.

interface HotLoadEntry {
  id: number;
  name?: string;
  symbol?: string;
  tier?: 1 | 2;
  testnet?: boolean;
  rpcUrl?: string;
  rpc_url?: string;
  explorer?: string;
  hyperSyncUrl?: string;
  hypersync_url?: string;
  alchemyNetwork?: string;
  alchemy_network?: string;
  capabilities?: Partial<KuraChainConfig["capabilities"]>;
}

interface HotLoadFile {
  chains?: HotLoadEntry[];
}

export async function loadHotChains(path: string = PATH_CHAINS): Promise<KuraChainConfig[]> {
  if (!existsSync(path)) return [];
  const text = await readFile(path, "utf8");
  const parsed = Bun.TOML.parse(text) as HotLoadFile;
  const entries = parsed.chains ?? [];
  return entries.filter((e) => Number.isSafeInteger(e.id) && e.id > 0).map((e) => normalizeHotEntry(e));
}

function normalizeHotEntry(e: HotLoadEntry): KuraChainConfig {
  const known = KNOWN_BY_ID.get(e.id);
  const base: KuraChainConfig = known ?? {
    id: e.id,
    name: e.name ?? `Chain ${e.id}`,
    symbol: e.symbol ?? "ETH",
    tier: e.tier ?? 2,
    testnet: e.testnet,
    rpcUrl: e.rpcUrl ?? e.rpc_url ?? "",
    explorer: e.explorer ?? "",
    capabilities: {
      ...DEFAULT_HOT_CAPABILITIES,
      ...(e.capabilities ?? {}),
    },
  };
  return {
    ...base,
    name: e.name ?? base.name,
    symbol: e.symbol ?? base.symbol,
    tier: e.tier ?? base.tier,
    testnet: e.testnet ?? base.testnet,
    rpcUrl: e.rpcUrl ?? e.rpc_url ?? base.rpcUrl,
    explorer: e.explorer ?? base.explorer,
    hyperSyncUrl: e.hyperSyncUrl ?? e.hypersync_url ?? base.hyperSyncUrl,
    alchemyNetwork: e.alchemyNetwork ?? e.alchemy_network ?? base.alchemyNetwork,
    capabilities: { ...base.capabilities, ...(e.capabilities ?? {}) },
    // What is on a chain of this machine is worth nothing.
    ...(isLocalChain(e.id) ? { testnet: true } : {}),
  };
}

export function mergeChains(hot: KuraChainConfig[]): KuraChainConfig[] {
  const merged = new Map<number, KuraChainConfig>();
  for (const c of BUNDLED_CHAINS) merged.set(c.id, c);
  for (const c of KNOWN_TESTNETS) merged.set(c.id, c);
  for (const c of hot) merged.set(c.id, c);
  return [...merged.values()];
}

export async function loadAllChains(path: string = PATH_CHAINS): Promise<KuraChainConfig[]> {
  return mergeChains(await loadHotChains(path));
}

export async function reloadHotChains(path: string = PATH_CHAINS): Promise<KuraChainConfig[]> {
  const hot = await loadHotChains(path);
  hotCache.clear();
  for (const c of hot) hotCache.set(c.id, c);
  return hot;
}

export function listHotChains(): KuraChainConfig[] {
  return [...hotCache.values()];
}

interface ValidateResult {
  chainId: number;
}

export async function validateRpc(rpcUrl: string, expectedId?: number): Promise<ValidateResult> {
  const resp = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
    signal: AbortSignal.timeout(5_000),
  });
  if (!resp.ok) throw new Error(`rpc returned http ${resp.status}`);
  const json = (await resp.json()) as { result?: string; error?: { message: string } };
  if (json.error) throw new Error(`rpc error: ${json.error.message}`);
  if (!json.result) throw new Error("rpc returned no result");
  const chainId = parseInt(json.result, 16);
  if (!Number.isFinite(chainId) || chainId <= 0) throw new Error(`bad chain id from rpc: ${json.result}`);
  if (expectedId !== undefined && chainId !== expectedId) {
    throw new Error(`chain id mismatch: rpc says ${chainId}, expected ${expectedId}`);
  }
  return { chainId };
}

function escapeToml(s: string): string {
  return JSON.stringify(s).slice(1, -1).replaceAll("\x7f", "\\u007f");
}

export async function writeHotChains(chains: KuraChainConfig[], path: string = PATH_CHAINS): Promise<void> {
  const lines: string[] = [];
  for (const c of chains) {
    lines.push("[[chains]]");
    lines.push(`id = ${c.id}`);
    lines.push(`name = "${escapeToml(c.name)}"`);
    lines.push(`symbol = "${escapeToml(c.symbol)}"`);
    lines.push(`tier = ${c.tier}`);
    if (c.testnet) lines.push("testnet = true");
    lines.push(`rpcUrl = "${escapeToml(c.rpcUrl)}"`);
    if (c.explorer) lines.push(`explorer = "${escapeToml(c.explorer)}"`);
    if (c.hyperSyncUrl) lines.push(`hyperSyncUrl = "${escapeToml(c.hyperSyncUrl)}"`);
    if (c.alchemyNetwork) lines.push(`alchemyNetwork = "${escapeToml(c.alchemyNetwork)}"`);
    lines.push("[chains.capabilities]");
    lines.push(`history = "${c.capabilities.history}"`);
    lines.push(`simulation = "${c.capabilities.simulation}"`);
    lines.push(`risk = "${c.capabilities.risk}"`);
    lines.push(`contractSource = "${c.capabilities.contractSource}"`);
    lines.push("");
  }
  const tmp = `${path}.${process.pid}.tmp`;
  await Bun.write(tmp, lines.join("\n"));
  await rename(tmp, path);
  await reloadHotChains(path);
}

const LOCK_MS = 5_000;
const old = (dir: string) => stat(dir).then((s) => Date.now() - s.mtimeMs > LOCK_MS, () => false);
const which = (dir: string) => stat(dir).then((s) => s.ino, () => 0);
async function taken(dir: string): Promise<boolean> {
  try {
    await mkdir(dir);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    return false;
  }
}

// Reads, changes and writes in one go: several agents may add their chains at
// the same moment.
export async function changeHotChains(change: (chains: KuraChainConfig[]) => KuraChainConfig[], path: string = PATH_CHAINS): Promise<void> {
  const lock = `${path}.lock`;
  await mkdir(dirname(path), { recursive: true });
  for (;;) {
    while (!(await taken(lock))) {
      // Left behind by one that was stopped in the middle. Only one at a time
      // clears it, and looks again first: it may be somebody else's by now.
      const clearing = `${lock}.clear`;
      if (await old(clearing)) await rmdir(clearing).catch(() => {});
      if ((await old(lock)) && (await taken(clearing))) {
        if (await old(lock)) await rmdir(lock).catch(() => {});
        await rmdir(clearing).catch(() => {});
      }
      await Bun.sleep(30);
    }
    const mine = await which(lock);
    try {
      const next = change(await loadHotChains(path));
      // Held up for so long that another one took over: read it anew.
      if (!mine || (await which(lock)) !== mine) continue;
      return await writeHotChains(next, path);
    } finally {
      if (mine && (await which(lock)) === mine) await rmdir(lock).catch(() => {});
    }
  }
}
