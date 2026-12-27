import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getAddress, maxUint160, maxUint256, stringToHex, zeroHash } from "viem";
import { APE, around, base, CBETH, down, FRIEND, NOW, ROUTER, SHARE, up, USDC, WALLET } from "../../testing/base.ts";
import type { Address } from "../types.ts";
import { COIN } from "./price.ts";
import { PERMIT2 } from "./read.ts";
import { readSignIn, readTyped } from "./sign.ts";

beforeEach(up);
afterEach(down);

const TEN = "10000000", SOON = NOW + 3_000;
const fields = (list: string) => list.split(", ").map((f) => ({ type: f.split(" ")[0]!, name: f.split(" ")[1]! }));
const TYPES = {
  Permit: "address owner, address spender, uint256 value, uint256 nonce, uint256 deadline",
  PermitSingle: "PermitDetails details, address spender, uint256 sigDeadline",
  PermitBatch: "PermitDetails[] details, address spender, uint256 sigDeadline",
  PermitTransferFrom: "TokenPermissions permitted, address spender, uint256 nonce, uint256 deadline",
  PermitBatchTransferFrom: "TokenPermissions[] permitted, address spender, uint256 nonce, uint256 deadline",
  TransferWithAuthorization: "address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce",
  ReceiveWithAuthorization: "address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce",
  PermitDetails: "address token, uint160 amount, uint48 expiration, uint48 nonce",
  TokenPermissions: "address token, uint256 amount",
};
const NEEDS: Record<string, "PermitDetails" | "TokenPermissions"> = { PermitSingle: "PermitDetails", PermitBatch: "PermitDetails", PermitTransferFrom: "TokenPermissions", PermitBatchTransferFrom: "TokenPermissions" };
type Name = keyof typeof TYPES;
const typed = (primaryType: Name, message: object, { contract = USDC as Address, domain = {} as object, types = {} as object } = {}) => ({
  domain: { name: "A token", version: "2", chainId: 8453, verifyingContract: contract, ...domain },
  types: { [primaryType]: fields(TYPES[primaryType]), ...(NEEDS[primaryType] ? { [NEEDS[primaryType]!]: fields(TYPES[NEEDS[primaryType]!]) } : {}), ...types },
  primaryType, message,
});
const permit = (more: object = {}, options = {}) => typed("Permit", { owner: WALLET, spender: ROUTER, value: TEN, nonce: "0", deadline: SOON, ...more }, options);
const at = { contract: PERMIT2 };
const details = (more: object = {}) => ({ token: USDC, amount: TEN, expiration: SOON, nonce: 0, ...more });
const single = (more: object = {}, rest: object = {}) => typed("PermitSingle", { details: details(more), spender: ROUTER, sigDeadline: NOW + 60, ...rest }, at);
const take = (more: object = {}) => typed("PermitTransferFrom", { permitted: { token: USDC, amount: TEN }, spender: ROUTER, nonce: "1", deadline: SOON, ...more }, at);
const pay = (more: object = {}, options = {}) => typed("TransferWithAuthorization", { from: WALLET, to: FRIEND, value: TEN, validAfter: 0, validBefore: SOON, nonce: zeroHash, ...more }, options);

describe("what a signature costs", () => {
  for (const [name, data, found] of [
    ["a permit", permit(), { cents: 1_000, until: SOON, allows: [{ token: USDC, spender: ROUTER, raw: 10_000_000n, cents: 1_000 }], what: "Permit: let Uniswap V3 SwapRouter spend 10 USDC" }],
    ["a permit for another token", permit({ value: String(10n ** 18n) }, { contract: CBETH }), { cents: 270_000 }],
    ["a permit for Permit2", permit({ spender: PERMIT2 }), { cents: 0, allows: [], until: SOON }],
    ["an allowance at Permit2", single(), { cents: 1_000, allows: [], until: SOON, what: "Permit2: let Uniswap V3 SwapRouter spend 10 USDC" }],
    ["one for Permit2 itself", single({}, { spender: PERMIT2 }), { cents: 1_000, until: SOON }],
    ["one whose signature ends later than it", single({ expiration: NOW + 30 }), { cents: 1_000, until: NOW + 60 }],
    ["several at Permit2", typed("PermitBatch", { details: [details(), details({ amount: "1" })], spender: ROUTER, sigDeadline: SOON }, at), { cents: 1_001, allows: [], until: SOON }],
    ["tokens to take at Permit2", take(), { cents: 1_000, allows: [], until: SOON, what: "Permit2: let Uniswap V3 SwapRouter take 10 USDC" }],
    ["several to take", typed("PermitBatchTransferFrom", { permitted: [{ token: USDC, amount: TEN }, { token: USDC, amount: TEN }], spender: ROUTER, nonce: "1", deadline: SOON }, at), { cents: 2_000, until: SOON }],
    ["a payment to anybody", pay(), { cents: 1_000, allows: [], until: SOON, what: "Send 10 USDC to 0x0000...00f1", who: [FRIEND, USDC] }],
    ["a payment that is fetched", { ...pay(), primaryType: "ReceiveWithAuthorization", types: { ReceiveWithAuthorization: fields(TYPES.ReceiveWithAuthorization) } }, { cents: 1_000, until: SOON }],
  ] as [string, unknown, object][]) {
    test(name, async () => expect(await readTyped(data, around)).toMatchObject(found));
  }
});

