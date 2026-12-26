import { describe, expect, test, setDefaultTimeout } from "bun:test";
import { faults, HOSTILE, lookOf, words, wrong } from "../../look/check.ts";
import type { Look, Place } from "../../look/index.ts";
import type { KuraChainConfig, PortfolioToken, WalletProfile } from "../../core/types.ts";
import { BUNDLED_CHAINS } from "../../core/chains.ts";
import { paintAgents, stopForm, type AgentsState, type Work } from "./agents.ts";
import { paintKeys } from "./keys.ts";
import { addressForm, detailsForm, inOrder, numberForm, paintNetworks, removeNetwork, type NetworksState, type Route } from "./networks.ts";
import { paintReceive } from "./receive.ts";
import { ago, amount, dayOf, dollars } from "./says.ts";
import { paintSend, planOf, type SendState } from "./send.ts";
import { disconnectAll, paintLive, paintSites, type LiveEvent, type SitesState } from "./sites.ts";
import { choiceForm, CHOICES, importForm, nameForm, paintWallets, removeForm, watchForm, type WalletsState } from "./wallets.ts";

// Every size and state is painted: a slow machine takes its time.
setDefaultTimeout(60_000);

const ME = "0x5A11E0000000000000000000000000000000Feed", YOU = "0x57d1000000000000000000000000000000000e7b", HASH = `0x91d2${"0".repeat(56)}77aa`;
const at: Place = { wallet: "main", address: ME, watchOnly: false, network: "Base", coin: "ETH", test: false, asOf: "", toast: "" };
// Everything at once that can stand in a place.
const full: Place = { ...at, wallet: "a-wallet-with-quite-a-long-name-for-once", network: "A network with a long name", test: true, asOf: "14:10", toast: "copied 0x5A11...Feed", watchOnly: true };
const SHOWN = [[192, 35], [153, 31], [100, 24], [80, 24], [60, 20]] as const;
const text = (cv: { rows: { ch: string }[][] }) => words(cv as never).join("\n");
const everywhere = (paint: (look: Look) => ReturnType<typeof paintSend>, ...says: string[]) => { for (const [w, h] of SHOWN) for (const s of says) expect(`${w}x${h} ${text(paint(lookOf(w, h)))}`).toContain(s); };
const hostile = (paint: (look: Look, s: string) => ReturnType<typeof paintSend>) => { for (const s of HOSTILE) for (const [w, h] of [[153, 31], [100, 24], [80, 24], [60, 20]] as const) expect([s, w, ...wrong(paint(lookOf(w, h), s))]).toEqual([s, w]); };
const LONG = "The RPC of this network says that it cannot take this now, and it says so with a great many words, because that is what such a thing does when it is asked for something it does not like. ";

describe("words", () => {
  test("an amount is cut off, never rounded up", () => {
    expect([amount(1_999_999_999n, 9), amount(1_204_500_000n, 6), amount(12n, 18), amount(0n, 18), amount(-15n * 10n ** 17n, 18)]).toEqual(["1.999999", "1,204.5", "0.000000000000000012", "0", "-1.5"]);
    expect([dollars(4218.644), dollars(0.004), dollars(0)]).toEqual(["$4,218.64", "less than $0.01", "$0.00"]);
  });
  test("days", () => {
    const now = new Date(2026, 11, 26, 14).getTime(), day = 86_400_000;
    expect([dayOf(now, now), dayOf(now - day, now), dayOf(now - 5 * day, now), dayOf(new Date(2025, 3, 29).getTime(), now)]).toEqual(["Today", "Yesterday", "December 21", "April 29, 2025"]);
    expect([ago(now, now), ago(now - 120_000, now), ago(now - 3_600_000, now), ago(now - 3 * day, now), ago(now - 100 * day, now)]).toEqual(["just now", "2 min ago", "1 hour ago", "3 days ago", "3 months ago"]);
  });
});

