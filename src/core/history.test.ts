import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { encodeFunctionData, erc20Abi, type Address } from "viem";
import { call, settle, topic, TRANSFER, wallets, web } from "../testing/stand-ins.ts";
import { fetchActivity } from "./history.ts";
import { forgetRefusals } from "./history-sources.ts";
import { clearProviderKeys } from "./providers.ts";
import { logAudit } from "./audit-log.ts";

const ME = wallets.main.address;
const FRIEND = "0x00000000000000000000000000000000000000f1";
const TOKEN = "0x00000000000000000000000000000000000000c1";
const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
const sendToken = encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [FRIEND, 5_000_000n] });
const AT = 1_798_000_000;
const ALCHEMY = "base-mainnet.g.alchemy.com", SYNC = "base.hypersync.xyz", ANKR = "rpc.ankr.com";

function clean(): void {
  web.keys = [];
  web.hosts = {};
  web.rpc = {};
  web.asked.length = 0;
  clearProviderKeys();
  forgetRefusals();
}
beforeEach(async () => { await settle(); clean(); });
afterEach(clean);

const list = (chainId = 8453, limit = 10) => fetchActivity({ chainId, address: ME, limit });
const short = (h: Awaited<ReturnType<typeof list>>) => h.items.map((i) => [i.hash, i.direction, i.kind, i.timestamp]);

// The same three things as each source tells them: coin that came in, tokens
// that went out with the call that sent them, and tokens that came in.
const SAME = [
  [hash(3), "in", "erc20", AT * 1000 + 3000],
  [hash(2), "out", "contract", AT * 1000 + 2000],
  [hash(1), "in", "native", AT * 1000 + 1000],
] as never;

let asked = 0;
function ankr(over: { txs?: object[]; transfers?: object[] } = {}): void {
  web.keys.push("dev.rpc.ankr");
  const tx = (n: number, more: object) => ({ hash: hash(n), blockNumber: `0x${n.toString(16)}`, timestamp: `0x${(AT + n).toString(16)}`, value: "0x0", input: "0x", ...more });
  const moved = (n: number, more: object) => ({ transactionHash: hash(n), blockHeight: n, timestamp: AT + n, contractAddress: TOKEN, valueRawInteger: "5000000", ...more });
  web.hosts[ANKR] = ({ method, params }) => {
    if (method === "ankr_getTokenPrice") return { result: { usdPrice: "1" } };
    expect(params).toMatchObject({ address: [ME], blockchain: ["base"], descOrder: true });
    asked = params.pageSize;
    return method === "ankr_getTransactionsByAddress"
      ? { result: { transactions: over.txs ?? [tx(2, { from: ME, to: TOKEN, input: sendToken }), tx(1, { from: FRIEND, to: ME, value: "0xde0b6b3a7640000" })] } }
      : { result: { transfers: over.transfers ?? [moved(3, { fromAddress: FRIEND, toAddress: ME }), moved(2, { fromAddress: ME, toAddress: FRIEND })] } };
  };
}

function alchemy(host = ALCHEMY): void {
  web.keys.push("dev.api.alchemy");
  const row = (n: number, category: string, from: string, to: string, value: string, address: string | null) => ({
    hash: hash(n), blockNum: `0x${n.toString(16)}`, from, to, category, rawContract: { value, address }, metadata: { blockTimestamp: new Date((AT + n) * 1000).toISOString() },
  });
  web.hosts[host] = ({ method, params: [q] }) => {
    if (method !== "alchemy_getAssetTransfers") return { result: {} };
    return { result: { transfers: q.fromAddress
      ? [row(2, "external", ME, TOKEN, "0x0", null), row(2, "erc20", ME, FRIEND, "0x4c4b40", TOKEN)]
      : [row(3, "erc20", FRIEND, ME, "0x4c4b40", TOKEN), row(1, "external", FRIEND, ME, "0xde0b6b3a7640000", null)] } };
  };
  web.hosts["api.g.alchemy.com"] = () => ({ data: [{ address: TOKEN, prices: [{ currency: "usd", value: "1" }] }] });
  web.rpc.eth_getTransactionByHash = ([h]) => ({ hash: h, from: ME, to: TOKEN, input: sendToken, value: "0x0", blockNumber: "0x2", type: "0x2" });
}

function hyperSync(): void {
  web.keys.push("dev.api.envio");
  const log = (n: number, from: string, to: string) => ({ address: TOKEN, topic0: TRANSFER, topic1: topic(from), topic2: topic(to), data: "0x4c4b40", block_number: n, transaction_hash: hash(n) });
  web.hosts[SYNC] = (_, url) => url.pathname === "/height" ? { height: 9 } : { archive_height: 9, next_block: 10, data: [{
    blocks: [1, 2, 3].map((n) => ({ number: n, timestamp: `0x${(AT + n).toString(16)}` })),
    transactions: [
      { hash: hash(1), block_number: 1, from: FRIEND, to: ME, value: "0xde0b6b3a7640000", input: "0x" },
      { hash: hash(2), block_number: 2, from: ME, to: TOKEN, value: "0x0", input: sendToken },
    ],
    logs: [log(3, FRIEND, ME), log(2, ME, FRIEND), log(2, FRIEND, TOKEN)],
  }] };
}

