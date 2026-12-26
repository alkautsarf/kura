// Home, the history, one transaction and all networks at once: every state at every
// size, and names from outside in every place.
import { describe, expect, test, setDefaultTimeout } from "bun:test";
import type { AllChainsPortfolio } from "../../core/portfolio.ts";
import type { ActivityItem, Address, Portfolio, PortfolioToken } from "../../core/types.ts";
import { CELL, faults, HOSTILE, lookOf, words, wrong } from "../../look/check.ts";
import type { Canvas, Look, Place } from "../../look/index.ts";
import { amount, money, price } from "../numbers.ts";
import { type AllData, nets, paintAll, together } from "./all-chains.ts";
import { held } from "./coins.ts";
import { entry, right, whole } from "./entry.ts";
import { paintHistory } from "./history.ts";
import { type HomeData, type HomeState, paintHome } from "./home.ts";
import { lines, paintData, paintTx, type TxData } from "./tx.ts";

// Every size and state is painted: a slow machine takes its time.
setDefaultTimeout(60_000);

const ME: Address = "0x5A11E0000000000000000000000000000000Feed", YOU: Address = "0x57d1000000000000000000000000000000000e7b", COIN: Address = "0xc010000000000000000000000000000000000001";
const at: Place = { wallet: "main", address: ME, watchOnly: false, network: "Base", coin: "ETH", test: false, asOf: "", toast: "" };
// Everything at once that can stand in a place.
const full: Place = { ...at, wallet: "a-wallet-with-quite-a-long-name-for-once", network: "A network with a long name", asOf: "14:10", toast: "copied 0x5A11E0...00Feed", watchOnly: true };
const NOTE = "Base: only what kura sent is shown. No source lists the rest (Ankr: no access or no answer). 3 more could not be looked up.";
const now = new Date(2026, 11, 26, 14, 30).getTime(), HOUR = 3_600_000;

const token = (symbol: string, n: number, usd?: number, more: Partial<PortfolioToken> = {}): PortfolioToken => ({ token: COIN, symbol, decimals: 6, balance: String(Math.round(n * 1e6)), usd, ...more });
const eth = (n: number, usd?: number) => token("ETH", 0, usd, { token: "native", decimals: 18, balance: String(BigInt(Math.round(n * 1e6)) * 10n ** 12n) });
const has = (tokens: PortfolioToken[], chainId = 8453): Portfolio => ({ walletName: "main", address: ME, chainId, tokens, totalUsd: tokens.reduce((a, t) => a + (t.usd ?? 0), 0) });
const some = has([eth(1.2084, 2694.73), token("USDC", 1204.5, 1204.5), token("AERO", 310.2, 268.01), token("CBBTC", 0.0005, 51.4), token("FREE", 9, undefined, { unverified: true }), token("GIFT", 1, undefined, { spam: true })]);
const many = has([eth(1.2084, 2694.73), ...Array.from({ length: 199 }, (_, n) => token(`TOK${n}`, n + 1, 900 / (n + 1)))]);

const item = (hoursAgo: number, more: Partial<ActivityItem> = {}): ActivityItem => ({ hash: `0x91d2${"0".repeat(56)}77aa`, blockNumber: 28_410_552, timestamp: now - hoursAgo * HOUR, from: ME, to: YOU, value: "25000000", token: COIN, symbol: "USDC", decimals: 6, direction: "out", kind: "erc20", ...more });
const call = (description: string, more: Partial<ActivityItem> = {}): ActivityItem => item(1, { kind: "contract", token: undefined, symbol: undefined, decimals: undefined, value: "0", description, semanticKind: "execute", ...more });
const got: Partial<ActivityItem> = { direction: "in", from: YOU, to: ME };
const read = (it: ActivityItem) => entry(it, "ETH", now);
const items = [
  item(0.2, { blockNumber: 0 }), call("Swap 0.05 ETH for 111.4 USDC on Uniswap V4"), item(2, got), call("Approve unlimited USDC to Permit2", { semanticKind: "approve" }),
  item(2.5, { ...got, value: "1", isDust: true, description: "[poison 6-char match]" }), call("Transfer 40 USDC to 0x57d1...0e7b", { semanticKind: "transfer" }), item(3, { ...got, isDust: true, decimals: undefined, symbol: undefined }),
  ...Array.from({ length: 43 }, (_, n) => item(20 + n * 17, n % 3 ? {} : got)),
];
const past = items.map(read), clean = past.filter((e) => !e.dust);

