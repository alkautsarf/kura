import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ask, empty, flagged, grant, NFT, plain, settle, simulation, startDaemon, TALL_TOKEN, topic, TRANSFER, until, wallets, writeState } from "../testing/stand-ins.ts";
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
async function show(body: Parameters<typeof ask>[0], size = { width: 110, height: 34 }, settleMs = 0) {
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
      settleMs={settleMs}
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

test("a popup that just opened takes no approval: the key may have been meant for the one before", async () => {
  const p = await show(message(stringToHex("hello")), undefined, 400);
  expect(await p.press("a")).toContain("just opened, press [a] again");
  expect(p.seen.decided).toEqual([]);
  await Bun.sleep(450);
  await p.press("a");
  expect(p.seen.decided).toEqual(["approve"]);
});

for (const [name, draw] of Object.entries({
  "has its new size": () => { open!.resize(134, 23); },
  "was told that it changes": () => { process.emit("SIGWINCH", "SIGWINCH"); },
})) {
  test(`a popup that is only now drawn, and ${name}, counts as just opened`, async () => {
    const p = await show(message(stringToHex("hello")), { width: 40, height: 10 }, 400);
    await Bun.sleep(450);
    draw();
    await p.press("a");
    expect(p.seen.decided).toEqual([]);
    await Bun.sleep(450);
    await p.press("a");
    expect(p.seen.decided).toEqual(["approve"]);
  });
}

describe("the risk", () => {
  const SPENDER = "0x00000000000000000000000000000000000000dd";
  const permit = (value: string) => typed({
    domain: { name: "Test USD", chainId: 8453, verifyingContract: TOKEN },
    types: { Permit: [{ name: "spender", type: "address" }, { name: "value", type: "uint256" }] },
    primaryType: "Permit",
    message: { spender: SPENDER, value },
  });
  const approve = (amount: bigint) => ({ kind: "eth_sendTransaction", payload: { to: TOKEN, data: `0x095ea7b3${topic(SPENDER).slice(2)}${amount.toString(16).padStart(64, "0")}` } });
  const send = { kind: "eth_sendTransaction", payload: { to: TOKEN, data: encodeErc20Transfer(SPENDER, 1_000_000n) } };
  const all = { kind: "eth_sendTransaction", payload: { to: NFT, data: `0xa22cb465${topic(SPENDER).slice(2)}${"1".padStart(64, "0")}` } };
  const frame = async (body: Parameters<typeof show>[0], text: string) => {
    const p = await show(body);
    let out = "";
    await until(async () => (out = await p.screen()).includes(text), text);
    return out;
  };
  for (const [name, body, id, level] of [
    ["of a permit without a limit", permit((2n ** 256n - 1n).toString()), "unlimited-approval", "REVIEW"],
    ["of a permit next to it", permit((2n ** 256n - 2n).toString()), "unlimited-approval", "REVIEW"],
    ["of a permit whose amount cannot be read", permit("much"), "unknown-approval", "REVIEW"],
    ["of an approval of 160 bits", approve(2n ** 160n - 1n), "unlimited-approval", "REVIEW"],
    ["of a whole NFT collection", all, "unlimited-approval", "REVIEW"],
    ["of tokens for a new address", send, "new-recipient", "REVIEW"],
  ] as const) {
    test(name, async () => expect(await frame(body, id)).toContain(`[${level}]`));
  }

  test("of a spender that is a plain address, or known for stealing", async () => {
    for (const body of [permit("5"), approve(5n), all]) {
      plain.add(SPENDER);
      expect(await frame(body, "approve-to-eoa")).toContain("[DANGER]");
      plain.clear();
      flagged.add(SPENDER);
      expect(await frame(body, "spender-flagged")).toContain("[DANGER]");
      await settle();
    }
  });

  test("of a spender is that on the chain of the signature", async () => {
    empty.add(1);
    expect(await frame({ ...permit("5"), chainId: 1 }, "[OK]")).not.toContain("approve-to-eoa");
    await settle();
    empty.add(8453);
    expect(await frame({ ...permit("5"), chainId: 1 }, "approve-to-eoa")).toContain("[DANGER]");
  });

  test("of a token that is a trap, also when it is sent", async () => {
    flagged.add(TOKEN);
    expect(await frame(send, "token-flagged")).toContain("[DANGER]");
  });

  test("of an address that was sent to before", async () => {
    const r = await ask(send);
    await r.decide("approve");
    expect((await r.answer).txHash).toBeString();
    expect(await frame(send, "[OK]")).not.toContain("new-recipient");
  });
});

test("an NFT that leaves the wallet is shown, whichever way its contract says so", async () => {
  const me = wallets.main.address, word = (n: bigint) => n.toString(16).padStart(64, "0");
  simulation.logs = [
    { address: NFT, topics: [TRANSFER, topic(me), topic(TOKEN), `0x${word(1234n)}`] },
    { address: NFT, topics: ["0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62", topic(TOKEN), topic(me), topic(TOKEN)], data: `0x${word(77n)}${word(3n)}` },
    { address: NFT, topics: ["0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb", topic(TOKEN), topic(TOKEN), topic(me)], data: `0x${[64n, 128n, 1n, 88n, 1n, 2n].map(word).join("")}` },
    { address: NFT, topics: ["0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62", topic(TOKEN), topic(me), topic(TOKEN)], data: "0x12" },
  ];
  const p = await show({ kind: "eth_sendTransaction", payload: { to: TOKEN, data: "0x4e71d92d" } });
  let out = "";
  await until(async () => (out = await p.screen()).includes("OUT"), "what goes out");
  for (const row of ["OUT -1 APES #1234", "OUT -3 APES #77", "IN +2 APES #88"]) expect(out.replace(/ +/g, " ")).toContain(row);
});

test("what goes out and does not fit is counted, and can be read", async () => {
  const request = { id: "abcdef01", kind: "eth_sendTransaction" as const, source: "shim:https://dapp.example", chainId: 8453, createdAt: 0, payload: { to: TOKEN }, wallet: { name: "main", address: wallets.main.address, granted: false } };
  const diffs = [...Array.from({ length: 30 }, (_, i) => ({ token: `0x${i}`, symbol: "JUNK", decimals: 0, delta: "-1" })), { token: TOKEN, symbol: "USDC", decimals: 6, delta: "-5000000000" }, { token: "0xff", symbol: "GIFT", decimals: 0, delta: "1" }];
  const semantic = { kind: "contract" as const, description: "Call claim on 0x0000...00cc", selector: "0x4e71d92d" as const, contract: { address: TOKEN as `0x${string}` } };
  const detail = { request, semantic, simulation: { ok: true, diffs, gasUsed: "21000" }, risk: { level: "safe" as const, findings: [] }, enriched: true };
  for (const height of [20, 24, 34]) {
    open = await testRender(() => <Popup initial={detail} fetchLatest={async () => null} fetchFees={async () => null} onDecide={async () => {}} onGone={() => {}} />, { width: 100, height });
    const screen = async () => { await open!.renderOnce(); return open!.captureCharFrame(); };
    let out = await screen();
    const junk = () => out.split("JUNK").length - 1;
    expect(junk()).toBeGreaterThan(0);
    expect(out).toContain(`${31 - junk()} more out, 1 more in, [j/k] scroll`);
    for (const text of ["wallet main", "Call claim", "gas", "[OK]", "[a] approve"]) expect(out).toContain(text);
    for (let i = 0; i < 40; i++) open.mockInput.pressKey("j");
    await Bun.sleep(30);
    let seen = "";
    for (let i = 0; i < 6; i++) {
      seen += await screen();
      open.mockInput.pressKey("k");
      await Bun.sleep(10);
    }
    expect(seen).toContain("+1 GIFT");
    open.renderer.destroy();
    open = undefined;
  }
});

test("a balance row is one row, whatever its token calls itself, and has its address", async () => {
  const request = { id: "abcdef01", kind: "eth_sendTransaction" as const, source: "shim:https://dapp.example", chainId: 8453, createdAt: 0, payload: { to: TOKEN }, wallet: { name: "main", address: wallets.main.address, granted: false } };
  const diffs = [
    ...Array.from({ length: 3 }, () => ({ token: "0x00000000000000000000000000000000000000c1", symbol: "x".repeat(40), decimals: 255, delta: "-1" })),
    { token: "0x00000000000000000000000000000000000000c2", symbol: "BIG", decimals: 0, delta: `-${"9".repeat(77)}` },
    { token: TOKEN, symbol: "USDC", decimals: 6, delta: "-5000000000", usd: 5000 },
  ];
  for (const width of [60, 120]) {
    open = await testRender(() => <Popup initial={{ request, simulation: { ok: true, diffs }, risk: { level: "safe" as const, findings: [] }, enriched: true }} fetchLatest={async () => null} fetchFees={async () => null} onDecide={async () => {}} onGone={() => {}} />, { width, height: 24 });
    await open.renderOnce();
    const out = open.captureCharFrame().split("\n").filter((l) => l.includes("OUT"));
    expect(out).toHaveLength(5);
    expect(out[4]!.replace(/ +/g, " ")).toContain("OUT -5000 USDC (0x0000...00cc) ($-5000.00)");
    expect(out[3]).toContain("about 9.999e76 BIG");
    for (const row of out.slice(0, 3)) expect(row).toContain("(0x0000...00c1)");
    open.renderer.destroy();
    open = undefined;
  }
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
