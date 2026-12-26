// The sites that are connected, and the questions as they come in.
import { fmtAddr } from "../../cli/format.ts";
import { clip, days, master, table, type Canvas, type Keys, type Look, type Place } from "../../look/index.ts";
import { formCard, formFlow, formRows, type Form } from "./form.ts";
import { ago, askedBy, clockOf, dateOf, dayOf, kindWords, shortDay, siteName } from "./says.ts";

export interface Site { origin: string; wallet: string; address: string; network: string; since: number; asked: { ts: number; what: string; answer: string }[] }
export interface SitesState { list: Site[]; loaded: boolean; failed?: string; on: number; error?: string; form?: Form }
const SITES: Keys = [["j k", "Move"], ["d", "Disconnect"], ["D", "Disconnect all"], ["esc", "Back"]];

export const disconnectAll = (n: number, told: { error?: string; busy?: string }): Form => ({
  title: n === 1 ? "Disconnect this site?" : `Disconnect all ${n} sites?`, ...told, about: "Each has to ask again before it sees a wallet. What a site was allowed to take it can still take.",
  answers: [{ k: "y", does: "Disconnect all", usual: false }, { k: "n", does: "Keep them", usual: true }],
});

export function paintSites(look: Look, place: Place, s: SitesState): Canvas {
  const form = s.form, whose = (e: Site) => `${e.wallet} on ${e.network}`, last = (e: Site) => (e.asked[0] ? `last asked ${ago(e.asked[0].ts)}` : e.since ? `connected ${ago(e.since)}` : "");
  return master<Site>(look, {
    title: "Connected sites", place, keys: form ? [["y", "Disconnect all"], ["n", "Keep them"]] : SITES, list: s.list, on: s.on, short: Math.max(1, s.list.length),
    stacked: form ? Math.max(9, formRows(form, look)) : 9,
    none: s.failed ?? (s.loaded ? "No site is connected. When one asks for your wallet, kura asks you first." : "Asking for the connected sites"),
    paint: (pg, i, y, end, on) => table(pg, i, y, end, s.list, on, (e, r) => {
      const { cv, p } = pg, wide = i.w >= 100, col = wide ? 48 : 36;
      cv.text(i.l, r, clip(siteName(e.origin), col - 2), p.text, { bold: true });
      const at = wide ? cv.right(i.r, r, last(e), cv.tone(i.l, r) === p.field ? p.second : p.dim) - 2 : i.r;
      cv.text(i.l + col, r, clip(whose(e), at - i.l - col), p.second);
    }),
    line: (e) => ({ s: siteName(e.origin), right: clip(e.wallet, 16), tone: "second" }),
    about: (e) => ({
      title: siteName(e.origin),
      rows: [
        ...(s.error ? [{ label: "What went wrong", value: s.error, tone: "danger" as const }] : []),
        { label: "Site", value: e.origin },
        { label: "Sees", value: whose(e), more: `${fmtAddr(e.address)}, and what it has` },
        ...(e.since ? [{ label: "Connected", value: `since ${dateOf(e.since)}`, more: e.asked[0] ? last(e) : undefined }] : []),
      ],
      log: { title: "What it asked for", none: "Nothing that kura remembers.", lines: e.asked.map((a) => ({ at: shortDay(a.ts), what: a.what, right: a.answer, tone: a.answer === "rejected" ? "danger" as const : "second" as const })) },
    }),
    instead: form && { card: (pg, box) => formCard(pg, box, form), plain: (f) => formFlow(f, form) },
  });
}

// --- as it comes in ----------------------------------------------------------

export interface LiveEvent { type: string; payload: Record<string, unknown>; ts: number }
export interface LiveState { events: LiveEvent[]; on: number; status: string; ok: boolean } // newest first
const LIVE: Keys = [["j k", "Move"], ["esc", "Back"]];
const has = (e: LiveEvent, k: string): string => (typeof e.payload[k] === "string" ? (e.payload[k] as string) : "");

export function paintLive(look: Look, place: Place, s: LiveState): Canvas {
  // What an answer is about stands in the question before it.
  const asks = new Map(s.events.filter((e) => e.type === "request:pending").map((e) => [has(e, "id"), e]));
  const about = (e: LiveEvent) => (e.type === "request:pending" ? e : asks.get(has(e, "id")));
  const answer = (e: LiveEvent) => (has(e, "decision") === "approve" ? "approved" : "rejected");
  const words = (e: LiveEvent): string => {
    const q = about(e), what = q ? kindWords(has(q, "kind")) : "";
    switch (e.type) {
      case "request:pending": return what || "A question";
      case "request:enriched": return `${what ? `${what}: ` : ""}looked into`;
      case "request:resolved": return `${what ? `${what}: ` : ""}${answer(e)}`;
      case "request:withdrawn": return `${what ? `${what}: ` : ""}taken back`;
      case "request:reset": return "All open questions were cleared";
    }
    return e.type;
  };
  const who = (e: LiveEvent): string => { const q = about(e); return q ? askedBy(has(q, "source")) : ""; };
  const day = (e: LiveEvent) => dayOf(e.ts);
  return master<LiveEvent>(look, {
    title: "Questions as they come in", place, keys: LIVE, list: s.events, on: s.on, stacked: 9, day,
    note: s.events.length ? `${s.status}${s.ok ? `, ${s.events.length} so far` : ""}` : undefined,
    none: s.ok ? "Nothing yet. What sites, agents and the command line ask of kura shows up here at once." : s.status,
    paint: (pg, i, y, last, on) => void days(pg, i, y, last, s.events, day, on, (e, r) => {
      const { cv, p } = pg, quiet = cv.tone(i.l, r) === p.field ? p.second : p.dim, no = e.type === "request:resolved" && answer(e) === "rejected";
      const at = cv.text(i.l, r, clockOf(e.ts), quiet) + 3, from = who(e) && i.w >= 60 ? cv.right(i.r, r, clip(who(e), Math.floor(i.w / 2) - 6), p.second) - 2 : i.r;
      cv.text(at, r, clip(words(e), from - at), e.type === "request:enriched" ? p.second : no && cv.tone(i.l, r) !== p.field ? p.danger : p.text, { bold: e.type === "request:pending" });
    }),
    line: (e) => ({ s: `${clockOf(e.ts)}  ${words(e)}`, right: who(e) ? clip(who(e), 24) : undefined, tone: "second" }),
    about: (e) => ({
      title: words(e),
      rows: [
        ...(about(e) ? [{ label: "Asked by", value: who(e), more: has(about(e)!, "source") }] : []),
        { label: "When", value: `${dayOf(e.ts)}, ${new Date(e.ts).toTimeString().slice(0, 8)}` },
        { label: "As kura tells it", value: `${e.type} ${JSON.stringify(e.payload)}`.slice(0, look.width >= 100 ? 600 : 120), soft: true },
      ],
    }),
  });
}