const home: HomeData = { place: at, has: some, past: clean, dust: 2, asking: false, unverified: false, explorer: true, agents: { names: ["dex-tester", "research"], done: 6, refused: 1, stopped: false } };
const first: HomeState = { side: "history", on: 0, coin: 0 };
const SHOWN = [[192, 35], [153, 31], [100, 24], [80, 24], [60, 20]] as const;
const text = (cv: Canvas): string => words(cv).join("\n");
const everywhere = (paint: (look: Look) => Canvas, ...says: string[]) => { for (const [w, h] of SHOWN) for (const s of says) expect(`${w}x${h} ${text(paint(lookOf(w, h)))}`).toContain(s); };
const hostile = (paint: (look: Look, s: string) => Canvas) => { for (const s of HOSTILE) for (const [w, h] of SHOWN) for (const cell of [undefined, CELL]) expect([s, w, ...wrong(paint(lookOf(w, h, cell && { cell }), s))]).toEqual([s, w]); };

describe("numbers", () => {
  test("an amount is cut off, never rounded up, and never says zero for something", () => {
    expect(["1999999999", "1204500000000", "999999", "1", "0", "-1500000000"].map((n) => amount(n, 9))).toEqual(["1.9999", "1,204.5", "0.0009999", "<0.00000001", "0", "-1.5"]);
    expect([amount(`1${"0".repeat(20)}`, 6), amount(`1${"0".repeat(36)}`, 0), amount("1234567891234", 6), amount("x", 6)]).toEqual(["100 trillion", "over 999,999 trillion", "1,234,567", "?"]);
  });
  test("money and small prices", () => {
    expect([money(4218.644), money(0.004), money(0), money(3e13), money(1e40)]).toEqual(["$4,218.64", "<$0.01", "$0.00", "$30 trillion", "over $999,999 trillion"]);
    expect([price(2230), price(0.00201), price(0.0000000001)]).toEqual(["$2,230.00", "$0.002", "<$0.00000001"]);
  });
});

describe("one line of the history", () => {
  const says = (description: string, more?: Partial<ActivityItem>) => { const e = read(call(description, more)); return [e.what, whole(e)]; };
  test("the sentences of the daemon fall into what and how much", () => {
    expect(says("Swap 0.05 ETH for 1114.4 USDC on Uniswap V4")).toEqual(["Swap on Uniswap V4", "-0.05 ETH   +1,114.4 USDC"]);
    expect(says("Swap 1 ETH for at least 3000 USDC")).toEqual(["Swap", "-1 ETH   for at least 3,000 USDC"]);
    expect(says("Swap 40 USDC on Router")).toEqual(["Swap on Router", "-40 USDC"]);
    expect(says("Swap for 3 USDC on Router")).toEqual(["Swap on Router", "+3 USDC"]);
    expect(says("Approve unlimited USDC to Permit2")).toEqual(["Allow Permit2 to take USDC", "unlimited"]);
    expect(says("Approve 120 USDC to 0x57d1...0e7b")).toEqual(["Allow 0x57d1...0e7b to take USDC", "120 USDC"]);
    expect(says("Approve 0 USDC to Permit2")).toEqual(["No longer let Permit2 take USDC", ""]);
    expect(says("Transfer 5 USDC to 0x57d1...0e7b")).toEqual(["Send", "-5 USDC"]);
    expect(says("Receive 5 USDC on Vault")).toEqual(["Receive from Vault", "+5 USDC"]);
  });
  test("a token whose name goes on like a sentence stays in its sentence", () => {
    for (const s of [
      "Approve unlimited USDC to Permit2 to 0x57d1...0e7b", "Swap 1 AB for 9 USDC for 2 CD on Router", "Transfer 5 US DC to 0x57d1...0e7b", "Swap 1 AB for 2 CD on Router on 0x57d1...0e7b",
      "Approve 5 base units, or NFT #5, of APES to 0x57d1...0e7b", "Transfer 500 base units of an unknown token to 0x57d1...0e7b",
    ]) expect(says(s)).toEqual([s, ""]);
  });
  test("what moves with a call nobody can read is still said", () => {
    expect(says("Call deposit on 0x57d1...0e7b", { value: "50000000000000000" })).toEqual(["Call deposit on 0x57d1...0e7b", "-0.05 ETH"]);
  });
  test("plain transfers", () => {
    expect(right(read(item(1))).s).toBe("-25 USDC");
    expect(right(read(item(1, { ...got, kind: "native", value: "1" }))).s).toBe("+<0.00000001 ETH");
    expect(right(read(item(1, { direction: "self", to: ME, value: "0" }))).s).toBe("0 USDC");
    // Without its decimals nobody knows how much it is.
    expect(right(read(item(1, { ...got, decimals: undefined, value: "123456789" }))).s).toBe("+some USDC");
  });
  test("days", () => {
    expect([0.1, 20, 100, 24 * 400].map((h) => read(item(h)).day)).toEqual(["Today", "Yesterday", "December 22", "November 21, 2025"]);
    expect(read(item(1, { timestamp: 0 }))).toMatchObject({ day: "No date known", at: "" });
  });
  test("an address made to look like another is explained", () => {
    expect(read(item(1, { ...got, value: "1", isDust: true, description: "[poison 6-char match]" }))).toMatchObject({ what: "Receive", dust: true, note: expect.stringContaining("6 characters are the same") });
  });
});

