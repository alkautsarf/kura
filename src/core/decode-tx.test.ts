import { describe, expect, test } from "bun:test";
import { encodeFunctionData, erc20Abi } from "viem";
import { SILENT_TOKEN } from "../testing/stand-ins.ts";
import { describeTypedData, encodeErc20Transfer, describeTx, sentAlong } from "./decode-tx.ts";

const SPENDER = "0x00000000000000000000000000000000000000dd";
const HOLDER = "0x00000000000000000000000000000000000000aa";
const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const MAX = (2n ** 256n - 1n).toString();
const fields = (list: string) => list.split(",").map((f) => ({ type: f.split(" ")[0]!, name: f.split(" ")[1]! }));

// The type DAI on mainnet signs.
const DAI = "address holder,address spender,uint256 nonce,uint256 expiry,bool allowed";
const EIP2612 = "address owner,address spender,uint256 value,uint256 nonce,uint256 deadline";
const permit = (type: string, message: object, domain: object = {}) => ({
  domain: { name: "Dai Stablecoin", version: "1", chainId: 1, verifyingContract: "0x6b175474e89094c44da98b954eedeac495271d0f", ...domain },
  types: { Permit: fields(type) },
  primaryType: "Permit",
  message: { spender: SPENDER, ...message },
});
const said = async (data: object) => (await describeTypedData(data)).description;

describe("a permit", () => {
  for (const [name, data, words] of [
    ["with an amount", permit(EIP2612, { value: "5000000" }), "USD1 permit: approve 5 to 0x0000...00dd"],
    ["with an amount as a large JSON number", permit(EIP2612, { value: 1e30 }), "USD1 permit: approve 1000000000000000019884624.838656 to 0x0000...00dd"],
    ["with the largest amount", permit(EIP2612, { value: MAX }), "USD1 permit: approve unlimited to 0x0000...00dd"],
    ["over zero", permit(EIP2612, { value: 0 }), "USD1 permit: approve 0 to 0x0000...00dd"],
    ["that allows", permit(DAI, { holder: HOLDER, allowed: true }), "USD1 permit: approve unlimited to 0x0000...00dd"],
    ["that no longer allows", permit(DAI, { holder: HOLDER, allowed: false }), "USD1 permit: revoke the allowance of 0x0000...00dd"],
    ["that allows, next to an amount its type does not list", permit(DAI, { holder: HOLDER, allowed: true, value: "1" }), "USD1 permit: approve unlimited to 0x0000...00dd"],
    ["that no longer allows, next to an amount its type lists", permit(`${DAI},uint256 value`, { allowed: false, value: "5000000" }), "USD1 permit: approve 5 to 0x0000...00dd"],
    ["with an amount its type does not list", permit("address spender,uint256 tokenId", { value: "1", tokenId: "7" }), "USD1 permit: approve an unknown amount to 0x0000...00dd, read the raw data"],
    ["with `allowed` its type does not list", permit(EIP2612, { allowed: false, value: MAX }), "USD1 permit: approve unlimited to 0x0000...00dd"],
    ["without the amount its type lists", permit(EIP2612, {}), "USD1 permit: approve an unknown amount to 0x0000...00dd, read the raw data"],
    ["with an amount that is no number", permit(EIP2612, { value: "all" }), "USD1 permit: approve an unknown amount to 0x0000...00dd, read the raw data"],
  ] as const) {
    test(name, async () => expect(await said(data)).toBe(words));
  }

  test("whose type does not list the spender names none", async () => {
    expect(await said(permit("address holder,bool allowed", { allowed: true }))).toBe("Sign Dai Stablecoin (Permit)");
  });
});

