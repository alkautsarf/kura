import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { dirname } from "node:path";
import type { KuraConfig, WalletProfile } from "./types.ts";
import { isAgentsAddress } from "./agents.ts";
import { isMoneyAddress, ownMoneyAddresses } from "./money/key.ts";
import { FIRST } from "./money/purse.ts";
import { KURA_HOME, PATH_CONFIG, PATH_STATE } from "./paths.ts";

export const DEFAULT_CONFIG: KuraConfig = {
  defaultWallet: "main",
  defaultChain: 8453,
  safeThresholdUsd: 100,
  daemonPort: 8421,
  daemonHost: "127.0.0.1",
  proxyEnabled: false,
  proxyPort: 8422,
  proxyDomains: ["app.uniswap.org", "*.uniswap.org", "opensea.io", "*.opensea.io"],
  networkMode: "mainnet",
};

interface RawConfig {
  default_wallet?: string;
  default_chain?: number;
  safe_threshold_usd?: number;
  daemon_port?: number;
  daemon_host?: string;
  proxy_enabled?: boolean;
  proxy_port?: number;
  proxy_domains?: string[];
  tenderly_account?: string;
  tenderly_project?: string;
  network_mode?: "mainnet" | "testnet";
}

export async function ensureKuraHome(): Promise<void> {
  if (!existsSync(KURA_HOME)) {
    await mkdir(KURA_HOME, { recursive: true, mode: 0o700 });
  }
}

export async function readConfig(path: string = PATH_CONFIG): Promise<KuraConfig | null> {
  if (!existsSync(path)) return null;
  const text = await readFile(path, "utf8");
  const raw = Bun.TOML.parse(text) as RawConfig;
  return {
    defaultWallet: raw.default_wallet ?? DEFAULT_CONFIG.defaultWallet,
    defaultChain: raw.default_chain ?? DEFAULT_CONFIG.defaultChain,
    safeThresholdUsd: raw.safe_threshold_usd ?? DEFAULT_CONFIG.safeThresholdUsd,
    daemonPort: raw.daemon_port ?? DEFAULT_CONFIG.daemonPort,
    daemonHost: raw.daemon_host ?? DEFAULT_CONFIG.daemonHost,
    proxyEnabled: raw.proxy_enabled ?? DEFAULT_CONFIG.proxyEnabled,
    proxyPort: raw.proxy_port ?? DEFAULT_CONFIG.proxyPort,
    proxyDomains: raw.proxy_domains ?? DEFAULT_CONFIG.proxyDomains,
    tenderlyAccount: raw.tenderly_account,
    tenderlyProject: raw.tenderly_project,
    networkMode: raw.network_mode ?? inferModeFromChain(raw.default_chain ?? DEFAULT_CONFIG.defaultChain),
  };
}

function inferModeFromChain(chainId: number): "mainnet" | "testnet" {
  // Heuristic for legacy configs without explicit network_mode: derive from
  // the default chain. Known testnet ids → testnet, otherwise mainnet.
  const TESTNET_IDS = new Set<number>([11155111, 10143, 5, 17000, 84532, 421614, 80002]);
  return TESTNET_IDS.has(chainId) ? "testnet" : "mainnet";
}

export async function getConfig(): Promise<KuraConfig> {
  return (await readConfig()) ?? DEFAULT_CONFIG;
}

function tomlStringify(cfg: KuraConfig): string {
  return [
    `default_wallet = ${JSON.stringify(cfg.defaultWallet)}`,
    `default_chain = ${cfg.defaultChain}`,
    `safe_threshold_usd = ${cfg.safeThresholdUsd}`,
    `daemon_port = ${cfg.daemonPort}`,
    `daemon_host = ${JSON.stringify(cfg.daemonHost)}`,
    `proxy_enabled = ${cfg.proxyEnabled}`,
    `proxy_port = ${cfg.proxyPort}`,
    `proxy_domains = [${cfg.proxyDomains.map((d) => JSON.stringify(d)).join(", ")}]`,
    cfg.tenderlyAccount ? `tenderly_account = ${JSON.stringify(cfg.tenderlyAccount)}` : "",
    cfg.tenderlyProject ? `tenderly_project = ${JSON.stringify(cfg.tenderlyProject)}` : "",
    `network_mode = ${JSON.stringify(cfg.networkMode)}`,
    "",
  ].filter((l) => l !== "" || true).join("\n");
}

export async function writeConfig(cfg: KuraConfig, path: string = PATH_CONFIG): Promise<void> {
  await ensureKuraHome();
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, tomlStringify(cfg), { mode: 0o600 });
}

export async function setDefaultWallet(name: string): Promise<void> {
  const cfg = await getConfig();
  if (cfg.defaultWallet === name) return;
  await writeConfig({ ...cfg, defaultWallet: name });
}

