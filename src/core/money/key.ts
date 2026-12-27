import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import type { Address, Hex } from "../types.ts";
import { entry, itemPath, keep, place } from "./programs.ts";
import { MoneyRefusal } from "./types.ts";

export const NO_WALLET = "there is no agents' wallet for real money: `kura agents money create`";

// One fixed place, so there is only ever one key, and its address follows from
// it. Written once, never moved: also a stopped wallet has to take back what it allowed.
const SERVICE = "kura-agents-money", ACCOUNT = "key";

async function readKey(): Promise<Hex | null> {
  const key = await entry(SERVICE, ACCOUNT, (value) => (/^0x[0-9a-f]{64}$/.test(value) ? (value as Hex) : undefined));
  if (key === "unreadable") throw new MoneyRefusal("unreachable", "the key of the agents' real money cannot be read: try again");
  return key === "missing" ? null : key;
}

// What is kept of the key while kura runs: its address, and what seals the
// count (item.ts). Neither can sign.
export interface Known { address: Address; seal: Buffer }
let known: Known | undefined;
export const forgetKey = (): void => { known = undefined; };
// Without asking the Keychain. As long as nobody needed the key, the count says
// whose it is.
export function ownMoneyAddress(): string | undefined {
  if (known) return known.address;
  try { return /"address":"(0x[0-9a-fA-F]{40})"/.exec(readFileSync(itemPath(), "utf8"))?.[1]; } catch { return undefined; }
}
export const isMoneyAddress = (address: unknown): boolean => typeof address === "string" && address.toLowerCase() === ownMoneyAddress()?.toLowerCase();
const know = (key: Hex): Known => (known = {
  address: privateKeyToAccount(key).address,
  seal: createHmac("sha256", Buffer.from(key.slice(2), "hex")).update("kura agents money count v1").digest(),
});

// Null when there is no wallet yet.
export async function moneyWallet(): Promise<Known | null> {
  place();
  if (known) return known;
  const key = await readKey();
  return key && know(key);
}
export const moneyAddress = async (): Promise<Address | null> => (await moneyWallet())?.address ?? null;

export async function makeKey(): Promise<Address> {
  if (await readKey()) throw new MoneyRefusal("bad_request", "the agents' wallet for real money is already there: see `kura agents money`");
  const key = generatePrivateKey();
  await keep(SERVICE, ACCOUNT, "kura wallet of the agents for real money", key);
  return know(key).address;
}

// Read for each signature and not kept.
export async function moneyAccount(address: Address): Promise<PrivateKeyAccount> {
  const key = await readKey();
  if (!key) throw new MoneyRefusal("no_such_wallet", NO_WALLET);
  const account = privateKeyToAccount(key);
  if (account.address !== address) throw new MoneyRefusal("no_such_wallet", "the key in the Keychain is not the one of this wallet");
  return account;
}
