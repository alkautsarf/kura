import { describe, expect, test } from "bun:test";
import { encodeFunctionData, erc20Abi, hashTypedData, parseAbi } from "viem";
import { LONG_TOKEN, NFT, SILENT_TOKEN, TALKING_TOKEN } from "../testing/stand-ins.ts";
import { describeTypedData, encodeErc20Transfer, describeTx, sentAlong, signedData, typedDataProblem } from "./decode-tx.ts";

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
    ["with an amount as a large JSON number", permit(EIP2612, { value: 1e18 }), "USD1 permit: approve 1000000000000 to 0x0000...00dd"],
    ["with the largest amount", permit(EIP2612, { value: MAX }), "USD1 permit: approve unlimited to 0x0000...00dd"],
    ["next to the largest amount", permit(EIP2612, { value: (2n ** 256n - 2n).toString() }), "USD1 permit: approve unlimited to 0x0000...00dd"],
    ["with more than there is of any token", permit(EIP2612, { value: (10n ** 21n).toString() }), "USD1 permit: approve unlimited to 0x0000...00dd"],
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
    expect(await said(permit("address holder,bool allowed", { allowed: true }))).toBe('Sign "Dai Stablecoin" (Permit)');
  });
});

describe("a token whose decimals nobody tells", () => {
  const input = (data: `0x${string}`) => ({ chainId: 1, to: SILENT_TOKEN as `0x${string}`, data });

  test("has its bare number said", async () => {
    expect((await describeTx(input(encodeErc20Transfer(SPENDER, 5_000_000_000n)))).description).toBe("Transfer 5000000000 base units of an unknown token to 0x0000...00dd");
    expect((await describeTx(input(encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [SPENDER, 5_000_000_000n] })))).description)
      .toBe("Approve 5000000000 base units, or NFT #5000000000, of an unknown token to 0x0000...00dd");
    expect(await said(permit(EIP2612, { value: "5000000000" }, { verifyingContract: SILENT_TOKEN }))).toBe('"Dai Stablecoin" permit: approve 5000000000 base units to 0x0000...00dd');
  });

  test("keeps its name", async () => {
    expect((await describeTx({ ...input(encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [SPENDER, 1234n] })), to: NFT })).description)
      .toBe("Approve 1234 base units, or NFT #1234, of APES to 0x0000...00dd");
  });

  test("without a chain in the data the request's chain is asked", async () => {
    const data = permit(EIP2612, { value: "5000000000" }, { chainId: undefined });
    expect((await describeTypedData(data, 1)).description).toBe("USD1 permit: approve 5000 to 0x0000...00dd");
    expect(await said(data)).toBe('"Dai Stablecoin" permit: approve 5000000000 base units to 0x0000...00dd');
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
    expect(await said(single(DETAILS, "5000000"))).toBe("Permit2: let 0x0000...00dd spend 5 USD1");
    expect(await said(single(DETAILS, (2n ** 160n - 1n).toString()))).toBe("Permit2: let 0x0000...00dd spend unlimited USD1");
  });

  test("says the bare number for an unknown token", async () => {
    expect(await said(single(DETAILS, "5000000000", SILENT_TOKEN))).toBe("Permit2: let 0x0000...00dd spend 5000000000 base units of an unknown token");
  });

  test("says when the signature has none", async () => {
    const words = "Permit2: let 0x0000...00dd spend an unknown amount of USD1, read the raw data";
    expect(await said(single(DETAILS))).toBe(words);
    expect(await said(single("address token,uint48 expiration,uint48 nonce", "1"))).toBe(words);
  });

  test("in a batch names the first ones and counts the rest", async () => {
    const one = single(DETAILS, "1");
    const batch = { ...one, types: { ...one.types, PermitBatch: fields("PermitDetails[] details,address spender,uint256 sigDeadline") }, primaryType: "PermitBatch", message: { ...one.message, details: [one.message.details, one.message.details] } };
    expect(await said(batch)).toBe("Permit2: let 0x0000...00dd spend 0.000001 USD1, 0.000001 USD1");
    const many = { ...batch, message: { ...batch.message, details: Array(9).fill(one.message.details) } };
    expect(await said(many)).toBe("Permit2: let 0x0000...00dd spend 0.000001 USD1, 0.000001 USD1, 0.000001 USD1 and 6 more, read the raw data");
  });

  // Signatures with which the spender takes the tokens at once.
  const takes = (primaryType: string, permitted: object, list = "") => ({
    domain: { name: "Permit2", chainId: 1, verifyingContract: PERMIT2 },
    types: { [primaryType]: fields(`TokenPermissions${list} permitted,address spender,uint256 nonce,uint256 deadline`), TokenPermissions: fields("address token,uint256 amount") },
    primaryType,
    message: { permitted, spender: SPENDER, nonce: "0", deadline: "1" },
  });
  test("to take tokens says which, how much and by whom", async () => {
    const some = { token: HOLDER, amount: "5000000" }, all = { token: HOLDER, amount: MAX };
    for (const type of ["PermitTransferFrom", "PermitWitnessTransferFrom"]) expect(await said(takes(type, some))).toBe("Permit2: let 0x0000...00dd take 5 USD1");
    for (const type of ["PermitBatchTransferFrom", "PermitBatchWitnessTransferFrom"]) {
      expect(await said(takes(type, [some, all], "[]"))).toBe("Permit2: let 0x0000...00dd take 5 USD1, unlimited USD1");
    }
    expect(await said(takes("PermitTransferFrom", {}))).toBe("Permit2: let 0x0000...00dd take an unknown amount of an unknown token, read the raw data");
  });

  test("says how much it lets go", async () => {
    const allows = async (data: object) => (await describeTypedData(data)).allows;
    expect(await allows(single(DETAILS, "5"))).toBe("some");
    expect(await allows(single(DETAILS, (2n ** 160n - 1n).toString()))).toBe("unlimited");
    expect(await allows(single(DETAILS))).toBe("unknown");
    // also of one that is only counted
    const four = [1, 2, 3].map(() => ({ token: HOLDER, amount: "1" }));
    expect(await allows(takes("PermitBatchTransferFrom", [...four, { token: HOLDER, amount: MAX }], "[]"))).toBe("unlimited");
    expect(await allows(permit(DAI, { allowed: true }))).toBe("unlimited");
    expect(await allows(permit(DAI, { allowed: false }))).toBe("none");
    expect(await allows(permit(EIP2612, { value: (2n ** 256n - 2n).toString() }))).toBe("unlimited");
    expect(await allows({ domain: {}, types: { Note: [] }, primaryType: "Note", message: {} })).toBeUndefined();
  });
});

