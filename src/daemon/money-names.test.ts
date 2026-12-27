import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Hex } from "viem";
import { run as kuraAgents } from "../cli/commands/agents.ts";
import { agentsWallet, readAgentsLog, startAgents, stopAgents } from "../core/agents.ts";
import { upsertWallet } from "../core/config.ts";
import { forgetItem, readItem } from "../core/money/item.ts";
import { forgetKey } from "../core/money/key.ts";
import { dropLock, takeLock } from "../core/money/lock.ts";
import { patience } from "../core/money/programs.ts";
import { FIRST, itemPath, purse } from "../core/money/purse.ts";
import type { Item, MoneyStatus } from "../core/money/types.ts";
import type { Address } from "../core/types.ts";
import { allowance, calls, chain, down, FRIEND, gives, holds, ROUTER, up, USDC } from "../testing/pretend-base.ts";
import { call, home, money, settle, SITE, startDaemon, touchId, until, wallets } from "../testing/stand-ins.ts";
import { times } from "./money-chain.ts";
import { forgetMoney } from "./money.ts";

// The agents have several wallets for real money. Whatever is asked of one, no
// other one does it, counts it, or is changed by it.

const FILE = join(home, "agents.json"), LOG = join(home, "agents.jsonl"), ONE = 10n ** 18n, USD = 1_000_000n, COIN = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const quiet = { ...times };
type Changed = { ok: boolean; reason?: string; error?: string; money: MoneyStatus; all?: MoneyStatus[]; moved?: { symbol: string; amount: string }[]; closed?: object[] };
const path = (name?: string) => `/agents/money${name === undefined ? "" : `/${name}`}`;
const change = async (name: string | undefined, body: object): Promise<Changed> => (await call(path(name), body)).body;
const status = async (name?: string): Promise<MoneyStatus> => (await call(path(name))).body;
const limit = (name: string | undefined, daily: number, more: object = {}) => change(name, { do: "limit", rule: "limit", daily, on: [8453], ...more });
const agent = async (body: Record<string, unknown>) => (await call("/agents/requests", { source: `shim:${SITE}`, origin: SITE, agent: "research", chainId: 8453, ...body })).body;
const send = (wallet: unknown, to: string, data: Hex, more: object = {}) => agent({ kind: "eth_sendTransaction", payload: { to, data, ...more }, ...(wallet !== undefined && { wallet }) });
const pay = (wallet: unknown, usdc: number, more: object = {}) => send(wallet, USDC, calls("transfer", FRIEND, BigInt(Math.round(usdc * 1e6))), more);
const approve = (wallet: unknown, usdc: number) => send(wallet, USDC, calls("approve", ROUTER, BigInt(usdc * 1e6)));
const item = async (name: string) => (await readItem(purse(name))) as Item;
const touched = () => touchId.log().filter((l) => l.startsWith("up ")).map((l) => l.slice(3));
const files = () => [FIRST, "trading"].map((name) => readFileSync(itemPath(purse(name)), "utf8"));

let first: Address, trading: Address, made = false;
const quietly = async (act: () => Promise<unknown>) => { const real = console.log; console.log = () => {}; try { await act(); } finally { console.log = real; } };
beforeAll(async () => {
  await startDaemon();
  made = !(await agentsWallet());
  if (made) await quietly(() => kuraAgents({ _: ["create"] }));
});
beforeEach(async () => {
  if ((await agentsWallet())!.stopped) await startAgents();
  await settle();
  up();
  Object.assign(times, { onItsWay: 60_000, counted: 250, again: 5 });
  rmSync(LOG, { force: true });
  takeLock();
  forgetMoney(times.onItsWay);
  first = (await change(undefined, { do: "create" })).money.address!;
  trading = (await change("trading", { do: "create" })).money.address!;
  chain.others.set(trading.toLowerCase(), 0);
  for (const it of [first, trading]) gives(it, { usdc: 100n * USD, coin: ONE / 50n });
});
afterEach(async () => { down(); dropLock(); await settle(); });
afterAll(() => { Object.assign(times, quiet); rmSync(LOG, { force: true }); if (made) rmSync(FILE); });
const has = (who: string) => Number(holds(USDC, who)) / 1e6;

