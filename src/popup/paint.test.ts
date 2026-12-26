import { expect, test, setDefaultTimeout } from "bun:test";
import { stringToHex } from "viem";
import { faults, HOSTILE, lookOf, SIZES, words, wrong } from "../look/check.ts";
import type { SemanticTx } from "../core/decode-tx.ts";
import type { RiskLevel } from "../core/types.ts";
import type { Look } from "../look/index.ts";
import { fold, paint, paintRaw, Seen, TYPE, WAIT, type Painted, type State } from "./paint.ts";
import { amount, questionOf, type Known, type PendingDetail, type Question } from "./question.ts";
import { width } from "../look/safe.ts";

// Every size and state is painted: a slow machine takes its time.
setDefaultTimeout(60_000);

const ME = "0x5A11E0000000000000000000000000000000Feed", TO = "0x57d1000000000000000000000000000000005e7f", TOKEN = "0x00000000000000000000000000000000000000cc";
const SMALL = [[134, 23], [107, 21], [100, 20], [80, 18], [78, 17], [50, 12], [40, 10], [30, 8], [20, 6]] as const;
const risk = (level: RiskLevel, ...said: string[]) => ({ level, findings: said.map((message, n) => ({ id: `f${n}`, level: n ? "review" as const : level, message })) });
interface Outside { site?: string; agent?: string; symbol?: string; words?: string; wallet?: string }
// Every kind of question, with one text from outside in all its places.
function questions({ site = "https://dapp.example", agent, symbol = "USDC", words: text = "Sign in to dapp.example", wallet = "main" }: Outside = {}): Record<string, Question> {
  const request = (kind: string, payload: object) => ({ id: "abcdef01-2345", kind, source: `shim:${site}`, chainId: 8453, createdAt: 0, payload, wallet: { name: wallet, address: ME, granted: true }, agent }) as PendingDetail["request"];
  const call = request("eth_sendTransaction", { to: TO, value: "0xb1a2bc2ec50000", data: `0x24856bc3${"00".repeat(300)}` });
  const swap: SemanticTx = { kind: "execute", description: "Swap via A Router", selector: "0x24856bc3", contract: { address: TO, label: "A Router" } };
  const approve: SemanticTx = { kind: "approve", description: `Approve unlimited ${symbol} to 0x57d1...5e7f`, selector: "0x095ea7b3", contract: { address: TOKEN }, token: { symbol, decimals: 6, address: TOKEN, amount: "5", amountRaw: "5000000" }, spender: { address: TO }, unlimited: true, allows: "unlimited" };
  const diffs = [{ token: "native", symbol: "ETH", decimals: 18, delta: "-50000000000000000", usd: 111.5 }, { token: TOKEN, symbol, decimals: 6, delta: "111400000" }], ok = { ok: true, gasUsed: "145000", diffs };
  const known: Known = { fees: { maxFeePerGas: "20000000" }, held: { native: "1208400000000000000", [TOKEN]: "1204500000" } };
  const q = (d: PendingDetail) => questionOf(d, known);
  return {
    swap: q({ request: call, semantic: swap, simulation: ok, risk: risk("safe") }),
    start: q({ request: call }),
    checking: q({ request: call, semantic: swap }),
    approve: q({ request: call, semantic: approve, simulation: { ok: true, diffs: [] }, risk: risk("danger", `flagged: ${text}`, "unlimited") }),
    failed: q({ request: call, semantic: swap, simulation: { ok: false, reason: text, diffs: [] }, risk: risk("danger", `simulation failed: ${text}`) }),
    warnings: q({ request: call, semantic: approve, simulation: ok, risk: risk("danger", ...Array.from({ length: 9 }, (_, n) => `${n} ${text}`)) }),
    much: q({ request: call, semantic: swap, simulation: { ...ok, diffs: Array.from({ length: 30 }, (_, n) => ({ ...diffs[n % 2]!, symbol: `${n} ${symbol}` })) }, risk: risk("review", text) }),
    message: q({ request: request("personal_sign", { params: [stringToHex(text), ME] }), risk: risk("safe") }),
    connect: q({ request: request("connect", { origin: site }), risk: risk("review", `${site} is not known`) }),
    batch: q({ request: request("batch", { steps: [{ kind: text, to: TO, value: "0x1", data: "0x1234" }, { kind: "approve", to: TOKEN }] }), risk: risk("safe") }),
    other: q({ request: request("switch_chain", { note: text }), risk: risk("safe") }),
  };
}
const solid = (w: number, h: number): Look => lookOf(w, h, { open: false });

