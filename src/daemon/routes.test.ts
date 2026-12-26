// Who is asked about a chain, and that a send is not hurt when one of them is
// down, behind, or on another network.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { encodeAbiParameters, encodeFunctionResult, decodeFunctionData, keccak256, multicall3Abi, parseTransaction, type Hex } from "viem";
import { ask, audit, call, chain, serves, settle, until, wallets, web } from "../testing/stand-ins.ts";
import { getKnownChain } from "../core/chains.ts";
import { chainRoutes, clearProviderKeys, redactUrl } from "../core/providers.ts";
import { chooseRoutes } from "../core/rpc.ts";

const ARB = 42161;
const [FIRST, SECOND] = ["arb1.arbitrum.io", "arbitrum-one-rpc.publicnode.com"];
const by = (url: string) => ({ [FIRST]: "Offchain Labs", [SECOND]: "PublicNode", "rpc.ankr.com": "Ankr" })[new URL(url).hostname]!;
const TO = "0x00000000000000000000000000000000000000d1";
const block = (secondsAgo: number) => ({ number: "0x1", baseFeePerGas: "0x10", gasLimit: "0x1c9c380", timestamp: `0x${(Math.floor(Date.now() / 1000) - secondsAgo).toString(16)}`, transactions: [] });
// Every test finds the ones before it counted.
let count = 7;
const now = { eth_getBlockByNumber: () => block(0), eth_getTransactionCount: () => `0x${count.toString(16)}` };
const down = Object.fromEntries(["eth_chainId", "eth_getBlockByNumber", "eth_getTransactionCount", "eth_getBalance", "eth_call", "eth_sendRawTransaction", "eth_getTransactionByHash"].map((m) => [m, () => { throw new Error("down"); }]));

// A clock that can be put forward, and goes on.
const clock = Date.now;
let shift = 0;
Date.now = () => clock() + shift;
const later = (minutes: number) => { shift += minutes * 60_000; };
// Another amount each time, so that no two are the same transaction.
let amount = 1;
async function send() {
  const r = await ask({ kind: "eth_sendTransaction", chainId: ARB, payload: { to: TO, value: `0x${(amount++).toString(16)}` } });
  await r.decide("approve");
  return r.answer;
}

beforeEach(async () => {
  await settle();
  count += 10;
  web.hosts = {};
  web.keys = [];
  web.asked.length = 0;
  clearProviderKeys();
});
afterAll(() => { Date.now = clock; web.hosts = {}; web.keys = []; clearProviderKeys(); });

describe("who is asked", () => {
  const names = async (id: number) => (await chainRoutes(getKnownChain(id)!)).map((r) => r.by);
  test("the public addresses, and never Ankr where there are two", async () => {
    web.keys = ["dev.rpc.ankr"];
    expect(await names(ARB)).toEqual(["Offchain Labs", "PublicNode"]);
    expect(await names(56)).toEqual(["BNB Chain", "PublicNode"]);
  });
  test("Ankr stands behind a lone one, when there is a key", async () => {
    const lone = { ...getKnownChain(ARB)!, publicRpcs: getKnownChain(ARB)!.publicRpcs!.slice(0, 1) };
    expect((await chainRoutes(lone)).map((r) => r.by)).toEqual(["Offchain Labs"]);
    web.keys = ["dev.rpc.ankr"];
    clearProviderKeys();
    expect((await chainRoutes(lone)).map((r) => r.by)).toEqual(["Offchain Labs", "Ankr"]);
  });
  test("an override stands alone", async () => {
    expect(await names(8453)).toEqual(["chain.test"]);
  });
  test("a key is not shown, and a long name of a host is", () => {
    expect(redactUrl("https://rpc.ankr.com/eth/0123456789abcdef0123456789abcdef")).toBe("https://rpc.ankr.com/eth/0123…ef");
    expect(redactUrl("https://user:pass-word@node.example/x")).toBe("https://…@node.example/x");
    expect(redactUrl("https://ethereum-sepolia-rpc.publicnode.com")).toBe("https://ethereum-sepolia-rpc.publicnode.com");
  });
});

