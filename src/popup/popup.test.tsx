import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ask, grant, settle, simulation, startDaemon, TALL_TOKEN, until, wallets, writeState } from "../testing/stand-ins.ts";
import { testRender } from "@opentui/solid";
import { stringToHex } from "viem";
import { encodeErc20Transfer } from "../core/decode-tx.ts";
import { fetchRequest, Popup } from "./index.tsx";

beforeEach(settle);
afterEach(settle);

const TOKEN = "0x00000000000000000000000000000000000000cc";
let open: Awaited<ReturnType<typeof testRender>> | undefined;
afterEach(() => { open?.renderer.destroy(); open = undefined; });

// The popup of a request in the daemon, drawn into memory.
async function show(body: Parameters<typeof ask>[0], size = { width: 110, height: 34 }) {
  const request = await ask(body);
  const { base, init } = await startDaemon();
  const load = () => fetchRequest(`${base}/requests/${request.id}`, init);
  const first = await load();
  if (!first || first === "gone") throw new Error("request not listed");
  const seen = { gone: 0, decided: [] as string[] };
  open = await testRender(() => (
    <Popup
      initial={first}
      fetchLatest={load}
      fetchFees={async () => null}
      onDecide={async (d) => { seen.decided.push(d); }}
      onGone={() => { seen.gone += 1; }}
    />
  ), size);
  const screen = async () => { await open!.renderOnce(); return open!.captureCharFrame(); };
  return { request, seen, screen, press: async (key: string) => { open!.mockInput.pressKey(key as never); await Bun.sleep(20); return screen(); } };
}

const message = (text: string) => ({ kind: "personal_sign", payload: { params: [text, wallets.main.address] } });
const typed = (data: object) => ({ kind: "eth_signTypedData_v4", chainId: 8453, payload: { params: [wallets.main.address, JSON.stringify(data)] } });

describe("a popup whose request is gone", () => {
  for (const [name, body] of Object.entries({
    "a message": message(stringToHex("hello")),
    "a transaction": { kind: "eth_sendTransaction", payload: { to: TOKEN, value: "0x1" } },
  })) {
    test(`closes when the caller of ${name} left`, async () => {
      const p = await show(body);
      await Bun.sleep(700);
      expect(p.seen.gone).toBe(0);
      p.request.leave();
      await until(() => p.seen.gone === 1, "the popup closing");
      expect(await p.screen()).toContain("request withdrawn, closing");
      await p.press("a");
      await Bun.sleep(1_100);
      expect(p.seen).toEqual({ gone: 1, decided: [] });
    });
  }

  test("stays when the daemon does not answer", async () => {
    expect(await fetchRequest("http://127.0.0.1:1/requests/x", {})).toBeNull();
  });

  test("leaves closing to the decision once there is one", async () => {
    const p = await show(message(stringToHex("hello")));
    await p.press("a");
    await p.request.decide("approve");
    await p.request.answer;
    await Bun.sleep(400);
    expect(p.seen).toEqual({ gone: 0, decided: ["approve"] });
  });
});

describe("a message", () => {
  test("is shown as text when it is text", async () => {
    expect(await (await show(message(stringToHex("Sign in to dapp.example")))).screen()).toContain("Sign in to dapp.example");
  });

  test("is shown as bytes when it is not", async () => {
    const hash = "0xd9f2ff8c00a1b3e4957fe0c3a2b18455ffeeddccbbaa99887766554433221100";
    const p = await show(message(hash));
    const frame = await p.screen();
    expect(frame).toContain("raw bytes (32)");
    expect(frame).toContain(hash);
  });

  test("shows characters that hide or turn around others", async () => {
    expect(await (await show(message(stringToHex("pay \u202eecila\u0007")))).screen()).toContain("pay \\u202eecila\\u0007");
  });

  // Each of these ends in END, and is longer than the popup.
  const LONG = {
    "80 line breaks": `Sign in to dapp.example${"\n".repeat(80)}END`,
    "long lines": `${"a ".repeat(3_000)}END`,
    "wide characters": `${"你好".repeat(800)}END`,
    "symbols": `${"\u2764\u2622".repeat(800)}END`,
    "tabs": `Sign in${"\t".repeat(3_000)}END`,
  };
  for (const [name, text] of Object.entries(LONG)) {
    for (const size of [{ width: 110, height: 34 }, { width: 60, height: 16 }]) {
      test(`with ${name} says that it goes on and shows the rest, at ${size.width} by ${size.height}`, async () => {
        const p = await show(message(stringToHex(text)), size);
        let out = await p.screen();
        expect(out).toMatch(/\d+ more lines, press \[tab\] to read them/);
        expect(out).toContain("sign request:");
        expect(out).toContain("[a] approve");
        expect(out).not.toContain("END");
        for (const keys of [["\t"], ["e"]]) {
          for (const key of keys) out = await p.press(key);
          const rows = Number(/\/ (\d+)/.exec(out)![1]);
          expect(out).not.toContain("END");
          for (let i = 0; i < rows; i++) open!.mockInput.pressKey("j");
          await Bun.sleep(50);
          expect(await p.screen()).toContain("END");
          out = await p.press("g");
        }
      });
    }
  }

  test("keeps the notice next to a site with a long name in a small popup", async () => {
    const site = `https://${["a", "b", "c", "d"].map((c) => c.repeat(55)).join(".")}.example`;
    for (const height of [14, 16, 18, 20, 24, 28]) {
      const p = await show({ ...message(stringToHex(`one${"\n".repeat(9)}END`)), source: `shim:${site}` }, { width: 70, height });
      const out = await p.screen();
      expect(out).toContain("wallet main");
      if (!out.includes("END")) expect(out).toMatch(/\d+ more lines?, press \[tab\]/);
      open!.renderer.destroy();
      open = undefined;
    }
  });

  test("that fits is shown whole, blank lines too, without a notice", async () => {
    const out = await (await show(message(stringToHex("one\n\n\nfour\nfive")))).screen();
    expect(out.split("\n").map((l) => l.trim()).join("\n")).toContain("sign request:\none\n\n\nfour\nfive\n");
    expect(out).not.toContain("more line");
  });
});