describe("send", () => {
  const tokens: PortfolioToken[] = [
    { token: "native", symbol: "ETH", decimals: 18, balance: "1208400000000000000", usd: 2694.73 },
    { token: YOU, symbol: "USDC", decimals: 6, balance: "9000000", unverified: true },
    { token: ME, symbol: "USDC", decimals: 6, balance: "1204500000", usd: 1204.5 },
    { token: YOU, symbol: "FREE", decimals: 18, balance: "1", spam: true },
  ];
  const s: SendState = { on: "amount", to: "studio.eth", amount: "0.25", token: "ETH", tokens, found: { name: "studio.eth", address: YOU }, known: "You sent here before, last on December 21." };
  const states: Partial<SendState>[] = [
    {}, { to: "", amount: "", on: "to", found: undefined }, { on: "token", token: "" }, { amount: "$100" }, { amount: "9" }, { amount: "ten" }, { on: "submit" }, { to: ME }, { to: `${ME}0` },
    { found: { name: "studio.eth", address: null, looking: true } }, { found: { name: "studio.eth", address: null } }, { tokens: null }, { tokens: [], amount: "", to: "" },
    { error: LONG.slice(0, 200) }, { stage: "checking" }, { stage: "asking" }, { stage: "rejected", said: "" }, { stage: "sent", hash: HASH }, { stage: "through", hash: HASH, block: 28410552 }, { stage: "failed", hash: HASH }, { stage: "unsent", said: LONG }, { stage: "unclear", said: LONG }, { stage: "unclear", said: `Base did not confirm that it took this transaction. Look up ${HASH} before you send it again. What it said: ${LONG}`, hash: HASH }, { on: "token", token: "USDC", chosen: YOU, amount: "3" },
  ];
  test("every state at every size", () => { for (const more of states) for (const p of [at, full]) expect(faults((look) => paintSend(look, p, { ...s, ...more }))).toEqual([]); }, 60_000);
  test("what went wrong is on the screen in the smallest window too", () => {
    for (const on of ["to", "amount", "token", "submit"] as const) for (const [w, h] of [[60, 16], [60, 14], [48, 16]] as const) expect(text(paintSend(lookOf(w, h), at, { ...s, on, error: "You have no USDC on Base." }))).toContain("You have no USDC on Base.");
  });
  test("what he types is counted both ways, with the token kura knows", () => {
    const plan = (more: Partial<SendState>) => { const { raw, usd, symbol, bad } = planOf({ ...s, ...more }, "ETH"); return [raw === undefined ? "" : amount(raw, symbol === "ETH" ? 18 : 6), usd?.toFixed(2), symbol, bad]; };
    expect(plan({})).toEqual(["0.25", "557.50", "ETH", undefined]);
    expect(plan({ amount: "$100" })).toEqual(["0.044843", "100.00", "ETH", undefined]);
    expect(plan({ amount: "10", token: "usdc" })).toEqual(["10", "10.00", "USDC", undefined]);
    expect(planOf({ ...s, token: "usdc" }, "ETH").held!.token).toBe(ME);
    // The one he chose stays the one, whatever it calls itself, and also when it is gone.
    expect(planOf({ ...s, token: "USDC", chosen: YOU }, "ETH").held).toBe(tokens[1]);
    const fake = { ...tokens[1]!, symbol: "ETH" };
    expect(planOf({ ...s, tokens: [tokens[0]!, fake], chosen: YOU }, "ETH")).toMatchObject({ native: false, held: fake });
    expect(planOf({ ...s, tokens: [tokens[0]!], chosen: YOU }, "ETH")).toMatchObject({ native: false, held: undefined });
    // Without a price there is no dollar anywhere.
    expect(plan({ tokens: [{ ...tokens[0]!, usd: undefined }] })).toEqual(["0.25", undefined, "ETH", undefined]);
    expect(plan({ amount: "$5", tokens: [{ ...tokens[0]!, usd: undefined }] })).toEqual(["", undefined, "ETH", undefined]);
    for (const bad of ["ten", "0,25", "-1", "1e5", "$-3"]) expect(plan({ amount: bad })[3]).toBe("This is no amount.");
    for (const open of ["", "$", "0", "0."]) expect(plan({ amount: open })[3]).toBeUndefined();
  });
  test("says what matters at every size", () => {
    everywhere((l) => paintSend(l, at, s), "you have 1.2084", "about $557.50", YOU);
    everywhere((l) => paintSend(l, at, { ...s, amount: "9" }), "more than you have");
    everywhere((l) => paintSend(l, at, { ...s, error: "no price for ETH" }), "no price for ETH", "studio.eth");
    everywhere((l) => paintSend(l, at, { ...s, stage: "sent", hash: HASH }), "on its way", "0x91d2");
    everywhere((l) => paintSend(l, { ...at, test: true }, s), "test coins");
    everywhere((l) => paintSend(l, at, { ...s, on: "token", token: "USDC", chosen: YOU }), "unverified, 9 here");
    for (const hash of [HASH, undefined]) for (const [w, h] of SHOWN) {
      const now = text(paintSend(lookOf(w, h), at, { ...s, stage: "unclear", said: "The connection broke.", hash }));
      expect(now).toContain("It may have been sent");
      expect(now).not.toMatch(/Not sent|failed|Change it/);
      expect(now.includes("Copy hash")).toBe(!!hash);
    }
    expect(text(paintSend(lookOf(153, 31), at, { ...s, on: "token" }))).not.toContain("FREE");
  });
  test("names from outside", () => hostile((look, h) => paintSend(look, { ...at, wallet: h, network: h, coin: h.slice(0, 20) }, { ...s, on: h.length % 2 ? "token" : "amount", to: h, amount: h, token: h, found: { name: h, address: YOU }, tokens: [...tokens, { token: YOU, symbol: h, decimals: 6, balance: "9".repeat(60) }], error: h.length % 3 ? h.slice(0, 200) : undefined })));
});

