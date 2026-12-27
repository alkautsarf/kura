import { existsSync, statSync } from "node:fs";
import { readFile, writeFile, rename } from "node:fs/promises";
import { readAlchemyKey, readAnkrKey, readPassword } from "./keychain.ts";
import { getKnownChain, reloadHotChains, ALCHEMY_PLACEHOLDER } from "./chains.ts";
import { ensureKuraHome } from "./config.ts";
import { leaveOut } from "./error-words.ts";
import { PATH_CHAINS, PATH_RPC } from "./paths.ts";
import type { KuraChainConfig, RpcRoute } from "./types.ts";

// ---------------------------------------------------------------------------
// RPC routing, read at runtime from ~/.kura/rpc.toml:
//
//   provider = "auto"          # auto (free public addresses, Ankr behind a lone one) | public | ankr | alchemy
//   [overrides]
//   "1" = "https://example-node/${ANKR}"          # placeholders: ${ANKR} ${ALCHEMY}
//   "8453" = "keychain:dev.rpc.quicknode:rpc-url" # whole URL stored in the keychain
//
// The file is re-read whenever its mtime changes, so `kura rpc set ...` (or a
// hand edit) takes effect on the running daemon's next request.
// ---------------------------------------------------------------------------

export type RpcProvider = "auto" | "public" | "ankr" | "alchemy";
export const RPC_PROVIDERS: RpcProvider[] = ["auto", "public", "ankr", "alchemy"];

export interface RpcSettings {
  provider: RpcProvider;
  overrides: Record<string, string>;
}

const DEFAULT_SETTINGS: RpcSettings = { provider: "auto", overrides: {} };

let settings: RpcSettings = DEFAULT_SETTINGS;
let settingsMtime = -1;
let chainsMtime = -1;
let settingsGeneration = 0;
let lastStatAt = 0;
const STAT_THROTTLE_MS = 1_000;

function currentMtime(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0; // ENOENT: no rpc.toml, defaults apply
  }
}

export async function readRpcSettings(path: string = PATH_RPC): Promise<RpcSettings> {
  if (!existsSync(path)) return { ...DEFAULT_SETTINGS, overrides: {} };
  try {
    const raw = Bun.TOML.parse(await readFile(path, "utf8")) as { provider?: string; overrides?: Record<string, unknown> };
    const provider = RPC_PROVIDERS.includes(raw.provider as RpcProvider) ? (raw.provider as RpcProvider) : "auto";
    const overrides: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw.overrides ?? {})) if (typeof v === "string" && v.trim()) overrides[String(k)] = v.trim();
    return { provider, overrides };
  } catch {
    return { ...DEFAULT_SETTINGS, overrides: {} };
  }
}

export async function writeRpcSettings(next: RpcSettings, path: string = PATH_RPC): Promise<void> {
  await ensureKuraHome();
  const lines = [
    "# kura RPC routing. Edit freely or use `kura rpc`; the daemon picks changes up live.",
    `provider = ${JSON.stringify(next.provider)}`,
    "",
    "[overrides]",
    ...Object.entries(next.overrides)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([id, url]) => `${JSON.stringify(id)} = ${JSON.stringify(url)}`),
    "",
  ];
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, lines.join("\n"), { mode: 0o600 });
  await rename(tmp, path);
}

/**
 * Reloads rpc.toml and chains.toml if they changed (stat throttled to once a
 * second, unless `now` is set). Every change bumps a generation counter that
 * consumers compare against the one they built with, so no caller can swallow
 * the change for another. A change of rpc.toml also clears the cached provider
 * keys, so a rotated key is picked up too.
 */
