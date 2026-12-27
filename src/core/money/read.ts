import { decodeFunctionData, encodeFunctionData, erc20Abi, parseAbi, toFunctionSelector, type AbiFunction, type Hex } from "viem";
import { fmtAddr } from "../../cli/format.ts";
import { getKnownChain } from "../chains.ts";
import { sentAlong } from "../decode-tx.ts";
import { getContractLabel, isPermit2, isUnlimited } from "../token-meta.ts";
import type { Address } from "../types.ts";
import { moneyToken } from "./networks.ts";
import { amountOf, answered, asNothing, centsOf, COIN, networkOf, reader, same, tokenOf, type Around, type Token } from "./price.ts";
import { MoneyRefusal, type Allowance, type Cost, type MoneyTx } from "./types.ts";

// What a transaction says itself that it can cost. The trial adds what only
// shows when it runs (trial.ts).
export interface ReadCost extends Cost {
  // stays: from the coin to its token or back. pays: goes to somebody. allows:
  // lets somebody take. call: anything else.
  kind: "stays" | "pays" | "allows" | "call";
  // The token whose way out is counted here already.
  token?: Address;
  // Who gets something, may take something or is called.
  who: Address[];
}

export const PERMIT2: Address = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
type Instead = { to: Address; call: string; args: unknown[] }[];

const TOKEN = parseAbi([
  "function transfer(address to, uint256 amount)",
  "function transferFrom(address from, address to, uint256 amount)",
  "function approve(address spender, uint256 amount)",
  "function increaseAllowance(address spender, uint256 more)",
  "function increaseApproval(address spender, uint256 more)",
]);
const WRAPPED = parseAbi(["function deposit() payable", "function withdraw(uint256 amount)"]);
// What they let go was counted when the signature was given, or is less than before.
const MONEY_FREE = parseAbi([
  "function decreaseAllowance(address spender, uint256 less)",
  "function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)",
  "function permit(address owner, address spender, uint256 value, uint256 deadline, bytes signature)",
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes signature)",
  "function receiveWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "function receiveWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes signature)",
  "function cancelAuthorization(address authorizer, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "function cancelAuthorization(address authorizer, bytes32 nonce, bytes signature)",
]);
const PERMIT2_APPROVE = parseAbi(["function approve(address token, address spender, uint160 amount, uint48 expiration)"]);
const PERMIT2_FREE = parseAbi([
  "struct Details { address token; uint160 amount; uint48 expiration; uint48 nonce; }",
  "struct Single { Details details; address spender; uint256 sigDeadline; }",
  "struct Batch { Details[] details; address spender; uint256 sigDeadline; }",
  "struct Pair { address token; address spender; }",
  "function lockdown(Pair[] approvals)",
  "function invalidateNonces(address token, address spender, uint48 newNonce)",
  "function invalidateUnorderedNonces(uint256 wordPos, uint256 mask)",
  "function permit(address owner, Single permitSingle, bytes signature)",
  "function permit(address owner, Batch permitBatch, bytes signature)",
]);
// Other ways to let somebody take everything, whatever the contract.
const EVERYTHING = parseAbi([
  "function allow(address manager, bool isAllowed)",
  "function setAuthorization(address authorized, bool newIsAuthorized)",
  "function setOperator(address operator, bool approved)",
  "function authorizeOperator(address operator)",
  "function approveDelegation(address delegatee, uint256 amount)",
]);
const NFT = parseAbi([
  "function setApprovalForAll(address operator, bool approved)",
  "function safeTransferFrom(address from, address to, uint256 id)",
  "function safeTransferFrom(address from, address to, uint256 id, bytes data)",
  "function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)",
  "function safeBatchTransferFrom(address from, address to, uint256[] ids, uint256[] amounts, bytes data)",
]);

const unreadable = (words = "kura cannot read what this allows") => new MoneyRefusal("unreadable", words);
export const isNft = () => unreadable("this gives away an NFT or lets somebody take it: kura cannot count one, so it is not signed for agents");
const unlimited = (instead?: Instead) => new MoneyRefusal("unlimited", "unlimited is never signed for agents: approve the amount you need", instead ? { instead } : {});

// The call by one of these functions. Undefined when it is none of them. Encoded
// again it has to give the same bytes: a contract reads what kura reads. What
// stands behind them, like the mark of an app, no contract reads.
function callOf(abi: readonly unknown[], data: Hex): { name: string; args: readonly unknown[] } | undefined {
  const item = (abi as AbiFunction[]).find((f) => toFunctionSelector(f) === data.slice(0, 10));
  if (!item) return undefined;
  try {
    const { args = [] } = decodeFunctionData({ abi: [item], data }) as { args?: readonly unknown[] };
    if (data.startsWith(encodeFunctionData({ abi: [item], args } as never))) return { name: item.name, args };
  } catch {}
  throw unreadable();
}

