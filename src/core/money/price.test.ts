import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { APE, around, base, CBETH, down, NOW, SHARE, up, USDC, WETH } from "../../testing/base.ts";
import { money, web } from "../../testing/stand-ins.ts";
import { patience } from "./programs.ts";
import { centsOf, centsUp, COIN, forgetPrices, priceOf, tokenOf, worth } from "./price.ts";

beforeEach(up);
afterEach(down);

const cents = async (token: typeof USDC, raw: bigint, none = false) => centsOf({ ...around, none }, (await tokenOf(around, token))!, raw);

describe("a price", () => {
  test("of USDC is one dollar", async () => {
    base.coin = "down";
    expect(await priceOf(around, USDC)).toEqual({ high: 1, low: 1 });
  });

  test("of the coin and of its token is the higher of both for what leaves, the lower for what comes back", async () => {
    expect(await priceOf(around, COIN)).toEqual({ high: 2_500, low: 2_400 });
    expect(await priceOf(around, WETH)).toEqual({ high: 2_500, low: 2_400 });
  });

  test("of the coin needs only one of both", async () => {
    base.coin = "down";
    expect(await priceOf(around, COIN)).toEqual({ high: 2_400, low: 2_400 });
    forgetPrices();
    base.coin = 2_500;
    base.feed.at = NOW - 2 * 3_600 - 1;
    expect(await priceOf(around, COIN)).toEqual({ high: 2_500, low: 2_500 });
  });

  test("of the coin that nobody says is asked for again the next time", async () => {
    base.coin = "down";
    base.feed.at = 0;
    expect(await priceOf(around, COIN)).toBeNull();
    base.coin = 2_600;
    expect(await priceOf(around, COIN)).toEqual({ high: 2_600, low: 2_600 });
  });

  test("a token has none only when everybody says so", async () => {
    expect(await priceOf(around, CBETH)).toEqual({ high: 2_700, low: 2_700 });
    expect(await priceOf(around, SHARE)).toBeNull();
    forgetPrices();
    base.tokens = "down";
    await expect(priceOf(around, SHARE)).rejects.toMatchObject({ reason: "unreachable", message: `kura cannot find out right now what ${SHARE} costs: try again in a minute` });
    // Nor when only the other one is silent. Asked again, it is there.
    base.tokens = "up";
    base.llama = undefined;
    await expect(priceOf(around, SHARE)).rejects.toMatchObject({ reason: "unreachable" });
    base.llama = {};
    expect(await priceOf(around, SHARE)).toBeNull();
  });

  test("is asked for once in five minutes", async () => {
    const asked = () => web.asked.filter((host) => host === "api.coingecko.com").length, before = asked();
    await Promise.all([priceOf(around, CBETH), priceOf(around, CBETH)]);
    await priceOf(around, CBETH);
    expect(asked() - before).toBe(1);
  });

  test("comes from DefiLlama too, which is enough when CoinGecko does not answer", async () => {
    const cbeth = `base:${CBETH.toLowerCase()}`;
    base.llama = { [cbeth]: [2_650, NOW - 60], "coingecko:ethereum": [2_600, NOW] };
    expect(await priceOf(around, CBETH)).toEqual({ high: 2_700, low: 2_650 });
    expect(await priceOf(around, COIN)).toEqual({ high: 2_600, low: 2_400 });
    forgetPrices();
    base.tokens = base.coin = "down";
    const asked = () => web.asked.filter((host) => host === "coins.llama.fi").length, before = asked();
    // Several in one question. One it leaves out may have a price elsewhere.
    expect(await Promise.allSettled([priceOf(around, CBETH), priceOf(around, SHARE)])).toMatchObject([{ value: { high: 2_650, low: 2_650 } }, { reason: { reason: "unreachable" } }]);
    expect(asked() - before).toBe(1);
    // An old price is no answer, also when nobody else knows one.
    base.llama = { [cbeth]: [2_650, NOW - 3 * 3_600] };
    for (const tokens of ["down", "up"] as const) {
      forgetPrices();
      base.tokens = tokens;
      base.prices = {};
      await expect(priceOf(around, CBETH)).rejects.toMatchObject({ reason: "unreachable" });
    }
  });

  test("of a token comes from Ankr too when there is a key", async () => {
    money.set("dev.rpc.ankr rpc-url", "https://rpc.ankr.com/eth/test-ankr-key-000000000000");
    web.hosts["rpc.ankr.com"] = ({ params }) => ({ result: { usdPrice: params.contractAddress === CBETH.toLowerCase() ? "2800" : "" } });
    try {
      expect(await priceOf(around, CBETH)).toEqual({ high: 2_800, low: 2_700 });
      expect(await priceOf(around, SHARE)).toBeNull();
      for (const [status, found] of [[500, "unreachable"], [403, null]] as const) {
        forgetPrices();
        web.hosts["rpc.ankr.com"] = () => new Response("", { status });
        expect(await priceOf(around, SHARE).catch((err) => err.reason)).toBe(found);
      }
    } finally {
      money.set("dev.rpc.ankr rpc-url", null);
      delete web.hosts["rpc.ankr.com"];
    }
  });

  test("of a token waits for no Keychain, whose questions come one after the other", async () => {
    const { call } = patience, before = money.calls().length;
    money.hang("read");
    patience.call = 60;
    try {
      expect(await priceOf(around, CBETH)).toEqual({ high: 2_700, low: 2_700 });
      expect(await priceOf(around, SHARE)).toBeNull();
      expect(money.calls().slice(before)).toEqual(["read"]);
    } finally {
      patience.call = call;
      rmSync(join(money.folder, "hang.read"));
    }
    while (money.calls().at(-1) !== "ended") await Bun.sleep(5);
  });

  test("is asked for again when the clock was set back", async () => {
    const real = Date.now;
    expect(await priceOf(around, CBETH)).toMatchObject({ high: 2_700 });
    base.prices[CBETH.toLowerCase()] = 5_400;
    try {
      for (const hours of [-24, -22]) {
        Date.now = () => real() + hours * 3_600_000;
        expect(await priceOf(around, CBETH)).toMatchObject({ high: 5_400 });
      }
    } finally { Date.now = real; }
  });
});