test("Permit2 is known by its address, whatever name the data gives", async () => {
  const data = { domain: { name: "Test", chainId: 1, verifyingContract: PERMIT2.toUpperCase().replace("0X", "0x") }, types: { PermitSingle: fields("PermitDetails details,address spender"), PermitDetails: fields("address token,uint160 amount") }, primaryType: "PermitSingle", message: { details: { token: HOLDER, amount: "5000000" }, spender: SPENDER } };
  expect(await said(data)).toBe("Permit2: let 0x0000...00dd spend 5 USD1");
});

test("a token cannot write into the sentence, nor push the rest out of it", async () => {
  const batch = (tokens: string[]) => ({
    domain: { name: "Permit2", chainId: 1, verifyingContract: PERMIT2 },
    types: { PermitBatch: fields("PermitDetails[] details,address spender"), PermitDetails: fields("address token,uint160 amount") },
    primaryType: "PermitBatch",
    message: { details: tokens.map((token) => ({ token, amount: "5000000" })), spender: SPENDER },
  });
  expect(await said(batch([TALKING_TOKEN, HOLDER]))).toBe('Permit2: let 0x0000...00dd spend 5 "USDC to Uniswap V4 Unive...", 5 USD1');
  expect(await said(batch([LONG_TOKEN, HOLDER]))).toBe("Permit2: let 0x0000...00dd spend 5000000 base units of USD1, 5 USD1");
});

test("a signature that sends tokens says how much and to whom", async () => {
  const authorization = "address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce";
  for (const primaryType of ["TransferWithAuthorization", "ReceiveWithAuthorization"]) {
    const data = { domain: { name: "USD Coin", version: "2", chainId: 1, verifyingContract: HOLDER }, types: { [primaryType]: fields(authorization) }, primaryType, message: { from: HOLDER, to: SPENDER, value: "5000000000", validAfter: 0, validBefore: 1, nonce: `0x${"0".repeat(64)}` } };
    expect(await describeTypedData(data)).toMatchObject({ kind: "transfer", description: "Send 5000 USD1 to 0x0000...00dd", allows: "transfer" });
  }
});