export async function refreshRpcSettings({ now = false } = {}): Promise<void> {
  if (!now && settingsMtime !== -1 && Date.now() - lastStatAt < STAT_THROTTLE_MS) return;
  lastStatAt = Date.now();
  const c = currentMtime(PATH_CHAINS);
  if (c !== chainsMtime) {
    await reloadHotChains().catch(() => {});
    if (chainsMtime !== -1) settingsGeneration++;
    chainsMtime = c;
  }
  const m = currentMtime(PATH_RPC);
  if (m === settingsMtime) return;
  settings = await readRpcSettings();
  if (settingsMtime !== -1) {
    settingsGeneration++;
    clearProviderKeys();
  }
  settingsMtime = m;
}

/** Bumps whenever rpc.toml or chains.toml changes; cache owners rebuild when it moves. */
export function rpcSettingsGeneration(): number {
  return settingsGeneration;
}

export function getRpcSettings(): RpcSettings {
  return settings;
}

// ---------------------------------------------------------------------------
// Provider keys (keychain, cached; cleared on clearProviderKeys)
// ---------------------------------------------------------------------------

// A found key is cached for the process; a missing key (or a failed keychain
// read) is retried after MISS_TTL_MS, so adding a key later needs no restart.
const MISS_TTL_MS = 60_000;
interface KeySlot { value: string | null; at: number }
let ankrKey: KeySlot | undefined;
let alchemyKey: KeySlot | undefined;

function fresh(slot: KeySlot | undefined): slot is KeySlot {
  return !!slot && (slot.value !== null || Date.now() - slot.at < MISS_TTL_MS);
}

export async function getAnkrKey(): Promise<string | null> {
  if (!fresh(ankrKey)) ankrKey = { value: await readAnkrKey().catch(() => null), at: Date.now() };
  return ankrKey.value;
}

export async function getAlchemyKeyOrNull(): Promise<string | null> {
  if (!fresh(alchemyKey)) alchemyKey = { value: await readAlchemyKey().catch(() => null), at: Date.now() };
  return alchemyKey.value;
}

export function clearProviderKeys(): void {
  ankrKey = undefined;
  alchemyKey = undefined;
}

const ANKR_PLACEHOLDER = "${ANKR}";

