import { hashTypedData } from "viem";
import { signedData, typedDataProblem } from "../decode-tx.ts";
import { messageText, shortName } from "../message.ts";
import { isUnlimited } from "../token-meta.ts";
import type { Address } from "../types.ts";
import { moneyNetwork } from "./networks.ts";
import { amountOf, MOST_TOKENS, same, tokenOf, type Around } from "./price.ts";
import { allowing, atPermit2, counted, nameOf, PERMIT2, withinTheHour } from "./read.ts";
import { MoneyRefusal, type Cost } from "./types.ts";

// What a signature can cost. `until` is when it ends; with an entry in `allows`
// that is the deadline of a permit, and what it gives has no end of its own.
export interface SignedCost extends Cost {
  until: number;
  // Who gets something or may take something, and the contract it is for.
  who: Address[];
}

const DETAILS = "PermitDetails(address token, uint160 amount, uint48 expiration, uint48 nonce)";
const PAIR = "TokenPermissions(address token, uint256 amount)";
const AUTHORIZATION = "(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce)";
// Every type that is signed, as EIP-712 writes it.
const FORMS = {
  permit: ["Permit(address owner, address spender, uint256 value, uint256 nonce, uint256 deadline)"],
  single: ["PermitSingle(PermitDetails details, address spender, uint256 sigDeadline)", DETAILS],
  batch: ["PermitBatch(PermitDetails[] details, address spender, uint256 sigDeadline)", DETAILS],
  take: ["PermitTransferFrom(TokenPermissions permitted, address spender, uint256 nonce, uint256 deadline)", PAIR],
  takeBatch: ["PermitBatchTransferFrom(TokenPermissions[] permitted, address spender, uint256 nonce, uint256 deadline)", PAIR],
  pay: [`TransferWithAuthorization${AUTHORIZATION}`],
  payReceiver: [`ReceiveWithAuthorization${AUTHORIZATION}`],
};

const unreadable = (words = "kura cannot read what this allows") => new MoneyRefusal("unreadable", words);
const AT_PERMIT2 = "unlimited is never signed for agents. First send Permit2 approve(token, spender, AMOUNT, now + 50 minutes), then swap again: the site needs no signature then";

