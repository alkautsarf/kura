import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ask, empty, flagged, grant, NFT, plain, settle, simulation, startDaemon, TALL_TOKEN, topic, TRANSFER, until, wallets, web, writeState } from "../testing/stand-ins.ts";
import { testRender } from "@opentui/solid";
import { encodeAbiParameters, encodeFunctionData, parseAbi, stringToHex } from "viem";
import { encodeErc20Transfer } from "../core/decode-tx.ts";
import { fetchRequest, Popup } from "./index.tsx";
import type { FeeData, Held, PendingDetail } from "./question.ts";

beforeEach(settle);
afterEach(settle);

const TOKEN = "0x00000000000000000000000000000000000000cc";
let open: Awaited<ReturnType<typeof testRender>> | undefined;
afterEach(() => { open?.renderer.destroy(); open = undefined; });

interface More { size?: { width: number; height: number }; settleMs?: number; quietMs?: number; patienceMs?: number; fees?: FeeData; held?: Held; fails?: string }
// The popup of what a daemon says, drawn into memory.
async function draw(initial: PendingDetail, load: () => Promise<PendingDetail | "gone" | null>, { size = { width: 110, height: 34 }, settleMs = 0, quietMs = 0, patienceMs, fees, held = {}, fails }: More = {}) {
  open?.renderer.destroy();
  const seen = { gone: 0, closed: 0, decided: [] as string[] };
  open = await testRender(() => (
    <Popup
      initial={initial} fetchLatest={load} fetchFees={async () => fees ?? null} fetchHeld={async () => held}
      onDecide={async (d) => { seen.decided.push(d); if (fails) throw new Error(fails); }}
      onGone={() => { seen.gone += 1; }} onClose={() => { seen.closed += 1; }}
      settleMs={settleMs} quietMs={quietMs} patienceMs={patienceMs}
    />
  ), size);
  // What stands on the screen, with one space where there are more.
  const screen = async () => { await open!.renderOnce(); await Bun.sleep(1); await open!.renderOnce(); return open!.captureCharFrame().replace(/ +/g, " "); };
  const press = async (key: string) => { open!.mockInput.pressKey(key as never); await Bun.sleep(5); return screen(); };
  const type = async (keys: string, ms = 45) => { for (const key of keys) { await Bun.sleep(ms); await press(key); } return screen(); };
  // Everything the question says, down to its end.
  const read = async () => {
    let out = await screen(), all = out;
    for (let i = 0; i < 900 && out.includes("Read the rest first"); i++) all += out = await press("j");
    return all;
  };
  const says = async (text: string) => {
    let out = "";
    await until(async () => (out = await screen()).includes(text), text);
    return out;
  };
  await screen();
  return { seen, screen, press, type, read, says };
}
// The popup of a request in the daemon.
async function show(body: Parameters<typeof ask>[0], more?: More) {
  const request = await ask(body);
  const { base, init } = await startDaemon();
  const load = () => fetchRequest(`${base}/requests/${request.id}`, init);
  const first = await load();
  if (!first || first === "gone") throw new Error("request not listed");
  return { request, ...(await draw(first, load, more)) };
}

const message = (text: string) => ({ kind: "personal_sign", payload: { params: [text, wallets.main.address] } });
const typed = (data: object) => ({ kind: "eth_signTypedData_v4", chainId: 8453, payload: { params: [wallets.main.address, JSON.stringify(data)] } });
const detail = (more: Partial<PendingDetail> = {}, payload: object = { to: TOKEN }): PendingDetail => ({
  request: { id: "abcdef01", kind: "eth_sendTransaction", source: "shim:https://dapp.example", chainId: 8453, createdAt: 0, payload, wallet: { name: "main", address: wallets.main.address, granted: false } },
  semantic: { kind: "contract", description: "Call claim on 0x0000...00cc", selector: "0x4e71d92d", contract: { address: TOKEN } },
  simulation: { ok: true, diffs: [], gasUsed: "21000" }, risk: { level: "safe", findings: [] }, enriched: true, ...more,
});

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
      expect(await p.screen()).toContain("The question was taken back. Nothing was signed.");
      await p.press("a");
      await Bun.sleep(1_100);
      expect(p.seen).toEqual({ gone: 1, closed: 0, decided: [] });
    });
  }

  test("stays when the daemon does not answer", async () => {
    expect(await fetchRequest("http://127.0.0.1:1/requests/x", {})).toBeNull();
  });

  test("leaves closing to the decision once there is one", async () => {
    const p = await show(message(stringToHex("hello")));
    expect(await p.press("a")).toContain("Approved. Touch ID is asked now.");
    await p.request.decide("approve");
    await p.request.answer;
    await Bun.sleep(400);
    expect(p.seen).toEqual({ gone: 0, closed: 0, decided: ["approve"] });
  });
});

