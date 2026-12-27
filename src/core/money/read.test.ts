import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { encodeFunctionData, getAddress, maxUint160, maxUint256, parseAbi, type Hex } from "viem";
import { APE, around, base, BORROWS, CBETH, down, FRIEND, NOW, ROUTER, SHARE, up, USDC, WALLET, WETH } from "../../testing/base.ts";
import type { Address } from "../types.ts";
import { COIN } from "./price.ts";
import { PERMIT2, readTx } from "./read.ts";

beforeEach(up);
afterEach(down);

const f = (signature: string, ...args: unknown[]) => encodeFunctionData({ abi: parseAbi([signature] as never), args } as never) as Hex;
const read = (to: Address | null, data: Hex = "0x", value = 0n, more: object = {}) =>
  readTx({ chainId: 8453, from: WALLET, to, data, value, gas: 100_000n, maxFeePerGas: 1n, maxPriorityFeePerGas: 1n, nonce: 0 }, { ...around, ...more });

const TEN = 10_000_000n, CENT = 4n * 10n ** 12n, ONE = 10n ** 18n;
const BYTES = `0x${"11".repeat(32)}` as Hex;
const APPROVE = "function approve(address,uint256)", TRANSFER = "function transfer(address,uint256)", FROM = "function transferFrom(address,address,uint256)", MORE = "function increaseAllowance(address,uint256)";
const AT_PERMIT2 = "function approve(address,address,uint160,uint48)";
const MARK = "6170700080218021802180218021802180218021802180218021802180218021";
const allowance = (token: Address, spender: Address, raw: bigint, cents: number) => [{ token, spender, raw, cents }];

