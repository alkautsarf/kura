import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ask, audit, call, chain, grant, SITE, settle, simulation, startDaemon, terminal, touchId, until, wallets, writeState } from "../testing/stand-ins.ts";
import { recoverMessageAddress, recoverTransactionAddress, stringToHex, type Hex } from "viem";
import { run as kuraSend } from "../cli/commands/send.ts";
import { ROUTES } from "./server.ts";

const TO = "0x00000000000000000000000000000000000000aa";
const { main, second } = wallets;
const sender = () => recoverTransactionAddress({ serializedTransaction: chain.sent[0] as never });

beforeEach(settle);
afterEach(settle);

async function approve(body: Parameters<typeof ask>[0]) {
  const r = await ask(body);
  await r.decide("approve");
  return r.answer;
}

test("a site signs with the wallet it was connected with", async () => {
  writeState(grant("second"));
  await approve({ kind: "eth_sendTransaction", payload: { from: second.address, to: TO, value: "0x1" } });
  expect(await sender()).toBe(second.address);
});

// The default wallet is "main".
describe("a request whose site got another wallet since it arrived", () => {
  const CHANGED = { decision: "reject", error: "the wallet of this site changed, ask again" };
  const TX = { kind: "eth_sendTransaction", payload: { to: TO, value: "0x1" } };
  const MESSAGE = { kind: "personal_sign", payload: { params: [stringToHex("hello"), second.address] } };
  const TYPED = { kind: "eth_signTypedData_v4", payload: { params: [second.address, JSON.stringify({ domain: { name: "Test" }, types: { Note: [{ name: "text", type: "string" }] }, primaryType: "Note", message: { text: "hi" } })] } };
  const unsigned = () => {
    expect(chain.sent).toEqual([]);
    expect(audit().filter((e) => e.type.endsWith("_signed"))).toEqual([]);
  };

  for (const [name, body] of Object.entries({ "a transaction": TX, "a message": MESSAGE, "typed data": TYPED })) {
    test(`${name} waiting behind the connect is withdrawn`, async () => {
      writeState(grant("second"));
      const connect = await ask({ kind: "connect" });
      const r = await ask(body);
      await connect.decide("approve");
      expect((await connect.answer).accounts).toEqual([main.address]);
      expect(await r.answer).toEqual(CHANGED);
      expect(await r.decide("approve")).toBe(404);
      expect(touchId.log()).toEqual([]);
      unsigned();
    });

    test(`${name} is withdrawn when the site is disconnected`, async () => {
      writeState(grant("main"));
      const r = await ask(body);
      await call(`/connections?origin=${encodeURIComponent(SITE)}`, undefined, { method: "DELETE" });
      expect(await r.answer).toEqual(CHANGED);
      unsigned();
    });

    test(`${name} approved after the grant went away raises no Touch ID`, async () => {
      writeState(grant("second"));
      const r = await ask(body);
      writeState();
      await r.decide("approve");
      expect(await r.answer).toEqual(CHANGED);
      expect(touchId.log()).toEqual([]);
      unsigned();
    });

    test(`${name} stays unsigned when the grant moves during Touch ID`, async () => {
      touchId.hold();
      writeState(grant("second"));
      const r = await ask(body);
      await r.decide("approve");
      await until(() => touchId.log().length > 0, "Touch ID");
      writeState(grant("main"));
      touchId.touch();
      expect(await r.answer).toEqual(CHANGED);
      unsigned();
    });
  }

  test("is withdrawn when the site had no grant and gets one for another wallet", async () => {
    const r = await ask(MESSAGE);
    writeState(grant("second"));
    await r.decide("approve");
    expect(await r.answer).toEqual(CHANGED);
    unsigned();
  });

  test("is refused right away when the grant is for an address the wallet no longer has", async () => {
    writeState({ [SITE]: { ...(grant("second")[SITE] as object), address: main.address } });
    const { body } = await call("/requests", { ...TX, chainId: 8453, source: `shim:${SITE}`, origin: SITE }, { page: SITE });
    expect(body).toEqual(CHANGED);
    expect(terminal.popups).toEqual([]);
  });
});

test("a request that waits behind a connect to the same wallet signs", async () => {
  for (const sessions of [{}, grant("main")]) {
    writeState(sessions);
    const connect = await ask({ kind: "connect" });
    const r = await ask({ kind: "personal_sign", payload: { params: [stringToHex("hello"), main.address] } });
    await connect.decide("approve");
    await connect.answer;
    await r.decide("approve");
    expect((await r.answer).signature).toBe(await main.signMessage({ message: "hello" }));
  }
});

