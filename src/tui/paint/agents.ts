// The wallet the agents use without him: what it is and has at the left, and at the
// right what they did, with everything about the entry he is on under it.
import { beside, card, cards, clip, days, Flow, mark, markSize, marks, page, plain, under, width, wrap, type Canvas, type Inner, type Keys, type Look, type Page, type Place } from "../../look/index.ts";
import type { AgentsEntry } from "../../core/agents.ts";
import { formCard, formFlow, formRows, type Form } from "./form.ts";
import { clockOf, dayOf, siteName } from "./says.ts";

export interface Work { ts: number; agent: string; what: string; network?: string; site?: string; did: AgentsEntry["did"]; hash?: string; why?: string }
export interface Coins { name: string; amount?: string; some?: boolean; silent?: boolean } // neither: still asked
export interface AgentsState {
  loaded: boolean;
  broken?: string;                                     // its file cannot be read
  wallet: { address: string; stopped: boolean } | null;
  coins: Coins[] | null; coinsWhy?: string;            // null: not known, or why not
  work: Work[];                                        // newest first
  on: number;
  error?: string;
  form?: Form;
}
export const CREATE = "kura agents create", START = "kura agents start", STOP = "kura agents stop";

// The log keeps the reason of a refusal as one word.
export function whyWords(reason: string | undefined, network?: string): string {
  switch (reason) {
    case "real_networks_off": return `${network ? `${network} is a real network` : "It would hold on a real network"}, and those are off for the agents' wallet.`;
    case "stopped": return "You had stopped the agents' wallet.";
    case "unreadable": return "Nobody can see what it would allow: a hash, or data that does not say what it means.";
    case "danger": return "It signs in to another site than the one that asked.";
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

export const stopForm = (told: { error?: string; busy?: string }): Form => ({
  title: "Stop all agents?", ...told, about: "From then on nothing is signed with their wallet. What is sent already stays sent.",
  facts: [["They go on with", START]],
  answers: [{ k: "y", does: "Stop them", usual: false }, { k: "n", does: "Let them go on", usual: true }],
});

const keysOf = (s: AgentsState): Keys => {
  if (s.form) return [["y", "Stop them"], ["n", "Let them go on"]];
  return [...(s.work.length ? [["j k", "Move"]] as Keys : []), ...(s.wallet && !s.wallet.stopped ? [["x", "Stop all agents"]] as Keys : []), ...(s.wallet ? [["y", "Copy address"]] as Keys : []), ...(s.work[s.on]?.hash ? [["o", "Open in explorer"]] as Keys : []), ["g", "Ask again"], ["esc", "Back"]];
};
const toneOf = (w: Work) => (w.did === "refused" ? "danger" as const : "second" as const);
// "4 sent, 1 refused", for one agent on one day.
function tally(work: Work[], agent: string, day: string): string {
  const own = work.filter((w) => w.agent === agent && dayOf(w.ts) === day), n = (did: Work["did"]) => own.filter((w) => w.did === did).length;
  return (["sent", "signed", "refused", "connected"] as const).filter((d) => n(d) && (d !== "connected" || own.length === n(d))).map((d) => (d === "connected" ? d : `${n(d)} ${d}`)).join(", ");
}

const NOBODY = "With a wallet of their own, agents can try things on test networks without asking you, and never touch yours.";
const HOW = "It takes a terminal and your finger. The key is a new one, and real networks stay off.";

export function paintAgents(look: Look, place: Place, s: AgentsState): Canvas {
  const keys = keysOf(s), on = Math.max(0, Math.min(s.on, s.work.length - 1)), e = s.work[on];
  const day = e ? dayOf(e.ts) : "Today", names = [...new Set(s.work.filter((w) => dayOf(w.ts) === day).map((w) => w.agent))];
  const running = s.wallet && !s.wallet.stopped;
  const coins = (s.coins ?? []).slice().sort((a, b) => Number(!!b.some) - Number(!!a.some) || Number(!!a.silent) - Number(!!b.silent));
  const has = (c: Coins) => c.amount ?? (c.silent ? "no answer" : "...");
  const noCoins = s.coinsWhy ?? (s.coins ? "No test network is there." : "Asking the test networks");
  // About one entry: who, where, and what came of it.
  const whence = (w: Work) => [w.network && `on ${w.network}`, w.site && siteName(w.site)].filter(Boolean).join(", ");
  const result = (w: Work): string => (w.did === "refused" ? `Refused. ${whyWords(w.why, w.network)}` : w.hash ? `sent as ${w.hash}` : w.did === "connected" ? "It saw the address of their wallet." : w.did === "signed" ? "signed, nothing was sent" : w.did);
  const extra = (w: Work): string => (w.did !== "refused" && w.why ? whyWords(w.why, w.network) : "");

  if (!cards(look)) {
    const state = s.wallet ? (running ? "Running" : "Stopped") : undefined;
    const f = new Flow().add("The agents' wallet", "agents", { bold: true, right: state, rightTone: running ? "good" : "danger" });
    if (s.form) { f.gap(); formFlow(f, s.form); return plain(look, f, keys, { row: 0, place }); }
    if (s.error) f.add(s.error, "danger", { bold: true });
    if (s.broken) f.add(`${s.broken}. Until then it signs nothing.`, "danger", { bold: true });
    else if (!s.loaded) f.add("Reading it", "second");
    else if (!s.wallet) f.add("There is none yet.", "text", { bold: true }).gap().add(NOBODY, "second").gap().add("Make it with", "second").add(CREATE, "text", { bold: true }).add(HOW, "second");
    else {
      f.add(s.wallet.address, "second").add(running ? "On test networks only, real ones are off." : `It signs nothing. Let them go on: ${START}`, "second");
      const some = coins.filter((c) => c.some);
      f.add(some.length ? some.map((c) => `${has(c)} on ${c.name}`).join(", ") : coins.some((c) => c.amount === undefined && !c.silent) || !coins.length ? noCoins : "It has no test coins.", "text");
    }
    for (const n of names) f.add(n, "agents", { right: tally(s.work, n, day) });
    if (!names.length && s.wallet) f.gap().add("They did nothing yet.", "second");
    s.work.forEach((w, n) => {
      if (!n || dayOf(w.ts) !== dayOf(s.work[n - 1]!.ts)) f.gap().add(`What they did, ${dayOf(w.ts).replace(/^(To|Yes)/, (d) => d.toLowerCase())}`, "second", { bold: true });
      f.add(`${clockOf(w.ts)}  ${clip(w.what, n === on ? 400 : 60)}`, "text", { right: w.did, rightTone: n === on ? "text" : toneOf(w), row: n, bold: n === on });
      if (n === on) f.add([w.agent, whence(w)].filter(Boolean).join(" "), "second").add([result(w), extra(w)].filter(Boolean).join(" "), toneOf(w));
    });
    return plain(look, f, keys, { row: s.work.length ? on : undefined, place });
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

  const small = !pg.two, [a, b] = small ? under(body, 8) : beside(body, pg.wide ? Math.round(body.w * 0.4) : 48), i = card(pg, a, p.hero);
  cv.text(i.l, i.t, "The agents' wallet", p.agents, { bold: true });
  const state = s.broken ? "Its file cannot be read, it signs nothing" : !s.wallet ? "There is none any more" : running ? "Running" : "Stopped";
  const line = (y: number, l: number, r: number, left: string, right: string, fg: string, bold = false): void => { const x = cv.right(r, y, clip(right, Math.floor((r - l) * 0.8)), p.text, { bold }); cv.text(l, y, clip(left, x - l - 2), fg, { bold: fg === p.agents }); };
  // A list that says when there is more of it than room.
  const some = <T,>(list: T[], rows: number, one: (e: T, n: number) => void, more: (n: number, rest: number) => void) => { const n = list.length > rows ? rows - 1 : list.length; list.slice(0, n).forEach(one); if (n < list.length && rows > 0) more(n, list.length - n); };
  if (small) {
    if (running) cv.right(i.r, i.t, "Running, test networks only", p.text, { bold: true });
    else mark(cv, i.r - markSize({ s: state, kind: "waiting" }), i.t, { s: state, kind: "waiting" });
    if (s.wallet) cv.text(i.l, i.t + 1, s.wallet.address, p.second);
    const half = i.l + Math.floor(i.w * 0.44), y = i.t + 2;
    if (!coins.length) cv.text(i.l, y, clip(noCoins, half - i.l), p.second);
    some(coins, 3, (c, n) => line(y + n, i.l, half, c.name, has(c), p.second), (n, rest) => cv.text(i.l, y + n, `and ${rest} more`, p.dim));
    some(names, 3, (n, k) => line(y + k, half + 4, i.r, n, tally(s.work, n, day), p.agents), (n, rest) => cv.text(half + 4, y + n, `and ${rest} more`, p.dim));
    const foot = s.error ?? (running ? "A key of its own. Real networks are off." : s.wallet ? `Let them go on: ${START}` : `Make one: ${CREATE}`);
    cv.text(i.l, i.b, clip(foot, i.w), s.error ? p.danger : p.second);
  } else {
    let y = i.t + (pg.tall ? 2 : 1);
    if (s.wallet) {
      for (const l of wrap(s.wallet.address, i.w)) cv.text(i.l, y++, l, p.text);
      y = put(i, y, "a key of its own, nothing to do with yours") + 1;
    }
    if (running) { cv.text(cv.text(i.l, y++, "Running", p.good, { bold: true }) + 2, y - 1, "on test networks only", p.text); y = put(i, y, "Real networks are off."); }
    else {
      if (width(state) + 2 <= i.w) mark(cv, i.l, y++, { s: state, kind: "waiting" });
      else y = put(i, y, state, p.danger, true);
      y = put(i, y, s.broken ?? (s.wallet ? "It signs nothing. To let them go on:" : "To make a new one:"));
      if (!s.broken) cv.text(i.l, y++, ` ${s.wallet ? START : CREATE} `, p.text, { bold: true, bg: p.field });
    }
    if (s.error) y = put(i, y, s.error, p.danger, true);
    y++;
    // What is left is shared by the coins and the agents of the day.
    const always = "Real networks, a hash instead of words, and typed data that names no network.", tail = pg.tall ? wrap(always, i.w).length + 2 : 0;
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

  // What they did, and all about the one he is on.
  // A question takes a card of its own under it.
  const asks = s.form && formRows(s.form, look, b.w - pg.pad * 2) + (pg.tall ? 2 : 0), [c, question] = asks ? under(b, b.h - asks - 1) : [b, b];
  if (s.form) formCard(pg, question, s.form);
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
  days(pg, j, t, s.form ? j.b : j.box.y + j.box.h - foot - 1 - air, s.work, (w) => dayOf(w.ts), on, (w, r) => {
    const quiet = cv.tone(j.l, r) === p.field ? p.second : p.dim, end = cv.right(j.r, r, w.did, cv.tone(j.l, r) === p.field ? p.text : p[toneOf(w)], { bold: w.did === "refused" }) - 2;
    let x = cv.text(j.l, r, clockOf(w.ts), quiet) + 2;
    if (j.w >= 60) { cv.text(x, r, clip(w.agent, 14), p.agents, { bold: true }); x += Math.min(14, Math.max(...s.work.map((o) => width(o.agent)))) + 2; }
    const net = j.w >= 72 && w.network ? cv.right(end, r, clip(w.network, 22), p.second) - 2 : end;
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