for (const [name, open, host] of [["Ankr", ankr, ANKR], ["Alchemy", alchemy, ALCHEMY], ["HyperSync", hyperSync, SYNC]] as const) {
  test(`${name} tells what came in and what went out, coin and tokens`, async () => {
    open();
    const found = await list();
    expect(found.note).toBeUndefined();
    expect(short(found)).toEqual(SAME);
    expect(found.items[1]!.description).toBe("Transfer 5 USD8453 to 0x0000...00f1");
    expect(web.asked).toContain(host);
  });
}

test("without a HyperSync token nothing is missing", async () => {
  ankr();
  await list();
  expect(web.asked.every((h) => h === ANKR)).toBe(true);
});

test("the next source is asked only when one does not answer", async () => {
  ankr();
  alchemy();
  await list();
  expect(web.asked).not.toContain(ALCHEMY);
  web.hosts[ANKR] = () => new Response("", { status: 500 });
  const found = await list();
  expect(found.note).toBeUndefined();
  expect(found.items).toHaveLength(3);
});

describe("when no source answers", () => {
  const signed = async (chainId: number, n: number, walletName = "main") => logAudit("tx_signed", { chainId, walletName, txHash: hash(n), to: TOKEN });
  const onChain = () => {
    web.rpc.eth_getTransactionByHash = ([h]) => ({ hash: h, from: ME, to: TOKEN, input: sendToken, value: "0x0", blockNumber: "0x2", type: "0x2" });
    web.rpc.eth_getTransactionReceipt = ([h]) => ({ transactionHash: h, blockNumber: "0x2", status: "0x1", logs: [
      { address: TOKEN, topics: [TRANSFER, topic(ME), topic(FRIEND)], data: "0x4c4b40", blockNumber: "0x2", transactionHash: h, logIndex: "0x0", transactionIndex: "0x0" },
    ] });
  };

  test("what kura sent is still there, and the answer says what is missing", async () => {
    onChain();
    await signed(143, 2);
    await signed(8453, 3);
    const found = await list(143);
    expect(found.note).toBe("Monad: only what kura sent is shown. No source lists the rest.");
    expect(found.items).toMatchObject([{ hash: hash(2), direction: "out", description: "Transfer 5 USD143 to 0x0000...00f1" }]);
  });

  test("the sends of other wallets do not push out its own", async () => {
    onChain();
    await signed(143, 2);
    for (let n = 100; n < 110; n++) await signed(143, n, "second");
    expect((await list(143, 2)).items).toMatchObject([{ hash: hash(2) }]);
  });

  test("what is not in a block yet comes first, and what nobody knows is counted", async () => {
    onChain();
    const known = web.rpc.eth_getTransactionByHash!;
    web.rpc.eth_getTransactionByHash = ([h]) => h === hash(9) ? undefined : { ...(known([h]) as object), ...(h === hash(5) ? { blockNumber: null } : {}) };
    for (const n of [5, 2, 9]) await signed(143, n);
    const found = await list(143);
    expect(found.items.map((i) => [i.hash, i.blockNumber])).toEqual([[hash(5), 0], [hash(2), 2]] as never);
    expect(found.note).toEndWith("No source lists the rest. 1 more could not be looked up.");
  });

  test("an RPC that cannot be used is a note too", async () => {
    await signed(777, 2);
    const found = await list(777);
    expect(found).toMatchObject({ items: [], note: expect.stringContaining("1 more could not be looked up") });
  });

  test("an Ankr key that is refused is not asked again either", async () => {
    web.keys.push("dev.rpc.ankr");
    web.hosts[ANKR] = () => new Response("", { status: 403 });
    await list();
    const before = web.asked.length;
    await list();
    expect(web.asked).toHaveLength(before);
  });

  test("a source that refuses the key is not asked again, unless he wants it", async () => {
    web.keys.push("dev.api.envio");
    web.hosts[SYNC] = (_, url) => url.pathname === "/height" ? { height: 9 } : new Response("Your token has expired", { status: 403 });
    expect((await list()).note).toBe("Base: only what kura sent is shown. No source lists the rest (HyperSync: no access or no answer).");
    const before = web.asked.length;
    expect((await list()).note).toContain("HyperSync");
    expect(web.asked).toHaveLength(before);
    forgetRefusals();
    await list();
    expect(web.asked.length).toBeGreaterThan(before);
  });

  test("the daemon answers with the note, and balances do not notice", async () => {
    web.keys.push("dev.rpc.ankr");
    web.hosts[ANKR] = () => new Response("", { status: 500 });
    web.rpc.eth_getBalance = () => "0x5";
    const { status, body } = await call(`/history?chain=8453&address=${ME}&fresh=1`);
    expect(status).toBe(200);
    expect(body).toMatchObject({ items: [], symbol: "ETH", note: expect.stringContaining("Ankr: no access or no answer") });
    expect((await call(`/balance?chain=8453&address=${ME}`)).body.balance).toBe("5");
  });
});

