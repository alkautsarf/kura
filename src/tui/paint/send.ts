// Send: what he types at the left, and at the right what will happen, what he has,
// or what became of it.
import { isAddress, parseUnits } from "viem";
import { fromDollars } from "../../core/prices.ts";
import type { PortfolioToken } from "../../core/types.ts";
import { beside, Canvas, cards, clip, detail, Flow, page, plain, table, card, under, width, type Detail, type Keys, type Look, type Place, type Row } from "../../look/index.ts";
import { formCard, formFlow, type Form } from "./form.ts";
import { amount, dollars } from "./says.ts";

export type SendField = "to" | "amount" | "token" | "submit";
export interface SendState {
  on: SendField;
  to: string; amount: string; token: string;
  chosen?: string;                                     // the address of the token he chose from the list
  tokens: PortfolioToken[] | null;                     // null: not known (yet)
  // Whom a name belongs to; looked up while he types.
  found?: { name: string; address: string | null; looking?: boolean };
  known?: string;                                      // what kura knows of that address
  error?: string;
  // What became of it, once it is out of his hands.
  stage?: "checking" | "asking" | "rejected" | "sent" | "through" | "failed" | "unsent" | "unclear";
  hash?: string; block?: number; said?: string;
}

// The amount as it will be sent, as far as it can be said before it is.
export interface Plan { symbol: string; native: boolean; held?: PortfolioToken; decimals?: number; raw?: bigint; usd?: number; typedUsd: boolean; bad?: string }
export function planOf(s: Pick<SendState, "amount" | "token" | "tokens" | "chosen">, coin: string): Plan {
  const symbol = (s.token.trim() || coin).toUpperCase(), native = s.chosen ? s.chosen === "native" : symbol === coin.toUpperCase();
  // Many tokens can have one name, so the one he chose is known by its address.
  const same = (s.tokens ?? []).filter((t) => (s.chosen ? t.token === s.chosen : native ? t.token === "native" : t.token !== "native" && t.symbol.toUpperCase() === symbol));
  // Of two with the name he typed the one kura knows.
  const held = same.find((t) => !t.spam && !t.unverified) ?? same[0];
  const decimals = native ? 18 : held?.decimals, text = s.amount.trim(), typedUsd = text.startsWith("$");
  const plan: Plan = { symbol: held && !native ? held.symbol : symbol, native, held, decimals, typedUsd };
  if (!text || text === "$" || decimals === undefined) return plan;
  const units = held ? Number(held.balance) / 10 ** decimals : 0, price = held?.usd && units > 0 ? held.usd / units : null;
  try {
    if (typedUsd && !price) return plan;
    plan.raw = typedUsd ? fromDollars(text, price, decimals, symbol) : parseUnits(text, decimals);
    // On the way to "0.25" there is a zero.
    if (plan.raw <= 0n) return { ...plan, raw: undefined, bad: plan.raw ? "This is no amount." : undefined };
    if (price) plan.usd = typedUsd ? Number(text.slice(1)) : (Number(plan.raw) / 10 ** decimals) * price;
  } catch {
    plan.bad = "This is no amount.";
  }
  return plan;
}

// The tokens he can send, the ones kura knows first.
export const sendable = (tokens: PortfolioToken[] | null): PortfolioToken[] => (tokens ?? []).filter((t) => !t.spam && BigInt(t.balance) > 0n).sort((a, b) => Number(!!a.unverified) - Number(!!b.unverified));

export const isName = (to: string): boolean => /^[^\s.]+(\.[^\s.]+)+$/.test(to);
const goesTo = (s: SendState): string | null => (isAddress(s.to.trim()) ? s.to.trim() : s.found?.name === s.to.trim() ? s.found.address : null);

const KEYS: Record<"form" | "token" | "asking" | "more" | "done" | "again", Keys> = {
  form: [["tab", "Next field"], ["enter", "Look it over"], ["esc", "Back"]],
  token: [["tab", "Next field"], ["down up", "Choose a token"], ["enter", "Look it over"], ["esc", "Back"]],
  asking: [["esc", "Back, the question stays open"]],
  more: [["enter", "Send more"], ["esc", "Back"]],
  done: [["y", "Copy hash"], ["o", "Open in explorer"], ["enter", "Send more"], ["esc", "Back"]],
  again: [["enter", "Change it"], ["esc", "Back"]],
};
const keysOf = (s: SendState): Keys => (!s.stage || s.stage === "checking" ? (s.on === "token" ? KEYS.token : KEYS.form) : s.stage === "asking" ? KEYS.asking : s.hash ? KEYS.done : s.stage === "unclear" ? KEYS.more : KEYS.again);

