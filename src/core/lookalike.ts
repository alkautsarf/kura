import { agentsWallet, readAgentsLog } from "./agents.ts";
import { readAudit } from "./audit-log.ts";
import { networkKind } from "./chains.ts";
import { listWallets } from "./config.ts";
import { ownMoneyAddress } from "./money/key.ts";
import type { RiskFinding } from "./types.ts";

// Most places show an address as 0x1234...abcd. Two that are the same there and
// differ in the middle are told apart here.
const hex = (address: string) => address.toLowerCase().replace(/^0x/, "");
export function alike(one: string, other: string): boolean {
  const [a, b] = [hex(one), hex(other)];
  return a.length === 40 && b.length === 40 && a !== b && a.slice(0, 3) === b.slice(0, 3) && a.slice(-3) === b.slice(-3);
}

export interface Known { address: string; name?: string }

// The user's wallets and those of the agents.
export async function ownAddresses(): Promise<Known[]> {
  const [wallets, agents] = await Promise.all([listWallets().catch(() => []), agentsWallet().catch(() => null)]);
  const money = ownMoneyAddress();
  return [
    ...wallets.map(({ name, address }) => ({ address, name: `the wallet ${name}` })),
    ...(agents ? [{ address: agents.address, name: "the agents' test wallet" }] : []),
    ...(money ? [{ address: money, name: "the agents' wallet for real money" }] : []),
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
  return [...sent, ...agents.flatMap((e) => (e.wallet === "money" && e.did !== "refused" && e.to) || [])];
}
