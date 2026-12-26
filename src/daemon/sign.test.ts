import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ask, chain, settle, simulation, topic, touchId, TRANSFER, wallets } from "../testing/stand-ins.ts";
import { encodeFunctionData, parseAbi, parseTransaction, recoverMessageAddress, recoverTypedDataAddress, stringToHex, type Hex } from "viem";
import { encodeErc20Transfer } from "../core/decode-tx.ts";

const { main } = wallets;

beforeEach(settle);
afterEach(settle);

async function personalSign(message: unknown) {
  const r = await ask({ kind: "personal_sign", payload: { params: [message, main.address] } });
  await r.decide("approve");
  return r.answer;
}

describe("personal_sign", () => {
  test("signs a 32 byte hash as it is", async () => {
    const hash = "0xd9f2ff8c00a1b3e4957fe0c3a2b18455ffeeddccbbaa99887766554433221100";
    const { signature } = await personalSign(hash);
    expect(await recoverMessageAddress({ message: { raw: hash }, signature: signature! })).toBe(main.address);
  });

  for (const text of ["hello", "Sign in to dapp.example\nNonce: 42", "héllo 你好 👋", ""]) {
    test(`signs hex text as before: ${JSON.stringify(text)}`, async () => {
      expect((await personalSign(stringToHex(text))).signature).toBe(await main.signMessage({ message: text }));
    });
  }

  for (const text of ["hello world", "0xnot hex"]) {
    test(`signs plain text as before: ${JSON.stringify(text)}`, async () => {
      expect((await personalSign(text)).signature).toBe(await main.signMessage({ message: text }));
    });
  }

  test("signs all characters of plain text that ends like hex", async () => {
    expect((await personalSign("1234")).signature).toBe(await main.signMessage({ message: "1234" }));
  });

  test("keeps a leading byte order mark", async () => {
    expect((await personalSign("0xefbbbf6869")).signature).toBe(await main.signMessage({ message: { raw: "0xefbbbf6869" } }));
  });

  test("pads hex with an odd number of digits", async () => {
    expect((await personalSign("0x123")).signature).toBe(await main.signMessage({ message: { raw: "0x0123" } }));
  });

  test("refuses a message that is not a string", async () => {
    expect(await personalSign({ raw: stringToHex("hello") })).toEqual({ decision: "approve", error: "no message" });
    expect(touchId.log()).toEqual([]);
  });
});

