// The wallets the agents use without him: what they are and have at the left, the one
// for real money first, and at the right what they did, with everything about the
// entry he is on under it.
import { beside, card, cards, clip, days, Flow, mark, markSize, marks, page, plain, under, width, wrap, type Canvas, type Inner, type Keys, type Look, type Page, type Place } from "../../look/index.ts";
import type { AgentsEntry } from "../../core/agents.ts";
import type { MoneyStatus } from "../../core/money/types.ts";
import { formCard, formFlow, formRows, type Form } from "./form.ts";
import { closable, closeHint, counts, moment, moneyFlow, moneyParts, named, othersOpen, rowsOf, shortly, stack, START, titlePart, yours, type MoneyNow, type Part } from "./money.ts";
import { clockOf, dayOf, dollars, siteName } from "./says.ts";

export interface Work {
  ts: number; agent: string; what: string; network?: string; site?: string; did: AgentsEntry["did"]; hash?: string; why?: string;
  // Of the wallet for real money, in dollars: what counted, what left, the fee, and what got it.
  money?: boolean; purse?: string; usd?: number; gone?: number; fee?: number; into?: string; until?: number; nonce?: number;
}
export interface Coins { name: string; amount?: string; some?: boolean; silent?: boolean } // neither: still asked
export interface AgentsState {
  loaded: boolean;
  broken?: string;                                     // its file cannot be read
  wallet: { address: string; stopped: boolean } | null;
  coins: Coins[] | null; coinsWhy?: string;            // null: not known, or why not
  work: Work[];                                        // newest first
  on: number;
  error?: string;
  // The one for real money. Undefined: not known yet, or why not.
  money?: MoneyStatus; moneyWhy?: string; moneyError?: string; moneyBusy?: string;
  top?: boolean;                                       // in the plain column: he is above the list
  form?: Form; keys?: Keys;
}
export { START };
export const CREATE = "kura agents create", STOP = "kura agents stop";

// The log keeps the reason of a refusal as one word. `money`: the wallet for real money said it.
export function whyWords(reason: string | undefined, network?: string, money = false): string {
  switch (reason) {
    case "limit": return "It did not fit into the limit.";
    case "unlimited": return "It wanted to take as much as it likes, and that is never signed for agents.";
    case "no_price": return "Nobody could say what it costs, so kura could not count it.";
    case "bad_trade": return "Far less would have come back than what leaves.";
    case "real_networks_off": return `${network ? `${network} is a real network` : "It would hold on a real network"}, and real money was off for it then.`;
    case "stopped": return "You had stopped the agents.";
    case "unreadable": return money ? "kura could not read what it allows, or it holds for too long." : "Nobody can see what it would allow: a hash, or data that does not say what it means.";
    case "danger": return money ? "kura found the site or the address behind it unsafe." : "It signs in to another site than the one that asked.";
    case "would_fail": return `${network ?? "The network"} says that it would fail.`;
    case "unreachable": return `${network ?? "The network"} did not answer.`;
    case "unknown_network": return "kura does not know this network.";
    case "not_supported": return "The agents' wallet does not do this kind of thing.";
    case "bad_agent": return "It did not say which agent it is.";
    case "bad_request": return "The question was not put together right.";
    case "no_such_wallet": return "It asked for another wallet than the one of the agents.";
    case "unclear": return "It was signed and handed over. Nobody could say whether it arrived.";
  }
  return reason ? `kura calls it: ${reason}` : "No reason was kept.";
}

export const stopForm = (told: { error?: string; busy?: string }, money?: MoneyStatus): Form => ({
  title: "Stop all agents?", ...told, about: `From then on nothing is signed with their wallet${money?.exists ? "s, also not with real money" : ""}. What is sent already stays sent.`,
  facts: [["They go on with", START], ...(money?.open.length ? [["Still open", closeHint(money)] as [string, string]] : []), ...(money && othersOpen(money) ? [["In others", `${othersOpen(money)} can still leave: w, then c`] as [string, string]] : [])],
  answers: [{ k: "y", does: "Stop them", usual: false }, { k: "n", does: "Let them go on", usual: true }],
});