test("the popup names the wallet that signs", async () => {
  writeState(grant("second"));
  expect(await (await show(message(stringToHex("hello")))).screen()).toContain("wallet second");
});

test("many balance rows leave the wallet, the ETH and the risk readable", async () => {
  const request = { id: "abcdef01", kind: "eth_sendTransaction" as const, source: `shim:https://dapp.example`, chainId: 8453, createdAt: 0, payload: { to: TOKEN, value: "0x4563918244f40000" }, wallet: { name: "main", granted: true } };
  const diffs = [{ token: "native", symbol: "ETH", decimals: 18, delta: "-5000000000000000000" }, ...Array.from({ length: 60 }, (_, i) => ({ token: `0x${i}`, symbol: "GIFT", decimals: 0, delta: "1" }))];
  const detail = { request, simulation: { ok: true, diffs }, risk: { level: "danger" as const, findings: [] }, enriched: true };
  for (const height of [18, 28, 34]) {
    open = await testRender(() => <Popup initial={detail} fetchLatest={async () => null} fetchFees={async () => null} onDecide={async () => {}} onGone={() => {}} />, { width: 100, height });
    await open.renderOnce();
    const out = open.captureCharFrame();
    for (const text of ["wallet main", "sends 5 ETH with this call", "OUT -5 ETH", "[DANGER]", "[a] approve"]) expect(out).toContain(text);
    open.renderer.destroy();
    open = undefined;
  }
});

describe("ETH that goes out with a contract call", () => {
  const call = (to: string) => ({ kind: "eth_sendTransaction", payload: { to, data: encodeErc20Transfer(wallets.second.address, 1_000_000n), value: "0x4563918244f40000" } });
  const frame = async (p: Awaited<ReturnType<typeof show>>, text: string) => {
    let out = "";
    await until(async () => (out = await p.screen()).includes(text), text);
    return out;
  };

  test("is shown from the start, before the simulation is through", async () => {
    simulation.gate.hold();
    const p = await show(call(TOKEN));
    expect(await p.screen()).toContain("sends 5 ETH with this call");
    const out = await frame(p, "Transfer 1 USD8453");
    expect(out).toContain("sends 5 ETH with this call");
    expect(out).toContain("simulating...");
  });

  test("is shown when the simulation fails", async () => {
    simulation.reason = `no${"\n".repeat(80)}`;
    const out = await frame(await show(call(TOKEN)), "simulation failed: no");
    expect(out).toContain("sends 5 ETH with this call");
    expect(out).toContain("[DANGER]");
  });

  test("is shown next to a token whose symbol has many lines", async () => {
    const out = await frame(await show(call(TALL_TOKEN)), "Transfer 1 TALL to");
    expect(out).toContain("sends 5 ETH with this call");
  });

  test("is not repeated for a plain send", async () => {
    const out = await frame(await show({ kind: "eth_sendTransaction", payload: { to: TOKEN, value: "0x4563918244f40000" } }), "Send 5 ETH to");
    expect(out).not.toContain("with this call");
  });
});

describe("typed data", () => {
  const permit = (chainId?: number, domainType?: object[]) => ({
    domain: { name: "Test USD", ...(chainId === undefined ? {} : { chainId }), verifyingContract: TOKEN },
    types: { ...(domainType ? { EIP712Domain: domainType } : {}), Permit: [{ name: "spender", type: "address" }, { name: "value", type: "uint256" }] },
    primaryType: "Permit",
    message: { spender: "0x00000000000000000000000000000000000000dd", value: "5000000" },
  });
  const frame = async (data: object, text: string) => {
    const p = await show(typed(data));
    let out = "";
    await until(async () => (out = await p.screen()).includes(text), text);
    return out;
  };

  test("on the chain of the site", async () => {
    expect(await frame(permit(8453), "USD8453 permit: approve 5 to")).toContain("chain Base (8453)");
  });

  test("shows the chain and the token the signature is for, not the site's", async () => {
    const out = await frame(permit(1), "USD1 permit: approve 5 to");
    expect(out).toContain("chain Ethereum (1)");
    expect(out).not.toContain("Base");
  });

  test("shows a chain kura does not know by its number", async () => {
    expect(await frame(permit(999), "permit: approve")).toContain("chain 999");
  });

  test("without a chain says it holds on any", async () => {
    expect(await frame(permit(), "USD8453 permit: approve 5 to")).toContain("chain any (none in the signature)");
  });

  test("ignores a chain that the domain type leaves out of the signature", async () => {
    const out = await frame(permit(1, [{ name: "name", type: "string" }, { name: "verifyingContract", type: "address" }]), "permit: approve");
    expect(out).toContain("chain any (none in the signature)");
  });

  for (const [view, keys] of Object.entries({ calldata: ["\t"], expanded: ["\t", "e"] })) {
    test(`scrolls to the end of long values in the ${view} view`, async () => {
      const p = await show(typed({ ...permit(1), message: { notes: Array(20).fill("x"), last: `${"a".repeat(220)}END` } }));
      let out = "";
      for (const key of keys) out = await p.press(key);
      expect(out).not.toContain("END");
      for (let i = 0; i < 60 && !out.includes("END"); i++) out = await p.press("j");
      expect(out).toContain("END");
    });
  }
});