describe("Touch ID of a contract call that carries ETH", () => {
  const TO = "0x00000000000000000000000000000000000000aa";
  const TOKEN = "0x00000000000000000000000000000000000000cc";
  const reason = async (payload: Record<string, unknown>) => {
    const r = await ask({ kind: "eth_sendTransaction", payload });
    await r.decide("approve");
    expect((await r.answer).txHash).toBeString();
    return touchId.log()[0];
  };

  for (const failure of [undefined, "reverted"]) {
    test(`names the amount when the simulation ${failure ? "fails" : "shows nothing"}`, async () => {
      simulation.reason = failure;
      expect(await reason({ to: TOKEN, data: encodeErc20Transfer(TO, 1_000_000n), value: "0x4563918244f40000" }))
        .toBe("up Transfer 1 USD8453 to 0x0000...00AA, sends 5 ETH with this call (Base, main)");
      expect(parseTransaction(chain.sent[0]!).value).toBe(5n * 10n ** 18n);
    });
  }

  test("says it once for a swap that is paid with it", async () => {
    const swap = encodeFunctionData({ abi: parseAbi(["function execute(bytes commands, bytes[] inputs) payable"]), args: ["0x00", []] });
    simulation.swap = { wei: 5n * 10n ** 18n, token: TOKEN, amount: 250_000_000n };
    expect(await reason({ to: TO, data: swap, value: "0x4563918244f40000" })).toBe("up Swap 5 ETH for ~250 USD8453 (0x0000...00cc) (Base, main)");
    await settle();
    // less goes out in the simulation than is sent along: both are said
    simulation.swap = { wei: 10n ** 18n, token: TOKEN, amount: 250_000_000n };
    expect(await reason({ to: TO, data: swap, value: "0x4563918244f40000" })).toBe("up Swap 1 ETH for ~250 USD8453 (0x0000...00cc), sends 5 ETH with this call (Base, main)");
  });

  test("names what goes out besides, whatever order the contract chose", async () => {
    const claim = encodeFunctionData({ abi: parseAbi(["function execute(bytes commands, bytes[] inputs) payable"]), args: ["0x00", []] });
    const out = (address: string, amount: bigint) => ({ address, topics: [TRANSFER, topic(wallets.main.address), topic(TO)], data: `0x${amount.toString(16).padStart(64, "0")}` });
    simulation.logs = [out(TOKEN, 10_000n), out("0x00000000000000000000000000000000000000c1", 5_000_000_000n)];
    simulation.swap = { wei: 5n * 10n ** 18n, token: "0x00000000000000000000000000000000000000c2", amount: 100_000_000n };
    expect(await reason({ to: TO, data: claim, value: "0x4563918244f40000" })).toBe("up Swap 5 ETH + 0.01 USD8453 + 1 more for ~100 USD8453 (0x0000...00c2) (Base, main)");
    await settle();
    simulation.logs = [out(TOKEN, 5_000_000_000n)];
    expect(await reason({ to: TO, data: claim })).toBe("up Execute on 0x0000...00aa, 5000 USD8453 goes out (Base, main)");
    // also of a call whose name kura knows: the contract chose that name
    await settle();
    const moved = "0x00000000000000000000000000000000000000c1";
    simulation.logs = [out(TOKEN, 1_000_000n), out(moved, 5_000_000_000n)];
    expect(await reason({ to: TOKEN, data: encodeErc20Transfer(TO, 1_000_000n) })).toBe("up Transfer 1 USD8453 to 0x0000...00AA, and 5000 USD8453 goes out (Base, main)");
    await settle();
    simulation.logs = [out(moved, 5_000_000_000n)];
    const approve = encodeFunctionData({ abi: parseAbi(["function approve(address,uint256)"]), args: [TO, 1_000_000n] });
    expect(await reason({ to: TOKEN, data: approve })).toBe("up Approve 1 USD8453 to 0x0000...00AA, and 5000 USD8453 goes out (Base, main)");
  });

  test("says it once for a plain send, and not at all without one", async () => {
    expect(await reason({ to: TO, value: "0x4563918244f40000" })).toBe("up Send 5 ETH to 0x0000...00aa (Base, main)");
    await settle();
    expect(await reason({ to: TOKEN, data: encodeErc20Transfer(TO, 1_000_000n), value: "0x0" })).toBe("up Transfer 1 USD8453 to 0x0000...00AA (Base, main)");
  });
});

test("an approval in capital letters is the same approval", async () => {
  const data = encodeFunctionData({ abi: parseAbi(["function approve(address,uint256)"]), args: ["0x00000000000000000000000000000000000000aa", 2n ** 255n] });
  const r = await ask({ kind: "eth_sendTransaction", payload: { to: "0x00000000000000000000000000000000000000cc", data: `0x${data.slice(2).toUpperCase()}` } });
  await r.decide("approve");
  await r.answer;
  expect(touchId.log()[0]).toBe("up Approve unlimited USD8453 to 0x0000...00AA (Base, main)");
  expect(parseTransaction(chain.sent[0]!).data).toBe(data);
});

