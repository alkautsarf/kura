import { expect, test } from "bun:test";
import { alike, lookalikeOf } from "./lookalike.ts";

const OWN = "0x2AbC000000000000000000000000000000001eF9", LIKE = "0x2abc7777777777777777777777777777777d1ef9", SHOP = "0x7a11000000000000000000000000000000005707";
const own = [{ address: OWN, name: "the wallet main" }];

test("alike is what looks the same when it is shortened, and is not the same", () => {
  expect(alike(OWN, LIKE)).toBe(true);
  expect(alike(OWN, OWN.toLowerCase())).toBe(false);
  expect(alike(OWN, LIKE.replace("0x2ab", "0x2a0"))).toBe(false);
  expect(alike(OWN, LIKE.replace(/ef9$/, "ef0"))).toBe(false);
  expect(alike(OWN, "0x2abc")).toBe(false);
});

test("one of his own comes first, then what was paid before", () => {
  expect(lookalikeOf(LIKE, own)).toEqual(own[0]);
  expect(lookalikeOf(OWN.toLowerCase(), own, [LIKE])).toBeUndefined();
  // Having paid it once does not make it his.
  expect(lookalikeOf(LIKE, own, [LIKE])).toEqual(own[0]);
  const near = SHOP.replace("0000", "9999");
  expect(lookalikeOf(near, own, [SHOP])).toEqual({ address: SHOP });
  expect(lookalikeOf(SHOP, own, [SHOP])).toBeUndefined();
  // Which of two is the right one, nobody knows here.
  expect(lookalikeOf(SHOP, own, [near])).toEqual({ address: near });
  expect(lookalikeOf(near, own, [SHOP, near])).toEqual({ address: SHOP });
  expect(lookalikeOf(SHOP, own, [""])).toBeUndefined();
});
