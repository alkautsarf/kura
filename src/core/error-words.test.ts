import { afterEach, beforeEach, expect, test } from "bun:test";
import { HttpRequestError } from "viem";
import { ask, call, chain, settle, SITE, web } from "../testing/stand-ins.ts";
import { errorWords, leaveOut } from "./error-words.ts";

const TO = "0x00000000000000000000000000000000000000aa";
beforeEach(settle);
afterEach(settle);

test("a message is shortened to its words", () => {
  expect(errorWords(new Error("no answer from https://rpc.example/a/b?c=d'e in time"))).toBe("no answer from the RPC in time");
  expect(errorWords("execution reverted: ERC20InsufficientAllowance 0x5afe")).toBe("execution reverted: ERC20InsufficientAllowance 0x5afe");
});

test("an RPC's own answer stays, without the parts of its address", () => {
  leaveOut("https://node.example/eth/invented-part-of-an-address");
  const err = new HttpRequestError({ url: "https://node.example/eth/invented-part-of-an-address", status: 404, body: { method: "eth_call" }, details: "Cannot POST /eth/invented-part-of-an-address" });
  expect(errorWords(err)).toBe("HTTP request failed. Cannot POST /eth/...");
});

test("a failed read and a failed send answer in words", async () => {
  const read = await call("/rpc?chain=8453", { method: "eth_syncing", params: [] }, { page: SITE });
  expect(read.body.error.message).toContain("no stand-in for eth_syncing");
  web.rpc.eth_sendRawTransaction = ([raw]) => { chain.sent.push(raw); return undefined; };
  try {
    const r = await ask({ kind: "eth_sendTransaction", payload: { to: TO, value: "0x1" } });
    await r.decide("approve");
    const { error } = await r.answer;
    expect(error).toContain("no stand-in for eth_sendRawTransaction");
    for (const said of [read.body.error.message, error]) {
      expect(said).not.toContain("://");
      expect(said).not.toContain("Request");
      expect(said).not.toContain(chain.sent[0]!);
    }
  } finally {
    delete web.rpc.eth_sendRawTransaction;
  }
});
