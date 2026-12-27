import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync, mkdirSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { encodeFunctionData, erc20Abi, parseAbi, parseTransaction, recoverMessageAddress, recoverTransactionAddress, recoverTypedDataAddress, stringToHex, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { counted, ask, audit, call, chain, grant, home, keychain, NFT, settle, simulation, SITE, startDaemon, terminal, touchId, until, wallets, web, writeState } from "../testing/stand-ins.ts";
import { forgetNumbers } from "../core/signer.ts";
import { agentsWallet, readAgentsLog, startAgents, stopAgents } from "../core/agents.ts";
import type { Address } from "../core/types.ts";
import { changeHotChains, loadHotChains, networkKind, reloadHotChains, writeHotChains } from "../core/chains.ts";
import { upsertWallet } from "../core/config.ts";
import { createGeneratedWallet } from "../core/wallet.ts";
import { run as kura } from "../cli/index.ts";
import { parse, run as kuraAgents } from "../cli/commands/agents.ts";
import { run as kuraChain } from "../cli/commands/chain.ts";
import { ROUTES } from "./server.ts";

const TO = "0x00000000000000000000000000000000000000aa";
const CONTRACT = "0x00000000000000000000000000000000000000c0";
const SEPOLIA = 11155111, LOCAL = 31337;
const FILE = join(home, "agents.json"), LOG = join(home, "agents.jsonl");
const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : null);
const caps = { history: "rpc-only", simulation: "rpc-only", risk: "minimal", contractSource: "none" } as const;
const local = (id = LOCAL) => ({ id, name: `Local ${id}`, symbol: "ETH", tier: 2 as const, rpcUrl: `https://chain.test/${id}`, explorer: "", capabilities: caps });

let agents: Hex;
const TX = { kind: "eth_sendTransaction", chainId: SEPOLIA, payload: { to: TO, value: "0x1" } };
const MESSAGE = { kind: "personal_sign", chainId: 1, payload: { params: [stringToHex("hello")] } };
const typed = (domain: Record<string, unknown> = {}) => ({
  domain: { name: "Test", chainId: SEPOLIA, verifyingContract: CONTRACT, ...domain },
  types: { Note: [{ name: "text", type: "string" }] }, primaryType: "Note", message: { text: "hi" },
});
const TYPED = { kind: "eth_signTypedData_v4", chainId: SEPOLIA, payload: { params: [undefined, JSON.stringify(typed())] } };
const KINDS = { "a transaction": TX, "a message": MESSAGE, "typed data": TYPED, "a connect": { kind: "connect", chainId: 1 } };

// What an agent asks for, with everything that has to be there.
async function agent(body: Record<string, unknown>, options: Parameters<typeof call>[2] = {}) {
  const r = await call("/agents/requests", { source: `shim:${SITE}`, origin: SITE, agent: "research", ...body }, options);
  expect(r.status).toBe(200);
  return r.body;
}
async function quietly(run: () => Promise<void>): Promise<string> {
  const lines: string[] = [], real = console.log;
  console.log = (...words) => void lines.push(words.join(" "));
  try { await run(); } finally { console.log = real; }
  return lines.join("\n");
}
const nothingSigned = () => {
  expect(chain.sent).toEqual([]);
  expect(audit().filter((e) => e.type.endsWith("_signed"))).toEqual([]);
};

beforeAll(async () => {
  await startDaemon();
  await writeHotChains([local()]);
  await quietly(() => kuraAgents({ _: ["create"] }));
  agents = (await agentsWallet())!.address;
});
beforeEach(async () => {
  if ((await agentsWallet())!.stopped) await startAgents();
  await settle();
  web.rpc = {
    eth_getBalance: () => "0xde0b6b3a7640000",
    eth_getTransactionCount: ([address], id) => `0x${(7 + (address.toLowerCase() === agents.toLowerCase() ? chain.sent.length : (counted.get(id!) ?? 0))).toString(16)}`,
  };
  web.asked.length = 0;
  rmSync(LOG, { force: true });
});
afterEach(settle);

describe("the agents' wallet signs without the user", () => {
  const quiet = () => {
    expect(terminal.popups).toEqual([]);
    expect(touchId.log()).toEqual([]);
    expect(web.asked).toEqual([]);
  };
  test("a transaction", async () => {
    const { decision, txHash } = await agent(TX);
    expect(decision).toBe("approve");
    expect(chain.sent).toHaveLength(1);
    expect(await recoverTransactionAddress({ serializedTransaction: chain.sent[0] as never })).toBe(agents);
    expect(parseTransaction(chain.sent[0]!)).toMatchObject({ chainId: SEPOLIA, to: TO, value: 1n, nonce: 7 });
    expect((await readAgentsLog()).at(-1)).toMatchObject({ agent: "research", site: SITE, chainId: SEPOLIA, did: "sent", txHash });
    quiet();
  });
  test("on a local chain, also to deploy", async () => {
    await agent({ kind: "eth_sendTransaction", chainId: LOCAL, payload: { data: "0x6001600155" } });
    const tx = parseTransaction(chain.sent[0]!);
    expect(tx).toMatchObject({ chainId: LOCAL, data: "0x6001600155" });
    expect(tx.to).toBeUndefined();
    quiet();
  });
  test("a number and fees of its own are signed as they stand", async () => {
    await agent({ ...TX, payload: { ...TX.payload, nonce: "0x3", maxFeePerGas: "0x64", maxPriorityFeePerGas: "0x5" } });
    await agent({ ...TX, payload: { ...TX.payload, gasPrice: "0x63" } });
    expect(parseTransaction(chain.sent[0]!)).toMatchObject({ nonce: 3, maxFeePerGas: 100n, maxPriorityFeePerGas: 5n });
    expect(parseTransaction(chain.sent[1]!)).toMatchObject({ type: "legacy", nonce: 8, gasPrice: 99n });
    for (const wrong of [{ nonce: "x" }, { nonce: -1 }, { maxFeePerGas: "1.5" }, { gasPrice: "0x1", maxFeePerGas: "0x2" }]) expect((await agent({ ...TX, payload: { ...TX.payload, ...wrong } })).reason).toBe("bad_request");
    expect((await agent({ ...TX, payload: { ...TX.payload, accessList: [{ address: TO, storageKeys: [] }] } })).reason).toBe("not_supported");
    expect(chain.sent).toHaveLength(2);
  });
  test("one that replaces another is worked out in its place", async () => {
    // Nearly all of it is on its way out with the one that is replaced.
    web.rpc.eth_getBalance = ([, block]) => (block === "pending" ? "0x1" : "0xde0b6b3a7640000");
    let block: unknown;
    web.rpc.eth_estimateGas = (params) => { block = params[1]; return "0x5208"; };
    expect((await agent({ ...TX, payload: { to: TO, value: "0xc7d713b49da0000", nonce: "0x4" } })).decision).toBe("approve");
    expect(block === undefined || block === "latest").toBe(true);
  });
  test("a number that does not fit is refused in words, and holds nobody up", async () => {
    const own = (nonce: string, name = "research") => agent({ ...TX, agent: name, payload: { ...TX.payload, nonce } });
    const began = performance.now();
    expect(await own("0x20")).toMatchObject({ reason: "would_fail", error: expect.stringContaining("is 7: with 32") });
    expect(performance.now() - began).toBeLessThan(2_000);
    expect((await own("0x5", "one")).decision).toBe("approve");
    expect(await own("0x5", "two")).toMatchObject({ reason: "would_fail", error: expect.stringContaining("a transaction of the agent one") });
    expect((await own("0x5", "one")).decision).toBe("approve");
    web.rpc.eth_getTransactionByHash = () => null;
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      return body.includes("eth_sendRawTransaction") ? Response.json({ jsonrpc: "2.0", id: JSON.parse(body).id, error: { code: -32000, message: "nonce too low" } }) : real(input, init);
    }) as typeof fetch;
    try {
      expect(await own("0x2")).toMatchObject({ decision: "reject", reason: "would_fail", error: expect.stringContaining("nonce") });
    } finally { globalThis.fetch = real; }
  });
  test("gas is worked out with what is still on its way", async () => {
    let block: unknown;
    web.rpc.eth_estimateGas = (params) => { block = params[1]; return "0x5208"; };
    await agent(TX);
    expect(block).toBe("pending");
  });
  test("a message and typed data", async () => {
    const message = await agent(MESSAGE);
    expect(await recoverMessageAddress({ message: "hello", signature: message.signature })).toBe(agents);
    const data = await agent(TYPED);
    expect(await recoverTypedDataAddress({ ...typed(), signature: data.signature } as never)).toBe(agents);
    quiet();
  });
  test("a connect answers its address, on whatever network the page is", async () => {
    expect(await agent({ kind: "connect", chainId: 1 })).toEqual({ decision: "approve", accounts: [agents] });
    quiet();
  });
});