export const nameOf = (chainId: number, who: Address): string => getContractLabel(chainId, who) ?? fmtAddr(who, 4);

// The longest that something signed may last, with a minute for clocks that differ.
const HOUR_S = 3_660;
export function withinTheHour({ now }: Around, end: bigint, what = "signature", instead?: Instead): number {
  const left = Number(end) - now;
  if (left <= HOUR_S) return Number(end);
  const long = left > 3_650 * 86_400 ? "has no end" : `holds for ${left >= 2 * 86_400 ? `${Math.round(left / 86_400)} days` : left >= 2 * 3_600 ? `${Math.round(left / 3_600)} hours` : `${Math.ceil(left / 60)} minutes`}`;
  throw new MoneyRefusal("unreadable", `this ${what} ${long}, and one hour is the most`, instead ? { instead } : {});
}

// The approval at Permit2 that kura signs, for a site that wants more.
const AT_PERMIT2 = "approve(address,address,uint160,uint48)";
export const atPermit2 = ({ now }: Around, token: Address, spender: Address): Instead => [{ to: PERMIT2, call: AT_PERMIT2, args: [token, spender, "AMOUNT", now + 50 * 60] }];

export interface Allowed { token: Token; amount: string; cents: number; allows: Allowance[]; note?: string }

// What it costs to let a contract take so much of a token. `inPermit2`: not by
// an allowance of the token itself, but by one that Permit2 keeps, `until` then.
export async function allowing(around: Around, address: Address, spender: Address, raw: bigint, { instead, refusal = unlimited(instead), added = false, inPermit2 = false, until }: { instead?: Instead; refusal?: MoneyRefusal; added?: boolean; inPermit2?: boolean; until?: number } = {}): Promise<Allowed> {
  // The coin has no allowances.
  if (same(address, COIN)) throw unreadable();
  const token = await tokenOf(around, address);
  if (!token) throw isNft();
  const amount = amountOf(raw, token), free = { token, amount, cents: 0, allows: [] };
  if (raw === 0n) return free;
  if (isUnlimited(raw, token.decimals)) throw refusal;
  const client = reader(around.urls);
  const code = await answered(around, client.getCode({ address: spender }));
  // An account that borrows the code of a contract is still somebody's own.
  if (!code || code === "0x" || code.startsWith("0xef0100")) throw new MoneyRefusal("danger", `there is no contract at ${spender}: only a contract may be allowed to take tokens`);
  if (around.none) {
    const [held, before] = await answered(around, Promise.all([
      client.readContract({ address, abi: erc20Abi, functionName: "balanceOf", args: [around.wallet] }),
      added ? client.readContract({ address, abi: erc20Abi, functionName: "allowance", args: [around.wallet, spender] }) : 0n,
    ]));
    if (raw + before > held) throw new MoneyRefusal("unlimited", `this allows ${amountOf(raw + before, token)} and the wallet holds ${amountOf(held, token)}: approve at most what is there`, instead ? { instead } : {});
  }
  // It moves nothing without a further permission, and that one is counted.
  if (!inPermit2 && isPermit2(spender)) return free;
  const found = await counted(around, token, raw);
  return { token, amount, ...found, allows: [{ token: address, spender, raw, cents: found.cents, ...(until !== undefined && { until }), ...(added && { added }) }] };
}

export async function counted(around: Around, token: Token, raw: bigint): Promise<{ cents: number; note?: string }> {
  const cents = await centsOf(around, token, raw);
  return raw > 0n && !cents ? { cents, note: asNothing(token.symbol) } : { cents };
}

// What it asks for, as far as that can be said without the network: a no can
// come before anything is looked up.
export function asksFor(chainId: number, { to, data, value }: Pick<MoneyTx, "to" | "data" | "value">): string {
  if (!to) return "Make a contract";
  const known = moneyToken(chainId, to), written = (raw: bigint) => (known ? amountOf(raw, { ...known, address: to, money: true }) : `the token ${fmtAddr(to, 4)}`);
  if (data === "0x") return `Send ${amountOf(value, { address: COIN, symbol: getKnownChain(chainId)?.symbol ?? "ETH", decimals: 18, money: true })} to ${nameOf(chainId, to)}`;
  try {
    const { name = "", args = [] } = callOf(TOKEN, data.toLowerCase() as Hex) ?? {}, [who, raw] = args.slice(-2) as [Address, bigint];
    if (name.startsWith("transfer")) return `Send ${written(raw)} to ${nameOf(chainId, who)}`;
    if (name) return `Approve ${isUnlimited(raw, known?.decimals) ? `unlimited ${known?.symbol ?? `amounts of ${written(raw)}`}` : written(raw)} to ${nameOf(chainId, who)}`;
  } catch {}
  return `Call ${data.slice(0, 10)} on ${nameOf(chainId, to)}`;
}

