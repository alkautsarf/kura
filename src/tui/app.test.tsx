// The keys of home, the history, one transaction and all networks, in the whole app
// against an invented daemon.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { settle, until, wallets } from "../testing/stand-ins.ts";
import { testRender } from "@opentui/solid";
import type { WalletProfile } from "../core/types.ts";
import { forgetClient } from "./api.ts";
import { App } from "./index.tsx";

const ME = wallets.main.address, YOU = "0x57d1000000000000000000000000000000000e7b", COIN = "0xc010000000000000000000000000000000000001";
const profile = (name: "main" | "second"): WalletProfile => ({ name, address: wallets[name].address, createdAt: "", watchOnly: false, source: "generated" });
const chain = (id: number, name: string, explorer = "https://scan.example/") => ({ id, name, symbol: "ETH", tier: 1, rpcUrl: "", explorer, capabilities: {} });
const hash = (n: number) => `0x${String(n + 1).padStart(64, "7")}`;
const items = Array.from({ length: 8 }, (_, n) => ({ hash: hash(n), blockNumber: 1000 - n, timestamp: Date.now() - n * 60_000, from: ME, to: YOU, value: String((n + 1) * 1_000_000), token: COIN, symbol: "USDC", decimals: 6, direction: "out", kind: "erc20", ...(n === 1 ? { isDust: true } : {}) }));
const portfolio = (chainId: number, address: string) => ({ walletName: "main", address, chainId, totalUsd: chainId === 1 ? 77 : 3899.23, tokens: chainId === 1 ? [{ token: "native", symbol: "ETH", decimals: 18, balance: "1", usd: 77 }] : [
  { token: "native", symbol: "ETH", decimals: 18, balance: "1208400000000000000", usd: 2694.73 }, { token: COIN, symbol: "USDC", decimals: 6, balance: "1204500000", usd: 1204.5 }, { token: YOU, symbol: "FREE", decimals: 18, balance: "9", unverified: true }] });

// What was asked, and what makes an answer fail or wait.
let asked: string[] = [], spawned: string[] = [], down = new Set<string>(), noTests = false, wait: Promise<void> | undefined;
const realFetch = globalThis.fetch, realSpawn = Bun.spawn;
async function daemon(input: Request | string | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : input), q = url.searchParams, body = init?.body ? JSON.parse(String(init.body)) : undefined;
  asked.push(`${url.pathname}${url.search}${body?.method ? ` ${body.method}` : ""}`);
  if (down.has(url.pathname)) return new Response("no", { status: 500 });
  if (wait && url.pathname !== "/chains") await wait;
  switch (url.pathname) {
    case "/chains": if (q.get("mode") === "testnet") return noTests ? new Response("no", { status: 500 }) : Response.json({ chains: [{ ...chain(11155111, "Sepolia"), testnet: true }] }); return Response.json({ chains: [chain(8453, "Base"), chain(1, "Ethereum")] });
    case "/portfolio": return Response.json(portfolio(Number(q.get("chain")), q.get("address")!));
    case "/portfolio/all": return Response.json({ walletName: "main", address: q.get("address"), mainnetTotalUsd: 3976.23, chains: [portfolio(8453, ME), portfolio(1, ME)], testnets: [], errors: [{ chainId: 143, name: "Monad", error: "no answer (3 tries)" }] });
    case "/history": return Response.json({ items: q.get("chain") === "1" ? [] : items });
    case "/resolve": return Response.json({ input: q.get("name"), address: null, source: "address" });
    case "/describe-tx": return Response.json({ semantic: { selector: "0xa9059cbb", fnSignature: "transfer(address,uint256)" } });
    case "/rpc": return Response.json({ result: body.method === "eth_getTransactionReceipt" ? { status: "0x1", gasUsed: "0x5208", effectiveGasPrice: "0x3b9aca00" } : { nonce: "0x7", input: `0xa9059cbb${"00".repeat(64)}` } });
  }
  return new Response("", { status: 404 });
}
beforeAll(() => {
  globalThis.fetch = daemon as typeof fetch;
  Bun.spawn = ((options: { cmd: string[] }) => { let said = ""; spawned.push(options.cmd.join(" ")); return { exited: Promise.resolve(0), stdin: { write: (s: string) => { said += s; }, end: () => spawned.push(said) } }; }) as unknown as typeof Bun.spawn;
});
// The app writes down which wallet he took last: the next file starts from the first one.
afterAll(async () => { globalThis.fetch = realFetch; Bun.spawn = realSpawn; forgetClient(); await settle(); });