function outcome(s: SendState, place: Place): Detail | undefined {
  const hash: Row[] = s.hash ? [{ label: "Transaction", value: s.hash, soft: true }] : [], why = (label: string): Row[] => (s.said ? [{ label, value: s.said, tone: "danger" }] : []);
  switch (s.stage) {
    case "asking": return { title: "Look it over in the approval window", rows: [{ label: "Now", value: "It shows once more what goes where. Approve it there with Touch ID, or reject it.", soft: true }, { label: "Until then", value: "Nothing is sent." }] };
    case "rejected": return { title: "Nothing was sent", mark: { s: "rejected", kind: "failed" }, rows: [{ label: "What happened", value: s.said || "You rejected it.", soft: true }] };
    case "sent": return { title: "It is on its way", mark: { s: "waiting", kind: "waiting" }, rows: [...hash, { label: "Now", value: `It waits for a place in a block of ${place.network}.`, soft: true }, ...why("So far")] };
    case "through": return { title: "It went through", rows: [{ label: "In block", value: (s.block ?? 0).toLocaleString("en-US"), more: `on ${place.network}`, tone: "good" }, ...hash] };
    case "failed": return { title: "It failed", mark: { s: "failed", kind: "failed" }, rows: [{ label: "What happened", value: "The network refused it. The amount is still yours, only the fee was paid.", tone: "danger" }, ...hash] };
    case "unsent": return { title: "Not sent, as far as kura knows", mark: { s: "failed", kind: "failed" }, rows: why("What happened") };
    // The hash stands in what the daemon says.
    case "unclear": return { title: "It may have been sent", mark: { s: "not known", kind: "waiting" }, rows: [...why("What happened"), ...(s.hash ? [] : [{ label: "Before you send it again", value: "The question can still be open, or the transaction on its way. The history shows it." }])] };
  }
}

function facts(s: SendState, place: Place, plan: Plan): Row[] {
  const to = s.to.trim(), address = goesTo(s), name = isAddress(to) ? "" : to, rows: Row[] = [];
  if (address) rows.push({ label: "It goes to", value: address, more: name ? `${name}, looked up just now` : undefined });
  else if (s.found?.name === to && s.found.looking) rows.push({ label: "It goes to", value: `Looking up ${to}`, soft: true });
  else if (s.found?.name === to) rows.push({ label: "It goes to", value: `kura finds no address for ${to}.`, tone: "danger" });
  else if (/^0x/i.test(to) && to.length >= 42 && !isName(to)) rows.push({ label: "It goes to", value: "This is not a right address: a letter of it is wrong or missing.", tone: "danger" });
  if (address && s.known) rows.push({ label: "Known", value: s.known, soft: true });
  if (plan.raw !== undefined && plan.decimals !== undefined) {
    const left = plan.held ? BigInt(plan.held.balance) - plan.raw : undefined, about = plan.typedUsd ? "about " : "";
    rows.push({ label: "You send", value: `${about}${amount(plan.raw, plan.decimals)} ${plan.symbol}`, more: plan.typedUsd ? "counted anew with the price when you send" : plan.usd !== undefined ? `about ${dollars(plan.usd)}` : undefined });
    if (left !== undefined) rows.push(left < 0n
      ? { label: "You keep", value: `That is more than you have: ${amount(BigInt(plan.held!.balance), plan.decimals)} ${plan.symbol}.`, tone: "danger" }
      : { label: "You keep", value: `${about}${amount(left, plan.decimals)} ${plan.symbol}`, more: plan.native ? "less the fee" : undefined });
  }
  if (rows.length) rows.push({ label: "Network", value: `${place.network}, ${place.test ? "test coins" : "real money"}` });
  if (place.watchOnly) rows.push({ label: "Key", value: "kura has none for this wallet, it cannot send from it.", tone: "danger" });
  // What stands in the way comes first.
  return rows.sort((a, b) => Number(b.tone === "danger") - Number(a.tone === "danger"));
}

