import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { counted, ask, audit, call, chain, grant, SITE, settle, simulation, terminal, touchId, until, wallets, writeState } from "../testing/stand-ins.ts";
import { parseTransaction, stringToHex } from "viem";
import { decide } from "./requests.ts";

const TO = "0x00000000000000000000000000000000000000aa";
const SEND = { kind: "eth_sendTransaction", payload: { from: wallets.main.address, to: TO, value: "0x64" } };
const MESSAGE = { kind: "personal_sign", payload: { params: [stringToHex("hello"), wallets.main.address] } };
const TYPED = {
  kind: "eth_signTypedData_v4",
  payload: { params: [wallets.main.address, JSON.stringify({ domain: { name: "Test", chainId: 8453 }, types: { Note: [{ name: "text", type: "string" }] }, primaryType: "Note", message: { text: "hi" } })] },
};
const signatures = () => audit().filter((e) => e.type === "tx_signed" || e.type === "message_signed");
const touchUp = () => until(() => touchId.log().some((l) => l.startsWith("up")), "Touch ID");

beforeEach(settle);
afterEach(settle);

describe("a request nobody takes back", () => {
  test("is signed, sent and answered with the hash", async () => {
    const r = await ask(SEND);
    expect(await r.decide("approve")).toBe(200);
    const answer = await r.answer;
    expect(answer).toEqual({ decision: "approve", txHash: expect.any(String) });
    expect(chain.sent).toHaveLength(1);
    expect(parseTransaction(chain.sent[0]!)).toMatchObject({ chainId: 8453, nonce: 6 + counted.get(8453)!, value: 100n, to: TO });
    expect(await r.listed()).toBe(false);
  });

  test("is rejected before a yes", async () => {
    const r = await ask(SEND);
    expect(await r.decide("reject")).toBe(200);
    expect(await r.answer).toEqual({ decision: "reject" });
    expect(await r.listed()).toBe(false);
  });

  test("stays listed as approved until it is signed", async () => {
    touchId.hold();
    const r = await ask(MESSAGE);
    expect((await call(`/requests/${r.id}`)).body.approved).toBe(false);
    await r.decide("approve");
    await touchUp();
    expect((await call("/requests")).body.pending).toMatchObject([{ approved: true, request: { id: r.id } }]);
    expect(await r.decide("approve")).toBe(404);
    touchId.touch();
    expect((await r.answer).signature).toBeString();
    expect(await r.listed()).toBe(false);
  });
});

// Every way to take a request back, at every moment between the yes and the
// signature.
const WAYS = {
  "a reject": async (r: Awaited<ReturnType<typeof ask>>) => {
    expect(await r.decide("reject")).toBe(200);
    expect(await r.answer).toMatchObject({ decision: "reject" });
  },
  "a caller that left": async (r: Awaited<ReturnType<typeof ask>>) => {
    r.leave();
    await until(async () => !(await r.listed()), "the request leaving the list");
  },
  "kura reset": async (r: Awaited<ReturnType<typeof ask>>) => {
    expect((await call("/requests/reset", {})).body.cleared).toBe(1);
    expect(await r.answer).toMatchObject({ decision: "reject" });
  },
};

for (const [way, takeBack] of Object.entries(WAYS)) {
  describe(way, () => {
    test("before the yes stops it", async () => {
      const r = await ask(SEND);
      await takeBack(r);
      expect(await r.decide("approve")).toBe(404);
      await Bun.sleep(50);
      expect(touchId.log()).toEqual([]);
      expect(chain.sent).toEqual([]);
    });

    test("during the simulation stops it before Touch ID", async () => {
      simulation.gate.hold();
      const r = await ask(SEND);
      await simulation.gate.reached();
      await r.decide("approve");
      await takeBack(r);
      simulation.gate.open();
      await Bun.sleep(100);
      expect(touchId.log()).toEqual([]);
      expect(chain.sent).toEqual([]);
    });

    for (const [kind, body] of Object.entries({ "a transaction": SEND, "a message": MESSAGE, "typed data": TYPED })) {
      test(`during Touch ID closes it and leaves ${kind} unsigned`, async () => {
        touchId.hold();
        const r = await ask(body);
        await r.decide("approve");
        await touchUp();
        await takeBack(r);
        await until(() => touchId.log().includes("closed"), "Touch ID closing");
        touchId.touch();
        await Bun.sleep(100);
        expect(touchId.log()).not.toContain("touched");
        expect(signatures()).toEqual([]);
        expect(chain.sent).toEqual([]);
        expect(audit().filter((e) => e.type === "request_withdrawn")).toHaveLength(1);
      });
    }

    test("after Touch ID, while nonce and fees are looked up, still stops it", async () => {
      chain.nonce.hold();
      const r = await ask(SEND);
      await r.decide("approve");
      await chain.nonce.reached();
      await takeBack(r);
      chain.nonce.open();
      await Bun.sleep(100);
      expect(touchId.log()).toContain("touched");
      expect(chain.sent).toEqual([]);
      expect(signatures()).toEqual([]);
    });
  });
}

test("a reject after the signature is too late and says so", async () => {
  chain.send.hold();
  const r = await ask(SEND);
  await r.decide("approve");
  await chain.send.reached();
  expect(await r.decide("reject")).toBe(404);
  chain.send.open();
  expect((await r.answer).txHash).toBeString();
  expect(signatures()).toHaveLength(1);
});

test("a connect taken back right after the yes leaves no grant", async () => {
  const r = await ask({ kind: "connect" });
  expect(decide(r.id, "approve")).toBe(true);
  expect(decide(r.id, "reject")).toBe(true);
  expect(await r.answer).toMatchObject({ decision: "reject" });
  await Bun.sleep(50);
  expect((await call(`/session?origin=${encodeURIComponent(SITE)}`)).body.accounts).toEqual([]);
});

test("a request waiting behind another Touch ID never raises its own", async () => {
  touchId.hold();
  const first = await ask(MESSAGE);
  await first.decide("approve");
  await touchUp();
  terminal.popups[0]!.close();
  const second = await ask(MESSAGE);
  await second.decide("approve");
  await second.decide("reject");
  touchId.touch();
  expect((await first.answer).signature).toBeString();
  await Bun.sleep(100);
  expect(touchId.log().filter((l) => l.startsWith("up"))).toHaveLength(1);
});

describe("the popup", () => {
  test("of a request taken back in the queue never opens", async () => {
    const first = await ask(SEND);
    const second = await ask(SEND);
    const third = await ask(SEND);
    expect(terminal.popups.map((p) => p.id)).toEqual([first.id]);
    second.leave();
    await until(async () => !(await second.listed()));
    await first.decide("reject");
    terminal.popups[0]!.close();
    await until(() => terminal.popups.length === 2);
    expect(terminal.popups[1]!.id).toBe(third.id);
  });

  test("does not raise the terminal when the caller left before it opened", async () => {
    const lookup = Promise.withResolvers<void>();
    terminal.sessionLookup = lookup.promise;
    const gone = await ask(SEND);
    gone.leave();
    await until(async () => !(await gone.listed()));
    terminal.sessionLookup = undefined;
    lookup.resolve();
    await Bun.sleep(50);
    expect(terminal).toMatchObject({ popups: [], raised: 0 });
    const next = await ask(SEND);
    await until(() => terminal.popups.length === 1);
    expect(terminal.popups[0]!.id).toBe(next.id);
  });
});

test("a grant signs with its own wallet after all of this", async () => {
  writeState(grant("second"));
  const r = await ask(MESSAGE);
  await r.decide("approve");
  await r.answer;
  expect(touchId.log()[0]).toBe("up Sign message (second)");
});