test("a request names its wallet from the start", async () => {
  writeState(grant("second"));
  const r = await ask({ kind: "eth_sendTransaction", payload: { to: TO, value: "0x1" } });
  expect((await call(`/requests/${r.id}`)).body.request.wallet).toEqual({ name: "second", address: second.address, granted: true });
});

describe("a call that carries a page's origin", () => {
  const send = (over: object, page: string) => call("/requests", { kind: "eth_sendTransaction", chainId: 8453, payload: { to: TO, value: "0x1", walletName: "second" }, ...over }, { page });

  for (const [name, over, page] of [
    ["as the command line", { source: "cli:send" }, SITE],
    ["as the window", { source: "tui:send" }, SITE],
    ["for another site", { source: "shim:https://other.example", origin: "https://other.example" }, SITE],
    ["for another site in one of the two places", { source: `shim:${SITE}`, origin: "https://other.example" }, SITE],
    ["for a site from a frame without an origin", { source: `shim:${SITE}`, origin: SITE }, "null"],
    ["from a frame without an origin, under that name", { source: "shim:null", origin: "null" }, "null"],
    ["for a site whose name begins with its own", { source: `shim:${SITE}.evil.example`, origin: SITE }, SITE],
  ] as const) {
    test(`cannot ask ${name}`, async () => {
      expect(await send(over, page)).toEqual({ status: 403, body: { error: "a page can only ask for its own origin" } });
      expect(terminal.popups).toEqual([]);
      expect((await call("/requests")).body.pending).toEqual([]);
    });
  }

  test("asks for its own", async () => {
    writeState(grant("main"));
    const answer = send({ source: `shim:${SITE}`, origin: SITE }, SITE);
    await until(() => terminal.popups.length === 1, "the popup");
    await call(`/requests/${terminal.popups[0]!.id}/decision`, { decision: "approve" });
    expect((await answer).body.txHash).toBeString();
    expect(await sender()).toBe(main.address);
  });
});

test("a relay that sends no origin header asks for the site it names", async () => {
  writeState(grant("second"));
  const answer = call("/requests", { kind: "eth_sendTransaction", chainId: 8453, source: `shim:${SITE}`, origin: SITE, payload: { to: TO, value: "0x1" } });
  await until(() => terminal.popups.length === 1, "the popup");
  await call(`/requests/${terminal.popups[0]!.id}/decision`, { decision: "approve" });
  expect((await answer).body.txHash).toBeString();
  expect(await sender()).toBe(second.address);
});

test("a wallet name in a site's transaction changes nothing", async () => {
  writeState(grant("main"));
  await approve({ kind: "eth_sendTransaction", payload: { from: main.address, to: TO, value: "0x1", walletName: "second" } });
  expect(await sender()).toBe(main.address);
  expect(touchId.log()[0]).toEndWith("(Base, main)");
});

test("a wallet name in a site's sign request changes nothing", async () => {
  writeState(grant("main"));
  const message = stringToHex("hello");
  const { signature } = await approve({ kind: "personal_sign", payload: { params: [message, main.address], walletName: "second" } });
  expect(await recoverMessageAddress({ message: "hello", signature: signature as Hex })).toBe(main.address);
});

test("a wallet name in a site's connect changes nothing", async () => {
  expect((await approve({ kind: "connect", payload: { params: [], walletName: "second" } })).accounts).toEqual([main.address]);
  expect((await call(`/session?origin=${encodeURIComponent(SITE)}`)).body.accounts).toEqual([main.address]);
});

test("a sender kura does not know cannot name a wallet either", async () => {
  await approve({ kind: "eth_sendTransaction", source: "mcp:x", payload: { to: TO, value: "0x1", walletName: "second" } });
  expect(await sender()).toBe(main.address);
});

for (const source of ["cli:send", "tui:send"]) {
  test(`a wallet named by ${source} signs`, async () => {
    await approve({ kind: "eth_sendTransaction", source, payload: { from: second.address, to: TO, value: "0x1", walletName: "second" } });
    expect(await sender()).toBe(second.address);
  });
}

test("kura send --wallet signs with that wallet, and with the default without it", async () => {
  await call("/health");
  for (const [args, address] of [[{ wallet: "second" }, second.address], [{}, main.address]] as const) {
    const before = terminal.popups.length;
    const sent = kuraSend(["0.5", "ETH", TO], args);
    await until(() => terminal.popups.length > before, "the popup");
    const popup = terminal.popups.at(-1)!;
    await call(`/requests/${popup.id}/decision`, { decision: "approve" });
    await sent;
    popup.close();
    expect(await sender()).toBe(address);
    chain.sent.length = 0;
  }
});

