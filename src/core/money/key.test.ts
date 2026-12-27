import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { money, settle } from "../../testing/stand-ins.ts";
import { forgetKey, makeKey, moneyAccount, moneyAddress, moneyWallet } from "./key.ts";
import { patience } from "./programs.ts";

const KEY = "kura-agents-money key";
const { call } = patience;
beforeEach(settle);
afterEach(settle);
afterEach(() => { patience.call = call; });

test("is made once, and its address follows from it", async () => {
  expect(await moneyAddress()).toBe(null);
  const address = await makeKey(), key = money.get(KEY)!;
  expect(key).toMatch(/^0x[0-9a-f]{64}$/);
  expect(await moneyAddress()).toBe(address);
  expect((await moneyAccount(address)).address).toBe(address);
  await expect(makeKey()).rejects.toMatchObject({ reason: "bad_request" });
  expect(money.get(KEY)).toBe(key);
});

test("signs for no other address, and not without a key", async () => {
  await expect(moneyAccount("0x00000000000000000000000000000000000000aa")).rejects.toMatchObject({ reason: "no_such_wallet" });
  await makeKey();
  await expect(moneyAccount("0x00000000000000000000000000000000000000aa")).rejects.toMatchObject({ reason: "no_such_wallet" });
});

test("is not made over one that cannot be read", async () => {
  money.set(KEY, "0x12");
  await expect(makeKey()).rejects.toMatchObject({ reason: "unreachable" });
  await expect(moneyAddress()).rejects.toMatchObject({ reason: "unreachable" });
  expect(money.get(KEY)).toBe("0x12");
  expect(money.calls()).not.toContain("write");
});

test("counts only when it is there afterwards", async () => {
  money.other("0x12");
  await expect(makeKey()).rejects.toMatchObject({ reason: "unreachable" });
});

test("is read again when it fails for a moment", async () => {
  const address = await makeKey();
  forgetKey();
  money.fail("read", 139, 2);
  expect(await moneyAddress()).toBe(address);
  forgetKey();
  money.fail("read", 139, 3);
  await expect(moneyAddress()).rejects.toMatchObject({ reason: "unreachable" });
});

test("what is kept while kura runs is its address and a seal, never the key", async () => {
  await makeKey();
  const kept = (await moneyWallet())!;
  expect(Object.keys(kept).sort()).toEqual(["address", "seal"]);
  expect(`0x${kept.seal.toString("hex")}`).not.toBe(money.get(KEY)!);
});

describe("a Keychain that hangs", () => {
  const until = async (done: () => boolean) => { while (!done()) await Bun.sleep(5); };
  const free = () => rmSync(join(money.folder, "hang.read"), { force: true });

  test("is left alone: nobody waits for ever, no second call starts, and it ends by itself", async () => {
    const address = await makeKey();
    const before = money.calls().length;
    const since = () => money.calls().slice(before);
    money.hang("read");
    patience.call = 150;
    for (const { reason } of (await Promise.allSettled([moneyAccount(address), moneyAccount(address)])) as PromiseRejectedResult[]) expect(reason).toMatchObject({ reason: "unreachable" });
    await expect(moneyAccount(address)).rejects.toMatchObject({ reason: "unreachable" });
    expect(since()).toEqual(["read"]);
    free();
    await until(() => since().includes("ended"));
    patience.call = call;
    expect((await moneyAccount(address)).address).toBe(address);
    expect(since()).toEqual(["read", "ended", "read"]);
  });
});

test("one call at a time", async () => {
  const address = await makeKey();
  const before = money.calls().length;
  money.hang("read");
  const asked = Promise.all([1, 2, 3].map(() => moneyAccount(address)));
  await Bun.sleep(100);
  expect(money.calls().slice(before)).toEqual(["read"]);
  rmSync(join(money.folder, "hang.read"));
  await asked;
  expect(money.calls().slice(before)).toEqual(["read", "ended", "read", "read"]);
});
