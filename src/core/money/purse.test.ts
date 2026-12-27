import { afterEach, beforeEach, expect, test } from "bun:test";
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { money, settle } from "../../testing/stand-ins.ts";
import { PATH_AGENTS_LOG } from "../paths.ts";
import { forgetItem, readItem, writeItem } from "./item.ts";
import { forgetKey, isMoneyAddress, makeKey, moneyAccount, moneyAddress, moneyWallet, ownMoneyAddresses } from "./key.ts";
import { newItem } from "./ledger.ts";
import { badName, FIRST, itemPath, nameIn, namesSeen, purse, withName } from "./purse.ts";

const first = purse(FIRST), trading = purse("trading"), tmp = purse("tmp");
const clean = () => rmSync(PATH_AGENTS_LOG, { force: true });
beforeEach(async () => { await settle(); clean(); });
afterEach(async () => { await settle(); clean(); });
const again = () => { forgetKey(); forgetItem(); };

test("a name is short and plain, and none of those that mean something here", () => {
  for (const name of ["trading", "a", "bot-2", "a".repeat(20)]) expect(badName(name)).toBeUndefined();
  for (const name of ["", "Trading", "2nd", "-a", "a b", "a.b", "a/b", "../x", "a\n", "a".repeat(21), "tradıng", "key", "agents", "all", "none", "off", 5, null, undefined, {}]) {
    expect(badName(name)).toBeString();
    if (typeof name === "string") expect(() => purse(name)).toThrow();
  }
});

test("each has a place of its own, and that of the first one is the old one", () => {
  expect([first, trading, tmp].map((it) => [it.account, it.tag, itemPath(it).slice(money.folder.length)])).toEqual([
    ["key", "money", "/agents-money"], ["trading", "money:trading", "/agents-money-trading"], ["tmp", "money:tmp", "/agents-money-tmp"],
  ]);
  expect(purse("trading")).toBe(trading);
  expect(["money", "money:trading", "money:", "money:key", "money:Trading", "agents", "trading", "", undefined, 5].map(nameIn)).toEqual([FIRST, "trading", undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
});

test("a key, an address and a count of its own", async () => {
  const [a, b] = [await makeKey(first), await makeKey(trading)];
  expect(a).not.toBe(b);
  await writeItem(first, { ...newItem(a, "", 1), sum: 5 });
  await writeItem(trading, { ...newItem(b, "", 1), sum: 7 });
  again();
  expect([await moneyAddress(first), await moneyAddress(trading), await moneyAddress(tmp)]).toEqual([a, b, null]);
  expect([await readItem(first), await readItem(trading), await readItem(tmp)]).toMatchObject([{ sum: 5 }, { sum: 7 }, "missing"]);
  expect((await moneyAccount(trading, b)).address).toBe(b);
  await expect(moneyAccount(trading, a)).rejects.toMatchObject({ reason: "no_such_wallet" });
  await expect(moneyAccount(tmp, b)).rejects.toMatchObject({ reason: "no_such_wallet", message: expect.stringContaining('no wallet "tmp"') });
  // Only once each.
  await expect(makeKey(trading)).rejects.toMatchObject({ reason: "bad_request" });
});

test("the count of one never holds for another, also not with the same key", async () => {
  const [a, b] = [await makeKey(first), await makeKey(trading)];
  await writeItem(first, newItem(a, "", 1));
  await writeItem(trading, newItem(b, "", 1));
  copyFileSync(itemPath(first), itemPath(trading));
  again();
  expect(await readItem(trading)).toBe("unreadable");
  expect(await readItem(first)).toMatchObject({ address: a });
  await expect(writeItem(trading, newItem(a, "", 1), true)).rejects.toMatchObject({ reason: "unreachable" });
  // Somebody puts the key of the first one there under another name.
  money.set("kura-agents-money tmp", money.get("kura-agents-money key")!);
  copyFileSync(itemPath(first), itemPath(tmp));
  expect((await moneyWallet(tmp))!.address).toBe(a);
  expect(await readItem(tmp)).toBe("unreadable");
});

test("a temporary file of the first one is no wallet called tmp", async () => {
  const b = await makeKey(tmp);
  await writeItem(tmp, newItem(b, "", 1));
  const before = readFileSync(itemPath(tmp), "utf8");
  await writeItem(first, newItem(await makeKey(first), "", 1));
  expect(readFileSync(itemPath(tmp), "utf8")).toBe(before);
  expect(existsSync(`${itemPath(first)}.tmp`)).toBe(false);
});

test("a name is known from its count or from the log, and none is made up by a file", async () => {
  expect(namesSeen()).toEqual([FIRST]);
  writeFileSync(itemPath(trading), "x");
  writeFileSync(`${itemPath(first)}-No good`, "x");
  writeFileSync(PATH_AGENTS_LOG, `${JSON.stringify({ wallet: "money:games", did: "made" })}\n${JSON.stringify({ wallet: "money:wrong", did: "refused" })}\n{"wallet":"money:cut"\n${JSON.stringify({ wallet: "money", what: 'a page writes "wallet":"money:Evil" and \\"wallet\\":\\"money:sly\\"' })}\n`);
  expect(namesSeen().sort()).toEqual([FIRST, "games", "trading"]);
  expect([await moneyAddress(trading), await moneyAddress(purse("games"))]).toEqual([null, null]);
  expect(ownMoneyAddresses()).toEqual([]);
});

test("every address is known, also before anybody needed a key", async () => {
  const a = await makeKey(first), b = await makeKey(trading);
  await writeItem(first, newItem(a, "", 1));
  await writeItem(trading, newItem(b, "", 1));
  again();
  const before = money.calls().length;
  expect([isMoneyAddress(a), isMoneyAddress(b.toLowerCase()), isMoneyAddress(`${b.slice(0, -1)}${b.endsWith("0") ? "1" : "0"}`)]).toEqual([true, true, false]);
  expect(money.calls()).toHaveLength(before);
});

test("the command that helps names the wallet", () => {
  const said = "ask again: `kura agents limit`, kura agents close, kura agents money and kura agents limit --wallet other";
  expect(withName(said, first)).toBe(said);
  expect(withName(said, trading)).toBe("ask again: `kura agents limit --wallet trading`, kura agents close --wallet trading, kura agents money and kura agents limit --wallet other");
});