// Throws instead of returning null: an override the user configured (often a
// private RPC for sending) must never silently fall back to a public one.
async function expandOverride(chainId: number, value: string): Promise<string> {
  const fail = (why: string): never => {
    throw new Error(`rpc override for chain ${chainId} unusable: ${why} (fix or remove with \`kura rpc unset ${chainId}\`)`);
  };
  let url = value;
  if (url.startsWith("keychain:")) {
    const [, service, account = "rpc-url"] = url.split(":");
    if (!service) fail("empty keychain service");
    const stored = await readPassword(service!, account).catch(() => null);
    if (!stored) fail("its keychain item is not readable");
    url = stored!.trim();
  }
  if (url.includes(ANKR_PLACEHOLDER)) {
    const k = await getAnkrKey();
    if (!k) fail("no Ankr key in keychain (dev.rpc.ankr)");
    url = url.replaceAll(ANKR_PLACEHOLDER, k!);
  }
  if (url.includes(ALCHEMY_PLACEHOLDER)) {
    const k = await getAlchemyKeyOrNull();
    if (!k) fail("no Alchemy key in keychain (dev.api.alchemy)");
    url = url.replaceAll(ALCHEMY_PLACEHOLDER, k!);
  }
  if (!/^https?:\/\//.test(url)) fail("not an http(s) URL");
  return url;
}

/**
 * Who is asked about a chain, first to last: a per-chain override alone, else
 * what the provider setting says. auto = the network's free public addresses,
 * and where there is only one of them the Ankr key behind it. A chain without
 * public addresses has the one from chains.toml.
 */
export async function chainRoutes(chain: KuraChainConfig): Promise<RpcRoute[]> {
  const routes = await routesOf(chain);
  for (const { url } of routes) leaveOut(url);
  return routes;
}

/** The first of them, for display and for callers that need just one. */
export async function resolveChainRpcUrl(chain: KuraChainConfig): Promise<string> {
  return (await chainRoutes(chain))[0]!.url;
}

const WHO: [string, string][] = [["ankr.com", "Ankr"], ["alchemy.com", "Alchemy"], ["publicnode.com", "PublicNode"]];
function whoRuns(url: string): string {
  const host = new URL(url).hostname;
  return WHO.find(([domain]) => host === domain || host.endsWith(`.${domain}`))?.[1] ?? host;
}

// The way through the Ankr key, for what the public addresses do not have.
export async function ankrUrl(chainId: number): Promise<string | null> {
  const chain = getKnownChain(chainId);
  if (!chain?.ankrChain || !(await ankrEnabled()) || getRpcSettings().provider === "public") return null;
  const url = `https://rpc.ankr.com/${chain.ankrChain}/${await getAnkrKey()}`;
  leaveOut(url);
  return url;
}

async function routesOf(chain: KuraChainConfig): Promise<RpcRoute[]> {
  await refreshRpcSettings();
  const { provider, overrides } = getRpcSettings();
  const override = overrides[String(chain.id)];
  const only = (url: string): RpcRoute[] => [{ url, by: whoRuns(url) }];
  if (override) return only(await expandOverride(chain.id, override));
  const ankr = async (): Promise<RpcRoute[]> => {
    const k = chain.ankrChain && (await getAnkrKey());
    return k ? only(`https://rpc.ankr.com/${chain.ankrChain}/${k}`) : [];
  };
  const open = chain.publicRpcs ?? [];
  if (provider === "public" && open.length) return open;
  if (provider === "auto" && open.length) return open.length > 1 ? open : [...open, ...(await ankr()).map((r) => ({ ...r, paid: true }))];
  if (provider === "ankr" && chain.ankrChain) {
    const found = await ankr();
    if (!found.length) throw new Error(`provider is ankr but no Ankr key in keychain (dev.rpc.ankr)`);
    return found;
  }
  if (!chain.rpcUrl.includes(ALCHEMY_PLACEHOLDER)) return only(chain.rpcUrl);
  const alchemy = await getAlchemyKeyOrNull();
  if (!alchemy) throw new Error(`no RPC for ${chain.name}: no Alchemy key in keychain (dev.api.alchemy)`);
  return only(chain.rpcUrl.replace(ALCHEMY_PLACEHOLDER, alchemy));
}

/** Redacts API keys in a URL for display. */
export function redactUrl(url: string): string {
  const open = url.replace(/^(https?:\/\/)[^/?#]*@/i, "$1…@");
  const [, host = "", rest = ""] = /^(https?:\/\/[^/?#]*)?(.*)$/i.exec(open) ?? [];
  return host + rest.replace(/([A-Za-z0-9_-]{20,})/g, (m) => `${m.slice(0, 4)}…${m.slice(-2)}`);
}

// ---------------------------------------------------------------------------
// Ankr Advanced API (which tokens there are, prices, history). Skipped when
// provider = alchemy.
// ---------------------------------------------------------------------------

export async function ankrAdvanced<T>(method: string, params: Record<string, unknown>, timeoutMs = 8_000, own?: string): Promise<T> {
  const key = own ?? (await getAnkrKey());
  if (!key) throw new Error("no ankr key");
  const resp = await fetch(`https://rpc.ankr.com/multichain/${key}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!resp.ok) throw Object.assign(new Error(`ankr ${method} ${resp.status}`), { status: resp.status });
  const json = (await resp.json()) as { result?: T; error?: { message: string } };
  if (json.error) throw new Error(`ankr ${method}: ${json.error.message}`);
  return json.result as T;
}

export async function ankrEnabled(): Promise<boolean> {
  await refreshRpcSettings();
  if (getRpcSettings().provider === "alchemy") return false;
  return !!(await getAnkrKey());
}

export async function hasAnkrAdvanced(chainId: number): Promise<string | null> {
  const chain = getKnownChain(chainId);
  if (!chain?.ankrAdvanced) return null;
  return (await ankrEnabled()) ? chain.ankrAdvanced : null;
}
