import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readItem } from "../../core/money/item.ts";
import { purse } from "../../core/money/purse.ts";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testRender } from "@opentui/solid";
import type { JSX } from "solid-js";
import { encodeAbiParameters } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { agentsWallet, createAgentsWallet, logAgents } from "../../core/agents.ts";
import { getKnownChain, listHotChains } from "../../core/chains.ts";
import { getConfig, getWallet, listSessions, listWallets, setDefaultWallet } from "../../core/config.ts";
import { dropLock, takeLock } from "../../core/money/lock.ts";
import type { MoneyStatus } from "../../core/money/types.ts";
import { PATH_AGENTS, PATH_AGENTS_LOG, PATH_AUDIT, PATH_CHAINS } from "../../core/paths.ts";
import type { Portfolio } from "../../core/types.ts";
import { times } from "../../daemon/money-chain.ts";
import { forgetMoney } from "../../daemon/money.ts";
import { lookOf } from "../../look/check.ts";
import type { Place } from "../../look/index.ts";
import * as base from "../../testing/pretend-base.ts";
import { audit, call, chain, grant, home, money, settle, SITE, startDaemon, touchId, until, wallets, web, writeState } from "../../testing/stand-ins.ts";
import { forgetClient } from "../api.ts";
import { AgentsView } from "./agents.tsx";
import { ChainView } from "./chains.tsx";
import { ConnectionsView } from "./connections.tsx";
import { SendView } from "./send.tsx";
import { WalletView } from "./wallets.tsx";
import { WatchView } from "./watch.tsx";

const at: Place = { wallet: "main", address: wallets.main.address, watchOnly: false, network: "Base", coin: "ETH", test: false, asOf: "", toast: "" };
const look = lookOf(153, 31), YOU = wallets.second.address, OTHER = "0x57d1000000000000000000000000000000000e7b", USDC = "0x00000000000000000000000000000000000000cc";
let closed = 0, screen: Awaited<ReturnType<typeof testRender>> | undefined;
beforeEach(async () => { await startDaemon(); forgetClient(); await settle(); closed = 0; await setDefaultWallet("main"); });
afterEach(() => { screen?.renderer.destroy(); screen = undefined; for (const p of [PATH_AGENTS, PATH_AGENTS_LOG, PATH_CHAINS]) rmSync(p, { force: true }); });

async function show(node: () => JSX.Element, width = 153, height = 31) {
  const t = screen = await testRender(node, { width, height }), seen: string[] = [];
  const text = async () => { await t.renderOnce(); const now = t.captureCharFrame(); seen.push(now); return now; };
  const says = (...words: string[]) => until(async () => { const now = await text(); return words.every((s) => now.includes(s)); }, words.join(", "));
  const type = async (s: string) => { await Bun.sleep(5); for (const c of s) t.mockInput.pressKey(c); await Bun.sleep(5); };
  return { t, text, says, type, seen, enter: async () => { t.mockInput.pressEnter(); await Bun.sleep(5); }, tab: async () => { t.mockInput.pressTab(); await Bun.sleep(5); }, esc: async () => { t.mockInput.pressEscape(); await Bun.sleep(60); } };
}

const portfolio: Portfolio = { walletName: "main", address: wallets.main.address, chainId: 8453, totalUsd: 2712, tokens: [
  { token: "native", symbol: "ETH", decimals: 18, balance: "1000000000000000000", usd: 2000 },
  { token: OTHER, symbol: "USDC", decimals: 6, balance: "5000000", unverified: true },
  { token: USDC, symbol: "USDC", decimals: 6, balance: "712000000", usd: 712 },
] };
const send = (more: Partial<Parameters<typeof SendView>[0]> = {}, w = 153, h = 31) => show(() => <SendView look={lookOf(w, h)} place={at} wallet={{ name: "main", address: wallets.main.address, createdAt: "", watchOnly: false, source: "generated" }} chainId={8453} chain={getKnownChain(8453)} portfolio={portfolio} onDone={() => closed++} {...more} />, w, h);
type Pending = { request: { id: string; payload: Record<string, unknown> } }[];
async function asked() {
  let all: Pending = [];
  await until(async () => (all = (await call("/requests")).body.pending).length > 0, "a question");
  return all[0]!.request;
}