describe("nothing leads from one wallet to the other", () => {
  test("what agents do changes nothing of his", async () => {
    writeState(grant("main"));
    const before = [read(join(home, "state.json")), audit().length, (await call("/events")).body.events.length];
    for (const body of Object.values(KINDS)) expect((await agent(body)).decision).toBe("approve");
    expect([read(join(home, "state.json")), audit().length, (await call("/events")).body.events.length]).toEqual(before);
    expect((await call("/requests")).body.pending).toEqual([]);
  });

  test("a payload that names a wallet, a source or an agent changes nothing", async () => {
    const more = { walletName: "main", wallet: "main", agent: "other", source: "tui:send" };
    for (const source of ["cli:x", "tui:x", "mcp:x", `shim:${SITE}`]) await agent({ ...TX, source, payload: { ...TX.payload, ...more } });
    for (const raw of chain.sent) expect(await recoverTransactionAddress({ serializedTransaction: raw as never })).toBe(agents);
    expect(chain.sent).toHaveLength(4);
  });

  test("the main wallet signs what asks for the main wallet", async () => {
    const more = { walletName: "agents", wallet: "agents", agent: "research" };
    const r = await ask({ kind: "eth_sendTransaction", payload: { to: TO, value: "0x1", ...more } });
    await r.decide("approve");
    await r.answer;
    expect(await recoverTransactionAddress({ serializedTransaction: chain.sent[0] as never })).toBe(wallets.main.address);
  });

  for (const wallet of ["", "main", "second", "agent", "Agents", "agents ", null, 0, false, [], ["agents"], {}]) {
    test(`wallet ${JSON.stringify(wallet)} is no wallet of the agents, and none of his`, async () => {
      for (const body of Object.values(KINDS)) expect(await agent({ ...body, wallet })).toMatchObject({ decision: "reject", reason: "no_such_wallet" });
      for (const body of Object.values(KINDS)) {
        const r = await call("/requests", { source: "cli:x", ...body, wallet });
        expect(r.body).toMatchObject({ decision: "reject", reason: "no_such_wallet" });
      }
      expect(terminal.popups).toEqual([]);
      nothingSigned();
    });
  }
  test("the field is refused on his route also when it says agents", async () => {
    expect((await call("/requests", { source: "cli:x", ...TX, wallet: "agents" })).body.reason).toBe("no_such_wallet");
    expect(terminal.popups).toEqual([]);
  });

  test("an address the page names has to be the one that signs", async () => {
    const { main } = wallets;
    const named = (address: string) => [
      { ...TX, payload: { ...TX.payload, from: address } },
      { ...MESSAGE, payload: { params: [stringToHex("hello"), address] } },
      { ...TYPED, payload: { params: [address, JSON.stringify(typed())] } },
    ];
    for (const body of named(main.address)) expect((await agent(body)).reason).toBe("bad_request");
    for (const body of named(agents.toLowerCase())) {
      expect((await agent(body)).decision).toBe("approve");
      expect((await call("/requests", { source: "cli:x", ...body })).body.reason).toBe("no_such_wallet");
    }
    expect(terminal.popups).toEqual([]);
  });

  test("an address agents sent to is still new for his wallets", async () => {
    await agent(TX);
    const r = await ask({ kind: "eth_sendTransaction", payload: { to: TO, value: "0x1" } });
    let findings: { id: string }[] = [];
    await until(async () => { findings = (await call(`/requests/${r.id}`)).body.risk?.findings ?? []; return findings.length > 0; }, "findings");
    expect(findings.map((f) => f.id)).toContain("new-recipient");
  });

  describe("his window warns of an address that only looks like one of his wallets", () => {
    const own = wallets.second.address, fake = `${own.slice(0, 10)}${"0".repeat(24)}${own.slice(-8)}`.toLowerCase() as Address;
    const said = `${fake} only looks like the wallet second, which is ${own}. It is another address`;
    const erc20 = (functionName: "transfer" | "transferFrom" | "approve", ...args: unknown[]) => ({ to: TOKEN, data: encodeFunctionData({ abi: erc20Abi, functionName, args } as never) });
    const TOKEN = "0x00000000000000000000000000000000000000c1", ME = wallets.main.address;
    const found = async (body: object) => {
      const r = await ask({ kind: "eth_sendTransaction", ...body });
      let risk: { level: string; findings: { id: string; message: string }[] } | undefined;
      await until(async () => { risk = (await call(`/requests/${r.id}`)).body.risk; return !!risk; }, "findings");
      return { level: risk!.level, message: risk!.findings.find((f) => f.id === "lookalike")?.message.toLowerCase() };
    };
    const typed = { domain: { name: "Token", version: "1", chainId: 8453, verifyingContract: TOKEN }, primaryType: "TransferWithAuthorization",
      types: { TransferWithAuthorization: [["from", "address"], ["to", "address"], ["value", "uint256"], ["validAfter", "uint256"], ["validBefore", "uint256"], ["nonce", "bytes32"]].map(([name, type]) => ({ name, type })) },
      message: { from: ME, to: fake, value: "1", validAfter: "0", validBefore: "1900000000", nonce: `0x${"1".repeat(64)}` } };

    for (const [what, body] of Object.entries({
      "coin": { payload: { to: fake, value: "0x1" } }, "coin with data": { payload: { to: fake, value: "0x1", data: "0x00" } },
      "a token": { payload: erc20("transfer", fake, 1n) }, "a token, from": { payload: erc20("transferFrom", ME, fake, 1n) }, "an approval": { payload: erc20("approve", fake, 1n) },
      "who gets what a swap gives": { payload: { to: TOKEN, data: encodeFunctionData({ abi: parseAbi(["function multicall(bytes[])", "function exactInput((bytes path, address recipient, uint256 amountIn))"]), functionName: "multicall", args: [[encodeFunctionData({ abi: parseAbi(["function exactInput((bytes path, address recipient, uint256 amountIn))"]), args: [{ path: "0x12", recipient: fake, amountIn: 5n }] })]] }) } },
      "an NFT": { payload: { to: TOKEN, data: encodeFunctionData({ abi: parseAbi(["function safeTransferFrom(address,address,uint256)"]), args: [ME, fake, 7n] }) } },
      "coin along with a permission taken back": { payload: { ...erc20("approve", ME, 0n), to: fake, value: "0x1" } },
      "somebody inside of typed data": { kind: "eth_signTypedData_v4", payload: { params: [ME, JSON.stringify({ ...typed, primaryType: "Order", types: { Order: [{ name: "receiver", type: "address" }] }, message: { receiver: fake } })] } },
      "a payment by signature": { kind: "eth_signTypedData_v4", payload: { params: [ME, JSON.stringify(typed)] } },
    })) test(what, async () => { expect(await found(body)).toEqual({ level: "danger", message: said.toLowerCase() }); });

    test("and not of the real one, or when a permission is taken back", async () => {
      expect((await found({ payload: { to: own, value: "0x1" } })).message).toBeUndefined();
      expect((await found({ payload: erc20("approve", fake, 0n) })).message).toBeUndefined();
      // At a contract for NFTs, 0 is the number of one.
      expect((await found({ payload: { ...erc20("approve", fake, 0n), to: NFT } })).message).toBe(said.toLowerCase());
    });

    test("before the other checks are through", async () => {
      simulation.gate.hold();
      const r = await ask({ kind: "eth_sendTransaction", payload: { to: fake, value: "0x1" } });
      let detail: { warned?: { level: string; message: string }; risk?: unknown } = {};
      await until(async () => { detail = (await call(`/requests/${r.id}`)).body; return !!detail.warned; }, "the warning");
      expect(detail).toMatchObject({ warned: { level: "danger", message: said } });
      expect(detail.risk).toBeUndefined();
    });
  });

  test("no wallet of his can take its name or its address", async () => {
    for (const name of ["agents", "Agents"]) await expect(createGeneratedWallet(name)).rejects.toThrow("agents");
    await expect(upsertWallet({ name: "watch", address: agents, createdAt: "", watchOnly: true, source: "watch" } as never)).rejects.toThrow("agents");
    for (const path of ["/balance?wallet=agents", "/portfolio?wallet=agents", "/history?wallet=agents"]) expect((await call(path)).status).toBe(400);
  });

  test("a page reaches neither route of it, and cannot speak for an agent", async () => {
    for (const route of ROUTES.filter((r) => String(r.pattern).includes("agents"))) expect(route).toMatchObject({ authRequired: true });
    expect((await call("/agents", undefined, { page: SITE })).status).toBe(403);
    expect((await call("/agents/requests", { ...TX, agent: "x", source: `shim:${SITE}` }, { page: SITE })).status).toBe(403);
    expect((await call("/requests", { kind: "connect", chainId: 1, agent: "x", source: `shim:${SITE}`, origin: SITE }, { page: SITE })).status).toBe(403);
    expect(terminal.popups).toEqual([]);
  });

  test("his Touch ID and the agents do not wait for each other", async () => {
    touchId.hold();
    const r = await ask({ kind: "personal_sign", payload: { params: [stringToHex("his")] } });
    await r.decide("approve");
    await until(() => touchId.log().length > 0, "Touch ID");
    expect((await agent(MESSAGE)).decision).toBe("approve");
    touchId.touch();
    expect((await r.answer).signature).toBeDefined();
  });
});