interface StateFile {
  wallets: Record<string, WalletProfile>;
  sessions: Record<string, { walletName: string; address: string; chainId: number; connectedAt: number }>;
  lastUpdated: string;
  // Set true once `kura wallet migrate` has rotated all hot wallets onto the new
  // LAContext-gated keychain entries. Pre-migration entries were stored via plain
  // `security` CLI with -T "" ACL (Mac password on read); post-migration entries
  // are stored by kura-signer (Touch ID via LAContext, Mac password fallback).
  biometryMigrated?: boolean;
}

const EMPTY_STATE: StateFile = {
  wallets: {},
  sessions: {},
  lastUpdated: new Date(0).toISOString(),
};

export async function readState(path: string = PATH_STATE): Promise<StateFile> {
  if (!existsSync(path)) return { ...EMPTY_STATE };
  const text = await readFile(path, "utf8");
  try {
    const parsed = JSON.parse(text) as StateFile;
    return {
      wallets: parsed.wallets ?? {},
      sessions: parsed.sessions ?? {},
      lastUpdated: parsed.lastUpdated ?? new Date(0).toISOString(),
      biometryMigrated: parsed.biometryMigrated ?? false,
    };
  } catch {
    return { ...EMPTY_STATE };
  }
}

export async function writeState(state: StateFile, path: string = PATH_STATE): Promise<void> {
  await ensureKuraHome();
  state.lastUpdated = new Date().toISOString();
  // Write to a temp file and rename, so a concurrent reader can never observe a
  // half-written file. readState reports a parse failure as EMPTY_STATE, which
  // callers cannot tell apart from "genuinely empty", so a torn read looks
  // exactly like every wallet and grant having vanished.
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  await rename(tmp, path);
}

// Serializes read-modify-write cycles against state.json. Every mutation loads
// the whole file and writes it back whole (wallets and sessions together), so
// two concurrent mutators each write back the snapshot they read and the loser's
// change disappears. Dapp sessions are what made this reachable: they are
// written on connect and on every dapp-driven chain switch, unlike wallets,
// which only change during interactive setup.
//
// This orders writers within one process. The daemon is the only writer of
// sessions, so that is the race that matters here.
let stateQueue: Promise<unknown> = Promise.resolve();

export function mutateState<T>(
  fn: (state: StateFile) => T | Promise<T>,
  path: string = PATH_STATE,
): Promise<T> {
  const run = async (): Promise<T> => {
    const state = await readState(path);
    const result = await fn(state);
    await writeState(state, path);
    return result;
  };
  // Chain onto the queue regardless of whether the previous mutation settled or
  // threw; one failed write must not wedge every later one.
  const next = stateQueue.then(run, run);
  stateQueue = next.then(
    () => {},
    () => {},
  );
  return next;
}

export async function listWallets(): Promise<WalletProfile[]> {
  const state = await readState();
  return Object.values(state.wallets);
}

export async function isBiometryMigrated(): Promise<boolean> {
  const state = await readState();
  return state.biometryMigrated === true;
}

export async function markBiometryMigrated(): Promise<void> {
  if (await isBiometryMigrated()) return;
  await mutateState((state) => {
    state.biometryMigrated = true;
  });
}

export async function getWallet(name: string): Promise<WalletProfile | null> {
  const state = await readState();
  return state.wallets[name] ?? null;
}

// The agents' wallet is none of his, by name or by address. One that has the
// name from before keeps it.
export async function refuseAgents({ name, address }: Pick<WalletProfile, "name" | "address">): Promise<void> {
  if ((await isAgentsAddress(address)) || isMoneyAddress(address)) throw new Error("this is the address of the agents' wallet: see `kura agents`");
  if (/^agents(\.|$)/i.test(name) && !(await getWallet(name))) throw new Error('the name "agents" is kept for the agents\' wallet: see `kura agents`');
  if (ownMoneyAddresses().some((it) => it.name !== FIRST && it.name === name.toLowerCase()) && !(await getWallet(name))) throw new Error(`the agents have a wallet called ${name}: take another name`);
}

export async function upsertWallet(profile: WalletProfile): Promise<void> {
  await refuseAgents(profile);
  await mutateState((state) => {
    state.wallets[profile.name] = profile;
  });
}

export async function removeWallet(name: string): Promise<void> {
  await mutateState((state) => {
    delete state.wallets[name];
  });
}

export async function listSessions(): Promise<StateFile["sessions"]> {
  const state = await readState();
  return state.sessions;
}

export async function upsertSession(
  origin: string,
  session: StateFile["sessions"][string],
): Promise<void> {
  await mutateState((state) => {
    state.sessions[origin] = session;
  });
}

export async function removeSession(origin: string): Promise<void> {
  await mutateState((state) => {
    delete state.sessions[origin];
  });
}

// Read-check-write in one queued cycle. Doing this as listSessions() followed by
// upsertSession() would leave a window where a revoke lands in between, and the
// write would resurrect the grant the user just destroyed. Returns false when
// the origin has no grant to update.
export async function updateSessionChain(origin: string, chainId: number): Promise<boolean> {
  return mutateState((state) => {
    const session = state.sessions[origin];
    if (!session) return false;
    session.chainId = chainId;
    return true;
  });
}
