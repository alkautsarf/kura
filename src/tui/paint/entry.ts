// One line of the history: when, what, how much. What the daemon says in a sentence
// falls into those parts, so that the amounts of all lines stand under each other. A
// sentence that is not exactly one of the known ones stays as it is: a token can be
// called anything, also half a sentence.
import { fmtAddr } from "../../cli/format.ts";
import type { ActivityItem } from "../../core/types.ts";
import { clip, days, mark, markSize, table, width, type Detail, type Inner, type Mark, type Page, type Place, type Row } from "../../look/index.ts";
import { amount, grouped } from "../numbers.ts";

export interface Sum { n: string; of: string }
export interface Entry {
  item: ActivityItem;
  day: string; at: string;
  what: string;
  text: string;  // the whole sentence of the daemon, if there is one
  out?: Sum; in?: Sum;
  flat?: string; // an amount that did not move: "unlimited"
  kind: "in" | "out" | "self" | "swap" | "approve" | "call";
  waits: boolean; dust: boolean;
  note?: string;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const dayOf = (ts: number, now: number): string => {
  const d = new Date(ts), before = new Date(now), today = before.toDateString();
  if (d.toDateString() === today) return "Today";
  before.setDate(before.getDate() - 1);
  if (d.toDateString() === before.toDateString()) return "Yesterday";
  return `${MONTHS[d.getMonth()]} ${d.getDate()}${d.getFullYear() === new Date(now).getFullYear() ? "" : `, ${d.getFullYear()}`}`;
};
const clock = (ts: number): string => new Date(ts).toTimeString().slice(0, 5);

const sum = (n: string, of: string): Sum => { const [whole = "", part] = n.split("."); return { n: `${grouped(whole)}${part ? `.${part}` : ""}`, of }; };
type Said = Pick<Entry, "what" | "kind"> & Partial<Pick<Entry, "out" | "in" | "flat">>;
const N = String.raw`(\d+(?:\.\d+)?) (\S+)`, ADDRESS = String.raw`0x[0-9a-fA-F.]+`;
const SWAP = new RegExp(`^Swap(?: ${N})?(?: for (at least )?${N})?(?: on (.+))?$`), APPROVE = /^Approve (unlimited|\d+(?:\.\d+)?) (\S+) to (.+)$/;
const MOVE = new RegExp(`^(?:Send|Transfer) ${N} to ${ADDRESS}$`), GAVE = new RegExp(`^(Send|Receive) ${N} on (.+)$`);
// A name that goes on like a sentence is none.
const name = (s: string | undefined): boolean => !s || !/ (to|on|for|from) /.test(s);

function read(text: string): Said | undefined {
  let m = SWAP.exec(text);
  if (m && (m[1] || m[4]) && name(m[6])) return {
    kind: "swap", what: m[6] ? `Swap on ${m[6]}` : "Swap",
    ...(m[1] ? { out: sum(m[1], m[2]!) } : {}), ...(m[4] ? (m[3] ? { flat: `for at least ${sum(m[4], "").n} ${m[5]}` } : { in: sum(m[4], m[5]!) }) : {}),
  };
  if ((m = APPROVE.exec(text)) && name(m[3])) return m[1] === "0" ? { kind: "approve", what: `No longer let ${m[3]} take ${m[2]}` } : { kind: "approve", what: `Allow ${m[3]} to take ${m[2]}`, flat: m[1] === "unlimited" ? m[1] : `${sum(m[1]!, "").n} ${m[2]}` };
  if ((m = MOVE.exec(text))) return { kind: "out", what: "Send", out: sum(m[1]!, m[2]!) };
  if ((m = GAVE.exec(text)) && name(m[4])) return m[1] === "Send" ? { kind: "out", what: `Send to ${m[4]}`, out: sum(m[2]!, m[3]!) } : { kind: "in", what: `Receive from ${m[4]}`, in: sum(m[2]!, m[3]!) };
  return undefined;
}

const ALIKE = / ?\[poison (\d+)-char match\]$/, SPRAY = / ?\[dust spray\]$/;

export function entry(item: ActivityItem, coin: string, now = Date.now()): Entry {
  const text = (item.description ?? "").replace(ALIKE, "").replace(SPRAY, "").replace(/\s+/g, " ").trim(), alike = ALIKE.exec(item.description ?? "")?.[1];
  // A name is one line, whatever is in it.
  const token = item.kind === "erc20", symbol = item.symbol?.replace(/\s+/g, " "), raw = /^0*$|^0x0*$/.test(item.value) ? "" : item.value;
  // Without its decimals an amount is not known.
  const own: Sum | undefined = !raw ? undefined : token && item.decimals === undefined ? { n: "some", of: symbol ?? `of ${fmtAddr(item.token, 4)}` } : { n: amount(raw, token ? item.decimals! : 18), of: token ? (symbol ?? fmtAddr(item.token, 4)) : coin };
  const zero = `0 ${token ? (symbol ?? fmtAddr(item.token, 4)) : coin}`;
  const moved = item.direction === "in" ? { in: own } : { out: own };
  const said: Said = (text && item.direction === "out" && read(text)) || (text
    ? { kind: item.direction === "in" ? "in" : "call", what: text, ...(token ? {} : moved) }
    : item.direction === "self" ? { kind: "self", what: "Send to yourself", flat: own ? `${own.n} ${own.of}` : zero }
      : { kind: item.direction, what: item.direction === "in" ? "Receive" : "Send", ...(own ? moved : { flat: zero }) });
  return {
    item, text, ...said,
    day: item.timestamp ? dayOf(item.timestamp, now) : "No date known", at: item.timestamp ? clock(item.timestamp) : "",
    waits: !item.blockNumber, dust: !!item.isDust,
    ...(alike ? { note: `${item.direction === "out" ? "It names" : "It came from"} an address that looks like one you know: ${alike} characters are the same. Never copy an address from here.` }
      : SPRAY.test(item.description ?? "") ? { note: "Almost nothing, sent to you right when you were active. Such rows want you to copy the wrong address." }
        : item.isDust ? { note: "Almost nothing, or a token without a known price. Home does not show it." } : {}),
  };
}

// The coin or token of an amount can have any name, so it gets a limit in a row.
const said = (s: Sum, most = 12): string => `${s.n} ${clip(s.of, most)}`;
// What stands at the right of a row that has no room for two amounts.
export function right(e: Entry): { s: string; tone: "good" | "text" | "second" } {
  if (e.in) return { s: `+${said(e.in)}`, tone: e.dust ? "second" : "good" };
  if (e.out) return { s: `-${said(e.out)}`, tone: "text" };
  return { s: clip(e.flat ?? "", 36), tone: "text" };
}
// When, in one word, for a list without days.
export const when = (e: Entry): string => (e.day === "Today" ? e.at : e.day === "Yesterday" ? "yesterday" : e.day.startsWith("No") ? "" : e.day.replace(/^(...)[a-z]*/, "$1").replace(/, \d\d/, " '"));

export function line(pg: Page, i: Inner, e: Entry, y: number, date = false): void {
  const { cv, p } = pg, last = right(e);
  let end = cv.right(i.r, y, last.s, p[last.tone]);
  if (e.in && e.out && i.w >= 58) end = cv.right(end - 2, y, `-${said(e.out)}`, p.text);
  cv.text(i.l, y, date ? when(e) : e.at, cv.tone(i.l, y) === p.field ? p.second : p.dim);
  const at = i.l + (date ? 12 : 8), m: Mark | undefined = e.waits ? { s: "waiting", kind: "waiting" } : e.dust ? { s: "dust", kind: "old" } : undefined;
  const after = cv.text(at, y, clip(e.what, end - at - 2 - (m ? markSize(m) + 2 : 0)), e.dust ? p.second : p.text);
  if (m) mark(cv, after + 2, y, m);
}
// The list, with its days where there is room for them, and what is to be said under it.
export function list(pg: Page, i: Inner, y: number, last: number, all: readonly Entry[], on: number, by = true, foot = ""): void {
  if (by) { days(pg, i, y, last, all, (e) => e.day, on, (e, r) => line(pg, i, e, r), true, foot); return; }
  table(pg, i, y, last - (foot ? 1 : 0), all, on, (e, r) => line(pg, i, e, r, true));
  if (foot) pg.cv.text(i.l, Math.min(last, y + all.length), foot, pg.p.dim);
}

export const whole = (e: Entry): string => [e.out && `-${said(e.out, 40)}`, e.in && `+${said(e.in, 40)}`, clip(e.flat ?? "", 80)].filter(Boolean).join("   ");
export type Names = Record<string, string | null | undefined>;
export const nameOf = (address: string, place: Place, names: Names): string | undefined => {
  const name = names[address.toLowerCase()];
  return name ? clip(name.replace(/\s+/g, " "), 60) : address.toLowerCase() === place.address.toLowerCase() ? `${clip(place.wallet, 40)}, this wallet` : undefined;
};

// Who it was with, by the whole address.
export function parties(e: Entry, place: Place, names: Names = {}): Row[] {
  const { item } = e, row = (label: string, address: string): Row => ({ label, value: address, more: nameOf(address, place, names) });
  const token: Row[] = item.kind === "erc20" && item.token ? [{ label: "Token", value: item.token, more: item.symbol ? undefined : "it says no name", soft: true }] : [];
  if (item.direction === "in") return [row("From", item.from), ...token];
  if (!item.to) return [{ label: "To", value: "nobody, it makes a new contract" }];
  if (item.kind !== "contract") return [row("To", item.to), ...token];
  return [row(e.kind === "swap" ? "Through" : item.semanticKind === "transfer" || e.kind === "approve" ? "Token" : "Contract", item.to)];
}

export const marked = (e: Entry): { mark?: Mark } => (e.waits ? { mark: { s: "waiting", kind: "waiting" } } : e.dust ? { mark: { s: "dust", kind: "old" } } : {});

export function about(e: Entry, place: Place, names: Names = {}): Detail {
  const { item } = e, moved = whole(e);
  return {
    title: e.what, ...marked(e),
    rows: [
      ...(e.note ? [{ label: "About this", value: e.note, soft: true }] : []),
      ...(moved ? [{ label: e.kind === "approve" ? "May take" : "Moved", value: moved, tone: e.in && !e.out && !e.dust ? "good" as const : "text" as const }] : []),
      // Who gets it stands only in the sentence, and a long one does not fit into the title.
      ...(e.text && (e.kind === "approve" || item.semanticKind === "transfer" || width(e.what) > 40) ? [{ label: "In full", value: clip(e.text, 160), soft: true }] : []),
      ...parties(e, place, names),
      { label: "When", value: item.timestamp ? `${e.day}, ${e.at}` : "not known", more: e.waits ? "not in a block yet" : `in block ${grouped(String(item.blockNumber))}` },
      { label: "Transaction", value: item.hash, soft: true },
    ],
  };
}