describe("his own wallets", () => {
  test("a key that is not the one of the address signs nothing", async () => {
    const state = JSON.parse(read(join(home, "state.json"))!);
    state.wallets.main.address = `0x0${agents.slice(3)}`;
    writeFileSync(join(home, "state.json"), JSON.stringify(state));
    for (const body of [{ kind: "eth_sendTransaction", payload: { to: TO, value: "0x1" } }, { kind: "personal_sign", payload: { params: [stringToHex("x")] } }]) {
      const r = await ask(body);
      await r.decide("approve");
      expect((await r.answer).error).toContain("not the one of this wallet");
    }
    nothingSigned();
  });
  test("a wallet that is gone opens no window", async () => {
    expect((await call("/requests", { kind: "personal_sign", chainId: 8453, source: "cli:x", payload: { walletName: "gone", params: ["0x61"] } })).body).toEqual({ decision: "reject", error: "there is no wallet gone" });
    expect(terminal.popups).toEqual([]);
  });
  test("a deploy with an empty `to` is a deploy", async () => {
    const r = await ask({ kind: "eth_sendTransaction", payload: { to: "", data: "0x6001600155" } });
    await r.decide("approve");
    expect((await r.answer).txHash).toBeDefined();
    expect(parseTransaction(chain.sent[0]!).to).toBeUndefined();
  });
  test("where he sent something on a local chain is still new on a real one", async () => {
    const send = async (chainId: number) => {
      const r = await ask({ kind: "eth_sendTransaction", chainId, payload: { to: TO, value: "0x1" } });
      let risk: { findings: { id: string }[] } | undefined;
      await until(async () => { risk = (await call(`/requests/${r.id}`)).body.risk; return !!risk; }, "findings");
      await r.decide("approve");
      await r.answer;
      return risk!.findings.map((f) => f.id).includes("new-recipient");
    };
    expect([await send(LOCAL), await send(8453), await send(8453)]).toEqual([true, true, false]);
  });
  test("an RPC cannot make another transaction out of the one that was shown", async () => {
    const good = { type: "0x2", chainId: "0x2105", nonce: "0x1", gas: "0x5208", maxFeePerGas: "0x20", maxPriorityFeePerGas: "0x1", to: TO, value: "0x1", input: "0x" };
    for (const bad of [{ chainId: "0x1" }, { to: CONTRACT }, { value: "0x2" }, { input: "0x01" }]) {
      web.rpc.eth_fillTransaction = () => ({ raw: "0x", tx: { ...good, ...bad } });
      const r = await ask({ kind: "eth_sendTransaction", payload: { to: TO, value: "0x1" } });
      await r.decide("approve");
      const answer = await r.answer;
      for (const raw of chain.sent) expect(parseTransaction(raw)).toMatchObject({ chainId: 8453, to: TO, value: 1n });
      if (!answer.txHash) expect(answer.error).toContain("another transaction");
    }
  });
  test("a connect with an odd params still opens a window", async () => {
    const r = await ask({ kind: "connect", payload: { params: {} as never } });
    await r.decide("reject");
    expect((await r.answer).decision).toBe("reject");
  });
  test("his window and Touch ID say which agent asks", async () => {
    const answer = call("/requests", { kind: "personal_sign", chainId: 8453, source: "cli:x", agent: " research ", payload: { params: [stringToHex("x")] } });
    let pending: { request: { id: string; agent?: string } }[] = [];
    await until(async () => (pending = (await call("/requests")).body.pending).length > 0);
    expect(pending[0]!.request.agent).toBe("research");
    await call(`/requests/${pending[0]!.request.id}/decision`, { decision: "approve" });
    expect((await answer).body.signature).toBeDefined();
    expect(touchId.log().join()).toContain("asked by the agent research");
    expect((await call("/requests", { kind: "connect", chainId: 1, source: "cli:x", agent: "a\nb" })).body.reason).toBe("bad_agent");
  });
});