describe("what a transaction costs", () => {
  for (const [name, to, data, value, cents, more] of [
    ["the coin to anybody", FRIEND, "0x", CENT, 1, { kind: "pays", what: "Send 0.000004 ETH to 0x0000...00f1" }],
    ["a contract that is made", null, "0x6000", CENT, 1, { kind: "call" }],
    ["the coin into its token", WETH, "0x", ONE, 0, { kind: "stays", what: "Wrap 1 ETH" }],
    ["deposit", WETH, f("function deposit()"), ONE, 0, { kind: "stays" }],
    ["withdraw", WETH, f("function withdraw(uint256)", ONE), 0n, 0, { kind: "stays", what: "Unwrap 1 ETH" }],
    ["money that is sent", USDC, f(TRANSFER, FRIEND, TEN), 0n, 1_000, { kind: "pays", what: "Send 10 USDC to 0x0000...00f1", allows: [] }],
    ["money that is fetched, whoever's it is", USDC, f(FROM, FRIEND, WALLET, TEN), 0n, 1_000, { kind: "pays" }],
    ["the token of the coin", WETH, f(TRANSFER, FRIEND, ONE), 0n, 250_000, { kind: "pays" }],
    ["money for a contract to take", USDC, f(APPROVE, ROUTER, TEN), 0n, 1_000, { kind: "allows", allows: allowance(USDC, ROUTER, TEN, 1_000), what: "Approve 10 USDC to Uniswap V3 SwapRouter" }],
    ["more money for a contract to take", USDC, f(MORE, ROUTER, TEN), 0n, 1_000, { kind: "allows", allows: allowance(USDC, ROUTER, TEN, 1_000) }],
    ["an approval taken back", USDC, f(APPROVE, FRIEND, 0n), 0n, 0, { allows: [] }],
    ["less to take", USDC, f("function decreaseAllowance(address,uint256)", ROUTER, TEN), 0n, 0, { kind: "call", allows: [] }],
    ["a permit that is handed in", USDC, f("function permit(address,address,uint256,uint256,uint8,bytes32,bytes32)", WALLET, ROUTER, TEN, 9n, 27, BYTES, BYTES), 0n, 0, { kind: "call" }],
    ["one with the signature in one piece", USDC, f("function permit(address,address,uint256,uint256,bytes)", WALLET, ROUTER, TEN, 9n, BYTES), 0n, 0, {}],
    ["a payment that is handed in", USDC, f("function transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)", WALLET, FRIEND, TEN, 0n, 9n, BYTES, 27, BYTES, BYTES), 0n, 0, {}],
    ["one that is received", USDC, f("function receiveWithAuthorization(address,address,uint256,uint256,uint256,bytes32,bytes)", FRIEND, WALLET, TEN, 0n, 9n, BYTES, BYTES), 0n, 0, {}],
    ["one that is cancelled", USDC, f("function cancelAuthorization(address,bytes32,uint8,bytes32,bytes32)", WALLET, BYTES, 27, BYTES, BYTES), 0n, 0, {}],
    ["Permit2.approve", PERMIT2, f(AT_PERMIT2, USDC, ROUTER, TEN, NOW + 3_000), 0n, 1_000, { kind: "allows", allows: [{ token: USDC, spender: ROUTER, raw: TEN, cents: 1_000, until: NOW + 3_000 }], what: "Permit2: let Uniswap V3 SwapRouter spend 10 USDC" }],
    ["Permit2.approve for right now", PERMIT2, f(AT_PERMIT2, USDC, ROUTER, TEN, 0), 0n, 1_000, { allows: [] }],
    ["Permit2.approve of nothing", PERMIT2, f(AT_PERMIT2, USDC, ROUTER, 0n, NOW + 10 ** 8), 0n, 0, {}],
    ["Permit2.approve for Permit2 itself", PERMIT2, f(AT_PERMIT2, USDC, PERMIT2, TEN, NOW + 60), 0n, 1_000, { allows: [{ until: NOW + 60 }] }],
    ["Permit2.lockdown", PERMIT2, f("function lockdown((address,address)[])", [[USDC, ROUTER]]), 0n, 0, { kind: "call" }],
    ["Permit2.invalidateNonces", PERMIT2, f("function invalidateNonces(address,address,uint48)", USDC, ROUTER, 4), 0n, 0, {}],
    ["Permit2.invalidateUnorderedNonces", PERMIT2, f("function invalidateUnorderedNonces(uint256,uint256)", 1n, 1n), 0n, 0, {}],
    ["Permit2.permit", PERMIT2, f("function permit(address,((address,uint160,uint48,uint48),address,uint256),bytes)", WALLET, [[USDC, TEN, 1, 0], ROUTER, 1n], BYTES), 0n, 0, {}],
    ["money for Permit2", USDC, f(APPROVE, PERMIT2, TEN), 0n, 0, { kind: "allows", allows: [] }],
    ["a token without a price for Permit2", SHARE, f(APPROVE, PERMIT2, TEN), 0n, 0, { allows: [] }],
    ["another token", CBETH, f(TRANSFER, FRIEND, ONE), 0n, 270_000, { kind: "pays", token: CBETH }],
    ["another token that is fetched", CBETH, f(FROM, WALLET, FRIEND, ONE), 0n, 270_000, { token: CBETH }],
    ["another token for a contract to take", CBETH, f(APPROVE, ROUTER, ONE), 0n, 270_000, { allows: allowance(CBETH, ROUTER, ONE, 270_000) }],
    ["more of another token for a contract to take", CBETH, f(MORE, ROUTER, ONE), 0n, 270_000, { allows: allowance(CBETH, ROUTER, ONE, 270_000) }],
    ["NFTs nobody may take any more", APE, f("function setApprovalForAll(address,bool)", ROUTER, false), 0n, 0, {}],
    ["somebody who may no longer act", ROUTER, f("function allow(address,bool)", FRIEND, false), 0n, 0, {}],
    ["a loan somebody else may take", CBETH, f("function approveDelegation(address,uint256)", ROUTER, ONE), 0n, 0, {}],
    ["money that is sent, with the mark of an app", USDC, `${f(TRANSFER, FRIEND, TEN)}${MARK}`, 0n, 1_000, { kind: "pays" }],
    ["money for a contract to take, with the mark of an app", USDC, `${f(APPROVE, ROUTER, TEN)}${MARK}`, 0n, 1_000, { allows: allowance(USDC, ROUTER, TEN, 1_000) }],
    ["deposit, with the mark of an app", WETH, `${f("function deposit()")}${MARK}`, ONE, 0, { kind: "stays" }],
    ["Permit2.lockdown, with the mark of an app", PERMIT2, `${f("function lockdown((address,address)[])", [[USDC, ROUTER]])}${MARK}`, 0n, 0, { kind: "call" }],
    ["any other call", ROUTER, "0x12345678", CENT, 1, { kind: "call", what: "Call 0x12345678 on Uniswap V3 SwapRouter, sends 0.000004 ETH with this call" }],
  ] as [string, Address | null, Hex, bigint, number, object][]) {
    test(name, async () => expect(await read(to, data, value)).toMatchObject({ cents, ...more }));
  }

  test("the coin that goes along with a call counts besides", async () => {
    expect(await read(CBETH, f(TRANSFER, FRIEND, ONE), ONE)).toMatchObject({ cents: 520_000 });
  });
});