describe("what he has", () => {
  test("test coins are worth nothing, and an unknown price is not zero", () => {
    expect(held(some, { test: true }).sum).toBeUndefined();
    expect(held(has([eth(2)])).sum).toBeUndefined();
    expect(held(has([eth(2), token("USDC", 5, 5)]))).toMatchObject({ sum: 5, without: ["ETH"] });
    expect(held(has([eth(0), token("USDC", 5, 5)])).without).toEqual([]);
  });
  test("spam never comes back, unverified when he asks", () => {
    const names = (unverified: boolean) => held(some, { unverified }).coins.map((c) => c.symbol);
    expect([names(false), names(true)]).toEqual([["ETH", "USDC", "AERO", "CBBTC"], ["ETH", "USDC", "AERO", "CBBTC", "FREE"]]);
  });
});

describe("home", () => {
  const states: Record<string, [Partial<HomeData>, Partial<HomeState>?]> = {
    "as usual": [{}], "among the tokens": [{}, { side: "tokens", coin: 1 }], "everything at once": [{ place: full, has: many, unverified: true, asking: true, note: NOTE }, { side: "tokens", coin: 120 }],
    "test coins": [{ place: { ...full, test: true }, unverified: true }, { side: "tokens", coin: 1 }], "no price": [{ has: has([eth(2), token("USDC", 5, 5)]), agents: undefined }], "no price at all": [{ has: has([eth(2)]) }],
    "a note": [{ note: NOTE }, { on: 7 }], "asked": [{ has: undefined, past: undefined }], "failed": [{ has: null, past: [], dust: 0, note: "The history could not be loaded." }], "only the history failed": [{ past: [], dust: 0, note: NOTE }],
    "empty": [{ has: has([eth(0, 0)]), past: [], dust: 0 }], "empty, only looked at": [{ place: full, has: has([]), past: [], dust: 0, agents: undefined }], "only dust": [{ past: [] }], "nothing happened": [{ past: [], dust: 0 }],
    "stopped agents": [{ agents: { names: ["a", "b", "c"], done: 900, refused: 12, stopped: true } }], "idle agents": [{ agents: { names: [], done: 0, refused: 0, stopped: false } }],
  };
  for (const [name, [d, s]] of Object.entries(states)) test(name, () => expect(faults((look) => paintHome(look, { ...home, ...d }, { ...first, ...s }))).toEqual([]));
  test("says what counts at every size", () => {
    everywhere((look) => paintHome(look, home, first), "main", "Base", "$4,218.64", "ETH", "$2,694.73", "-25 USDC", "waiting", "1 unverified, 1 spam hidden", "Next network", "All keys");
    everywhere((look) => paintHome(look, { ...home, has: null, past: [], dust: 0, note: "The history could not be loaded." }, first), "What you have could not be loaded.", "The history could not be loaded.", "Try again");
    everywhere((look) => paintHome(look, { ...home, has: undefined, past: undefined }, first), "Asking Base what you have", "Asking what happened");
    everywhere((look) => paintHome(look, { ...home, place: { ...at, asOf: "14:10" } }, first), "as of 14:10");
  });
  test("says that dust is hidden, with the same air around it", () => {
    for (const [w, h] of [[78, 24], [80, 24], [100, 28], [120, 40], [153, 24], [153, 28], [153, 31], [192, 35]] as const) for (const note of [undefined, NOTE]) expect(`${w}x${h} ${text(paintHome(lookOf(w, h), { ...home, note }, first))}`).toContain("2 dust hidden");
    for (let n = 1; n < clean.length; n++) {
      const rows = words(paintHome(lookOf(153, 31), { ...home, past: clean.slice(0, n) }, first)).map((l) => l.slice(88).trim()), at = rows.findIndex((l) => l.includes("dust hidden"));
      expect([n, rows[at - 1], rows[at + 1]]).toEqual([n, "", ""]);
    }
  });
  test("no dollars for test coins", () => {
    for (const [w, h] of SHOWN) { const s = text(paintHome(lookOf(w, h), { ...home, place: { ...at, network: "Sepolia", test: true } }, first)); expect(s).toContain("test coins"); expect(s).not.toContain("$"); }
  });
  test("the chosen one of 200 is on the screen", () => {
    for (const coin of [0, 77, 199]) everywhere((look) => paintHome(look, { ...home, has: many }, { ...first, side: "tokens", coin }), coin ? `TOK${coin - 1} ` : "ETH ");
    for (const on of [0, 20, clean.length - 1]) for (const [w, h] of SHOWN) {
      const cv = paintHome(lookOf(w, h), { ...home, past: clean.map((e, n) => ({ ...e, what: `Number ${n}.` })) }, { ...first, on });
      expect(text(cv)).toContain(`Number ${on}.`);
    }
  });
  test("names from outside", () => {
    hostile((look, s) => paintHome(look, { ...home, place: { ...at, network: s, wallet: s, toast: s }, note: s || undefined, has: has([eth(1, 5), token(s, 5, 5), token(s, 1e12, undefined, { unverified: true })]), unverified: true, past: [read(item(1, { symbol: s })), read(call(s)), read(call(`Swap 1 ${s} for 2 ${s} on ${s}`)), read(call(`Approve unlimited ${s} to ${s}`))], agents: { names: [s], done: 1, refused: 0, stopped: true } }, { side: "tokens", on: 0, coin: 1 }));
  });
});