describe("the address a transaction goes to", () => {
  const chosen = async () => (await chooseRoutes(getKnownChain(ARB)!)).through.map(by);
  test("is the first, when it is up to date", async () => {
    serves(FIRST, ARB, { eth_getBlockByNumber: () => block(10) });
    serves(SECOND, ARB, now);
    expect(await chosen()).toEqual(["Offchain Labs", "PublicNode"]);
  });
  test("is the second when the first is behind", async () => {
    serves(FIRST, ARB, { eth_getBlockByNumber: () => block(90) });
    serves(SECOND, ARB, now);
    expect((await chosen())[0]).toBe("PublicNode");
  });
  test("is not one with blocks from the future", async () => {
    serves(FIRST, ARB, now);
    serves(SECOND, ARB, { eth_getBlockByNumber: () => block(-3_600) });
    expect(await chosen()).toEqual(["Offchain Labs", "PublicNode"]);
    serves(FIRST, ARB, { eth_getBlockByNumber: () => block(-3_600) });
    serves(SECOND, ARB, now);
    expect((await chosen())[0]).toBe("PublicNode");
    // One that is a little ahead makes the other no old one.
    serves(FIRST, ARB, { eth_getBlockByNumber: () => block(-14) });
    serves(SECOND, ARB, { eth_getBlockByNumber: () => block(12) });
    expect((await chooseRoutes(getKnownChain(ARB)!)).fresh.map(by)).toEqual(["Offchain Labs", "PublicNode"]);
    // A clock that is slow makes no old address the better one.
    serves(FIRST, ARB, { eth_getBlockByNumber: () => block(-90) });
    serves(SECOND, ARB, { eth_getBlockByNumber: () => block(210) });
    expect((await chosen())[0]).toBe("Offchain Labs");
    serves(FIRST, ARB, { eth_getBlockByNumber: () => block(25) });
    serves(SECOND, ARB, { eth_getBlockByNumber: () => block(-50) });
    expect((await chosen())[0]).toBe("PublicNode");
  });
  test("is never one of another network", async () => {
    serves(FIRST, 1, now);
    serves(SECOND, ARB, now);
    expect(await chosen()).toEqual(["PublicNode"]);
    serves(SECOND, 1, now);
    expect(chosen()).rejects.toThrow("is for network 1, not 42161");
  });
  test("costs no credit while the free one is up to date", async () => {
    web.keys = ["dev.rpc.ankr"];
    clearProviderKeys();
    const lone = { ...getKnownChain(ARB)!, publicRpcs: getKnownChain(ARB)!.publicRpcs!.slice(0, 1) };
    serves(FIRST, ARB, now);
    const paid = serves("rpc.ankr.com", ARB, now);
    expect((await chooseRoutes(lone)).through.map(by)).toEqual(["Offchain Labs", "Ankr"]);
    expect(paid).toEqual([]);
    serves(FIRST, ARB, { eth_getBlockByNumber: () => block(300) });
    expect((await chooseRoutes(lone)).through.map(by)).toEqual(["Ankr", "Offchain Labs"]);
  });
  test("is the second when the first is down", async () => {
    serves(FIRST, ARB, down);
    serves(SECOND, ARB, now);
    expect(await chosen()).toEqual(["PublicNode"]);
  });
});

describe("reading", () => {
  test("leaves an address that has old data", async () => {
    const { clearClientCache, getClient } = await import("../core/rpc.ts");
    clearClientCache();
    serves(FIRST, ARB, { eth_getBlockByNumber: () => block(300), eth_getBalance: () => "0x1" });
    serves(SECOND, ARB, { ...now, eth_getBalance: () => "0x2" });
    expect(await (await getClient(ARB)).getBalance({ address: TO })).toBe(2n);
    clearClientCache();
  });
});

// The numbers that went out. The same transaction can go to more than one node.
const went = () => [...new Set(chain.sent)].map((raw) => parseTransaction(raw).nonce!);

