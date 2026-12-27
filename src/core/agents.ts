import { existsSync } from "node:fs";
import { appendFile, readFile, rename, writeFile } from "node:fs/promises";
import { isAddress, isHex } from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import type { MoneyTag } from "./money/purse.ts";
import type { Address } from "./types.ts";
import { ensureKuraHome } from "./config.ts";
import { parkAgentsKey, parkedAgentsKey, readAgentsKey, requireTouchId, writeAgentsKey } from "./keychain.ts";
import { showInvisible } from "./message.ts";
import { PATH_AGENTS, PATH_AGENTS_LOG } from "./paths.ts";

// The wallet agents use without the user, for test networks and local chains
// (networkKind in chains.ts). It is no entry in his list of wallets: nothing
// here takes the name of a wallet, and nothing that does looks here.
export interface AgentsWallet {
  address: Address;
  createdAt: string;
  stopped: boolean;
  // When it was last stopped.
  stoppedAt?: string;
}

// Null when there is none. A file that does not say clearly what it is throws:
// then nothing is signed, and nothing takes its place.
export async function agentsWallet(): Promise<AgentsWallet | null> {
  if (!existsSync(PATH_AGENTS)) return null;
  const broken = new Error(`${PATH_AGENTS} cannot be read`);
  let raw: Partial<AgentsWallet> | null;
  try {
    raw = JSON.parse(await readFile(PATH_AGENTS, "utf8")) as Partial<AgentsWallet> | null;
  } catch {
    throw broken;
  }
  if (!raw || !isAddress(String(raw.address)) || typeof raw.stopped !== "boolean") throw broken;
  return { address: raw.address as Address, createdAt: String(raw.createdAt ?? ""), stopped: raw.stopped, stoppedAt: raw.stoppedAt };
}

// Whether an address is the one of the agents.
export async function isAgentsAddress(address: unknown): Promise<boolean> {
  const wallet = await agentsWallet().catch(() => null);
  return !!wallet && typeof address === "string" && address.toLowerCase() === wallet.address.toLowerCase();
}

async function save(wallet: AgentsWallet): Promise<AgentsWallet> {
  await ensureKuraHome();
  const tmp = `${PATH_AGENTS}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(wallet, null, 2) + "\n", { mode: 0o600 });
  await rename(tmp, PATH_AGENTS);
  return wallet;
}

// Always a new key.
export async function createAgentsWallet(): Promise<AgentsWallet> {
  if (existsSync(PATH_AGENTS)) throw new Error("the agents' wallet is already there: see `kura agents`");
  const key = generatePrivateKey();
  const { address } = privateKeyToAccount(key);
  await writeAgentsKey(address, key);
  await readAccount(address);
  return save({ address, createdAt: new Date().toISOString(), stopped: false });
}

async function made(): Promise<AgentsWallet> {
  const wallet = await agentsWallet();
  if (!wallet) throw new Error("there is no agents' wallet yet: `kura agents create`");
  return wallet;
}

// The file first: it counts from the next signature on. Then the key goes behind
// Touch ID, which is what makes it last.
export async function stopAgents(): Promise<void> {
  await save({ ...(await made()), stopped: true, stoppedAt: new Date().toISOString() });
  await finishStop();
}

// Also for a stop or a start that was cut off half way.
export async function finishStop(): Promise<void> {
  const { address, stopped } = await made();
  if (!stopped || !(await readAgentsKey(address))) return;
  await readAccount(address);
  await parkAgentsKey(address);
}

// False when it was not stopped.
export async function startAgents(): Promise<boolean> {
  const wallet = await made();
  const { address } = wallet;
  const reason = "let agents use their wallet again";
  // His last word counts, also when it came while the finger was asked for.
  const still = async () => {
    if ((await made()).stoppedAt !== wallet.stoppedAt) throw new Error("it was stopped again in the meantime");
  };
  if (await readAgentsKey(address)) {
    if (!wallet.stopped) return false;
    if (!(await requireTouchId(reason))) throw new Error("not started");
    await still();
  } else {
    const key = await parkedAgentsKey(address, reason).catch((err: Error) => { throw /cancelled/.test(err.message) ? new Error("not started") : err; });
    if (!key || !isHex(key) || privateKeyToAccount(key).address !== address) throw new Error("the key of the agents' wallet is not in the Keychain");
    await still();
    await writeAgentsKey(address, key);
  }
  await readAccount(address);
  await still().catch(async (err) => { await finishStop(); throw err; });
  await save({ ...wallet, stopped: false });
  return true;
}

// Read for each signature and not kept.
export const agentsAccount = (wallet: AgentsWallet): Promise<PrivateKeyAccount> => readAccount(wallet.address);

async function readAccount(address: Address): Promise<PrivateKeyAccount> {
  const key = await readAgentsKey(address);
  if (!key) throw new Error("the key of the agents' wallet is not in the Keychain");
  const account = privateKeyToAccount(key);
  if (account.address !== address) throw new Error("the key in the Keychain is not the one of the agents' wallet");
  return account;
}

// Whoever asks says who he is. The name is shown and kept, never looked up.
export function agentName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  return /^[\p{L}\p{N} ._\-:/@#]{1,40}$/u.test(trimmed) && showInvisible(trimmed) === trimmed ? trimmed : null;
}

// --- what the agents did ---------------------------------------------------

// In a file of its own: the audit log is about the user's wallets, and his
// window reads from it where he sent something before.
export interface AgentsEntry {
  ts: string;
  agent: string;
  site?: string;
  // Not for a connect or a message: those belong to no network.
  chainId?: number;
  // made: a wallet for real money, by the user.
  did: "connected" | "signed" | "sent" | "refused" | "made";
  what: string;
  txHash?: string;
  reason?: string;
  // Only of the wallet for real money, amounts in dollars. For reading: nothing
  // is decided by it.
  wallet?: MoneyTag;
  // Counted.
  usd?: number;
  // What left minus what came back, and the fee as it was in the end.
  gone?: number;
  fee?: number;
  // Who was paid.
  to?: Address;
  // The contract that got it and gave nothing with a price back.
  into?: Address;
  // The tokens that came in.
  got?: Address[];
  // The end of a signature or of an approval at Permit2, in seconds.
  until?: number;
  allowed?: [token: Address, spender: Address, raw: string];
  // The number of the transaction, or of the permit at its token.
  nonce?: number;
}

export async function logAgents(entry: Omit<AgentsEntry, "ts">): Promise<void> {
  await ensureKuraHome();
  await appendFile(PATH_AGENTS_LOG, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n", { mode: 0o600 });
}

export async function readAgentsLog(): Promise<AgentsEntry[]> {
  if (!existsSync(PATH_AGENTS_LOG)) return [];
  const all: AgentsEntry[] = [], at = new Map<string, number>();
  for (const line of (await readFile(PATH_AGENTS_LOG, "utf8")).split("\n")) {
    let entry: AgentsEntry;
    try { if (!line) continue; entry = JSON.parse(line) as AgentsEntry; } catch { continue; }
    // A second line about a transaction says what became of it.
    const { txHash } = entry ?? {}, before = txHash === undefined ? undefined : at.get(txHash);
    if (before !== undefined) { all[before] = { ...entry, ts: all[before]!.ts }; continue; }
    if (txHash !== undefined) at.set(txHash, all.length);
    all.push(entry);
  }
  return all;
}