export function paintSend(look: Look, place: Place, s: SendState): Canvas {
  const plan = planOf(s, place.coin), keys = keysOf(s), done = outcome(s, place), list = sendable(s.tokens);
  const held = plan.held && plan.decimals !== undefined ? amount(BigInt(plan.held.balance), plan.decimals) : undefined;
  const have = held ? (plan.held!.unverified ? `unverified, ${held} here` : `you have ${held}`) : s.tokens && plan.symbol ? "you have none" : "";
  const worth = plan.bad ? "no amount" : plan.raw === undefined || plan.usd === undefined ? "" : plan.typedUsd ? `about ${amount(plan.raw, plan.decimals!)} ${clip(plan.symbol, 12)}` : `about ${dollars(plan.usd)}`;
  const ready = !!s.to.trim() && !!s.amount.trim(), typing = !done;
  const form: Form = {
    title: `Send from ${place.wallet}`,
    fields: [
      { id: "to", label: "To", value: s.to, hint: "an address, or a name like studio.eth", on: typing && s.on === "to" },
      { id: "amount", label: "Amount", value: s.amount, hint: "0.25, or $20", more: worth, on: typing && s.on === "amount" },
      { id: "token", label: "Token", value: s.token, hint: place.coin, more: have, on: typing && s.on === "token" },
    ],
    answers: typing ? [{ k: "enter", does: "Look it over", usual: s.on === "submit" || ready }] : [],
    busy: s.stage === "checking" ? "Looking it up" : undefined,
    foot: typing ? "Nothing is sent yet. You see it all once more." : undefined,
  };
  const about: Detail = done ?? (s.error ? { title: "Not yet", rows: [{ label: "What is wrong", value: s.error, tone: "danger" }, ...facts(s, place, plan).filter((r) => r.label === "It goes to")] } : { title: "What will happen", rows: facts(s, place, plan) });
  const tokens = !done && !s.error && (s.on === "token" || !about.rows.length);
  const on = list.findIndex((t) => t === plan.held);
  const none = s.tokens ? `Nothing on ${place.network} yet.` : "What you have here is not known yet.";
  if (!cards(look)) {
    const f = new Flow();
    if (done || s.error) {
      f.add(about.title, "text", { bold: true });
      for (const r of about.rows.slice(0, done ? undefined : 1)) f.add(r.label, "second").add(r.value, r.tone === "danger" ? "danger" : "text", { bold: !r.soft });
      f.gap();
    }
    if (!done) {
      formFlow(f, { ...form, title: "Send", foot: undefined, answers: s.on === "submit" || ready ? form.answers : [] });
      f.gap();
      if (tokens) { f.add("What you have", "second", { bold: true }); if (!list.length) f.add(none, "second"); for (const t of list) f.add(clip(t.symbol, 20), "text", { right: amount(BigInt(t.balance), t.decimals), bold: t === list[on] }); }
      else for (const r of about.rows.slice(s.error ? 1 : 0)) { f.add(r.label, "second").add(r.value, r.tone === "danger" ? "danger" : "text", { bold: !r.soft }); if (r.more) f.add(r.more, "second"); }
    }
    // What went wrong is seen first, however small the window is.
    return plain(look, f, keys, { row: done || s.error ? undefined : 0, place });
  }
  const pg = page(look, keys, { toast: place.toast, max: 150 }), { cv, p, body } = pg;
  const h = pg.two ? Math.min(body.h, pg.tall ? 23 : 17) : body.h, all = { ...body, y: body.y + Math.floor((body.h - h) / 2), h };
  const [a, b] = pg.two ? beside(all, pg.wide ? Math.floor((all.w - 2) / 2) : all.w - 48) : under(all, 11);
  formCard(pg, a, { ...form, place });
  // Under the form there is room for what cannot be seen elsewhere.
  if (!tokens) { detail(pg, b, pg.two || done ? about : { ...about, rows: s.error ? about.rows.slice(0, 1) : about.rows.filter((r, _, all) => r.label !== "Network" && (r.label !== "Known" || all.length < 7)) }, p.quiet); return cv; }
  const i = card(pg, b, p.quiet, pg.wide ? 4 : 2);
  cv.text(i.l, i.t, "What you have", p.text, { bold: true });
  const y = i.t + (pg.tall ? 2 : 1);
  if (!list.length) cv.text(i.l, y, clip(none, i.w), p.second);
  table(pg, i, y, i.b, list, on, (t, r) => {
    const usd = t.usd !== undefined && !t.unverified ? dollars(t.usd) : t.unverified ? "unverified" : "";
    if (usd) cv.right(i.r, r, usd, p.second);
    const right = i.r - 17, size = amount(BigInt(t.balance), t.decimals), x = right - width(size);
    if (x > i.l + 6) cv.text(x, r, size, p.text);
    cv.text(i.l, r, clip(t.symbol, Math.max(3, Math.min(24, x - i.l - 2))), p.text, { bold: true });
  }, s.on === "token");
  return cv;
}
