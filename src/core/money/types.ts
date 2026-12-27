import type { Hex } from "viem";
import type { Address, RiskFinding } from "../types.ts";

// Amounts of money are whole cents, moments are seconds.

export type RuleKind = "off" | "limit" | "none";
export interface Rule {
  rule: RuleKind;
  daily?: number;
  total?: number;
  // The networks it holds on, and when it ends by itself.
  on: number[];
  until?: number;
}

// What is signed and can still happen.
// t: a transaction, x its number.
// a: an allowance of a token, x the number of the transaction that gave it. One
//    that kura found on the network has -1, and since is the block it was seen in.
// p: a permit nobody handed in yet, x its deadline, since its number at the token.
// s: what ends by itself, at x: an allowance at Permit2, or without a token
//    other signatures, and then raw is how many.
export type Open = [kind: "t" | "a" | "p" | "s", chain: number, token: string, spender: string, raw: string, cents: number, x: number, since?: number];

// The rule and the count, kept in one file.
export interface Item extends Rule {
  v: 1;
  // The version of kura that set the rule.
  by: string;
  address: Address;
  setAt: number;
  // `stoppedAt` of the agents' wallet when it was set, or "".
  stop: string;
  // The number after the last one signed, by network.
  next: [chain: number, count: number][];
  // What went since a total was first set, or since --anew.
  sum: number;
  totalled?: true;
  slots: [slot: number, cents: number][];
  // Of that, what others took by an allowance, without a transaction of this wallet.
  taken?: [slot: number, cents: number][];
  open: Open[];
  // When the count was lost: for a day nobody knows what went before.
  lostAt?: number;
  // The fee and the tip the last transaction offers, by network: one that takes its place offers more.
  offers?: [chain: number, fee: string, tip: string][];
}

// An allowance that a call or a signature gives.
// `until`: it lies at Permit2 and ends by itself. `nonce`: the number of a permit.
// `added`: it comes on top of the one before.
export interface Allowance { token: Address; spender: Address; raw: bigint; cents: number; until?: number; nonce?: number; added?: true }

// The most that a transaction or a signature can cost, without the fee.
export interface Cost {
  cents: number;
  allows: Allowance[];
  // Until when a signature can be used.
  until?: number;
  // One sentence for the log and the answer: "Swap 10 USDC for ETH".
  what: string;
  // What kura could not judge: "got 1 NFT, kura knows no price for it".
  note?: string;
}

export interface MoneyTx {
  chainId: number;
  from: Address;
  // null makes a contract.
  to: Address | null;
  data: Hex;
  value: bigint;
  gas: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  nonce: number;
}

export type MoneyReason =
  | "limit" | "unlimited" | "no_price" | "bad_trade"
  | "real_networks_off" | "no_such_wallet" | "stopped" | "unknown_network" | "would_fail" | "unreachable"
  | "unreadable" | "danger" | "bad_agent" | "bad_request" | "not_supported";

export class MoneyRefusal extends Error {
  constructor(readonly reason: MoneyReason, message: string, readonly more: { countedUsd?: number; leftUsd?: number; freeAt?: string; instead?: { to: Address; call: string; args: unknown[] }[]; data?: Hex; findings?: RiskFinding[]; wallets?: string[] } = {}) {
    super(message);
  }
}

// GET /agents/money
export interface MoneyStatus {
  // Which one this is, and all there are.
  name: string;
  names: string[];
  // Of the others, what agents may still do with them, as it is written down. `open`: cents of approvals.
  others?: { name: string; rule: Rule; open: number }[];
  exists: boolean;
  address?: Address;
  // Why nothing is signed, in words, when a rule is set and does not count.
  off?: string;
  // He stopped the agents' wallet, and it has to go on before a rule can be set.
  stopped?: true;
  // The count was lost: a day of any daily limit counts as used up.
  lost?: true;
  rule: Rule;
  usedDay: number;
  // Since a total was first set: a new one goes on from there.
  usedAll: number;
  left?: number;
  freeAt?: number;
  // Really gone in the last 24 hours, and what went into contracts that gave nothing with a price back.
  gone: number;
  into: number;
  holdings: { chainId: number; symbol: string; amount: string; cents?: number; money: boolean }[];
  open: { chainId: number; symbol: string; amount: string; spender: Address; cents: number; until?: number }[];
  // What else can still happen, a sentence for each.
  usable: string[];
  // Transactions that no block took yet: close ends them too.
  waiting?: number;
  // Whether `holdings` is all there is of the money, with its price.
  whole?: true;
  // The daemon could not find something out: the rest is as good as it gets.
  error?: string;
}