describe("receive and the keys", () => {
  test("at every size", () => {
    for (const p of [at, full, { ...at, watchOnly: true }]) expect(faults((look) => paintReceive(look, p))).toEqual([]);
    expect(faults((look) => paintKeys(look, full))).toEqual([]);
    expect(faults((look) => paintKeys(look, at, 9))).toEqual([]);
  });
  test("the address stands there whole, with the network it is for", () => { everywhere((l) => paintReceive(l, at), ME, "Send only on Base"); everywhere((l) => paintReceive(l, { ...at, test: true }), "Only test coins"); });
  test("names from outside", () => hostile((look, h) => paintReceive(look, { ...at, wallet: h, network: h, test: h.length % 2 > 0 })));
});

describe("wallets", () => {
  const wallet = (name: string, more: Partial<WalletProfile> = {}): WalletProfile => ({ name, address: ME, createdAt: "2026-04-29T10:00:00Z", watchOnly: false, source: "generated", ...more });
  const list = [wallet("main"), wallet("savings", { address: YOU, source: "imported-private-key" }), wallet("shared", { source: "keychain-shared", keychainService: "xyz.example.shared" }), wallet("old-ledger", { watchOnly: true, source: "watch-only", createdAt: "" }), wallet("n".repeat(90))];
  const s: WalletsState = { list, loaded: true, on: 0, used: "main", migrated: true, sites: { main: 2 }, signed: { main: Array.from({ length: 12 }, (_, n) => ({ ts: Date.now() - n * 7e7, what: `A transaction to ${YOU}`, where: "Base" })) } };
  const forms = [nameForm("", {}), nameForm("shop", { error: "There is a wallet shop already." }), choiceForm("shop", "import", {}), choiceForm("n".repeat(90), "watch", {}, true), watchForm("shop", ME, { busy: "Adding it" }), watchForm("n".repeat(90), "x".repeat(300), { error: LONG }), importForm("shop", 0, null, {}), importForm("shop", 66, YOU, { error: LONG }), removeForm(list[1]!, false, {}), removeForm(list[1]!, true, { busy: "Waiting for Touch ID" }), removeForm(list[2]!, true, {}), removeForm(list[3]!, false, { error: LONG })];
  test("every state at every size", () => {
    for (const on of [0, 2, 3, 4]) expect(faults((look) => paintWallets(look, full, { ...s, on }))).toEqual([]);
    for (const more of [{ list: [] }, { list: [], loaded: false }, { list: list.slice(0, 1), error: LONG.slice(0, 120), sites: undefined, migrated: false }, { list: Array.from({ length: 40 }, (_, n) => wallet(`w${n}`)), on: 22 }]) expect(faults((look) => paintWallets(look, at, { ...s, ...more }))).toEqual([]);
    for (const form of forms) expect(faults((look) => paintWallets(look, at, { ...s, form, keys: [["enter", "Go on"], ["esc", "Back"]] }))).toEqual([]);
  }, 60_000);
  test("what a choice means is said whole, and no label is torn apart", () => {
    const flat = (l: Look, form: ReturnType<typeof choiceForm>) => text(paintWallets(l, at, { ...s, list: list.slice(0, 4), form, keys: [["esc", "Back"]] })).replace(/\s+/g, " ");
    for (const [w, h] of [...SHOWN, [78, 24]] as const) {
      const now = flat(lookOf(w, h), choiceForm("shop", "import", {}, true));
      for (const c of CHOICES) expect(now).toContain(c.more);
      expect(flat(lookOf(w, h), importForm("shop", 66, YOU, {}))).toContain(`It is the key of ${YOU}`);
    }
  });
  test("deleting a key says what is lost, and shows whose it is", () => {
    everywhere((l) => paintWallets(l, at, { ...s, form: removeForm(list[1]!, true, {}) }), "delete its key", YOU, "is lost", "Keep it");
    // Nothing is deleted for one without a key of its own.
    for (const w of [list[2]!, list[3]!]) expect(removeForm(w, true, {}).answers[0]!.does).toBe("Remove it");
  });
  test("names from outside", () => hostile((look, h) => paintWallets(look, { ...at, wallet: h }, { ...s, list: [wallet(h, { source: "keychain-shared", keychainService: h.slice(0, 200) }), ...list], used: h, signed: { [h]: [{ ts: 1, what: h, where: h }] }, error: h.slice(0, 80) })));
});