test("send: what he types is no key, and it ends in the approval window", async () => {
  const s = await send();
  await s.type(YOU);
  await s.says("Your own wallet second.");
  await s.enter();
  await s.type("0.25");
  await s.says("about $500.00", "0.75 ETH", "you have 1");
  await s.enter();
  const { id, payload } = await asked();
  expect(payload).toMatchObject({ walletName: "main", from: wallets.main.address, to: YOU, value: "250000000000000000", data: "0x" });
  await s.says("Look it over in the approval window", "Nothing is sent.");
  await call(`/requests/${id}/decision`, { decision: "reject" });
  await s.says("Nothing was sent", "You rejected it.");
  // Enter goes back to what he typed.
  await s.enter();
  await s.says("What will happen", "0.25");
  expect(closed).toBe(0);
});

test("send: a token by its name, down to the block it is in", async () => {
  const s = await send();
  await s.type(OTHER);
  await s.says("You have not sent here from kura before.");
  await s.tab();
  await s.type("$10.5");
  await s.says("about 0.00525 ETH");
  for (let n = 0; n < 5; n++) s.t.mockInput.pressBackspace();
  await s.type("10.5");
  await s.tab();
  // Of the two that call themselves USDC the one kura knows.
  s.t.mockInput.pressArrow("down");
  await s.says("you have 712", "about $10.50", "What you have");
  await s.tab();
  await s.says("701.5 USDC");
  web.rpc.eth_getTransactionReceipt = () => ({ status: "0x1", blockNumber: "0x3e8" });
  await s.enter();
  const { id, payload } = await asked();
  expect(payload).toMatchObject({ to: USDC, value: "0", data: `0xa9059cbb${OTHER.slice(2).padStart(64, "0")}${(10_500_000).toString(16).padStart(64, "0")}` });
  await call(`/requests/${id}/decision`, { decision: "approve" });
  await s.says("It went through", "1,000", "Transaction");
  expect(chain.sent.length).toBe(1);
});

test("send: what is wrong stays on the screen", async () => {
  const s = await send();
  await s.type("0x1234");
  await s.tab();
  await s.type("1");
  await s.enter();
  await s.says("This is not a right address");
  await Bun.sleep(50);
  await s.says("This is not a right address");
  expect((await call("/requests")).body.pending).toEqual([]);
  // The next letter takes it away.
  await s.type("0");
  expect(await s.text()).not.toContain("What is wrong");
  screen!.renderer.destroy();
  const other = await send({ portfolio: { ...portfolio, chainId: 1 } });
  expect(await other.text()).toContain("What you have here is not known yet.");
});

test("send: when nobody confirmed it, it says so and keeps looking", async () => {
  web.rpc.eth_sendRawTransaction = () => { throw new Error("socket hang up"); };
  const s = await send();
  await s.type(OTHER);
  await s.enter();
  await s.type("0.25");
  await s.enter();
  await call(`/requests/${(await asked()).id}/decision`, { decision: "approve" });
  await s.says("It may have been sent", "did not confirm", "Copy hash", "Open in explorer");
  expect(await s.text()).not.toContain("Not sent");
  // It can still turn up in a block.
  web.rpc.eth_getTransactionReceipt = () => ({ status: "0x1", blockNumber: "0x3e8" });
  await s.says("It went through", "1,000");
}, 15_000);

test("send: a broken connection is no no", async () => {
  const real = globalThis.fetch;
  try {
    for (const [code, says, not] of [["ECONNRESET", "It may have been sent", "Not sent"], ["ConnectionRefused", "Not sent, as far as kura knows", "may have"]] as const) {
      globalThis.fetch = (async (url: string, init?: RequestInit) => { if (String(url).endsWith("/requests") && init?.method === "POST") throw Object.assign(new Error("closed unexpectedly"), { code }); return real(url, init); }) as typeof fetch;
      const s = await send();
      await s.type(OTHER);
      await s.enter();
      await s.type("0.25");
      await s.enter();
      await s.says(says, "kura's daemon");
      expect(await s.text()).not.toContain(not);
      // Enter keeps what was surely not sent, and never asks for the other one again.
      await s.enter();
      await s.says(code === "ECONNRESET" ? "0.25, or $20" : "0.75 ETH");
      s.t.renderer.destroy();
    }
  } finally { globalThis.fetch = real; }
});