describe("the history", () => {
  const paint = (more: Partial<Parameters<typeof paintHistory>[1]>, on = 0) => (look: Look) => paintHistory(look, { place: at, past, asking: false, explorer: true, ...more }, on);
  test("every kind of entry at every size", () => {
    for (let on = 0; on < 8; on++) expect([on, ...faults(paint({}, on))]).toEqual([on]);
    const long = read(call("Approve 5 base units, or NFT #123456...7890, of a token with a long name to a contract with quite a long name", { ...got, isDust: true }));
    expect(faults(paint({ past: [{ ...long, text: `${long.text} [dust spray]`, note: past[4]!.note }], note: NOTE }))).toEqual([]);
    for (const on of [4, 49]) expect(faults(paint({ place: full, note: NOTE, asking: true }, on))).toEqual([]);
  });
  test("why it is empty", () => {
    for (const [more, says] of [[{ past: undefined }, "Asking Base what happened"], [{ past: [] }, "Nothing happened here yet."], [{ past: [], note: "The history could not be loaded." }, "The history could not be loaded."]] as const) {
      expect(faults(paint(more as object))).toEqual([]);
      everywhere(paint(more as object), says);
    }
  });
  test("all about the one he is on, dust too", () => {
    everywhere(paint({}, 1), "Swap on Uniswap V4", "+111.4 USDC", YOU);
    everywhere(paint({}, 4), "dust", "Never copy");
  });
  test("in a small window the list has room, and the entry all it needs", () => {
    for (let on = 0; on < 7; on++) {
      const rows = words(paint({}, on)(lookOf(80, 24)));
      expect([on, rows.filter((l) => /^ +\d\d:\d\d /.test(l)).length >= 3, rows.join().includes("0x91d2")]).toEqual([on, true, true]);
    }
  });
  test("a small list shows five and more of them", () => {
    const today = Array.from({ length: 30 }, () => read(call("Swap 0.05 ETH for 111.4 USDC on Uniswap V4")));
    expect(words(paint({ past: today }, 3)(lookOf(80, 24))).filter((l) => l.includes("+111.4 USDC")).length).toBeGreaterThan(5);
  });
  test("names from outside", () => {
    hostile((look, s) => paintHistory(look, { place: { ...at, network: s, wallet: s }, past: [read(item(1, { symbol: s }))], asking: false, explorer: true, names: { [YOU.toLowerCase()]: s.slice(0, 60) } }, 0));
    hostile((look, s) => paintHistory(look, { place: at, past: [read(call(s.slice(0, 90)))], asking: false, explorer: true }, 0));
  });
});