describe("real networks are off", () => {
  test("only the numbers in the list are test networks", () => {
    for (const id of [1, 10, 56, 137, 143, 8453, 42161, 999, 260, 9, 128, 10001, 1337, 1187947933, 31336, 31347, 0, -1, 31337.5, NaN]) expect([id, networkKind(id)]).toEqual([id, "real"]);
    for (const id of [31337, 31346]) expect(networkKind(id)).toBe("local");
    for (const id of [11155111, 84532, 10143]) expect(networkKind(id)).toBe("test");
    expect(networkKind("31337" as never)).toBe("real");
  });

  test("no file makes a test out of a real network", async () => {
    await writeHotChains([local(), { ...local(10), testnet: true, rpcUrl: "http://127.0.0.1:1" }, { ...local(1187947933), testnet: true }]);
    for (const chainId of [1, 10, 8453, 1187947933]) expect(await agent({ ...TX, chainId })).toMatchObject({ decision: "reject", reason: "real_networks_off" });
    expect((await call("/agents")).body.networks.map((n: { id: number }) => n.id).sort()).toEqual([10143, SEPOLIA, LOCAL]);
    await writeHotChains([local()]);
    nothingSigned();
  });

  test("the RPC cannot either", async () => {
    web.rpc.eth_chainId = () => "0x1";
    expect((await agent(TX)).reason).toBe("unreachable");
    delete web.rpc.eth_chainId;
    web.rpc.eth_fillTransaction = () => ({ raw: "0x", tx: { type: "0x2", chainId: "0x1", nonce: "0x1", gas: "0x5208", maxFeePerGas: "0x20", maxPriorityFeePerGas: "0x1", to: TO, value: "0x1", input: "0x" } });
    await agent(TX);
    for (const raw of chain.sent) expect(parseTransaction(raw).chainId).toBe(SEPOLIA);
  });

  test("a network kura does not know is not called a real one", async () => {
    for (const chainId of [31338, 84532, 987654321]) {
      const r = await agent({ ...TX, chainId });
      expect(r.reason).toBe("unknown_network");
      expect(r.error).toStartWith(`unknown chain ${chainId}`);
    }
    for (const chainId of [1.5, "11155111", -5]) expect((await agent({ ...TX, chainId })).reason).toBe("bad_request");
  });

  const refusals: [string, Record<string, unknown>, string][] = [
    ["that names none", typed({ chainId: undefined }), "real_networks_off"],
    ["for Ethereum", typed({ chainId: 1 }), "real_networks_off"],
    ["for Ethereum, written another way", typed({ chainId: "0x1" }), "real_networks_off"],
    ["for a service beside the chain (1337)", typed({ chainId: 1337 }), "real_networks_off"],
    ["for a contract that is no contract", typed({ verifyingContract: "0x0000000000000000000000000000000000000000" }), "unreadable"],
    ["without a contract", typed({ verifyingContract: undefined }), "unreadable"],
    ["that hides its network in the domain type", { ...typed(), types: { ...typed().types, EIP712Domain: [{ name: "name", type: "string" }] } }, "real_networks_off"],
    ["for another test network than the page's", typed({ chainId: LOCAL }), "bad_request"],
    ["that says nothing", { ...typed(), primaryType: "EIP712Domain" }, "unreadable"],
  ];
  for (const [what, data, reason] of refusals) {
    test(`typed data ${what} is refused`, async () => {
      web.rpc.eth_getCode = ([address]) => (address.toLowerCase() === CONTRACT ? "0x60" : "0x");
      expect(await agent({ ...TYPED, payload: { params: [agents, JSON.stringify(data)] } })).toMatchObject({ decision: "reject", reason });
    });
  }

  test("typed data for nobody is refused, whatever the RPC says is there", async () => {
    for (const verifyingContract of ["0x0000000000000000000000000000000000000000", "0x0"]) {
      expect((await agent({ ...TYPED, payload: { params: [agents, JSON.stringify(typed({ verifyingContract }))] } })).reason).toBe("unreadable");
    }
  });

  test("a hash is no message, readable or not", async () => {
    const hash = `0x${"9f".repeat(32)}`;
    for (const message of [hash, stringToHex(hash), hash.slice(2), `0x${"ff".repeat(20)}`, stringToHex("a".repeat(32))]) {
      expect((await agent({ ...MESSAGE, payload: { params: [message] } })).reason).toBe("unreadable");
    }
  });

  test("a sign-in names a test network and the site that asks", async () => {
    const text = (domain: string, ...ids: (string | number)[]) => stringToHex([`${domain} wants you to sign in with your Ethereum account:`, agents, "", ...ids.map((id) => `Chain ID: ${id}`), "Nonce: 12345678"].join("\n"));
    const sign = async (message: Hex) => { const r = await agent({ ...MESSAGE, payload: { params: [message] } }); return r.reason ?? r.decision; };
    expect(await sign(text("dapp.example", SEPOLIA))).toBe("approve");
    expect(await sign(text("dapp.example", 1))).toBe("real_networks_off");
    expect(await sign(text("dapp.example", SEPOLIA, 1))).toBe("real_networks_off");
    expect(await sign(text("dapp.example"))).toBe("real_networks_off");
    expect(await sign(text("other.example", SEPOLIA))).toBe("danger");
    const from = async (who: object) => { const r = await agent({ ...MESSAGE, ...who, payload: { params: [text("dapp.example", SEPOLIA)] } }); return r.reason ?? r.decision; };
    expect(await from({ origin: undefined })).toBe("approve");
    for (const who of [{ origin: "null", source: "shim:null" }, { origin: undefined, source: "x" }, { origin: undefined, source: "shim:https://other.example" }]) expect(await from(who)).toBe("danger");
    expect(await from({ origin: undefined, source: "cli:agents" })).toBe("approve");
  });
});

