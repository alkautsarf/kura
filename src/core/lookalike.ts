import { toFunctionSelector } from "viem";
import { agentsWallet, readAgentsLog } from "./agents.ts";
import { readAudit } from "./audit-log.ts";
import { networkKind } from "./chains.ts";
import { listWallets } from "./config.ts";
import { ownMoneyAddresses } from "./money/key.ts";
import { FIRST, nameIn } from "./money/purse.ts";
import type { RiskFinding } from "./types.ts";

// Most places show an address as 0x1234...abcd. Two that are the same there and
// differ in the middle are told apart here.
const hex = (address: string) => address.toLowerCase().replace(/^0x/, "");
export function alike(one: string, other: string): boolean {
  const [a, b] = [hex(one), hex(other)];
  return a.length === 40 && b.length === 40 && a !== b && a.slice(0, 3) === b.slice(0, 3) && a.slice(-3) === b.slice(-3);
}

// Every address that a call names, wherever it stands: the one who gets what a swap
// gives, an operator, somebody inside of a multicall. Some of it is no address but
// a number: nothing known looks like that.
export function namedIn(data: string): string[] {
  const found = new Set<string>(), text = data.toLowerCase();
  // A call inside of another one begins 4 bytes later than a word would.
  for (let i = 2; i + 64 <= text.length; i += 8) {
    const word = text.slice(i, i + 64);
    if (/^0{24}(?!000)/.test(word)) found.add(`0x${word.slice(24)}`);
  }
  return [...found];
}
// The same for typed data, as it was given: text or already read.
export function namedInTyped(data: unknown): string[] {
  let read = data;
  if (typeof data === "string") try { read = JSON.parse(data); } catch { return []; }
  const all = (JSON.stringify(read) ?? "").match(/0x[0-9a-fA-F]{40,}/g) ?? [];
  return [...new Set(all.flatMap((it) => (it.length === 42 ? [it.toLowerCase()] : namedIn(it))))];
}

// Calls that only take a permission back, by the word that has to be zero for it.
const BACK = new Map(Object.entries({
  "approve(address,uint256)": 1, "approve(address,address,uint160,uint48)": 2, "setApprovalForAll(address,bool)": 1,
  "allow(address,bool)": 1, "setAuthorization(address,bool)": 1, "setOperator(address,bool)": 1, "approveDelegation(address,uint256)": 1,
  "decreaseAllowance(address,uint256)": -1, "decreaseApproval(address,uint256)": -1, "cancelAuthorization(address,bytes32,uint8,bytes32,bytes32)": -1,
  "lockdown((address,address)[])": -1, "invalidateNonces(address,address,uint48)": -1, "invalidateUnorderedNonces(uint256,uint256)": -1,
}).map(([signature, word]) => [toFunctionSelector(`function ${signature}`) as string, word]));
export function takesBack(data: string, value: bigint | undefined): boolean {
  const word = BACK.get(data.slice(0, 10).toLowerCase()), at = 10 + 64 * (word ?? 0);
  return value === 0n && word !== undefined && (word < 0 || /^0{64}$/.test(data.slice(at, at + 64)));
}

export interface Known { address: string; name?: string }

// The user's wallets and those of the agents.
export async function ownAddresses(): Promise<Known[]> {
  const [wallets, agents] = await Promise.all([listWallets().catch(() => []), agentsWallet().catch(() => null)]);
  return [
    ...wallets.map(({ name, address }) => ({ address, name: `the wallet ${name}` })),
    ...(agents ? [{ address: agents.address, name: "the agents' test wallet" }] : []),
    ...ownMoneyAddresses().map(({ name, address }) => ({ address, name: `the agents' wallet for real money${name === FIRST ? "" : `, ${name}`}` })),
  ];
}

// The one that this address could be taken for: first of all one of his own, then
// one that was paid. That an address was paid does not make it the right one.
export function lookalikeOf(address: string, own: Known[], paid: Iterable<string> = []): Known | undefined {
  if (own.some((it) => hex(it.address) === hex(address))) return undefined;
  const found = own.find((it) => alike(address, it.address)) ?? [...paid].filter((it) => alike(address, it)).map((it) => ({ address: it }))[0];
  return found && { ...found };
}

// What the user reads about the first of these addresses that has one.
export async function lookalikeFinding(chainId: number, who: (string | null | undefined)[]): Promise<RiskFinding | undefined> {
  const [own, paid] = await Promise.all([ownAddresses(), paidBefore(chainId)]);
  for (const address of who) {
    const like = address && lookalikeOf(address, own, paid);
    if (!like) continue;
    const message = like.name ? `${address} only looks like ${like.name}, which is ${like.address}. It is another address`
      : `${address} starts and ends like ${like.address}, which was paid before, and is another address. Compare it with where you have it from, not with the history`;
    return { id: "lookalike", level: "danger", message };
  }
  return undefined;
}

// Where the wallets sent something before, from the log of what was signed. On a
// real network only what went out on one counts.
export async function sentToBefore(chainId: number): Promise<Set<string>> {
  const real = networkKind(chainId) === "real";
  const events = (await readAudit({ type: "tx_signed" }).catch(() => [])).filter((e) => !real || networkKind(Number(e.payload.chainId)) === "real");
  return new Set(events.map((e) => String(e.payload.recipient ?? e.payload.to ?? "").toLowerCase()));
}

// The same, with those that agents paid with real money.
export async function paidBefore(chainId: number): Promise<string[]> {
  const [sent, agents] = await Promise.all([sentToBefore(chainId), readAgentsLog().catch(() => [])]);
  return [...sent, ...agents.flatMap((e) => (nameIn(e.wallet) && e.did !== "refused" && e.to) || [])];
}