describe("a wallet with a name", () => {
  test("is made with his finger, starts off, and changes nothing about the first one", async () => {
    expect(touched()).toEqual(["make a wallet for real money that agents use without you, within a limit you set", 'make a wallet "trading" for real money that agents use without you, within a limit you set']);
    expect(trading).not.toBe(first);
    expect(money.get("kura-agents-money trading")).not.toBe(money.get("kura-agents-money key"));
    expect(await status("trading")).toMatchObject({ name: "trading", names: [FIRST, "trading"], exists: true, address: trading, rule: { rule: "off" }, usedDay: 0 });
    expect(await status()).toMatchObject({ name: FIRST, address: first });
    expect(await readAgentsLog()).toMatchObject([{ agent: "kura", did: "made", wallet: "money:trading" }]);
    expect(await change("trading", { do: "create" })).toMatchObject({ ok: false, reason: "bad_request", error: expect.stringContaining('wallet "trading" for real money is already there') });
  });

  test("needs a name that is free, and there are eight at the most", async () => {
    const asked = touched().length;
    for (const name of ["Trading", "key", "agents", "a.b", "-x", "2x", "a".repeat(21), "a%2Fb", "%00", "", "main", "second"]) expect(await change(name, { do: "create" })).toMatchObject({ ok: false, reason: "bad_request" });
    // Nobody asks for all of them but to turn them off.
    for (const body of [{ do: "create" }, { do: "close" }, { do: "out", to: "main" }, { do: "limit", rule: "none", on: [8453] }]) expect(await change("all", body)).toMatchObject({ ok: false, reason: "bad_request" });
    expect(touched()).toHaveLength(asked);
    for (const name of ["c", "d", "e", "f", "g", "h"]) expect((await change(name, { do: "create" })).ok).toBe(true);
    expect(await change("i", { do: "create" })).toMatchObject({ ok: false, reason: "bad_request", error: expect.stringContaining("there are 8 of them") });
    expect(money.get("kura-agents-money i")).toBeUndefined();
  });

  test("none of his own wallets can take its name or its address", async () => {
    await expect(upsertWallet({ name: "trading", address: FRIEND, createdAt: "", watchOnly: true, source: "watch" } as never)).rejects.toThrow("the agents have a wallet called trading");
    await upsertWallet({ name: "Default", address: FRIEND, createdAt: "", watchOnly: true, source: "watch" } as never);
    await expect(upsertWallet({ name: "mine", address: trading, createdAt: "", watchOnly: true, source: "watch" } as never)).rejects.toThrow("agents' wallet");
    expect((await call("/requests", { source: `shim:${SITE}`, origin: SITE, chainId: 8453, kind: "eth_sendTransaction", payload: { from: trading, to: FRIEND, value: "0x1" } })).body).toMatchObject({ reason: "no_such_wallet" });
  });

  test("the name in the body is a no: a daemon from before would not know it there", async () => {
    expect(await change(undefined, { do: "limit", rule: "none", on: [8453], wallet: "trading" })).toMatchObject({ ok: false, reason: "bad_request" });
    expect([(await item(FIRST)).rule, (await item("trading")).rule]).toEqual(["off", "off"]);
  });
});

