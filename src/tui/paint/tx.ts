// One transaction: what it did, and its raw data.
import { beside, type Box, Canvas, card, cards, clip, type Detail, detail, Flow, type Inner, type Keys, type Look, page, type Page, type Place, plain, type Row, where, width, windowOf, wrap } from "../../look/index.ts";
import { amount, grouped, price } from "../numbers.ts";
import { about, type Entry, nameOf, type Names, parties, whole } from "./entry.ts";

// Everywhere: undefined is still asked, null got no answer.
export interface TxData {
  place: Place;
  entry: Entry | undefined;
  names?: Names;
  receipt: { ok: boolean; used?: bigint; price?: bigint } | null | undefined;
  nonce: string | null | undefined;
  data: string | null | undefined;
  called: { name?: string; selector: string; label?: string } | null | undefined;
  coinPrice: number | null;
  explorer: boolean;
}

function result(d: TxData, e: Entry): Row {
  if (d.receipt === undefined) return { label: "Result", value: "asking", tone: "second", soft: true };
  if (!d.receipt) return { label: "Result", value: e.waits ? "not in a block yet" : "not known, there was no answer", tone: "second", soft: true };
  return d.receipt.ok ? { label: "Result", value: "it went through", tone: "good" } : { label: "Result", value: "it failed", more: "nothing moved, the fee is gone all the same", tone: "danger" };
}
function fee(d: TxData, e: Entry): Row[] {
  const { used, price: each } = d.receipt ?? {}, { coin, test } = d.place;
  if (used === undefined || each === undefined) return [];
  const wei = used * each, usd = d.coinPrice && !test ? (Number(wei) / 1e18) * d.coinPrice : 0;
  const by = e.item.direction === "in" ? ", paid by the sender" : "";
  return [{ label: "Fee", value: `about ${amount(String(wei), 18)} ${coin}${usd ? `, ${price(usd)}` : ""}`, more: `${grouped(String(used))} gas at ${amount(String(each), 9)} gwei${by}` }];
}
const words = (d: TxData): boolean => !!d.data && d.data.length > 2;
function called(d: TxData): Row[] {
  if (d.called) return [{ label: "Function", value: clip(d.called.name ?? d.called.selector ?? "not known", 120), more: d.called.name ? d.called.selector : undefined, soft: true }];
  return words(d) ? [{ label: "Function", value: d.data!.slice(0, 10), more: d.called === undefined ? "asking for its name" : undefined, soft: true }] : [];
}

function facts(d: TxData, e: Entry): { did: Row[]; rest: Row[] } {
  const { item } = e, { place, names = {} } = d, base = about(e, place, names).rows, failed = d.receipt && !d.receipt.ok, moved = whole(e);
  const one = (label: string) => base.filter((r) => r.label === label);
  const label = d.called?.label && clip(d.called.label, 60);
  const other = parties(e, place, names).map((r) => (r.value === item.to && !r.more && label ? { ...r, more: label } : r));
  return {
    did: [
      ...one("About this"),
      ...(moved ? [failed ? { label: "Was meant", value: moved, tone: "second" as const } : [...one("Moved"), ...one("May take")][0]!] : []),
      ...one("In full"),
      ...(item.direction === "in" ? [] : [{ label: "From", value: item.from, more: nameOf(item.from, place, names) }]),
      ...other,
      ...(item.direction === "in" && item.to ? [{ label: item.kind === "contract" ? "Contract" : "To", value: item.to, more: nameOf(item.to, place, names) ?? label }] : []),
      ...called(d),
    ],
    rest: [result(d, e), ...one("When"), ...fee(d, e), ...(d.nonce ? [{ label: "Nonce", value: d.nonce, soft: true }] : d.nonce === undefined ? [{ label: "Nonce", value: "asking", soft: true, tone: "second" as const }] : []), ...one("Transaction")],
  };
}

const keysOf = (d: TxData, raw: boolean, j = false): Keys => [
  ...(raw || j ? [["j k", "Move"]] as Keys : []), ["tab", raw ? "What it did" : "Raw data"], ["c", raw ? "Copy the data" : "Copy hash"],
  ...(d.explorer ? [["o", "Open in explorer"]] as Keys : []), ["esc", "Back"],
];

// Where he is, in the first row of a card that detail() paints. Returns what is left
// of the row for the title.
function placed(pg: Page, box: Box, pad: number, d: TxData): number {
  const l = box.x + pad, r = box.x + box.w - pad;
  return where(pg.cv, r, box.y + 1, d.place, { whose: true, room: r - l - 16 }) - l - 2;
}