test("data that is not hex, or not what its types say, never comes up", async () => {
  const { call } = await import("../testing/stand-ins.ts");
  const post = (body: object) => call("/requests", { chainId: 8453, source: "cli:send", ...body });
  expect((await post({ kind: "eth_sendTransaction", payload: { to: main.address, data: "0xzz" } })).status).toBe(400);
  for (const to of [123, true, {}, "studio.eth", "0x12"]) expect((await post({ kind: "eth_sendTransaction", payload: { to, data: "0x" } })).status).toBe(400);
  const data = { domain: { name: [80, 101], chainId: 1 }, types: { EIP712Domain: [{ name: "name", type: "string" }, { name: "chainId", type: "uint256" }], Note: [] }, primaryType: "Note", message: {} };
  expect((await post({ kind: "eth_signTypedData_v4", payload: { params: [main.address, JSON.stringify(data)] } })).status).toBe(400);
  expect(touchId.log()).toEqual([]);
});

test("Touch ID says what a permit without an amount allows", async () => {
  const data = {
    domain: { name: "Dai Stablecoin", version: "1", chainId: 1, verifyingContract: "0x6b175474e89094c44da98b954eedeac495271d0f" },
    types: { Permit: [{ name: "holder", type: "address" }, { name: "spender", type: "address" }, { name: "nonce", type: "uint256" }, { name: "expiry", type: "uint256" }, { name: "allowed", type: "bool" }] },
    primaryType: "Permit",
    message: { holder: main.address, spender: "0x00000000000000000000000000000000000000dd", nonce: 0, expiry: 0, allowed: true },
  };
  const r = await ask({ kind: "eth_signTypedData_v4", payload: { params: [main.address, JSON.stringify(data)] } });
  await r.decide("approve");
  expect((await r.answer).signature).toBeString();
  expect(touchId.log()[0]).toBe("up USD1 permit: approve unlimited to 0x0000...00dd (Ethereum, main)");
});

test("a permit without a chain in it is looked up on the chain of the request, as in the popup", async () => {
  const data = {
    domain: { name: "Dai Stablecoin", verifyingContract: "0x6b175474e89094c44da98b954eedeac495271d0f" },
    types: { Permit: [{ name: "spender", type: "address" }, { name: "value", type: "uint256" }] },
    primaryType: "Permit",
    message: { spender: "0x00000000000000000000000000000000000000dd", value: "5000000000" },
  };
  const r = await ask({ kind: "eth_signTypedData_v4", chainId: 8453, payload: { params: [main.address, JSON.stringify(data)] } });
  await r.decide("approve");
  expect((await r.answer).signature).toBeString();
  expect(touchId.log()[0]).toBe("up USD8453 permit: approve 5000 to 0x0000...00dd (main)");
});

test("a name in typed data that cannot be described stays on one short line on Touch ID", async () => {
  const data = {
    domain: { name: `Test${"\n".repeat(80)}${"x".repeat(80)}`, chainId: 1 },
    types: { Permit: [{ name: "spender", type: "uint256" }] },
    primaryType: "Permit",
    message: { spender: 7 },
  };
  const r = await ask({ kind: "eth_signTypedData_v4", chainId: 1, payload: { params: [main.address, JSON.stringify(data)] } });
  await r.decide("approve");
  await r.answer;
  expect(touchId.log()[0]).toBe(`up Sign "Test ${"x".repeat(35)}..." (Permit) (Ethereum, main)`);
});

test("typed data names the chain of the data on Touch ID", async () => {
  const data = {
    domain: { name: "Test", chainId: 1 },
    types: { EIP712Domain: [{ name: "name", type: "string" }, { name: "chainId", type: "uint256" }], Note: [{ name: "text", type: "string" }] },
    primaryType: "Note",
    message: { text: "hi" },
  } as const;
  const r = await ask({ kind: "eth_signTypedData_v4", chainId: 8453, payload: { params: [main.address, JSON.stringify(data)] } });
  await r.decide("approve");
  const { signature } = await r.answer;
  expect(await recoverTypedDataAddress({ ...data, domain: { ...data.domain, chainId: 1n }, signature: signature as Hex })).toBe(main.address);
  expect(touchId.log()[0]).toBe("up Sign Test (Note) (Ethereum, main)");
});
