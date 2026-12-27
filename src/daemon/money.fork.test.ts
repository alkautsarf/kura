// Real contracts of Base, on a copy of it that somebody starts for this:
//   anvil --fork-url https://mainnet.base.org --chain-id 8453 --port 8611
//   KURA_FORK=http://127.0.0.1:8611 bun test src/daemon/money.fork.test.ts
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { concat, createPublicClient, encodeAbiParameters, encodeFunctionData, erc20Abi, http, keccak256, maxUint256, numberToHex, parseAbi, parseSignature, toHex, type Hex } from "viem";
import { run as kuraAgents } from "../cli/commands/agents.ts";
import { agentsWallet, startAgents } from "../core/agents.ts";
import { dropLock, takeLock } from "../core/money/lock.ts";
import { forgetPrices } from "../core/money/price.ts";
import type { MoneyStatus } from "../core/money/types.ts";
import type { Address } from "../core/types.ts";
import { call, home, money, settle, startDaemon, wallets, web } from "../testing/stand-ins.ts";
import { times } from "./money-chain.ts";
import { forgetMoney } from "./money.ts";

const FORK = process.env.KURA_FORK, quiet = { ...times };
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", WETH: Address = "0x4200000000000000000000000000000000000006", PERMIT2: Address = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
const ROUTER: Address = "0x2626664c2603336E57B271c5C0b26F421741e481", UNIVERSAL: Address = "0x6fF5693b99212Da76ad316178A184AB56D299b43";
const AAVE: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5", COMET: Address = "0xb125E6687d4313864e53df431d5425969c15Eb2F", MOONWELL: Address = "0xEdc817A28E8B93B03976FBd4a3dDBc9f7D176c22";
const POSITIONS: Address = "0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1", AT = parseAbi(["function allowance(address,address,address) view returns (uint160,uint48,uint48)"]);
const TEN = 10_000_000n;
const abi = parseAbi([
  "function exactInputSingle((address,address,uint24,address,uint256,uint256,uint160)) payable returns (uint256)", "function multicall(bytes[]) payable",
  "function selfPermit(address,uint256,uint256,uint8,bytes32,bytes32) payable", "function execute(bytes,bytes[],uint256) payable",
  "function approve(address,address,uint160,uint48)", "function supply(address,uint256,address,uint16)", "function withdraw(address,uint256,address) returns (uint256)",
  "function setApprovalForAll(address,bool)", "function supply(address,uint256)", "function withdraw(address,uint256)", "function mint(uint256) returns (uint256)", "function redeemUnderlying(uint256) returns (uint256)",
]);
const data = (functionName: string, ...args: unknown[]): Hex => encodeFunctionData({ abi, functionName, args } as never);

