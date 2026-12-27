import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { base, around, CBETH, down, FRIEND, ROUTER, SHARE, up, USDC, urls, WALLET, WETH } from "../../testing/base.ts";
import { encodeErc20Transfer } from "../decode-tx.ts";
import type { Address } from "../types.ts";
import { forgetPrices } from "./price.ts";
import type { ReadCost } from "./read.ts";
import recorded from "./trial.recorded.json" with { type: "json" };
import { feeCents, feeOf, trial } from "./trial.ts";
import type { Open } from "./types.ts";

// What Base answered on Dec 27 2026 to eth_simulateV1 for an invented wallet.
// The prices are about those of that day.
beforeEach(() => {
  up();
  base.prices[CBETH.toLowerCase()] = 1_810;
  base.coin = base.feed.usd = 1_579;
});
afterEach(down);

const [FIRST, SECOND] = urls.map((url) => new URL(url).host) as [string, string];
const POOL: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const tx = (to: Address = POOL) => ({ chainId: 8453, from: WALLET, to, data: "0x12345678" as const, value: 0n, gas: 100_000n, maxFeePerGas: 10n ** 9n, maxPriorityFeePerGas: 1n, nonce: 4 });
const call: ReadCost = { cents: 0, allows: [], kind: "call", what: "Call", who: [] };
const run = async (runs: unknown[], { read = {} as Partial<ReadCost>, open = [] as Open[], none = false, replaces = false, to = POOL } = {}) => {
  base.runs[FIRST] = [...runs];
  return trial(tx(to), { ...call, ...read }, { ...around, none }, { open, replaces });
};
const seen = (name: keyof typeof recorded) => recorded[name] as unknown[];

// Answers like those of the chain, made up.
const pad = (address: string) => `0x${address.slice(2).toLowerCase().padStart(64, "0")}`;
const word = (n: bigint) => `0x${n.toString(16).padStart(64, "0")}`;
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const moves = (token: string, from: string, to: string, amount: bigint) => ({ address: token, topics: [TRANSFER, pad(from), pad(to)], data: word(amount) });
const gives = (token: string, amount: bigint) => moves(token, WALLET, FRIEND, amount), gets = (token: string, amount: bigint) => moves(token, FRIEND, WALLET, amount);
const ok = (...logs: object[]) => ({ status: "0x1", returnData: "0x", logs });
const said = (n: bigint) => ({ status: "0x1", returnData: word(n), logs: [] });
const ONE = 10n ** 18n, NFT = "0x00000000000000000000000000000000000000af";
const COIN = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

describe("what Base answered", () => {
  for (const [name, found] of [
    ["aave-supply", { cents: 0, gone: 1_000, into: POOL, note: "got 9.999999 aBasUSDC, kura knows no price for it", what: "Swap 10 USDC for 9.999999 aBasUSDC" }],
    ["aave-withdraw", { cents: 0, gone: 0, into: undefined, note: undefined }],
    ["comet-withdraw", { cents: 0, gone: 0 }],
    ["moonwell-redeem", { cents: 0, gone: 0 }],
    ["swap-eth-usdc", { cents: 0, into: undefined }],
    ["swap-usdc-weth", { cents: 0, into: undefined }],
    ["swap-cbeth-weth", { cents: 0 }],
    ["bridge-burn", { cents: 1_810, gone: 1_810, into: POOL, what: "Put 0.01 cbETH into Aave V3 Pool" }],
    ["wrap", { cents: 0 }],
  ] as [keyof typeof recorded, object][]) {
    test(name, async () => expect(await run(seen(name))).toMatchObject(found));
  }

  test("a share that goes to somebody else counts nothing, and that is said", async () => {
    expect(await run(seen("aave-withdraw-away"))).toMatchObject({ cents: 0, note: "kura knows no price for aBasUSDC, so it counted $0" });
  });

  test("a trade that loses more than 15 percent", async () => {
    await expect(run(seen("swap-weth-cbeth-thin"))).rejects.toMatchObject({ reason: "bad_trade", message: "$7,895.00 leave and $10.33 come back, less than 85 percent" });
  });

  test("one that fails says why", async () => {
    await expect(run(seen("fails"))).rejects.toMatchObject({ reason: "would_fail", message: "Base says: execution reverted: ERC20: transfer amount exceeds balance", more: { data: expect.stringMatching(/^0x08c379a0/) } });
  });

  test("what an open approval let go is not counted again", async () => {
    const open: Open[] = [["a", 8453, CBETH.toLowerCase(), POOL, String(10n ** 16n), 1_810, 3]];
    expect(await run(seen("cbeth-supply-open"), { open })).toMatchObject({ cents: 0, gone: 1_810 });
    expect(base.ran[1][1].validation).toBe(false);
    expect(base.ran[1][1].blockStateCalls[0].calls).toHaveLength(5);
  });
});

