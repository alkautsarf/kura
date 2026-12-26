// The wallets: the list, everything about one, and the forms to add and remove.
import type { WalletProfile } from "../../core/types.ts";
import { fmtAddr } from "../../cli/format.ts";
import { clip, mark, master, table, width, type Canvas, type Detail, type Keys, type Look, type Place } from "../../look/index.ts";
import { formCard, formFlow, formRows, type Form } from "./form.ts";
import { dateOf, shortDay } from "./says.ts";

export interface Signed { ts: number; what: string; where: string }
export interface WalletsState {
  list: WalletProfile[]; loaded: boolean; on: number; used: string;
  migrated: boolean;                     // the keys lie behind Touch ID
  sites?: Record<string, number>;        // how many sites can ask for each wallet, when known
  signed: Record<string, Signed[]>;      // what each signed, newest first
  error?: string;
  form?: Form; keys?: Keys;
}
const LIST: Keys = [["j k", "Move"], ["enter", "Use this one"], ["a", "Add"], ["d", "Remove"], ["D", "Remove, and its key"], ["y", "Copy address"], ["esc", "Back"]];

const KIND: Record<WalletProfile["source"], string> = { generated: "made here", "imported-private-key": "brought in", "imported-seed": "brought in", "watch-only": "only looked at", "keychain-shared": "shared key" };
export const kindOf = (w: WalletProfile): string => (w.watchOnly ? "only looked at" : KIND[w.source] ?? w.source);

function about(w: WalletProfile, s: WalletsState): Detail {
  const made = Date.parse(w.createdAt), sites = s.sites && (s.sites[w.name] ?? 0);
  return {
    title: w.name, ...(w.watchOnly ? { mark: { s: "only looked at", kind: "test" as const } } : {}),
    rows: [
      ...(s.error ? [{ label: "What went wrong", value: s.error, tone: "danger" as const }] : []),
      { label: "Address", value: w.address },
      w.watchOnly ? { label: "Key", value: "none, it cannot sign" }
        : w.source === "keychain-shared" ? { label: "Key", value: "in the Keychain of this Mac", more: `shared, as ${w.keychainService ?? "another entry"}` }
        : { label: "Key", value: "in the Keychain of this Mac", more: s.migrated ? "used only after Touch ID" : "not behind Touch ID yet: kura wallet migrate" },
      ...(Number.isFinite(made) ? [{ label: w.watchOnly ? "Added" : w.source === "generated" ? "Made" : "Brought in", value: dateOf(made), soft: true }] : []),
      ...(sites === undefined ? [] : [{ label: "Connected", value: sites ? `${sites} ${sites === 1 ? "site" : "sites"} can ask for it` : "no site can ask for it", soft: true }]),
    ],
    log: w.watchOnly ? undefined : { title: "What it signed", none: "Nothing yet.", lines: (s.signed[w.name] ?? []).map((e) => ({ at: shortDay(e.ts), what: e.what, right: e.where, tone: "second" as const })) },
  };
}

export function paintWallets(look: Look, place: Place, s: WalletsState): Canvas {
  const form = s.form;
  return master<WalletProfile>(look, {
    title: "Wallets", place, keys: s.keys ?? LIST, list: s.list, on: s.on, short: Math.max(1, s.list.length),
    stacked: form ? Math.max(9, formRows(form, look)) : 9,
    none: s.loaded ? "There is no wallet yet. Press a to add one." : "Reading your wallets",
    paint: (pg, i, y, last, on) => table(pg, i, y, last, s.list, on, (w, r) => {
      const { cv, p } = pg, col = i.w >= 110 ? 36 : 30, used = w.name === s.used;
      const at = cv.text(i.l, r, clip(w.name, col - (used ? 12 : 2)), p.text, { bold: true });
      if (used) mark(cv, at + 2, r, { s: "in use", kind: "use" });
      const kind = kindOf(w), end = cv.right(i.r, r, kind, p.second);
      const address = i.l + col + width(w.address) + 2 <= end ? w.address : fmtAddr(w.address);
      if (i.l + col + width(address) + 2 <= end) cv.text(i.l + col, r, address, p.second);
    }),
    about: (w) => about(w, s),
    line: (w) => ({ s: `${w.name}${w.name === s.used ? ", in use" : ""}`, right: w.watchOnly ? "only looked at" : undefined, tone: "second" }),
    instead: form && { card: (pg, box) => formCard(pg, box, form), plain: (f) => formFlow(f, form) },
  });
}

// --- the forms ---------------------------------------------------------------

type Told = { error?: string; busy?: string };
export const CHOICES = [
  { value: "generate", s: "Make a new key", more: "kura shows it once, so that you can write it down" },
  { value: "import", s: "Bring in a private key", more: "you type or paste it, and it goes into the Keychain" },
  { value: "watch", s: "Only look at an address", more: "without a key: it can never sign" },
] as const;
export type Choice = (typeof CHOICES)[number]["value"];
const go = (does: string, usual = true) => [{ k: "enter", does, usual }, { k: "esc", does: "Back", usual: false }];

export const nameForm = (value: string, told: Told): Form => ({
  title: "Add a wallet", ...told, fields: [{ id: "name", label: "Its name", value, hint: "letters, digits, _ and -", on: true }], answers: go("Go on", !!value.trim()),
});
// `taken`: the Keychain still has a key of that name, from a wallet that was removed.
export const choiceForm = (name: string, choice: Choice, told: Told, taken = false): Form => ({
  title: `Add ${name}`, ...told, about: taken ? `The Keychain still has the key of an earlier wallet ${clip(name, 40)}. A new key takes its place, and the old one is gone.` : undefined, choices: CHOICES.map((c) => ({ s: c.s, more: c.more, on: c.value === choice })), answers: go("Choose"),
});
export const watchForm = (name: string, value: string, told: Told): Form => ({
  title: `Add ${name}, only to look at`, ...told, fields: [{ id: "address", label: "Its address", value, hint: "0x...", on: true }], answers: go("Add", !!value.trim()),
});
// The key itself never gets here: only how long it is, and whose it is.
export const importForm = (name: string, typed: number, address: string | null, told: Told): Form => ({
  title: `Add ${name} with its key`, ...told,
  about: "What you type is not shown. It goes into the Keychain of this Mac and nowhere else.",
  fields: [{ id: "", label: "Private key", value: "•".repeat(Math.min(typed, 24)), hint: "paste it here", more: typed ? `${typed} characters` : "", on: true }],
  facts: address ? [["It is the key of", address]] : [],
  answers: go("Add", !!address),
});
export function removeForm(w: WalletProfile, purge: boolean, told: Told): Form {
  const own = !w.watchOnly && w.source !== "keychain-shared";
  return {
    title: purge && own ? `Remove ${w.name}, and delete its key?` : `Remove ${w.name} from kura?`, ...told,
    about: !own ? (w.watchOnly ? "kura has no key for it. You can add the address again at any time." : "Its key belongs to another entry of the Keychain and stays there.")
      : purge ? "The key is deleted from the Keychain of this Mac. Without a copy of it, everything in this wallet is lost."
      : "Its key stays in the Keychain of this Mac.",
    facts: [["Address", w.address]],
    answers: [{ k: "y", does: purge && own ? "Delete it" : "Remove it", usual: false }, { k: "n", does: "Keep it", usual: true }],
  };
}
