import { BaseError } from "viem";

// Long parts of the RPC addresses in use. They say nothing to a reader.
const unsaid = new Set<string>();
export function leaveOut(address: string): void {
  for (const part of address.split(/[/?&=:@#]/)) if (part.length >= 16) unsaid.add(part);
}

// An error in short: what failed and what the RPC answered, without the request.
export function errorWords(err: unknown): string {
  let text = err instanceof Error ? err.message : String(err);
  if (err instanceof BaseError) {
    const { shortMessage = "", details = "" } = err as Partial<BaseError>;
    text = [shortMessage, shortMessage.includes(details) ? "" : details].filter(Boolean).join(" ") || "it failed";
  }
  text = text.replace(/\b(?:https?|wss?):\/\/[^\s"<>]+/gi, "the RPC");
  for (const part of unsaid) text = text.replaceAll(part, "...");
  // Longer than what a contract says when it reverts: a whole transaction.
  return text.replace(/0x[0-9a-f]{200,}/gi, "0x...");
}