describe("dollars", () => {
  test("are whole cents, rounded up", async () => {
    expect(await cents(USDC, 20_100_000n)).toBe(2_010);
    expect(await cents(USDC, 20_100_001n)).toBe(2_011);
    expect(await cents(USDC, 1n)).toBe(1);
    expect(await cents(USDC, 0n)).toBe(0);
    expect(await cents(WETH, 4n * 10n ** 15n)).toBe(1_000);
    expect(centsUp(worth(10n ** 30n, 18, 1e-14, true))).toBe(1);
  });

  test("without a price are none", async () => {
    expect(await cents(SHARE, 1n)).toBe(0);
    expect(await cents(SHARE, 1n, true)).toBe(0);
    base.tokens = "down";
    expect(await cents(CBETH, 1n, true)).toBe(0);
    await expect(cents(CBETH, 1n)).rejects.toMatchObject({ reason: "unreachable" });
    base.coin = "down";
    base.feed.at = 0;
    await expect(cents(WETH, 1n)).rejects.toMatchObject({ reason: "no_price", message: "nobody says right now what WETH costs, so kura cannot count it: try again in a minute" });
    // Money never counts nothing, also without a limit. There the last price is enough.
    await expect(cents(WETH, 10n ** 18n, true)).rejects.toMatchObject({ reason: "no_price" });
    base.coin = 2_500;
    expect(await cents(WETH, 10n ** 18n)).toBe(250_000);
    base.coin = "down";
    const real = Date.now;
    Date.now = () => real() + 3_600_000;
    try {
      expect(await cents(WETH, 10n ** 18n, true)).toBe(250_000);
      await expect(cents(WETH, 1n)).rejects.toMatchObject({ reason: "no_price" });
    } finally { Date.now = real; }
  });
});

test("what has no decimals is no token", async () => {
  expect(await tokenOf(around, APE)).toBeUndefined();
  expect(await tokenOf(around, CBETH)).toMatchObject({ symbol: "cbETH", decimals: 18, money: false });
  await expect(tokenOf({ ...around, urls: ["https://nobody.test"] }, CBETH)).rejects.toMatchObject({ reason: "unreachable" });
});
