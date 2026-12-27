import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import type { Address, Hex } from "../types.ts";
import { entry, keep } from "./programs.ts";
import { allPurses, FIRST, itemPath, namesSeen, purse, type Purse } from "./purse.ts";
import { MoneyRefusal } from "./types.ts";

// Whoever named none, where all there are have a name, has to say which one.
export function noWallet({ name }: Pick<Purse, "name">): string {
  if (name !== FIRST) return `the agents have no wallet "${name}" for real money: \`kura agents money\` names those there are`;
  const others = ownMoneyAddresses().map((it) => it.name).filter((it) => it !== FIRST);
  return others.length ? `the agents' wallets for real money have names: say which one with --wallet, ${others.join(" or ")}` : "there is no agents' wallet for real money: `kura agents money create`";
}

// One fixed place for each, so there is only ever one key of a name, and the
// address follows from it. Written once, never moved: also a stopped wallet has
// to take back what it allowed.
const SERVICE = "kura-agents-money";

async function readKey(of: Purse): Promise<Hex | null> {
  const key = await entry(SERVICE, of.account, (value) => (/^0x[0-9a-f]{64}$/.test(value) ? (value as Hex) : undefined));
  if (key === "unreadable") throw new MoneyRefusal("unreachable", "the key of the agents' real money cannot be read: try again");
  return key === "missing" ? null : key;
}

export type Known = NonNullable<Purse["known"]>;
export const forgetKey = (): void => { for (const it of allPurses()) it.known = undefined; };

// All of them, without asking the Keychain. As long as nobody needed a key, the
// count says whose it is.
export function ownMoneyAddresses(): { name: string; address: string }[] {
  let names: string[];
  try { names = namesSeen(); } catch { return []; }
  return names.flatMap((name) => {
    const it = purse(name);
    if (it.known) return [{ name, address: it.known.address }];
    try { const [, address] = /"address":"(0x[0-9a-fA-F]{40})"/.exec(readFileSync(itemPath(it), "utf8")) ?? []; return address ? [{ name, address }] : []; } catch { return []; }
  });
}
export const isMoneyAddress = (address: unknown): boolean => typeof address === "string" && ownMoneyAddresses().some((it) => it.address.toLowerCase() === address.toLowerCase());

// The name is in what seals the count, so none can stand in for another one.
const know = (of: Purse, key: Hex): Known => (of.known = {
  address: privateKeyToAccount(key).address,
  seal: createHmac("sha256", Buffer.from(key.slice(2), "hex")).update(`kura agents money count v1${of.name === FIRST ? "" : ` ${of.name}`}`).digest(),
});

// Null when there is no wallet of this name yet.
export async function moneyWallet(of: Purse): Promise<Known | null> {
  // Throws where there is none at all.
  itemPath(of);
  if (of.known) return of.known;
  const key = await readKey(of);
  return key && know(of, key);
}
export const moneyAddress = async (of: Purse): Promise<Address | null> => (await moneyWallet(of))?.address ?? null;

export async function makeKey(of: Purse): Promise<Address> {
  if (await readKey(of)) throw new MoneyRefusal("bad_request", "this agents' wallet for real money is already there: see `kura agents money`");
  const key = generatePrivateKey();
  await keep(SERVICE, of.account, `kura wallet of the agents for real money${of.name === FIRST ? "" : `, ${of.name}`}`, key);
  return know(of, key).address;
}

// Read for each signature and not kept.
export async function moneyAccount(of: Purse, address: Address): Promise<PrivateKeyAccount> {
  const key = await readKey(of);
  if (!key) throw new MoneyRefusal("no_such_wallet", noWallet(of));
  const account = privateKeyToAccount(key);
  if (account.address !== address) throw new MoneyRefusal("no_such_wallet", "the key in the Keychain is not the one of this wallet");
  return account;
}