test("send: the arrows reach every token, and none writes into the terminal", async () => {
  const names = ["USDC", "AERO", "USDC", "ETH", "X\x1b]52;c;aW52ZW50ZWQ=\x07", "\u202eCDSU\x1b[31m", "\x9b2J", "LAST"], token = (n: number) => `0x${String(n + 1).padStart(40, "0")}` as const;
  const s = await send({ portfolio: { ...portfolio, tokens: [portfolio.tokens[0]!, ...names.map((symbol, n) => ({ token: token(n), symbol, decimals: 6, balance: String((n + 1) * 1_000_000), unverified: n > 1 }))] } });
  await s.type(OTHER);
  await s.enter();
  await s.type("1");
  await s.tab();
  for (let n = 0; n < names.length; n++) {
    s.t.mockInput.pressArrow("down");
    await s.says(n > 1 ? `unverified, ${n + 1} here` : `you have ${n + 1}`);
  }
  await s.says("LAST");
  for (const frame of s.seen) expect(frame).not.toMatch(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202e]/);
  // Back to the one that calls itself ETH: it is sent, not the coin.
  for (let n = 0; n < 4; n++) { s.t.mockInput.pressArrow("up"); await Bun.sleep(5); }
  await s.says("unverified, 4 here");
  await s.enter();
  const { id, payload } = await asked();
  expect(payload).toMatchObject({ to: token(3), value: "0" });
  await call(`/requests/${id}/decision`, { decision: "reject" });
  await s.says("Nothing was sent");
  await s.enter();
  // What he types is a name again.
  s.t.mockInput.pressBackspace();
  await s.type("H");
  await s.says("you have 1 ");
});

test("send: a name can begin with 0x", async () => {
  web.rpc.eth_call = (_, id) => (id === 1 ? encodeAbiParameters([{ type: "bytes" }, { type: "address" }], [`0x${YOU.slice(2).padStart(64, "0")}`, YOU]) : "0x");
  const s = await send();
  await s.type("0xstudio.eth");
  await s.says("It goes to", YOU.toLowerCase(), "looked up just now");
  await s.enter();
  await s.type("1");
  await s.enter();
  const { id, payload } = await asked();
  expect(payload.to).toBe(YOU.toLowerCase());
  await call(`/requests/${id}/decision`, { decision: "reject" });
});

test("send: what an old log does not say is not said", async () => {
  const before = existsSync(PATH_AUDIT) ? readFileSync(PATH_AUDIT, "utf8") : "";
  const line = (ts: string, payload: object) => `${JSON.stringify({ ts, type: "tx_signed", payload: { chainId: 8453, ...payload } })}\n`;
  const known = async (log: string) => {
    writeFileSync(PATH_AUDIT, log);
    const s = await send();
    await s.type(OTHER);
    await s.says("It goes to");
    await Bun.sleep(30);
    const now = await s.text();
    s.t.renderer.destroy();
    return now;
  };
  try {
    const old = line("2026-05-01T12:00:00Z", { to: USDC }), later = line("2026-06-15T12:00:00Z", { to: USDC, recipient: YOU });
    expect(await known(old)).not.toContain("You have not sent here");
    expect(await known(old + later)).toContain("You have not sent here from kura since June 15, 2026.");
    expect(await known(later + old)).toContain("You have not sent here from kura before.");
    expect(await known(old + line("2026-06-16T12:00:00Z", { to: USDC, recipient: OTHER }))).toContain("You sent here before, last on June 16.");
  } finally { writeFileSync(PATH_AUDIT, before); }
});

test("send: in a small window too", async () => {
  const s = await send({}, 60, 20);
  await s.type(YOU);
  await s.says(YOU.slice(-30));
  await s.enter();
  await s.type("2");
  await s.says("That is more than you have");
  await s.enter();
  await call(`/requests/${(await asked()).id}/decision`, { decision: "reject" });
  await s.says("Nothing was sent");
});

const walletView = () => show(() => <WalletView look={look} place={at} current={{ name: "main", address: wallets.main.address, createdAt: "", watchOnly: false, source: "generated" }} onSelect={() => {}} onListChange={() => {}} onClose={() => closed++} />);
const onDisk = () => readdirSync(join(home, "keys")).sort();