test("the predicted balances are those of the wallet that signs", async () => {
  writeState(grant("main"));
  await approve({ kind: "eth_sendTransaction", payload: { from: "0x00000000000000000000000000000000000000bb", to: TO, value: "0x1" } });
  await approve({ kind: "eth_sendTransaction", source: "cli:send", payload: { from: second.address, walletName: "second", to: TO, value: "0x1" } });
  expect(simulation.from).toEqual([main.address, second.address]);
});

describe("what a page may call", () => {
  const OTHER = "https://other.example";
  const CLOSED = { status: 403, body: { error: "not open to a page" } };

  test("an answer to a request comes from kura's own window only", async () => {
    writeState(grant("main"));
    const r = await ask({ kind: "personal_sign", payload: { params: [stringToHex("hello"), main.address] } });
    for (const page of [SITE, OTHER, "null"]) {
      for (const decision of ["approve", "reject"]) expect(await call(`/requests/${r.id}/decision`, { decision }, { page })).toEqual(CLOSED);
      expect(await call("/requests/reset", {}, { page })).toEqual(CLOSED);
    }
    expect((await call(`/requests/${r.id}`)).body.approved).toBe(false);
    expect(await r.decide("approve")).toBe(200);
    expect((await r.answer).signature).toBeString();
  });

  // A new route is closed until it is named here.
  const OPEN = ["DELETE /connections", "GET /session", "POST /session/chain", "POST /requests", "POST /rpc"];
  for (const { method, pattern } of ROUTES) {
    const path = pattern.source.slice(1, -1).replaceAll("\\/", "/").replace("[a-zA-Z0-9-]+", "some-id").replace("[^/]*", "trading");
    const open = OPEN.includes(`${method} ${path}`);
    test(`${method} ${path} is ${open ? "open" : "closed"}`, async () => {
      const answer = await call(path, method === "POST" ? {} : undefined, { page: SITE, method });
      if (open) expect(answer.body.error).not.toBe(CLOSED.body.error);
      else expect(answer).toEqual(CLOSED);
    });
  }

  test("all that is open is there", () => {
    expect(ROUTES.filter((r) => r.page).map((r) => `${r.method} ${r.pattern.source.slice(1, -1).replaceAll("\\/", "/")}`).sort()).toEqual([...OPEN].sort());
  });

  test("a request that leaves its origin out is shown under the page's own", async () => {
    writeState(grant("main"));
    const answer = call("/requests", { kind: "eth_sendTransaction", chainId: 8453, source: `shim:${SITE}`, payload: { to: TO, value: "0x1" } }, { page: SITE });
    await until(() => terminal.popups.length === 1, "the popup");
    const id = terminal.popups[0]!.id;
    expect((await call(`/requests/${id}`)).body.request.payload.origin).toBe(SITE);
    await call(`/requests/${id}/decision`, { decision: "reject" });
    await answer;
  });

  test("a name that leads to this Mac is not the wallet's address, and nothing it answers is kept", async () => {
    const { base, init } = await startDaemon();
    const headers = init.headers as Record<string, string>;
    const strange = await fetch(`${base}/wallets`, { ...init, headers: { ...headers, Host: "evil.example" } });
    expect([strange.status, await strange.json()]).toEqual([421, { error: "unknown host" }]);
    const own = await fetch(`${base}/wallets`, init);
    expect([own.status, own.headers.get("cache-control")]).toEqual([200, "no-store"]);
  });

  test("its own grant is open, another site's is not", async () => {
    writeState({ ...grant("main") });
    const own = encodeURIComponent(SITE);
    expect((await call(`/session?origin=${own}`, undefined, { page: SITE })).body.accounts).toEqual([main.address]);
    expect(await call(`/session?origin=${own}`, undefined, { page: OTHER })).toEqual(CLOSED);
    expect(await call(`/connections?origin=${own}`, undefined, { page: OTHER, method: "DELETE" })).toEqual(CLOSED);
    expect((await call("/session/chain", { origin: SITE, chainId: 1 }, { page: OTHER })).status).toBe(403);
    expect((await call("/session/chain", { origin: SITE, chainId: 8453 }, { page: SITE })).body.persisted).toBe(true);
    expect((await call(`/session?origin=${own}`)).body.accounts).toEqual([main.address]);
    expect((await call(`/connections?origin=${own}&via=dapp`, undefined, { page: SITE, method: "DELETE" })).status).toBe(200);
    expect((await call(`/session?origin=${own}`)).body.accounts).toEqual([]);
  });

  test("kura's own tools, which send no origin, reach everything as before", async () => {
    for (const path of ["/requests", "/wallets", "/connections", "/audit", "/events"]) expect((await call(path)).status).toBe(200);
  });
});