describe("a send", () => {
  test("takes number, fees and gas from the address that sends it", async () => {
    const first = serves(FIRST, ARB, now), second = serves(SECOND, ARB, now);
    // Only the very first number is asked of both.
    await send();
    count++;
    first.length = second.length = 0;
    expect((await send()).txHash).toBe(keccak256(chain.sent[1]!));
    expect(first).toContain("eth_sendRawTransaction");
    for (const method of ["eth_sendRawTransaction", "eth_getTransactionCount", "eth_estimateGas"]) expect(second).not.toContain(method);
  });
  test("goes out through the second when the first falls silent, as the same transaction", async () => {
    const tried: Hex[] = [];
    serves(FIRST, ARB, { ...now, eth_sendRawTransaction: ([raw]) => { tried.push(raw); throw new Error("down"); } });
    serves(SECOND, ARB, { ...now, eth_getTransactionByHash: () => null });
    const { txHash } = await send();
    expect(chain.sent).toHaveLength(1);
    expect(new Set([...tried, ...chain.sent]).size).toBe(1);
    expect(txHash).toBe(keccak256(chain.sent[0]!));
  });
  test("that was taken although the address said no more is not sent again", async () => {
    let taken: Hex | undefined;
    serves(FIRST, ARB, { ...now, eth_sendRawTransaction: ([raw]) => { taken = raw; throw new Error("down"); } });
    const second = serves(SECOND, ARB, { ...now, eth_getTransactionByHash: ([hash]) => (taken && keccak256(taken) === hash ? { hash, blockNumber: null, from: wallets.main.address, to: TO, value: "0x1", input: "0x", nonce: "0x7", gas: "0x5208", type: "0x2", chainId: "0xa4b1" } : null) });
    expect((await send()).txHash).toBe(keccak256(taken!));
    expect(second).not.toContain("eth_sendRawTransaction");
  });
  test("that nobody confirms names its hash", async () => {
    let raw: Hex | undefined;
    serves(FIRST, ARB, { ...now, eth_sendRawTransaction: ([r]) => { raw = r; throw new Error("down"); }, eth_getTransactionByHash: () => null });
    serves(SECOND, ARB, { ...now, eth_sendRawTransaction: () => { throw new Error("down"); }, eth_getTransactionByHash: () => null });
    const answer = await send();
    expect(answer.txHash).toBeUndefined();
    expect(answer.error).toContain(`Look up ${keccak256(raw!)} before you send it again`);
    expect(audit().find((e) => e.type === "tx_signed")?.payload.txHash).toBe(keccak256(raw!));
  });
  test("that the network refuses is refused, and nobody else is asked", async () => {
    serves(FIRST, ARB, { ...now, eth_sendRawTransaction: () => { throw new Error("insufficient funds for gas * price + value"); }, eth_getTransactionByHash: () => null });
    const second = serves(SECOND, ARB, { ...now, eth_getTransactionByHash: () => null });
    expect((await send()).error).toContain("insufficient funds");
    expect(second).not.toContain("eth_sendRawTransaction");
  });
  test("goes through the second when the first only has its limit reached", async () => {
    serves(FIRST, ARB, { ...now, eth_sendRawTransaction: () => { throw Object.assign(new Error("limit exceeded"), { code: -32005 }); }, eth_getTransactionByHash: () => null });
    serves(SECOND, ARB, { ...now, eth_getTransactionByHash: () => null });
    expect((await send()).txHash).toBe(keccak256(chain.sent[0]!));
  });
  test("that nobody serves is refused, and its number is free at once", async () => {
    const closed = { ...now, eth_sendRawTransaction: () => { throw Object.assign(new Error("not for you"), { code: -32601 }); }, eth_getTransactionByHash: () => null };
    serves(FIRST, ARB, closed);
    serves(SECOND, ARB, closed);
    expect((await send()).error).not.toContain("Look up");
    serves(FIRST, ARB, now);
    const began = performance.now();
    expect((await send()).txHash).toBeDefined();
    expect(performance.now() - began).toBeLessThan(4_000);
    expect(parseTransaction(chain.sent[0]!).nonce).toBe(count);
  }, 15_000);
  test("and another at the same moment get a number each", async () => {
    const start = count;
    const taken = () => `0x${(start + chain.sent.length).toString(16)}`;
    // Slow to work out the fees: both would have asked for their number by then.
    const slow = async () => { await Bun.sleep(150); return "0x5208"; };
    serves(FIRST, ARB, { ...now, eth_getTransactionCount: taken, eth_estimateGas: slow });
    serves(SECOND, ARB, now);
    const answers = await Promise.all([send(), send(), send()]);
    expect(answers.every((a) => a.txHash)).toBe(true);
    expect(chain.sent.map((raw) => parseTransaction(raw).nonce)).toEqual([start, start + 1, start + 2]);
    count += 3;
  }, 15_000);
  test("does not take the place of one that still waits, however long", async () => {
    let waiting: Hex | undefined;
    const lookup = ([hash]: Hex[]) => (waiting && keccak256(waiting) === hash ? { hash, blockNumber: null, from: wallets.main.address, to: TO, value: "0x1", input: "0x", nonce: "0x7", gas: "0x5208", type: "0x2", chainId: "0xa4b1" } : null);
    const start = count;
    // Neither counts it, and the second knows it.
    serves(FIRST, ARB, { ...now, eth_getTransactionCount: () => `0x${start.toString(16)}`, eth_getTransactionByHash: () => null });
    serves(SECOND, ARB, { ...now, eth_getTransactionCount: () => `0x${start.toString(16)}`, eth_getTransactionByHash: lookup });
    await send();
    waiting = chain.sent[0];
    later(10);
    try {
      expect((await send()).txHash).toBeDefined();
      expect(went()).toEqual([start, start + 1]);
      // Dropped by everybody: its number is used again.
      waiting = undefined;
      later(10);
      await send();
      expect(went()).toEqual([start, start + 1, start]);
    } finally { shift = 0; }
  }, 15_000);

  // Two nodes that know only what they were given, and count from the same block.
  describe("with nodes that know different things", () => {
    const pools = { [FIRST]: new Set<Hex>(), [SECOND]: new Set<Hex>() };
    const node = (host: string, instead: Record<string, (params: any[]) => unknown> = {}) => serves(host, ARB, {
      ...now,
      eth_sendRawTransaction: ([raw]) => { pools[host]!.add(keccak256(raw)); chain.sent.push(raw); return keccak256(raw); },
      eth_getTransactionByHash: ([hash]) => (pools[host]!.has(hash) ? { hash, blockNumber: null, from: wallets.main.address, to: TO, value: "0x1", input: "0x", nonce: "0x7", gas: "0x5208", type: "0x2", chainId: "0xa4b1" } : null),
      ...instead,
    });
    const limited = () => { throw Object.assign(new Error("limit exceeded"), { code: -32005 }); };
    beforeEach(() => { for (const pool of Object.values(pools)) pool.clear(); });
    afterEach(() => { shift = 0; });

    test("one that does not say is not one that has nothing", async () => {
      node(FIRST);
      node(SECOND);
      await send();
      pools[FIRST]!.clear();
      later(5);
      node(SECOND, { eth_getTransactionByHash: limited });
      expect((await send()).error).toContain("does not know the transaction before");
      expect(went()).toEqual([count]);
      // After a long time the word of the others is enough.
      later(40);
      await send();
      expect(went()).toEqual([count, count]);
    }, 30_000);
    test("the one that knows it is asked, also when it does not serve the rest", async () => {
      node(FIRST);
      node(SECOND);
      await send();
      later(5);
      node(FIRST, { eth_estimateGas: limited });
      await send();
      expect(went()).toEqual([count, count + 1]);
      // Both got the one that comes behind.
      await until(() => pools[SECOND]!.size === 1 && pools[FIRST]!.size === 2, "both nodes");
    }, 30_000);
    test("a node that is behind does not bring back a number of another app", async () => {
      node(FIRST);
      node(SECOND);
      await send();
      // The one before it was not kura's, and this node has not seen it.
      node(FIRST, { eth_getTransactionCount: () => `0x${(count - 1).toString(16)}` });
      await send();
      expect(went()).toEqual([count, count + 1]);
    }, 30_000);
    test("an address without credit does not make it wait longer", async () => {
      node(FIRST, { eth_sendRawTransaction: () => { throw new Error("down"); } });
      web.hosts[SECOND] = () => new Response("", { status: 401 });
      expect((await send()).error).toContain("Look up");
      node(FIRST);
      later(1);
      expect((await send()).error).toContain("try again in");
      later(2);
      expect((await send()).txHash).toBeDefined();
      expect(went()).toEqual([count]);
    }, 40_000);
    test("a dropped one leaves no gap", async () => {
      node(FIRST);
      node(SECOND);
      const first = await send();
      await send();
      for (const pool of Object.values(pools)) pool.delete(first.txHash!);
      later(60);
      await send();
      await send();
      expect(went()).toEqual([count, count + 1, count, count + 2]);
    }, 30_000);
    test("the agents' wallet too looks at all of them", async () => {
      const { sendFrom } = await import("../core/signer.ts");
      node(FIRST);
      node(SECOND);
      const urls = getKnownChain(ARB)!.publicRpcs!.map((x) => x.url);
      const guard = { signal: new AbortController().signal, claim: async () => true };
      const go = (url: string, value: string) => sendFrom(wallets.main, { chainId: ARB, to: TO, value }, guard, { rpcUrl: url, others: urls.filter((u) => u !== url) });
      await go(urls[1]!, "1");
      later(5);
      await go(urls[0]!, "2");
      expect(went()).toEqual([count, count + 1]);
    }, 30_000);
  });
  test("starts again with the second when the first does not serve what it needs", async () => {
    for (const method of ["eth_getTransactionCount", "eth_estimateGas"]) {
      count += 10;
      const before = chain.sent.length;
      serves(FIRST, ARB, { ...now, [method]: () => { throw Object.assign(new Error("limit exceeded"), { code: -32005 }); } });
      const second = serves(SECOND, ARB, now);
      expect((await send()).txHash).toBeDefined();
      expect(chain.sent).toHaveLength(before + 1);
      expect(second).toContain("eth_sendRawTransaction");
    }
  }, 15_000);
  test("with a number far ahead of what the other counts is not signed", async () => {
    serves(FIRST, ARB, { ...now, eth_getTransactionCount: () => "0x3b9aca00" });
    serves(SECOND, ARB, now);
    const began = performance.now();
    expect((await send()).error).toContain("do not agree on the number");
    expect(performance.now() - began).toBeLessThan(3_000);
    // And it leaves no memory of that number.
    serves(FIRST, ARB, now);
    await send();
    expect(went()).toEqual([count]);
  });
  test("with a fee that only one address asks for is not signed", async () => {
    const dear = { eth_getBlockByNumber: () => ({ ...block(0), baseFeePerGas: "0x9184e72a000" }), eth_maxPriorityFeePerGas: () => "0x9184e72a000", eth_gasPrice: () => "0x9184e72a000" };
    serves(FIRST, ARB, { ...now, ...dear });
    serves(SECOND, ARB, now);
    expect((await send()).error).toContain("the fee would be up to");
    expect(chain.sent).toEqual([]);
    // Dear everywhere: then that is what it costs.
    serves(SECOND, ARB, { ...now, ...dear });
    expect((await send()).txHash).toBeDefined();
  });
  test("is looked at in the bytes that are signed", async () => {
    const good = { type: "0x2", chainId: "0xa4b1", nonce: `0x${count.toString(16)}`, gas: "0x5208", maxFeePerGas: "0x20", maxPriorityFeePerGas: "0x1", to: TO, input: "0x" };
    serves(SECOND, ARB, now);
    for (const odd of [{ type: "0x0", gasPrice: "0x9184e72a000" }, { nonce: "0x9999" }]) {
      serves(FIRST, ARB, { ...now, eth_fillTransaction: ([tx]) => ({ raw: "0x", tx: { ...good, value: tx.value, ...odd } }) });
      await send();
      for (const raw of chain.sent) {
        const tx = parseTransaction(raw);
        expect(tx.nonce).toBe(count);
        expect((tx.maxFeePerGas ?? tx.gasPrice)! < 1_000_000_000n).toBe(true);
      }
      chain.sent.length = 0;
      count += 10;
    }
  });
  test("with a dear fee goes out when nobody else can be asked", async () => {
    // 21000 gas at 1000 gwei: above the first amount, far below the second.
    const dear = { eth_getBlockByNumber: () => ({ ...block(0), baseFeePerGas: "0xe8d4a51000" }), eth_gasPrice: () => "0xe8d4a51000" };
    serves(FIRST, ARB, { ...now, ...dear });
    // Behind, with a price from before: no word on it.
    serves(SECOND, ARB, { eth_getBlockByNumber: () => block(600) });
    expect((await send()).txHash).toBeDefined();
    count++;
    web.hosts[SECOND] = () => new Response("", { status: 503 });
    expect((await send()).txHash).toBeDefined();
  });
  test("asks no address that is behind for a second word", async () => {
    count += 400;
    serves(FIRST, ARB, now);
    serves(SECOND, ARB, { eth_getBlockByNumber: () => block(500), eth_getTransactionCount: () => `0x${(count - 50).toString(16)}` });
    expect((await send()).txHash).toBeDefined();
  });
  test("that would fail is not tried elsewhere", async () => {
    serves(FIRST, ARB, { ...now, eth_estimateGas: () => { throw Object.assign(new Error("execution reverted: no"), { code: 3 }); } });
    const second = serves(SECOND, ARB, now);
    expect((await send()).error).toContain("no");
    expect(second).not.toContain("eth_estimateGas");
  });
  test("that is refused does not make kura forget the one before it", async () => {
    let refuse = false;
    // A node that never saw the first one.
    const start = count;
    let seen = start;
    serves(FIRST, ARB, { ...now, eth_getTransactionCount: () => `0x${seen.toString(16)}`, eth_getTransactionByHash: () => null, ...{ eth_sendRawTransaction: ([raw]: Hex[]) => { if (refuse) throw new Error("insufficient funds"); chain.sent.push(raw!); return keccak256(raw!); } } });
    serves(SECOND, ARB, { ...now, eth_getTransactionByHash: () => null });
    await send();
    seen = start + 1;
    refuse = true;
    expect((await send()).error).toContain("insufficient funds");
    refuse = false;
    seen = start;
    setTimeout(() => { seen = start + 1; }, 700);
    await send();
    expect(chain.sent.map((raw) => parseTransaction(raw).nonce)).toEqual([start, start + 1]);
  }, 15_000);
  test("waits until the one before it is counted", async () => {
    serves(FIRST, ARB, now);
    serves(SECOND, ARB, now);
    await send();
    setTimeout(() => { count++; }, 600);
    await send();
    expect(chain.sent.map((raw) => parseTransaction(raw).nonce)).toEqual([count - 1, count]);
  });
});