describe("a limit", () => {
  test("holds for its own wallet, and his finger says for which", async () => {
    await limit("trading", 2_500);
    expect(touched().at(-1)).toBe('let agents spend up to $25 in any 24 hours on Base from their wallet "trading"');
    // The first one is still off, and nothing takes its place.
    const before = files()[0];
    expect(await pay(undefined, 1)).toMatchObject({ decision: "reject", reason: "real_networks_off" });
    expect(chain.sent).toEqual([]);
    expect(await pay("money:trading", 10)).toMatchObject({ decision: "approve", countedUsd: 10.02, leftUsd: 14.98 });
    expect(chain.sent.map((t) => t.from.toLowerCase())).toEqual([trading.toLowerCase()]);
    expect([has(first), has(trading)]).toEqual([100, 90]);
    expect(files()[0]).toBe(before!);
    expect([(await status()).usedDay, (await status("trading")).usedDay]).toEqual([0, 1_002]);
    // Both on: each has all of its own.
    await limit(undefined, 300);
    expect(touched().at(-1)).toBe('let agents spend up to $3 in any 24 hours on Base from their wallet "default"');
    expect(await pay(undefined, 5)).toMatchObject({ reason: "limit", leftUsd: 3 });
    expect(await pay("money:default", 2)).toMatchObject({ decision: "approve", leftUsd: 0.98 });
    expect(await pay("money:trading", 15)).toMatchObject({ reason: "limit", leftUsd: 14.98, error: expect.not.stringContaining("$3") });
    expect([has(first), has(trading)]).toEqual([98, 90]);
    expect((await readAgentsLog()).filter((e) => e.did === "sent").map((e) => e.wallet)).toEqual(["money:trading", "money"]);
  });

  test("off for one leaves the other, and off for all is all", async () => {
    await limit(undefined, 300);
    await limit("trading", 2_500);
    expect((await change("trading", { do: "limit", rule: "off" })).money).toMatchObject({ name: "trading", rule: { rule: "off" } });
    expect(await pay("money:trading", 1)).toMatchObject({ reason: "real_networks_off", error: expect.stringContaining("kura agents limit --wallet trading") });
    expect((await pay(undefined, 1)).decision).toBe("approve");
    await limit("trading", 2_500);
    expect((await change("all", { do: "limit", rule: "off" })).all).toMatchObject([{ name: FIRST, rule: { rule: "off" } }, { name: "trading", rule: { rule: "off" } }]);
    for (const wallet of [undefined, "money:trading"]) expect(await pay(wallet, 1)).toMatchObject({ reason: "real_networks_off" });
    expect([(await item(FIRST)).rule, (await item("trading")).rule]).toEqual(["off", "off"]);
  });

  test("a stop ends both, and a start none of them begins again", async () => {
    await limit(undefined, 300);
    await limit("trading", 2_500);
    await stopAgents();
    for (const wallet of [undefined, "money:trading"]) expect(await pay(wallet, 1)).toMatchObject({ reason: "stopped" });
    await until(async () => (await item(FIRST)).rule === "off" && (await item("trading")).rule === "off", "both are written off");
    await startAgents();
    for (const wallet of [undefined, "money:trading"]) expect(await pay(wallet, 1)).toMatchObject({ reason: "real_networks_off" });
    expect(chain.sent).toEqual([]);
  });

  test("turned off for one while he is asked for the other goes on, for the same one it does not", async () => {
    const path = join(money.folder, "kura-signer"), script = readFileSync(path, "utf8"), yes = join(home, "yes");
    writeFileSync(path, `#!/bin/sh\necho "up $3" >> '${join(home, "touch.log")}'\nwhile [ ! -f '${yes}' ]; do sleep 0.01; done\n`);
    try {
      for (const [off, ok] of [[undefined, true], ["trading", false]] as const) {
        const before = touched().length, asked = limit("trading", ok ? 1_000 : 2_000);
        await until(() => touched().length > before, "Touch ID");
        await change(off, { do: "limit", rule: "off" });
        writeFileSync(yes, "");
        expect(await asked).toMatchObject({ ok });
        rmSync(yes);
      }
    } finally { writeFileSync(path, script); rmSync(yes, { force: true }); }
    expect(await item("trading")).toMatchObject({ rule: "off" });
  });

  test("after his no for one, he is not asked for the next one either", async () => {
    touchId.refuse(true);
    expect((await limit("trading", 100)).error).toBe("the user said no");
    expect(await limit(undefined, 100)).toMatchObject({ ok: false, error: expect.stringContaining("said no a moment ago") });
  });
});

