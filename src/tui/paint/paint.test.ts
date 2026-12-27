import { describe, expect, test, setDefaultTimeout } from "bun:test";
import { faults, HOSTILE, lookOf, words, wrong } from "../../look/check.ts";
import type { Look, Place } from "../../look/index.ts";
import type { KuraChainConfig, PortfolioToken, WalletProfile } from "../../core/types.ts";
import { BUNDLED_CHAINS } from "../../core/chains.ts";
import type { MoneyStatus } from "../../core/money/types.ts";
import { paintAgents, stopForm, whyWords, type AgentsState, type Work } from "./agents.ts";
import { paintKeys } from "./keys.ts";
import { addressForm, detailsForm, inOrder, numberForm, paintNetworks, removeNetwork, type NetworksState, type Route } from "./networks.ts";
import { closeForm, doneForm, FINGER, kindForm, KINDS, limitForm, makeForm, outForm, ruleOf, typedFrom, yours, type Typed } from "./money.ts";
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

describe("the agents' real money", () => {
  const NOW = Math.floor(Date.now() / 1000), SHARE = { chainId: 8453, symbol: "POOL", amount: "1", money: false };
  const on: MoneyStatus = {
    name: "default", names: ["default"], exists: true, address: YOU, rule: { rule: "limit", daily: 2_500, on: [8453] }, usedDay: 1_610, usedAll: 1_610, left: 890, freeAt: NOW + 60, gone: 4, into: 1_000,
    holdings: [{ chainId: 8453, symbol: "ETH", amount: "0.01", cents: 2_500, money: true }, { chainId: 8453, symbol: "USDC", amount: "19.98", cents: 1_998, money: true }, SHARE],
    open: [{ chainId: 8453, symbol: "USDC", amount: "2", spender: ME, cents: 200 }], usable: [], whole: true,
  };
  const off: MoneyStatus = { name: "default", names: ["default"], exists: true, address: YOU, rule: { rule: "off", on: [] }, usedDay: 0, usedAll: 0, gone: 0, into: 0, holdings: [{ chainId: 8453, symbol: "ETH", amount: "0", cents: 0, money: true }], open: [], usable: [], whole: true };
  const many: MoneyStatus = { ...on, open: Array.from({ length: 8 }, () => on.open[0]!), holdings: [...on.holdings, ...Array.from({ length: 14 }, (_, n) => ({ ...SHARE, symbol: `POOL${n}` }))] };
  const stuck: MoneyStatus = { ...on, open: [], usable: ["one transaction over $10.02 is still on its way (number 3)"], waiting: 1 };
  const work: Work[] = [
    { ts: Date.now(), agent: "research", what: "Swap 10 USDC for 0.004 ETH", network: "Base", did: "sent", hash: HASH, money: true, usd: 10.02, gone: 10, fee: 0.02 },
    ...["limit", "unlimited", "no_price", "bad_trade", "real_networks_off", "danger", "unreadable"].map((why, n): Work => ({ ts: Date.now() - n * 1e7, agent: "research", what: "Send 100 USDC", network: "Base", did: "refused", why, money: true })),
    { ts: Date.now() - 9e7, agent: "research", what: "Deposit 5 USDC", network: "Base", did: "sent", hash: HASH, money: true, usd: 5, gone: 5, into: YOU, until: NOW + 900 },
  ];
  const s: AgentsState = { loaded: true, wallet: { address: ME, stopped: false }, coins: [{ name: "Sepolia", amount: "0.84 ETH", some: true }], work, on: 0, top: true, money: on };
  const typed: Typed = { kind: "daily", daily: "40", total: "", ends: "2h" }, mine = Array.from({ length: 9 }, (_, n) => ({ name: `wallet-${n}`, address: ME }));
  // Eight wallets with the longest names there can be, and one of them on the screen.
  const NAMES = ["default", ...Array.from({ length: 7 }, (_, n) => `${"a-very-long-name-".padEnd(19, "x")}${n}`)];
  const eight: MoneyStatus = { ...on, name: NAMES[7]!, names: NAMES, others: NAMES.slice(0, 7).map((name) => ({ name, rule: on.rule, open: 200 })) };
  const two: MoneyStatus = { ...on, name: "trading", names: ["default", "trading"], others: [{ name: "default", rule: { rule: "limit", daily: 300, on: [8453] }, open: 500 }] };
  const states: Partial<AgentsState>[] = [
    {}, { top: false }, { on: 8, top: false }, { money: eight }, { money: two }, { money: { ...two, off: "the count of the agents' real money is gone: the user sets the limit again with kura agents limit --wallet trading" } }, { money: off }, { money: { ...off, exists: false } }, { money: undefined }, { money: undefined, moneyWhy: LONG }, { money: { ...off, exists: false, error: LONG } }, { money: many }, { work: [] },
    { money: { ...on, rule: { ...on.rule, total: 10_000, until: NOW + 99_999 }, usedAll: 9_999, left: 1 } }, { money: { ...on, rule: { rule: "none", on: [8453], until: NOW + 600 }, left: undefined } }, { money: { ...on, usedDay: 9_000, left: 0 } },
    { money: { ...on, off: "kura was updated: the user has to set the limit again", left: 0 } }, { money: { ...on, lost: true } }, { money: { ...on, holdings: [], whole: undefined, error: LONG } }, { money: { ...on, usable: Array(9).fill("one signature over $10.00 can still be used until 14:05") } }, { money: { ...on, open: [{ ...on.open[0]!, until: NOW + 900 }], usable: ["one transaction over $10.02 is still on its way (number 3)"] } }, { wallet: { address: ME, stopped: true }, money: off }, { wallet: null, broken: "/home/someone/.kura/agents.json cannot be read" },
    { moneyError: LONG }, { moneyBusy: "Off from now on. Writing it down." }, { error: LONG.slice(0, 110) },
  ];
  test("every state at every size", () => { for (const [n, more] of states.entries()) for (const p of n % 5 ? [at] : [at, full]) expect([more, ...faults((look) => paintAgents(look, p, { ...s, ...more }))]).toEqual([more]); }, 60_000);

  const told = [{ error: LONG }, { busy: FINGER }];
  test("every form at every size", () => {
    for (const t of told) for (const form of [
      stopForm({}, on), makeForm(t), ...KINDS.map((k) => kindForm(k.value, t)), ...KINDS.map((k) => limitForm(many, { ...typed, kind: k.value }, "ends", [8453], t)), limitForm(off, { ...typed, daily: "x", ends: "x" }, "daily", [8453], t),
      ...[{}, t].flatMap((t) => [on, many].map((m) => limitForm({ ...m, lost: true }, { ...typed, total: "100" }, "ends", [8453], t))),
      closeForm(on, t), closeForm(many, t), closeForm(stuck, t), closeForm({ ...many, waiting: 1, usable: stuck.usable }, t), outForm(on, undefined, 0, t), outForm(on, [], 0, t), ...[0, 4, 8].map((n) => outForm(on, mine, n, t)),
      doneForm("It went to main", { ok: true, moved: many.holdings, left: Array.from({ length: 30 }, () => LONG) }),
    ]) expect([form.title, ...faults((look) => paintAgents(look, at, { ...s, form, keys: [["enter", "Go on"], ["esc", "Back"]] }))]).toEqual([form.title]);
  }, 60_000);

  test("the rule, what is left and the way to turn it off are on the screen at every size", () => {
    for (const look of [...SHOWN, [60, 14], [48, 16], [78, 24], [130, 29]].map(([w, h]) => lookOf(w!, h!))) {
      const now = text(paintAgents(look, at, s));
      for (const it of ["The agents' real money", "On", "$25 a day on Base", "$8.90, more at", "Real money off"]) expect(now).toContain(it);
      expect(now).not.toMatch(/spent/i);
    }
    everywhere((l) => paintAgents(l, at, { ...s, wallet: { ...s.wallet!, stopped: true }, money: off }), "Stopped", "kura agents start");
    everywhere((l) => paintAgents(l, at, { ...s, money: { ...on, off: "kura was updated: the user has to set the limit again" } }), "Off", "kura was updated: you have to set the");
    everywhere((l) => paintAgents(l, at, { ...s, moneyError: "It could not be turned off." }), "It could not be turned off.");
    everywhere((l) => paintAgents(l, at, { ...s, money: off }), "It signs nothing until you set a limit.");
    everywhere((l) => paintAgents(l, at, { ...s, money: { ...off, exists: false } }), "Real money is off. m makes a wallet");
  });
  test("what is known about it, where there is room", () => {
    const now = text(paintAgents(lookOf(192, 40), at, s));
    for (const it of [YOU, "$16.10 of $25 in 24 hours", "2 USDC to 0x5A11...Feed, $2.00", "$44.98: 0.01 ETH, 19.98 USDC", "1 POOL. The limit does not hold for it.", "about $0.04 in 24 hours, $10.00 into protocols", "$10.02", "It counts $10.02: $10.00 really left, the fee was $0.02."]) expect(now).toContain(it);
    const open = text(paintAgents(lookOf(192, 40), at, { ...s, money: { ...on, open: [{ ...on.open[0]!, until: NOW + 900 }], usable: ["one signature over $3.00 can still be used until 14:05"] } }));
    for (const it of [/Feed, \$2\.00, until /, "One signature over $3.00 can still be used"]) expect(open).toMatch(it);
    expect(text(paintAgents(lookOf(153, 31), at, { ...s, money: { ...on, error: "Base does not answer: is its node running?" } }))).toContain("Base does not answer.");
  });
  test("what no block took can be taken back too", () => {
    everywhere((l) => paintAgents(l, at, { ...s, money: stuck }), "Take back");
    const form = text(paintAgents(lookOf(153, 31), at, { ...s, form: closeForm(stuck, {}) }));
    for (const it of ["Take back what is still on its way?", "One transaction over $10.02 is still on its way (number 3).", "Take it back"]) expect(form).toContain(it);
    expect(closeForm({ ...stuck, open: on.open }, {}).title).toBe("Take back 1 approval and what is still on its way?");
    expect(closeForm({ ...stuck, waiting: undefined }, {}).title).toBe("Take back 0 approvals?");
    expect(doneForm("Done", { ok: true, closed: [{ chainId: 8453, nonce: 3, unclear: true }] }).lines).toEqual(["Taken back: transaction number 3, not confirmed yet."]);
  });
  test("why something was refused", () => {
    const why = (n: number) => text(paintAgents(lookOf(192, 35), at, { ...s, on: n, top: false }));
    expect(why(1)).toContain("Refused. It did not fit into the limit.");
    expect(why(5)).toContain("Base is a real network, and real money was off for it then.");
    for (const reason of ["limit", "unlimited", "no_price", "bad_trade"]) expect(whyWords(reason)).not.toContain("kura calls it");
    expect(why(8)).toContain(`It counts $5.00: $5.00 went into ${YOU}, and nothing`);
  });
  test("what he types becomes a rule, or he reads why not", () => {
    const rule = (more: Partial<Typed>) => ruleOf({ kind: "daily", daily: "", total: "", ends: "", ...more }, [8453], 1_000);
    expect(rule({ daily: "$25" }).to).toEqual({ rule: "limit", daily: 2_500, on: [8453] });
    expect(rule({ daily: " 12.5 ", total: "100", ends: "2h" })).toEqual({ to: { rule: "limit", daily: 1_250, total: 10_000, on: [8453], until: 8_200 }, forSeconds: 7_200 });
    expect(rule({ kind: "total", daily: "7", total: "30" }).to).toEqual({ rule: "limit", total: 3_000, on: [8453] });
    expect(rule({ kind: "none", daily: "7", ends: "30m" }).to).toEqual({ rule: "none", on: [8453], until: 2_800 });
    for (const daily of ["", "0", "-1", "1,000", "1.234", "1e3", "ten"]) expect([daily, rule({ daily }).at]).toEqual([daily, "daily"]);
    for (const [more, at] of [[{ daily: "1", total: "x" }, "total"], [{ daily: "1", ends: "2" }, "ends"], [{ daily: "1", ends: "0h" }, "ends"], [{ daily: "1", ends: "366d" }, "ends"], [{ kind: "none" }, "ends"], [{ kind: "total" }, "total"]] as const) expect(rule(more)).toMatchObject({ at, bad: expect.any(String) });
    // It begins with what is set, and never ends later than that by itself.
    expect(typedFrom({ rule: "limit", daily: 2_550, total: 100_000, on: [8453], until: 1_330 }, 1_000)).toEqual({ kind: "daily", daily: "25.50", total: "1000", ends: "5m" });
    const day = 86_400;
    for (const rule of ["limit", "none"] as const) for (const left of [1, 59, 60, 3_600, day, 6 * day, 7 * day, 30 * day, 365 * day]) {
      const was = { rule, ...(rule === "limit" && { daily: 2_500 }), on: [8453], until: 1_000 + left }, { to, bad } = ruleOf(typedFrom(was, 1_000), [8453], 1_000);
      expect([left, bad, to!.until! <= Math.max(was.until, 1_060), was.until - to!.until! < 3_600]).toEqual([left, undefined, true, true]);
    }
  });
  test("a count that was lost is said", () => {
    const words = "count was lost, so this day counts as used up", form = (m: MoneyStatus, more: Partial<Typed>) => text(paintAgents(lookOf(153, 31), at, { ...s, form: limitForm(m, { ...typed, ...more }, "daily", [8453], {}) }));
    for (const money of [{ ...on, lost: true as const }, { ...off, lost: true as const, open: on.open }]) expect(text(paintAgents(lookOf(153, 31), at, { ...s, money }))).toContain(words);
    expect([form({ ...on, lost: true }, {}).includes(words), form({ ...on, lost: true }, { kind: "total", total: "30" }).includes(words), form(on, {}).includes(words)]).toEqual([true, false, false]);
  });
  test("whether his finger is asked for, and all that is at risk", () => {
    const says = (m: MoneyStatus, more: Partial<Typed>) => text(paintAgents(lookOf(153, 31), at, { ...s, form: limitForm(m, { ...typed, ends: "", ...more }, "daily", [8453], {}) }));
    expect(says(on, {})).toContain("asked for, this allows more than now");
    expect(says(on, { daily: "20" })).toContain("not asked for");
    expect(says(on, { daily: "20" })).toContain("sign for $20 a day on Base");
    expect(says(on, { kind: "none", ends: "1h" })).toContain("sign for everything on Base, until");
    expect(says({ ...on, off: "x" }, { daily: "20" })).not.toContain("not asked for");
    expect(says(on, {})).toContain("All of it is at risk, not only the limit");
    expect(says({ ...on, holdings: [{ ...on.holdings[1]!, cents: 18_000 }] }, {})).toContain("$180.00. This is a lot");
    // What went before counts for a new total, and what nobody could read is not nothing.
    expect(says({ ...on, usedAll: 1_610 }, { total: "20" })).toContain("$16.10 of the $20 went before or are still open, $3.90 are left");
    for (const holdings of [[], [on.holdings[0]!]]) expect(says({ ...on, holdings, whole: undefined }, {})).toContain("not all of it is known right now. All of it is at risk");
  });
  test("what the limit does not hold for, and that there is none", () => {
    const form = (kind: Typed["kind"], total = "") => ({ ...s, form: limitForm(on, { ...typed, kind, total }, "ends", [8453], {}) });
    for (const total of ["", "100"]) everywhere((l) => paintAgents(l, at, form("daily", total)), "What agents buy", "Set it");
    for (const [w, h] of [[153, 31], [100, 30]] as const) for (const kind of ["daily", "total"] as const) expect(text(paintAgents(lookOf(w, h), at, form(kind, "100"))).replace(/\s+/g, " ")).toMatch(/What agents buy with it.*So put in only ETH, WETH.*USDC\..*Set it/);
    const none = text(paintAgents(lookOf(153, 31), at, form("none")));
    expect(none).toContain("All this holds for what agents do through kura.");
    for (const it of ["The limit holds", "What agents buy"]) expect(none).not.toContain(it);
  });
  test("a transaction on its way is no trouble", () => {
    const says = (more: Partial<Work>) => text(paintAgents(lookOf(192, 35), at, { ...s, work: [{ ...work[0]!, gone: undefined, fee: undefined, why: "unclear", nonce: 3, ...more }] }));
    expect(says({})).toContain("On its way. It counts $10.02");
    // Not after a while, and not when another one went instead.
    for (const more of [{ ts: Date.now() - 130_000 }, { nonce: undefined }]) expect(says(more)).toContain("Nobody could say whether it arrived.");
  });
  test("each wallet's card says only what was done with it", () => {
    const real = work.slice(0, 1), both = [...real, { ...real[0]!, agent: "shop-test", network: "Sepolia", money: undefined, usd: undefined }], card = (now: string) => now.slice(now.indexOf("The agents' test wallet"));
    const wide = (work: Work[]) => card(text(paintAgents(lookOf(192, 40), at, { ...s, work })).split("\n").map((l) => l.slice(0, 76)).join("\n"));
    expect(wide(both)).toContain("shop-test");
    expect(wide(both)).not.toContain("research");
    expect(wide(real)).not.toContain("sent today");
    // In the plain column too.
    expect(text(paintAgents(lookOf(60, 40), at, { ...s, work: real }))).not.toContain("1 sent");
  });
  test("where everything goes is shown whole", () => { everywhere((l) => paintAgents(l, at, { ...s, form: outForm(on, [{ name: "main", address: "0x5A11" }], 0, {}) }), "$44.98", "0x5A11"); });
  test("what the daemon says to others is said to him", () => {
    expect(["the user stopped the agents' wallet", "the time the user gave is over", "the limit was set for another wallet: the user sets the limit again with kura agents limit", "the user said no a moment ago: ask again in a minute"].map(yours)).toEqual([
      "You stopped the agents' wallet.", "The time you gave is over.", "The limit was set for another wallet: you set the limit again with l.", "You said no a moment ago: try again in a minute."]);
  });
  test("names from outside", () => hostile((look, h) => paintAgents(look, at, { ...s, moneyError: h.length % 2 ? h : undefined, money: { ...on, error: h, holdings: [{ ...SHARE, symbol: h }, { ...on.holdings[0]!, symbol: h }], open: [{ ...on.open[0]!, symbol: h }] }, form: h.length % 3 ? closeForm({ ...on, open: [{ ...on.open[0]!, symbol: h }] }, { error: h }) : undefined })));
  test("the keys have them all", () => {
    for (const [w, h] of [...SHOWN, [120, 40]] as const) { const all = new Set<string>(); for (let from = 0; from < 60; from++) all.add(text(paintKeys(lookOf(w, h), at, from))); for (const it of ["Set its limit", "Real money off, at once", "Take back what is open", "Take everything out", "Stop them all", "Rejects too"]) expect(`${w} ${[...all].join()}`).toContain(it); }
    expect(faults((look) => paintKeys(look, full, 1))).toEqual([]);
  });
});