describe("what is asked", () => {
  test("the transaction as it will be signed, after those that wait", async () => {
    await run([[ok()]]);
    expect(base.ran).toEqual([[FIRST, {
      blockStateCalls: [{ calls: [{ from: WALLET, to: POOL, data: "0x12345678", value: "0x0", gas: "0x186a0", maxFeePerGas: "0x3b9aca00", maxPriorityFeePerGas: "0x1", nonce: "0x4" }] }],
      traceTransfers: true, validation: true,
    }, "pending"]]);
  });

  test("one that replaces another, in its place", async () => {
    await run([[ok()]], { replaces: true });
    expect(base.ran[0][2]).toBe("latest");
  });

  test("the second address, when the first says nothing whole", async () => {
    for (const nothing of [new Error("down"), undefined, [], [{ status: "0x1", returnData: "0x" }], [{ status: "0x1", returnData: "0x", logs: [{ address: CBETH }] }]]) {
      base.runs[SECOND] = [[ok()]];
      expect(await run([nothing])).toMatchObject({ cents: 0 });
    }
  });

  test("no answer from both is none", async () => {
    await expect(run([])).rejects.toMatchObject({ reason: "unreachable" });
  });

  test("one that no block would take", async () => {
    base.runs[SECOND] = [Object.assign(new Error("insufficient funds for gas * price + value"), { code: -38014 })];
    await expect(run([Object.assign(new Error("insufficient funds for gas * price + value"), { code: -38014 })])).rejects.toMatchObject({ reason: "would_fail", message: "Base says: insufficient funds for gas * price + value" });
  });
});

describe("what is never signed for agents, also inside another call", () => {
  const FOR_ALL = "0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31", APPROVAL = "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";
  const KIND = "0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62", NOBODY = `0x${"0".repeat(40)}`;
  const log = (address: string, topics: string[], data = "0x") => ({ address, topics, data });
  for (const [name, reason, ...logs] of [
    ["an NFT that goes to somebody", "unreadable", log(NFT, [TRANSFER, pad(WALLET), pad(FRIEND), word(7n)])],
    ["one of several kinds", "unreadable", log(NFT, [KIND, pad(FRIEND), pad(WALLET), pad(FRIEND)], word(7n) + word(1n).slice(2))],
    ["every NFT for somebody to take", "unreadable", log(NFT, [FOR_ALL, pad(WALLET), pad(ROUTER)], word(1n))],
    ["one NFT for somebody to take", "unreadable", log(NFT, [APPROVAL, pad(WALLET), pad(ROUTER), word(7n)])],
    ["an approval without an end", "unlimited", log(CBETH, [APPROVAL, pad(WALLET), pad(ROUTER)], word(2n ** 256n - 1n))],
  ] as [string, string, object][]) test(name, async () => { for (const none of [false, true]) await expect(run([[ok(...logs)]], { none })).rejects.toMatchObject({ reason }); });

  test("and what looks like it and is not", async () => {
    await run([[ok(
      // An NFT that is burned, one that comes, one of somebody else, what is taken back, and an approval with an amount.
      log(NFT, [TRANSFER, pad(WALLET), pad(NOBODY), word(7n)]), log(NFT, [APPROVAL, pad(WALLET), pad(NOBODY), word(7n)]), log(NFT, [TRANSFER, pad(FRIEND), pad(WALLET), word(8n)]),
      log(NFT, [TRANSFER, pad(FRIEND), pad(ROUTER), word(9n)]), log(NFT, [FOR_ALL, pad(WALLET), pad(ROUTER)], word(0n)), log(NFT, [KIND, pad(FRIEND), pad(WALLET), pad(NOBODY)], word(7n) + word(1n).slice(2)),
      log(CBETH, [APPROVAL, pad(WALLET), pad(ROUTER)], word(5n)),
    )]]);
  });
});

