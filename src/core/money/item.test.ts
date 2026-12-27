import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { money, settle } from "../../testing/stand-ins.ts";
import { behind, decode, encode, forgetItem, itemPath, lost, notAllowed, readItem, whyOff, writeItem, type Facts } from "./item.ts";
import { forgetKey, isMoneyAddress, makeKey, moneyWallet } from "./key.ts";
import { count, newItem, setRule } from "./ledger.ts";
import { dropLock, takeLock } from "./lock.ts";
import type { Item, Open } from "./types.ts";
import { FIRST, purse } from "./purse.ts";

const mine = purse(FIRST);

const A = "0x00000000000000000000000000000000000000aa", T = 1_798_317_084;
const written: Item = { ...setRule(newItem(A, "", T), { rule: "limit", daily: 2000, on: [8453] }, { address: A, stop: "", now: T, counts: [] }), next: [[8453, 7]] };
const item = written;
beforeEach(settle);
afterEach(settle);

const seal = Buffer.alloc(32, 7);
const onDisk = () => readFileSync(itemPath(mine), "utf8");
// As a kura that has just started: it knows neither the key nor the count.
const again = () => { forgetKey(); forgetItem(); };

describe("the file", () => {
  test("comes back as it was written, and only whole and with its seal", () => {
    const value = encode(item, seal);
    expect(value).toMatch(/^[0-9a-f]{64} \{.*\}\n$/);
    expect(decode(value, seal)).toEqual(item);
    expect(decode(value, Buffer.alloc(32, 8))).toBeUndefined();
    for (const other of ["", "{}", value.slice(0, -2), `${value}x`, `${value}${value}`, value.toUpperCase(), value.replace('"daily":2000', '"daily":9000'), value.slice(65), `${"0".repeat(64)}${value.slice(64)}`]) expect(decode(other, seal)).toBeUndefined();
    for (const change of [{ v: 2 }, { daily: 0 }, { daily: undefined }, { daily: 1.5 }, { on: [] }, { rule: "all" }, { rule: "none" }, { sum: null }, { address: "0x1" }, { slots: [[1]] }, { open: [["t"]] }, { taken: [[1]] }, { lostAt: 0.5 }, { offers: [[8453, "x", "1"]] }]) {
      expect(decode(encode({ ...item, ...change } as unknown as Item, seal), seal)).toBeUndefined();
    }
  });

  test("does not exist without a wallet", async () => {
    expect(await readItem(mine)).toBe("missing");
    await expect(writeItem(mine, item)).rejects.toMatchObject({ reason: "no_such_wallet" });
  });

  test("is only for him, is read after a new start, and costs the Keychain one call", async () => {
    const item = { ...written, address: await makeKey(mine) };
    await writeItem(mine, item);
    expect(statSync(itemPath(mine)).mode & 0o777).toBe(0o600);
    expect(await readItem(mine)).toEqual(item);
    again();
    const before = money.calls().length;
    for (let i = 0; i < 3; i++) expect(await readItem(mine)).toEqual(item);
    await writeItem(mine, { ...item, sum: 5 });
    expect(await readItem(mine)).toEqual({ ...item, sum: 5 });
    expect(money.calls().slice(before)).toEqual(["read"]);
  });

  test("tells missing from unreadable", async () => {
    const item = { ...written, address: await makeKey(mine) };
    expect(await readItem(mine)).toBe("missing");
    await writeItem(mine, item);
    const value = onDisk();
    for (const fresh of [false, true]) {
      if (fresh) again();
      writeFileSync(itemPath(mine), value.replace('"daily":2000', '"daily":9000'));
      expect(await readItem(mine)).toBe("unreadable");
      writeFileSync(itemPath(mine), value.slice(0, 100));
      expect(await readItem(mine)).toBe("unreadable");
      rmSync(itemPath(mine));
      expect(await readItem(mine)).toBe("missing");
      writeFileSync(itemPath(mine), value);
      expect(await readItem(mine)).toEqual(item);
    }
  });

  test("is not written over one that somebody else wrote, only when the user sets it anew", async () => {
    const item = { ...written, address: await makeKey(mine) };
    await writeItem(mine, item);
    writeFileSync(itemPath(mine), "another");
    await expect(writeItem(mine, { ...item, sum: 5 })).rejects.toMatchObject({ reason: "unreachable", message: expect.stringContaining("something else changed it") });
    expect(onDisk()).toBe("another");
    await writeItem(mine, { ...item, sum: 5 }, true);
    expect(await readItem(mine)).toEqual({ ...item, sum: 5 });
    // The daemon that has the lock holds on to what it read first.
    const value = onDisk();
    again();
    takeLock();
    try {
      await readItem(mine);
      writeFileSync(itemPath(mine), encode(item, (await moneyWallet(mine))!.seal));
      expect(await readItem(mine)).toBe("unreadable");
      writeFileSync(itemPath(mine), value);
      expect(await readItem(mine)).toEqual({ ...item, sum: 5 });
    } finally { dropLock(); }
  });

  test("names the wallet, also before anybody needed its key", async () => {
    const address = await makeKey(mine);
    await writeItem(mine, { ...item, address });
    again();
    const before = money.calls().length;
    expect([isMoneyAddress(address), isMoneyAddress(address.toLowerCase()), isMoneyAddress(A), isMoneyAddress(undefined)]).toEqual([true, true, false, false]);
    expect(money.calls()).toHaveLength(before);
  });

  test("an older one does not count while kura runs, and afterwards the network tells", async () => {
    const address = await makeKey(mine);
    const older = { ...item, address }, newer = count(older, 8453, { cents: 500, allows: [], what: "x" }, T, { nonce: 7, fee: 1 });
    await writeItem(mine, older);
    const value = onDisk();
    await writeItem(mine, newer);
    writeFileSync(itemPath(mine), value);
    expect(await readItem(mine)).toBe("unreadable");
    again();
    expect(await readItem(mine)).toEqual(older);
    expect(behind(older, [[8453, 8]])).toEqual([8453]);
  });

  test("of another key does not count", async () => {
    const item = { ...written, address: await makeKey(mine) };
    await writeItem(mine, item);
    money.set("kura-agents-money key", null);
    again();
    await makeKey(mine);
    expect(await readItem(mine)).toBe("unreadable");
    // And is never written with the one of another wallet.
    await expect(writeItem(mine, item, true)).rejects.toMatchObject({ reason: "unreachable", message: expect.stringContaining("the count of another wallet") });
  });

  test("is not written with numbers that could not be read again", async () => {
    const item = { ...written, address: await makeKey(mine) };
    await writeItem(mine, item);
    for (const change of [{ sum: NaN }, { sum: 2 ** 53 }, { open: [["t", 8453, "", "", "0", 2 ** 60, 7]] as Open[] }]) await expect(writeItem(mine, { ...item, ...change })).rejects.toMatchObject({ reason: "unreadable" });
    expect(await readItem(mine)).toEqual(item);
  });

  test("when it cannot be written, nothing goes on, and what was there stays", async () => {
    const item = { ...written, address: await makeKey(mine) };
    await writeItem(mine, item);
    mkdirSync(`${itemPath(mine)}.tmp`);
    try {
      await expect(writeItem(mine, { ...item, sum: 5 })).rejects.toMatchObject({ reason: "unreachable" });
    } finally {
      rmdirSync(`${itemPath(mine)}.tmp`);
    }
    expect(await readItem(mine)).toEqual(item);
  });
});