test("wallets: a private key goes into the Keychain and never onto the screen", async () => {
  const key = generatePrivateKey(), { address } = privateKeyToAccount(key), s = await walletView();
  await s.says("main", "in use", "second");
  await s.type("a");
  await s.type("adyq");
  await s.says("adyq");
  await s.enter();
  await s.says("Bring in a private key");
  await s.type("j");
  await s.enter();
  await s.says("What you type is not shown");
  await s.type(key.slice(0, 20));
  await s.enter();
  await s.says("This is no private key");
  await s.t.mockInput.pasteBracketedText(` ${key.slice(20)}\n`);
  await s.says("66 characters", address);
  await s.enter();
  await until(async () => !!(await getWallet("adyq")), "the wallet");
  await s.says("added adyq");
  expect(readFileSync(join(home, "keys", "adyq"), "utf8").trim()).toBe(key);
  for (const frame of s.seen) for (let n = 0; n < 60; n += 6) expect(frame).not.toContain(key.slice(n + 2, n + 10));
});

test("wallets: watch, use, remove, and remove with the key", async () => {
  const s = await walletView();
  await s.says("second");
  await s.type("a");
  await s.type("ledger");
  await s.enter();
  await s.type("jj");
  await s.enter();
  await s.type(`${OTHER}x`);
  await s.enter();
  await s.says("This is not a right address");
  s.t.mockInput.pressBackspace();
  await s.enter();
  await until(async () => (await getWallet("ledger"))?.watchOnly === true, "ledger");
  await s.says("added ledger", "none, it cannot sign");
  await s.enter();
  await until(async () => (await getConfig()).defaultWallet === "ledger", "in use");
  // No is the usual answer.
  await s.type("d");
  await s.says("Remove ledger from kura?");
  await s.type("n");
  expect(await getWallet("ledger")).not.toBeNull();
  await s.type("dy");
  await until(async () => !(await getWallet("ledger")) && (await getConfig()).defaultWallet === "main", "gone, and main is in use again");
  // Without the key: it stays. With it: it goes.
  const keys = onDisk();
  await s.says("removed ledger");
  s.t.mockInput.pressKey("d", { shift: true });
  await s.says("and delete its key?", "is lost");
  await s.type("n");
  expect(onDisk()).toEqual(keys);
  await s.type("dy");
  await until(async () => (await listWallets()).length === 1, "one left");
  expect(onDisk()).toEqual(keys);
  await s.says("removed second");
  // A name whose key was left behind says so, before that key is lost.
  await s.type("a");
  await s.type("second");
  await s.enter();
  await s.says("The Keychain still has the key of an earlier wallet second.");
  await s.esc();
  await s.type("d");
  await s.says("This is the last wallet.");
  await s.esc();
  expect(closed).toBe(1);
  writeState();
});

test("networks: add one that answers, and remove it", async () => {
  let opened = 0;
  const s = await show(() => <ChainView look={look} place={at} mode="mainnet" currentChainId={8453} onSelect={(c) => { opened = c.id; }} onChange={() => {}} onClose={() => closed++} />);
  await s.says("Base", "chain.test");
  await s.type("d");
  await s.says("It comes with kura and stays.");
  await s.type("k");
  await s.enter();
  expect(opened).toBe(143);
  await s.type("a");
  await s.type("8453");
  await s.enter();
  await s.says("8453 is Base, which comes with kura.");
  for (let n = 0; n < 4; n++) s.t.mockInput.pressBackspace();
  await s.type("777");
  await s.enter();
  await s.type("https://chain.test/778");
  await s.enter();
  await s.says("chain id mismatch");
  s.t.mockInput.pressBackspace();
  await s.type("7");
  await s.enter();
  await s.says("Add network 777", "Chain 777");
  await s.type(" yn");
  await s.tab(); await s.tab(); await s.tab();
  await s.type("y");
  await s.says("only for tests");
  await s.enter(); await s.enter();
  await until(() => listHotChains().some((c) => c.id === 777), "added");
  expect(listHotChains()[0]).toMatchObject({ id: 777, name: "Chain 777 yn", symbol: "ETH", testnet: true, rpcUrl: "https://chain.test/777" });
  await s.says("added Chain 777 yn", "added by you");
  await s.type("dy");
  await until(() => !listHotChains().some((c) => c.id === 777), "removed");
});