describe("a message", () => {
  test("is shown as text when it is text", async () => {
    expect(await (await show(message(stringToHex("Sign in to dapp.example")))).screen()).toContain("Sign in to dapp.example");
  });

  test("is shown as bytes when it is not", async () => {
    const hash = "0xd9f2ff8c00a1b3e4957fe0c3a2b18455ffeeddccbbaa99887766554433221100";
    const frame = await (await show(message(hash))).screen();
    expect(frame).toContain("What you sign: 32 raw bytes, not a text");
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
    for (const [width, height] of [[110, 34], [60, 16], [40, 10]] as const) {
      test(`with ${name} is signed only when all of it was read, at ${width} by ${height}`, async () => {
        const p = await show(message(stringToHex(text)), { size: { width, height } });
        for (const keys of ["", "a", "ga", "jag"]) {
          for (const key of keys) await p.press(key);
          const out = await p.screen();
          for (const s of ["Read the rest first", "r Reject"]) expect(out).toContain(s);
          expect(out).not.toContain("END");
        }
        expect(p.seen.decided).toEqual([]);
        expect(await p.read()).toContain("END");
        await p.press("a");
        expect(p.seen.decided).toEqual(["approve"]);
      });
    }
  }

  test("is all there as raw data too, which is not what counts as read", async () => {
    const p = await show(message(stringToHex(LONG["long lines"])));
    for (const key of ["\t", "e"]) {
      let out = await p.press(key);
      expect(out).toContain("Back, read the rest first");
      expect(out).not.toContain("END");
      for (let i = 0; i < 100 && !out.includes("END"); i++) out = await p.press("j");
      expect(out).toContain("END");
      await p.press("a");
      expect(await p.press("g")).not.toContain("END");
    }
    expect(p.seen.decided).toEqual([]);
    expect(await p.press("\t")).toContain("What you sign");
  });

  test("next to a site with a long name keeps everything, however small the popup", async () => {
    const site = ["a", "b", "c", "d"].map((c) => c.repeat(55)).join(".");
    for (const height of [8, 14, 16, 18, 20, 24, 28]) {
      const p = await show({ ...message(stringToHex(`one${"\n".repeat(9)}END`)), source: `shim:https://${site}.example` }, { size: { width: 70, height } });
      const out = await p.read();
      expect(out).toContain("main wallet");
      expect(out).toContain("END");
      expect(out.replace(/\s/g, "")).toContain(`${site}.example`);
    }
  });

  test("that fits is shown whole, blank lines too", async () => {
    const out = await (await show(message(stringToHex("one\n\n\nfour\n  five")))).screen();
    expect(out.split("\n").map((l) => l.trim()).join("\n")).toContain("What you sign\none\n\n\nfour\nfive\n");
    expect(out).toContain("a Sign with Touch ID");
  });
});

describe("a key that was meant for something else", () => {
  test("does not answer a popup that just opened", async () => {
    const p = await show(message(stringToHex("hello")), { settleMs: 400 });
    expect(await p.press("a")).toContain("a One moment");
    await p.press("r");
    expect(p.seen.decided).toEqual([]);
    await Bun.sleep(450);
    expect(await p.screen()).toContain("a Sign with Touch ID");
    await p.press("a");
    expect(p.seen.decided).toEqual(["approve"]);
  });

  for (const [name, change] of Object.entries({
    "has its new size": () => { open!.resize(134, 23); },
    "was told that it changes": () => { process.emit("SIGWINCH", "SIGWINCH"); },
  })) {
    test(`does not answer one that is only now drawn, and ${name}`, async () => {
      const p = await show(message(stringToHex("hello")), { size: { width: 60, height: 20 }, settleMs: 400 });
      await Bun.sleep(450);
      change();
      await p.press("a");
      expect(p.seen.decided).toEqual([]);
      await Bun.sleep(200);
      await p.press("a");
      expect(p.seen.decided).toEqual([]);
      await Bun.sleep(450);
      await p.press("a");
      expect(p.seen.decided).toEqual(["approve"]);
    });
  }

  test("does not answer one whose size changed and changed back, until all of it is written anew", async () => {
    const p = await show(message(stringToHex("hello")));
    const r = open!.renderer as unknown as { lib: { render: (to: unknown, whole: boolean) => void } }, render = r.lib.render, whole: boolean[] = [];
    r.lib.render = (to, all) => { whole.push(all); render.call(r.lib, to, all); };
    try {
      // The renderer sees the size it has and draws nothing.
      process.emit("SIGWINCH", "SIGWINCH");
      for (const key of ["a", "j", "a"]) await p.press(key);
      expect(p.seen.decided).toEqual([]);
      expect(whole).not.toContain(true);
      await Bun.sleep(200);
      await p.screen();
      expect(whole).toContain(true);
      await p.press("a");
      expect(p.seen.decided).toEqual(["approve"]);
    } finally { r.lib.render = render; }
  });

  test("needs what was read before such a change to be read again", async () => {
    const p = await show(message(stringToHex(`${"line\n".repeat(60)}END`)));
    expect(await p.read()).toContain("END");
    process.emit("SIGWINCH", "SIGWINCH");
    await Bun.sleep(200);
    expect(await p.screen()).toContain("Read the rest first");
    await p.press("a");
    expect(p.seen.decided).toEqual([]);
  });

  for (const answer of ["a", "r", "ESCAPE"]) {
    test(`does not answer right after another key: ${answer}`, async () => {
      const p = await draw(detail(), async () => null, { quietMs: 1_000 });
      for (const key of ["x", answer]) await p.press(key);
      await Bun.sleep(150);
      expect(await p.press(answer)).toContain("One moment");
      expect(p.seen.decided).toEqual([]);
      await Bun.sleep(1_050);
      await p.press(answer);
      await Bun.sleep(30);
      expect(p.seen.decided).toEqual([answer === "a" ? "approve" : "reject"]);
    });
  }

  test("does not answer together with ctrl", async () => {
    const p = await draw(detail(), async () => null);
    open!.mockInput.pressKey("a", { ctrl: true });
    await p.screen();
    expect(p.seen.decided).toEqual([]);
  });
});

describe("something new", () => {
  const finding = (n: number, level: "review" | "danger" = "review") => ({ id: `f${n}`, level, message: `finding number ${n}` });

  test("takes the yes away until it was read", async () => {
    let now = detail({ risk: undefined, simulation: undefined });
    const p = await draw(now, async () => now, { size: { width: 60, height: 14 } });
    await p.read();
    expect(await p.screen()).toContain("The checks first");
    now = detail({ risk: { level: "review", findings: [finding(1), finding(2)] } });
    // He is at the end, the findings stand further up.
    await p.says("Read the rest first");
    await p.press("a");
    expect(p.seen.decided).toEqual([]);
    expect(await p.read()).toContain("finding number 2");
    await p.press("a");
    expect(p.seen.decided).toEqual(["approve"]);
  });

  test("that is on the screen takes no answer for a moment", async () => {
    let now = detail({ risk: undefined });
    const p = await draw(now, async () => now, { settleMs: 400 });
    await Bun.sleep(450);
    expect(await p.screen()).toContain("still checking");
    now = detail({ risk: { level: "review", findings: [finding(1)] } });
    await p.says("finding number 1");
    await p.press("a");
    expect(p.seen.decided).toEqual([]);
    await Bun.sleep(450);
    await p.press("a");
    expect(p.seen.decided).toEqual(["approve"]);
  });

  test("a danger that comes late still needs its YES", async () => {
    let now = detail({ risk: undefined });
    const p = await draw(now, async () => now);
    expect(await p.press("a")).toContain("Your yes after the checks");
    now = detail({ risk: { level: "danger", findings: [finding(1, "danger")] } });
    await p.says("Approve by typing YES");
    expect(await p.press("a")).toContain("Type YES");
    expect(p.seen.decided).toEqual([]);
  });

  test("a warning told early holds, also when the other checks never come", async () => {
    const now = detail({ risk: undefined, warned: finding(1, "danger") }), p = await draw(now, async () => now, { patienceMs: 300 });
    await p.says("the checks could not be done");
    expect(await p.says("Approve by typing YES")).toContain(finding(1, "danger").message);
    await p.press("a");
    expect(p.seen.decided).toEqual([]);
  });

  test("checks that never come leave the decision to him, and it says so", async () => {
    const now = detail({ risk: undefined }), p = await draw(now, async () => now, { patienceMs: 300 });
    await p.press("a");
    expect(p.seen.decided).toEqual([]);
    expect(await p.says("the checks could not be done")).toContain("a Approve with Touch ID");
    await p.press("a");
    expect(p.seen.decided).toEqual(["approve"]);
  });

  test("a no that is pressed again and again counts as soon as it may", async () => {
    const p = await draw(detail(), async () => null, { quietMs: 300 });
    await p.press("x");
    for (let n = 0; n < 6; n++) { await p.press("r"); if (n < 2) expect(p.seen.decided).toEqual([]); await Bun.sleep(80); }
    expect(p.seen.decided).toEqual(["reject"]);
  });

  test("ends a YES that was begun", async () => {
    const danger = (n: number) => detail({ risk: { level: "danger", findings: [finding(n, "danger")] } });
    let now: PendingDetail = { ...danger(1), risk: undefined };
    const p = await draw(now, async () => now);
    now = danger(1);
    await p.says("DANGER");
    expect(await p.type("aYE")).toContain("Type YES YE_");
    open!.resize(100, 34);
    await Bun.sleep(150);
    expect(await p.screen()).toContain("Approve by typing YES");
    await p.type("S");
    expect(p.seen.decided).toEqual([]);
  });
});

describe("a danger", () => {
  const danger = detail({ risk: { level: "danger", findings: [{ id: "x", level: "danger", message: "known for stealing" }] } });
  const start = async (more?: More) => {
    const p = await draw(danger, async () => null, more);
    expect(await p.read()).toContain("known for stealing");
    expect(await p.screen()).toContain("Approve by typing YES");
    return p;
  };

  test("takes a YES in capitals, letter by letter", async () => {
    const p = await start();
    expect(await p.type("aYE")).toContain("Type YES YE_");
    expect(p.seen.decided).toEqual([]);
    await p.type("S");
    expect(p.seen.decided).toEqual(["approve"]);
  });
  test("takes no small letters, no paste and no other word", async () => {
    for (const [keys, ms] of [["ayes", 45], ["aYYS", 45], ["aaa", 45]] as const) {
      const p = await start();
      await p.type(keys, ms);
      expect(p.seen.decided).toEqual([]);
    }
    for (const size of [undefined, { width: 40, height: 10 }]) {
      const p = await start({ size });
      await p.press("a");
      for (const key of "YESYES") open!.mockInput.pressKey(key);
      await open!.mockInput.pasteBracketedText("YES");
      expect(await p.screen()).toMatch(/Type (YES|it) ___/);
      expect(p.seen.decided).toEqual([]);
    }
  });
  test("is rejected with one key, also in the middle of the word", async () => {
    const p = await start();
    expect(await p.type("aYr")).toContain("Rejected.");
    expect(p.seen.decided).toEqual(["reject"]);
  });
  test("takes no yes in the middle of a hold", async () => {
    const p = await start({ quietMs: 200 });
    await Bun.sleep(230);
    for (let i = 0; i < 5; i++) await p.type("Y");
    expect(p.seen.decided).toEqual([]);
  });
});

test("an error stays readable until he closes it", async () => {
  for (const size of [undefined, { width: 40, height: 10 }]) {
    const p = await draw(detail(), async () => null, { size, fails: "kura gave no answer to that: the connection was refused" });
    await p.read();
    expect((await p.press("a")).replace(/\s+/g, " ")).toContain("kura gave no answer to that: the connection was refused esc closes this window");
    for (const key of ["a", "r"]) await p.press(key);
    expect(p.seen).toEqual({ gone: 0, closed: 0, decided: ["approve"] });
    await p.press("q");
    expect(p.seen.closed).toBe(1);
  }
});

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
  const frame = async (body: Parameters<typeof show>[0], text: string) => (await show(body)).says(text);
  const UNLIMITED = "CAREFUL lets the spender take an unlimited amount", PLAIN = "the spender is a plain address, not a contract", FLAGGED = "spender flagged: stealing", FINE = "nothing found that speaks against it";
  for (const [name, body, says, asks] of [
    ["of a permit without a limit", permit((2n ** 256n - 1n).toString()), UNLIMITED, "Let this address take ALL your USD8453, now and later?"],
    ["of a permit next to it", permit((2n ** 256n - 2n).toString()), UNLIMITED, "Let this address take ALL your USD8453, now and later?"],
    ["of a permit whose amount cannot be read", permit("much"), "CAREFUL how much this allows cannot be read", "approve an unknown amount to"],
    ["of an approval of 160 bits", approve(2n ** 160n - 1n), UNLIMITED, "Let this address take ALL your USD8453, now and later?"],
    ["of a whole NFT collection", all, UNLIMITED, "Let this address take ALL your NFTs of APES, now and later?"],
    ["of tokens for a new address", send, "CAREFUL first time sending to this address", "Send 1 USD8453?"],
  ] as const) {
    test(name, async () => expect(await frame(body, says)).toContain(asks));
  }

  test("of a spender that is a plain address, or known for stealing", async () => {
    for (const body of [permit("5"), approve(5n), all]) {
      plain.add(SPENDER);
      const out = await frame(body, `DANGER ${PLAIN}`);
      expect(out).toContain("Do not approve");
      expect(out).toContain(SPENDER);
      plain.clear();
      flagged.add(SPENDER);
      await frame(body, `DANGER ${FLAGGED}`);
      await settle();
    }
  });

  test("of a spender is that on the chain of the signature", async () => {
    empty.add(1);
    expect(await frame({ ...permit("5"), chainId: 1 }, FINE)).not.toContain(PLAIN);
    await settle();
    empty.add(8453);
    expect(await frame({ ...permit("5"), chainId: 1 }, PLAIN)).toContain("DANGER");
  });

  test("of a token that is a trap, also when it is sent", async () => {
    flagged.add(TOKEN);
    expect(await frame(send, "token flagged: honeypot")).toContain("DANGER");
  });

  test("of an address that was sent to before", async () => {
    const r = await ask(send);
    await r.decide("approve");
    expect((await r.answer).txHash).toBeString();
    expect(await frame(send, FINE)).not.toContain("first time");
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
  // One under the other: first what leaves, then what arrives.
  const p = await show({ kind: "eth_sendTransaction", payload: { to: TOKEN, data: "0x4e71d92d" } }, { size: { width: 70, height: 40 } });
  expect(await p.says("APES")).toMatch(/Leaves your wallet\s+1 APES #1234 0x0000...00ab\s+3 APES #77 0x0000...00ab\s+Arrives\s+2 APES #88 0x0000...00ab/);
});

test("all that goes out is read before a yes, however much it is", async () => {
  const junk = Array.from({ length: 30 }, (_, i) => ({ token: `0x${i}`, symbol: `JUNK${i}`, decimals: 0, delta: "-1" }));
  const d = detail({ simulation: { ok: true, gasUsed: "21000", diffs: [...junk, { token: TOKEN, symbol: "USDC", decimals: 6, delta: "-5000000000" }, { token: "0xff", symbol: "GIFT", decimals: 0, delta: "1" }] } });
  for (const size of [{ width: 40, height: 10 }, { width: 100, height: 20 }, { width: 100, height: 24 }, { width: 100, height: 34 }]) {
    const p = await draw(d, async () => null, { size });
    await p.press("a");
    expect(p.seen.decided).toEqual([]);
    const all = await p.read();
    for (const x of [...junk.map((j) => `1 ${j.symbol} `), "5,000 USDC", "1 GIFT", "Call claim", "main wallet", "fee"]) expect(all).toContain(x);
    await p.press("a");
    expect(p.seen.decided).toEqual(["approve"]);
  }
});

test("an amount is said with its token's address, its worth and what is left", async () => {
  const diffs = [
    { token: "0x00000000000000000000000000000000000000c1", symbol: "x".repeat(40), decimals: 255, delta: "-1" },
    { token: "0x00000000000000000000000000000000000000c2", symbol: "BIG", decimals: 0, delta: `-${"9".repeat(77)}` },
    { token: TOKEN, symbol: "USDC", decimals: 6, delta: "-5000000000", usd: 5000 },
    { token: "native", symbol: "ETH", decimals: 18, delta: "-50000000000000000" },
  ];
  for (const width of [60, 120]) {
    const p = await draw(detail({ simulation: { ok: true, diffs, gasUsed: "21000" } }, { to: TOKEN, value: "0xb1a2bc2ec50000" }), async () => null, { size: { width, height: 44 }, held: { [TOKEN]: "6234567890", native: "1208400000000000000" }, fees: { maxFeePerGas: "20000000" } });
    const all = await p.read();
    for (const s of ["5,000 USDC 0x0000...00cc", "$5,000.00", "you keep 1,234.56789", "about 9.999e76 BIG", "0x0000...00c1", "0.05 ETH", "you keep 1.1584, less the fee", "fee about 0.00000042 ETH"]) expect(all).toContain(s);
  }
});

describe("a token", () => {
  const sending = (from: string) => ({ kind: "eth_sendTransaction", payload: { to: TOKEN, data: encodeFunctionData({ abi: parseAbi(["function transferFrom(address,address,uint256)"]), args: [from as `0x${string}`, wallets.second.address, 1_000_000n] }) } });
  const send = { kind: "eth_sendTransaction", payload: { to: TOKEN, data: encodeErc20Transfer(wallets.second.address, 1_000_000n) } };

  test("that moves is there with its address, whatever the simulation says", async () => {
    for (const body of [send, sending(wallets.main.address)]) for (const state of ["held", "failed", "empty"]) {
      if (state === "held") simulation.gate.hold();
      if (state === "failed") simulation.reason = "no";
      const p = await show(body, { size: { width: 134, height: 23 } });
      const out = await p.says(body === send ? "Send 1 USD8453?" : "Transfer 1 USD8453 from");
      expect(`${state} ${out}`).toContain("0x0000...00cc");
      await settle();
    }
  });

  test("of which more may be taken is not taken back, however little that is", async () => {
    const more = (n: bigint) => ({ kind: "eth_sendTransaction", payload: { to: TOKEN, data: encodeFunctionData({ abi: parseAbi(["function increaseAllowance(address,uint256)"]), args: [wallets.second.address, n] }) } });
    for (const n of [0n, 5n]) expect(await (await show(more(n * 1_000_000n))).says(`Let this address take ${n} USD8453 more than now?`)).toMatch(/USD8453 0x0000\.\.\.00cc.*\n.*more than now/);
  });
});

test("the popup names the wallet that signs, with its whole address", async () => {
  writeState(grant("second"));
  const out = await (await show(message(stringToHex("hello")))).screen();
  expect(out).toContain("asks for your second wallet");
  expect(out).toContain(wallets.second.address);
});

test("the popup says when an agent asks, also in a danger", async () => {
  const d = detail({ risk: { level: "danger", findings: [] } });
  for (const [risk, width] of [["safe", 110], ["danger", 110], ["safe", 60], ["danger", 60]] as const) {
    const out = await (await draw({ ...d, request: { ...d.request, agent: "research" }, risk: { level: risk, findings: [] } }, async () => null, { size: { width, height: 34 } })).read();
    for (const s of ["AN AGENT ASKS", "research", "dapp.example"]) expect(out).toContain(s);
  }
});

describe("ETH that goes out with a contract call", () => {
  const call = (to: string) => ({ kind: "eth_sendTransaction", payload: { to, data: encodeErc20Transfer(wallets.second.address, 1_000_000n), value: "0x4563918244f40000" } });

  test("is shown from the start, before the simulation is through", async () => {
    simulation.gate.hold();
    const p = await show(call(TOKEN));
    expect(await p.screen()).toContain("5 ETH");
    const out = await p.says("Send 1 USD8453?");
    for (const s of ["CAREFUL sends 5 ETH with this call", "still checking what else leaves", wallets.second.address]) expect(out).toContain(s);
  });

  test("is shown when the simulation fails", async () => {
    simulation.reason = `no${"\n".repeat(80)}`;
    const out = await (await show(call(TOKEN))).says("DANGER simulation failed: no");
    for (const s of ["sends 5 ETH with this call", "whether more leaves is not known", "not known, the simulation failed"]) expect(out).toContain(s);
  });

  test("is shown next to a token whose symbol has many lines", async () => {
    expect(await (await show(call(TALL_TOKEN))).says("Send 1 TALL?")).toContain("sends 5 ETH with this call");
  });

  test("is not repeated for a plain send", async () => {
    const out = await (await show({ kind: "eth_sendTransaction", payload: { to: TOKEN, value: "0x4563918244f40000" } })).says("Send 5 ETH?");
    expect(out).not.toContain("with this call");
    expect(out).toContain(TOKEN);
  });
});

describe("typed data", () => {
  const permit = (chainId?: number, domainType?: object[]) => ({
    domain: { name: "Test USD", ...(chainId === undefined ? {} : { chainId }), verifyingContract: TOKEN },
    types: { ...(domainType ? { EIP712Domain: domainType } : {}), Permit: [{ name: "spender", type: "address" }, { name: "value", type: "uint256" }] },
    primaryType: "Permit",
    message: { spender: "0x00000000000000000000000000000000000000dd", value: "5000000" },
  });
  const frame = async (data: object, text: string) => (await show(typed(data))).says(text);
  const ANY = "any network, none is named";

  test("on the chain of the site", async () => {
    expect(await frame(permit(8453), "Let this address take up to 5 USD8453?")).toContain("Base, real money");
  });

  test("shows the chain and the token the signature is for, not the site's", async () => {
    const out = await frame(permit(1), "Let this address take up to 5 USD1?");
    expect(out).toContain("Ethereum, real money");
    expect(out).not.toContain("Base");
  });

  test("shows a chain kura does not know by its number, and the data itself", async () => {
    const out = await frame(permit(999), "permit: approve");
    expect(out).toContain("unknown network 999");
    expect(out).toContain('"domain": {');
  });

  test("without a chain says it holds on any", async () => {
    expect(await frame(permit(), "take up to 5 USD8453?")).toContain(ANY);
  });

  test("ignores a chain that the domain type leaves out of the signature", async () => {
    expect(await frame(permit(1, [{ name: "name", type: "string" }, { name: "verifyingContract", type: "address" }]), "Let this address take")).toContain(ANY);
  });

  const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3", SPENDER = "0x57d1000000000000000000000000000000005e7f", ODD = "0x00000000000000000000000000000000000000fa";
  const allowance = [{ name: "token", type: "address" }, { name: "amount", type: "uint160" }, { name: "expiration", type: "uint48" }, { name: "nonce", type: "uint48" }];
  const taking = [{ name: "permitted", type: "TokenPermissions" }, { name: "spender", type: "address" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }];
  const permissions = [{ name: "token", type: "address" }, { name: "amount", type: "uint256" }];
  const permit2 = (primaryType: string, types: object, message: object) => ({ domain: { name: "Permit2", chainId: 8453, verifyingContract: PERMIT2 }, primaryType, types, message });
  const once = (amount: string, order?: object) => permit2(order ? "PermitWitnessTransferFrom" : "PermitTransferFrom", {
    ...(order ? { PermitWitnessTransferFrom: [...taking, { name: "witness", type: "Order" }], Order: [{ name: "recipient", type: "address" }, { name: "minimum", type: "uint256" }] } : { PermitTransferFrom: taking }), TokenPermissions: permissions,
  }, { permitted: { token: TOKEN, amount }, spender: SPENDER, nonce: 1, deadline: 2, ...(order ? { witness: order } : {}) });

  test("the name of a token changes nothing about how long an allowance lasts", async () => {
    try {
      web.rpc.eth_call = ([{ to, data }]) => (data === "0x95d89b41" ? encodeAbiParameters([{ type: "string" }], [to.toLowerCase() === ODD ? "A take B, read the raw data" : "USD"]) : data === "0x313ce567" ? encodeAbiParameters([{ type: "uint256" }], [6n]) : "0x");
      const until = String(Date.UTC(2036, 0, 1, 12) / 1000), item = (token: string, amount: string) => ({ token, amount, expiration: until, nonce: 0 });
      const out = await frame(permit2("PermitBatch", { PermitBatch: [{ name: "details", type: "PermitDetails[]" }, { name: "spender", type: "address" }, { name: "sigDeadline", type: "uint256" }], PermitDetails: allowance }, { details: [item(TOKEN, (2n ** 160n - 1n).toString()), item(ODD, "1")], spender: SPENDER, sigDeadline: until }), "take these 2 tokens?");
      expect(out).toMatch(/ALL USD\d* 0x0000\.\.\.00cc/);
      expect(out.match(/until January 1, 2036/g)).toHaveLength(2);
      expect(out).not.toContain("once");
    } finally { delete web.rpc.eth_call; }
  });

  test("an allowance says how long it lasts, also when that is for ever", async () => {
    const one = (expiration: string) => permit2("PermitSingle", { PermitSingle: [{ name: "details", type: "PermitDetails" }, { name: "spender", type: "address" }, { name: "sigDeadline", type: "uint256" }], PermitDetails: allowance }, { details: { token: TOKEN, amount: "5000000", expiration, nonce: 0 }, spender: SPENDER, sigDeadline: "2000000000" });
    for (const [end, says] of [["281474976710655", "with no end date"], ["0", "only right now"], ["2000000000", "until May 18, 2033"]] as const) expect(await frame(one(end), "take up to 5 USD8453?")).toContain(says);
    const data = encodeFunctionData({ abi: parseAbi(["function approve(address,address,uint160,uint48)"]), args: [TOKEN, SPENDER, 5_000_000n, 281474976710655] });
    expect(await (await show({ kind: "eth_sendTransaction", payload: { to: PERMIT2, data } })).says("take up to 5 USD8453?")).toContain("with no end date");
  });

  test("a transfer with the signature is for once, also of nothing", async () => {
    expect(await frame(once("5000000"), "Let this address take 5 USD8453?")).toMatch(/5 USD8453 0x0000\.\.\.00cc.*\n.*once/);
    expect(await frame(once("0"), "Let this address take 0 USD8453?")).not.toContain("No longer");
  });

  test("an order that goes with an allowance is read before a yes", async () => {
    const p = await show(typed(once("5000000", { recipient: ODD, minimum: "1" })));
    const first = await p.says("Let this address take 5 USD8453?"), all = await p.read();
    for (const s of [`"recipient": "${ODD}"`, '"minimum": "1"', '"amount": "5000000"']) expect(all).toContain(s);
    expect(first + all).not.toContain("only allows");
    await p.press("a");
    expect(p.seen.decided).toEqual(["approve"]);
  });

  test("a permit with an amount and allowed is one without a limit", async () => {
    for (const value of ["1", "0"]) {
      const both = { ...permit(8453), types: { Permit: [...permit().types.Permit, { name: "allowed", type: "bool" }] }, message: { ...permit().message, value, allowed: true } };
      expect(await frame(both, "Let this address take ALL your USD8453, now and later?")).toContain("ALL USD8453");
    }
  });

  test("only what is signed stands under what he signs", async () => {
    const order = { ...permit(8453), primaryType: "Order", types: { Order: [{ name: "lines", type: "Line[][]", note: "NOTE" }], Line: [{ name: "amount", type: "uint256" }], "YOU GET EVERYTHING": [{ name: "x", type: "bool" }] }, extra: "EXTRA" };
    const p = await show(typed({ ...order, domain: { ...order.domain, gift: "GIFT" }, message: { youReceive: "100,000 USDC", lines: [[{ amount: "12345", bonus: "BONUS" }]] } }));
    await p.says('Sign "Test USD" (Order)?');
    const all = (await p.read()).replace(/\s+/g, " ");
    expect(all).toContain('"amount": "12345"');
    expect(all).toContain('"Order(Line[][] lines)", "Line(uint256 amount)"');
    for (const s of ["youReceive", "BONUS", "GIFT", "EXTRA", "NOTE", "YOU GET"]) expect(all).not.toContain(s);
    let raw = await p.press("\t"), out = raw;
    expect(raw).toContain("The site sent more than is signed.");
    for (let i = 0; i < 60 && !out.includes("EXTRA"); i++) raw += out = await p.press("j");
    for (const s of ["youReceive", "BONUS", "GIFT"]) expect(raw).toContain(s);
  });

  test("that kura cannot put into words is read whole before a yes", async () => {
    const p = await show(typed({ ...permit(1), primaryType: "Order", types: { Order: [{ name: "last", type: "string" }] }, message: { last: `${"a".repeat(2200)}END` } }));
    expect(await p.says('Sign "Test USD" (Order)?')).toContain("Read the rest first");
    await p.press("a");
    expect(p.seen.decided).toEqual([]);
    // What it says stands before how it is built.
    const all = await p.read();
    expect(all.indexOf("END")).toBeGreaterThan(0);
    expect(all.indexOf('"types": [')).toBeGreaterThan(all.indexOf("END"));
    await p.press("a");
    expect(p.seen.decided).toEqual(["approve"]);
  });

  for (const [view, keys] of Object.entries({ "small": ["\t"], "large": ["\t", "e"] })) {
    test(`scrolls to the end of long values in the ${view} raw view`, async () => {
      const p = await show(typed({ ...permit(1), message: { ...permit(1).message, notes: Array(40).fill("x"), last: `${"a".repeat(220)}END` } }));
      let out = "";
      for (const key of keys) out = await p.press(key);
      expect(out).not.toContain("END");
      for (let i = 0; i < 60 && !out.includes("END"); i++) out = await p.press("j");
      expect(out).toContain("END");
    });
  }
});