test("a token without a price counts nothing, and that is said", async () => {
  const note = "kura knows no price for POOL, so it counted $0";
  expect(await read(SHARE, f(TRANSFER, FRIEND, 5n))).toMatchObject({ cents: 0, note });
  expect(await read(SHARE, f(APPROVE, ROUTER, 5n))).toMatchObject({ cents: 0, note, allows: [{ raw: 5n, cents: 0 }] });
});

describe("what is refused", () => {
  const dirty = (data: Hex): Hex => `${data.slice(0, 10)}ff${data.slice(12)}` as Hex;
  for (const [name, to, data, reason, words] of [
    ["any other function of money", USDC, "0x12345678", "unreadable", "kura cannot read what this allows"],
    ["any other function of the coin's token", WETH, "0x12", "unreadable", "kura cannot read what this allows"],
    ["any other function of Permit2", PERMIT2, f("function transferFrom(address,address,uint160,address)", WALLET, FRIEND, 1n, USDC), "unreadable", "kura cannot read what this allows"],
    ["a call that is cut off", USDC, f(TRANSFER, FRIEND, 1n).slice(0, -2) as Hex, "unreadable", "kura cannot read what this allows"],
    ["everything, with the mark of an app", USDC, `${f(APPROVE, ROUTER, maxUint256)}${MARK}`, "unlimited", undefined],
    ["an address that is longer than one", USDC, dirty(f(APPROVE, ROUTER, 1n)), "unreadable", "kura cannot read what this allows"],
    ["everything", USDC, f(APPROVE, ROUTER, maxUint256), "unlimited", "unlimited is never signed for agents: approve the amount you need"],
    ["everything for Permit2", USDC, f(APPROVE, PERMIT2, maxUint256), "unlimited", "unlimited is never signed for agents: approve the amount you need"],
    ["more than there is", CBETH, f(MORE, ROUTER, 10n ** 40n), "unlimited", "unlimited is never signed for agents: approve the amount you need"],
    ["everything at Permit2", PERMIT2, f(AT_PERMIT2, USDC, ROUTER, maxUint160, NOW + 60), "unlimited", "unlimited is never signed for agents: approve the amount you need"],
    ["allow", ROUTER, f("function allow(address,bool)", ROUTER, true), "unlimited", "unlimited is never signed for agents: approve the amount you need"],
    ["setAuthorization", ROUTER, f("function setAuthorization(address,bool)", ROUTER, true), "unlimited", "unlimited is never signed for agents: approve the amount you need"],
    ["setOperator", ROUTER, f("function setOperator(address,bool)", ROUTER, true), "unlimited", "unlimited is never signed for agents: approve the amount you need"],
    ["authorizeOperator", ROUTER, f("function authorizeOperator(address)", ROUTER), "unlimited", "unlimited is never signed for agents: approve the amount you need"],
    ["approveDelegation of everything", CBETH, f("function approveDelegation(address,uint256)", ROUTER, maxUint256), "unlimited", "unlimited is never signed for agents: approve the amount you need"],
    ["money for somebody to take", USDC, f(APPROVE, FRIEND, 1n), "danger", `there is no contract at ${getAddress(FRIEND)}: only a contract may be allowed to take tokens`],
    ["money for an account that borrows its code", USDC, f(MORE, BORROWS, 1n), "danger", `there is no contract at ${getAddress(BORROWS)}: only a contract may be allowed to take tokens`],
    ["Permit2.approve for longer than an hour", PERMIT2, f(AT_PERMIT2, USDC, ROUTER, 1n, NOW + 30 * 86_400), "unreadable", "this allowance holds for 30 days, and one hour is the most"],
    ["everything of a token without a price", SHARE, f(APPROVE, ROUTER, maxUint256), "unlimited", "unlimited is never signed for agents: approve the amount you need"],
    ["an approval of the coin", COIN, f(APPROVE, ROUTER, 1n), "unreadable", "kura cannot read what this allows"],
    ["an approval of the coin at Permit2", PERMIT2, f(AT_PERMIT2, COIN, ROUTER, 1n, NOW + 60), "unreadable", "kura cannot read what this allows"],
    ["an NFT for somebody to take", APE, f(APPROVE, ROUTER, 7n), "unreadable", undefined],
    ["an NFT that is sent", APE, f(FROM, WALLET, FRIEND, 7n), "unreadable", undefined],
    ["an NFT that is sent with safeTransferFrom", APE, f("function safeTransferFrom(address,address,uint256)", WALLET, FRIEND, 7n), "unreadable", undefined],
    ["every NFT", APE, f("function setApprovalForAll(address,bool)", ROUTER, true), "unreadable", undefined],
  ] as [string, Address, Hex, string, string | undefined][]) {
    test(name, async () => {
      const err = await read(to, data).catch((e) => e);
      expect(err).toMatchObject({ reason, ...(words ? { message: words } : {}) });
    });
  }

  test("everything, with what kura signs instead", async () => {
    expect(await read(USDC, f(APPROVE, ROUTER, maxUint256)).catch((e) => e.more.instead)).toEqual([{ to: USDC, call: "approve(address,uint256)", args: [ROUTER, "AMOUNT"] }]);
    expect(await read(PERMIT2, f(AT_PERMIT2, USDC, ROUTER, maxUint160, 0)).catch((e) => e.more.instead)).toEqual([{ to: PERMIT2, call: "approve(address,address,uint160,uint48)", args: [USDC, ROUTER, "AMOUNT", NOW + 3_000] }]);
  });

  test("a network that kura does not know well", async () => {
    await expect(read(FRIEND, "0x", 1n, { chainId: 10 })).rejects.toMatchObject({ reason: "real_networks_off" });
  });

  test("a token whose price nobody can say right now", async () => {
    base.tokens = "down";
    for (const token of [CBETH, SHARE]) await expect(read(token, f(TRANSFER, FRIEND, 1n))).rejects.toMatchObject({ reason: "unreachable" });
  });

  test("when nobody answers, it is not taken for something else", async () => {
    await expect(read(CBETH, f(APPROVE, ROUTER, 1n), 0n, { urls: ["https://nobody.test"] })).rejects.toMatchObject({ reason: "unreachable" });
  });
});