describe("the switch", () => {
  test("stopped, it signs nothing and needs his finger to start", async () => {
    await quietly(() => kuraAgents({ _: ["stop"] }));
    expect(touchId.log()).toEqual([]);
    for (const body of Object.values(KINDS)) expect((await agent(body)).reason).toBe("stopped");
    expect((await call("/agents")).body).toMatchObject({ exists: true, address: agents, stopped: true });
    touchId.refuse(true);
    await expect(kuraAgents({ _: ["start"] })).rejects.toThrow("not started");
    touchId.refuse(false);
    expect((await agentsWallet())!.stopped).toBe(true);
    await quietly(() => kuraAgents({ _: ["start"] }));
    expect(touchId.log().filter((l) => l.startsWith("up"))).toHaveLength(2);
    expect((await agent(MESSAGE)).decision).toBe("approve");
    nothingSigned();
  });

  test("stopped, a changed file or a stand-in for Touch ID does not start it", async () => {
    await quietly(() => kuraAgents({ _: ["stop"] }));
    expect([...keychain.keys()].filter((k) => k.includes(agents))).toEqual([]);
    const before = read(FILE)!;
    writeFileSync(FILE, before.replace("true", "false"));
    for (const body of [TX, MESSAGE, TYPED]) expect((await agent(body)).decision).toBe("reject");
    nothingSigned();
    // The user's own start sets it right.
    await quietly(() => kuraAgents({ _: ["start"] }));
    expect((await agent(MESSAGE)).decision).toBe("approve");
    await quietly(() => kuraAgents({ _: ["stop"] }));
    await quietly(() => kuraAgents({ _: ["stop"] }));
    await quietly(() => kuraAgents({ _: ["start"] }));
    expect((await agent(MESSAGE)).decision).toBe("approve");
    expect(await quietly(() => kuraAgents({ _: ["start"] }))).toContain("not stopped");
  });

  test("a stop while his finger is asked for holds", async () => {
    await quietly(() => kuraAgents({ _: ["stop"] }));
    touchId.hold();
    const start = kuraAgents({ _: ["start"] }).then(() => "started", (err: Error) => err.message);
    await until(() => touchId.log().some((l) => l.startsWith("up")), "Touch ID");
    await Bun.sleep(5);
    await quietly(() => kuraAgents({ _: ["stop"] }));
    touchId.touch();
    expect(await start).toContain("stopped again");
    expect((await agentsWallet())!.stopped).toBe(true);
    expect(keychain.has(`kura-agents ${agents}`)).toBe(false);
  });
  test("a stop that was cut off is finished, and never with another key", async () => {
    await quietly(() => kuraAgents({ _: ["stop"] }));
    await quietly(() => kuraAgents({ _: ["start"] }));
    const key = keychain.get(`kura-agents ${agents}`)!, before = read(FILE)!;
    writeFileSync(FILE, before.replace('"stopped": false', '"stopped": true'));
    keychain.set(`kura-agents ${agents}`, generatePrivateKey());
    await expect(stopAgents()).rejects.toThrow("not the one");
    keychain.set(`kura-agents ${agents}`, key);
    await quietly(() => kuraAgents({ _: [] }));
    expect(keychain.has(`kura-agents ${agents}`)).toBe(false);
  });

  test("it also stops what is not signed yet", async () => {
    const wait = Promise.withResolvers<void>();
    let asked = false;
    web.rpc.eth_getTransactionCount = async () => { asked = true; await wait.promise; return "0x1"; };
    const answer = agent(TX);
    await until(() => asked, "the question for the number");
    await stopAgents();
    wait.resolve();
    expect((await answer).reason).toBe("stopped");
    nothingSigned();
  });

  test("a caller that leaves gets nothing signed", async () => {
    const wait = Promise.withResolvers<void>();
    const caller = new AbortController();
    let asked = false;
    web.rpc.eth_getTransactionCount = async () => { asked = true; await wait.promise; return "0x1"; };
    const answer = agent(TX, { signal: caller.signal }).catch(() => "gone");
    await until(() => asked, "the question for the number");
    caller.abort();
    await answer;
    await Bun.sleep(30);
    wait.resolve();
    await Bun.sleep(50);
    nothingSigned();
  });
});