describe("what a wallet has", () => {
  const USDC = "0x00000000000000000000000000000000000000c1", NEW = "0x00000000000000000000000000000000000000c2";
  const holds: Record<string, bigint> = {};
  const broken = new Set<string>();
  let number = 1;
  let listed: string[] = [], index = 0, history = 0, coin = 1n;
  const asset = (address: string) => ({ tokenType: "ERC20", contractAddress: address, tokenSymbol: address === USDC ? "USDC" : "NEW", tokenDecimals: 6, balanceRawInteger: "5", tokenPrice: "1" });
  beforeEach(() => {
    web.keys = ["dev.rpc.ankr"];
    clearProviderKeys();
    serves(FIRST, ARB, {
      ...now,
      eth_getBalance: () => `0x${coin.toString(16)}`,
      eth_getTransactionCount: () => `0x${number.toString(16)}`,
      eth_call: ([{ data }]) => {
        const { args } = decodeFunctionData({ abi: multicall3Abi, data });
        return encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: (args as unknown as [{ target: string }[]])[0].map(({ target }) => ({ success: !broken.has(target.toLowerCase()), returnData: encodeAbiParameters([{ type: "uint256" }], [holds[target.toLowerCase()] ?? 0n]) })) });
      },
    });
    serves(SECOND, ARB, down);
    web.hosts["api.coingecko.com"] = () => ({ ethereum: { usd: 2000 } });
    web.hosts["rpc.ankr.com"] = ({ method }) => {
      if (method === "ankr_getAccountBalance") { index++; return { result: { assets: listed.map(asset) } }; }
      if (method === "ankr_getTokenPrice") return { result: { usdPrice: "1" } };
      history++;
      return { result: { transactions: [], transfers: [] } };
    };
  });
  const owner = "0x00000000000000000000000000000000000000e1";
  const tokens = async (fresh = "") => ((await call(`/portfolio?chain=${ARB}&address=${owner}${fresh}`)).body.tokens as { symbol: string; balance: string }[]).filter((t) => t.symbol !== "ETH").map((t) => `${t.balance} ${t.symbol}`);

  test("the amounts come from the contracts, the list seldom from Ankr", async () => {
    listed = [USDC];
    holds[USDC] = 1_234n;
    expect(await tokens("&fresh=1")).toEqual(["1234 USDC"]);
    const asked = index;
    const { tokenBalances } = await import("../core/balance.ts");
    holds[USDC] = 99n;
    expect((await tokenBalances(ARB, owner)).map((t) => t.balance)).toEqual(["99"]);
    holds[USDC] = 0n;
    expect(await tokenBalances(ARB, owner)).toEqual([]);
    expect(index).toBe(asked);
  });
  test("without credit the known tokens are still there", async () => {
    holds[USDC] = 7n;
    web.hosts["rpc.ankr.com"] = () => new Response("", { status: 401 });
    expect(await tokens("&fresh=1")).toEqual(["7 USDC"]);
  });
  test("a new token shows after a fresh look", async () => {
    listed = [USDC, NEW];
    holds[NEW] = 3n;
    expect((await tokens("&fresh=1")).sort()).toEqual(["3 NEW", "7 USDC"]);
  });
  const direct = async (address: Hex, answer: { token: string; symbol?: string; decimals?: number }[] | Error, options = {}) => {
    const { holdings } = await import("../core/holdings.ts");
    let asked = 0;
    const found = await holdings(ARB, address, async () => {
      asked++;
      await Bun.sleep(20);
      if (answer instanceof Error) throw answer;
      return answer.map(({ token, symbol = "T", decimals = 6 }) => ({ token: token as Hex, symbol, decimals, balance: "5" }));
    }, options);
    return { found, asked };
  };
  const who = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Hex;
  test("two first looks at once ask once and see the same", async () => {
    holds[USDC] = 5n;
    const [a, b] = await Promise.all([direct(who(0xe2), [{ token: USDC }]), direct(who(0xe2), [{ token: USDC }])]);
    expect([a!.found.length, b!.found.length, a!.asked + b!.asked]).toEqual([1, 1, 1]);
  });
  test("a token that grows with every block is no change", async () => {
    const { lastChange } = await import("../core/holdings.ts");
    holds[USDC] = 1_000_000_000n;
    await direct(who(0xe3), [{ token: USDC }]);
    for (let i = 0; i < 5; i++) { holds[USDC]! += 1_000n; await direct(who(0xe3), [{ token: USDC }]); }
    const first = await lastChange(ARB, who(0xe3));
    await Bun.sleep(5);
    expect(await lastChange(ARB, who(0xe3))).toBe(first);
    holds[USDC]! += 100_000_000n;
    expect(await lastChange(ARB, who(0xe3))).toBeGreaterThan(first);
  });
  test("an index that says nothing and no list is an error, not an empty wallet", async () => {
    await expect(direct(who(0xe4), new Error("no credit"))).rejects.toThrow("no credit");
    await expect(direct(who(0xe4), new Error("no credit"))).rejects.toThrow("nobody says");
  });
  test("a token that cannot be read keeps its amount and hides nothing else", async () => {
    holds[USDC] = 5n; holds[NEW] = 6n;
    await direct(who(0xe5), [{ token: USDC }, { token: NEW }]);
    broken.add(NEW);
    expect((await direct(who(0xe5), [])).found.map((t) => t.balance)).toEqual(["5", "6"]);
    broken.add(USDC);
    expect((await direct(who(0xe5), [{ token: USDC }, { token: NEW }, { token: TO }], { fresh: true })).found).toHaveLength(2);
    broken.clear();
  });
  test("a better name and decimals replace the first ones", async () => {
    await direct(who(0xe6), [{ token: USDC, symbol: "?", decimals: 18 }]);
    expect((await direct(who(0xe6), [{ token: USDC, symbol: "USDX", decimals: 6 }], { fresh: true })).found[0]).toMatchObject({ symbol: "USDX", decimals: 6 });
  });
  test("of very many the most valuable stay", async () => {
    const many = Array.from({ length: 260 }, (_, i) => who(0x9000 + i));
    for (const t of many) holds[t] = 1n;
    for (let i = 0; i < 3; i++) {
      const { found } = await direct(who(0xe7), many.map((token) => ({ token })), { fresh: true });
      expect(found.slice(0, 100).map((t) => t.token)).toEqual(many.slice(0, 100));
    }
  });
  test("more than fit in the list are no change every time", async () => {
    const { lastChange } = await import("../core/holdings.ts");
    const many = Array.from({ length: 230 }, (_, i) => ({ token: who(0x9000 + i) }));
    for (let i = 0; i < 2; i++) await direct(who(0xe9), many, { fresh: true });
    const first = await lastChange(ARB, who(0xe9));
    await Bun.sleep(5);
    await direct(who(0xe9), many, { fresh: true });
    expect(await lastChange(ARB, who(0xe9))).toBe(first);
  });
  test("a node that is behind does not put old amounts back", async () => {
    holds[USDC] = 100n; number = 5;
    await direct(who(0xea), [{ token: USDC }]);
    holds[USDC] = 40n; number = 6;
    expect((await direct(who(0xea), [])).found[0]!.balance).toBe("40");
    holds[USDC] = 100n; number = 5;
    expect((await direct(who(0xea), [])).found[0]!.balance).toBe("40");
    number = 1;
  });
  test("a new token is a change, also for the history", async () => {
    const { lastChange } = await import("../core/holdings.ts");
    await direct(who(0xe8), [{ token: USDC }]);
    const first = await lastChange(ARB, who(0xe8));
    await Bun.sleep(5);
    await direct(who(0xe8), [{ token: USDC }, { token: NEW }], { fresh: true });
    expect(await lastChange(ARB, who(0xe8))).toBeGreaterThan(first);
  });
  test("dollars become an amount only with a price", async () => {
    const { fromDollars } = await import("../core/prices.ts");
    expect(fromDollars("$5", 2_000, 18, "ETH")).toBe(2_500_000_000_000_000n);
    expect(() => fromDollars("$5", null, 18, "ETH")).toThrow("no price");
    for (const bad of ["$", "$-1", "$x", "$0"]) expect(() => fromDollars(bad, 1, 6, "USDC")).toThrow("bad amount");
  });
  test("the history is asked again only when the wallet changed", async () => {
    const { lastChange } = await import("../core/holdings.ts");
    const before = await lastChange(ARB, owner);
    expect(await lastChange(ARB, owner)).toBe(before);
    // The clock counts whole milliseconds.
    await Bun.sleep(5);
    coin = 2n;
    await until(async () => (await lastChange(ARB, owner)) > before);
    expect(history).toBe(0);
  });
});