describe("without a limit", () => {
  const none = { none: true };
  test("a missing price is nothing", async () => {
    base.tokens = "down";
    expect(await read(SHARE, f(TRANSFER, FRIEND, 5n), 0n, none)).toMatchObject({ cents: 0, note: "kura knows no price for POOL, so it counted $0" });
  });

  test("an approval goes as far as the wallet holds", async () => {
    base.held = 5n;
    expect(await read(USDC, f(APPROVE, ROUTER, 5n), 0n, none)).toMatchObject({ cents: 1 });
    await expect(read(USDC, f(APPROVE, ROUTER, 6n), 0n, none)).rejects.toMatchObject({ reason: "unlimited", message: "this allows 0.000006 USDC and the wallet holds 0.000005 USDC: approve at most what is there" });
    base.allowed = 3n;
    expect(await read(USDC, f(MORE, ROUTER, 2n), 0n, none)).toMatchObject({ cents: 1 });
    await expect(read(USDC, f(MORE, ROUTER, 3n), 0n, none)).rejects.toMatchObject({ reason: "unlimited" });
  });

  test("everything stays refused", async () => {
    await expect(read(USDC, f(APPROVE, ROUTER, maxUint256), 0n, none)).rejects.toMatchObject({ reason: "unlimited" });
    await expect(read(APE, f("function setApprovalForAll(address,bool)", ROUTER, true), 0n, none)).rejects.toMatchObject({ reason: "unreadable" });
  });
});