describe("the file and the key", () => {
  const whole = () => read(FILE)!;
  const withFile = async (content: string | null, act: () => Promise<void>) => {
    const before = whole();
    if (content === null) rmSync(FILE); else writeFileSync(FILE, content);
    try { await act(); } finally { writeFileSync(FILE, before); }
  };
  test("without the wallet there is none, and nobody else steps in", () => withFile(null, async () => {
    expect((await call("/agents")).body).toMatchObject({ exists: false, realNetworks: { on: false, rule: "off" } });
    for (const body of Object.values(KINDS)) expect((await agent(body)).reason).toBe("no_such_wallet");
    nothingSigned();
  }));
  for (const [what, content] of Object.entries({ "cut off": "{", empty: "", "without a switch": "{\"address\":\"0x5aFE00000000000000000000000000000000b0b0\"}", null: "null" })) {
    test(`a file that is ${what} signs nothing and is not replaced`, () => withFile(content, async () => {
      expect((await agent(MESSAGE)).reason).toBe("stopped");
      await expect(kuraAgents({ _: ["create"] })).rejects.toThrow("cannot be read");
      expect(read(FILE)).toBe(content);
    }));
  }
  test("an address whose key is not there, or is another's, signs nothing", async () => {
    const other = privateKeyToAccount(generatePrivateKey()).address;
    await withFile(JSON.stringify({ address: wallets.main.address, stopped: false }), async () => { expect((await agent(MESSAGE)).reason).toBe("no_such_wallet"); });
    keychain.set(`kura-agents ${other}`, generatePrivateKey());
    await withFile(JSON.stringify({ address: other, stopped: false }), async () => { expect((await agent(MESSAGE)).reason).toBe("no_such_wallet"); });
  });
  test("it is made once, with Touch ID, and its key is never shown", async () => {
    await expect(kuraAgents({ _: ["create"] })).rejects.toThrow("already there");
    await withFile(null, async () => {
      const keys = keychain.size;
      touchId.refuse(true);
      await expect(kuraAgents({ _: ["create"] })).rejects.toThrow("not made");
      touchId.refuse(false);
      expect([keychain.size, existsSync(FILE)]).toEqual([keys, false]);
      const shown = await quietly(() => kuraAgents({ _: ["create"] }));
      const { address } = (await agentsWallet())!;
      expect(address).not.toBe(agents);
      expect(shown).toContain(address);
      for (const key of keychain.values()) expect(shown + whole()).not.toContain(key.slice(2));
    });
  });
});

describe("what the network says", () => {
  test("a call that would fail is not sent, with the contract's own words", async () => {
    const real = globalThis.fetch;
    const data = "0x08c379a00000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000e746f6f206c6974746c65206f757400000000000000000000000000000000000000";
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      return /eth_estimateGas|eth_call/.test(body) && body.includes("12345678") ? Response.json({ jsonrpc: "2.0", id: JSON.parse(body).id, error: { code: 3, message: "execution reverted: too little out", data } }) : real(input, init);
    }) as typeof fetch;
    try {
      const r = await agent({ ...TX, payload: { to: CONTRACT, data: "0x12345678" } });
      expect(r).toMatchObject({ decision: "reject", reason: "would_fail", data });
      expect(r.error).toContain("too little out");
      nothingSigned();
      // On a local chain an app may want to see it fail.
      expect((await agent({ ...TX, chainId: LOCAL, payload: { to: CONTRACT, data: "0x12345678", gas: "0x30000" } })).decision).toBe("approve");
      expect((await agent({ ...TX, payload: { to: CONTRACT, data: "0x12345678", gas: "0x30000" } })).reason).toBe("would_fail");
    } finally { globalThis.fetch = real; }
  });
  test("an empty wallet hears how it is filled", async () => {
    web.rpc.eth_getBalance = () => "0x0";
    expect((await agent({ ...TX, chainId: LOCAL })).error).toContain("anvil_setBalance");
    expect((await agent(TX)).error).toContain("test coins");
  });
  test("gas that cannot be enough is not sent, on a local chain either", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      return body.includes("0x5208") && body.includes("eth_call") && body.includes("12345678") ? Response.json({ jsonrpc: "2.0", id: JSON.parse(body).id, error: { code: -32003, message: "intrinsic gas too low" } }) : real(input, init);
    }) as typeof fetch;
    try {
      expect((await agent({ ...TX, chainId: LOCAL, payload: { to: CONTRACT, data: "0x12345678", gas: "0x5208" } })).reason).toBe("would_fail");
      nothingSigned();
      expect((await agent({ ...TX, chainId: LOCAL, payload: { to: CONTRACT, data: "0x12345678", gas: "0x30000" } })).decision).toBe("approve");
    } finally { globalThis.fetch = real; }
  });
  test("one the network takes and forgets is unclear, not sent", async () => {
    web.rpc.eth_getTransactionCount = () => "0x7";
    expect(await agent({ ...TX, chainId: LOCAL })).toMatchObject({ decision: "approve", reason: "unclear" });
  });
  test("those that wait behind a node that fell silent hear it at once", async () => {
    const wait = Promise.withResolvers<void>();
    let asked = 0;
    web.rpc.eth_getBalance = async () => { asked++; await wait.promise; throw new TypeError("gone"); };
    const answers = ["a", "b", "c"].map((name) => agent({ ...TX, chainId: LOCAL, agent: name }));
    await until(() => asked === 1 && chain.calls.filter((c) => c === `${LOCAL} eth_chainId`).length === 3, "all three");
    await Bun.sleep(30);
    wait.resolve();
    expect((await Promise.all(answers)).map((a) => a.reason)).toEqual(Array(3).fill("unreachable"));
    expect(asked).toBe(1);
  });
  test("a contract's own words are not taken for the node's", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      return body.includes("eth_call") && body.includes("12345678") ? Response.json({ jsonrpc: "2.0", id: JSON.parse(body).id, error: { code: 3, message: "execution reverted: insufficient funds", data: "0x08c379a0" } }) : real(input, init);
    }) as typeof fetch;
    try {
      expect((await agent({ ...TX, chainId: LOCAL, payload: { to: CONTRACT, data: "0x12345678", gas: "0x30000" } })).decision).toBe("approve");
    } finally { globalThis.fetch = real; }
  });
  test("one that is told to slow down does not take the others with it", async () => {
    const real = globalThis.fetch;
    let no = 2;
    globalThis.fetch = (async (input: string, init?: RequestInit) => (String(init?.body ?? "").includes("eth_estimateGas") && no-- > 0 ? new Response("", { status: 429 }) : real(input, init))) as typeof fetch;
    try {
      const answers = await Promise.all(["a", "b", "c"].map((name) => agent({ ...TX, agent: name })));
      // Whichever came first.
      expect(answers.map((a) => a.reason ?? a.decision).sort()).toEqual(["approve", "approve", "unreachable"]);
      expect(answers.find((a) => a.error).error).toContain("429");
    } finally { globalThis.fetch = real; }
  });
  test("an RPC that answers a send with an error of its own may have passed it on", async () => {
    const real = globalThis.fetch;
    let words = "Request timeout on the free plan";
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      return body.includes("eth_sendRawTransaction") ? Response.json({ jsonrpc: "2.0", id: JSON.parse(body).id, error: { code: -32000, message: words } }) : real(input, init);
    }) as typeof fetch;
    try {
      const r = await agent(TX);
      expect(r).toMatchObject({ decision: "approve", reason: "unclear" });
      expect(r.txHash).toMatch(/^0x[0-9a-f]{64}$/);
      // The next one waits for its number, and does not take its place.
      const next = await agent(TX);
      expect(next).toMatchObject({ decision: "reject", reason: "unreachable", error: expect.stringContaining("does not know the transaction before") });
      forgetNumbers();
      words = "replacement transaction underpriced";
      expect((await agent(TX)).reason).toBe("would_fail");
      // Refused: its number is free again, at once.
      globalThis.fetch = real;
      expect((await agent(TX)).decision).toBe("approve");
    } finally { globalThis.fetch = real; }
  }, 15_000);
  test("a limit of the provider is no failure of the transaction", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      return body.includes("eth_estimateGas") ? Response.json({ jsonrpc: "2.0", id: JSON.parse(body).id, error: { code: 30, message: "Request timeout on the free plan" } }) : real(input, init);
    }) as typeof fetch;
    try {
      const r = await agent(TX);
      expect(r.reason).toBe("unreachable");
      expect(r.error).toContain("free plan");
    } finally { globalThis.fetch = real; }
  });
  test("a node that is not there is no failure of the transaction", async () => {
    await writeHotChains([local(), { ...local(31338), rpcUrl: "http://127.0.0.1:9" }]);
    expect((await agent({ ...TX, chainId: 31338 })).reason).toBe("unreachable");
    await writeHotChains([local()]);
  });
  test("handed over but not confirmed: the hash, and not again", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      if (body.includes("eth_sendRawTransaction")) { chain.sent.push(JSON.parse(body).params[0]); throw new TypeError("connection lost"); }
      return real(input, init);
    }) as typeof fetch;
    try {
      const r = await agent(TX);
      expect(r).toMatchObject({ decision: "approve", reason: "unclear" });
      expect(r.txHash).toMatch(/^0x[0-9a-f]{64}$/);
      web.rpc.eth_getTransactionByHash = ([hash]) => ({ hash, blockNumber: null, from: agents, to: TO, value: "0x1", input: "0x", nonce: "0x7", gas: "0x5208", type: "0x2", chainId: "0xaa36a7" });
      const found = await agent(TX);
      expect(found.reason).toBeUndefined();
      expect(found.txHash).toBeDefined();
    } finally { globalThis.fetch = real; }
  });
  test("several agents at once get a number each", async () => {
    const answers = await Promise.all(["a", "b", "c", "d"].map((name) => agent({ ...TX, agent: name })));
    expect(answers.map((a) => a.decision)).toEqual(Array(4).fill("approve"));
    expect(chain.sent.map((raw) => parseTransaction(raw).nonce)).toEqual([7, 8, 9, 10]);
  });
  test("one that hangs does not hold up another network", async () => {
    const wait = Promise.withResolvers<void>();
    web.rpc.eth_getBalance = async (_p, id) => { if (id === LOCAL) await wait.promise; return "0xde0b6b3a7640000"; };
    const slow = agent({ ...TX, chainId: LOCAL });
    expect((await agent(TX)).decision).toBe("approve");
    wait.resolve();
    expect((await slow).decision).toBe("approve");
  });
});