export async function readTx(tx: MoneyTx, around: Around): Promise<ReadCost> {
  const { to, value } = tx, { chainId } = around, data = tx.data.toLowerCase() as Hex;
  const { wrapped } = networkOf(chainId);
  const coin = (await tokenOf(around, COIN))!;
  // The coin sent along, and what the call itself lets go.
  const cost = async (found: Pick<ReadCost, "kind" | "what" | "who"> & Partial<ReadCost>): Promise<ReadCost> => {
    const along = await counted(around, coin, value), sends = found.kind !== "pays" || data !== "0x" ? sentAlong(undefined, value, coin.symbol) : undefined;
    return { allows: [], ...found, cents: along.cents + (found.cents ?? 0), what: [found.what, sends].filter(Boolean).join(", "), note: found.note ?? along.note };
  };
  if (!to) return cost({ kind: "call", what: "Make a contract", who: [] });

  if (same(to, wrapped)) {
    const call = data === "0x" ? { name: "deposit", args: [] } : callOf(WRAPPED, data);
    if (call?.name === "deposit") return { kind: "stays", cents: 0, allows: [], what: `Wrap ${amountOf(value, coin)}`, who: [to] };
    if (call) return cost({ kind: "stays", what: `Unwrap ${amountOf(call.args[0] as bigint, coin)}`, who: [to] });
  }
  if (data === "0x") return cost({ kind: "pays", what: `Send ${amountOf(value, coin)} to ${nameOf(chainId, to)}`, who: [to] });

  const everything = callOf(EVERYTHING, data);
  if (everything) {
    const given = everything.args[1];
    if (given === undefined || given === true) throw unlimited();
    if (typeof given === "bigint" && isUnlimited(given, (await tokenOf(around, to))?.decimals)) throw unlimited([{ to, call: "approveDelegation(address,uint256)", args: [everything.args[0], "AMOUNT"] }]);
  }
  const nft = callOf(NFT, data);
  if (nft && nft.args[1] !== false) throw isNft();

  if (isPermit2(to)) {
    const call = callOf(PERMIT2_APPROVE, data);
    if (call) {
      const [token, spender, raw, expiration] = call.args as [Address, Address, bigint, number];
      const instead = atPermit2(around, token, spender);
      // Without an amount it takes something back, and zero as an end means right now.
      const lets = await allowing(around, token, spender, raw, { instead, inPermit2: true, ...(expiration && { until: Number(expiration) }) });
      if (raw && expiration) withinTheHour(around, BigInt(expiration), "allowance", instead);
      return cost({ kind: "allows", cents: lets.cents, allows: expiration ? lets.allows : [], what: `Permit2: let ${nameOf(chainId, spender)} spend ${lets.amount}`, who: [spender, token], note: lets.note });
    }
    const free = callOf(PERMIT2_FREE, data);
    if (!free) throw unreadable();
    return cost({ kind: "call", what: `Call ${free.name} on Permit2`, who: [] });
  }

  const money = !!moneyToken(chainId, to), call = callOf(TOKEN, data);
  if (call?.name === "transfer" || call?.name === "transferFrom") {
    const [payee, raw] = call.args.slice(-2) as [Address, bigint];
    const token = await tokenOf(around, to);
    if (token) return cost({ kind: "pays", ...(await counted(around, token, raw)), token: to, what: `Send ${amountOf(raw, token)} to ${nameOf(chainId, payee)}`, who: [payee, to] });
    if (call.name === "transferFrom") throw isNft();
  } else if (call) {
    const [spender, raw] = call.args as [Address, bigint], added = call.name !== "approve";
    const lets = await allowing(around, to, spender, raw, { added, instead: [{ to, call: "approve(address,uint256)", args: [spender, "AMOUNT"] }] });
    return cost({ kind: "allows", cents: lets.cents, allows: lets.allows, token: to, what: `Approve ${lets.amount}${added ? " more" : ""} to ${nameOf(chainId, spender)}`, who: [spender, to], note: lets.note });
  }
  const free = money ? callOf(MONEY_FREE, data) : undefined;
  if (money && !free) throw unreadable();
  return cost({ kind: "call", what: `Call ${free?.name ?? data.slice(0, 10)} on ${nameOf(chainId, to)}`, who: everything ? [to, everything.args[0] as Address] : [to] });
}