let open: Awaited<ReturnType<typeof testRender>> | undefined;
beforeEach(() => { asked = []; spawned = []; down = new Set(); noTests = false; wait = undefined; });
afterEach(() => { open?.renderer.destroy(); open = undefined; });

async function start(size = { width: 153, height: 31 }) {
  open = await testRender(() => <App wallet={profile("main")} walletList={[profile("main"), profile("second")]} initialChainId={8453} initialMode="mainnet" told={{ bg: "#000815" }} />, size);
  const screen = async () => { await open!.renderOnce(); return open!.captureCharFrame(); };
  const shows = (...says: string[]) => until(async () => { const s = await screen(); return says.every((w) => s.includes(w)); }, says.join(", "));
  // The row he is on begins with a blue cell.
  const chosen = async () => { await open!.renderOnce(); return open!.captureSpans().lines.map((l) => l.spans).filter((l) => l.some((s) => s.width === 1 && s.text === " " && s.bg.toInts().slice(0, 3).join() === "130,170,255")).map((l) => l.map((s) => s.text).join("").trim()).join(); };
  const press = async (...keys: string[]) => {
    for (const k of keys) {
      if (k === "esc") open!.mockInput.pressEscape(); else if (k === "tab") open!.mockInput.pressTab(); else if (k === "enter") open!.mockInput.pressEnter();
      else open!.mockInput.pressKey(k);
      await Bun.sleep(k === "esc" ? 60 : 15);
    }
    return screen();
  };
  return { screen, shows, chosen, press };
}
const count = (path: string) => asked.filter((a) => a.startsWith(path)).length;

test("home: j and k go through what happened, enter opens it, esc comes back to the same row", async () => {
  const t = await start();
  await t.shows("USDC", "-1 USDC", "ETH", "dust hidden");
  expect(await t.chosen()).toContain("-1 USDC");
  // The dust between the first two is passed over.
  await t.press("j");
  expect(await t.chosen()).toContain("-3 USDC");
  await t.press("j", "k", "enter");
  await t.shows("it went through", hash(2), "Nonce", "transfer(address,uint256)");
  await t.press("esc");
  expect(await t.chosen()).toContain("-3 USDC");
});

test("home: t goes to the tokens and back, enter opens the token in the explorer", async () => {
  const t = await start();
  await t.shows("$1,204.50", "1 unverified hidden");
  await t.press("t", "j", "j", "j");
  expect(await t.chosen()).toContain("$1,204.50");
  await t.press("enter");
  expect(spawned).toEqual([`open https://scan.example/token/${COIN}`]);
  await t.press("u", "j");
  expect(await t.chosen()).toContain("FREE");
  await t.press("t");
  expect(await t.chosen()).toContain("-1 USDC");
});

test("home: nothing of the last network stands under the name of the next one", async () => {
  const t = await start();
  await t.shows("Base", "2,694.73", "-1 USDC");
  const gate = Promise.withResolvers<void>();
  wait = gate.promise;
  const s = await t.press("tab");
  expect(s).toContain("Ethereum");
  expect(s).toContain("Asking Ethereum what you have");
  expect(s).not.toContain("USDC");
  // And nothing of it can be opened.
  expect(await t.press("enter")).toContain("Asking Ethereum");
  gate.resolve();
  await t.shows("$77.00", "Nothing happened here yet.");
  expect(count("/portfolio?chain=1&")).toBe(1);
});

test("home: g asks past the memory once, y copies the address", async () => {
  const t = await start();
  await t.shows("-1 USDC");
  await t.press("g");
  await until(() => count("/history") === 2, "asked again");
  expect(asked.filter((a) => a.includes("fresh=1")).map((a) => a.split("?")[0]).sort()).toEqual(["/history", "/portfolio"]);
  await t.press("y");
  await t.shows("copied 0x");
  expect(spawned).toEqual(["pbcopy", ME]);
});

test("home: no answer is said, and g brings it", async () => {
  down = new Set(["/portfolio", "/history"]);
  const t = await start();
  await t.shows("What you have could not be loaded.", "The history could not be loaded.");
  down.clear();
  await t.press("g");
  await t.shows("2,694.73", "-1 USDC");
});