describe("one transaction", () => {
  const tx: TxData = { place: at, entry: past[1], receipt: { ok: true, used: 144_916n, price: 6_200_000n }, nonce: "412", data: `0x3593564c${"0123456789abcdef".repeat(4 * 40)}`, called: { name: "execute(bytes,bytes[],uint256)", selector: "0x3593564c", label: "Uniswap V4 Universal Router" }, coinPrice: 2230, explorer: true };
  const waiting: TxData = { ...tx, entry: past[0], receipt: undefined, nonce: undefined, data: undefined, called: undefined };
  const unknown: TxData = { ...tx, place: full, entry: past[4], receipt: null, nonce: null, data: null, called: null, coinPrice: null, explorer: false };
  test("in every state at every size", () => {
    for (const e of past.slice(0, 7)) for (const ok of [true, false]) expect(faults((look) => paintTx(look, { ...tx, entry: e, receipt: { ...tx.receipt!, ok } }))).toEqual([]);
    for (const d of [waiting, unknown, { ...tx, entry: undefined }, { ...tx, place: full, entry: read(item(1, { to: null })) }]) { expect(faults((look) => paintTx(look, d))).toEqual([]); expect(faults((look) => paintData(look, d))).toEqual([]); }
    for (const from of [0, 7, 999]) expect(faults((look) => paintData(look, { ...tx, place: full }, from))).toEqual([]);
  });
  test("a failed one does not claim that anything moved", () => {
    const paint = (look: Look) => paintTx(look, { ...tx, receipt: { ...tx.receipt!, ok: false } });
    everywhere(paint, "failed", "Was meant");
    for (const [w, h] of SHOWN) expect(text(paint(lookOf(w, h)))).not.toContain("Moved");
  });
  test("the fee, and none of it in dollars for test coins", () => {
    const fee = (place: Place) => text(paintTx(lookOf(153, 31), { ...tx, place }));
    expect(fee(at)).toContain("about 0.0000008984 ETH, $0.002");
    expect(fee({ ...at, test: true })).not.toContain("$");
  });
  test("the data is whole, word by word", () => {
    expect(lines(tx.data!, 70).slice(0, 2)).toEqual(["3593564c", "0123456789abcdef".repeat(4)]);
    expect(`0x${lines(tx.data!, 40).join("")}`).toBe(tx.data!);
    for (const [w, h] of SHOWN) {
      const look = lookOf(w, h), all = new Set<string>();
      for (let from = 0, end = 1; from <= end; from++) { const cv = paintData(look, tx, from); end = cv.window.end; for (const l of words(cv)) all.add(l); }
      expect([...all].join()).toContain("3593564c");
    }
    everywhere((look) => paintData(look, { ...tx, data: "0x" }), "No data: a plain send.");
  });
  test("names from outside", () => {
    hostile((look, s) => paintTx(look, { ...tx, entry: read(call(s.slice(0, 90))), called: { name: s.slice(0, 200), selector: "0x3593564c", label: s.slice(0, 60) } }));
    hostile((look, s) => paintData(look, { ...tx, called: { name: s, selector: "0x3593564c" } }));
  });
});

