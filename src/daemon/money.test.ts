import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodeFunctionData, parseAbi, recoverMessageAddress, recoverTypedDataAddress, stringToHex, type Hex } from "viem";
import { run as kuraAgents } from "../cli/commands/agents.ts";
import { agentsWallet, readAgentsLog, startAgents, stopAgents } from "../core/agents.ts";
import { upsertWallet } from "../core/config.ts";
import { forgetItem, itemPath, readItem, writeItem } from "../core/money/item.ts";
import { forgetKey } from "../core/money/key.ts";
import { DAY, SLOT } from "../core/money/ledger.ts";
import { dropLock, takeLock } from "../core/money/lock.ts";
import { forgetPrices } from "../core/money/price.ts";
import { patience } from "../core/money/programs.ts";
import type { Item, MoneyStatus } from "../core/money/types.ts";
import type { Address } from "../core/types.ts";
import { allowance, allows, APE, atPermit2, calls, CBETH, chain, down, FRIEND, gives, holds, HOSTS, later, mine, OTHER, PERMIT2, permitted, ROUTER, SHARE, takes, UNISWAP, up, USDC, WETH } from "../testing/pretend-base.ts";
import { audit, call, chain as others, flagged, home, money, serves, settle, SITE, startDaemon, terminal, touchId, until, wallets, web, writeState } from "../testing/stand-ins.ts";
import { times } from "./money-chain.ts";
import { fingerWords, forgetNo } from "./money-rule.ts";
import { forgetMoney, lookAgain } from "./money.ts";
import { FIRST, purse } from "../core/money/purse.ts";

const first = purse(FIRST);

const FILE = join(home, "agents.json"), LOG = join(home, "agents.jsonl"), SEPOLIA = 11155111;
const COIN = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", ONE = 10n ** 18n, USD = 1_000_000n;
// The fee of every transaction here, in cents.
const FEE = 2;
let wallet: Address, tests: Address, made = false;

interface Changed { ok: boolean; reason?: string; error?: string; money: MoneyStatus; closed?: { spender: string; txHash: Hex }[]; left?: string[]; moved?: { symbol: string; amount: string; chainId: number }[]; wallets?: string[] }
const change = async (body: object, options: Parameters<typeof call>[2] = {}) => {
  const r = await call("/agents/money", body, options);
  expect(r.status).toBe(200);
  return r.body as Changed;
};
const set = (more: object = {}) => change({ do: "limit", rule: "limit", daily: 2_000, on: [8453], ...more });
const status = async () => (await call("/agents/money")).body as MoneyStatus;
const real = async () => (await call("/agents")).body.realNetworks;
async function agent(body: Record<string, unknown>, options: Parameters<typeof call>[2] = {}) {
  const r = await call("/agents/requests", { source: `shim:${SITE}`, origin: SITE, agent: "research", chainId: 8453, ...body }, options);
  expect(r.status).toBe(200);
  return r.body;
}
const send = (to: string | null, data: Hex = "0x", more: object = {}) => agent({ kind: "eth_sendTransaction", payload: { to, data, ...more } });
const pay = (usdc: number, more: object = {}) => send(USDC, calls("transfer", FRIEND, BigInt(Math.round(usdc * 1e6))), more);
const approve = (token: string, usdc: number, spender: string = ROUTER) => send(token, calls("approve", spender, BigInt(Math.round(usdc * 1e6))));
const typed = (types: string, message: object, domain: object = {}) => {
  const primaryType = types.slice(0, types.indexOf("(")), own: Record<string, { name: string; type: string }[]> = {};
  for (const [, name, fields] of types.matchAll(/(\w+)\(([^)]*)\)/g)) own[name!] = fields!.split(",").map((f) => { const [type, field] = f.trim().split(" "); return { name: field!, type: type! }; });
  return { domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC, ...domain }, types: own, primaryType, message };
};
const signs = (data: object, more: object = {}) => agent({ kind: "eth_signTypedData_v4", payload: { params: [undefined, JSON.stringify(data)] }, ...more });
const PERMIT = "Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)";
const permit = (usdc: number, more: object = {}) => typed(PERMIT, { owner: wallet, spender: ROUTER, value: String(usdc * 1e6), nonce: "0", deadline: String(chain.time + 3_000), ...more });
const payment = (usdc: number, to: string) => typed("TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)", { from: wallet, to, value: String(usdc * 1e6), validAfter: "0", validBefore: String(chain.time + 600), nonce: `0x${"11".repeat(32)}` });
const signIn = (id: number, address: string, host = "dapp.example") => stringToHex(`${host} wants you to sign in with your Ethereum account:\n${address}\n\nURI: https://${host}\nVersion: 1\nChain ID: ${id}\nNonce: 12345678\nIssued At: 2026-12-27T00:00:00Z`);
const text = (message: Hex, chainId: number, more: object = {}) => agent({ kind: "personal_sign", chainId, payload: { params: [message] }, ...more });
const item = async () => (await readItem(first)) as Item;
const touched = () => touchId.log().filter((l) => l.startsWith("up ")).map((l) => l.slice(3));
const quietly = async (act: () => Promise<unknown>) => { const real = console.log; console.log = () => {}; try { await act(); } finally { console.log = real; } };
// As another kura writes it.
const switched = (stopped: boolean) => writeFileSync(FILE, JSON.stringify({ ...JSON.parse(readFileSync(FILE, "utf8")), stopped, ...(stopped && { stoppedAt: new Date().toISOString() }) }));
const quiet = { ...times }, slow = { ...patience };

beforeAll(async () => {
  await startDaemon();
  made = !(await agentsWallet());
  if (made) await quietly(() => kuraAgents({ _: ["create"] }));
  tests = (await agentsWallet())!.address;
});
beforeEach(async () => {
  if ((await agentsWallet())!.stopped) await startAgents();
  await settle();
  up();
  Object.assign(times, { onItsWay: 60_000, counted: 250, again: 5, agree: quiet.agree });
  rmSync(LOG, { force: true });
  takeLock();
  // A daemon that has been there for long.
  forgetMoney(times.onItsWay);
  const done = await change({ do: "create" });
  expect(done).toMatchObject({ ok: true, money: { exists: true, rule: { rule: "off", on: [] }, usedDay: 0 } });
  wallet = done.money.address!;
  gives(wallet, { usdc: 100n * USD, coin: ONE / 50n });
});
afterEach(async () => { down(); dropLock(); await settle(); });
afterAll(() => {
  Object.assign(times, quiet);
  Object.assign(patience, slow);
  rmSync(LOG, { force: true });
  if (made) rmSync(FILE);
});

