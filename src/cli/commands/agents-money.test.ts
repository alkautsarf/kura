import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { agentsWallet, startAgents } from "../../core/agents.ts";
import { dropLock, takeLock } from "../../core/money/lock.ts";
import { times } from "../../daemon/money-chain.ts";
import { itemPath } from "../../core/money/item.ts";
import { forgetMoney } from "../../daemon/money.ts";
import { allowance, calls, CBETH, chain, down, FRIEND, gives, HOSTS, OTHER, PERMIT2, ROUTER, up, USDC } from "../../testing/pretend-base.ts";
import { call, home, settle, startDaemon, touchId, wallets, web } from "../../testing/stand-ins.ts";
import { patience, ruleOf } from "./agents-money.ts";
import { parse, run } from "./agents.ts";
import { FIRST, purse } from "../../core/money/purse.ts";

const mine = purse(FIRST);

const LOG = join(home, "agents.jsonl"), quiet = { ...times }, USD = 1_000_000n, ONE = 10n ** 18n;
let made = false;

// What a command shows, on both ways out, and its exit code.
async function kura(line: string): Promise<{ out: string; aside: string; code: number }> {
  const said = { log: [] as string[], error: [] as string[] }, real = { log: console.log, error: console.error };
  for (const way of ["log", "error"] as const) console[way] = (...words: unknown[]) => void said[way].push(words.join(" "));
  process.exitCode = 0;
  try {
    await run(parse(line.split(" ").filter(Boolean)));
  } catch (err) {
    said.error.push((err as Error).message);
    process.exitCode = 1;
  } finally { Object.assign(console, real); }
  const code = Number(process.exitCode), plain = (lines: string[]) => lines.join("\n").replace(/\x1b\[\d+m/g, "");
  process.exitCode = 0;
  return { out: plain(said.log), aside: plain(said.error), code };
}
const agent = async (to: string, data: string) => (await call("/agents/requests", { source: "cli:x", agent: "research", chainId: 8453, kind: "eth_sendTransaction", payload: { to, data } })).body;
const touched = () => touchId.log().filter((l) => l.startsWith("up ")).length;

describe("a rule as it is typed", () => {
  const rule = (line: string) => ruleOf(parse(["limit", ...line.split(" ").filter(Boolean)]));
  test("is taken whole", () => {
    expect(rule("25/day")).toEqual({ rule: "limit", daily: 2_500, on: [8453] });
    expect(rule("$25/day")).toEqual({ rule: "limit", daily: 2_500, on: [8453] });
    expect(rule("100 total")).toEqual({ rule: "limit", total: 10_000, on: [8453] });
    expect(rule("0.29/day 100.50 total")).toEqual({ rule: "limit", daily: 29, total: 10_050, on: [8453] });
    expect(ruleOf(parse(["limit", "25/day 100 total"]))).toEqual({ rule: "limit", daily: 2_500, total: 10_000, on: [8453] });
    expect(rule("none --for 1h")).toEqual({ rule: "none", on: [8453], forSeconds: 3_600 });
    expect(rule("--on base --for=30m 25/day --anew")).toEqual({ rule: "limit", daily: 2_500, on: [8453], forSeconds: 1_800, anew: true });
    expect(rule("25/day --on 8453,Base --for 7d")).toEqual({ rule: "limit", daily: 2_500, on: [8453], forSeconds: 604_800 });
    expect(rule("off")).toEqual({ rule: "off", on: [] });
  });

  for (const line of [
    "25", "$25", "-25/day", "0/day", "0.00 total", "25.555/day", "1e3/day", "1,000/day", "25/week", "25/days", "25 / day", "25 day", "total", "100total", "/day", "25/day100 total", "25/day 25/day", "100 total 25/day",
    "25/day 100", "25/day none", "none off", "all", "OFF", "unlimited", "99999999999999999999/day", "٢٥/day",
    "25/day --for", "25/day --for 1", "25/day --for 0h", "25/day --for 1h30m", "25/day --for -1h", "25/day --for forever", "25/day --for 366d", "25/day --for 1h --for 2h",
    "25/day --on ethereum", "25/day --on 1", "25/day --on base,", "25/day --on=", "25/day --until 14:00", "25/day --anew=no", "25/day --to main", "25/day -x", "off --for 1h", "off --on base", "off --anew",
  ]) test(`"${line}" is none`, () => expect(() => rule(line)).toThrow());

  test("options stand only where they mean something", () => {
    for (const line of ["money make", "money create now then", "money now", "money --all", "send --all", "close all", "close --to main", "out main", "out --for 1h", "stop --for 1h", "send --for 1h", "status --anew", "spend", "constructor"]) expect(() => parse(line.split(" "))).toThrow("usage");
    expect(parse(["stop", "--json"])).toMatchObject({ _: ["stop"] });
  });
});

describe("the commands for real money", () => {
  beforeAll(async () => {
    await startDaemon();
    made = !(await agentsWallet());
    if (made) await kura("create");
  });
  beforeEach(async () => {
    if ((await agentsWallet())!.stopped) await startAgents();
    await settle();
    up();
    Object.assign(times, { onItsWay: 60_000, counted: 250, again: 5 });
    rmSync(LOG, { force: true });
    takeLock();
    forgetMoney(times.onItsWay);
  });
  afterEach(async () => { down(); dropLock(); await settle(); });
  afterAll(() => {
    Object.assign(times, quiet);
    rmSync(LOG, { force: true });
    if (made) rmSync(join(home, "agents.json"));
  });
  // The wallet with something in it.
  const filled = async (usdc = 40n) => {
    await kura("money create");
    const address = (await call("/agents/money")).body.address as string;
    gives(address, { usdc: usdc * USD, coin: ONE / 200n });
    return address;
  };

  test("a daemon that was not started again after an update is named", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: RequestInit) => (String(url).endsWith("/agents/money") ? Response.json({ error: "not found" }, { status: 404 }) : real(url, init))) as typeof fetch;
    try {
      for (const line of ["money", "money create", "limit 25/day", "limit off", "close", "out"]) expect(await kura(line)).toEqual({ code: 1, out: "", aside: "kura's daemon is still the old version: restart it with kura reset --hard" });
    } finally { globalThis.fetch = real; }
  });

  test("a wallet made again for a key that was there says what that means", async () => {
    await filled();
    for (const path of [itemPath(mine), LOG]) rmSync(path, { force: true });
    chain.count = 0;
    expect((await kura("money create")).out).toContain("The count was lost, so this day counts as used up.");
  });

  test("without a wallet every one says how it is made", async () => {
    expect(await kura("money")).toMatchObject({ code: 0, out: expect.stringContaining("Make it: kura agents money create") });
    expect((await kura("")).out).toContain("real money: none, make a wallet for it with kura agents money create");
    for (const line of ["limit 25/day", "close", "out --to main", "limit off"]) expect(await kura(line)).toMatchObject({ code: 1, out: "", aside: expect.stringContaining("kura agents money create") });
    expect(JSON.parse((await kura("limit 25/day --json")).out)).toMatchObject({ ok: false, reason: "no_such_wallet" });
    expect(touched()).toBe(0);
  });

  test("a limit: all of it before the finger, and what it is after", async () => {
    const address = await filled(60n);
    gives(address, { cbeth: ONE / 100n });
    const first = await kura("limit 25/day --for 1h");
    expect(first).toMatchObject({ code: 0, aside: "" });
    expect(first.out).toMatch(/^Agents may sign for up to \$25 in any 24 hours on Base, until \d\d:\d\d (today|on \w+ \d+) \(1 hour\)\.\n\n\$70\.00 are in it, and that is a lot: all of it is at risk, not only \$25 a day\./);
    for (const words of ["so put only those in", "can still be lost later", "counts $0", "never keep more in this wallet than you\ncan lose", "\nOK $25 a day, on Base, until "]) expect(first.out).toContain(words);
    // Less needs no finger, and says no more than what holds now.
    const before = touched(), less = await kura("limit 20/day --for 30m");
    expect(less.out).toMatch(/^OK \$20 a day, on Base, until \S+ .*\. \$20\.00 left\nOff again/);
    expect(touched()).toBe(before);
    expect((await kura("limit 20/day --for 30m --anew")).out).toContain("The count of the total starts again at $0.");
    expect((await kura("limit none")).out).toContain("Agents may sign for EVERYTHING in their wallet on Base, without a limit, until you stop it.");
    expect((await kura("")).out).toContain("real money: no limit, on Base (kura agents money)");
    expect((await kura("limit")).out).toContain("Set it with kura agents limit RULE");
  });

  test("what went before counts for a new total, and is said before the finger", async () => {
    await filled();
    await kura("limit 20 total");
    await agent(USDC, calls("transfer", FRIEND, 12n * USD));
    await kura("limit off");
    const more = await kura("limit 30 total");
    expect(more.out).toContain("Of the $30, $12.02 went before or are still open: $17.98 are left. With --anew it starts again at $0.");
    expect(more.out).toContain("OK $30 in all, on Base. $17.98 left");
    const anew = await kura("limit 30 total --anew");
    expect(anew.out).toContain("starts again at $0.");
    expect(anew.out).not.toContain("went before");
    expect(anew.out).toContain("$30.00 left");
  });

  test("what cannot be seen right now is not called nothing", async () => {
    await filled();
    const own = HOSTS.map((host) => web.hosts[host]!);
    HOSTS.forEach((host, i) => { web.hosts[host] = async (body, url) => (body.method === "eth_call" && body.params[0].data.startsWith("0x70a08231") ? new Response("", { status: 429 }) : own[i]!(body, url)); });
    const { out } = await kura("limit 25/day");
    expect(out).toContain("kura cannot see right now all that is in it, only $10.00: all of it is at risk, not only $25 a day.");
    expect(out).not.toContain("Nothing is in it");
  }, 15_000);

  test("his no, and one that nobody can set", async () => {
    await filled();
    touchId.refuse(true);
    expect(await kura("limit 25/day")).toMatchObject({ code: 1, aside: "you said no" });
    expect((await kura("limit 25/day")).aside).toBe("you said no a moment ago: ask again in a minute");
    const again = await kura("limit 25/day --json");
    expect(again).toMatchObject({ code: 1, aside: expect.stringContaining("Agents may sign for") });
    expect(JSON.parse(again.out)).toMatchObject({ ok: false, reason: "bad_request", error: expect.stringContaining("said no a moment ago") });
  });

  test("what is in it, what was signed for, and what is still open", async () => {
    const address = await filled();
    await kura("limit 25/day 100 total");
    expect((await agent(USDC, calls("approve", ROUTER, 10n * USD))).decision).toBe("approve");
    await agent(USDC, calls("transfer", FRIEND, 5n * USD));
    await agent(ROUTER, calls("swap", USDC, 0n, CBETH, 1n));
    gives(address, { cbeth: ONE / 100n });
    const { out } = await kura("money");
    expect(out).toStartWith(`agents' real money  ${address}`);
    for (const line of [
      /^limit +\$25 a day and \$100 in all, on Base$/m,
      /^signed for +\$15\.06 of \$25 in the last 24 hours, \$15\.06 of \$100 in all\. \$9\.94 left, more at \d\d:\d\d on \w+ \d+$/m,
      /^really gone +about \$5\.\d\d$/m, /^in the wallet now +\$4\d\.\d\d: 0\.0\d+ ETH, 35 USDC$/m,
      /^still open +1 approval, \$10\.00 can still leave \(kura agents close\)\n +10 USDC to 0x0000\.\.\.00d1$/im,
      /^not covered +0\.01 cbETH: counted when bought/m,
    ]) expect(out).toMatch(line);
    expect((await kura("")).out).toContain("real money: $25 a day and $100 in all, on Base, $9.94 left (kura agents money)");
    expect(JSON.parse((await kura("money --json")).out)).toMatchObject({ exists: true, address, usedDay: 1_506, left: 994 });
    expect(JSON.parse((await kura("--json")).out).realNetworks).toMatchObject({ on: true, address, leftUsd: 9.94 });
    expect((await kura("log")).out).toMatch(/Approve 10 USDC to 0x0000\.\.\.00d1 +Base +sent, counted \$10\.02 0x/i);
    await expect(run(parse(["log", "-n", "0"]))).rejects.toThrow("-n needs");
  });

  test("off and stop say what is still open, and close takes it back", async () => {
    const address = await filled(), open = "1 approval is still open: $10.00 can still leave. Take it back: kura agents close";
    await kura("limit 25/day");
    await agent(USDC, calls("approve", ROUTER, 10n * USD));
    expect(await kura("limit off")).toMatchObject({ code: 0, out: `OK off: agents sign nothing with real money any more\n${open}` });
    await kura("limit 25/day");
    expect(await kura("stop")).toMatchObject({ code: 0, out: `OK stopped: agents sign nothing any more\n${open}` });
    // Written off too, not only stopped.
    expect((await call("/agents/money")).body.rule).toEqual({ rule: "off", on: [] });
    expect((await kura("limit 25/day")).aside).toContain("kura agents start");
    const coin = chain.state.coin.get(address.toLowerCase())!;
    chain.state.coin.set(address.toLowerCase(), 1n);
    expect(await kura("close")).toMatchObject({ code: 1, out: "1 approval could not be taken back\nWhat is left:\n  no ETH for the fee: 1 approval stays open" });
    expect((await kura("close --json")).code).toBe(1);
    chain.state.coin.set(address.toLowerCase(), coin);
    expect(await kura("close")).toMatchObject({ code: 0, out: expect.stringMatching(/^OK nothing is open any more\n  taken back  USDC from 0x0000\.\.\.00d1  0x[0-9a-f]{64}$/i) });
    expect(allowance(USDC, address, ROUTER)).toBe(0n);
    expect(await kura("close")).toMatchObject({ code: 0, out: "OK nothing was open" });
    expect((await kura("start")).out).toContain("Real money stays off until you set the limit again");
  });

  test("what no block took is shown with the way out, and close says what it did", async () => {
    await filled();
    await kura("limit 25/day");
    chain.instead.eth_sendRawTransaction = () => { throw new Error("transaction underpriced"); };
    await agent(USDC, calls("transfer", FRIEND, 5n * USD));
    delete chain.instead.eth_sendRawTransaction;
    expect((await kura("money")).out).toMatch(/^still open +one transaction over \$5\.02 is still on its way \(number 0\)\n +What stays on its way ends with kura agents close$/m);
    expect(await kura("close")).toMatchObject({ code: 0, out: expect.stringMatching(/^OK nothing is open any more\n  taken back  transaction number 0  0x[0-9a-f]{64}$/) });
  });

  test("a stop that the daemon could not write down says what it knows", async () => {
    await filled();
    await kura("limit 25/day");
    await agent(PERMIT2, calls("approve", USDC, ROUTER, 5n * USD, Math.floor(Date.now() / 1000) + 3_000));
    dropLock();
    expect(await kura("stop")).toMatchObject({ code: 0, out: expect.stringMatching(/^OK stopped: agents sign nothing any more\none approval at Permit2 over \$5\.02 can still be used until \d\d:\d\d\nkura could not find out which approvals are still open, and did not write the limit off \(another kura daemon has the agents' money\): start the daemon, then kura agents limit off --all, and kura agents money says what is still open$/) });
  });

  test("a stop that the daemon is slow to hear says no more than is known", async () => {
    await filled();
    await kura("limit 25/day");
    await agent(USDC, calls("transfer", FRIEND, USD));
    const { stop } = patience;
    patience.stop = 1;
    try { expect(await kura("stop")).toMatchObject({ code: 0, out: "OK stopped: agents sign nothing any more\nkura's daemon did not answer in time. The stop holds all the same: kura agents money says what is still open" }); } finally { patience.stop = stop; }
    expect((await agent(USDC, calls("transfer", FRIEND, USD))).reason).toBe("stopped");
  });

  test("what is stopped goes on with start first", async () => {
    await filled();
    await kura("limit 25/day");
    await kura("stop");
    expect((await kura("money")).out).toMatch(/^limit +off: you stopped the agents' wallet\n +Let it go on: kura agents start, then kura agents limit 25\/day$/m);
    expect(await kura("limit 25/day")).toMatchObject({ code: 1, out: "", aside: expect.stringContaining("you start it first with `kura agents start`") });
  });

  test("what kura sent and no block took yet is not called a failure", async () => {
    await filled();
    await kura("limit 25/day");
    await agent(USDC, calls("approve", ROUTER, 5n * USD));
    await agent(USDC, calls("approve", OTHER, 5n * USD));
    chain.mines = false;
    const { code, out } = await kura("close");
    expect([code, out]).toEqual([1, expect.stringMatching(/^1 approval could not be taken back, 1 approval ends when the network takes what kura sent\n  taken back  USDC from 0x0000\.\.\.00d1  0x[0-9a-f]{64} not confirmed yet\n/i)]);
    expect(out).toContain("number 2): do it again in two minutes");
    expect(out).not.toContain("nonce");
  });

  test("a count that is gone: what is still open, and that the day is used up", async () => {
    await filled();
    await kura("limit 25/day");
    await agent(USDC, calls("approve", ROUTER, 10n * USD));
    rmSync(itemPath(mine));
    const { out } = await kura("money");
    for (const line of [/^signed for +The count was lost, so this day counts as used up\.$/m, /^still open +1 approval, \$10\.00 can still leave/m]) expect(out).toMatch(line);
    expect((await kura("limit off")).out).toContain("1 approval is still open: $10.00 can still leave.");
    expect(await kura("close")).toMatchObject({ code: 0, out: expect.stringMatching(/^OK nothing is open any more\n  taken back  USDC/) });
    expect((await kura("limit 25/day")).out).toMatch(/^Agents may sign[^\n]*\nThe count was lost, so this day counts as used up\.\n/);
    expect((await kura("money")).out).toMatch(/^signed for +\$25\.00 of \$25 in the last 24 hours\. \$0\.00 left[^\n]*\n +The count was lost, so this day counts as used up\.$/m);
  });

  test("out that could send nothing says so first", async () => {
    const address = await filled(), coin = chain.state.coin.get(address.toLowerCase())!;
    chain.state.coin.set(address.toLowerCase(), 0n);
    expect(await kura("out --to main")).toMatchObject({ code: 1, out: expect.stringMatching(/^nothing was sent\. Agents sign nothing with real money any more\nWhat is left:\n  40 USDC on Base: no ETH for the fee on Base\n/) });
    chain.state.coin.set(address.toLowerCase(), coin);
    chain.instead.eth_estimateGas = ([{ to }]) => { if (to?.toLowerCase() === USDC.toLowerCase()) throw new Error("execution reverted"); return "0x5208"; };
    expect(await kura("out --to main")).toMatchObject({ code: 1, out: expect.stringMatching(/^not everything was sent to main\./) });
  }, 20_000);

  test("a stop without any real money speaks of none", async () => {
    expect(await kura("stop")).toMatchObject({ code: 0, out: "OK stopped: agents sign nothing any more" });
  });

  test("out asks to which wallet, and says what it sent", async () => {
    await filled();
    const which = await kura("out"), before = touched();
    expect(which).toMatchObject({ code: 1, out: "To which of your wallets?\n  main\n  second", aside: "nothing was sent: kura agents out --to main" });
    expect(JSON.parse((await kura("out --json")).out)).toMatchObject({ ok: false, wallets: ["main", "second"] });
    expect(await kura("out --to gone")).toMatchObject({ code: 1, aside: expect.stringContaining("There are main, second") });
    expect([touched(), chain.sent.length]).toEqual([before, 0]);
    const { code, out } = await kura("out --to main");
    expect(code).toBe(0);
    expect(out).toMatch(/^OK sent to main\. Agents sign nothing with real money any more\n  sent  40 USDC, Base  0x[0-9a-f]{64}\n  sent  0\.00\d+ ETH, Base  0x/);
    expect(out).toContain("What is left:\n");
    expect(chain.state.held.get(`${USDC} ${wallets.main.address}`.toLowerCase())).toBe(40n * USD);
  }, 20_000);

  describe("with several wallets", () => {
    const second = async (usdc = 40n) => {
      await kura("money create trading");
      const address = (await call("/agents/money/trading")).body.address as string;
      chain.others.set(address.toLowerCase(), 0);
      gives(address, { usdc: usdc * USD, coin: ONE / 200n });
      return address;
    };

    test("one is made by its name, and every command says which one it is for", async () => {
      const first = await filled();
      const { out } = await kura("money create trading"), { address } = (await call("/agents/money/trading")).body;
      expect(out).toStartWith(`OK the agents' wallet for real money, trading: ${address}\n`);
      for (const words of ["it keeps no agent out", "Set a limit: kura agents limit 25/day --wallet trading", "Agents use it with kura agents send --wallet trading"]) expect(out).toContain(words);
      chain.others.set(address.toLowerCase(), 0);
      gives(address, { usdc: 40n * USD, coin: ONE / 200n });
      await kura("limit 3/day");
      const set = (await kura("limit 25/day --wallet trading")).out;
      for (const words of ['Agents may sign for up to $25 in any 24 hours on Base from their wallet "trading", until you stop it.', "This comes on top of the other wallet: default, $3 a day.", "$50.00 are in it", "OK $25 a day, on Base", "kura agents limit off --wallet trading"]) expect(set).toContain(words);
      expect((await kura("money")).out).toStartWith(`agents' real money, default  ${first}`);
      expect((await kura("money")).out).toEndWith("real money, trading: $25 a day, on Base, $25.00 left (kura agents money --wallet trading)");
      expect((await kura("money --wallet trading")).out).toStartWith(`agents' real money, trading  ${address}`);
      expect((await kura("")).out).toContain("real money, default: $3 a day, on Base, $3.00 left (kura agents money)\nreal money, trading: $25 a day, on Base, $25.00 left (kura agents money --wallet trading)");
    });

    test("agents name the one they use, and it is in the log", async () => {
      await filled();
      await second();
      await kura("limit 5/day --wallet trading");
      const pay = `send --as research --chain 8453 --to ${USDC} --data ${calls("transfer", FRIEND, USD)}`;
      expect(JSON.parse((await kura(`${pay} --wallet trading`)).out)).toMatchObject({ decision: "approve", leftUsd: 3.98 });
      for (const [more, reason] of [["", "real_networks_off"], [" --wallet default", "real_networks_off"], [" --wallet games", "no_such_wallet"], [" --wallet Trading", "no_such_wallet"]]) {
        const { out, code } = await kura(pay + more);
        expect([JSON.parse(out).reason, code]).toEqual([reason, 1]);
      }
      expect(chain.sent).toHaveLength(1);
      expect((await kura("log")).out).toContain("wallet trading");
      expect((await kura("send --as research --chain 11155111 --to 0x00000000000000000000000000000000000000f1 --value 1 --wallet trading")).out).toContain("leave the wallet out for the one of test networks");
    });

    test("off is for one, or with --all for each", async () => {
      await filled();
      await second();
      await kura("limit 3/day");
      await kura("limit 5/day --wallet trading");
      expect((await kura("limit off --wallet trading")).out).toBe("OK off: agents sign nothing with the wallet trading any more. Still on: default (kura agents limit off --all is for all)");
      await kura("limit 5/day --wallet trading");
      expect((await kura("limit off")).out).toBe("OK off: agents sign nothing with the wallet default any more. Still on: trading (kura agents limit off --all is for all)");
      await kura("limit 3/day");
      expect((await kura("limit off --all")).out).toBe("OK off: agents sign nothing with real money any more");
      expect([(await call("/agents/money")).body.rule.rule, (await call("/agents/money/trading")).body.rule.rule]).toEqual(["off", "off"]);
      for (const line of ["limit 5/day --all", "limit off --all --wallet trading", "money create trading --wallet x", "money --wallet="]) expect((await kura(line)).code).toBe(1);
    });

    test("a stop says of each what is open", async () => {
      await filled();
      await second();
      await kura("limit 9/day --wallet trading");
      await call("/agents/requests", { source: "cli:x", agent: "research", wallet: "money:trading", chainId: 8453, kind: "eth_sendTransaction", payload: { to: USDC, data: calls("approve", ROUTER, 5n * USD) } });
      expect((await kura("stop")).out).toBe("OK stopped: agents sign nothing any more\ntrading: 1 approval is still open: $5.00 can still leave. Take it back: kura agents close --wallet trading");
      expect((await kura("start")).out).toContain("kura agents limit 25/day, kura agents limit 25/day --wallet trading");
      expect((await kura("close --wallet trading")).out).toContain("OK nothing is open any more");
      expect((await kura("out --to main --wallet trading")).out).toContain("Agents sign nothing with the wallet trading any more");
    });

    test("a daemon from before there were names does nothing for one with a name", async () => {
      await filled();
      const real = globalThis.fetch, asked: string[] = [];
      globalThis.fetch = (async (url: string, init?: RequestInit) => { asked.push(new URL(String(url)).pathname); return /\/agents\/money\/./.test(String(url)) ? Response.json({ error: "not found" }, { status: 404 }) : real(url, init); }) as typeof fetch;
      try {
        for (const line of ["money --wallet trading", "money create trading", "limit 25/day --wallet trading", "limit off --all", "close --wallet trading", "out --wallet trading --to main"]) expect(await kura(line)).toMatchObject({ code: 1, aside: "kura's daemon is still the old version: restart it with kura reset --hard" });
        expect(asked).not.toContain("/agents/money");
        // For the only one it knows all is as before.
        const { name: _, names: __, ...before } = (await call("/agents/money")).body;
        globalThis.fetch = (async (url: string, init?: RequestInit) => (/\/agents\/money\/./.test(String(url)) ? Response.json({ error: "not found" }, { status: 404 }) : /\/agents\/money$/.test(String(url)) && !init?.body ? Response.json(before) : real(url, init))) as typeof fetch;
        expect((await kura("limit 25/day")).out).toStartWith("Agents may sign for up to $25 in any 24 hours on Base, until you stop it.");
        await agent(PERMIT2, calls("approve", USDC, ROUTER, 5n * USD, Math.floor(Date.now() / 1000) + 3_000));
        expect((await kura("stop")).out).toContain("1 approval is still open");
        expect((await call("/agents/money")).body.rule.rule).toBe("off");
      } finally { globalThis.fetch = real; }
    });
  });
});