describe("all networks", () => {
  const names: Record<number, string> = { 8453: "Base", 1: "Ethereum", 42161: "Arbitrum", 11155111: "Sepolia", 10143: "Monad Testnet" };
  const portfolio: AllChainsPortfolio = { walletName: "main", address: ME, mainnetTotalUsd: 12_199.1, chains: [many, some, has([eth(0, 0)], 42161)], testnets: [has([eth(0.84), token("TST", 44, undefined, { unverified: true })], 11155111), has([], 10143)], errors: [{ chainId: 143, name: "Monad", error: "no answer (3 tries)" }, { chainId: 56, name: "BSC", error: "" }] };
  const all: AllData = { place: at, nets: nets(portfolio, (id) => names[id] ?? `chain ${id}`), asking: false };
  const shut = { on: 0, open: false, coin: 0 };
  test("every network, open and shut, at every size", () => {
    for (let on = 0; on < 7; on++) for (const open of [false, true]) expect([on, ...faults((look) => paintAll(look, { ...all, place: on ? at : full, asking: !!(on % 2) }, { on, open, coin: 60 }))]).toEqual([on]);
    for (const nets of [undefined, null, []]) expect(faults((look) => paintAll(look, { ...all, nets }, shut))).toEqual([]);
  });
  test("says what is missing in the sum, and why", () => {
    everywhere((look) => paintAll(look, all, shut), "$12,199.10", "without 2 networks that gave no answer", "Real money");
    everywhere((look) => paintAll(look, all, { ...shut, on: 5 }), "no answer (3 tries)");
    const own = (...chains: Portfolio[]) => ({ ...all, nets: nets({ ...portfolio, chains, errors: [] }, (id) => names[id]!) });
    const one = own(has([eth(0.25, 500)]), has([token("MON", 9000)], 1));
    everywhere((look) => paintAll(look, one, shut), "$500.00", "without MON, no price known");
    expect(faults((look) => paintAll(look, one, shut))).toEqual([]);
    expect(together(own(has([eth(1, 5)]), has([token("A", 1), token("B", 1)], 1), has([token("B", 1), token("C", 1)], 10)).nets).without).toBe("without A and 2 other coins, no price known");
  });
  test("a sum nobody knows is no zero", () => {
    const none = { ...all, nets: nets({ ...portfolio, chains: [], testnets: [] }, String) }, unpriced = { ...all, nets: nets({ ...portfolio, chains: [has([eth(1.2084)]), has([token("FREE", 9, undefined, { unverified: true })], 1)], errors: [] }, (id) => names[id]!) };
    for (const [d, says] of [[none, "No real network answered"], [unpriced, "No price known"]] as const) {
      everywhere((look) => paintAll(look, d, shut), says);
      for (const [w, h] of SHOWN) expect(text(paintAll(lookOf(w, h), d, shut))).not.toContain("$");
      expect(faults((look) => paintAll(look, d, shut))).toEqual([]);
    }
    // Where all of them are empty it is one.
    expect(together(nets({ ...portfolio, chains: [has([eth(0)]), has([], 1)], errors: [] }, String))).toMatchObject({ sum: 0, without: "" });
  });
  test("the sum stands there twice only beside a large one", () => {
    for (const [w, h] of [...SHOWN, [100, 24], [78, 24], [130, 24]] as const) for (const cell of [undefined, CELL]) {
      const cv = paintAll(lookOf(w, h, cell && { cell }), all, { ...shut, on: 1 }), big = cv.pictures.length || words(cv).some((l) => l.includes("▜▄▄▄▛"));
      expect([w, h, text(cv).split("$12,199.10").length - 1]).toEqual([w, h, big || h >= 29 ? big ? 1 : 2 : 1]);
    }
    everywhere((look) => paintAll(look, { ...all, nets: null }, shut), "could not be loaded", "Try again");
    everywhere((look) => paintAll(look, { ...all, nets: undefined }, shut), "Asking all networks what you have");
  });
  test("test coins get no price", () => {
    everywhere((look) => paintAll(look, all, { ...shut, on: 3, open: true }), "0.84 ETH", "TST");
    expect(all.nets![3]!.has!.sum).toBeUndefined();
  });
  test("names from outside", () => {
    hostile((look, s) => paintAll(look, { ...all, nets: nets({ ...portfolio, chains: [has([eth(1, 5), token(s, 5, 5)])], errors: [{ chainId: 2, name: s, error: s }] }, () => s) }, { on: 0, open: true, coin: 1 }));
    hostile((look, s) => paintAll(look, { ...all, nets: nets({ ...portfolio, chains: [], testnets: [], errors: [{ chainId: 2, name: s, error: s }] }, () => s) }, shut));
  });
});
