// The networks: who answers for each, and the forms to add and remove one.
import { isLocalChain } from "../../core/chains.ts";
import type { KuraChainConfig } from "../../core/types.ts";
import { clip, days, mark, master, width, type Canvas, type Detail, type Keys, type Look, type Place } from "../../look/index.ts";
import { formCard, formFlow, formRows, type Form } from "./form.ts";

// `url` without the key that can be in it.
export interface Route { by: string; url: string; paid?: boolean }
export interface NetworksState {
  list: KuraChainConfig[]; loaded: boolean; on: number; open: number;
  added: Set<number>;                          // the ones that came from him
  answers: Map<number, Route[] | string>;      // a text: why nobody answers
  error?: string;
  form?: Form; keys?: Keys;
}
const LIST: Keys = [["j k", "Move"], ["enter", "Open"], ["a", "Add"], ["d", "Remove one you added"], ["esc", "Back"]];
const group = (c: KuraChainConfig): string => (c.testnet ? "Test coins only" : "Real money");
// Real ones first, and in each half by number.
export const inOrder = (list: KuraChainConfig[]): KuraChainConfig[] => [...list].sort((a, b) => Number(!!a.testnet) - Number(!!b.testnet) || a.id - b.id);
const own = (url: string): boolean => /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])([:/]|$)/.test(url);

const asked = (s: NetworksState, c: KuraChainConfig): string => {
  const a = s.answers.get(c.id);
  return a === undefined ? "" : typeof a === "string" ? "nobody" : a.map((r) => r.by).join(", then ");
};
function about(c: KuraChainConfig, s: NetworksState): Detail {
  const a = s.answers.get(c.id), routes = Array.isArray(a) ? a : [], here = isLocalChain(c.id) || (routes.length > 0 && routes.every((r) => own(r.url)));
  return {
    title: c.name, ...(c.testnet ? { mark: { s: "test coins", kind: "test" as const } } : {}),
    rows: [
      ...(s.error ? [{ label: "What went wrong", value: s.error, tone: "danger" as const }] : []),
      ...(typeof a === "string" ? [{ label: "Answers", value: "nobody", more: a, tone: "danger" as const }] : []),
      ...routes.map((r, n) => ({ label: n ? "Then" : "Answers first", value: `${r.by}${r.paid ? ", with your key" : ""}`, more: r.url })),
      ...(routes.length ? [{ label: "What they see", value: here ? "nothing leaves this Mac" : "your address, and where you are on the internet", soft: true }] : []),
      { label: "Number", value: String(c.id), more: `fees in ${c.symbol}`, soft: true },
      { label: "To change it", value: `kura rpc set ${c.id} URL`, more: s.added.has(c.id) ? "you added this network" : "in a terminal", soft: true },
    ],
  };
}

export function paintNetworks(look: Look, place: Place, s: NetworksState): Canvas {
  const form = s.form;
  return master<KuraChainConfig>(look, {
    title: "Networks", place, keys: s.keys ?? LIST, list: s.list, on: s.on, short: Math.max(1, s.list.length + (look.height >= 29 ? 3 : 2)),
    stacked: form ? Math.max(9, formRows(form, look)) : 9,
    none: s.loaded ? "No networks yet. Press a to add one." : "Reading your networks",
    paint: (pg, i, y, last, on) => void days(pg, i, y, last, s.list, group, on, (c, r) => {
      const { cv, p } = pg, open = c.id === s.open, col = i.w >= 110 ? 36 : 30;
      const at = cv.text(i.l, r, clip(c.name, col - (open ? 10 : 2)), p.text, { bold: open });
      if (open) mark(cv, at + 2, r, { s: "open", kind: "use" });
      const right = s.added.has(c.id) ? "added by you" : i.w >= 88 ? c.symbol : "", end = right ? cv.right(i.r, r, clip(right, 14), cv.tone(i.l, r) === p.field ? p.second : p.dim) - 2 : i.r;
      const who = asked(s, c);
      if (who && end - i.l - col > 8) cv.text(i.l + col, r, clip(who, end - i.l - col), typeof s.answers.get(c.id) === "string" && cv.tone(i.l, r) !== p.field ? p.danger : p.second);
    }),
    day: group, about: (c) => about(c, s),
    line: (c) => ({ s: `${c.name}${c.id === s.open ? ", open" : ""}`, right: clip(asked(s, c), Math.max(8, look.width - width(c.name) - 14)) || undefined, tone: "second" }),
    instead: form && { card: (pg, box) => formCard(pg, box, form), plain: (f) => formFlow(f, form) },
  });
}

// --- the forms ---------------------------------------------------------------

type Told = { error?: string; busy?: string };
const go = (does: string, usual: boolean) => [{ k: "enter", does, usual }, { k: "esc", does: "Back", usual: false }];
export const numberForm = (value: string, told: Told): Form => ({
  title: "Add a network", ...told, fields: [{ id: "id", label: "Its number", value, hint: "16602", more: "the chain id", on: true }], answers: go("Go on", !!value.trim()),
});
export const addressForm = (id: number, value: string, told: Told): Form => ({
  title: "Add a network", ...told, facts: [["Number", String(id)]],
  fields: [{ id: "rpc", label: "Who answers", value, hint: "https://...", more: "the RPC address", on: true }], answers: go("Ask it", !!value.trim()),
  foot: "kura asks it for its number first. It will see your address.",
});
export type Detailed = "name" | "symbol" | "explorer" | "testnet" | "submit";
export const detailsForm = (id: number, v: { name: string; symbol: string; explorer: string; testnet: boolean }, on: Detailed, told: Told): Form => ({
  title: `Add network ${id}`, ...told,
  fields: [
    { id: "name", label: "Name", value: v.name, on: on === "name" },
    { id: "symbol", label: "Its coin", value: v.symbol, hint: "ETH", on: on === "symbol" },
    { id: "explorer", label: "Explorer", value: v.explorer, hint: "https://..., or nothing", on: on === "explorer" },
  ],
  choices: [{ s: `Coins: ${v.testnet ? "only for tests" : "real money"}`, more: "y only for tests, n real money", on: on === "testnet" }],
  answers: go(on === "submit" ? "Add" : "Next", on === "submit"),
});
export const removeNetwork = (c: KuraChainConfig, told: Told): Form => ({
  title: `Remove ${c.name}?`, ...told, about: "What you have there stays yours. kura only stops showing it until you add the network again.",
  answers: [{ k: "y", does: "Remove it", usual: false }, { k: "n", does: "Keep it", usual: true }],
});