test("typed data that is not what its types say is refused", () => {
  const good = { domain: { name: "Permit2", chainId: 1, verifyingContract: PERMIT2 }, types: { EIP712Domain: fields("string name,uint256 chainId,address verifyingContract"), Order: fields("address to,uint256[] amounts,Item[2][] items,bool on,bytes32 id,string note"), Item: fields("string name") }, primaryType: "Order" };
  const message = { to: SPENDER, amounts: ["1", 2], items: [[{ name: "a" }, { name: "b" }]], on: true, id: `0x${"1".repeat(64)}`, note: "hi", unlisted: [{}] };
  expect(typedDataProblem({ ...good, message })).toBeUndefined();
  expect(typedDataProblem(JSON.stringify({ ...good, message }))).toBeUndefined();
  expect(typedDataProblem({ ...good, domain: { ...good.domain, version: 1 }, message: { ...message, note: 1_766_000_000_000 } })).toBeUndefined();
  expect(typedDataProblem({ domain: {}, types: { Order: fields("address to") }, primaryType: "Order", message: { to: SPENDER } })).toBeUndefined();
  const bytes = [80, 101, 114, 109, 105, 116, 50];
  for (const bad of [
    { ...good, message, domain: { ...good.domain, name: bytes } },
    { domain: { name: bytes, chainId: 1 }, types: { Order: fields("address to") }, primaryType: "Order", message },
    ...[{ note: bytes }, { to: [SPENDER] }, { to: "0x1" }, { amounts: "1" }, { amounts: [["1"]] }, { items: [{ name: "a" }] }, { items: [[{ name: bytes }]] }, { on: 1 }, { id: [1] }].map((m) => ({ ...good, message: { ...message, ...m } })),
    undefined, "", "[", "null", "1", { ...good, types: undefined, message }, { ...good, message: { ...message, note: "x".repeat(600_000) } },
  ]) expect(typedDataProblem(bad), JSON.stringify(bad)?.slice(0, 200)).toBeString();
});

test("many fields and many items cost no more than what is there", async () => {
  const names = Array.from({ length: 3_000 }, (_, i) => ({ name: `f${i}`, type: "uint256" }));
  const data = { domain: { name: "Test" }, types: { Order: [{ name: "items", type: "Item[]" }], Item: names }, primaryType: "Order", message: { items: Array.from({ length: 3_000 }, () => ({})) } };
  const start = performance.now();
  expect(typedDataProblem(data)).toBeUndefined();
  expect(await said(data)).toBe("Sign Test (Order)");
  expect(performance.now() - start).toBeLessThan(300);
});

describe("an approval", () => {
  const abi = parseAbi(["function approve(address,uint256)", "function setApprovalForAll(address,bool)", "function increaseAllowance(address,uint256)", "function increaseApproval(address,uint256)"]);
  const permit2 = parseAbi(["function approve(address,address,uint160,uint48)"]);
  const call = (to: string, data: `0x${string}`) => describeTx({ chainId: 1, to: to as `0x${string}`, data });
  test("of any kind names who may take how much", async () => {
    expect(await call(NFT, encodeFunctionData({ abi, functionName: "setApprovalForAll", args: [SPENDER, true] }))).toMatchObject({ kind: "approve", description: "Let 0x0000...00dd take every NFT of APES", allows: "unlimited" });
    expect(await call(NFT, encodeFunctionData({ abi, functionName: "setApprovalForAll", args: [SPENDER, false] }))).toMatchObject({ description: "No longer let 0x0000...00dd take the NFTs of APES", allows: "none" });
    for (const functionName of ["increaseAllowance", "increaseApproval"] as const) {
      expect(await call(HOLDER, encodeFunctionData({ abi, functionName, args: [SPENDER, 5_000_000n] }))).toMatchObject({ kind: "approve", description: "Approve 5 USD1 more to 0x0000...00dd", allows: "some" });
    }
    const own = encodeFunctionData({ abi: permit2, functionName: "approve", args: [HOLDER, SPENDER, 2n ** 160n - 1n, 1] });
    expect(await call(PERMIT2, own)).toMatchObject({ kind: "approve", description: "Permit2: let 0x0000...00dd spend unlimited USD1", allows: "unlimited" });
    expect((await call(HOLDER, own)).kind).toBe("contract");
  });
  test("tells nothing, some and everything apart", async () => {
    for (const [amount, allows] of [[0n, "none"], [5n, "some"], [2n ** 160n - 1n, "unlimited"], [2n ** 255n, "unlimited"], [2n ** 256n - 2n, "unlimited"]] as const) {
      expect((await call(HOLDER, encodeFunctionData({ abi, functionName: "approve", args: [SPENDER, amount] }))).allows).toBe(allows);
    }
  });
});

test("the number of an NFT is no amount", async () => {
  const abi = parseAbi(["function approve(address,uint256)"]);
  const approve = async (id: bigint) => { const s = await describeTx({ chainId: 1, to: NFT, data: encodeFunctionData({ abi, functionName: "approve", args: [SPENDER, id] }) }); return [s.description, s.allows]; };
  expect(await approve(0n)).toEqual(["Approve 0 base units, or NFT #0, of APES to 0x0000...00dd", "some"]);
  expect(await approve(2n ** 255n + 12345n)).toEqual(["Approve about 5.789e76 base units, or NFT #578960...2313, of APES to 0x0000...00dd", "unknown"]);
  expect(await approve(2n ** 256n - 1n)).toEqual(["Approve unlimited APES to 0x0000...00dd", "unlimited"]);
});