// `data` is what gets signed, as it was parsed.
export async function readTyped(data: unknown, around: Around): Promise<SignedCost> {
  const { chainId, wallet, now } = around;
  const problem = typedDataProblem(data);
  if (problem) throw unreadable(problem);
  const signed = signedData(data)!;
  const kind = (Object.keys(FORMS) as (keyof typeof FORMS)[]).find((k) => FORMS[k].join() === signed.types.join());
  if (!kind) throw unreadable(/order|witness/i.test(signed.types.join()) ? "orders are not signed for agents" : undefined);
  if (signed.more) throw unreadable("this holds something that would not be signed: kura cannot read what this allows");
  try {
    hashTypedData(data as never);
  } catch {
    throw unreadable("the values of this typed data do not fit its types");
  }
  const { domain, message } = signed, contract = domain.verifyingContract as Address | undefined;
  if (domain.chainId === undefined) throw unreadable("this typed data names no network");
  if (Number(domain.chainId) !== chainId) throw new MoneyRefusal("bad_request", `this typed data is for network ${Number(domain.chainId)} and the page is on ${chainId}: switch first`);
  if (!contract) throw unreadable("this typed data names no contract that would check it");
  const mine = (address: unknown) => {
    if (!same(String(address), wallet)) throw new MoneyRefusal("bad_request", `this asks for ${address}, and the agents' wallet is ${wallet}: connect again`);
  };
  const number = (n: unknown) => BigInt(n as string);

  if (kind === "pay" || kind === "payReceiver") {
    mine(message.from);
    const token = await tokenOf(around, contract), raw = number(message.value), to = message.to as Address;
    if (!token) throw unreadable();
    if (isUnlimited(raw, token.decimals)) throw new MoneyRefusal("unlimited", "unlimited is never signed for agents: name the amount to pay");
    const until = withinTheHour(around, number(message.validBefore));
    return { ...(await counted(around, token, raw)), allows: [], until, what: `Send ${amountOf(raw, token)} to ${nameOf(chainId, to)}`, who: [to, contract] };
  }
  const spender = message.spender as Address;
  if (kind === "permit") {
    mine(message.owner);
    const lets = await allowing(around, contract, spender, number(message.value), { instead: [{ to: contract, call: "approve(address,uint256)", args: [spender, "AMOUNT"] }] });
    const until = withinTheHour(around, number(message.deadline));
    // One that is too large to count with holds until its end.
    const nonce = Number(message.nonce), allows = lets.allows.map((it) => ({ ...it, ...(Number.isSafeInteger(nonce) && { nonce }) }));
    return { cents: lets.cents, allows, until, what: `Permit: let ${nameOf(chainId, spender)} spend ${lets.amount}`, who: [spender, contract], note: lets.note };
  }

  if (!same(contract, PERMIT2)) throw unreadable();
  const takes = kind === "take" || kind === "takeBatch", held = takes ? message.permitted : message.details;
  const parts = (Array.isArray(held) ? held : [held]) as { token: Address; amount: unknown; expiration?: unknown }[];
  if (parts.length > MOST_TOKENS) throw unreadable("this names more tokens at once than kura looks through");
  const ends = [number(takes ? message.deadline : message.sigDeadline), ...parts.map((p) => number(p.expiration ?? 0))];
  const lets = await Promise.all(parts.map(({ token, amount }) => {
    const instead = takes ? undefined : atPermit2(around, token, spender);
    return allowing(around, token, spender, number(amount), { inPermit2: true, ...(instead && { instead, refusal: new MoneyRefusal("unlimited", AT_PERMIT2, { instead }) }) });
  }));
  const until = Math.max(now, ...ends.map((end) => withinTheHour(around, end, "signature", takes || !parts[0] ? undefined : atPermit2(around, parts[0].token, spender))));
  return {
    cents: lets.reduce((sum, l) => sum + l.cents, 0),
    // It ends by itself, also what it gives.
    allows: [],
    until,
    what: `Permit2: let ${nameOf(chainId, spender)} ${takes ? "take" : "spend"} ${lets.map((l) => l.amount).join(" and ") || "nothing"}`,
    who: [spender, ...parts.map((p) => p.token)],
    note: lets.find((l) => l.note)?.note,
  };
}

// --- sign-in texts ---------------------------------------------------------

// EIP-4361, from the first line to the last.
const SIGN_IN = new RegExp([
  /^(?:https?:\/\/)?([^\s/]+) wants you to sign in with your Ethereum account:\n(0x[0-9a-fA-F]{40})\n\n/,
  /(?:[^\n]+\n\n|\n)?/,
  /URI: \S+\nVersion: 1\nChain ID: (\d+)\nNonce: \S+\nIssued At: \S+/,
  /(?:\nExpiration Time: \S+)?(?:\nNot Before: \S+)?(?:\nRequest ID: [^\n]*)?(?:\nResources:(?:\n- \S+)*)?\n?$/,
].map((part) => part.source).join(""));

// A text that signs in to the very site that asks, with this wallet, on one of
// the networks in `on`. It lets nothing go.
export function readSignIn(message: string, { wallet, site, on }: { wallet: Address; site?: string; on: number[] }): Cost {
  const signIn = SIGN_IN.exec(messageText(message) ?? "");
  if (!signIn) throw unreadable("the agents' wallet for real money signs only sign-in texts");
  const [, domain, address, network] = signIn as unknown as [string, string, string, string];
  if (!site) throw unreadable("a sign-in text needs the site that asks for it: from the command line use the test wallet");
  const host = new URL(site).host;
  if (domain.toLowerCase() !== host) throw new MoneyRefusal("danger", `${host} asks to sign in to ${shortName(domain)}`);
  if (!same(address, wallet)) throw new MoneyRefusal("bad_request", `this signs in ${address}, and the agents' wallet is ${wallet}: connect again`);
  if (!on.includes(Number(network))) {
    const names = on.map((id) => moneyNetwork(id)?.name ?? String(id)).join(", ");
    throw new MoneyRefusal("real_networks_off", `this signs in on network ${network}, and that is not one of the networks the user allowed: ${names || "none"}`);
  }
  return { cents: 0, allows: [], what: `Sign in to ${host}` };
}