describe("what is refused", () => {
  const NO = "kura cannot read what this allows", ALL = "unlimited is never signed for agents: approve the amount you need";
  const DETOUR = "unlimited is never signed for agents. First send Permit2 approve(token, spender, AMOUNT, now + 50 minutes), then swap again: the site needs no signature then";
  for (const [name, data, reason, words] of [
    ["another type", { ...permit(), primaryType: "Vote", types: { Vote: fields("address owner, address spender, uint256 value, uint256 nonce, uint256 deadline") } }, "unreadable", NO],
    ["a permit with other fields", permit({ allowed: true }, { types: { Permit: fields(`${TYPES.Permit}, bool allowed`) } }), "unreadable", NO],
    ["a permit with other numbers", permit({}, { types: { Permit: fields(TYPES.Permit.replace("uint256 value", "uint160 value")) } }), "unreadable", NO],
    ["something that is not signed", permit({ note: "hello" }), "unreadable", "this holds something that would not be signed: kura cannot read what this allows"],
    ["a value that does not fit", permit({ value: "-1" }), "unreadable", "the values of this typed data do not fit its types"],
    ["an order", { ...permit(), primaryType: "Order", types: { Order: fields("address owner, uint256 amount") }, message: { owner: WALLET, amount: 1 } }, "unreadable", "orders are not signed for agents"],
    ["an order at Permit2", { ...take(), primaryType: "PermitWitnessTransferFrom", types: { PermitWitnessTransferFrom: fields("address spender, bytes32 witness") }, message: { spender: ROUTER, witness: zeroHash } }, "unreadable", "orders are not signed for agents"],
    ["no network", permit({}, { domain: { chainId: undefined } }), "unreadable", "this typed data names no network"],
    ["another network", permit({}, { domain: { chainId: 1 } }), "bad_request", "this typed data is for network 1 and the page is on 8453: switch first"],
    ["no contract", permit({}, { domain: { verifyingContract: undefined } }), "unreadable", "this typed data names no contract that would check it"],
    ["another contract than Permit2", { ...single(), domain: { name: "Permit2", chainId: 8453, verifyingContract: ROUTER } }, "unreadable", NO],
    ["somebody else's permit", permit({ owner: FRIEND }), "bad_request", `this asks for ${FRIEND}, and the agents' wallet is ${WALLET}: connect again`],
    ["somebody else's payment", pay({ from: FRIEND }), "bad_request", undefined],
    ["a permit that holds too long", permit({ deadline: NOW + 30 * 86_400 }), "unreadable", "this signature holds for 30 days, and one hour is the most"],
    ["a permit without an end", permit({ deadline: String(maxUint256) }), "unreadable", "this signature has no end, and one hour is the most"],
    ["an allowance that holds too long", single({ expiration: NOW + 86_400 }), "unreadable", "this signature holds for 24 hours, and one hour is the most"],
    ["one that may be handed in too long", single({}, { sigDeadline: NOW + 3_661 }), "unreadable", "this signature holds for 62 minutes, and one hour is the most"],
    ["tokens to take for too long", take({ deadline: NOW + 86_400 }), "unreadable", "this signature holds for 24 hours, and one hour is the most"],
    ["a payment that holds too long", pay({ validBefore: NOW + 86_400 }), "unreadable", "this signature holds for 24 hours, and one hour is the most"],
    ["everything", permit({ value: String(maxUint256) }), "unlimited", ALL],
    ["everything at Permit2, for 30 days", single({ amount: String(maxUint160), expiration: NOW + 30 * 86_400 }), "unlimited", DETOUR],
    ["everything to take", take({ permitted: { token: USDC, amount: String(maxUint256) } }), "unlimited", ALL],
    ["everything as a payment", pay({ value: String(maxUint256) }), "unlimited", "unlimited is never signed for agents: name the amount to pay"],
    ["a permit for somebody", permit({ spender: FRIEND }), "danger", `there is no contract at ${FRIEND}: only a contract may be allowed to take tokens`],
    ["an allowance for somebody", single({}, { spender: FRIEND }), "danger", undefined],
    ["tokens for somebody to take", take({ spender: FRIEND }), "danger", undefined],
    ["a permit for the coin", permit({}, { contract: COIN }), "unreadable", NO],
    ["more tokens than kura looks through", typed("PermitBatch", { details: Array(31).fill(details()), spender: ROUTER, sigDeadline: SOON }, at), "unreadable", "this names more tokens at once than kura looks through"],
    ["an NFT", take({ permitted: { token: APE, amount: "7" } }), "unreadable", undefined],
    ["no typed data", "hello", "unreadable", "typed data cannot be read"],
  ] as [string, unknown, string, string | undefined][]) {
    test(name, async () => {
      expect(await readTyped(data, around).catch((e) => e)).toMatchObject({ reason, ...(words ? { message: words } : {}) });
    });
  }

  test("a token without a price counts nothing, and unlimited stays refused", async () => {
    const note = "kura knows no price for POOL, so it counted $0";
    expect(await readTyped(permit({}, { contract: SHARE }), around)).toMatchObject({ cents: 0, note, allows: [{ token: SHARE, cents: 0 }] });
    expect(await readTyped(pay({}, { contract: SHARE }), around)).toMatchObject({ cents: 0, note });
    await expect(readTyped(permit({ value: String(maxUint256) }, { contract: SHARE }), around)).rejects.toMatchObject({ reason: "unlimited" });
  });

  test("everything at Permit2, with what kura signs instead", async () => {
    expect(await readTyped(single({ amount: String(maxUint160) }), around).catch((e) => e.more.instead)).toEqual([{ to: PERMIT2, call: "approve(address,address,uint160,uint48)", args: [USDC, ROUTER, "AMOUNT", SOON] }]);
  });

  test("more than the wallet holds, without a limit", async () => {
    base.held = 9_999_999n;
    await expect(readTyped(single(), { ...around, none: true })).rejects.toMatchObject({ reason: "unlimited" });
    expect(await readTyped(pay(), { ...around, none: true })).toMatchObject({ cents: 1_000 });
  });
});