const keysOf = (s: AgentsState, look: Look): Keys => {
  if (s.keys) return s.keys;
  if (s.form) return [["y", "Stop them"], ["n", "Let them go on"]];
  const m = s.money?.exists ? s.money : undefined, running = !!s.wallet && !s.wallet.stopped, all: [boolean, string, string, string][] = [
    [!!s.work.length, "j k", "Move", "Move"], [running, "x", "Stop all agents", m ? "Stop all" : "Stop all agents"],
    [!!m && running && counts(m), "f", "Real money off", "Real money off"], [!!m && running, "l", "Set the limit", "Limit"], [!!m && closable(m) > 0, "c", "Take back what is open", "Take back"], [!!m, "t", "Take everything out", "Take out"], [!!m && !!named(m), "w", "Next wallet", "Next"],
    [running && !!s.money && !m && !s.money.error, "m", "Wallet for real money", "Real money"],
    [!!m && !!s.wallet, "y Y", "Copy address, real or test", "Copy real, test"], [!!m && !s.wallet, "y", "Copy real address", "Copy real"], [!m && !!s.wallet, "y", "Copy address", "Copy address"],
    [!!s.work[s.on]?.hash, "o", "Open in explorer", m ? "Explorer" : "Open in explorer"], [true, "g", "Ask again", m ? "Again" : "Ask again"], [true, "esc", "Back", "Back"],
  ];
  return all.flatMap(([is, key, long, short]) => (is ? [[key, look.width >= 130 ? long : short] as [string, string]] : []));
};
// "sent", or how much of the limit it took.
const ended = (w: Work): string => (w.usd && w.did !== "refused" ? dollars(w.usd) : w.did);
const TESTS = "The agents' test wallet";
const toneOf = (w: Work) => (w.did === "refused" ? "danger" as const : "second" as const);
// "4 sent, 1 refused", for one agent on one day.
function tally(work: Work[], agent: string, day: string): string {
  const own = work.filter((w) => w.agent === agent && dayOf(w.ts) === day), n = (did: Work["did"]) => own.filter((w) => w.did === did).length;
  return (["sent", "signed", "refused", "connected"] as const).filter((d) => n(d) && (d !== "connected" || own.length === n(d))).map((d) => (d === "connected" ? d : `${n(d)} ${d}`)).join(", ");
}

const NOBODY = "With a wallet of their own, agents can try things on test networks without asking you, and never touch yours.";
const HOW = "It takes a terminal and your finger. The key is a new one, and real networks stay off.";
// One quiet line where there is no wallet for real money.
const noMoney = (s: AgentsState): string => (!s.money ? s.moneyWhy ?? "Asking about real money" : s.money.error ? yours(s.money.error) : "Real money is off. m makes a wallet for it, with a limit you set.");
// What happened to the money, as far as anybody knows.
function moneyOf(w: Work): string {
  if (w.usd === undefined) return "";
  const gone = w.gone === undefined ? "" : w.into ? `${dollars(w.gone)} went into ${w.into}, and nothing with a price came back` : w.gone || w.fee === undefined ? `${dollars(w.gone)} really left` : "only the fee really left";
  const says = [`It counts ${dollars(w.usd)}${gone ? `: ${gone}` : ""}${w.fee ? `, the fee was ${dollars(w.fee)}` : ""}.`, w.until && w.until * 1000 > Date.now() ? `It can be used until ${moment(w.until)}.` : ""];
  return says.filter(Boolean).join(" ");
}