describe("a token whose decimals nobody tells", () => {
  const input = (data: `0x${string}`) => ({ chainId: 1, to: SILENT_TOKEN as `0x${string}`, data });

  test("has its bare number said", async () => {
    expect((await describeTx(input(encodeErc20Transfer(SPENDER, 5_000_000_000n)))).description).toBe("Transfer 5000000000 base units of an unknown token to 0x0000...00dd");
    expect((await describeTx(input(encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [SPENDER, 5_000_000_000n] })))).description)
      .toBe("Approve 5000000000 base units of an unknown token to 0x0000...00dd");
    expect(await said(permit(EIP2612, { value: "5000000000" }, { verifyingContract: SILENT_TOKEN }))).toBe("Dai Stablecoin permit: approve 5000000000 base units to 0x0000...00dd");
  });

  test("without a chain in the data the request's chain is asked", async () => {
    const data = permit(EIP2612, { value: "5000000000" }, { chainId: undefined });
    expect((await describeTypedData(data, 1)).description).toBe("USD1 permit: approve 5000 to 0x0000...00dd");
    expect(await said(data)).toBe("Dai Stablecoin permit: approve 5000000000 base units to 0x0000...00dd");
  });
});

describe("a Permit2 permit", () => {
  const single = (details: string, amount?: string, token: string = HOLDER) => ({
    domain: { name: "Permit2", chainId: 1, verifyingContract: PERMIT2 },
    types: { PermitSingle: fields("PermitDetails details,address spender,uint256 sigDeadline"), PermitDetails: fields(details) },
    primaryType: "PermitSingle",
    message: { details: { token, amount, expiration: "1", nonce: "0" }, spender: SPENDER, sigDeadline: "1" },
  });
  const DETAILS = "address token,uint160 amount,uint48 expiration,uint48 nonce";

  test("says its amount", async () => {
    expect(await said(single(DETAILS, "5000000"))).toBe("Permit2: approve 5 USD1 to 0x0000...00dd");
    expect(await said(single(DETAILS, (2n ** 160n - 1n).toString()))).toBe("Permit2: approve unlimited USD1 to 0x0000...00dd");
  });

  test("says the bare number for an unknown token", async () => {
    expect(await said(single(DETAILS, "5000000000", SILENT_TOKEN))).toBe("Permit2: approve 5000000000 base units of an unknown token to 0x0000...00dd");
  });

  test("says when the signature has none", async () => {
    const words = "Permit2: approve an unknown amount of USD1 to 0x0000...00dd, read the raw data";
    expect(await said(single(DETAILS))).toBe(words);
    expect(await said(single("address token,uint48 expiration,uint48 nonce", "1"))).toBe(words);
  });

  test("in a batch counts the approvals", async () => {
    const one = single(DETAILS, "1");
    const batch = { ...one, types: { ...one.types, PermitBatch: fields("PermitDetails[] details,address spender,uint256 sigDeadline") }, primaryType: "PermitBatch", message: { ...one.message, details: [one.message.details, one.message.details] } };
    expect(await said(batch)).toBe("Permit2 batch: 2 token approvals");
  });
});

test("names in typed data stay on one short line", async () => {
  const words = await said({ domain: { name: `Test${"\n".repeat(80)}${"x".repeat(80)}` }, types: { Note: [] }, primaryType: "Note", message: {} });
  expect(words).toBe(`Sign Test ${"x".repeat(35)}... (Note)`);
});

test("ETH that goes out with a call is named unless the description has it", async () => {
  const value = "5000000000000000000";
  const words = async (data: `0x${string}`, wei: unknown = value) =>
    sentAlong(await describeTx({ chainId: 1, to: HOLDER, data, value }), wei, "ETH");
  expect(await words(encodeErc20Transfer(SPENDER, 5n))).toBe("sends 5 ETH with this call");
  expect(await words("0x")).toBeUndefined();
  expect(await words("0xd0e30db0")).toBeUndefined();
  expect(sentAlong(undefined, "0x1", "ETH")).toBe("sends 0.000000000000000001 ETH with this call");
  for (const none of [undefined, null, "", "0", "0x0", 0]) expect(sentAlong(undefined, none, "ETH")).toBeUndefined();
  expect(sentAlong(undefined, "much", "ETH")).toBe("sends an amount that cannot be read");
});