test("sites: disconnect one, and all only after a question", async () => {
  const OTHER_SITE = "http://other.example";
  writeState({ ...grant("main"), [OTHER_SITE]: { ...(Object.values(grant("second"))[0] as object) } });
  const s = await show(() => <ConnectionsView look={look} place={at} onClose={() => closed++} />);
  await s.says("dapp.example", "http://other.example", "second on Base");
  s.t.mockInput.pressKey("d", { shift: true });
  await s.says("Disconnect all 2 sites?");
  await s.esc();
  expect([closed, Object.keys(await listSessions()).length]).toEqual([0, 2]);
  await s.type("d");
  // Asked while the other one still goes: the question comes, and stays.
  s.t.mockInput.pressKey("d", { shift: true });
  await until(async () => !(SITE in (await listSessions())), "disconnected");
  await Bun.sleep(300);
  await s.says("Disconnect this site?");
  await s.type("y");
  await s.says("No site is connected.");
  expect(await listSessions()).toEqual({});
  await s.esc();
  expect(closed).toBe(1);
});

test("the questions as they come in", async () => {
  const s = await show(() => <WatchView look={look} place={at} />);
  await s.says("Nothing yet.");
  const answer = call("/requests", { kind: "personal_sign", chainId: 8453, source: "cli:x", payload: { params: ["0x61"] } });
  await s.says("Sign a message", "the command line");
  await call(`/requests/${(await asked()).id}/decision`, { decision: "reject" });
  await answer;
  await s.says("Sign a message: rejected");
});

test("agents: none yet, then what they did, and stopping them", async () => {
  const s = await show(() => <AgentsView look={look} place={at} onClose={() => closed++} />);
  await s.says("There is none yet.", "kura agents create");
  await s.type("x");
  expect(await s.text()).not.toContain("Stop all agents?");
  // Made in a terminal while this is open.
  const { address } = await createAgentsWallet();
  web.rpc.eth_getBalance = (_, id) => (id === 11155111 ? "0xba8478cab540000" : "0x0");
  await logAgents({ agent: "research", site: "https://test.example", chainId: 8453, did: "refused", what: "Swap 1 ETH", reason: "real_networks_off" });
  await s.says(address, "Running", "0.84 ETH", "Refused. Base is a real network", "1 refused");
  await s.type("x");
  await s.says("Stop all agents?");
  await s.esc();
  expect([closed, (await agentsWallet())!.stopped]).toEqual([0, false]);
  await s.type("xy");
  await until(async () => (await agentsWallet())!.stopped, "stopped");
  await s.says("Stopped", "kura agents start", "the agents are stopped");
  // Behind Touch ID, without asking for it.
  expect([existsSync(join(home, "keys")), touchId.log()]).toEqual([true, []]);
  expect(audit().filter((e) => e.type === "tx_signed")).toEqual([]);
});