describe("the request", () => {
  test("says who asks", async () => {
    for (const name of [undefined, "", "  ", "a".repeat(41), "a\nb", "a\u202eb", "\u3164", "\uffa0a", 5, "<b>"]) expect((await agent({ ...MESSAGE, agent: name })).reason).toBe("bad_agent");
    for (const name of ["iris/tab-3", "dex tester", "Zoë", "main#2"]) expect((await agent({ ...MESSAGE, agent: name })).decision).toBe("approve");
  });
  test("that does not fit is refused in words", async () => {
    for (const body of [{ payload: { to: "0x12" } }, { payload: { to: TO, data: "0x123" } }, { payload: { to: TO, value: "lots" } }, { payload: { to: TO, value: "-1" } }]) expect((await agent({ ...TX, ...body })).reason).toBe("bad_request");
    for (const kind of ["batch", "switch_chain", "eth_sign"]) expect((await agent({ kind, chainId: SEPOLIA })).reason).toBe("not_supported");
    expect((await agent({ ...TYPED, payload: { params: [agents, "no json"] } })).reason).toBe("unreadable");
    // Values viem cannot write: still an answer, and in the log.
    const wrong = { ...typed(), types: { Note: [{ name: "text", type: "address" }] }, message: { text: "0x833589Fcd6eDb6E08f4c7C32D4f71b54bdA02913" } };
    expect((await agent({ ...TYPED, payload: { params: [agents, JSON.stringify(wrong)] } })).reason).toBe("unreadable");
    expect((await readAgentsLog()).at(-1)).toMatchObject({ did: "refused", reason: "unreadable" });
    expect((await agent({ ...TX, chainId: 10143 })).reason).toBe("unreachable");
    for (const params of ["hello", { 0: "0x61", 1: wallets.main.address }]) {
      expect((await agent({ ...MESSAGE, payload: { params } })).reason).toBe("bad_request");
      expect((await call("/requests", { ...MESSAGE, source: "cli:x", payload: { params } })).status).toBe(400);
    }
    expect((await agent({ ...TX, payload: { ...TX.payload, authorizationList: [] } })).reason).toBe("not_supported");
    expect((await agent({ ...TX, payload: { to: CONTRACT, data: "0x01", input: "0x02" } })).reason).toBe("bad_request");
    await agent({ ...TX, payload: { to: CONTRACT, input: "0x12345678" } });
    expect(parseTransaction(chain.sent.at(-1)!).data).toBe("0x12345678");
    for (const raw of ["null", "[]", "5", "{"]) {
      const { base, init } = await startDaemon();
      const r = await fetch(`${base}/agents/requests`, { ...init, method: "POST", body: raw });
      expect([r.status, ((await r.json()) as { decision: string }).decision]).toEqual([200, "reject"]);
    }
  });
});