describe("networks", () => {
  const chain = (id: number, name: string, more: Partial<KuraChainConfig> = {}): KuraChainConfig => ({ ...BUNDLED_CHAINS[0]!, id, name, symbol: "ETH", ...more });
  const list = inOrder([chain(11155111, "Sepolia", { testnet: true }), chain(8453, "Base"), chain(1, "Ethereum"), chain(31337, "Local chain 31337", { testnet: true }), chain(16602, "A network that somebody added", { testnet: true })]);
  const two: Route[] = [{ by: "PublicNode", url: "https://ethereum-rpc.publicnode.com" }, { by: "Ankr", url: "https://rpc.ankr.com/eth/0a1b…9f", paid: true }];
  const s: NetworksState = { list, loaded: true, on: 0, open: 8453, added: new Set([16602]), answers: new Map<number, Route[] | string>([[1, two], [8453, two.slice(0, 1)], [31337, [{ by: "127.0.0.1", url: "http://127.0.0.1:8545" }]], [16602, "no RPC for it: no key in the Keychain"]]) };
  const v = { name: "Chain 7", symbol: "ETH", explorer: "", testnet: true };
  const forms = [numberForm("", {}), numberForm("1", { error: "1 is Ethereum, and kura has it already." }), addressForm(7, "https://rpc.example", { busy: "Asking https://rpc.example" }), addressForm(7, "", { error: LONG }), ...(["name", "explorer", "testnet", "submit"] as const).map((on) => detailsForm(7, v, on, {})), detailsForm(7, v, "submit", { error: LONG.slice(0, 120) }), removeNetwork(list[2]!, {})];
  test("every state at every size", () => {
    for (let on = 0; on < list.length; on++) expect(faults((look) => paintNetworks(look, full, { ...s, on }))).toEqual([]);
    for (const more of [{ list: [] }, { list: [], loaded: false }, { answers: new Map() }, { error: LONG.slice(0, 120) }, { list: Array.from({ length: 30 }, (_, n) => chain(n + 1, `Network ${n + 1}`)), on: 20 }]) expect(faults((look) => paintNetworks(look, at, { ...s, ...more }))).toEqual([]);
    for (const form of forms) expect(faults((look) => paintNetworks(look, at, { ...s, form, keys: [["tab", "Next field"], ["esc", "Back"]] }))).toEqual([]);
  }, 60_000);
  test("real money first, and who answers", () => {
    expect(list.map((c) => c.id)).toEqual([1, 8453, 16602, 31337, 11155111]);
    everywhere((l) => paintNetworks(l, at, s), "Real money", "PublicNode", "with your key");
    everywhere((l) => paintNetworks(l, at, { ...s, on: 2 }), "nobody");
    everywhere((l) => paintNetworks(l, at, { ...s, on: 3 }), "nothing leaves this Mac");
  });
  test("names from outside", () => hostile((look, h) => paintNetworks(look, at, { ...s, list: [chain(1, h, { symbol: h.slice(0, 30) }), ...list], answers: new Map([[1, [{ by: h.slice(0, 60), url: h.slice(0, 200) }]]]), added: new Set([1]) })));
});