describe("a sign-in text", () => {
  const text = ({ host = "dapp.example", wallet = getAddress(WALLET) as string, chain = "8453", statement = "Welcome.\n\n", rest = "" } = {}) =>
    `${host} wants you to sign in with your Ethereum account:\n${wallet}\n\n${statement}URI: https://dapp.example/login\nVersion: 1\nChain ID: ${chain}\nNonce: 32891756\nIssued At: 2026-12-27T10:00:00Z${rest}`;
  const asked = { wallet: WALLET, site: "https://dapp.example", on: [8453] };

  for (const [name, message] of [
    ["", text()],
    ["as hex", stringToHex(text())],
    ["without a statement", text({ statement: "\n" })],
    ["with everything else", text({ rest: "\nExpiration Time: 2026-12-28T10:00:00Z\nNot Before: 2026-12-27T10:00:00Z\nRequest ID: 7\nResources:\n- https://dapp.example/terms" })],
    ["that names https", text({ host: "https://dapp.example" })],
  ]) test(`${name} costs nothing`.trim(), () => expect(readSignIn(message!, asked)).toEqual({ cents: 0, allows: [], what: "Sign in to dapp.example" }));

  const ONLY = "the agents' wallet for real money signs only sign-in texts";
  for (const [name, message, more, reason, words] of [
    ["any other text", "hello", {}, "unreadable", ONLY],
    ["a hash", zeroHash, {}, "unreadable", ONLY],
    ["one with more behind it", text({ rest: "\nand more" }), {}, "unreadable", ONLY],
    ["one with more in front", `hello\n${text()}`, {}, "unreadable", ONLY],
    ["one without a network", text().replace(/Chain ID.*\n/, ""), {}, "unreadable", ONLY],
    ["one for another site", text({ host: "other.example" }), {}, "danger", "dapp.example asks to sign in to other.example"],
    ["one for another wallet", text({ wallet: getAddress(FRIEND) }), {}, "bad_request", `this signs in ${getAddress(FRIEND)}, and the agents' wallet is ${WALLET}: connect again`],
    ["one on another network", text({ chain: "10" }), {}, "real_networks_off", "this signs in on network 10, and that is not one of the networks the user allowed: Base"],
    ["one without a site", text(), { site: undefined }, "unreadable", "a sign-in text needs the site that asks for it: from the command line use the test wallet"],
  ] as [string, string, object, string, string][]) {
    test(`${name} is refused`, () => {
      let err: unknown;
      try { readSignIn(message, { ...asked, ...more }); } catch (e) { err = e; }
      expect(err).toMatchObject({ reason, message: words });
    });
  }
});