describe("kura chain add, for an agent", () => {
  test("asks nothing, is there at once, and follows a move", async () => {
    const server: Bun.Server<undefined>[] = [];
    const serve = (id: number): Bun.Server<undefined> => Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: async (r): Promise<Response> => {
      const { id: n, method } = (await r.json()) as { id: number; method: string };
      return Response.json({ jsonrpc: "2.0", id: n, result: method === "eth_chainId" ? `0x${id.toString(16)}` : method === "eth_blockNumber" ? `0x${server.length}` : null });
    } });
    server.push(serve(31340));
    const url = (n: number) => `http://127.0.0.1:${server[n]!.port}`;
    await quietly(() => kuraChain({ _: ["add", "31340", url(0)] }));
    expect((await call("/agents")).body.networks).toContainEqual({ id: 31340, name: "Local 31340", kind: "local" });
    server.push(serve(31340));
    // Somebody else's chain is still answering there.
    await expect(quietly(() => kuraChain({ _: ["add", "31340", url(1)], yes: true }))).rejects.toThrow("in use");
    await server[0]!.stop(true);
    await quietly(() => kuraChain({ _: ["add", "31340", url(1)], yes: true }));
    await call("/agents");
    expect((await call("/rpc?chain=31340", { method: "eth_blockNumber" })).body.result).toBe("0x2");
    await server[1]!.stop(true);
    await writeHotChains([local()]);
  });
  test("several at the same moment are all kept", async () => {
    await Promise.all([1, 2, 3, 4, 5].map((n) => changeHotChains((all) => [...all, local(31340 + n)])));
    expect((await call("/agents")).body.networks.filter((n: { id: number; kind: string }) => n.kind === "local" && n.id > 31340)).toHaveLength(5);
    await writeHotChains([local()]);
  });
  test("also when one before them was stopped in the middle", async () => {
    const lock = join(home, "chains.toml.lock"), before = new Date(Date.now() - 60_000);
    mkdirSync(lock);
    utimesSync(lock, before, before);
    await Promise.all([1, 2, 3, 4, 5].map((n) => changeHotChains((all) => [...all, local(31340 + n)])));
    expect((await loadHotChains()).filter((c) => c.id > 31340)).toHaveLength(5);
    expect(existsSync(lock)).toBe(false);
    await writeHotChains([local()]);
  });
  test("one that is added later has balances, and goes again without a question", async () => {
    const node = local(31342), file = join(home, "chains.toml"), before = read(file)!;
    writeFileSync(file, `${before}\n[[chains]]\nid = 31342\nname = "Later"\nsymbol = "ETH"\ntier = 2\nrpcUrl = "${node.rpcUrl}"\nexplorer = ""\n`);
    expect((await call(`/portfolio?chain=31342&address=${TO}`)).body.tokens[0].balance).toBe("1000000000000000000");
    await reloadHotChains();
    await quietly(() => kuraChain({ _: ["remove", "31342"] }));
    expect((await loadHotChains()).map((c) => c.id)).toEqual([LOCAL]);
  });
});

describe("his networks", () => {
  const add = (...words: string[]) => quietly(() => kuraChain({ _: ["add", ...words], yes: true }));
  const serve = (id: number) => Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: async (r): Promise<Response> => Response.json({ jsonrpc: "2.0", id: ((await r.json()) as { id: number }).id, result: `0x${id.toString(16)}` }) });
  test("no agent adds or moves a real one, or moves a test network", async () => {
    const his = [local(), { ...local(10), name: "Optimism", rpcUrl: "http://127.0.0.1:9" }, { ...local(84532), rpcUrl: "http://127.0.0.1:9" }];
    await writeHotChains(his);
    const before = read(join(home, "chains.toml"));
    for (const id of [10, 137, 84532]) {
      const node = serve(id);
      await expect(add(String(id), `http://127.0.0.1:${node.port}`)).rejects.toThrow(id === 84532 ? "already there" : "only the user");
      await node.stop(true);
    }
    await expect(quietly(() => kuraChain({ _: ["remove", "10"], yes: true }))).rejects.toThrow("only the user");
    expect(read(join(home, "chains.toml"))).toBe(before);
    await writeHotChains([local()]);
  });
  test("a test network gets its own name and coin", async () => {
    const node = serve(80002);
    await add("80002", `http://127.0.0.1:${node.port}`);
    expect((await call("/chains")).body.chains.find((c: { id: number }) => c.id === 80002)).toMatchObject({ name: "Polygon Amoy", symbol: "POL", testnet: true });
    await node.stop(true);
    await writeHotChains([local()]);
  });
  test("two that take the same number at once are not both told yes", async () => {
    const nodes = [serve(31344), serve(31344)];
    const said = await Promise.allSettled(nodes.map((n) => add("31344", `http://127.0.0.1:${n.port}`)));
    expect(said.map((s) => s.status).sort()).toEqual(["fulfilled", "rejected"]);
    await Promise.all(nodes.map((n) => n.stop(true)));
    await writeHotChains([local()]);
  });
  test("a file that cannot be read stops neither the switch nor the status", async () => {
    const file = join(home, "chains.toml"), before = read(file)!;
    writeFileSync(file, "[[chains");
    const real = console.error;
    console.error = () => {};
    try {
      await quietly(() => kura(["agents", "stop"]));
      expect((await call("/agents")).body).toMatchObject({ exists: true, stopped: true });
    } finally { console.error = real; writeFileSync(file, before); }
    await writeHotChains([{ ...local(), name: "a\x7f\"\n" }]);
    expect((await call("/agents")).body.networks.map((n: { name: string }) => n.name)).toContain("a\x7f\"\n");
    await writeHotChains([local()]);
  });
});

test("the command line signs what was written, or nothing", async () => {
  await expect(kuraAgents(parse(["send", "--as", "x", "--chain", "31337", "--to", "", "--data", "0x00"]))).rejects.toThrow("--to is empty");
  expect(parse(["sign", "--as", "x", "--message", "- a list"]).message).toBe("- a list");
  expect(parse(["sign", "--as", "x", "--typed", "-", "-c", "31337"])).toMatchObject({ typed: "-", chain: "31337" });
  expect(parse(["send", "--to", "0x00", "--value", "1000000000000000000000"])).toMatchObject({ to: "0x00", value: "1000000000000000000000" });
  for (const bad of [["send", "--vaule", "1"], ["send", "5", "--to", "0x1"], ["send", "--to"], ["send", "--to", "0x1", "--to", "0x2"]]) expect(() => parse(bad)).toThrow("usage");
});
