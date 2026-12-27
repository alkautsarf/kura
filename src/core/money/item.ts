import pkg from "../../../package.json" with { type: "json" };
import { createHmac, timingSafeEqual } from "node:crypto";
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isAddress } from "viem";
import type { Address } from "../types.ts";
import { moneyWallet, noWallet } from "./key.ts";
import { soundRule } from "./ledger.ts";
import { lockHeld } from "./lock.ts";
import { moneyNetwork } from "./networks.ts";
import { allPurses, FIRST, itemPath, type Purse } from "./purse.ts";
import { MoneyRefusal, type Item, type MoneyReason } from "./types.ts";

// A file, with a seal that only the key of the wallet makes: what is changed in
// it by hand does not count.
export { itemPath };

const sealOf = (text: string, seal: Buffer) => createHmac("sha256", seal).update(text).digest("hex");

export function encode(item: Item, seal: Buffer): string {
  const text = JSON.stringify(item);
  return `${sealOf(text, seal)} ${text}\n`;
}

// Undefined for anything that is not whole.
export function decode(value: string, seal: Buffer): Item | undefined {
  const [, given, text] = /^([0-9a-f]{64}) (\{.*\})\n$/.exec(value) ?? [];
  if (!given || !text || !timingSafeEqual(Buffer.from(given, "hex"), Buffer.from(sealOf(text, seal), "hex"))) return undefined;
  try {
    const item = JSON.parse(text) as Item;
    const sound = item.v === 1 && isAddress(item.address) && soundRule(item) && Number.isSafeInteger(item.sum) && Number.isSafeInteger(item.setAt)
      && [item.next, item.slots, item.taken ?? []].every((list) => list.every((pair) => pair.length === 2 && pair.every(Number.isSafeInteger)))
      && (item.offers ?? []).every(([, fee, tip]) => BigInt(fee) >= 0n && BigInt(tip) >= 0n) && (item.lostAt === undefined || Number.isSafeInteger(item.lostAt))
      && item.open.every(([, , , , raw, cents, x, nonce = 0]) => BigInt(raw) >= 0n && [cents, x, nonce].every(Number.isSafeInteger));
    return sound ? item : undefined;
  } catch {
    return undefined;
  }
}

// `latest`: another one on the disk is an older one put back, or somebody else's.
export const forgetItem = (): void => { for (const it of allPurses()) it.latest = undefined; };
const onDisk = (of: Purse): string | undefined => { try { return readFileSync(itemPath(of), "utf8"); } catch (err) { if ((err as { code?: string }).code === "ENOENT") return undefined; throw err; } };

export async function readItem(of: Purse): Promise<Item | "missing" | "unreadable"> {
  const wallet = await moneyWallet(of);
  if (!wallet) return "missing";
  let value: string | undefined;
  try {
    value = onDisk(of);
  } catch {
    return "unreadable";
  }
  if (value === undefined) return "missing";
  const item = of.latest === undefined || value === of.latest ? decode(value, wallet.seal) : undefined;
  if (item && lockHeld()) of.latest = value;
  return item ?? "unreadable";
}

// Throws when it is not on the disk afterwards, word for word: then nothing
// may be signed. One that could not be read again is not written. `anew`: over
// whatever lies there, which only the user's finger allows.
export async function writeItem(of: Purse, item: Item, anew = false): Promise<void> {
  const path = itemPath(of), wallet = await moneyWallet(of);
  if (!wallet) throw new MoneyRefusal("no_such_wallet", noWallet(of));
  // A count is written only where it belongs.
  if (item.address !== wallet.address) throw new MoneyRefusal("unreachable", "this is the count of another wallet, so nothing was signed");
  const value = encode(item, wallet.seal);
  if (!decode(value, wallet.seal)) throw new MoneyRefusal("unreadable", "this is more than kura can count");
  try {
    if (!anew && of.latest !== undefined && onDisk(of) !== of.latest) throw new Error("something else changed it");
    const tmp = `${path}.tmp`, file = openSync(tmp, "w", 0o600);
    try {
      writeFileSync(file, value);
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(tmp, path);
    if (readFileSync(path, "utf8") !== value) throw new Error("it reads differently");
  } catch (err) {
    throw new MoneyRefusal("unreachable", `the count could not be written, so nothing was signed: ${(err as Error).message}`);
  }
  of.latest = value;
}

// --- whether the rule counts -----------------------------------------------

export interface Facts {
  // The one of the key.
  address: Address;
  // The agents' wallet for test networks, which stops both.
  agents: { stopped: boolean; stoppedAt?: string };
  // The time of the newest block, and of this Mac. In seconds.
  block: number;
  mac: number;
  // The counts of transactions as the networks have them now.
  counts: [chain: number, count: number][];
}

export const OVER = "the time the user gave is over";
const AGAIN = "the user sets the limit again with kura agents limit";

export const lost = (item: "missing" | "unreadable"): string => (item === "missing"
  ? `the count of the agents' real money is gone: ${AGAIN}`
  : `the count of the agents' real money cannot be read: ${AGAIN}`);

// The networks whose count is above the one after the last signature: this
// item is an older one, or the key was used without it.
export const behind = (item: Item, counts: Facts["counts"]): number[] => counts.filter(([chain, count]) => count > (item.next.find(([id]) => id === chain)?.[1] ?? 0)).map(([chain]) => chain);

// Why nothing is signed, or undefined when the rule counts.
export function whyOff(item: Item | "missing" | "unreadable", { address, agents, block, mac, counts }: Facts): { reason: MoneyReason; words: string } | undefined {
  const off = (words: string) => ({ reason: "real_networks_off" as const, words });
  if (agents.stopped) return { reason: "stopped", words: "the user stopped the agents' wallet" };
  if (typeof item === "string") return off(lost(item));
  if (item.rule === "off") return off("real networks are off for agents: the user turns them on with kura agents limit");
  if (item.address !== address) return off(`the limit was set for another wallet: ${AGAIN}`);
  if (item.by !== pkg.version) return off("kura was updated: the user has to set the limit again");
  if (item.stop !== (agents.stoppedAt ?? "")) return off(`the agents' wallet was stopped since the limit was set: ${AGAIN}`);
  if (item.until !== undefined && Math.max(block, mac) >= item.until) return off(OVER);
  const [old] = behind(item, counts);
  if (old !== undefined) return off(`${nameOf(old)} counts more transactions than kura signed: ${AGAIN}`);
  return undefined;
}

const nameOf = (id: number) => moneyNetwork(id)?.name ?? `network ${id}`;

// Undefined when he allowed this network.
export const notAllowed = (item: Item, chain: number): string | undefined =>
  (item.on.includes(chain) ? undefined : `${nameOf(chain)} is not one of the networks the user allowed: ${item.on.map(nameOf).join(", ")}`);