describe("the agents' real money", () => {
  const quiet = { ...times }, status = async () => (await call("/agents/money")).body as MoneyStatus;
  const pay = async (usdc: number) => (await call("/agents/requests", { source: `shim:${SITE}`, origin: SITE, agent: "research", chainId: 8453, kind: "eth_sendTransaction", payload: { to: base.USDC, data: base.calls("transfer", base.FRIEND, BigInt(usdc * 1e6)) } })).body;
  const asks = () => touchId.log().filter((l) => l.startsWith("up ")).map((l) => l.slice(3));
  // Touch ID that waits for `let go`.
  const waits = async (act: () => Promise<void>) => {
    const path = join(money.folder, "kura-signer"), script = readFileSync(path, "utf8"), log = join(home, "touch.log");
    writeFileSync(path, `#!/bin/sh\ntrap 'echo closed >> "${log}"; exit 143' TERM\necho "up $3" >> '${log}'\nwhile :; do sleep 0.01; done\n`);
    try { await act(); } finally { writeFileSync(path, script); }
  };
  beforeEach(async () => {
    base.up();
    Object.assign(times, { onItsWay: 60_000, counted: 250, again: 5 });
    takeLock();
    forgetMoney(times.onItsWay);
    await createAgentsWallet();
  });
  afterEach(() => { base.down(); dropLock(); Object.assign(times, quiet); });
  const view = (w = 153, h = 31) => show(() => <AgentsView look={lookOf(w, h)} place={at} onClose={() => closed++} />, w, h);
  const ready = async () => {
    const { money: { address } } = (await call("/agents/money", { do: "create" })).body;
    base.gives(address, { usdc: 100_000_000n, coin: 10n ** 16n });
    return address as `0x${string}`;
  };
  const limit = (daily: number) => call("/agents/money", { do: "limit", rule: "limit", daily, on: [8453] });

  test("made and limited with his finger, lowered and off without it", async () => {
    const s = await view();
    await s.says("Real money is off. m makes a wallet");
    await s.type("m");
    await s.says("Make a wallet for real money?", "An agent that runs commands");
    await s.enter();
    await s.says("The agents' real money", "It signs nothing until you set a limit.", "Nothing yet. Send only ETH", "made, and still off");
    const { address } = await status();
    await s.says(address!);
    base.gives(address!, { usdc: 100_000_000n, coin: 10n ** 16n });
    await s.type("l");
    await s.says("How much may agents sign for?", "So much in all", "No limit");
    await s.enter();
    await s.says("In any 24 hours", "nothing more than now");
    // What he types is no key, and what is wrong is said where he is.
    await s.type("ten");
    await s.enter();
    await s.says("It needs an amount above 0");
    for (let n = 0; n < 3; n++) s.t.mockInput.pressBackspace();
    await s.type("25");
    await s.says("sign for $25 a day on Base", "asked for, this allows more than now");
    touchId.refuse(true);
    await s.enter();
    await s.says("You said no, so nothing was done.", "$25 a day");
    await s.enter();
    await s.says("You said no a moment ago");
    touchId.refuse(false);
    (await import("../../daemon/money-rule.ts")).forgetNo();
    await s.enter();
    await s.says("$25 a day on Base", "$0.00 of $25 in 24 hours", "$25.00", "the limit is set", "Real money off");
    expect(asks().at(-1)).toBe("let agents spend up to $25 in any 24 hours on Base");

    expect((await pay(10)).decision).toBe("approve");
    await s.says("$10.02 of $25", "$14.98", "Send 10 USDC", "It counts $10.02");
    // It begins with what is set. Less needs no finger.
    const before = asks().length;
    await s.type("l");
    await s.enter();
    await s.says("no more than now");
    s.t.mockInput.pressBackspace(); s.t.mockInput.pressBackspace();
    await s.type("20");
    await s.says("sign for $20 a day");
    await s.enter();
    await s.says("$10.02 of $20");
    await s.type("f");
    await s.says("It signs nothing until you set a limit.", "real money is off");
    expect([asks().length, (await status()).rule.rule, (await pay(1)).reason]).toEqual([before, "off", "real_networks_off"]);
    await s.says("real money was off for it then");
  }, 20_000);

  test("esc closes the question of Touch ID, and so does leaving", async () => {
    await ready();
    const s = await view();
    await s.says("It signs nothing until");
    await waits(async () => {
      await s.type("l");
      await s.enter();
      await s.type("25");
      const before = asks().length;
      await s.enter();
      await s.says("Waiting for Touch ID", "Cancel");
      await until(() => asks().length > before, "Touch ID");
      await s.esc();
      await until(() => touchId.log().at(-1) === "closed", "the end of the question");
      await s.says("cancelled", "$25 a day on Base", "Set it");
      await s.enter();
      await until(() => asks().length > before + 1, "Touch ID again");
      s.t.renderer.destroy();
      await until(() => touchId.log().filter((l) => l === "closed").length === 2, "the end of that one too");
    });
    expect([closed, (await status()).rule.rule]).toEqual([0, "off"]);
  }, 20_000);

  test("what is open is taken back, and everything goes to one of his wallets", async () => {
    const address = await ready();
    await limit(2_000);
    base.allows(base.USDC, address, base.ROUTER, 0n);
    expect((await call("/agents/requests", { source: `shim:${SITE}`, origin: SITE, agent: "research", chainId: 8453, kind: "eth_sendTransaction", payload: { to: base.USDC, data: base.calls("approve", base.ROUTER, 2_000_000n) } })).body.decision).toBe("approve");
    const s = await view();
    await s.says("Still open", "2 USDC to 0x0000...");
    await s.type("c");
    await s.says("Take back 1 approval?", "on Base");
    await s.enter();
    await s.says("nothing is open any more");
    expect(base.allowance(base.USDC, address, base.ROUTER)).toBe(0n);
    await s.type("t");
    await s.says("Take everything out", "100 USDC", wallets.main.address, YOU);
    await s.type("j");
    await s.enter();
    await s.says("It went to second", "Sent 100 USDC on Base.");
    expect(asks().at(-1)).toMatch(/^send everything of the agents \(\$1\d\d\.\d\d\) to second, /);
    expect(base.holds(base.USDC, YOU)).toBe(100_000_000n);
    await s.enter();
    await s.says("It signs nothing until you set a limit.");
  }, 20_000);

  test("a stop ends both, and a daemon that is gone is said", async () => {
    await ready();
    await limit(2_000);
    const s = await view(80, 24);
    await s.says("$20 a day on Base", "Stop all");
    await s.type("x");
    await s.says("wallets, also not with");
    await s.type("y");
    await until(async () => (await agentsWallet())!.stopped && (await status()).rule.rule === "off", "both are off");
    await s.says("Stopped", "It signs nothing. After kura agents start");
    await s.type("l");
    await s.says("the agents are stopped");
    s.t.renderer.destroy();

    rmSync(PATH_AGENTS, { force: true });
    await createAgentsWallet();
    await limit(2_000);
    const again = await view();
    await again.says("$20 a day on Base");
    const real = globalThis.fetch;
    try {
      globalThis.fetch = (async (url: string, init?: RequestInit) => { if (String(url).endsWith("/agents/money")) throw Object.assign(new Error("no"), { code: "ConnectionRefused" }); return real(url, init); }) as typeof fetch;
      await again.type("f");
      await again.says("kura's daemon is not running, so nothing is signed", "$20 a day on Base");
      await again.type("l");
      await again.enter();
      await again.type("0");
      await again.enter();
      await again.says("kura's daemon does not answer, so nothing was done.");
    } finally { globalThis.fetch = real; }
  }, 20_000);

  test("y copies the address of the real one, and Y the one for test networks", async () => {
    const address = await ready(), copied: string[] = [], real = Bun.spawn;
    Bun.spawn = ((options: { cmd: string[] }) => (options.cmd[0] !== "pbcopy" ? real(options as never) : { stdin: { write: (s: string) => copied.push(s), end: () => {} }, exited: Promise.resolve(0) })) as typeof Bun.spawn;
    try {
      const s = await view();
      await s.says(address, "Copy address, real or test");
      await s.type("y");
      await s.says("copied the real one");
      await s.type("Y");
      await s.says("copied the test one");
      expect(copied).toEqual([address, (await agentsWallet())!.address]);
    } finally { Bun.spawn = real; }
  });

  test("while everything is sent it does not speak of his finger any more", async () => {
    await ready();
    const s = await view();
    // Also when the limit was off before.
    for (const before of [() => limit(2_000), async () => {}]) {
      const wait = Promise.withResolvers<void>();
      await before();
      await s.type("g");
      await s.type("t");
      // The wallets come a moment later, and before that enter does nothing.
      await s.says("Take everything out", "100 USDC", "Send it", "second");
      touchId.hold();
      base.chain.instead.eth_sendRawTransaction = async () => { await wait.promise; throw new Error("transaction underpriced"); };
      await s.enter();
      await s.says("Waiting for Touch ID");
      touchId.touch();
      await s.says("Sending it. This can take some minutes.", "Cancel");
      expect(await s.text()).not.toContain("Waiting for Touch ID");
      wait.resolve();
      await s.says("Nothing was sent");
      await s.enter();
    }
  }, 30_000);

  test("without a limit there is one field, and no key for the next", async () => {
    await ready();
    const s = await view();
    await s.says("It signs nothing until");
    await s.type("l");
    await s.enter();
    await s.says("Next field");
    await s.esc();
    await s.type("jj");
    await s.enter();
    await s.says("All this holds for", "It ends after");
    expect(await s.text()).not.toContain("Next field");
  });

  test("a daemon that was not started again after an update is named", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: RequestInit) => (String(url).endsWith("/agents/money") ? Response.json({ error: "not found" }, { status: 404 }) : real(url, init))) as typeof fetch;
    try { await (await view()).says("still the old version: restart it", "with kura reset --hard"); } finally { globalThis.fetch = real; }
  });

  test("several wallets: w shows the next, and what he does is for the one he sees", async () => {
    const address = await ready();
    const other = (await call("/agents/money/trading", { do: "create" })).body.money.address as string;
    base.chain.others.set(other.toLowerCase(), 0);
    base.gives(other, { usdc: 7_000_000n, coin: 10n ** 16n });
    await limit(2_000);
    const s = await view();
    await s.says("The agents' real money, default", address.slice(0, 20), "$20 a day on Base", "trading: w shows the next", "Next");
    await s.type("w");
    await s.says("The agents' real money, trading", other.slice(0, 20), "It signs nothing until", "default: w shows the next");
    expect(await s.text()).not.toContain(address.slice(0, 20));
    await s.type("l");
    await s.enter();
    await s.says("So much a day, for the wallet trading");
    await s.type("5");
    await s.enter();
    await s.says("the limit is set", "$5 a day on Base");
    expect(asks().at(-1)).toBe('let agents spend up to $5 in any 24 hours on Base from their wallet "trading"');
    expect([(await status()).rule.daily, (await call("/agents/money/trading")).body.rule.daily]).toEqual([2_000, 500]);
    await s.type("t");
    await s.says("Take everything out of trading", "7 USDC", "second");
    await s.esc();
    await s.type("f");
    await s.says("the wallet trading is off");
    expect((await status()).rule.rule).toBe("limit");
    await s.type("w");
    await s.says("The agents' real money, default", "$20 a day on Base");
    // A stop is for all.
    await call("/agents/money/trading", { do: "limit", rule: "limit", daily: 100, on: [8453] });
    await s.type("x");
    await s.type("y");
    await s.says("the agents are stopped");
    await until(async () => (await call("/agents/money/trading")).body.rule.rule === "off", "the other one is off too");
  }, 20_000);

  test("under a form no other wallet takes the place of the one he sees, and one that is silent stops no key", async () => {
    await ready();
    for (const name of ["games", "trading"]) await call(`/agents/money/${name}`, { do: "create" });
    for (const name of ["", "/trading"]) await call(`/agents/money${name}`, { do: "limit", rule: "limit", daily: 2_000, on: [8453] });
    const real = globalThis.fetch, silent = new Set(["/agents/money/games"]);
    let noes = 0;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const { pathname } = new URL(String(url));
      if (silent.has(pathname) && !init?.body) noes++;
      return silent.has(pathname) && !init?.body ? Response.json({ name: pathname.split("/")[3], names: ["default", "games", "trading"], exists: false, error: "the Keychain does not answer: try again", rule: { rule: "off", on: [] }, usedDay: 0, usedAll: 0, gone: 0, into: 0, holdings: [], open: [], usable: [] }) : real(url, init);
    }) as typeof fetch;
    try {
      const s = await view();
      await s.says("real money, default");
      await s.type("w");
      await s.says("real money, trading");
      await s.type("l");
      await s.enter();
      await s.says("for the wallet trading", "On top of", "default, $20 a day on Base");
      silent.add("/agents/money/trading");
      // Something new in the log makes it ask again.
      const before = noes;
      await pay(1);
      await until(() => noes > before, "it asked again");
      await s.says("for the wallet trading", "real money, trading");
      s.t.mockInput.pressBackspace(); s.t.mockInput.pressBackspace();
      await s.type("5");
      await s.says("sign for $5 a day");
      await s.enter();
      const daily = async (name: string) => ((await readItem(purse(name))) as { daily?: number }).daily;
      await until(async () => (await daily("trading")) === 500 || (await daily("default")) === 500, "it is set");
      expect((await status()).rule.daily).toBe(2_000);
    } finally { globalThis.fetch = real; }
  }, 20_000);

  test("in the plain column its state comes first, and j goes on to what they did", async () => {
    await ready();
    await limit(2_000);
    await pay(10);
    const s = await view(60, 16);
    await s.says("The agents' real money", "$20 a day on Base", "Left: $9.98");
    await s.type("j");
    await s.says("Send 10 USDC", "It counts $10.02");
    await s.type("k");
    await s.says("Left: $9.98");
  }, 20_000);
});