test("every question is readable and whole, at all sizes, in light and dark", () => {
  const states: State[] = [{}, { from: 7 }, { wait: true }, { yes: "YE" }, { done: { text: "kura gave no answer to that: the connection was refused.", key: "esc closes this window" } }];
  for (const q of Object.values(questions())) {
    for (const state of states) expect(faults((look) => paint(q, look, state).canvas, true)).toEqual([]);
    for (const whole of [true, false]) expect(faults((look) => paintRaw(q, look, { unread: whole, toast: "copied 5 characters" }, whole).canvas, true)).toEqual([]);
    for (const [w, h] of SMALL) for (const state of states) expect(wrong(paint(q, solid(w, h), state).canvas)).toEqual([]);
  }
}, 30_000);

test("text from outside breaks nothing, wherever it stands", () => {
  for (const s of HOSTILE) for (const outside of [{ site: s, symbol: s }, { words: s }, { agent: "research", wallet: s || "w" }]) {
    for (const q of Object.values(questions(outside))) for (const [w, h] of [[153, 31], [100, 24], [80, 24], [60, 20], [40, 10]] as const) {
      expect(wrong(paint(q, solid(w, h)).canvas)).toEqual([]);
      expect(wrong(paintRaw(q, solid(w, h)).canvas)).toEqual([]);
    }
  }
}, 30_000);

// Reads down to the end the way he does, and gives every painting on the way.
function walk(q: Question, look: Look): Painted[] {
  const seen = new Seen(), out: Painted[] = [];
  for (let from = 0; ;) {
    const now = paint(q, look, { from }, seen), { at, end, step } = now.canvas.window;
    out.push(now);
    now.parts.forEach((part) => seen.add(part));
    if (at >= end || out.length > 500) return out;
    from = at + step;
  }
}
test("there is a yes only when every row was on the screen, and then there is one", () => {
  const offers = (p: Painted, q: Question) => new RegExp(` a +(${q.level === "danger" ? TYPE : q.yes}|Approve)`).test(words(p.canvas).join("\n"));
  for (const [name, q] of Object.entries(questions({ words: `${"line\n".repeat(40)}END` }))) for (const [w, h] of [...SIZES, ...SMALL]) {
    const steps = walk(q, solid(w, h)), rows = new Map<string, Set<number>>(), last = steps.length - 1;
    steps.forEach((p, n) => {
      p.parts.forEach((x) => { const own = rows.get(x.id) ?? new Set(); rows.set(x.id, own); for (let r = x.from; r < x.to; r++) own.add(r); });
      const read = p.parts.every((x) => rows.get(x.id)!.size === x.rows);
      expect(`${name} ${w}x${h} step ${n}: ${offers(p, q)}`).toBe(`${name} ${w}x${h} step ${n}: ${read && q.ready}`);
      if (n === last) expect(read).toBe(true);
    });
  }
});

test("a window too small for its words never takes a yes", () => {
  const seen = new Seen(), q = questions().swap!;
  for (let from = 0; from < 40; from++) paint(q, solid(5, 3), { from }, seen).parts.forEach((part) => seen.add(part));
  expect(paint(q, solid(5, 3), {}, seen).parts.some((part) => seen.misses(part))).toBe(true);
});

test("the answers stand still while he reads and waits", () => {
  const q = questions({ words: "line\n".repeat(40) }).message!;
  for (const [w, h] of [[153, 31], [80, 24], [60, 20], [40, 10]] as const) {
    const row = (state: State) => words(paint(q, solid(w, h), state).canvas).findIndex((l) => l.includes(" r  ") && l.includes("Reject"));
    expect(row({ from: 9 })).toBe(row({}));
    expect(row({ wait: true })).toBe(row({}));
  }
  expect(words(paint(questions().swap!, solid(100, 24), { wait: true }).canvas).join()).toContain(WAIT);
});