test("a slow page of HyperSync keeps the ones before it", async () => {
  hyperSync();
  const whole = web.hosts[SYNC]!;
  web.hosts[SYNC] = (body, url) => {
    if (url.pathname === "/height") return { height: 20 };
    if (body.from_block > 0) throw new Error("timed out");
    return { ...(whole(body, url) as object), archive_height: 20 };
  };
  const found = await list();
  expect(found.note).toBeUndefined();
  expect(short(found)).toEqual(SAME);
});

test("a call that cannot be looked up stays a call", async () => {
  alchemy();
  web.rpc.eth_getTransactionByHash = () => undefined;
  const { items } = await list();
  expect(items[1]).toMatchObject({ hash: hash(2), kind: "contract", description: "Send 5 USD8453" });
});

test("the last transaction in the list keeps its transfers", async () => {
  ankr();
  const { items } = await list(8453, 2);
  expect(asked).toBeGreaterThan(2);
  expect(items).toHaveLength(2);
  expect(items[1]).toMatchObject({ hash: hash(2), kind: "contract" });
});

test("a log for the coin itself is no token, and never counts twice", async () => {
  const COIN = "0xffffFFFfFFffffffffffffffFfFFFfffFFFfFFfE";
  const coin = (n: number, from: string) => ({ transactionHash: hash(n), blockHeight: n, timestamp: AT + n, contractAddress: COIN, valueRawInteger: "1000000000000000000", fromAddress: from, toAddress: ME as Address });
  ankr({
    txs: [{ hash: hash(1), blockNumber: "0x1", timestamp: `0x${AT.toString(16)}`, from: FRIEND, to: ME, value: "0xde0b6b3a7640000", input: "0x" }],
    transfers: [coin(4, TOKEN), coin(1, FRIEND)],
  });
  const { items } = await list();
  expect(items).toMatchObject([{ hash: hash(4), kind: "native", direction: "in" }, { hash: hash(1), kind: "native" }]);
  expect(items[0]!.token).toBeUndefined();
});

test("coin that comes back from a call is part of what the call did", async () => {
  const COIN = "0xffffFFFfFFffffffffffffffFfFFFfffFFFfFFfE";
  const ROUTER = "0x00000000000000000000000000000000000000d1";
  ankr({
    txs: [
      { hash: hash(2), blockNumber: "0x2", timestamp: `0x${AT.toString(16)}`, from: ME, to: ROUTER, value: "0x0", input: "0x12345678" },
      { hash: hash(1), blockNumber: "0x1", timestamp: `0x${AT.toString(16)}`, from: ME, to: ROUTER, value: "0x0", input: "0x12345678" },
    ],
    transfers: [
      { transactionHash: hash(2), blockHeight: 2, timestamp: AT, contractAddress: TOKEN, valueRawInteger: "5000000", fromAddress: ME, toAddress: ROUTER },
      { transactionHash: hash(2), blockHeight: 2, timestamp: AT, contractAddress: COIN, valueRawInteger: "2000000000000000000", fromAddress: ROUTER, toAddress: ME },
      { transactionHash: hash(1), blockHeight: 1, timestamp: AT, contractAddress: COIN, valueRawInteger: "3000000000000000000", fromAddress: ROUTER, toAddress: ME },
    ],
  });
  const { items } = await list();
  expect(items.map((i) => [i.hash, i.kind, i.direction])).toEqual([[hash(2), "contract", "out"], [hash(1), "contract", "out"], [hash(1), "native", "in"]] as never);
  expect(items[0]!.description).toBe("Swap 5 USD8453 for 2 ETH");
  expect(items[2]!.value).toBe("3000000000000000000");
});

test("a transfer that looks like somebody he knows", async () => {
  const SHOP = "0x7a11000000000000000000000000000000005707", LIKE = "0x7a11999999999999999999999999999999995707", MINE = `${ME.slice(0, 8)}${"9".repeat(26)}${ME.slice(-8)}`;
  const none = (n: number, from: string, to: string) => ({ transactionHash: hash(n), blockHeight: n, timestamp: AT + n, contractAddress: TOKEN, valueRawInteger: "0", fromAddress: from, toAddress: to });
  ankr({
    txs: [{ hash: hash(1), blockNumber: "0x1", timestamp: `0x${AT.toString(16)}`, from: ME, to: SHOP, value: "0xde0b6b3a7640000", input: "0x" }],
    // The second is written in his name by somebody else.
    transfers: [none(5, LIKE, ME), { ...none(4, ME, LIKE), valueRawInteger: "5000000" }, none(3, MINE, ME)],
  });
  const { items } = await list();
  expect(items.map((i) => [i.hash, i.isDust, /\[poison \d+-char match\]/.test(i.description ?? "")])).toEqual([[hash(5), true, true], [hash(4), true, true], [hash(3), true, true], [hash(1), undefined, false]] as never);
});