describe("a rule counts only when all of it holds", () => {
  const around: Facts = { address: A, agents: { stopped: false }, block: T, mac: T, counts: [[8453, 7]] };
  const why = (change: Partial<Item>, where: Partial<Facts> = {}) => whyOff({ ...item, ...change }, { ...around, ...where })?.words;

  test("this one does", () => {
    expect(why({})).toBeUndefined();
    expect(why({ until: T + 1 })).toBeUndefined();
    expect(why({ stop: "2026" }, { agents: { stopped: false, stoppedAt: "2026" } })).toBeUndefined();
    expect(why({}, { counts: [[8453, 6]] })).toBeUndefined();
  });

  test("each point has words of its own", () => {
    const words = [
      whyOff("missing", around)!.words, whyOff("unreadable", around)!.words,
      why({}, { agents: { stopped: true } }),
      why({ rule: "off" }),
      why({}, { address: "0x00000000000000000000000000000000000000bb" }),
      why({ by: "0.0.1" }),
      why({}, { agents: { stopped: false, stoppedAt: "2026" } }),
      why({ until: T }),
      why({}, { counts: [[8453, 8]] }),
    ];
    for (const said of words) expect(said).toBeString();
    expect(new Set(words).size).toBe(words.length);
    expect(words[0]).toBe(lost("missing"));
    expect(whyOff(item, { ...around, agents: { stopped: true } })!.reason).toBe("stopped");
    expect(whyOff({ ...item, by: "0.0.1" }, around)).toEqual({ reason: "real_networks_off", words: "kura was updated: the user has to set the limit again" });
  });

  test("it is over when the block or this Mac says so", () => {
    expect(why({ until: T + 60 }, { mac: T + 60 })).toBe("the time the user gave is over");
    expect(why({ until: T + 60 }, { block: T + 60 })).toBe("the time the user gave is over");
  });

  test("a network it does not know has counted nothing", () => {
    expect(behind(item, [[8453, 7], [10, 0]])).toEqual([]);
    expect(behind(item, [[8453, 7], [10, 1]])).toEqual([10]);
  });

  test("it holds on its own networks", () => {
    expect(notAllowed(item, 8453)).toBeUndefined();
    money.networks({ 8453: { name: "Base", urls: [] }, 10: { name: "Optimism", urls: [] } });
    expect(notAllowed({ ...item, on: [10] }, 8453)).toBe("Base is not one of the networks the user allowed: Optimism");
  });
});