test("where all have a name, nobody is told that there is none", async () => {
  await limit("trading", 2_500);
  money.set("kura-agents-money key", null);
  for (const path of [itemPath(purse(FIRST)), LOG]) rmSync(path, { force: true });
  forgetKey();
  forgetItem();
  forgetMoney();
  const said = "the agents' wallets for real money have names: say which one with --wallet, trading";
  expect(await change(undefined, { do: "limit", rule: "off" })).toMatchObject({ ok: false, reason: "no_such_wallet", error: said });
  expect((await pay(undefined, 1)).error).toEndWith(said.slice(1));
  expect(await status()).toMatchObject({ exists: false, names: ["trading"], error: said });
  expect((await change("all", { do: "limit", rule: "off" })).all).toMatchObject([{ name: "trading", rule: { rule: "off" } }]);
});

describe("who is asked for", () => {
  beforeEach(async () => { await limit(undefined, 5_000); await limit("trading", 5_000); });

  test("a wallet that is not there, or is not written right, is a no", async () => {
    for (const wallet of ["money:games", "money:Trading", "money:trading ", "money:", "money:key", "trading", "MONEY", "", 5, null, true, ["money:trading"], { name: "trading" }]) expect(await pay(wallet, 1)).toMatchObject({ decision: "reject", reason: "no_such_wallet" });
    expect(chain.sent).toEqual([]);
    expect(await status("games")).toMatchObject({ exists: false, error: expect.stringContaining('no wallet "games"') });
    for (const name of ["Trading", "a.b"]) expect(await status(name)).toEqual({ name: "", names: [], exists: false, rule: { rule: "off", on: [] }, usedDay: 0, usedAll: 0, gone: 0, into: 0, holdings: [], open: [], usable: [], error: expect.stringContaining("a name is") });
    expect(await limit("games", 100)).toMatchObject({ ok: false, reason: "no_such_wallet" });
  });

  test("one with a name answers on no test network, and the test wallet not in its place", async () => {
    for (const chainId of [31337, 11155111]) for (const kind of ["connect", "eth_sendTransaction", "personal_sign"]) expect(await agent({ kind, chainId, wallet: "money:trading", payload: { to: FRIEND, value: "0x1", params: ["0x6869"] } })).toMatchObject({ decision: "reject", reason: "bad_request", error: expect.stringContaining("for real money, on Base only") });
    expect(await agent({ kind: "eth_sendTransaction", chainId: 1, wallet: "money:trading", payload: { to: FRIEND } })).toMatchObject({ reason: "real_networks_off" });
    // Off: a page gets a no, and no address of another one.
    await change("trading", { do: "limit", rule: "off" });
    expect(await agent({ kind: "connect", wallet: "money:trading" })).toMatchObject({ decision: "reject", reason: "real_networks_off" });
  });

  test("a page gets the address of the one it asks for, and of no other", async () => {
    expect((await agent({ kind: "connect", wallet: "money:trading" })).accounts).toEqual([trading]);
    expect((await agent({ kind: "connect" })).accounts).toEqual([first]);
    // Connected with one, and asking the other.
    expect(await pay(undefined, 1, { from: trading })).toMatchObject({ reason: "bad_request", error: expect.stringContaining(`is ${first}: connect again`) });
    expect(await pay("money:trading", 1, { from: first })).toMatchObject({ reason: "bad_request", error: expect.stringContaining(`"trading" is ${trading}: connect again`) });
    expect(chain.sent).toEqual([]);
  });

  test("the list of them names each with its own limit", async () => {
    await pay("money:trading", 10);
    const { realNetworks, wallets } = (await call("/agents")).body;
    expect(wallets).toMatchObject([{ name: FIRST, address: first, leftUsd: 50 }, { name: "trading", address: trading, usedUsd: 10.02, leftUsd: 39.98 }]);
    expect(realNetworks).toEqual((({ name: _, ...it }) => it)(wallets[0]));
  });
});

