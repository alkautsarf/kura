import { expect, test } from "bun:test";
import { encodeFunctionData, parseAbi } from "viem";
import { alike, lookalikeOf, namedIn, namedInTyped, takesBack } from "./lookalike.ts";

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

test("every address that a call or typed data names", () => {
  const word = (hex: string) => hex.replace("0x", "").toLowerCase().padStart(64, "0");
  // Behind a selector, and once more behind the one of a call inside of it.
  expect(namedIn(`0x12345678${word(OWN)}${word("0x5f5e100")}${word("0x44")}aabbccdd${word(SHOP)}${"0".repeat(56)}`)).toEqual(expect.arrayContaining([OWN.toLowerCase(), SHOP]));
  expect(namedIn("0x")).toEqual([]);
  const typed = { to: OWN, nonce: `0x${"1".repeat(64)}`, more: [{ who: `0x${word(SHOP)}` }], data: `0x12345678${word(LIKE)}` };
  for (const given of [typed, JSON.stringify(typed), JSON.stringify(typed).replaceAll("0x", "0\\u0078")]) expect(namedInTyped(given).sort()).toEqual([OWN.toLowerCase(), LIKE, SHOP].sort());
  expect(namedInTyped("{")).toEqual([]);
});

test("what only takes a permission back", () => {
  const call = (abi: string, ...args: unknown[]) => encodeFunctionData({ abi: parseAbi([`function ${abi}`] as never), args } as never);
  for (const data of [call("approve(address,uint256)", SHOP, 0n), call("setApprovalForAll(address,bool)", SHOP, false), call("setOperator(address,bool)", SHOP, false), call("decreaseAllowance(address,uint256)", SHOP, 5n),
    call("approve(address,address,uint160,uint48)", OWN.toLowerCase(), SHOP, 0n, 9), call("lockdown((address,address)[])", [[SHOP, SHOP]])]) { expect(takesBack(data, 0n)).toBe(true); expect(takesBack(data, 1n)).toBe(false); }
  for (const data of ["0x", call("approve(address,uint256)", SHOP, 1n), call("setApprovalForAll(address,bool)", SHOP, true), call("approve(address,address,uint160,uint48)", OWN.toLowerCase(), SHOP, 1n, 0), call("transfer(address,uint256)", SHOP, 0n)]) expect(takesBack(data, 0n)).toBe(false);
});
