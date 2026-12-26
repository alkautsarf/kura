// Amounts and prices as words. Amounts are cut off, never rounded up: nobody is
// shown more than there is.
import { formatUnits } from "viem";

export const grouped = (digits: string): string => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

export function amount(raw: string, decimals: number): string {
  let big: bigint;
  try { big = BigInt(raw); } catch { return "?"; }
  if (big < 0n) return `-${amount(String(-big), decimals)}`;
  const [whole = "0", part = ""] = formatUnits(big, decimals).split(".");
  if (whole.length > 18) return "over 999,999 trillion";
  if (whole.length > 12) return `${grouped(whole.slice(0, -12))} trillion`;
  const first = part.search(/[1-9]/);
  if (whole === "0" && first > 7) return "<0.00000001";
  const keep = whole.length > 6 ? 0 : whole.length > 3 ? 2 : whole !== "0" ? 4 : first + 4;
  const rest = part.slice(0, keep).replace(/0+$/, "");
  return `${grouped(whole)}${rest ? `.${rest}` : ""}`;
}

export function money(n: number): string {
  if (n >= 1e18) return "over $999,999 trillion";
  if (n >= 1e12) return `$${grouped(String(Math.floor(n / 1e12)))} trillion`;
  if (n > 0 && n < 0.01) return "<$0.01";
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
// Small enough for fees and for what one token costs.
export function price(n: number): string {
  if (n >= 0.01 || n <= 0) return money(n);
  return n < 1e-8 ? "<$0.00000001" : `$${n.toFixed(Math.min(10, 1 - Math.floor(Math.log10(n)))).replace(/0+$/, "")}`;
}