describe("side by side", () => {
  beforeEach(async () => { await limit(undefined, 5_000); await limit("trading", 5_000); });

  test("one that waits for its network holds up no other", async () => {
    chain.mines = false;
    expect(await pay(undefined, 1)).toMatchObject({ reason: "unclear" });
    // Its next one has to wait, that of the other wallet has a number of its own.
    chain.mines = true;
    expect((await pay("money:trading", 1)).decision).toBe("approve");
    expect(chain.sent.map(({ from, nonce }) => [from.toLowerCase(), nonce])).toEqual([[first.toLowerCase(), 0], [trading.toLowerCase(), 0]]);
  });

  test("many at once: each count has all of its own and nothing else", async () => {
    const asked = await Promise.all(Array.from({ length: 12 }, (_, n) => pay(n % 2 ? "money:trading" : undefined, 1 + (n % 2))));
    expect(asked.map((a) => a.decision)).toEqual(Array(12).fill("approve"));
    expect([(await item(FIRST)), (await item("trading"))].map((it) => it.slots.reduce((sum, [, cents]) => sum + cents, 0))).toEqual([6 * 102, 6 * 202]);
    expect([has(first), has(trading)]).toEqual([94, 88]);
  });

  test("take back and take out touch only their own", async () => {
    await approve(undefined, 5);
    await approve("money:trading", 7);
    expect([(await status()).open, (await status("trading")).open]).toMatchObject([[{ amount: "5" }], [{ amount: "7" }]]);
    expect(await change("trading", { do: "close" })).toMatchObject({ ok: true, closed: [{ symbol: "USDC" }], money: { name: "trading", open: [] } });
    expect([allowance(USDC, first, ROUTER), allowance(USDC, trading, ROUTER)]).toEqual([5n * USD, 0n]);
    const out = await change("trading", { do: "out", to: "main" });
    expect(touched().at(-1)).toStartWith('send everything in the agents\' wallet "trading"');
    expect(out).toMatchObject({ ok: true, money: { name: "trading", rule: { rule: "off" } } });
    expect([has(trading), has(wallets.main.address), has(first)]).toEqual([0, 100, 100]);
    expect(holds(COIN, first)).toBeGreaterThan(ONE / 60n);
    expect([(await item(FIRST)).rule, (await status()).open.length]).toEqual(["limit", 1]);
    await change(undefined, { do: "out", to: "main" });
    expect(touched().at(-1)).toStartWith('send everything in the agents\' wallet "default"');
    // Never to one of the agents' own.
    for (const to of ["trading", "default", "agents"]) expect(await change(undefined, { do: "out", to })).toMatchObject({ ok: false, reason: "bad_request" });
  });

  test("an address that only looks like the one of the other wallet is a no, the real one is not", async () => {
    const like = `${trading.slice(0, 8)}${"5".repeat(28)}${trading.slice(-6)}`.toLowerCase();
    expect(await send(undefined, USDC, calls("transfer", like, 1n))).toMatchObject({ reason: "danger" });
    expect((await send(undefined, USDC, calls("transfer", trading, USD))).decision).toBe("approve");
    expect([has(first), has(trading)]).toEqual([99, 101]);
  });
});