test("the history: the row stays the same one, dust is there, o y and g work", async () => {
  const t = await start();
  await t.shows("-1 USDC");
  await t.press("j", "h");
  await t.shows("History", "dust");
  expect(await t.chosen()).toContain("-3 USDC");
  await t.press("k");
  expect(await t.chosen()).toContain("dust");
  await t.press("o", "y");
  expect(spawned).toEqual([`open https://scan.example/tx/${hash(1)}`, "pbcopy", hash(1)]);
  await t.press("g");
  await until(() => count("/history") === 2, "asked again");
  expect(asked.filter((a) => a.includes("fresh=1"))).toHaveLength(1);
  // Home has no dust: the one after it is chosen.
  await t.press("esc");
  expect(await t.chosen()).toContain("-3 USDC");
});

test("a transaction: tab, j and k, c, and always from its beginning", async () => {
  const t = await start({ width: 60, height: 16 });
  await t.shows("-1 USDC");
  await t.press("enter");
  await t.shows("Moved");
  expect(await t.press("j", "j", "j", "j", "j", "j", "j", "j", "j", "j", "j", "j")).not.toContain("Moved");
  await t.press("tab");
  await t.shows("Raw data", "a9059cbb");
  await t.press("c");
  expect(spawned).toEqual(["pbcopy", `0xa9059cbb${"00".repeat(64)}`]);
  await t.press("esc", "enter");
  await t.shows("Moved");
});

test("all networks: j, enter into the tokens, esc out of them and then home", async () => {
  const t = await start();
  await t.shows("-1 USDC");
  await t.press("A");
  await t.shows("All networks", "$3,976.23", "without 1 network that gave no answer", "$2,694.73");
  await t.press("enter", "j");
  expect(await t.chosen()).toContain("$1,204.50");
  await t.press("esc", "j");
  expect(await t.chosen()).toContain("Ethereum");
  await t.press("j");
  await t.shows("no answer (3 tries)");
  await t.press("g");
  await until(() => asked.some((a) => a.startsWith("/portfolio/all") && a.includes("fresh=1")), "asked again");
  await t.press("esc");
  await t.shows("Next network");
});

test("n: a real network is never called one of test coins, also when the others do not come", async () => {
  noTests = true;
  const t = await start();
  await t.shows("$3,899.23");
  await t.press("n");
  await t.shows("no answer about the test networks");
  expect(await t.screen()).not.toContain("test coins");
  expect(await t.screen()).toContain("$2,694.73");
  expect(await t.press("r")).not.toContain("test coins");
  await t.press("esc", "n");
  noTests = false;
  await t.press("n");
  await t.shows("Sepolia", "test coins");
});

test("shift+tab takes the next wallet, and its numbers", async () => {
  const t = await start();
  await t.shows("-1 USDC");
  open!.mockInput.pressTab({ shift: true });
  await t.shows("second", wallets.second.address);
  await until(() => asked.some((a) => a.startsWith("/portfolio?") && a.includes(wallets.second.address)), "asked for the other wallet");
  open!.mockInput.pressTab({ shift: true });
  await t.shows(ME);
});

test("all networks: no money of the last wallet stands under the name of the next one", async () => {
  const t = await start();
  await t.shows("-1 USDC");
  open!.mockInput.pressKey("a", { shift: true });
  await t.shows("All networks", "$3,976.23");
  await t.press("esc");
  open!.mockInput.pressTab({ shift: true });
  await t.shows("second");
  let go = () => {};
  wait = new Promise((resolve) => { go = resolve; });
  open!.mockInput.pressKey("a", { shift: true });
  await t.shows("All networks", "second");
  expect(await t.screen()).not.toContain("3,976");
  go();
  await t.shows("$3,976.23");
});

test("a small window has all of it too", async () => {
  const t = await start({ width: 60, height: 20 });
  await t.shows("main", "Base", "$3,899.23", "-1 USDC", "All keys");
  await t.press("j");
  expect(await t.chosen()).toContain("-3 USDC");
  await t.press("t", "j");
  expect(await t.chosen()).toContain("$1,204.50");
});

test("a key that comes before the first answer counts", async () => {
  const gate = Promise.withResolvers<void>();
  wait = gate.promise;
  const t = await start();
  open!.mockInput.pressKey("h");
  await t.shows("History", "Asking Base what happened");
  gate.resolve();
  await t.shows("Copy hash", "-1 USDC");
});
