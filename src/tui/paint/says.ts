// Amounts, days and sites in words, for the lists and forms.
import { formatUnits } from "viem";

// "1,204.5": cut off, never rounded up, so that it is never more than there is.
export function amount(raw: bigint, decimals: number, most = 6): string {
  const [whole = "0", part = ""] = formatUnits(raw < 0n ? -raw : raw, decimals).split(".");
  const first = part.search(/[1-9]/), size = whole === "0" && first >= most ? first + 2 : most;
  const rest = part.slice(0, size).replace(/0+$/, "");
  return `${raw < 0n ? "-" : ""}${whole.replace(/\B(?=(\d{3})+$)/g, ",")}${rest ? `.${rest}` : ""}`;
}
export const dollars = (n: number): string => (n > 0 && n < 0.01 ? "less than $0.01" : `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const midnight = (t: number) => new Date(t).setHours(0, 0, 0, 0);
// "Today", "Yesterday", "December 23", "April 29, 2025".
export function dayOf(t: number, now = Date.now()): string {
  const d = new Date(t);
  if (midnight(t) === midnight(now)) return "Today";
  if (midnight(t) === midnight(midnight(now) - 1)) return "Yesterday";
  return `${MONTHS[d.getMonth()]} ${d.getDate()}${d.getFullYear() === new Date(now).getFullYear() ? "" : `, ${d.getFullYear()}`}`;
}
export const dateOf = (t: number): string => `${MONTHS[new Date(t).getMonth()]} ${new Date(t).getDate()}, ${new Date(t).getFullYear()}`;
export const clockOf = (t: number): string => { const d = new Date(t); return [d.getHours(), d.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":"); };
// For a narrow column: "14:10", "yesterday", "Dec 23", "Apr 29 2025".
export function shortDay(t: number, now = Date.now()): string {
  const day = dayOf(t, now);
  return day === "Today" ? clockOf(t) : day === "Yesterday" ? "yesterday" : day.replace(/^(...)[a-z]*/, "$1").replace(",", "");
}
// How long ago: "2 min ago".
export function ago(t: number, now = Date.now()): string {
  const min = Math.floor(Math.max(0, now - t) / 60_000), many = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"} ago`;
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 60 * 24) return many(Math.floor(min / 60), "hour");
  const days = Math.floor(min / 60 / 24);
  return days < 60 ? many(days, "day") : days < 730 ? many(Math.floor(days / 30), "month") : many(Math.floor(days / 365), "year");
}

// A site by its name. What does not come over https keeps all of its address.
export const siteName = (origin: string): string => origin.replace(/^https:\/\//, "").replace(/\s+/g, " ");
const KINDS: Record<string, string> = {
  connect: "Connect", eth_sendTransaction: "Send a transaction", personal_sign: "Sign a message", eth_signTypedData_v4: "Sign typed data", switch_chain: "Change the network", batch: "Several transactions",
};
export const kindWords = (kind: string): string => KINDS[kind] ?? kind;
// Who asked, from the source of a request.
export function askedBy(source: string): string {
  if (source.startsWith("shim:")) return siteName(source.slice(5));
  return source.startsWith("tui") ? "this window" : source.startsWith("cli") ? "the command line" : source;
}