describe("a file that somebody changed", () => {
  beforeEach(async () => { await limit(undefined, 5_000); await limit("trading", 300); });
  const anew = () => { forgetKey(); forgetItem(); };

  test("the count of one in place of another holds for nothing", async () => {
    copyFileSync(itemPath(purse(FIRST)), itemPath(purse("trading")));
    for (const fresh of [false, true]) {
      if (fresh) anew();
      expect(await pay("money:trading", 1)).toMatchObject({ reason: "real_networks_off", error: expect.stringContaining("cannot be read") });
      expect((await status("trading")).off).toContain("kura agents limit --wallet trading");
    }
    expect((await pay(undefined, 1)).decision).toBe("approve");
  });

  test("one whose count is gone is still in the list, with what is open", async () => {
    await approve("money:trading", 2);
    rmSync(itemPath(purse("trading")));
    anew();
    expect((await status()).names).toEqual([FIRST, "trading"]);
    expect(await status("trading")).toMatchObject({ exists: true, lost: true, open: [{ amount: "2" }] });
    expect(await status()).toMatchObject({ open: [] });
    expect(await pay("money:trading", 1)).toMatchObject({ reason: "real_networks_off" });
    // What the log knows of one does not get into the count of the other.
    rmSync(itemPath(purse(FIRST)));
    anew();
    expect((await limit(undefined, 1_000)).ok).toBe(true);
    expect((await item(FIRST)).open).toEqual([]);
    expect(allowance(USDC, trading, ROUTER)).toBe(2n * USD);
    // Also when the log is gone too: whoever knows its name finds it.
    rmSync(LOG);
    anew();
    forgetMoney();
    expect(await status("trading")).toMatchObject({ exists: true, address: trading });
  });

  test("asking for names that are not there hides none that is, and costs the Keychain nothing", async () => {
    const before = money.calls().length;
    for (let n = 0; n < 40; n++) expect(await pay(`money:wrong${n}`, 1)).toMatchObject({ reason: "no_such_wallet" });
    expect(money.calls()).toHaveLength(before);
    const savings = (await change("savings", { do: "create" })).money.address!;
    for (let n = 0; n < 40; n++) writeFileSync(itemPath(purse(`file${n}`)), "x");
    rmSync(itemPath(purse("savings")));
    anew();
    forgetMoney();
    expect((await status()).names).toEqual([FIRST, "savings", "trading"]);
    expect((await call("/agents")).body.wallets.map((it: { name: string }) => it.name)).toEqual([FIRST, "savings", "trading"]);
    const { all } = await change("all", { do: "limit", rule: "off" });
    expect(all!.map((it) => [it.name, it.exists])).toEqual([[FIRST, true], ["savings", true], ["trading", true]]);
    expect(all![1]!.address).toBe(savings);
  });

  test("a log that nobody can read turns nothing on, and off for all still turns off what is known", async () => {
    const log = existsSync(LOG) ? readFileSync(LOG, "utf8") : "";
    rmSync(LOG, { force: true });
    mkdirSync(LOG);
    try {
      expect(await send(undefined, USDC, calls("transfer", `${trading.slice(0, 8)}${"5".repeat(28)}${trading.slice(-6)}`.toLowerCase(), 1n))).toMatchObject({ reason: "danger" });
      // It says that it does not know whether these are all.
      expect(await change("all", { do: "limit", rule: "off" })).toMatchObject({ ok: false, reason: "unreachable", error: expect.stringContaining("stop the agents: that holds in any case") });
      expect([(await item(FIRST)).rule, (await item("trading")).rule]).toEqual(["off", "off"]);
    } finally { rmdirSync(LOG); writeFileSync(LOG, log); }
  });

  test("off for all is no OK while the Keychain does not answer", async () => {
    const was = patience.call;
    anew();
    forgetMoney();
    money.hang("read");
    patience.call = 60;
    try {
      expect(await change("all", { do: "limit", rule: "off" })).toMatchObject({ ok: false, error: expect.stringContaining("the Keychain does not answer") });
      expect(await status()).toMatchObject({ exists: false, error: expect.stringContaining("does not answer") });
    } finally { rmSync(join(money.folder, "hang.read")); patience.call = was; }
    await until(async () => (await status()).exists, "the Keychain is back");
  });

  test("one whose key does not answer holds up no other one", async () => {
    const was = patience.call;
    purse("trading").known = undefined;
    patience.call = 3_000;
    money.hang("read");
    try {
      // Its key is asked for, and nobody waits for it.
      const connect = async () => { const from = performance.now(), { accounts } = await agent({ kind: "connect" }); return [accounts, performance.now() - from < 1_500]; };
      expect(await connect()).toEqual([[first], true]);
      const from = performance.now();
      expect(await status()).toMatchObject({ exists: true, address: first, names: [FIRST, "trading"] });
      expect(await change(undefined, { do: "limit", rule: "off" })).toMatchObject({ ok: true, money: { rule: { rule: "off" } } });
      expect(performance.now() - from).toBeLessThan(2_900);
    } finally { rmSync(join(money.folder, "hang.read"), { force: true }); patience.call = was; }
    await until(async () => (await status("trading")).exists, "it answers again");
  }, 15_000);

  test("a file with a name makes no wallet", async () => {
    writeFileSync(itemPath(purse("games")), readFileSync(itemPath(purse(FIRST))));
    expect((await status()).names).toEqual([FIRST, "trading"]);
    expect(await pay("money:games", 1)).toMatchObject({ reason: "no_such_wallet" });
    expect(existsSync(join(money.folder, "entries", "kura-agents-money games"))).toBe(false);
  });
});