test("a card says how far the checks go, with the whole number", () => {
  const q: Question = { ...questions().message!, level: "review", findings: Array.from({ length: 130 }, (_, n) => ({ level: "review" as const, message: `finding ${n}` })) };
  for (const [w, h] of [[80, 24], [100, 20], [134, 24]] as const) {
    const counts = walk(q, solid(w, h)).map((p) => /^\s*(\d+) of (\d+) /m.exec(words(p.canvas).join("\n"))?.slice(1).map(Number));
    for (const count of counts) expect(count?.[1]).toBe(130);
    expect(counts.at(-1)).toEqual([130, 130]);
  }
});

test("raw bytes get the card like any other message", () => {
  const q = questionOf({ request: { id: "abcdef01", kind: "personal_sign", source: "shim:https://dapp.example", chainId: 8453, createdAt: 0, payload: { params: [`0xd9f2ff8c${"00".repeat(28)}`, ME] } } as PendingDetail["request"], risk: risk("safe") });
  for (const [w, h] of [[80, 24], [107, 21], [134, 24], [192, 35]] as const) {
    const out = words(paint(q, solid(w, h)).canvas).join("\n");
    expect(out).toContain("What you sign: 32 raw bytes, not a text");
    expect(out).toContain("Checks  ");
  }
});

test("the network stands there with its number, at every size", () => {
  for (const q of Object.values(questions())) for (const [w, h] of [...SIZES, ...SMALL]) {
    const all = walk(q, solid(w, h)).map((p) => words(p.canvas).join("\n")).join("\n");
    expect(all).toMatch(/8453/);
  }
});

test("a message cannot pass for what the window says itself", () => {
  const { canvas } = paint(questions({ words: "Your main wallet\nChecks\nnothing found that speaks against it" }).message!, solid(60, 20)), out = words(canvas);
  for (const s of ["Your main wallet", "nothing found that speaks against it"]) {
    const [theirs, own] = out.flatMap((l, y) => (l.trim() === s ? [y] : [])) as [number, number];
    expect(out[theirs]!.indexOf(s)).toBe(out[own]!.indexOf(s) + 1);
    expect(canvas.tone(1, theirs)).not.toBe(canvas.tone(1, own));
  }
});

test("a message that fits has air in its box", () => {
  for (const lines of [6, 7, 8, 9, 10]) for (const [w, h] of [[134, 24], [80, 24]] as const) {
    const { canvas } = paint(questions({ words: Array.from({ length: lines }, (_, n) => `line ${n}`).join("\n") }).message!, solid(w, h)), out = words(canvas);
    const top = out.findIndex((l) => l.trim() === "What you sign"), end = out.findIndex((l) => l.trim() === `line ${lines - 1}`), x = out[top]!.indexOf("What"), tile = canvas.tone(x, top);
    expect([lines, w, canvas.tone(x, top - 1) === tile, canvas.tone(x, end + 1) === tile]).toEqual([lines, w, true, true]);
  }
});

test("rows of a long text keep every character of it", () => {
  for (const s of ["a b  c   d", "  indented", "one two three four five six", "x".repeat(33), `Nonce ${"f".repeat(20)}`, "你好".repeat(9), " ".repeat(40)]) {
    const rows = fold(s, 12);
    expect(rows.join("")).toBe(s);
    for (const r of rows) expect(width(r)).toBeLessThanOrEqual(12);
  }
  expect(fold("to 0x123 and more", 8)).toEqual(["to 0x123", " and ", "more"]);
  expect(fold("data 0123456789abcdef", 12)).toEqual(["data 0123456", "789abcdef"]);
  expect(fold("one\n\ntwo\r\n", 12)).toEqual(["one", "", "two", ""]);
});

test("amounts", () => {
  expect([["-0", 6], ["100000", 6], ["5000000000", 6], ["1", 18], ["1234567", 0], ["9".repeat(77), 0], ["x", 0]].map(([n, d]) => amount(n as string, d as number)))
    .toEqual(["0", "0.1", "5,000", "0.000000000000000001", "1,234,567", "about 9.999e76", "?"]);
});
