import { BaseError } from "viem";

// Long parts of the RPC addresses in use. They say nothing to a reader.
const unsaid = new Set<string>();
export function leaveOut(address: string): void {
  for (const part of address.split(/[/?&=:@#]/)) if (part.length >= 16) unsaid.add(part);
}

// What is said of the user, to agents, as he hears it himself.
export const toHim = (said: string): string => said.replace(/\bthe user was\b/g, "you were").replace(/\bthe user has\b/g, "you have").replace(/\bthe user (start|set|make|turn)s\b/g, "you $1").replace(/\bthe user\b/g, "you");

// Undefined when it was not that. After an update the old daemon can still run.
export const tooOld = (err: unknown): string | undefined => (/^404: /.test((err as Error).message) ? "kura's daemon is still the old version: restart it with kura reset --hard" : undefined);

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