describe.skipIf(!FORK)("on a copy of Base", () => {
  const node = createPublicClient({ transport: http(FORK ?? "http://127.0.0.1:1", { timeout: 60_000 }) });
  let wallet: Address, made = false;
  const holds = (token: Address, who = wallet) => node.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [who] });
  const now = async () => Number((await node.getBlock()).timestamp);
  const change = async (body: object) => (await call("/agents/money", body)).body as { ok: boolean; error?: string; money: MoneyStatus; closed?: object[]; left?: string[]; moved?: { symbol: string }[] };
  const used = async () => ((await call("/agents/money")).body as MoneyStatus).usedDay;
  const agent = async (body: object) => (await call("/agents/requests", { source: "cli:x", agent: "research", chainId: 8453, ...body })).body;
  const yes = async (to: Address, data: Hex, more: object = {}) => {
    const r = await agent({ kind: "eth_sendTransaction", payload: { to, data, maxPriorityFeePerGas: "0xf4240", ...more } });
    expect(r).toMatchObject({ decision: "approve", txHash: expect.stringMatching(/^0x/) });
    expect(r.reason).toBeUndefined();
    return r as { countedUsd: number; note?: string };
  };
  const approve = (spender: Address, raw = TEN) => yes(USDC, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, raw] }));
  const swap = (raw = TEN) => data("exactInputSingle", [USDC, WETH, 500, wallet, raw, 0n, 0n]);

  beforeAll(async () => {
    await startDaemon();
    const real = console.log;
    console.log = () => {};
    made = !(await agentsWallet());
    try { if (made) await kuraAgents({ _: ["create"] }); } finally { console.log = real; }
  });
  beforeEach(async () => {
    if ((await agentsWallet())!.stopped) await startAgents();
    await settle();
    forgetPrices();
    money.networks({ 8453: { urls: [FORK] } });
    web.hosts["api.coingecko.com"] = () => ({});
    web.hosts["coins.llama.fi"] = () => ({ coins: {} });
    Object.assign(times, { again: 50 });
    rmSync(join(home, "agents.jsonl"), { force: true });
    takeLock();
    forgetMoney(times.onItsWay);
    wallet = (await change({ do: "create" })).money.address!;
    await node.request({ method: "anvil_setBalance", params: [wallet, toHex(2n * 10n ** 16n)] } as never);
    const slot = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [wallet, 9n]));
    await node.request({ method: "anvil_setStorageAt", params: [USDC, slot, numberToHex(10n * TEN, { size: 32 })] } as never);
    expect(await holds(USDC)).toBe(10n * TEN);
    // Its newest block is as old as the last transaction.
    await node.request({ method: "evm_mine", params: [] } as never);
    expect(await change({ do: "limit", rule: "limit", daily: 10_000, on: [8453] })).toMatchObject({ ok: true });
  }, 60_000);
  afterEach(async () => { dropLock(); delete web.hosts["api.coingecko.com"]; delete web.hosts["coins.llama.fi"]; forgetPrices(); await settle(); });
  afterAll(() => {
    Object.assign(times, quiet);
    rmSync(join(home, "agents.jsonl"), { force: true });
    if (made) rmSync(join(home, "agents.json"));
  });

  // Fees are a few cents, more for those that kura fills in: a copy asks for much.
  const about = (cents: number) => async () => { const n = await used(); expect([cents, n >= cents && n < cents + 30]).toEqual([cents, true]); };

  test("$10 through Uniswap counts $10 once: with an approval, a permit, and Permit2", async () => {
    await approve(ROUTER);
    await yes(ROUTER, swap());
    await about(1_000)();
    const deadline = BigInt((await now()) + 1_800);
    const typed = {
      domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC }, primaryType: "Permit",
      types: { Permit: [["owner", "address"], ["spender", "address"], ["value", "uint256"], ["nonce", "uint256"], ["deadline", "uint256"]].map(([name, type]) => ({ name, type })) },
      message: { owner: wallet, spender: ROUTER, value: String(TEN), nonce: "0", deadline: String(deadline) },
    };
    const signed = await agent({ kind: "eth_signTypedData_v4", payload: { params: [wallet, JSON.stringify(typed)] } });
    expect(signed).toMatchObject({ decision: "approve", countedUsd: 10 });
    const { r, s, v } = parseSignature(signed.signature);
    await yes(ROUTER, data("multicall", [data("selfPermit", USDC, TEN, deadline, Number(v), r, s), swap()]));
    await about(2_000)();
    await approve(PERMIT2, 5n * TEN);
    await yes(PERMIT2, data("approve", USDC, UNIVERSAL, TEN, (await now()) + 3_000));
    const path = concat([USDC, numberToHex(500, { size: 3 }), WETH]);
    const input = encodeAbiParameters([{ type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "bytes" }, { type: "bool" }], [wallet, TEN, 0n, path, true]);
    await yes(UNIVERSAL, data("execute", "0x00", [input], deadline));
    expect(await holds(USDC)).toBe(7n * TEN);
    await about(3_000)();
  }, 60_000);

  for (const [name, pool, into, back] of [
    ["Aave", AAVE, () => data("supply", USDC, TEN, wallet, 0), () => data("withdraw", USDC, maxUint256, wallet)],
    ["Compound", COMET, () => data("supply", USDC, TEN), () => data("withdraw", USDC, maxUint256)],
    ["Moonwell", MOONWELL, () => data("mint", TEN), () => data("redeemUnderlying", TEN - 100_000n)],
  ] as [string, Address, () => Hex, () => Hex][]) {
    test(`$10 into ${name} and out again is $10 and fees`, async () => {
      await approve(pool);
      await yes(pool, into());
      expect(await holds(USDC)).toBe(9n * TEN);
      await yes(pool, back());
      expect(await holds(USDC)).toBeGreaterThanOrEqual(10n * TEN - 100_000n);
      await about(1_000)();
    }, 60_000);
  }

  test("wrap, close and out", async () => {
    await yes(WETH, "0xd0e30db0", { value: "0x5af3107a4000" });
    await about(0)();
    await approve(ROUTER);
    expect(await change({ do: "close" })).toMatchObject({ ok: true, closed: [{ symbol: "USDC" }], left: [] });
    const { main } = wallets, before = await holds(USDC, main.address);
    const done = await change({ do: "out", to: "main" });
    expect(done.moved!.map((m) => m.symbol)).toEqual(["USDC", "WETH", "ETH"]);
    expect([(await holds(USDC, main.address)) - before, await holds(USDC), await holds(WETH)]).toEqual([10n * TEN, 0n, 0n]);
    expect(await node.getBalance({ address: wallet })).toBeLessThan(10n ** 14n);
    await about(1_000)();
  }, 60_000);

  test("close uses up the number of an approval that no block took", async () => {
    const mines = (on: boolean) => node.request({ method: "evm_setAutomine", params: [on] } as never);
    Object.assign(times, { counted: 500 });
    await mines(false);
    try {
      expect(await agent({ kind: "eth_sendTransaction", payload: { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [ROUTER, TEN] }) } })).toMatchObject({ reason: "unclear" });
      await node.request({ method: "anvil_dropAllTransactions", params: [] } as never);
    } finally { await mines(true); Object.assign(times, { counted: quiet.counted }); }
    expect(await change({ do: "close" })).toMatchObject({ ok: true, closed: [{ nonce: 0 }], left: [], money: { open: [], usable: [] } });
    expect(await node.readContract({ address: USDC, abi: erc20Abi, functionName: "allowance", args: [wallet, ROUTER] })).toBe(0n);
    expect(await holds(USDC)).toBe(10n * TEN);
    await about(1_000)();
  }, 60_000);

  test("a permit and an approval hold only what is left of them, and Permit2 takes back what lies there", async () => {
    const open = async () => ((await call("/agents/money")).body as MoneyStatus).open;
    await approve(ROUTER);
    await approve(ROUTER);
    expect(await open()).toMatchObject([{ symbol: "USDC", amount: "10", cents: 1_000 }]);
    await approve(PERMIT2, 5n * TEN);
    const end = (await now()) + 3_000;
    await yes(PERMIT2, data("approve", USDC, UNIVERSAL, TEN, end));
    expect(await open()).toMatchObject([{ amount: "10" }, { amount: "10", until: end }]);
    expect(await change({ do: "close" })).toMatchObject({ ok: true, closed: [{ symbol: "USDC" }, { symbol: "USDC" }], left: [] });
    expect(await open()).toEqual([]);
    const [amount] = await node.readContract({ address: PERMIT2, abi: AT, functionName: "allowance", args: [wallet, USDC, UNIVERSAL] });
    expect([amount, await node.readContract({ address: USDC, abi: erc20Abi, functionName: "allowance", args: [wallet, ROUTER] })]).toEqual([0n, 0n]);
  }, 60_000);

  test("nobody may take the NFTs, also not inside another call", async () => {
    const inner = [data("setApprovalForAll", ROUTER, true), data("setApprovalForAll", ROUTER, false)];
    expect(await agent({ kind: "eth_sendTransaction", payload: { to: POSITIONS, data: data("multicall", [inner[0]!]) } })).toMatchObject({ reason: "unreadable" });
    await yes(POSITIONS, data("multicall", [inner[1]!]));
  }, 60_000);

  test("many at once never sign for more than the limit", async () => {
    await change({ do: "limit", rule: "limit", daily: 1_000, on: [8453] });
    const all = await Promise.all(Array.from({ length: 12 }, (_, i) => agent({ kind: "eth_sendTransaction", payload: { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [ROUTER, BigInt(1 + (i % 4)) * 1_000_000n] }) } })));
    expect(new Set(all.map((r) => r.reason ?? r.decision))).toEqual(new Set(["approve", "limit"]));
    const gone = 10n * TEN - (await holds(USDC));
    expect([gone > 5_000_000n, gone <= TEN]).toEqual([true, true]);
  }, 60_000);
});