export function paintAgents(look: Look, place: Place, s: AgentsState): Canvas {
  const keys = keysOf(s, look), on = Math.max(0, Math.min(s.on, s.work.length - 1)), e = s.work[on];
  const day = e ? dayOf(e.ts) : "Today", own = s.money?.exists ? s.work.filter((w) => !w.money) : s.work, names = [...new Set(own.filter((w) => dayOf(w.ts) === day).map((w) => w.agent))];
  const running = s.wallet && !s.wallet.stopped;
  const coins = (s.coins ?? []).slice().sort((a, b) => Number(!!b.some) - Number(!!a.some) || Number(!!a.silent) - Number(!!b.silent));
  const has = (c: Coins) => c.amount ?? (c.silent ? "no answer" : "...");
  const noCoins = s.coinsWhy ?? (s.coins ? "No test network is there." : "Asking the test networks");
  // About one entry: who, where, and what came of it.
  const whence = (w: Work) => [w.network && `on ${w.network}`, w.purse && s.money && named(s.money) && `with ${w.purse}`, w.site && siteName(w.site)].filter(Boolean).join(", ");
  const result = (w: Work): string => (w.did === "refused" ? `Refused. ${whyWords(w.why, w.network, w.money)}` : w.hash ? `sent as ${w.hash}` : w.did === "connected" ? "It saw the address of their wallet." : w.did === "signed" ? "signed, nothing was sent" : w.did === "made" ? "You made it. It starts empty and off." : w.did);
  // Written down before it goes out, and again when a block has it.
  const young = (w: Work) => w.why === "unclear" && w.nonce !== undefined && Date.now() - w.ts < 120_000;
  const extra = (w: Work): string => [young(w) ? "On its way." : w.did !== "refused" && w.why ? whyWords(w.why, w.network) : "", moneyOf(w)].filter(Boolean).join(" ");
  const full = coins.filter((c) => c.some), hasCoins = full.length ? full.map((c) => `${has(c)} on ${c.name}`).join(", ") : coins.some((c) => c.amount === undefined && !c.silent) || !coins.length ? noCoins : "It has no test coins.";
  const real: MoneyNow | undefined = s.money?.exists ? { money: s.money, stopped: !!s.wallet?.stopped, error: s.moneyError, busy: s.moneyBusy } : undefined;
  // In a small window both share a card.
  const both = real && { ...real, error: real.error ?? s.error, tests: hasCoins };

  if (!cards(look)) {
    const state = s.wallet ? (running ? "Running" : "Stopped") : undefined;
    const f = new Flow(), row = s.top && real ? -1 : on;
    if (s.form) { formFlow(f.add("The agents' wallet", "agents", { bold: true, right: state, rightTone: running ? "good" : "danger" }).gap(), s.form); return plain(look, f, keys, { row: 0, place }); }
    if (real) { moneyFlow(f, real); f.gap(); }
    f.add(real ? TESTS : "The agents' wallet", "agents", { bold: true, right: state, rightTone: running ? "good" : "danger" });
    if (s.error) f.add(s.error, "danger", { bold: true });
    if (s.broken) f.add(`${s.broken}. Until then it signs nothing.`, "danger", { bold: true });
    else if (!s.loaded) f.add("Reading it", "second");
    else if (!s.wallet) f.add("There is none yet.", "text", { bold: true }).gap().add(NOBODY, "second").gap().add("Make it with", "second").add(CREATE, "text", { bold: true }).add(HOW, "second");
    else {
      f.add(s.wallet.address, "second").add(running ? (real ? "On test networks only." : `On test networks only. ${noMoney(s)}`) : `It signs nothing. Let them go on: ${START}`, "second");
      f.add(hasCoins, "text");
    }
    for (const n of names) f.add(n, "agents", { right: tally(own, n, day) });
    if (!s.work.length && s.wallet) f.gap().add("They did nothing yet.", "second");
    s.work.forEach((w, n) => {
      if (!n || dayOf(w.ts) !== dayOf(s.work[n - 1]!.ts)) f.gap().add(`What they did, ${dayOf(w.ts).replace(/^(To|Yes)/, (d) => d.toLowerCase())}`, "second", { bold: true });
      f.add(`${clockOf(w.ts)}  ${clip(w.what, n === row ? 400 : 60)}`, "text", { right: ended(w), rightTone: n === row ? "text" : toneOf(w), row: n, bold: n === row });
      if (n === row) f.add([w.agent, whence(w)].filter(Boolean).join(" "), "second").add([result(w), extra(w)].filter(Boolean).join(" "), toneOf(w));
    });
    return plain(look, f, keys, { row: s.work.length && row >= 0 ? row : undefined, place });
  }

  const pg = page(look, keys, { toast: place.toast, ...(s.wallet || s.work.length ? {} : { max: 124 }) }), { cv, p, body } = pg;
  const put = (i: Inner, y: number, text: string, fg = p.second, bold = false) => { for (const l of wrap(text, i.w)) if (y <= i.b) cv.text(i.l, y++, l, fg, { bold }); return y; };
  if (!s.wallet && !s.work.length) {
    // Nothing to show yet: one card, and what he can do.
    const h = Math.min(body.h, pg.tall ? 16 : 13), i = card(pg, { ...body, y: body.y + Math.floor((body.h - h) / 2), h }, p.hero);
    cv.text(i.l, i.t, "The agents' wallet", p.agents, { bold: true });
    let y = i.t + 2;
    if (s.broken) { y = put(i, y, `${s.broken}.`, p.danger, true); put(i, y, "Until then it signs nothing."); return cv; }
    if (!s.loaded) { put(i, y, "Reading it"); return cv; }
    y = put(i, y, "There is none yet.", p.text, true) + 1;
    y = put(i, y, NOBODY) + 1;
    cv.text(i.l, y, "Make it with", p.second);
    cv.text(i.l + 14, y, ` ${CREATE} `, p.text, { bold: true, bg: p.field });
    put(i, y + (pg.tall ? 2 : 1), HOW);
    return cv;
  }

  const small = !pg.two, state = s.broken ? "Its file cannot be read, it signs nothing" : !s.wallet ? "There is none any more" : running ? "Running" : "Stopped";
  const line = (y: number, l: number, r: number, left: string, right: string, fg: string, bold = false): void => { const x = cv.right(r, y, clip(right, Math.floor((r - l) * 0.8)), p.text, { bold }); cv.text(l, y, clip(left, x - l - 2), fg, { bold: fg === p.agents }); };
  // A list that says when there is more of it than room.
  const some = <T,>(list: T[], rows: number, one: (e: T, n: number) => void, more: (n: number, rest: number) => void) => { const n = list.length > rows ? rows - 1 : list.length; list.slice(0, n).forEach(one); if (n < list.length && rows > 0) more(n, list.length - n); };
  const topH = small && real ? Math.max(8, Math.min(Math.floor(body.h * 0.5), 2 + rowsOf(moneyParts(pg, { l: 0, r: body.w - pg.pad * 2, w: body.w - pg.pad * 2 }, both!), pg.tall))) : 8;
  const [a, b] = small ? under(body, topH) : beside(body, pg.wide ? Math.round(body.w * 0.4) : 48);
  // A form that needs more than the list can give takes its place, or all of a window without room for two.
  const asks = s.form ? formRows(s.form, look, b.w - pg.pad * 2) + (pg.tall ? 2 : 0) : 0;
  if (s.form && !pg.wide && asks > b.h) { formCard(pg, body, s.form); return cv; }
  if (real) {
    if (small) { const i = card(pg, a, p.hero); stack(moneyParts(pg, i, both!), i.t, i.b - i.t + 1); }
    else {
      const w = a.w - pg.pad * 2, at = { l: a.x + pg.pad, r: a.x + a.w - pg.pad, w }, rows = (of: Part[]) => 2 + rowsOf(of, pg.tall);
      // Who did how much stands here only where nothing gets narrow by it.
      const free = body.h - 1 - rows(moneyParts(pg, at, real)), every = testParts(at), tests = rows(every) <= free ? every : every.filter((t) => t.keep < 5);
      const h = Math.max(2 + rowsOf(tests, false), Math.min(rows(tests), free)), [top, low] = under(a, a.h - h - 1), i = card(pg, top, p.hero), j = card(pg, low, p.quiet);
      stack(moneyParts(pg, i, real), i.t, i.b - i.t + 1);
      stack(tests, j.t, j.b - j.t + 1);
    }
  } else leftCard();

  function testParts(i: Pick<Inner, "l" | "r" | "w">): Part[] {
    const say = (keep: number, text: string, fg: string, most = 2, air = false, bold = false): Part => { const all = shortly(text, i.w, most); return { keep, h: all.length, air, paint: (y) => all.forEach((l, n) => cv.text(i.l, y + n, l, fg, { bold })) }; };
    return [
      titlePart(pg, i, TESTS, s.broken || !s.wallet ? "Off" : running ? "Running" : "Stopped", !!running, !running),
      ...(s.error ? [say(1, s.error, p.danger, 4, true, true)] : []),
      ...(s.wallet ? [say(3, s.wallet.address, p.second, 1, true)] : []),
      ...(running ? [say(4, hasCoins, p.text)] : [say(2, s.broken ?? `Nothing is signed. ${s.wallet ? `Let them go on with ${START}.` : `Make a new one with ${CREATE}.`}`, p.text)]),
      ...names.slice(0, 4).map((n, k): Part => ({ keep: 6 + k, h: 1, air: !k, paint: (y) => line(y, i.l, i.r, n, `${tally(own, n, day)}${day === "Today" ? " today" : ""}`, p.agents) })),
    ];
  }
  function leftCard(): void {
    const i = card(pg, a, p.hero);
    cv.text(i.l, i.t, "The agents' wallet", p.agents, { bold: true });
    if (small) {
      if (running) cv.right(i.r, i.t, "Running, test networks only", p.text, { bold: true });
      else mark(cv, i.r - markSize({ s: state, kind: "waiting" }), i.t, { s: state, kind: "waiting" });
      if (s.wallet) cv.text(i.l, i.t + 1, s.wallet.address, p.second);
      const half = i.l + Math.floor(i.w * 0.44), y = i.t + 2;
      if (!coins.length) cv.text(i.l, y, clip(noCoins, half - i.l), p.second);
      some(coins, 3, (c, n) => line(y + n, i.l, half, c.name, has(c), p.second), (n, rest) => cv.text(i.l, y + n, `and ${rest} more`, p.dim));
      some(names, 3, (n, k) => line(y + k, half + 4, i.r, n, tally(s.work, n, day), p.agents), (n, rest) => cv.text(half + 4, y + n, `and ${rest} more`, p.dim));
      const foot = s.error ?? (running ? noMoney(s) : s.wallet ? `Let them go on: ${START}` : `Make one: ${CREATE}`);
      cv.text(i.l, i.b, clip(foot, i.w), s.error ? p.danger : p.second);
    } else {
      let y = i.t + (pg.tall ? 2 : 1);
      if (s.wallet) {
        for (const l of wrap(s.wallet.address, i.w)) cv.text(i.l, y++, l, p.text);
        y = put(i, y, "a key of its own, nothing to do with yours") + 1;
      }
      if (running) { cv.text(cv.text(i.l, y++, "Running", p.good, { bold: true }) + 2, y - 1, "on test networks only", p.text); y = put(i, y, noMoney(s)); }
      else {
        if (width(state) + 2 <= i.w) mark(cv, i.l, y++, { s: state, kind: "waiting" });
        else y = put(i, y, state, p.danger, true);
        y = put(i, y, s.broken ?? (s.wallet ? "It signs nothing. To let them go on:" : "To make a new one:"));
        if (!s.broken) cv.text(i.l, y++, ` ${s.wallet ? START : CREATE} `, p.text, { bold: true, bg: p.field });
      }
      if (s.error) y = put(i, y, s.error, p.danger, true);
      y++;
      // What is left is shared by the coins and the agents of the day.
      const always = "A hash instead of words, and typed data that names no network.", tail = pg.tall ? wrap(always, i.w).length + 2 : 0;
      const left = i.b - y + 1, forNames = names.length ? Math.min(names.length + 2, Math.max(3, Math.floor(left / 2))) : 0;
      const forCoins = Math.max(1, Math.min(Math.max(1, coins.length), left - forNames - 1));
      if (s.wallet) {
        cv.text(i.l, y++, "Has", p.second);
        if (!coins.length) put(i, y, noCoins, p.text);
        some(coins, forCoins, (c, n) => line(y + n, i.l, i.r, c.name, has(c), p.text, !!c.some), (n, rest) => cv.text(i.l, y + n, `and ${rest} more`, p.dim));
        y += forCoins + 1;
      }
      if (names.length && y < i.b) {
        cv.text(i.l, y++, day, p.second);
        const rows = Math.min(names.length, i.b - y + 1);
        some(names, rows, (n, k) => line(y + k, i.l, i.r, n, tally(s.work, n, day), p.agents), (n, rest) => cv.text(i.l, y + n, `and ${rest} more`, p.dim));
        y += rows + 1;
      }
      if (tail && i.b - y + 1 >= tail - 1) { cv.text(i.l, y, "Always refused", p.second); put(i, y + 1, always, p.text); }
    }
  }

  // What they did, and all about the one he is on.
  // A question takes a card of its own under it.
  const alone = asks > b.h - (pg.tall || small ? 7 : 10), [c, question] = asks && !alone ? under(b, b.h - asks - 1) : [b, b];
  if (s.form) formCard(pg, question, s.form);
  if (s.form && alone) return cv;
  const j = card(pg, c, p.quiet), today = s.work.filter((w) => dayOf(w.ts) === "Today").length;
  let t = j.t;
  if (pg.tall) {
    cv.text(j.l, t, "What they did", p.text, { bold: true });
    let end = j.r;
    for (const m of marks(place).filter((m) => m.kind === "old")) { end -= markSize(m); mark(cv, end, t, m); end -= 2; }
    if (today) cv.right(end, t, `${today} today`, p.second);
    t += 2;
  }
  if (!e) { put(j, t, "Nothing yet. Every transaction, signature and refusal shows up here.", p.second); return cv; }
  // The part under the list grows with what there is to say, and never eats the list.
  const lines: { s: string; fg: string; bold?: boolean }[] = [
    ...wrap(e.what, j.w).map((s) => ({ s, fg: p.text, bold: true })),
    { s: clip(e.agent, j.w), fg: p.agents, bold: true },
    ...(width(e.agent) + 2 + width(whence(e)) <= j.w ? [] : wrap(whence(e), j.w).map((s) => ({ s, fg: p.second }))),
    ...wrap(result(e), j.w).map((s) => ({ s, fg: e.did === "refused" ? p.danger : p.second })),
    ...(extra(e) ? wrap(extra(e), j.w).map((s) => ({ s, fg: p.text })) : []),
  ];
  const air = pg.tall ? 1 : 0, most = Math.max(5, Math.floor(j.box.h * 0.6));
  const foot = s.form ? 0 : Math.min(most, Math.max(lines.length, small ? 3 : 4) + 1 + air);
  const costs = j.w >= 60 ? Math.max(0, ...s.work.map((w) => (w.usd ? width(dollars(w.usd)) : 0))) : 0;
  days(pg, j, t, s.form ? j.b : j.box.y + j.box.h - foot - 1 - air, s.work, (w) => dayOf(w.ts), on, (w, r) => {
    const quiet = cv.tone(j.l, r) === p.field ? p.second : p.dim, end = cv.right(j.r, r, j.w < 60 ? ended(w) : w.did, cv.tone(j.l, r) === p.field ? p.text : p[toneOf(w)], { bold: w.did === "refused" }) - 2;
    let x = cv.text(j.l, r, clockOf(w.ts), quiet) + 2;
    if (j.w >= 60) { cv.text(x, r, clip(w.agent, 14), p.agents, { bold: true }); x += Math.min(14, Math.max(...s.work.map((o) => width(o.agent)))) + 2; }
    // What it took of the limit has a column of its own where there is room.
    const cost = costs && w.usd ? dollars(w.usd) : "", mid = costs ? j.r - 11 - costs - 2 : end;
    if (cost) cv.right(j.r - 11, r, cost, p.text);
    const net = j.w >= 72 && w.network ? cv.right(mid, r, clip(w.network, 22), p.second) - 2 : mid;
    cv.text(x, r, clip(w.what, net - x), p.text);
  }, !s.form);
  if (s.form) return cv;
  const box = { ...j.box, y: j.box.y + j.box.h - foot, h: foot };
  cv.fill(box.x, box.y, box.w, box.h, p.hero);
  const room = foot - 1 - air, cut = lines.length > room;
  lines.slice(0, cut ? room - 1 : room).forEach((l, n) => { const at = cv.text(j.l, box.y + air + n, l.s, l.fg, { bold: l.bold }); if (l.fg === p.agents && at + 2 + width(whence(e)) <= j.r) cv.text(at + 2, box.y + air + n, whence(e), p.second); });
  if (cut) cv.text(j.l, box.y + air + room - 1, `${lines.length - room + 1} more lines, make the window larger`, p.dim);
  return cv;
}