describe("the wallet for real money", () => {
  test("is made once, with his finger, and starts off", async () => {
    expect(touched()).toEqual(["make a wallet for real money that agents use without you, within a limit you set"]);
    expect(wallet).not.toBe(tests);
    expect(await change({ do: "create" })).toMatchObject({ ok: false, reason: "bad_request" });
    expect(await real()).toEqual({ on: false, rule: "off", address: wallet, usedUsd: 0, networks: [] });
    expect(await pay(1)).toMatchObject({ decision: "reject", reason: "real_networks_off", error: "real networks are off for agents: the user turns them on with kura agents limit" });
    expect(chain.sent).toEqual([]);
    expect(terminal.popups).toEqual([]);
  });

  test("is not made without it, and he is not asked again at once", async () => {
    await settle();
    touchId.refuse(true);
    const no = await change({ do: "create" });
    expect(no).toEqual({ ok: false, error: "the user said no" } as never);
    touchId.refuse(false);
    expect(await change({ do: "create" })).toMatchObject({ ok: false, reason: "bad_request", error: expect.stringContaining("said no a moment ago") });
    expect(await status()).toMatchObject({ exists: false, usedDay: 0, holdings: [] });
    expect(money.calls().filter((c) => c === "write")).toEqual([]);
    // Nothing of it is there: everything is as without it.
    expect((await agent({ kind: "connect" })).accounts).toEqual([tests]);
    // An agent hears how he makes one, and the Keychain is not asked again.
    const calls = money.calls().length;
    expect((await pay(1)).error).toMatch(/those are off for the agents' wallet.* The user can allow it within a limit: `kura agents money create`, then `kura agents limit`$/);
    expect((await text(signIn(8453, tests), 8453)).error).toContain("`kura agents money create`");
    expect((await agent({ kind: "eth_sendTransaction", chainId: 1, payload: { to: FRIEND, value: "0x1" } })).error).not.toContain("kura agents money");
    await status();
    expect(money.calls()).toHaveLength(calls);
    // Another daemon made it, and this one takes over.
    money.set("kura-agents-money key", `0x${"12".repeat(32)}`);
    expect((await status()).exists).toBe(false);
    lookAgain();
    expect((await status()).exists).toBe(true);
  });

  test("whose key came too late into the Keychain is made by asking again", async () => {
    await settle();
    up();
    money.hang("write");
    patience.call = 200;
    try {
      expect(await change({ do: "create" })).toMatchObject({ ok: false, reason: "unreachable", error: "the Keychain does not answer: try again" });
      expect(await change({ do: "create" })).toMatchObject({ ok: false, reason: "unreachable" });
    } finally {
      rmSync(join(money.folder, "hang.write"));
      patience.call = slow.call;
    }
    await until(() => !!money.get("kura-agents-money key"), "the key");
    lookAgain();
    // What agents asked for meanwhile is no reason against it.
    expect((await pay(1)).reason).toBe("real_networks_off");
    const { address } = await status(), before = touched().length;
    // Nobody can say so without the network.
    const own = HOSTS.map((host) => web.hosts[host]!);
    for (const host of HOSTS) web.hosts[host] = () => new Response("", { status: 503 });
    expect(await change({ do: "create" })).toMatchObject({ ok: false, reason: "unreachable" });
    HOSTS.forEach((host, i) => { web.hosts[host] = own[i]!; });
    expect(touched()).toHaveLength(before);
    expect(await change({ do: "create" })).toMatchObject({ ok: true, money: { exists: true, address, rule: { rule: "off" } } });
    expect(touched()).toHaveLength(before + 1);
    expect(money.calls().filter((c) => c === "write")).toEqual(["write"]);
    // What it signed is not known for sure, so its first day counts as used up.
    expect(await status()).toMatchObject({ lost: true });
    expect(await set({ daily: undefined, total: 5_000 })).toMatchObject({ ok: true });
    expect(touched().at(-1)).toBe("let agents spend up to $50 in all on Base (what went before is not known any more)");
    expect(await set()).toMatchObject({ ok: true, money: { left: 0, lost: true } });
    later(DAY + 2 * SLOT);
    expect((await status()).left).toBe(2_000);
  });

  test("counts its first day as used up when it is made again and both files are gone", async () => {
    await set();
    await signs(permit(19));
    for (const path of [itemPath(first), LOG]) rmSync(path);
    expect(await change({ do: "create" })).toMatchObject({ ok: true, money: { lost: true } });
    expect(await set()).toMatchObject({ ok: true, money: { left: 0, lost: true } });
    expect((await pay(19)).reason).toBe("limit");
  });

  for (const [what, act] of [
    ["signed something", async () => void (await signs(payment(1, FRIEND)))],
    ["sent something, whatever the log says", async () => { await pay(1); rmSync(LOG); }],
  ] as [string, () => Promise<void>][]) test(`that ${what} is not made again when its count is gone`, async () => {
    await set();
    await act();
    rmSync(itemPath(first));
    const before = touched().length;
    expect(await change({ do: "create" })).toMatchObject({ ok: false, reason: "bad_request", error: expect.stringContaining("already there") });
    expect(touched()).toHaveLength(before);
  });

  test("says what is in it", async () => {
    gives(wallet, { cbeth: ONE / 100n });
    await approve(CBETH, 0);
    await set();
    await approve(USDC, 2);
    rmSync(LOG, { force: true });
    const now = await status();
    expect(now).toMatchObject({ exists: true, address: wallet, rule: { rule: "limit", daily: 2_000, on: [8453] }, usedDay: 200 + FEE, usedAll: 0, left: 1_800 - FEE, whole: true, usable: [] });
    expect(now.off).toBeUndefined();
    expect(now.holdings).toMatchObject([{ chainId: 8453, symbol: "ETH", money: true }, { symbol: "USDC", amount: "100", cents: 10_000, money: true }]);
    expect(now.open).toEqual([{ chainId: 8453, symbol: "USDC", amount: "2", spender: expect.stringMatching(/^0x0+d1$/i), cents: 200 } as never]);
  });
});

describe("a rule", () => {
  test("is set with his finger, whose words say it", async () => {
    expect(await set()).toMatchObject({ ok: true, closed: [], left: [], money: { rule: { rule: "limit", daily: 2_000, on: [8453] }, left: 2_000 } });
    expect(touched().at(-1)).toBe("let agents spend up to $20 in any 24 hours on Base");
    expect(await real()).toMatchObject({ on: true, rule: "daily", address: wallet, limitUsd: 20, usedUsd: 0, leftUsd: 20, networks: [8453] });
    await set({ total: 3_000, daily: undefined });
    expect(touched().at(-1)).toBe("let agents spend up to $30 in all on Base");
    expect(await real()).toMatchObject({ rule: "total", totalUsd: 30, leftUsd: 30 });
    await set({ daily: 2_500, total: 3_050, forSeconds: 3_600 });
    expect(touched().at(-1)).toMatch(/^let agents spend up to \$25 in any 24 hours and \$30.50 in all on Base, until \d\d:\d\d /);
    expect(await real()).toMatchObject({ rule: "total+daily", until: expect.stringMatching(/Z$/) });
    await change({ do: "limit", rule: "none", on: [8453] });
    expect(touched().at(-1)).toBe("let agents spend EVERYTHING in their wallet on Base, without a limit, until you stop it");
    const none = await real();
    expect(none).toMatchObject({ on: true, rule: "none" });
    await change({ do: "limit", rule: "none", on: [8453], forSeconds: 3_600 });
    await change({ do: "limit", rule: "none", on: [8453], forSeconds: 365 * DAY });
    expect(touched().at(-1)).toMatch(new RegExp(`until \\d\\d:\\d\\d on \\w+ \\d+, ${new Date(Date.now() + 365 * DAY * 1000).getFullYear()} \\(365 days\\)$`));
    expect(none.leftUsd).toBeUndefined();
    expect(fingerWords({ rule: "limit", daily: 2_000, on: [8453] }, { open: 200 })).toBe("let agents spend up to $20 in any 24 hours on Base ($2.00 of it is still open from before)");
  });

  test("that is none is refused", async () => {
    for (const wrong of [{ daily: 0 }, { daily: 1.5 }, { daily: "2000" }, { daily: undefined }, { on: [] }, { on: [1] }, { on: undefined }, { rule: "all" }, { rule: "none" }, { forSeconds: 0 }, { forSeconds: 365 * DAY + 60 }]) {
      expect([wrong, await set(wrong)]).toMatchObject([wrong, { ok: false, reason: "bad_request" }]);
    }
    for (const body of [{}, { do: "x" }, []]) expect(await change(body)).toMatchObject({ ok: false, reason: "bad_request" });
    expect(touched()).toHaveLength(1);
  });

  test("that allows less counts at once, without his finger", async () => {
    await set();
    const before = touched().length;
    expect(await set({ daily: 500 })).toMatchObject({ ok: true, money: { rule: { daily: 500 }, left: 500 } });
    expect(await pay(6)).toMatchObject({ reason: "limit", error: "this alone counts $6.02, more than the limit of $5 a day", leftUsd: 5 });
    expect(await change({ do: "limit", rule: "off" })).toMatchObject({ ok: true, money: { rule: { rule: "off", on: [] } } });
    expect((await pay(1)).reason).toBe("real_networks_off");
    expect(touched()).toHaveLength(before);
    touchId.refuse(true);
    expect(await set({ daily: 500 })).toMatchObject({ ok: false, error: "the user said no" });
    expect((await status()).rule.rule).toBe("off");
  });

  test("that allows less needs no network, and one that allows more does", async () => {
    await set();
    for (const host of HOSTS) web.hosts[host] = () => new Response("", { status: 503 });
    expect(await set({ daily: 500 })).toMatchObject({ ok: true, money: { rule: { daily: 500 }, error: expect.stringContaining("Base") } });
    const before = touched().length;
    expect(await set({ daily: 5_000 })).toMatchObject({ ok: false, reason: "unreachable" });
    expect(await change({ do: "limit", rule: "off" })).toMatchObject({ ok: true, money: { rule: { rule: "off" } } });
    expect(touched()).toHaveLength(before);
  });

  for (const [what, lower, no] of [
    ["none any more", { rule: "off", daily: undefined }, { reason: "real_networks_off", error: "the user turned real networks off for agents" }],
    ["less", { daily: 500 }, { reason: "limit", error: "this alone counts $10.02, more than the limit of $5 a day" }],
  ] as const) test(`that allows ${what} counts for what is on its way to a signature`, async () => {
    await set();
    const wait = Promise.withResolvers<void>();
    let asked = false;
    chain.instead.eth_simulateV1 = async () => { asked = true; await wait.promise; return [{ calls: [{ status: "0x1", returnData: "0x", logs: [] }] }]; };
    const first = pay(10);
    await until(() => asked, "the trial");
    const second = set(lower);
    await Bun.sleep(60);
    wait.resolve();
    expect(await first).toMatchObject({ decision: "reject", ...no });
    expect(await second).toMatchObject({ ok: true, money: { usedDay: 0 } });
    expect(chain.sent).toEqual([]);
    // What was not signed is not counted.
    expect(await item()).toMatchObject({ open: [], slots: [], next: [] });
  });

  test("ends by itself, by either clock", async () => {
    await set({ forSeconds: 600 });
    expect((await pay(1)).decision).toBe("approve");
    // A date that only this Mac or only the network has frees nothing and ends nothing.
    chain.time += 700;
    expect(await pay(1)).toMatchObject({ reason: "unreachable", error: "the newest block of Base is 12 minutes ahead of the clock of this Mac: try again in a minute" });
    chain.time -= 700;
    later(700);
    expect(await pay(1)).toMatchObject({ reason: "real_networks_off", error: "the time the user gave is over" });
    const now = await item();
    await writeItem(first, { ...now, until: Math.floor(Date.now() / 1000) - 1 });
    expect((await pay(1)).error).toBe("the time the user gave is over");
    expect(await real()).toMatchObject({ on: false, rule: "off", networks: [], error: "the time the user gave is over" });
  });

  test("that ends while a request is on its way ends that too", async () => {
    const over = { reason: "real_networks_off", error: "the time the user gave is over" };
    await set({ forSeconds: 600 });
    // Only by the clock of this Mac.
    const late = () => { later(700); chain.time -= 700; };
    chain.instead.eth_simulateV1 = () => { late(); return [{ calls: [{ status: "0x1", returnData: "0x", logs: [] }] }]; };
    expect(await pay(1)).toMatchObject(over);
    chain.instead = {};
    chain.time += 700;
    await set({ forSeconds: 600 });
    chain.instead.eth_getCode = () => { late(); return "0x60"; };
    expect(await signs(permit(1))).toMatchObject(over);
    chain.instead = {};
    chain.time += 700;
    expect(chain.sent).toEqual([]);
    expect(await status()).toMatchObject({ usedDay: 0, open: [], usable: [] });
  });

  test("of another version does not count, and what went stays", async () => {
    await set();
    await pay(5);
    await writeItem(first, { ...(await item()), by: "0.0.1" });
    expect(await pay(1)).toMatchObject({ reason: "real_networks_off", error: "kura was updated: the user has to set the limit again" });
    expect(await status()).toMatchObject({ off: "kura was updated: the user has to set the limit again", usedDay: 500 + FEE });
    const before = touched().length;
    await set({ daily: 1_000 });
    expect(touched()).toHaveLength(before + 1);
    expect(await status()).toMatchObject({ usedDay: 500 + FEE, left: 500 - FEE });
  });

  test("ends with a stop, also after the next start", async () => {
    await set();
    await stopAgents();
    expect((await pay(1)).reason).toBe("stopped");
    expect(await set()).toMatchObject({ ok: false, reason: "stopped" });
    expect(await real()).toMatchObject({ on: false, networks: [] });
    await startAgents();
    expect(await pay(1)).toMatchObject({ reason: "real_networks_off", error: expect.stringContaining("real networks are off for agents") });
    await set();
    expect((await pay(1)).decision).toBe("approve");
  });

  test("is not set when he stopped it, or turned it off, during the question", async () => {
    const asks = async (body: object, meanwhile: () => Promise<unknown>) => {
      const wait = Promise.withResolvers<void>();
      const answer = Bun.file(join(money.folder, "kura-signer")), script = await answer.text();
      // Touch ID that waits.
      writeFileSync(join(money.folder, "kura-signer"), script.replace("#!/bin/sh\n", `#!/bin/sh\necho "up $3" >> '${join(home, "touch.log")}'\nwhile [ ! -f '${join(home, "go")}' ]; do sleep 0.01; done\n`));
      try {
        const before = touched().length, set = change(body);
        await until(() => touched().length > before, "Touch ID");
        expect(await change(body)).toMatchObject({ ok: false, error: "kura is already asking the user: one question at a time" });
        await meanwhile();
        writeFileSync(join(home, "go"), "");
        wait.resolve();
        return await set;
      } finally {
        writeFileSync(join(money.folder, "kura-signer"), script);
        rmSync(join(home, "go"), { force: true });
      }
    };
    expect(await asks({ do: "limit", rule: "none", on: [8453] }, async () => switched(true))).toMatchObject({ ok: false, error: expect.stringContaining("changed while the user was asked") });
    switched(false);
    await set();
    expect(await asks({ do: "limit", rule: "none", on: [8453] }, () => change({ do: "limit", rule: "off" }))).toMatchObject({ ok: false, error: expect.stringContaining("changed while the user was asked") });
    expect((await status()).rule.rule).toBe("off");
    // Also when it was off already.
    expect(await asks({ do: "limit", rule: "none", on: [8453] }, () => change({ do: "limit", rule: "off" }))).toMatchObject({ ok: false });
  });

  test("a caller that leaves takes the question back", async () => {
    const path = join(money.folder, "kura-signer"), script = readFileSync(path, "utf8");
    writeFileSync(path, `#!/bin/sh\ntrap 'echo closed >> "${join(home, "touch.log")}"; exit 143' TERM\necho "up $3" >> '${join(home, "touch.log")}'\nwhile :; do sleep 0.01; done\n`);
    try {
      const caller = new AbortController(), before = touched().length;
      const answer = change({ do: "limit", rule: "none", on: [8453] }, { signal: caller.signal }).catch(() => "gone");
      await until(() => touched().length > before, "Touch ID");
      caller.abort();
      expect(await answer).toBe("gone");
      await until(() => touchId.log().at(-1) === "closed", "the end of the question");
    } finally { writeFileSync(path, script); }
    expect((await status()).rule.rule).toBe("off");
  });

  test("the total goes on under every other one and starts again with --anew", async () => {
    await set({ daily: undefined, total: 3_000 });
    await pay(12);
    await set({ daily: undefined, total: 2_000 });
    expect(await status()).toMatchObject({ usedAll: 1_200 + FEE, left: 800 - FEE });
    expect(await pay(10)).toMatchObject({ reason: "limit", error: "this counts $10.02 and $7.98 of $20 in all are left: only the user can raise it (kura agents limit)" });
    // A higher one goes on from there too, also after it was off, and says so.
    for (const off of [false, true]) {
      if (off) await change({ do: "limit", rule: "off" });
      await set({ daily: undefined, total: 4_000 + Number(off) * 1_000 });
      expect(touched().at(-1)).toBe(`let agents spend up to $${off ? 50 : 40} in all on Base ($12.02 of the $${off ? 50 : 40} went before)`);
      expect((await status()).left).toBe(2_800 - FEE + Number(off) * 1_000);
    }
    await set({ daily: undefined, total: 2_000, anew: true });
    expect(await status()).toMatchObject({ usedAll: 0, left: 2_000 });
  });
});

describe("the count", () => {
  test("a payment counts with its fee, and is free again a day later", async () => {
    await set();
    const r = await pay(15);
    expect(r).toMatchObject({ decision: "approve", countedUsd: 15.02, leftUsd: 4.98 });
    expect(chain.sent).toMatchObject([{ from: wallet, nonce: 0, hash: r.txHash }]);
    expect(holds(USDC, FRIEND)).toBe(15n * USD);
    expect(await status()).toMatchObject({ gone: 1_500, into: 0 });
    const slot = Math.floor(chain.time / SLOT), free = (slot + 1) * SLOT + DAY;
    expect(await pay(5)).toMatchObject({ reason: "limit", leftUsd: 4.98, freeAt: new Date(free * 1000).toISOString(), error: expect.stringMatching(/^this counts \$5.02 and \$4.98 of \$20 a day are left: it fits again at \d\d:\d\d on \w+ \d+$/) });
    later(free - 1 - chain.time);
    expect((await pay(5)).reason).toBe("limit");
    later(free - chain.time);
    expect((await pay(5)).decision).toBe("approve");
    expect((await readAgentsLog()).filter((e) => e.did === "sent")).toMatchObject([{ agent: "research", wallet: "money", site: SITE, chainId: 8453, what: "Send 15 USDC to 0x0000...00f1", usd: 15.02, gone: 15 }, { usd: 5.02 }]);
  });

  test("an approval counts when it is given, until it is used or taken back", async () => {
    await set();
    expect(await approve(USDC, 10)).toMatchObject({ countedUsd: 10.02, leftUsd: 9.98 });
    later(3 * DAY);
    expect(await status()).toMatchObject({ usedDay: 1_000, left: 1_000, open: [{ cents: 1_000 }] });
    // The trade that uses it costs its fee.
    expect(await send(ROUTER, calls("swap", USDC, 10n * USD, WETH, ONE / 200n))).toMatchObject({ decision: "approve", countedUsd: 0.02, leftUsd: 9.98 });
    expect(await item()).toMatchObject({ open: [] });
    expect((await readAgentsLog()).at(-1)).toMatchObject({ what: "Swap 10 USDC for 0.005 WETH", gone: 0, got: [WETH.toLowerCase()] });
  });

  test("$10 through a permit and a trade counts $10 once", async () => {
    await set();
    const data = permit(10), r = await signs(data);
    expect(r).toMatchObject({ decision: "approve", countedUsd: 10, leftUsd: 10 });
    expect(await recoverTypedDataAddress({ ...data, signature: r.signature } as never)).toBe(wallet);
    allows(USDC, wallet, ROUTER, 10n * USD);
    await send(ROUTER, calls("swap", USDC, 10n * USD, WETH, ONE / 200n));
    expect(await status()).toMatchObject({ usedDay: 1_000 + FEE });
    later(4_000);
    expect(await status()).toMatchObject({ usedDay: 1_000 + FEE, open: [] });
    later(DAY + 2 * SLOT);
    expect(await status()).toMatchObject({ usedDay: 0 });
  });

  test("what an approval lets go counts from the day it goes", async () => {
    await set();
    await approve(USDC, 15);
    later(5 * DAY);
    takes(USDC, wallet, ROUTER);
    expect(await pay(6)).toMatchObject({ reason: "limit", leftUsd: 5 });
    expect((await status()).usedDay).toBe(1_500);
  });

  test("a payment by signature may go to anybody", async () => {
    await set();
    expect(await signs(payment(3, FRIEND))).toMatchObject({ decision: "approve", countedUsd: 3, leftUsd: 17 });
    expect((await readAgentsLog()).at(-1)).toMatchObject({ did: "signed", what: "Send 3 USDC to 0x0000...00f1", gone: 3, until: chain.time + 600 });
  });

  test("holds without a limit too, and nothing stops then for it", async () => {
    await change({ do: "limit", rule: "none", on: [8453] });
    const r = await pay(90);
    expect(r).toMatchObject({ decision: "approve", countedUsd: 90.02 });
    expect(r.leftUsd).toBeUndefined();
    expect(await approve(USDC, 11)).toMatchObject({ reason: "unlimited", error: "this allows 11 USDC and the wallet holds 10 USDC: approve at most what is there" });
    expect((await status()).usedDay).toBe(9_000 + FEE);
  });

  test("a ninth approval is one too many", async () => {
    await set();
    for (const token of [USDC, WETH, CBETH, SHARE]) for (const spender of [ROUTER, OTHER]) expect((await approve(token, 0.1, spender)).decision).toBe("approve");
    expect(await approve(USDC, 0.9, UNISWAP)).toMatchObject({ reason: "limit", error: "8 approvals are open, and kura keeps track of no more: kura agents close" });
  });

  test("never lets go more than the limit, however many ask at once", async () => {
    await set();
    let seed = 11;
    const upTo = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const held = holds(USDC, wallet), coin = holds(COIN, wallet), signed: { raw: bigint; end: number }[] = [];
    let yes = 0, no = 0;
    for (let round = 0; round < 4; round++) {
      await Promise.all(Array.from({ length: 24 }, async (_, i) => {
        const usdc = 1 + upTo(400) / 100, kind = upTo(5), raw = BigInt(Math.round(usdc * 1e6));
        const r = kind === 0 ? await pay(usdc) : kind === 1 ? await approve(USDC, usdc, i % 2 ? ROUTER : OTHER)
          : kind === 2 ? await signs(payment(Math.round(usdc), FRIEND)) : kind === 3 ? await signs(permit(Math.round(usdc))) : await send(FRIEND, "0x", { value: String(raw * 5n * 10n ** 8n) });
        if (r.decision === "approve") yes++; else { no++; expect(r.reason).toBe("limit"); }
        if (r.signature && kind === 2) signed.push({ raw: BigInt(Math.round(usdc)) * USD, end: chain.time });
        if (r.signature && kind === 3) allows(USDC, wallet, ROUTER, (allowance(USDC, wallet, ROUTER)) + BigInt(Math.round(usdc)) * USD);
        // Whoever may take something takes it when he likes.
        if (upTo(3) === 0) { takes(USDC, wallet, ROUTER, BigInt(upTo(3_000_000))); takes(USDC, wallet, OTHER); }
      }));
    }
    takes(USDC, wallet, ROUTER);
    takes(USDC, wallet, OTHER);
    const paid = signed.reduce((sum, s) => sum + s.raw, 0n);
    // The coin costs $2,000: in millionths of a dollar.
    const all = held - holds(USDC, wallet) + paid + ((coin - holds(COIN, wallet)) * 2_000n) / 10n ** 12n;
    expect(all).toBeLessThanOrEqual(20n * USD);
    expect(all).toBeGreaterThan(10n * USD);
    expect((await status()).usedDay).toBeLessThanOrEqual(2_000);
    expect([yes > 5, no > 20]).toEqual([true, true]);
    expect(chain.sent.map((t) => t.nonce)).toEqual(chain.sent.map((_, i) => i));
  }, 40_000);
});

describe("the file with the count", () => {
  const lose = async (how: (value: string) => string | null) => {
    const path = itemPath(first), now = how(readFileSync(path, "utf8"));
    if (now === null) rmSync(path); else writeFileSync(path, now);
  };
  for (const [what, how, words] of [
    ["is gone", () => null, "is gone"],
    ["has one other byte", (v) => v.replace('"daily":2000', '"daily":9000'), "cannot be read"],
    ["is cut off", (v) => v.slice(0, -40), "cannot be read"],
  ] as [string, (v: string) => string | null, string][]) {
    test(`that ${what}: nothing is signed until he sets the limit again, and the day counts as used`, async () => {
      await set();
      await approve(USDC, 5);
      await lose(how);
      expect(await pay(1)).toMatchObject({ reason: "real_networks_off", error: expect.stringContaining(words) });
      // What the log says to be open is still shown.
      expect(await status()).toMatchObject({ exists: true, off: expect.stringContaining(words), lost: true, usedDay: 0, rule: { rule: "off", on: [] }, open: [{ symbol: "USDC", amount: "5", cents: 500 }] });
      const before = touched().length;
      // What the log says to be open is closed first.
      expect(await set()).toMatchObject({ ok: true, closed: [{ spender: expect.stringMatching(/^0x0+d1$/i) }], money: { left: 0 } });
      expect(touched()).toHaveLength(before + 1);
      expect(allowance(USDC, wallet, ROUTER)).toBe(0n);
      expect((await pay(1)).reason).toBe("limit");
      later(DAY + 2 * SLOT);
      expect((await pay(1)).decision).toBe("approve");
    });
  }

  test("an older one is noticed while the daemon runs, and by the network after it", async () => {
    await set();
    const old = readFileSync(itemPath(first), "utf8");
    await pay(5);
    writeFileSync(itemPath(first), old);
    expect((await pay(1)).error).toContain("cannot be read");
    // Another daemon, which did not write it.
    forgetItem();
    forgetKey();
    expect((await pay(1)).error).toContain("counts more transactions than kura signed");
    expect(await real()).toMatchObject({ on: false, networks: [] });
    expect(await set()).toMatchObject({ ok: true, money: { left: 0 } });
    expect(await item()).toMatchObject({ next: [[8453, 1]] });
  });

  test("that cannot be written signs nothing", async () => {
    await set();
    const folder = `${itemPath(first)}.tmp`;
    const { mkdirSync, rmdirSync } = await import("node:fs");
    mkdirSync(folder);
    try {
      expect(await pay(1)).toMatchObject({ reason: "unreachable", error: expect.stringContaining("could not be written, so nothing was signed") });
      expect(await signs(payment(1, FRIEND))).toMatchObject({ reason: "unreachable" });
    } finally { rmdirSync(folder); }
    expect(chain.sent).toEqual([]);
    expect((await pay(1)).decision).toBe("approve");
  });
});

describe("the Keychain", () => {
  test("that does not answer ends no request with a signature, and is not asked twice", async () => {
    await set();
    money.hang("read");
    patience.call = 60;
    const before = money.calls().length;
    try {
      expect(await pay(1)).toMatchObject({ reason: "unreachable", error: "the Keychain does not answer: try again" });
      expect(await signs(payment(1, FRIEND))).toMatchObject({ reason: "unreachable" });
      expect(money.calls().slice(before)).toEqual(["read"]);
      // Nothing was signed, so nothing is counted.
      expect((await status()).usedDay).toBe(0);
    } finally {
      rmSync(join(money.folder, "hang.read"));
      patience.call = slow.call;
    }
    await until(() => money.calls().at(-1) === "ended");
    expect((await pay(1)).decision).toBe("approve");
  });

  test("is read once for each signature, and written once", async () => {
    await set();
    const before = money.calls().length;
    await pay(1);
    await signs(payment(1, FRIEND));
    await status();
    expect(money.calls().slice(before)).toEqual(["read", "read"]);
    expect(money.calls().filter((c) => c === "write")).toEqual(["write"]);
  });

  test("with another key signs nothing", async () => {
    await set();
    money.set("kura-agents-money key", `0x${"12".repeat(32)}`);
    expect(await pay(1)).toMatchObject({ reason: "no_such_wallet" });
    expect(chain.sent).toEqual([]);
    expect((await status()).usedDay).toBe(0);
  });
});

test("another daemon has it: nothing is signed and nothing is set", async () => {
  await set();
  dropLock();
  expect(await pay(1)).toMatchObject({ reason: "real_networks_off", error: "another kura daemon has the agents' money" });
  expect(await change({ do: "limit", rule: "off" })).toMatchObject({ ok: false, error: "another kura daemon has the agents' money" });
  expect(await real()).toMatchObject({ on: false, networks: [], error: "another kura daemon has the agents' money" });
  expect((await status()).error).toContain("another kura daemon");
  expect((await agent({ kind: "connect" })).accounts).toEqual([tests]);
});

describe("which wallet answers", () => {
  const CONTRACT = "0x00000000000000000000000000000000000000c0";
  const note = { domain: { name: "Test", chainId: SEPOLIA, verifyingContract: CONTRACT }, types: { Note: [{ name: "text", type: "string" }] }, primaryType: "Note", message: { text: "hi" } };

  test("on Base the one for real money, on a test network the other", async () => {
    await set();
    web.rpc.eth_getBalance = () => "0xde0b6b3a7640000";
    expect((await agent({ kind: "connect" })).accounts).toEqual([wallet]);
    for (const chainId of [1, SEPOLIA, 31337]) expect((await agent({ kind: "connect", chainId })).accounts).toEqual([tests]);
    const r = await text(signIn(8453, wallet), 8453);
    expect(await recoverMessageAddress({ message: { raw: signIn(8453, wallet) }, signature: r.signature })).toBe(wallet);
    const t = await text(stringToHex("hello"), SEPOLIA);
    expect(await recoverMessageAddress({ message: "hello", signature: t.signature })).toBe(tests);
    // An address of the other one.
    for (const [chainId, from] of [[8453, tests], [SEPOLIA, wallet]] as const) {
      expect(await agent({ kind: "eth_sendTransaction", chainId, payload: { to: FRIEND, value: "0x1", from } })).toMatchObject({ reason: "bad_request", error: expect.stringContaining("connect again") });
      expect(await agent({ kind: "eth_signTypedData_v4", chainId, payload: { params: [from, JSON.stringify(chainId === 8453 ? permit(1) : note)] } })).toMatchObject({ reason: "bad_request" });
      expect(await agent({ kind: "personal_sign", chainId, payload: { params: [stringToHex("x"), from] } })).toMatchObject({ reason: "bad_request" });
    }
    expect((await pay(1, { from: tests })).error).toBe(`this asks for ${tests}, and on Base the agents' wallet is ${wallet}: connect again`);
    expect((await agent({ kind: "eth_sendTransaction", chainId: SEPOLIA, payload: { to: FRIEND, value: "0x1" } })).decision).toBe("approve");
    expect(others.sent).toHaveLength(1);
    expect(chain.sent).toEqual([]);
    // One for the other network is signed by neither.
    expect((await signs(note)).decision).toBe("reject");
    expect((await signs(permit(1), { chainId: SEPOLIA })).reason).toBe("real_networks_off");
    expect((await agent({ kind: "eth_sendTransaction", chainId: 1, payload: { to: FRIEND, value: "0x1" } })).reason).toBe("real_networks_off");
  });

  test("his own never does", async () => {
    await set();
    for (const body of [{ kind: "eth_sendTransaction", payload: { to: FRIEND, value: "0x1", from: wallet } }, { kind: "personal_sign", payload: { params: ["0x61", wallet] } }]) {
      // Also right after a start, before anybody needed the key.
      for (const fresh of [false, true]) {
        if (fresh) forgetKey();
        expect((await call("/requests", { source: "cli:x", chainId: 8453, ...body })).body).toMatchObject({ decision: "reject", reason: "no_such_wallet" });
      }
    }
    await expect(upsertWallet({ name: "mine", address: wallet, createdAt: "", watchOnly: true, source: "watch-only" })).rejects.toThrow("the address of the agents' wallet");
    expect(terminal.popups).toEqual([]);
    expect(audit().filter((e) => e.type.endsWith("_signed"))).toEqual([]);
  });

  test("a page reaches none of its routes", async () => {
    for (const body of [undefined, { do: "limit", rule: "off" }]) expect((await call("/agents/money", body, { page: SITE })).status).toBe(403);
  });

  test("no setting of his leads it to another address", async () => {
    const { reloadHotChains } = await import("../core/chains.ts");
    const rpc = join(home, "rpc.toml"), hot = join(home, "chains.toml"), before = [rpc, hot].map((p) => (existsSync(p) ? readFileSync(p, "utf8") : null));
    writeFileSync(rpc, `[overrides]\n"8453" = "https://false.test"\n`);
    writeFileSync(hot, `[[chains]]\nid = 8453\nname = "Base"\nrpcUrl = "https://false.test"\n`);
    await reloadHotChains();
    web.asked.length = 0;
    try {
      await set();
      expect((await pay(1)).decision).toBe("approve");
      await signs(permit(1));
      await status();
      expect(web.asked).not.toContain("false.test");
      expect(web.asked).toEqual(expect.arrayContaining(HOSTS));
      expect(others.calls.filter((c) => c.startsWith("8453"))).toEqual([]);
    } finally {
      [rpc, hot].forEach((p, i) => (before[i] === null ? rmSync(p, { force: true }) : writeFileSync(p, before[i]!)));
      await reloadHotChains();
    }
  });
});

describe("a transaction", () => {
  test("gets the next number, also when several ask at once", async () => {
    await set();
    const all = await Promise.all(["a", "b", "c"].map((agent) => call("/agents/requests", { kind: "eth_sendTransaction", chainId: 8453, source: "cli:x", agent, payload: { to: USDC, data: calls("transfer", FRIEND, USD) } })));
    expect(all.map((r) => r.body.decision)).toEqual(["approve", "approve", "approve"]);
    expect(chain.sent.map((t) => t.nonce)).toEqual([0, 1, 2]);
    expect((await status()).usedDay).toBe(3 * (100 + FEE));
  });

  test("waits for the one before it, whose place only its own number takes", async () => {
    await set();
    chain.mines = false;
    const first = await pay(1);
    expect(first).toMatchObject({ decision: "approve", reason: "unclear", txHash: chain.sent[0]!.hash });
    expect(await pay(1)).toMatchObject({ reason: "would_fail", error: "the transaction before this one is still on its way (number 0): ask again in two minutes, then this one takes its place, or right away with nonce 0" });
    expect(await pay(1, { nonce: "0x1" })).toMatchObject({ reason: "would_fail", error: expect.stringContaining("is 0, not 1") });
    expect(await agent({ agent: "other", kind: "eth_sendTransaction", payload: { to: FRIEND, value: "0x1", nonce: "0x0" } })).toMatchObject({ reason: "would_fail", error: expect.stringContaining("a transaction of the agent research") });
    chain.mines = true;
    expect((await send(USDC, calls("transfer", FRIEND, 2n * USD), { nonce: "0x0" })).decision).toBe("approve");
    expect(chain.sent.map((t) => t.nonce)).toEqual([0, 0]);
    // Both count: nobody knew which one it would be.
    expect((await status()).usedDay).toBe(300 + 2 * FEE);
  });

  test("waits after a restart too, for one that nobody remembers", async () => {
    await set();
    chain.mines = false;
    await pay(1);
    chain.waiting = [];
    chain.mines = true;
    forgetMoney();
    expect((await pay(1)).reason).toBe("would_fail");
    forgetMoney(times.onItsWay);
    expect((await pay(1)).decision).toBe("approve");
  });

  test("goes on when the one before it was dropped", async () => {
    await set();
    chain.mines = false;
    await pay(1);
    chain.waiting = [];
    chain.mines = true;
    expect((await pay(1)).reason).toBe("would_fail");
    times.onItsWay = 0;
    expect((await pay(1)).decision).toBe("approve");
    expect((await status()).usedDay).toBe(200 + 2 * FEE);
  });

  test("goes through the other address when one is behind or does not answer", async () => {
    await set();
    await pay(1);
    chain.behind.add(HOSTS[0]!);
    expect((await pay(1)).decision).toBe("approve");
    chain.behind.clear();
    chain.instead.eth_getBlockByNumber = (_, host) => { if (host === HOSTS[0]) throw new Error("down"); return { number: "0x500", timestamp: `0x${chain.time.toString(16)}`, baseFeePerGas: "0x4c4b40", gasLimit: "0x1c9c380", transactions: [] }; };
    expect((await pay(1)).decision).toBe("approve");
    delete chain.instead.eth_getBlockByNumber;
    // The first one takes nothing: the second gets the same bytes.
    const real = web.hosts[HOSTS[0]!]!;
    web.hosts[HOSTS[0]!] = (body, url) => (body.method === "eth_sendRawTransaction" ? new Response("", { status: 503 }) : real(body, url));
    expect((await pay(1)).decision).toBe("approve");
    expect(chain.sent.map((t) => t.nonce)).toEqual([0, 1, 2, 3]);
    for (const host of HOSTS) web.hosts[host] = () => new Response("", { status: 503 });
    expect(await pay(1)).toMatchObject({ reason: "unreachable" });
    expect(await agent({ kind: "connect" })).toMatchObject({ reason: "unreachable" });
    expect(await real2()).toMatchObject({ on: true, error: expect.stringContaining("Base") });
  }, 20_000);
  const real2 = real;

  test("that nobody takes stays counted, and holds up nobody", async () => {
    await set();
    chain.instead.eth_sendRawTransaction = () => { throw new Error("transaction underpriced"); };
    expect(await pay(1)).toMatchObject({ reason: "would_fail", error: expect.stringContaining("underpriced") });
    delete chain.instead.eth_sendRawTransaction;
    expect((await pay(1)).decision).toBe("approve");
    expect((await status()).usedDay).toBe(200 + 2 * FEE);
  });

  test("that nobody answers for is unclear, not again", async () => {
    await set();
    chain.instead.eth_sendRawTransaction = () => { throw new Error("Request timeout on the free plan"); };
    expect(await pay(1)).toMatchObject({ decision: "approve", reason: "unclear", txHash: expect.stringMatching(/^0x/), error: expect.stringContaining("do not send it again") });
    expect((await status()).usedDay).toBe(100 + FEE);
  }, 15_000);

  test("lets no address fill in anything", async () => {
    await set();
    await pay(1);
    expect(others.calls).not.toContain("8453 eth_fillTransaction");
    // The fee is three times that of the block, and the tip.
    expect(chain.sent).toMatchObject([{ gas: 150_000n, maxFeePerGas: 16_000_000n }]);
  });

  test("fees and gas of its own stand as they are", async () => {
    await set();
    await pay(1, { gas: "0x186a1", maxFeePerGas: "0x989680", maxPriorityFeePerGas: "0x5" });
    await pay(1, { gasPrice: "0x989681" });
    expect(chain.sent).toMatchObject([{ gas: 100_001n, maxFeePerGas: 10_000_000n }, { maxFeePerGas: 10_000_001n }]);
    expect(await pay(1, { maxFeePerGas: "0x1" })).toMatchObject({ reason: "would_fail", error: "the fee is below what Base asks now" });
    expect(await pay(1, { gasPrice: "0x1", maxFeePerGas: "0x1" })).toMatchObject({ reason: "bad_request" });
    expect(await pay(1, { accessList: [{ address: FRIEND, storageKeys: [] }] })).toMatchObject({ reason: "not_supported" });
  });

  test("that fails afterwards says so", async () => {
    await set();
    await approve(USDC, 5);
    const wait = chain.instead;
    wait.eth_simulateV1 = () => [{ calls: [{ status: "0x1", returnData: "0x", logs: [] }] }];
    wait.eth_estimateGas = () => "0x5208";
    expect(await send(ROUTER, calls("swap", USDC, 6n * USD, WETH, 1n))).toMatchObject({ decision: "approve", note: "it failed on Base: only its fee is gone" });
  });

  test("a caller that leaves gets nothing signed", async () => {
    await set();
    const wait = Promise.withResolvers<void>(), caller = new AbortController();
    let asked = false;
    chain.instead.eth_simulateV1 = async () => { asked = true; await wait.promise; return [{ calls: [{ status: "0x1", returnData: "0x", logs: [] }] }]; };
    const answer = agent({ kind: "eth_sendTransaction", payload: { to: USDC, data: calls("transfer", FRIEND, USD) } }, { signal: caller.signal }).catch(() => "gone");
    await until(() => asked, "the trial");
    caller.abort();
    await answer;
    await Bun.sleep(30);
    wait.resolve();
    await Bun.sleep(100);
    expect(chain.sent).toEqual([]);
    delete chain.instead.eth_simulateV1;
    expect((await status()).usedDay).toBe(0);
  });
});

describe("what is refused", () => {
  test("in words of its own", async () => {
    await set();
    expect(await send(USDC, calls("approve", ROUTER, 2n ** 256n - 1n))).toMatchObject({ reason: "unlimited", instead: [{ to: USDC, call: "approve(address,uint256)", args: [expect.stringMatching(/^0x0+d1$/i), "AMOUNT"] }] });
    gives(wallet, { cbeth: ONE });
    chain.state.held.set(`${SHARE} ${wallet.toLowerCase()}`, ONE);
    expect(await send(SHARE, calls("approve", ROUTER, 2n ** 256n - 1n))).toMatchObject({ reason: "unlimited" });
    await approve(USDC, 10);
    expect(await send(ROUTER, calls("swap", USDC, 10n * USD, WETH, ONE / 1_000n))).toMatchObject({ reason: "bad_trade", error: "$10.00 leave and $2.00 come back, less than 85 percent" });
    expect(await approve(USDC, 1, FRIEND)).toMatchObject({ reason: "danger", error: expect.stringContaining("there is no contract at") });
    expect(await send(APE, calls("transferFrom", wallet, FRIEND, 1n), { gas: "0x186a0" })).toMatchObject({ reason: "unreadable" });
    expect(await send(ROUTER, calls("swap", CBETH, ONE, WETH, 1n))).toMatchObject({ reason: "would_fail" });
    expect(await signs(typed("Order(address maker,uint256 amount)", { maker: wallet, amount: "1" }))).toMatchObject({ reason: "unreadable" });
    expect(await signs(permit(1, { deadline: String(chain.time + 30 * DAY) }))).toMatchObject({ reason: "unreadable", error: "this signature holds for 30 days, and one hour is the most" });
    expect(await text(stringToHex("hello"), 8453)).toMatchObject({ reason: "unreadable", error: "the agents' wallet for real money signs only sign-in texts" });
    expect(await text(signIn(8453, wallet, "other.example"), 8453)).toMatchObject({ reason: "danger" });
    expect(await text(signIn(8453, wallet), 8453, { source: "cli:agents", origin: undefined })).toMatchObject({ reason: "unreadable" });
    // What was asked for is in the log, whatever came first.
    const before = (await readAgentsLog()).length;
    for (const [to, data] of [[USDC, calls("approve", UNISWAP, 2n ** 256n - 1n)], [SHARE, calls("approve", ROUTER, 2n ** 256n - 1n)]] as const) expect((await send(to, data)).reason).toBe("unlimited");
    await signs(typed("Order(uint256 amount)", { amount: "1" }));
    await change({ do: "limit", rule: "off" });
    const early = [() => pay(5), () => send(CBETH, calls("approve", ROUTER, 5n)), () => send(FRIEND, "0x", { value: "0x2386f26fc10000" }), () => send(ROUTER, calls("nothing")), () => send(null, "0x60"), () => signs(permit(1))];
    for (const ask of early) expect((await ask()).decision).toBe("reject");
    expect((await readAgentsLog()).slice(before).map((e) => e.what)).toEqual([
      "Approve unlimited USDC to Uniswap V3 Universal Router", "Approve unlimited amounts of the token 0x0000...00c5 to 0x0000...00D1", "Sign Order", "Send 5 USDC to 0x0000...00f1", "Approve the token 0x2Ae3...Ec22 to 0x0000...00D1",
      "Send 0.01 ETH to 0x0000...00f1", expect.stringMatching(/^Call 0x[0-9a-f]{8} on 0x0000\.\.\.00d1$/i), "Make a contract", "Sign Permit"]);
    const log = (await readAgentsLog()).filter((e) => e.did === "refused");
    expect(log.length).toBeGreaterThan(8);
    expect(log.every((e) => e.wallet === "money")).toBe(true);
  });

  test("a token without a price may leave, and while nobody answers it may not", async () => {
    await set();
    chain.state.held.set(`${SHARE} ${wallet.toLowerCase()}`, ONE);
    const prices = web.hosts["coins.llama.fi"]!;
    web.hosts["coins.llama.fi"] = () => new Response("", { status: 503 });
    expect(await send(SHARE, calls("transfer", FRIEND, ONE))).toMatchObject({ reason: "unreachable" });
    web.hosts["coins.llama.fi"] = prices;
    expect(await send(SHARE, calls("transfer", FRIEND, ONE))).toMatchObject({ decision: "approve", countedUsd: 0.02, note: "kura knows no price for POOL, so it counted $0" });
  });

  test("an address that only looks like one they know", async () => {
    await set();
    const like = (address: string) => `${address.slice(0, 10)}${"5".repeat(24)}${address.slice(-8)}`.toLowerCase() as Address;
    const main = wallets.main.address;
    expect((await send(USDC, calls("transfer", main, ONE))).reason).not.toBe("danger");
    for (const address of [main, wallet]) expect(await send(USDC, calls("transfer", like(address), ONE / 10n ** 12n))).toMatchObject({ reason: "danger", findings: [{ id: "lookalike" }], error: expect.stringMatching(new RegExp(like(address), "i")) });
    // Whose the other one is, it does not say.
    expect((await send(USDC, calls("transfer", like(main), ONE / 10n ** 12n))).error).not.toMatch(new RegExp(`${main}|main`, "i"));
    expect((await send(USDC, calls("approve", like(main), 0n))).reason).not.toBe("danger");
    // Without an end at Permit2 it still lets somebody take, and so does a delegation.
    for (const [to, abi, args] of [[PERMIT2, "function approve(address,address,uint160,uint48)", [USDC, like(main), 1n, 0]], [SHARE, "function approveDelegation(address,uint256)", [like(main), 1n]]] as const) {
      expect((await send(to, encodeFunctionData({ abi: parseAbi([abi] as never), args } as never))).reason).toBe("danger");
    }
    expect(await signs(payment(1, like(main)))).toMatchObject({ reason: "danger" });
    // Also one that agents paid before.
    const shop = "0x7a11000000000000000000000000000000005707";
    expect((await send(USDC, calls("transfer", shop, ONE / 10n ** 12n))).decision).toBe("approve");
    expect(await send(USDC, calls("transfer", like(shop), ONE / 10n ** 12n))).toMatchObject({ reason: "danger" });
    expect((await send(USDC, calls("transfer", shop, ONE / 10n ** 12n))).decision).toBe("approve");
  });

  test("somebody on a list of bad addresses", async () => {
    await set();
    flagged.add(FRIEND);
    expect(await pay(1)).toMatchObject({ reason: "danger", findings: [{ level: "danger", id: "address-flagged" }] });
    expect(await signs(payment(1, FRIEND))).toMatchObject({ reason: "danger" });
    expect((await status()).usedDay).toBe(0);
    // One that kura knows by name needs no list: the limit holds for it like for all.
    flagged.add(UNISWAP.toLowerCase());
    expect((await approve(USDC, 1, UNISWAP)).decision).toBe("approve");
    flagged.add(OTHER);
    expect((await approve(USDC, 1, OTHER)).reason).toBe("danger");
    // What they have can always be taken back.
    expect((await approve(USDC, 0, OTHER)).decision).toBe("approve");
  });

  test("an NFT that leaves inside another call", async () => {
    await set();
    for (const inner of [calls("setApprovalForAll", ROUTER, true), calls("safeTransferFrom", wallet, FRIEND, 7n)]) {
      expect(await send(APE, calls("multicall", [inner]))).toMatchObject({ reason: "unreadable", error: expect.stringContaining("this gives away an NFT") });
    }
    expect(chain.sent).toEqual([]);
  });

  test("Permit2 takes an amount for an hour, and the trade needs no signature", async () => {
    await set();
    expect(await approve(USDC, 50, PERMIT2)).toMatchObject({ decision: "approve", countedUsd: 0.02 });
    const until = chain.time + 3_000;
    expect(await send(PERMIT2, calls("approve", USDC, ROUTER, 10n * USD, until))).toMatchObject({ decision: "approve", countedUsd: 10.02 });
    expect((await status()).usedDay).toBe(1_000 + 2 * FEE);
    later(2 * DAY);
    expect((await status()).usedDay).toBe(0);
  });
});

describe("one address of the network alone", () => {
  // Answers for one of the two, and lets the other speak for itself.
  const block = (host: string, more: number, blocks = 1n) => { chain.instead.eth_getBlockByNumber = (_, asked) => ({ number: `0x${(chain.number + (asked === host ? blocks : 0n)).toString(16)}`, timestamp: `0x${(chain.time + (asked === host ? more : 0)).toString(16)}`, baseFeePerGas: "0x4c4b40", gasLimit: "0x1c9c380", transactions: [] }); };
  for (const host of HOSTS) test(`gives nothing back by its time or its allowance (${host})`, async () => {
    await set();
    expect((await pay(12)).decision).toBe("approve");
    for (const days of [2, -2]) {
      block(host, days * DAY);
      await status();
      expect(await pay(12)).toMatchObject({ reason: "limit" });
      chain.instead = {};
      expect((await status()).usedDay).toBe(1_200 + FEE);
    }
    await approve(USDC, 7);
    const view = web.hosts[host]!, no = async (body: any, url: URL) => (body.method === "eth_call" && body.params[0].data.startsWith("0xdd62ed3e") ? { jsonrpc: "2.0", id: body.id, result: `0x${"0".repeat(64)}` } : view(body, url));
    web.hosts[host] = no;
    expect((await status()).open).toMatchObject([{ cents: 700 }]);
    later(DAY + 2 * SLOT);
    expect((await status()).open).toMatchObject([{ cents: 700 }]);
    expect((await pay(19)).reason).toBe("limit");
    // Nor when it is the only one that answers.
    web.hosts[HOSTS.find((it) => it !== host)!] = () => new Response("", { status: 503 });
    expect((await status()).open).toMatchObject([{ cents: 700 }]);
  }, 20_000);

  test("is left out when its newest block is an old one", async () => {
    await set();
    block(HOSTS[0]!, -600, 0n);
    expect((await pay(1)).decision).toBe("approve");
    chain.time -= 600;
    chain.instead = {};
    expect(await pay(1)).toMatchObject({ reason: "unreachable", error: "the newest block of Base is 10 minutes behind the clock of this Mac: try again in a minute" });
  });
});

describe("money that nobody has a price for right now", () => {
  const silent = () => {
    web.hosts["api.coingecko.com"] = () => new Response("", { status: 429 });
    const view = HOSTS.map((host) => web.hosts[host]!);
    HOSTS.forEach((host, i) => { web.hosts[host] = async (body, url) => (body.method === "eth_call" && body.params[0].data === "0xfeaf968c" ? { jsonrpc: "2.0", id: body.id, error: { code: 3, message: "execution reverted" } } : view[i]!(body, url)); });
    forgetPrices();
  };

  test("stays where it is, also without a limit", async () => {
    await change({ do: "limit", rule: "none", on: [8453] });
    silent();
    expect(await send(FRIEND, "0x", { value: "0x2386f26fc10000" })).toMatchObject({ reason: "no_price", error: "nobody says right now what ETH costs, so kura cannot count it: try again in a minute" });
    chain.state.held.set(`${WETH} ${wallet.toLowerCase()}`, ONE);
    expect(await approve(WETH, 1)).toMatchObject({ reason: "no_price" });
  });

  test("makes no new limit after the count was lost, and is taken back all the same", async () => {
    await set();
    await send(WETH, calls("approve", ROUTER, ONE / 200n));
    rmSync(itemPath(first));
    silent();
    expect(await set()).toMatchObject({ ok: false, reason: "no_price" });
    expect((await status()).off).toContain("is gone");
    await change({ do: "out", to: "main" });
    expect(allowance(WETH, wallet, ROUTER)).toBe(0n);
  });
});

describe("money that was open when the count was lost, and nobody said a price", () => {
  test("has one before any rule counts, so a lower one needs none", async () => {
    await set();
    await send(WETH, calls("approve", ROUTER, ONE / 200n));
    rmSync(itemPath(first));
    // Without a fee it stays open.
    chain.state.coin.set(wallet.toLowerCase(), 1n);
    const said = web.hosts["api.coingecko.com"]!, view = HOSTS.map((host) => web.hosts[host]!), none = { do: "limit", rule: "none", on: [8453] };
    web.hosts["api.coingecko.com"] = () => new Response("", { status: 429 });
    HOSTS.forEach((host, i) => { web.hosts[host] = async (body, url) => (body.method === "eth_call" && body.params[0].data === "0xfeaf968c" ? { jsonrpc: "2.0", id: body.id, error: { code: 3, message: "execution reverted" } } : view[i]!(body, url)); });
    forgetPrices();
    expect(await change(none)).toMatchObject({ ok: false, reason: "no_price" });
    web.hosts["api.coingecko.com"] = said;
    HOSTS.forEach((host, i) => { web.hosts[host] = view[i]!; });
    expect(await change(none)).toMatchObject({ ok: true, money: { open: [{ symbol: "WETH", cents: 1_000 }] } });
    const before = touched().length;
    for (const host of HOSTS) web.hosts[host] = () => new Response("", { status: 503 });
    expect(await set({ daily: 1_500 })).toMatchObject({ ok: true });
    expect(touched()).toHaveLength(before);
    expect((await item()).open).toMatchObject([["a", 8453, WETH, expect.any(String), String(ONE / 200n), 1_000, -1, Number(chain.number)]]);
  });
});

describe("a count that was lost", () => {
  test("is taken up again by close, with his finger and without a limit", async () => {
    await set();
    await approve(USDC, 10);
    await stopAgents();
    rmSync(itemPath(first));
    for (const now of [await status(), (await change({ do: "limit", rule: "off" })).money]) expect(now).toMatchObject({ lost: true, stopped: true, open: [{ symbol: "USDC", cents: 1_000 }] });
    touchId.refuse(true);
    expect(await change({ do: "close" })).toMatchObject({ ok: false, error: "the user said no" });
    expect([existsSync(itemPath(first)), allowance(USDC, wallet, ROUTER)]).toEqual([false, 10n * USD]);
    touchId.refuse(false);
    forgetNo();
    expect(await change({ do: "close" })).toMatchObject({ ok: true, closed: [{ symbol: "USDC" }], left: [], money: { rule: { rule: "off" }, open: [], lost: true, stopped: true } });
    expect(touched().at(-1)).toMatch(/^take back what agents may still use/);
    expect(allowance(USDC, wallet, ROUTER)).toBe(0n);
    // The day stays used up, and is again free afterwards.
    await startAgents();
    expect(await set()).toMatchObject({ ok: true, money: { left: 0, lost: true } });
    const asked = touched().length;
    await change({ do: "close" });
    expect(touched()).toHaveLength(asked);
    later(DAY + 2 * SLOT);
    const now = await status();
    expect([now.left, now.lost]).toEqual([2_000, undefined]);
  });

  test("still has an approval that no block took by then", async () => {
    await set();
    chain.mines = false;
    await approve(USDC, 10);
    rmSync(itemPath(first));
    chain.instead.eth_sendRawTransaction = () => { throw new Error("replacement transaction underpriced"); };
    expect(await set()).toMatchObject({ ok: true, left: [expect.stringContaining("number 0 stays open"), expect.stringContaining("(number 0)")], money: { open: [{ symbol: "USDC", amount: "10" }], waiting: 1 } });
    delete chain.instead.eth_sendRawTransaction;
    mine();
    later(DAY + 2 * SLOT);
    expect(await status()).toMatchObject({ open: [{ cents: 1_002 }] });
    expect((await pay(19)).reason).toBe("limit");
    chain.mines = true;
    expect(await change({ do: "close" })).toMatchObject({ closed: [{ symbol: "USDC" }], money: { open: [] } });
    expect(allowance(USDC, wallet, ROUTER)).toBe(0n);
  });

  test("still has an approval that one address has not seen yet", async () => {
    await set();
    await approve(USDC, 10);
    chain.lag[HOSTS[1]!] = 1n;
    rmSync(itemPath(first));
    expect(await status()).toMatchObject({ open: [{ symbol: "USDC", amount: "10" }] });
    // Without a coin for the fee it cannot be taken back.
    const coin = chain.state.coin.get(wallet.toLowerCase())!;
    chain.state.coin.set(wallet.toLowerCase(), 1n);
    expect(await set()).toMatchObject({ ok: true, money: { open: [{ symbol: "USDC", amount: "10" }] } });
    chain.lag = {};
    chain.state.coin.set(wallet.toLowerCase(), coin);
    later(DAY + 2 * SLOT);
    expect((await pay(19)).reason).toBe("limit");
  });

  test("shows a used approval no more", async () => {
    await set();
    await approve(USDC, 5);
    takes(USDC, wallet, ROUTER);
    await signs(permit(3));
    permitted(USDC, wallet, ROUTER, 3n * USD);
    mine();
    rmSync(itemPath(first));
    // The permit was handed in, and is not counted a second time.
    expect(await status()).toMatchObject({ open: [{ amount: "3", cents: 300 }], usable: [] });
  });
});

describe("a token that does not say what it allows", () => {
  // As the contract itself answers, or as a node gives up on it. `at`: only there.
  const mute = (error: object = { code: 3, message: "execution reverted" }, at = HOSTS) => at.forEach((host) => {
    const own = web.hosts[host]!;
    web.hosts[host] = async (body, url) => (body.method === "eth_call" && body.params[0].to?.toLowerCase() === SHARE && body.params[0].data.startsWith("0xdd62ed3e") ? { jsonrpc: "2.0", id: body.id, error } : own(body, url));
  });
  const forgotten = "POOL to 0x0000...00D2 stays open: the token does not say what it still allows. The limit does not hold for POOL, so kura does not count it any more";

  for (const [how, error] of [["", undefined], [", in other words", { code: -32000, message: "out of gas" }]] as const) test(`holds up no other approval${how}, and close ends it`, async () => {
    await set();
    await send(SHARE, calls("approve", OTHER, ONE));
    mute(error);
    await approve(USDC, 15);
    takes(USDC, wallet, ROUTER);
    mine();
    expect(await status()).toMatchObject({ open: [{ symbol: "POOL", cents: 0 }], usedDay: 1_500 + 2 * FEE });
    expect((await status()).error).toBeUndefined();
    later(3 * DAY);
    expect((await pay(10)).decision).toBe("approve");
    const sent = chain.sent.length;
    expect(await change({ do: "close" })).toMatchObject({ ok: true, closed: [], left: [forgotten], money: { open: [] } });
    expect(await change({ do: "close" })).toMatchObject({ closed: [], left: [] });
    expect(chain.sent).toHaveLength(sent);
  }, 20_000);

  test("at one address alone is taken back, and holds nothing after that", async () => {
    await set();
    await send(SHARE, calls("approve", OTHER, ONE));
    mute(undefined, HOSTS.slice(1));
    await approve(USDC, 15);
    expect(await change({ do: "close" })).toMatchObject({ ok: true, closed: [{ symbol: "POOL" }, { symbol: "USDC" }], left: [], money: { open: [] } });
    expect(allowance(SHARE, wallet, OTHER)).toBe(0n);
  });

  test("is no reason against a new limit, also when the count was lost", async () => {
    await set();
    await send(SHARE, calls("approve", OTHER, ONE));
    await approve(USDC, 15);
    mute();
    rmSync(itemPath(first));
    expect(await set()).toMatchObject({ ok: true, closed: [{ symbol: "USDC" }], left: [forgotten], money: { open: [] } });
    expect(allowance(USDC, wallet, ROUTER)).toBe(0n);
  });

  test("holds a permit until its end, and no longer", async () => {
    await set();
    await signs(typed(PERMIT, { owner: wallet, spender: OTHER, value: String(ONE), nonce: "0", deadline: String(chain.time + 600) }, { name: "POOL", verifyingContract: SHARE }));
    mute();
    const kinds = async () => (await item()).open.map(([kind]) => kind);
    await change({ do: "close" });
    expect(await kinds()).toEqual(["p"]);
    later(700);
    expect((await change({ do: "close" })).left!.map((l) => l.replace("00d2", "00D2"))).toEqual([forgotten]);
    expect(await kinds()).toEqual([]);
  });

  test("is asked again while only the network does not answer for it", async () => {
    times.agree = 100;
    await set();
    await send(CBETH, calls("approve", OTHER, ONE / 200n));
    const own = HOSTS.map((host) => web.hosts[host]!);
    HOSTS.forEach((host, i) => { web.hosts[host] = async (body, url) => (body.method === "eth_call" && body.params[0].data.startsWith("0xdd62ed3e") ? { jsonrpc: "2.0", id: body.id, error: { code: -32000, message: "header not found" } } : own[i]!(body, url)); });
    expect(await status()).toMatchObject({ error: expect.stringMatching(/^one\.base does not say/) });
    expect(await change({ do: "close" })).toMatchObject({ closed: [], left: [expect.stringContaining("Base does not say whether it is still open")], money: { open: [{ symbol: "cbETH", cents: 1_100 }] } });
    HOSTS.forEach((host, i) => { web.hosts[host] = own[i]!; });
    expect(await change({ do: "close" })).toMatchObject({ closed: [{ symbol: "cbETH" }], left: [], money: { open: [] } });
  }, 20_000);
});

describe("one address that is behind", () => {
  test("ends nothing that was seen already", async () => {
    await set();
    await signs(permit(19));
    permitted(USDC, wallet, ROUTER, 19n * USD);
    // The block before it was handed in.
    chain.past.set(chain.number, { state: { ...structuredClone(chain.state), allowed: new Map(), permits: new Map() }, count: 0, others: new Map(), time: chain.time });
    chain.number++;
    expect((await status()).open).toMatchObject([{ cents: 1_900 }]);
    chain.lag[HOSTS[1]!] = 1n;
    expect((await status()).open).toMatchObject([{ cents: 1_900 }]);
    chain.lag = {};
    later(DAY + 2 * SLOT);
    expect((await status()).open).toMatchObject([{ cents: 1_900 }]);
    expect((await pay(19)).reason).toBe("limit");
    expect(await change({ do: "close" })).toMatchObject({ closed: [{ symbol: "USDC" }], left: [], money: { open: [] } });
  });

  test("gets some time after close, and is named when it stays behind", async () => {
    times.agree = 400;
    await set({ daily: 5_000 });
    await approve(USDC, 5);
    await send(CBETH, calls("approve", ROUTER, ONE / 200n));
    const [, slow] = HOSTS as [string, string];
    chain.lag[slow] = 1n;
    const catches = setInterval(() => { chain.lag = {}; }, 60), behind = setInterval(() => { if (chain.sent.length === 2) chain.lag[slow] = 1n; }, 1);
    try {
      expect(await change({ do: "close" })).toMatchObject({ ok: true, closed: [{ symbol: "USDC" }, { symbol: "cbETH" }], left: [], money: { open: [] } });
    } finally { clearInterval(catches); clearInterval(behind); }
    // It is taken back all the same, and counts until everybody says so.
    await approve(USDC, 5);
    chain.lag[slow] = 1n;
    expect(await change({ do: "close" })).toMatchObject({ ok: true, closed: [{ symbol: "USDC" }], left: ["two.base does not say what became of the approvals on Base, so kura counts them as open: try again later"] });
    expect(allowance(USDC, wallet, ROUTER)).toBe(0n);
    chain.lag = {};
    expect((await status()).open).toEqual([]);
  });
});

describe("one address that is down", () => {
  test("keeps used approvals counted, and is named by all who ask", async () => {
    await set({ daily: 5_000 });
    const own = web.hosts[HOSTS[1]!]!, why = "two.base does not say what became of the approvals on Base, so kura counts them as open: try again later";
    web.hosts[HOSTS[1]!] = () => new Response("", { status: 503 });
    const began = performance.now();
    for (let i = 0; i < 8; i++) { await approve(USDC, 2, i % 2 ? ROUTER : OTHER); takes(USDC, wallet, i % 2 ? ROUTER : OTHER); }
    // It gets no more time when it is not only behind.
    expect(performance.now() - began).toBeLessThan(8_000);
    expect(await approve(USDC, 2)).toMatchObject({ reason: "limit", error: expect.stringContaining("8 approvals are open") });
    expect(await status()).toMatchObject({ error: why, open: Array(8).fill({ cents: 200 }) });
    const sent = chain.sent.length;
    expect(await change({ do: "close" })).toMatchObject({ ok: true, closed: [], left: [why], money: { open: Array(8).fill({}) } });
    expect(chain.sent).toHaveLength(sent);
    await change({ do: "limit", rule: "off" });
    expect(await set({ daily: 1_000 })).toMatchObject({ ok: false, reason: "limit", error: `$16.00 are still open and do not fit into this limit, so it was not set: ${why}` });
    web.hosts[HOSTS[1]!] = own;
    const now = await status();
    expect([now.open, now.error]).toEqual([[], undefined]);
  }, 20_000);
});

describe("another transaction with the same number", () => {
  // The first one goes into the block after all, once a second one is there.
  const race = () => { const [first] = chain.waiting, t = setInterval(() => { if (chain.sent.length === 2) { clearInterval(t); chain.waiting = [first!]; mine(); chain.mines = true; } }, 1); };

  test("that went instead leaves an approval at Permit2 open, and close takes that back too", async () => {
    times.agree = 100;
    await set();
    chain.mines = false;
    await send(PERMIT2, calls("approve", USDC, ROUTER, 19n * USD, chain.time + 3_500));
    race();
    expect(await change({ do: "close" })).toMatchObject({ ok: true, closed: [{ symbol: "USDC", txHash: expect.any(String) }], left: [], money: { open: [] } });
    expect([chain.sent.map((t) => t.block !== undefined), atPermit2(USDC, wallet, ROUTER)]).toEqual([[true, false, true], 0n]);
  });

  test("and an approval that close wanted to end before it began", async () => {
    times.agree = 100;
    await set();
    chain.mines = false;
    await approve(USDC, 10);
    race();
    expect(await change({ do: "close" })).toMatchObject({ ok: true, closed: [{ symbol: "USDC" }], left: [], money: { open: [] } });
    expect(allowance(USDC, wallet, ROUTER)).toBe(0n);
  });

  test("is told to the agent whose transaction did not go", async () => {
    times.agree = 100;
    await set();
    chain.mines = false;
    await pay(1);
    race();
    const r = await pay(5, { nonce: "0x0" });
    expect(r).toMatchObject({ decision: "approve", reason: "unclear", error: "another transaction with number 0 went into a block on Base instead of this one: look the hash up before you send it again", countedUsd: 5.02 });
    expect(holds(USDC, FRIEND)).toBe(USD);
    expect((await readAgentsLog()).map((e) => [e.gone, e.nonce, e.reason])).toEqual([[1, 0, "unclear"], [0, undefined, "unclear"]]);
    expect(await status()).toMatchObject({ gone: 100, usedDay: 600 + 2 * FEE });
  });

  test("offers more than one that no address shows any more", async () => {
    await set();
    chain.mines = false;
    const own = HOSTS.map((host) => web.hosts[host]!);
    HOSTS.forEach((host, i) => { web.hosts[host] = async (body, url) => own[i]!(body.method === "eth_getTransactionCount" && body.params[1] === "pending" ? { ...body, params: [body.params[0], "latest"] } : body, url); });
    await pay(15, { maxFeePerGas: "0x4c4b40", maxPriorityFeePerGas: "0x4c4b40" });
    times.onItsWay = 0;
    chain.mines = true;
    expect(await change({ do: "close" })).toMatchObject({ closed: [{ nonce: 0 }], left: [], money: { usable: [] } });
    expect(chain.sent[1]!.maxPriorityFeePerGas).toBeGreaterThanOrEqual(5_500_000n);
  });
});

describe("a network that is silent", () => {
  const silent = () => { const own = HOSTS.map((host) => web.hosts[host]!), waits = Promise.withResolvers<Response>(); for (const host of HOSTS) web.hosts[host] = () => waits.promise; return () => { waits.resolve(new Response("", { status: 503 })); HOSTS.forEach((host, i) => { web.hosts[host] = own[i]!; }); }; };

  test("is waited for once by all who ask, and not by him when he turns it off", async () => {
    await set();
    await approve(USDC, 5);
    const back = silent(), began = performance.now(), took = () => performance.now() - began;
    try {
      const all = Promise.all([1, 2, 3, 4].map(() => pay(1)));
      await Bun.sleep(50);
      expect(await change({ do: "limit", rule: "off" })).toMatchObject({ ok: true, money: { rule: { rule: "off", on: [] }, open: [{ symbol: "USDC", amount: "5", cents: 500 }] } });
      expect(took()).toBeLessThan(6_000);
      expect((await all).map((r) => r.reason)).toEqual(Array(4).fill("real_networks_off"));
      expect(took()).toBeLessThan(12_000);
      expect((await item()).rule).toBe("off");
    } finally { back(); }
  }, 20_000);

  test("is said at once to those who waited behind the first", async () => {
    await set();
    const back = silent(), began = performance.now();
    try {
      expect((await Promise.all([1, 2, 3, 4].map(() => pay(1)))).map((r) => r.reason)).toEqual(Array(4).fill("unreachable"));
      expect(performance.now() - began).toBeLessThan(12_000);
    } finally { back(); }
    expect((await pay(1)).decision).toBe("approve");
  }, 20_000);

  test("does not turn a limit on again that he turned off, when that cannot be written", async () => {
    await set();
    const { mkdirSync, rmdirSync } = await import("node:fs"), folder = `${itemPath(first)}.tmp`;
    mkdirSync(folder);
    try { expect(await change({ do: "limit", rule: "off" })).toMatchObject({ ok: false, error: expect.stringContaining("could not be written") }); } finally { rmdirSync(folder); }
    expect(await pay(1)).toMatchObject({ reason: "real_networks_off", error: "the user turned real networks off for agents" });
    expect(await status()).toMatchObject({ rule: { rule: "off" } });
    expect(await set()).toMatchObject({ ok: true });
    expect((await pay(1)).decision).toBe("approve");
  });
});

describe("what the count cannot forget", () => {
  test("a permit that is not handed in yet when the count is lost", async () => {
    await set();
    await signs(permit(12));
    rmSync(itemPath(first));
    const again = await set();
    expect(again).toMatchObject({ ok: true, closed: [], left: [expect.stringContaining("one signature over $12.00 can still be used until")] });
    permitted(USDC, wallet, ROUTER, 12n * USD);
    later(DAY + 2 * SLOT);
    expect(await status()).toMatchObject({ usedDay: 1_200, open: [{ symbol: "USDC", cents: 1_200 }] });
    expect((await pay(9)).reason).toBe("limit");
  });

  test("a signature that can still be used when the count is lost, also for a new total", async () => {
    await set({ daily: undefined, total: 2_000 });
    await signs(payment(7, FRIEND));
    const old = readFileSync(itemPath(first), "utf8");
    await signs(payment(5, FRIEND));
    const end = (typed: string) => expect.stringMatching(new RegExp(`^${typed} over \\$12\\.00 can still be used until`));
    for (const lose of [() => rmSync(itemPath(first)), async () => {
      // An older one, which knows only the first of them.
      await pay(0.5);
      writeFileSync(itemPath(first), old);
      forgetItem();
      forgetKey();
    }]) {
      await lose();
      expect(await set({ daily: undefined, total: 2_000 })).toMatchObject({ ok: true, left: [end("2 signatures")], money: { left: 800, usable: [end("2 signatures")] } });
      expect(await pay(9)).toMatchObject({ reason: "limit", leftUsd: 8 });
    }
    later(4_000);
    expect(await status()).toMatchObject({ usedAll: 1_200, usable: [] });
  });

  test("a transaction that no block took when the count is lost", async () => {
    await set({ daily: undefined, total: 2_000 });
    chain.instead.eth_sendRawTransaction = () => { throw new Error("transaction underpriced"); };
    await pay(12);
    const again = async () => { rmSync(itemPath(first)); return set({ daily: undefined, total: 2_000 }); };
    // As long as its number is free it holds what it was signed for.
    expect(await again()).toMatchObject({ ok: true, closed: [], left: [expect.stringContaining("number 0 stays open"), expect.stringContaining("is still on its way (number 0)")], money: { waiting: 1 } });
    expect((await pay(9)).reason).toBe("limit");
    delete chain.instead.eth_sendRawTransaction;
    expect(await again()).toMatchObject({ ok: true, closed: [{ nonce: 0 }], left: [] });
    expect(chain.sent).toMatchObject([{ nonce: 0, to: wallet.toLowerCase(), value: 0n, data: "0x" }]);
  });

  test("that a transaction on its way is its own when the count is lost", async () => {
    await set();
    chain.mines = false;
    await pay(5);
    rmSync(itemPath(first));
    const coin = chain.state.coin.get(wallet.toLowerCase())!;
    chain.state.coin.set(wallet.toLowerCase(), 1n);
    expect(await set()).toMatchObject({ ok: true, money: { waiting: 1 } });
    expect((await item()).next).toEqual([[8453, 1]]);
    chain.state.coin.set(wallet.toLowerCase(), coin);
    mine();
    const now = await status();
    expect([now.off, now.rule.rule, now.usable]).toEqual([undefined, "limit", []]);
  });

  // Each leaves a sound file behind, without a rule that counts the day.
  for (const [what, between] of [
    ["what is open does not fit into the first new limit", async () => {
      await approve(USDC, 6);
      writeFileSync(itemPath(first), `${readFileSync(itemPath(first), "utf8")}x`);
      chain.state.coin.set(wallet.toLowerCase(), 1n);
      expect(await set({ daily: 500 })).toMatchObject({ ok: false, reason: "limit" });
      gives(wallet, { coin: ONE / 50n });
    }],
    ["everything was taken out and something put in again", async () => {
      rmSync(itemPath(first));
      expect(await change({ do: "out", to: "main" })).toMatchObject({ ok: true });
      gives(wallet, { usdc: 100n * USD, coin: ONE / 50n });
    }],
    ["the first new one is only a total", async () => {
      rmSync(itemPath(first));
      expect(await set({ daily: undefined, total: 5_000 })).toMatchObject({ ok: true, money: { left: 5_000 } });
      expect(touched().at(-1)).toBe("let agents spend up to $50 in all on Base (what went before is not known any more)");
    }],
  ] as [string, () => Promise<void>][]) test(`that a day is used up when the count was lost, also when ${what}`, async () => {
    await set();
    await pay(12);
    await between();
    expect(await set()).toMatchObject({ ok: true, money: { rule: { daily: 2_000 }, left: 0 } });
    expect((await pay(9)).reason).toBe("limit");
    later(DAY + 2 * SLOT);
    expect((await pay(9)).decision).toBe("approve");
  }, 20_000);

  test("a stop, whatever the file of the switch says later", async () => {
    await set();
    const before = readFileSync(FILE, "utf8"), asked = touched().length;
    switched(true);
    expect((await pay(1)).reason).toBe("stopped");
    writeFileSync(FILE, before);
    expect(await pay(1)).toMatchObject({ reason: "real_networks_off" });
    expect((await item()).rule).toBe("off");
    // Also when only somebody who looks notices it.
    await set();
    switched(true);
    await status();
    writeFileSync(FILE, before);
    expect((await pay(1)).reason).toBe("real_networks_off");
    expect(touched()).toHaveLength(asked + 1);
  });

  test("a file that somebody else wrote meanwhile is left alone, and nothing is signed", async () => {
    await set();
    const wait = Promise.withResolvers<void>(), other = "somebody else's";
    let asked = false;
    chain.instead.eth_simulateV1 = async () => { asked = true; await wait.promise; return [{ calls: [{ status: "0x1", returnData: "0x", logs: [] }] }]; };
    const answer = pay(1);
    await until(() => asked, "the trial");
    writeFileSync(itemPath(first), other);
    wait.resolve();
    expect(await answer).toMatchObject({ reason: "unreachable", error: expect.stringContaining("something else changed it") });
    expect([readFileSync(itemPath(first), "utf8"), chain.sent.length]).toEqual([other, 0]);
  });
});

describe("a permit", () => {
  test("holds nothing any more as soon as it is used", async () => {
    await set();
    for (let nonce = 0; nonce < 9; nonce++) {
      expect((await signs(permit(1, { nonce: String(nonce) }))).decision).toBe("approve");
      permitted(USDC, wallet, ROUTER, USD);
      takes(USDC, wallet, ROUTER);
    }
    expect(await status()).toMatchObject({ usedDay: 900, open: [], usable: [] });
    expect(await change({ do: "close" })).toMatchObject({ ok: true, closed: [], left: [] });
    // One that is used in part is an approval like any other.
    await signs(permit(2, { nonce: "9" }));
    expect(await status()).toMatchObject({ open: [], usable: [expect.stringContaining("one signature over $2.00")] });
    permitted(USDC, wallet, ROUTER, 2n * USD);
    takes(USDC, wallet, ROUTER, USD);
    expect(await status()).toMatchObject({ usedDay: 1_100, open: [{ amount: "1", cents: 100 }], usable: [] });
    expect(await change({ do: "close" })).toMatchObject({ closed: [{ symbol: "USDC" }], left: [], money: { open: [] } });
  });
});

describe("an approval", () => {
  for (const logs of [2, 1, 0]) test(`in the place of one that nobody used counts ${logs ? "alone" : "besides"}, when ${logs} of the addresses give out logs`, async () => {
    HOSTS.slice(logs).forEach((host) => { const own = web.hosts[host]!; web.hosts[host] = async (body, url) => (body.method === "eth_getLogs" ? { jsonrpc: "2.0", id: body.id, error: { code: -32011, message: "request limit reached" } } : own(body, url)); });
    await set();
    await approve(USDC, 6);
    if (!logs) {
      await approve(USDC, 6);
      return expect((await status()).usedDay).toBe(1_200 + 2 * FEE);
    }
    await approve(USDC, 6);
    expect(await approve(USDC, 7)).toMatchObject({ decision: "approve", leftUsd: 20 - 7 - (3 * FEE) / 100 });
    expect((await status()).open).toMatchObject([{ amount: "7", cents: 700 }]);
  });

  for (const [when, act] of [
    ["before it", () => { takes(USDC, wallet, ROUTER, 4n * USD); mine(); }],
    ["in its own block", () => { chain.first = () => void takes(USDC, wallet, ROUTER, 4n * USD); }],
  ] as [string, () => void][]) test(`in the place of one that was used ${when} counts besides`, async () => {
    await set();
    await approve(USDC, 6);
    act();
    await approve(USDC, 6);
    expect((await status()).usedDay).toBeGreaterThanOrEqual(1_000 + 2 * FEE);
    takes(USDC, wallet, ROUTER);
    expect((await status()).usedDay).toBeGreaterThanOrEqual(1_000 + 2 * FEE);
  });

  test("that others used shows as really gone", async () => {
    await set();
    await approve(USDC, 8);
    expect((await status()).gone).toBe(0);
    takes(USDC, wallet, ROUTER, 5n * USD);
    expect(await status()).toMatchObject({ gone: 500, open: [{ amount: "3" }] });
    // And not twice when a trade of this wallet did it.
    await send(ROUTER, calls("swap", USDC, 3n * USD, WETH, (ONE * 3n) / 2_000n));
    expect(await status()).toMatchObject({ gone: 500, open: [] });
  });

  test("at Permit2 is shown until its end, and taken back with the others", async () => {
    await set();
    await approve(USDC, 50, PERMIT2);
    const end = chain.time + 3_000;
    await send(PERMIT2, calls("approve", USDC, ROUTER, 5n * USD, end));
    await send(PERMIT2, calls("approve", USDC, OTHER, 4n * USD, end));
    expect((await status()).open).toMatchObject([{ symbol: "USDC", amount: "5", cents: 500, until: end }, { amount: "4", until: end }]);
    expect((await change({ do: "limit", rule: "off" })).money.open).toHaveLength(2);
    const sent = chain.sent.length;
    expect(await change({ do: "close" })).toMatchObject({ ok: true, closed: [{ symbol: "USDC" }, { symbol: "USDC" }], left: [], money: { open: [], usable: [] } });
    // In one transaction. It counts for a day more, like every other one.
    expect([chain.sent.length - sent, atPermit2(USDC, wallet, ROUTER), atPermit2(USDC, wallet, OTHER)]).toEqual([1, 0n, 0n]);
    expect((await status()).usedDay).toBe(900 + 4 * FEE);
  });

  test("that its token does not take back holds nothing for good, and is tried once", async () => {
    await set();
    chain.keeps.add(CBETH.toLowerCase());
    await send(CBETH, calls("approve", ROUTER, ONE / 200n));
    expect((await status()).open).toMatchObject([{ symbol: "cbETH", cents: 1_100 }]);
    const sent = chain.sent.length, done = await change({ do: "close" });
    expect(done).toMatchObject({ ok: true, closed: [], left: [expect.stringMatching(/^cbETH to 0x0000\.\.\.00D1 stays open: the token did not take it back\. The limit does not hold for cbETH/i)], money: { open: [], usedDay: 1_100 + 2 * FEE } });
    for (let i = 0; i < 3; i++) await change({ do: "close" });
    expect(chain.sent).toHaveLength(sent + 1);
    await change({ do: "limit", rule: "off" });
    expect(await set({ daily: 1_000 })).toMatchObject({ ok: true });
    later(DAY + 2 * SLOT);
    expect((await status()).left).toBe(1_000);
  });
});

describe("a transaction that stays on its way", () => {
  // An agent offers too little, and the network lets it wait.
  const stuck = async () => {
    chain.mines = false;
    expect(await pay(1, { maxFeePerGas: "0x4c4b40", maxPriorityFeePerGas: "0x0" })).toMatchObject({ reason: "unclear" });
  };
  const more = (n: number) => chain.sent[n]!.maxFeePerGas > chain.sent[n - 1]!.maxFeePerGas && chain.sent[n]!.maxPriorityFeePerGas > chain.sent[n - 1]!.maxPriorityFeePerGas;

  test("gives way to what the user does", async () => {
    await set();
    await approve(USDC, 5);
    await stuck();
    expect((await status()).usable).toEqual(["one transaction over $1.02 is still on its way (number 1)"]);
    chain.mines = true;
    expect(await change({ do: "close" })).toMatchObject({ closed: [{ symbol: "USDC" }], left: [] });
    expect([chain.sent.map((t) => t.nonce), more(2), allowance(USDC, wallet, ROUTER)]).toEqual([[0, 1, 1], true, 0n]);
    await stuck();
    chain.mines = true;
    expect((await change({ do: "out", to: "main" })).moved).toMatchObject([{ symbol: "USDC", amount: "100" }, { symbol: "ETH" }]);
  });

  test("of the user's own is not taken back by his next one", async () => {
    await set();
    await approve(USDC, 5);
    await approve(USDC, 4, OTHER);
    chain.mines = false;
    const done = await change({ do: "close" });
    expect(done).toMatchObject({ closed: [{ unclear: true }], left: [expect.stringMatching(/still on its way \(number 2\): do it again in two minutes$/), expect.stringContaining("one transaction over")] });
    expect(chain.sent).toHaveLength(3);
  });

  test("gives way to everybody after a while, for a higher fee", async () => {
    await set();
    await stuck();
    times.onItsWay = 0;
    chain.mines = true;
    expect(await agent({ agent: "other", kind: "eth_sendTransaction", payload: { to: FRIEND, value: "0x1", maxFeePerGas: "0x4c4b41", maxPriorityFeePerGas: "0x1" } })).toMatchObject({ reason: "would_fail", error: expect.stringMatching(/^to take the place of number 0 it has to offer more: maxFeePerGas at least 5500001 and/) });
    expect((await agent({ agent: "other", kind: "eth_sendTransaction", payload: { to: FRIEND, value: "0x1" } })).decision).toBe("approve");
    expect([chain.sent.map((t) => t.nonce), more(1)]).toEqual([[0, 0], true]);
    // Only the last one went, and both count.
    expect(await status()).toMatchObject({ gone: 1, usedDay: 100 + 1 + 2 * FEE });
  });

  test("lets all who wait behind it go at once", async () => {
    await set();
    chain.mines = false;
    const began = performance.now(), all = Promise.all([pay(1), pay(1), pay(1), pay(1)]);
    await until(() => chain.sent.length > 0, "the first one");
    const signed = signs(payment(1, FRIEND));
    expect((await all).map((r) => r.reason).sort()).toEqual(["unclear", "would_fail", "would_fail", "would_fail"]);
    expect((await signed).decision).toBe("approve");
    expect(performance.now() - began).toBeLessThan(3 * times.counted);
  });
});

describe("a transaction that no block takes", () => {
  const untaken = async (act: () => Promise<unknown>) => {
    chain.instead.eth_sendRawTransaction = () => { throw new Error("transaction underpriced"); };
    expect(await act()).toMatchObject({ reason: "would_fail", error: expect.stringContaining("It was signed, so it stays counted") });
    delete chain.instead.eth_sendRawTransaction;
  };

  test("holds its amount until close uses up its number, and nobody names a day before", async () => {
    await set();
    await untaken(() => pay(15));
    for (let day = 0; day < 2; day++) {
      const no = await pay(10);
      expect(no).toMatchObject({ reason: "limit", leftUsd: 4.98, error: "$15.02 are held by 1 transaction still on the way: kura agents close, then they are free again 24 hours later" });
      expect(no.freeAt).toBeUndefined();
      later(3 * DAY);
    }
    const done = await change({ do: "close" });
    expect(done).toMatchObject({ ok: true, closed: [{ chainId: 8453, nonce: 0, txHash: expect.stringMatching(/^0x/) }], left: [], money: { usable: [], left: 500 - 2 * FEE } });
    expect(done.money.waiting).toBeUndefined();
    expect(chain.sent).toMatchObject([{ nonce: 0, to: wallet.toLowerCase(), value: 0n, data: "0x" }]);
    expect((await pay(10)).freeAt).toBeDefined();
    later(DAY + 2 * SLOT);
    expect((await pay(10)).decision).toBe("approve");
    expect(await change({ do: "close" })).toMatchObject({ closed: [], left: [] });
  });

  test("is no reason against a new limit", async () => {
    await set();
    await untaken(() => pay(15));
    await change({ do: "limit", rule: "off" });
    expect(await set({ daily: 1_000 })).toMatchObject({ ok: true, closed: [{ nonce: 0 }], money: { rule: { daily: 1_000 }, left: 0 } });
  });

  test("and would have made an approval: that ends with its number", async () => {
    await set();
    await untaken(() => approve(USDC, 10));
    expect((await status()).open).toMatchObject([{ cents: 1_000 }]);
    expect(await change({ do: "close" })).toMatchObject({ ok: true, closed: [{ nonce: 0 }], left: [], money: { open: [], usable: [], usedDay: 1_000 + 2 * FEE } });
    // Another approval that is closed uses the number too, and nothing is sent besides.
    await approve(USDC, 1, OTHER);
    await untaken(() => approve(USDC, 2));
    const sent = chain.sent.length;
    expect(await change({ do: "close" })).toMatchObject({ closed: [{ symbol: "USDC" }], left: [], money: { open: [] } });
    expect(chain.sent).toHaveLength(sent + 1);
  });

  test("stays named when close cannot send either", async () => {
    await set();
    await untaken(() => approve(USDC, 10));
    chain.state.coin.set(wallet.toLowerCase(), 1n);
    expect(await change({ do: "close" })).toMatchObject({ closed: [], left: ["no ETH for the fee", "one transaction over $0.02 is still on its way (number 0)"], money: { open: [{ cents: 1_000 }], waiting: 1 } });
    gives(wallet, { coin: ONE / 50n });
    chain.instead.eth_sendRawTransaction = () => { throw new Error("transaction underpriced"); };
    expect(await change({ do: "close" })).toMatchObject({ closed: [], left: [expect.stringMatching(/^number 0 stays open: .*underpriced/), expect.stringContaining("(number 0)")] });
  });
});

describe("what the log says", () => {
  test("is written before a transaction goes out, and again with what became of it", async () => {
    await set();
    const wait = Promise.withResolvers<void>();
    chain.instead.eth_sendRawTransaction = async () => { await wait.promise; throw new Error("transaction underpriced"); };
    const answer = approve(USDC, 3);
    await until(async () => (await readAgentsLog()).length > 0, "the first line");
    expect(await readAgentsLog()).toMatchObject([{ did: "sent", reason: "unclear", what: "Approve 3 USDC to 0x0000...00D1", usd: 3.02, nonce: 0, txHash: expect.stringMatching(/^0x/), allowed: [USDC, expect.any(String), "3000000"] }]);
    wait.resolve();
    // What was signed stays counted, and the agent hears that.
    expect(await answer).toMatchObject({ decision: "reject", reason: "would_fail", error: expect.stringContaining("underpriced. It was signed, so it stays counted"), countedUsd: 3.02, leftUsd: 16.98 });
    expect(await readAgentsLog()).toMatchObject([{ did: "refused", reason: "would_fail", usd: 3.02, gone: 0 }]);
    expect((await status()).gone).toBe(0);
  });
});

describe("GET /agents", () => {
  test("does not wait for a network that is silent", async () => {
    await set();
    await approve(USDC, 5);
    for (const host of HOSTS) web.hosts[host] = () => new Promise(() => {});
    const began = performance.now();
    expect(await real()).toMatchObject({ on: true, address: wallet, leftUsd: 14.98, networks: [8453], error: "Base does not answer in time" });
    expect(performance.now() - began).toBeLessThan(2_000);
  });
});

describe("what is in it", () => {
  for (const [what, method, at] of [["the coin", "eth_getBalance", ""], ["a token", "eth_call", "0x70a08231"]] as const) test(`is not all when nobody says it of ${what}`, async () => {
    const own = HOSTS.map((host) => web.hosts[host]!);
    HOSTS.forEach((host, i) => { web.hosts[host] = async (body, url) => (body.method === method && (body.params[0].data ?? "").startsWith(at) ? new Response("", { status: 429 }) : own[i]!(body, url)); });
    const now = await status();
    expect(now.whole).toBeUndefined();
    expect(now.error).toContain("kura cannot see all that is in it");
    expect(now.error).not.toMatch(/http|{/);
    await change({ do: "out", to: "main" });
    expect(touched().at(-1)).toMatch(/^send everything of the agents to main, 0x/);
  }, 20_000);
});

describe("close", () => {
  test("takes back what is open, also when stopped and at the limit", async () => {
    await set();
    await approve(USDC, 10);
    await approve(USDC, 9, OTHER);
    await signs(payment(0.5, FRIEND));
    expect((await pay(1)).reason).toBe("limit");
    const before = touched().length;
    await stopAgents();
    const done = await change({ do: "close" });
    expect(done).toMatchObject({ ok: true, closed: [{ chainId: 8453, symbol: "USDC" }, {}], left: [expect.stringMatching(/^one signature over \$0.50 can still be used until \d\d:\d\d$/)], money: { open: [] } });
    expect([allowance(USDC, wallet, ROUTER), allowance(USDC, wallet, OTHER)]).toEqual([0n, 0n]);
    expect(touched()).toHaveLength(before);
    // It counts for a day more, and so do the fees.
    expect((await status()).usedDay).toBe(1_950 + 4 * FEE);
    expect(await change({ do: "close" })).toMatchObject({ ok: true, closed: [] });
    expect(await item()).toMatchObject({ next: [[8453, 4]] });
    await startAgents();
    later(DAY + 2 * SLOT);
    await set();
    expect((await pay(1)).decision).toBe("approve");
  });

  test("says when there is nothing for the fee", async () => {
    await set();
    await approve(USDC, 10);
    chain.state.coin.set(wallet.toLowerCase(), 1n);
    expect(await change({ do: "close" })).toMatchObject({ ok: true, closed: [], left: ["no ETH for the fee: 1 approval stays open"], money: { open: [{ cents: 1_000 }] } });
  });

  test("comes first when what is open does not fit into a new limit", async () => {
    await set();
    await approve(USDC, 15);
    await change({ do: "limit", rule: "off" });
    expect(await set({ daily: 1_000 })).toMatchObject({ ok: true, closed: [{ symbol: "USDC" }], money: { rule: { daily: 1_000 }, left: 0 } });
    later(DAY + 2 * SLOT);
    await set();
    await approve(USDC, 15);
    await change({ do: "limit", rule: "off" });
    chain.state.coin.set(wallet.toLowerCase(), 1n);
    expect(await set({ daily: 1_000 })).toMatchObject({ ok: false, reason: "limit", error: expect.stringContaining("no ETH for the fee: 1 approval stays open") });
    expect((await status()).rule.rule).toBe("off");
  });
});

describe("out", () => {
  test("sends everything to a wallet of his, and says what stays", async () => {
    await set();
    gives(wallet, { cbeth: ONE / 100n });
    await approve(USDC, 5);
    await send(ROUTER, calls("swap", USDC, 5n * USD, SHARE, ONE));
    await send(ROUTER, calls("swap", USDC, 0n, CBETH, 1n));
    chain.state.held.set(`${APE} ${wallet.toLowerCase()}`, 1n);
    const { main } = wallets, before = holds(USDC, main.address);
    const done = await change({ do: "out", to: "main" });
    expect(touched().at(-1)).toMatch(new RegExp(`^send everything of the agents \\(\\$[\\d.]+\\) to main, ${main.address.slice(0, 6)}\\.\\.\\.${main.address.slice(-4)}$`));
    expect(done.ok).toBe(true);
    expect(done.moved!.map((m) => m.symbol).sort()).toEqual(["ETH", "POOL", "USDC", "cbETH"].sort());
    expect(holds(USDC, main.address) - before).toBe(95n * USD);
    expect(holds(USDC, wallet)).toBe(0n);
    expect(holds(COIN, wallet)).toBeLessThan(10n ** 13n);
    expect(done.left).toEqual(expect.arrayContaining([expect.stringMatching(/^\$5.00 went into 0x0000...00d1 on /), "Ethereum did not answer: nothing was looked for there"]));
    expect(done.money).toMatchObject({ rule: { rule: "off", on: [] } });
    // Nothing of it counts.
    expect(done.money.usedDay).toBe(500 + 3 * FEE);
    expect((await pay(1)).reason).toBe("real_networks_off");
  }, 20_000);

  test("says when something is there and nothing went", async () => {
    const coin = chain.state.coin.get(wallet.toLowerCase())!;
    chain.state.coin.set(wallet.toLowerCase(), 0n);
    expect(await change({ do: "out", to: "main" })).toMatchObject({ ok: true, moved: [], unsent: expect.arrayContaining(["100 USDC on Base: no ETH for the fee on Base"]), left: expect.arrayContaining(["100 USDC on Base: no ETH for the fee on Base"]) });
    chain.state.coin.set(wallet.toLowerCase(), coin);
    const done = await change({ do: "out", to: "main" });
    // What nobody answered for elsewhere is said, and is no reason to say that something stayed.
    expect(done).toMatchObject({ moved: [{ symbol: "USDC" }, { symbol: "ETH" }], unsent: [], left: expect.arrayContaining(["Ethereum did not answer: nothing was looked for there"]) });
    const own = HOSTS.map((host) => web.hosts[host]!);
    for (const host of HOSTS) web.hosts[host] = () => new Response("", { status: 503 });
    expect(await change({ do: "out", to: "main" })).toMatchObject({ moved: [], unsent: expect.arrayContaining(["Base did not answer: nothing was looked for there"]) });
    HOSTS.forEach((host, i) => { web.hosts[host] = own[i]!; });
  }, 20_000);

  test("says first what stayed behind another one that is still on its way", async () => {
    const DOLLARS = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
    let sent = 0;
    serves("ethereum-rpc.publicnode.com", 1, {
      eth_call: ([{ to, data }]) => (to.toLowerCase() !== DOLLARS ? `0x${"0".repeat(64)}` : data === "0x95d89b41" ? `0x${"20".padStart(64, "0")}${"4".padStart(64, "0")}${"55534443".padEnd(64, "0")}` : `0x${(data === "0x313ce567" ? 6n : 5n * USD).toString(16).padStart(64, "0")}`),
      eth_getBalance: () => `0x${ONE.toString(16)}`, eth_getTransactionCount: ([, tag]) => (tag === "pending" ? `0x${sent.toString(16)}` : "0x0"),
      eth_sendRawTransaction: () => { sent++; return `0x${"ab".repeat(32)}`; },
    });
    try {
      const done = await change({ do: "out", to: "main" }), behind = "1 ETH on Ethereum: the transaction before this one is still on its way (number 0): do it again in two minutes";
      expect(done).toMatchObject({ moved: expect.arrayContaining([expect.objectContaining({ chainId: 1, symbol: "USDC", unclear: true })]), unsent: [behind] });
      // An amount of nothing is not named, and neither is a token that is not there.
      expect(done.money.usable).toEqual(["one transaction is still on its way (number 0)"]);
      expect(done.left!.filter((l) => /the token 0x.* on Ethereum/.test(l))).toEqual([]);
    } finally { delete web.hosts["ethereum-rpc.publicnode.com"]; }
  }, 20_000);

  test("goes only where the key itself leads", async () => {
    await set();
    expect(await change({ do: "out" })).toMatchObject({ ok: false, reason: "bad_request", wallets: ["main", "second"], error: expect.stringContaining("to which wallet") });
    for (const to of ["gone", FRIEND, 5]) expect(await change({ do: "out", to })).toMatchObject({ ok: false, reason: "bad_request" });
    const path = join(home, "state.json"), state = JSON.parse(readFileSync(path, "utf8"));
    state.wallets.main.address = FRIEND;
    state.wallets.watched = { ...state.wallets.main, name: "watched", watchOnly: true };
    writeFileSync(path, JSON.stringify(state));
    expect((await change({ do: "out", to: "watched" })).wallets).toEqual(["main", "second"]);
    expect(await change({ do: "out", to: "main" })).toMatchObject({ ok: false, error: "the key of main is not the one of its address: nothing was sent" });
    writeState();
    touchId.refuse(true);
    expect(await change({ do: "out", to: "main" })).toMatchObject({ ok: false, error: "the user said no" });
    expect(chain.sent).toEqual([]);
    expect((await status()).rule.rule).toBe("limit");
  });

  test("works when it is stopped, and from the other networks too", async () => {
    await stopAgents();
    let coin = ONE, sent: Hex[] = [];
    gives(wallet, { cbeth: ONE });
    const DOLLARS = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
    serves("ethereum-rpc.publicnode.com", 1, {
      eth_call: ([{ to, data }]) => (to.toLowerCase() !== DOLLARS ? "0x" : data === "0x95d89b41" ? `0x${"20".padStart(64, "0")}${"4".padStart(64, "0")}${"55534443".padEnd(64, "0")}` : `0x${(data === "0x313ce567" ? 6n : sent.length ? 0n : 5n * USD).toString(16).padStart(64, "0")}`),
      eth_getBalance: () => `0x${coin.toString(16)}`, eth_getTransactionCount: () => `0x${sent.length.toString(16)}`,
      eth_sendRawTransaction: ([raw]) => { sent.push(raw); if (sent.length > 1) coin = 0n; return `0x${"ab".repeat(32)}`; },
    });
    try {
      const done = await change({ do: "out", to: "second" });
      expect(done.moved).toContainEqual({ chainId: 1, symbol: "ETH", amount: expect.stringMatching(/^0\.99/), txHash: expect.any(String) } as never);
      // The dollars are asked for by address. What it cannot know of, it says.
      expect(done.moved).toContainEqual({ chainId: 1, symbol: "USDC", amount: "5", txHash: expect.any(String) } as never);
      expect(done.left).toContain("Monad did not answer: nothing was looked for there");
      expect(done.left).toContain(`kura cannot list every token on Base, Ethereum: look at ${wallet} in an explorer`);
      expect(holds(CBETH, wallet)).toBe(ONE);
      expect(sent).toHaveLength(2);
      expect(holds(USDC, wallet)).toBe(0n);
    } finally { delete web.hosts["ethereum-rpc.publicnode.com"]; }
  }, 20_000);
});
