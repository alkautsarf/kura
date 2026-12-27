import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { money, settle, started, touchId } from "../../testing/stand-ins.ts";
import { makeKey, moneyAccount, moneyAddress } from "./key.ts";
import { newItem } from "./ledger.ts";
import { readItem, writeItem } from "./item.ts";
import { takeLock } from "./lock.ts";
import { MONEY, moneyNetwork, moneyNetworks, moneyToken } from "./networks.ts";
import { finger, ownKey, patience, place, SECURITY, SIGNERS } from "./programs.ts";
import { FIRST, purse } from "./purse.ts";

const mine = purse(FIRST);

const A = "0x00000000000000000000000000000000000000aa";
const everything = {
  makeKey: () => makeKey(mine), moneyAddress: () => moneyAddress(mine), moneyAccount: () => moneyAccount(mine, A),
  readItem: () => readItem(mine), writeItem: () => writeItem(mine, newItem(A, "", 1)),
  finger: () => finger("x"), ownKey: () => ownKey("main", "x"), takeLock: async () => takeLock(),
};

beforeEach(settle);
afterEach(settle);
afterEach(() => { process.env.KURA_STAND_INS = money.folder; });

describe("without the switch no program of the money wallet starts in a test", () => {
  for (const [name, run] of Object.entries(everything)) test(name, async () => {
    delete process.env.KURA_STAND_INS;
    expect(process.env.NODE_ENV).toBe("test");
    const before = started.length;
    await expect(run()).rejects.toMatchObject({ reason: "real_networks_off", message: "this is a test without stand-ins: real money is off" });
    expect(started).toHaveLength(before);
  });

  test("and the paths of the real ones are closed to every test", () => {
    for (const path of [SECURITY, ...SIGNERS]) expect(() => Bun.spawn({ cmd: [path] })).toThrow("no stand-in");
  });
});

describe("with the switch", () => {
  test("only what lies in its folder starts", async () => {
    const before = started.length;
    await writeItem(mine, newItem(await makeKey(mine), "", 1));
    await readItem(mine);
    expect(await finger("x")).toBe(true);
    for (const path of started.slice(before)) expect(path).toStartWith(`${money.folder}/`);
    expect(place()).toEqual({ security: join(money.folder, "security"), signer: join(money.folder, "kura-signer"), folder: money.folder });
  });

  for (const program of ["security", "kura-signer"]) test(`nothing starts when ${program} is missing there`, async () => {
    const path = join(money.folder, program);
    renameSync(path, `${path}.away`);
    try {
      const before = started.length;
      for (const run of Object.values(everything)) await expect(run()).rejects.toThrow("a stand-in is missing");
      expect(started).toHaveLength(before);
    } finally {
      renameSync(`${path}.away`, path);
    }
  });

  test("a folder that is not named in full is none", () => {
    process.env.KURA_STAND_INS = "stand-ins";
    expect(place).toThrow("a stand-in is missing");
  });
});

// In a process of its own that only says where it would look, and starts nothing.
describe.if(process.platform === "darwin")("outside of tests", () => {
  const look = (env: Record<string, string>): string => {
    const { KURA_HOME, KURA_SIGNER, KURA_STAND_INS, NODE_ENV, ...rest } = process.env;
    const code = `const { place } = await import(${JSON.stringify(join(import.meta.dir, "programs.ts"))}); Bun.spawn = () => { throw new Error("started"); }; try { console.log(JSON.stringify(place())); } catch (err) { console.log(err.message); }`;
    return Bun.spawnSync([process.execPath, "-e", code], { env: { ...rest, ...env } as Record<string, string> }).stdout.toString().trim();
  };

  test("settings of its own turn it off", () => {
    const off = "this kura runs with settings of its own: real money is off";
    expect(look({ KURA_HOME: "/nowhere" })).toBe(off);
    expect(look({ KURA_SIGNER: "" })).toBe(off);
    expect(look({ HOME: "/nowhere" })).toBe(off);
  });

  test("the path of the shell changes nothing", () => {
    const found = JSON.parse(look({ PATH: money.folder })) as ReturnType<typeof place>;
    expect(found).toMatchObject({ security: SECURITY, folder: join(process.env.HOME!, ".kura") });
    expect(found.signer === undefined || SIGNERS.includes(found.signer)).toBe(true);
  });
});

describe("the finger", () => {
  test("says yes, no, and closes when nobody waits any more", async () => {
    expect(await finger("let agents spend up to $20 in any 24 hours on Base")).toBe(true);
    expect(touchId.log()).toEqual(["up let agents spend up to $20 in any 24 hours on Base"]);
    touchId.refuse(true);
    expect(await finger("x")).toBe(false);
    expect(await ownKey("main", "x")).toBe(null);
    touchId.refuse(false);
    expect(await ownKey("main", "x")).toMatch(/^0x[0-9a-f]{64}$/);
    await expect(ownKey("nobody", "x")).rejects.toThrow("the key of nobody is not in the Keychain");
    touchId.hold();
    const gone = new AbortController();
    const asked = ownKey("main", "y", gone.signal);
    while (!touchId.log().includes("up y")) await Bun.sleep(5);
    gone.abort();
    await expect(asked).rejects.toThrow();
    await expect(finger("z", gone.signal)).rejects.toThrow();
    expect(touchId.log()).not.toContain("up z");
  });
});

describe("the networks", () => {
  test("are the ones in code, or only the ones of the stand-ins", () => {
    expect(moneyNetwork(8453)).toEqual({ ...MONEY[8453]!, urls: ["https://chain.test/8453", "https://second.test"] });
    money.networks({ 31337: { name: "Copy", urls: ["http://127.0.0.1:1"], feed: A } });
    expect(moneyNetworks()).toEqual({ 31337: { ...MONEY[8453]!, name: "Copy", urls: ["http://127.0.0.1:1"], feed: A } });
    delete process.env.KURA_STAND_INS;
    expect(moneyNetworks()).toBe(MONEY);
  });

  test("a token is money whatever its letters look like", () => {
    const [usdc] = Object.keys(MONEY[8453]!.tokens);
    expect(moneyToken(8453, usdc!.toLowerCase())).toEqual({ symbol: "USDC", decimals: 6, usd: 1 });
    expect(moneyToken(8453, MONEY[8453]!.wrapped)).toEqual({ symbol: "WETH", decimals: 18 });
    expect(moneyToken(8453, A)).toBeUndefined();
    expect(moneyToken(1, usdc!)).toBeUndefined();
  });
});

test("a call waits five seconds", () => expect(patience).toEqual({ call: 5_000, again: 50 }));