describe("sites", () => {
  const site = (origin: string, n: number) => ({ origin, wallet: "main", address: ME, network: "Base", since: Date.now() - n * 8e8, asked: Array.from({ length: n }, (_, k) => ({ ts: Date.now() - k * 9e7, what: "Send a transaction", answer: k % 2 ? "rejected" : "approved" })) });
  const s: SitesState = { list: [site("https://app.example.org", 9), site("http://insecure.example", 0), site(`https://${"long.".repeat(20)}example`, 2)], loaded: true, on: 0 };
  test("every state at every size", () => {
    for (const on of [0, 1, 2]) expect(faults((look) => paintSites(look, full, { ...s, on }))).toEqual([]);
    for (const more of [{ list: [] }, { list: [], loaded: false }, { list: [], failed: "kura's daemon does not answer." }, { error: LONG.slice(0, 120) }, { form: disconnectAll(3, {}) }]) expect(faults((look) => paintSites(look, at, { ...s, ...more }))).toEqual([]);
  }, 60_000);
  test("a site is shown whole, and what is not safe says so", () => { everywhere((l) => paintSites(l, at, s), "https://app.example.org"); everywhere((l) => paintSites(l, at, { ...s, on: 1 }), "http://insecure.example"); });
  test("names from outside", () => hostile((look, h) => paintSites(look, at, { ...s, list: [{ ...site(h.slice(0, 120), 1), wallet: h.slice(0, 60), network: h.slice(0, 60), asked: [{ ts: 5, what: h, answer: h }] }] })));

  const ev = (type: string, payload: Record<string, unknown>, n: number): LiveEvent => ({ type, payload, ts: Date.now() - n * 1e7 });
  const events = [ev("request:resolved", { id: "a", decision: "reject" }, 0), ev("request:enriched", { id: "a" }, 1), ev("request:pending", { id: "a", kind: "eth_sendTransaction", source: "shim:https://app.example.org" }, 2), ev("request:withdrawn", { id: "b" }, 3), ev("request:reset", { cleared: 2 }, 4), ev("something:new", { x: 1 }, 5)];
  test("questions as they come in", () => {
    for (let on = 0; on < events.length; on++) expect(faults((look) => paintLive(look, full, { events, on, status: "Listening", ok: true }))).toEqual([]);
    for (const status of ["Connecting", LONG]) expect(faults((look) => paintLive(look, at, { events: [], on: 0, status, ok: false }))).toEqual([]);
    everywhere((l) => paintLive(l, at, { events, on: 0, status: "Listening", ok: true }), "Send a transaction: rejected", "app.example.org");
    hostile((look, h) => paintLive(look, at, { events: [ev(h, { id: h, x: h }, 0), ev("request:pending", { id: "z", kind: h, source: `shim:${h.slice(0, 100)}` }, 1)], on: h.length % 2, status: h, ok: true }));
  }, 30_000);
});