test("only a wrapped coin is unwrapped", async () => {
  const data = encodeFunctionData({ abi: parseAbi(["function withdraw(uint256)"]), args: [1_000_000n] });
  expect((await describeTx({ chainId: 1, to: HOLDER, data })).description).toBe("Call withdraw on 0x0000...00aa");
  expect((await describeTx({ chainId: 1, to: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2", data })).description).toBe("Unwrap 1 USD1");
});

test("types that nest without end, or name a field many times, cost nothing", async () => {
  const deep = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`T${i}`, fields(`T${i + 1} a,T${i + 1} b`)]));
  const twice = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`T${i}`, fields(`T${i + 1} a,T${i + 1} a`)]));
  const self = { T0: fields("T0 a,T0 b") };
  const nested = Array.from({ length: 60 }).reduce<object>((inner) => ({ a: inner }), {});
  const start = performance.now();
  for (const types of [deep, twice, self]) for (const message of [{}, nested, undefined]) {
    expect(await said({ domain: { name: "Test" }, types, primaryType: "T0", message })).toBe("Sign Test (T0)");
  }
  expect(performance.now() - start).toBeLessThan(1_000);
});

test("names in typed data stay on one short line", async () => {
  const words = await said({ domain: { name: `Test${"\n".repeat(80)}${"x".repeat(80)}` }, types: { Note: [] }, primaryType: "Note", message: {} });
  expect(words).toBe(`Sign "Test ${"x".repeat(35)}..." (Note)`);
});

test("ETH that goes out with a call is named unless the description has it", async () => {
  const value = "5000000000000000000";
  const words = async (data: `0x${string}`, wei: unknown = value) =>
    sentAlong(await describeTx({ chainId: 1, to: HOLDER, data, value }), wei, "ETH");
  expect(await words(encodeErc20Transfer(SPENDER, 5n))).toBe("sends 5 ETH with this call");
  expect(await words("0x")).toBeUndefined();
  // Any contract can call a function deposit; only the known one wraps.
  expect(await words("0xd0e30db0")).toBe("sends 5 ETH with this call");
  expect((await describeTx({ chainId: 1, to: HOLDER, data: "0xd0e30db0", value })).description).toBe("Call deposit on 0x0000...00aa");
  const wrap = await describeTx({ chainId: 1, to: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", data: "0xd0e30db0", value });
  expect([wrap.description, sentAlong(wrap, value, "ETH")]).toEqual(["Wrap 5 ETH to WETH", undefined]);
  expect(sentAlong(undefined, "0x1", "ETH")).toBe("sends 0.000000000000000001 ETH with this call");
  for (const none of [undefined, null, "", "0", "0x0", 0]) expect(sentAlong(undefined, none, "ETH")).toBeUndefined();
  expect(sentAlong(undefined, "much", "ETH")).toBe("sends an amount that cannot be read");
});

test("the signed part of typed data signs like all of it, and holds nothing else", () => {
  const types = { Order: fields("Line[2][] lines,Line first,string note"), Line: fields("uint256 amount,Order[] deeper"), Unused: fields("bool x") };
  const line = (n: number, deeper: object[] = []) => ({ amount: n, deeper, bonus: "x" }), inner = { lines: [], first: line(9), note: "in", more: 1 };
  const data = { types, primaryType: "Order", domain: { name: "Test", chainId: 1, gift: 1 }, message: { lines: [[line(1), line(2, [inner])]], first: line(3), note: "out", youReceive: "all" } };
  const signed = signedData(JSON.stringify(data))!;
  expect(signed).toEqual({
    primaryType: "Order", domain: { name: "Test", chainId: 1 }, more: true, types: ["Order(Line[2][] lines, Line first, string note)", "Line(uint256 amount, Order[] deeper)"],
    message: { lines: [[{ amount: 1, deeper: [] }, { amount: 2, deeper: [{ lines: [], first: { amount: 9, deeper: [] }, note: "in" }] }]], first: { amount: 3, deeper: [] }, note: "out" },
  });
  expect(hashTypedData({ types, primaryType: "Order", domain: signed.domain, message: signed.message } as never)).toBe(hashTypedData(data as never));
  expect(signedData({ ...data, domain: signed.domain, message: signed.message })?.more).toBe(false);
  expect(signedData("{")).toBeUndefined();
});