export function paintTx(look: Look, d: TxData, from = 0): Canvas {
  const e = d.entry, keys = keysOf(d, false);
  if (!e) return plain(look, new Flow().add("Nothing is chosen."), [["esc", "Back"]], { place: d.place });
  const { did, rest } = facts(d, e), failed = d.receipt && !d.receipt.ok;
  const mark: Detail["mark"] = failed ? { s: "failed", kind: "failed" } : about(e, d.place).mark;
  if (!cards(look)) {
    const f = new Flow().add(`${e.what}${mark ? `, ${mark.s}` : ""}`, "text", { bold: true });
    for (const r of [...did, ...rest]) { f.add(r.label, "second").add(r.value, r.tone ?? "text", { bold: !r.soft }); if (r.more) f.add(r.more, "second"); }
    return plain(look, f, (win) => keysOf(d, false, win.end > 0), { place: d.place, from });
  }
  const pg = page(look, keys, { toast: d.place.toast }), { p, body } = pg;
  if (!pg.two) {
    const pad = pg.pad, title = clip(e.what, probe(look, body, pad, d) - (mark ? width(mark.s) + 4 : 0));
    detail(pg, body, { title, mark, rows: [...did, ...rest] }, p.hero, pad);
    placed(pg, body, pad, d);
    return pg.cv;
  }
  const [a, b] = beside(body, Math.floor((body.w - 2) / 2)), pad = pg.wide ? 4 : 2;
  detail(pg, a, { title: e.what, mark, rows: did }, p.hero, pad);
  const left = probe(look, b, pad, d);
  detail(pg, b, { title: left >= 7 ? "Details" : "", rows: rest }, p.quiet, pad);
  placed(pg, b, pad, d);
  return pg.cv;
}
// The same on a sheet nobody sees, to know how long the title can be.
function probe(look: Look, box: Box, pad: number, d: TxData): number {
  return placed({ cv: new Canvas(look) } as Page, box, pad, d);
}

// The data in words of 32 bytes, as a contract reads it, or in halves of them.
export function lines(data: string, room: number): string[] {
  const hex = data.replace(/^0x/, ""), w = room >= 64 ? 64 : room >= 32 ? 32 : 16, head = hex.length % 64 === 8 ? 8 : 0;
  const out = head ? [hex.slice(0, head)] : [];
  for (let n = head; n < hex.length; n += w) out.push(hex.slice(n, n + w));
  return out;
}

export function paintData(look: Look, d: TxData, from = 0): Canvas {
  const keys = keysOf(d, true), fn = d.called ? d.called.name ?? d.called.selector : "";
  const none = d.data === undefined ? "Asking for the data" : d.data === null ? "The data could not be loaded." : "No data: a plain send.";
  const size = d.data ? `${grouped(String(d.data.length - 2))} characters` : "";
  if (!cards(look)) {
    const f = new Flow().add("Raw data", "text", { bold: true, right: words(d) ? size : undefined, rightTone: "second" });
    if (!words(d)) return plain(look, f.gap().add(none, "second"), keys, { place: d.place, from });
    if (fn) f.add(fn, "second");
    f.gap();
    for (const l of lines(d.data!, look.width - 2)) f.add(l);
    return plain(look, f, keys, { place: d.place, from });
  }
  const pg = page(look, keys, { toast: d.place.toast }), { cv, p, body } = pg, i: Inner = card(pg, body, p.hero);
  where(cv, i.r, i.t, d.place, { whose: true, room: i.w - 16 });
  cv.text(i.l, i.t, "Raw data", p.text, { bold: true });
  let y = i.t + (pg.tall ? 2 : 1);
  if (!words(d)) { cv.text(i.l, y, none, p.second); return cv; }
  const at = i.w >= 72 ? 6 : 0, all = lines(d.data!, i.w - at);
  for (const l of wrap(fn, i.w).slice(0, 3)) if (l) cv.text(i.l, y++, l, p.text);
  const win = windowOf(from, all.length, i.b - y - (pg.tall ? 1 : 0));
  cv.window = win;
  const room = i.b - y - (pg.tall ? 1 : 0), last = Math.min(all.length, win.at + room);
  cv.text(i.l, y, `${size}${all.length > room ? `, line ${win.at + 1} to ${last} of ${all.length}` : ""}`, p.second);
  y += pg.tall ? 2 : 1;
  all.slice(win.at, last).forEach((l, n) => {
    if (at) cv.right(i.l + 3, y + n, String(win.at + n + 1), p.dim);
    cv.text(i.l + at, y + n, l, p.text);
  });
  return cv;
}