describe("agents", () => {
  const now = Date.now();
  const did = (n: number, more: Partial<Work>): Work => ({ ts: now - n * 4e6, agent: n % 3 ? "research" : "dex-tester", what: "Swap 0.02 ETH for 44 TST", network: "Sepolia", site: "http://localhost:3000", did: "sent", hash: HASH, ...more });
  const work = [did(0, {}), did(1, { did: "refused", hash: undefined, network: "Base", why: "real_networks_off" }), did(2, { did: "signed", hash: undefined }), did(3, { did: "connected", hash: undefined, network: undefined }), did(4, { why: "unclear" }), ...Array.from({ length: 30 }, (_, n) => did(n + 5, n % 7 === 6 ? { did: "refused", why: "something_new", what: "Sign \u201c" + "a long message ".repeat(12) } : {}))];
  const s: AgentsState = { loaded: true, wallet: { address: ME, stopped: false }, coins: [{ name: "Sepolia", amount: "0.84 ETH", some: true }, { name: "Local chain 31337", amount: "9,998.2 ETH", some: true }, { name: "Monad Testnet", silent: true }, { name: "Another", amount: "0 ETH" }, { name: "More", amount: undefined }], work, on: 0 };
  const states: Partial<AgentsState>[] = [
    {}, { on: 1 }, { on: 2 }, { on: 3 }, { on: 4 }, { on: 11 }, { on: 34 }, { work: [] }, { work: [], coins: null }, { coins: null, coinsWhy: "kura's daemon does not answer." }, { coins: [] }, { wallet: { address: ME, stopped: true } }, { error: LONG.slice(0, 110) },
    { wallet: null, work: [] }, { wallet: null }, { wallet: null, work: [], loaded: false }, { wallet: null, broken: "/home/someone/.kura/agents.json cannot be read", work: [] }, { wallet: null, broken: "/home/someone/.kura/agents.json cannot be read" },
    { form: stopForm({}) }, { form: stopForm({ busy: "Stopping them" }), work: [] }, { work: Array.from({ length: 12 }, (_, n) => did(0, { agent: `agent number ${n} with a long name` })), coins: Array.from({ length: 9 }, (_, n) => ({ name: `Local chain 3133${n}`, silent: true })) },
  ];
  test("every state at every size", () => { for (const more of states) for (const p of [at, full]) expect([more, ...faults((look) => paintAgents(look, p, { ...s, ...more }))]).toEqual([more]); }, 60_000);
  test("says what they are, did and may not", () => {
    everywhere((l) => paintAgents(l, at, { ...s, wallet: null, work: [] }), "kura agents create", "never touch yours");
    everywhere((l) => paintAgents(l, at, { ...s, wallet: { address: ME, stopped: true } }), "Stopped", "kura agents start");
    everywhere((l) => paintAgents(l, at, { ...s, on: 1 }), "Base is a real network");
    everywhere((l) => paintAgents(l, at, s), "dex-tester", "0.84 ETH", "unning");
    everywhere((l) => paintAgents(l, at, { ...s, form: stopForm({}) }), "Stop all agents?", "kura agents start", "Let them go on");
  });
  test("names from outside", () => hostile((look, h) => paintAgents(look, at, { ...s, coins: [{ name: h, amount: h }], work: [did(0, { agent: h.slice(0, 40), what: h, network: h.slice(0, 60), site: h.slice(0, 60), did: "refused", why: h.slice(0, 60) }), ...work] })));
});