describe("tokens that leave although the call does not name them", () => {
  test("count at their price", async () => {
    expect(await run([[ok(gives(CBETH, ONE))]])).toMatchObject({ cents: 181_000, gone: 181_000 });
  });

  test("count nothing when enough money comes back", async () => {
    expect(await run([[ok(gives(CBETH, ONE), gets(USDC, 1_538_500_000n))]])).toMatchObject({ cents: 0, gone: 27_150 });
    await expect(run([[ok(gives(CBETH, ONE), gets(USDC, 1_538_490_000n))]])).rejects.toMatchObject({ reason: "bad_trade" });
  });

  test("count nothing without a price", async () => {
    expect(await run([[ok(gives(SHARE, ONE), gets(COIN, 1n))]])).toMatchObject({ cents: 0 });
    expect(await run([[ok(gives(SHARE, ONE), gets(CBETH, ONE))]])).toMatchObject({ cents: 0, note: "kura knows no price for POOL, so it counted $0" });
    // What has a price counts beside it.
    expect(await run([[ok(gives(SHARE, ONE), gives(CBETH, ONE))]])).toMatchObject({ cents: 181_000 });
    forgetPrices();
    base.tokens = "down";
    await expect(run([[ok(gives(SHARE, ONE))]])).rejects.toMatchObject({ reason: "unreachable" });
  });

  test("that the call names are counted there", async () => {
    expect(await run([[ok(gives(CBETH, ONE))]], { read: { cents: 181_000, token: CBETH, kind: "pays" } })).toMatchObject({ cents: 181_000 });
  });

  test("count only as far as no approval explains them", async () => {
    const open: Open[] = [["p", 8453, CBETH, ROUTER, "1", 1, 9], ["a", 10, CBETH, FRIEND, "1", 1, 9], ["t", 8453, CBETH, FRIEND, "1", 1, 9]];
    const first = ok(gives(CBETH, ONE));
    // Permit2 and the router, before and after.
    const second = [said(ONE), said(ONE / 4n), first, said(ONE / 2n), said(0n)];
    expect(await run([[first], second], { open })).toMatchObject({ cents: 45_250, gone: 181_000 });
    // Something else happens the second time.
    expect(await run([[first], [...second.slice(0, 2), ok(gives(CBETH, ONE - 1n)), ...second.slice(3)]], { open })).toMatchObject({ cents: 181_000 });
    expect(await run([[first]], { open })).toMatchObject({ cents: 181_000 });
  });
});

describe("a trade", () => {
  test("for something without a price is said", async () => {
    expect(await run([[ok(gives(USDC, 10_000_000n), gets(SHARE, ONE), gets(COIN, 1n))]])).toMatchObject({ note: "got 1 POOL, kura knows no price for it" });
    const nft = { address: NFT, topics: [TRANSFER, pad(FRIEND), pad(WALLET), word(7n)], data: "0x" };
    expect(await run([[ok(gives(USDC, 10_000_000n), nft)]])).toMatchObject({ what: "Swap 10 USDC for 1 NFT", note: "got 1 NFT, kura knows no price for it", got: [NFT], into: POOL });
  });

  test("counts money that is sent as gone, not as put into something", async () => {
    expect(await run([[ok(gives(USDC, 10_000_000n))]], { read: { cents: 1_000, kind: "pays" }, to: USDC })).toMatchObject({ cents: 1_000, gone: 1_000, into: undefined });
  });

  test("is not judged by what others get", async () => {
    expect(await run([[ok(moves(CBETH, FRIEND, ROUTER, ONE), moves(CBETH, WALLET, WALLET, ONE))]])).toMatchObject({ cents: 0, gone: 0, got: [] });
  });
});

test("without a limit nothing stops for a price", async () => {
  base.tokens = "down";
  expect(await run([[ok(gives(CBETH, ONE))]], { none: true })).toMatchObject({ cents: 0, note: "kura knows no price for cbETH, so it counted $0" });
  expect(await run([[ok(gives(USDC, 10_000_000n), gets(COIN, 1n))]], { none: true })).toMatchObject({ cents: 0 });
});

describe("the fee", () => {
  test("is gas, ten times what the size costs and what the network adds", async () => {
    const small = await feeOf(tx(), around), large = await feeOf({ ...tx(), data: encodeErc20Transfer(FRIEND, 1n) }, around);
    // The stand-in takes 0.00001 for each byte: 64 more, and one for their length.
    expect(large - small).toBe(10n * 65n * 10n ** 13n);
    const rest = small - 100_000n * 10n ** 9n - 10n ** 14n;
    expect(rest % 10n ** 14n).toBe(0n);
    expect(rest / 10n ** 14n).toBeGreaterThan(110n);
    expect(await feeCents(tx(), around)).toBe(Math.ceil(Number(small) / 1e18 * 1_579 * 100));
  });

  test("needs a price", async () => {
    base.coin = "down";
    base.feed.at = 0;
    await expect(feeCents(tx(), around)).rejects.toMatchObject({ reason: "no_price", message: "nobody says right now what ETH costs, so kura cannot count it: try again in a minute" });
    await expect(feeCents(tx(), { ...around, none: true })).rejects.toMatchObject({ reason: "no_price" });
  });
});
