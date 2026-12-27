import { BaseError, type Hex } from "viem";
import { errorWords } from "../core/error-words.ts";
import { shortName } from "../core/message.ts";
import { MoneyRefusal, type MoneyReason } from "../core/money/types.ts";
import { NODE_CODES, NotCounted } from "../core/signer.ts";

// Why an agent gets a no: `reason` is for the program, the message for a reader.
// `silent`: the network did not answer at all.
export class Refusal extends MoneyRefusal {
  constructor(reason: MoneyReason, message: string, more: MoneyRefusal["more"] = {}, readonly silent = false) {
    super(reason, message, more);
  }
}

// What a network said, as an answer. viem wraps the cause several times.
export function refusalFor(err: unknown, network: string): Refusal {
  if (err instanceof MoneyRefusal) return err as Refusal;
  if (err instanceof NotCounted) return new Refusal("unreachable", err.message);
  const chain: Error[] = [];
  for (let e = err; e instanceof Error; e = e.cause) chain.push(e);
  const refusal = chain.find((e) => e instanceof MoneyRefusal);
  if (refusal) return refusal as Refusal;
  const status = chain.map((e) => (e as { status?: unknown }).status).find((n) => typeof n === "number");
  if (status) return new Refusal("unreachable", `the RPC of ${network} answers with HTTP ${status}: ${status === 429 ? "too many requests, wait a moment" : "it does not take this request"}`);
  if (chain.some((e) => ["HttpRequestError", "TimeoutError"].includes(e.name))) {
    return new Refusal("unreachable", `${network} does not answer${chain.some((e) => e.name === "TimeoutError") ? " in time" : ": is its node running?"}`, {}, true);
  }
  const raw = chain.map((e) => (e as { data?: unknown }).data).find((d) => typeof d === "string" && /^0x([0-9a-f]{2})+$/i.test(d)) as Hex | undefined;
  const last = chain.at(-1);
  const words = (last instanceof BaseError && (last.details || last.shortMessage)) || last?.message || String(err);
  // A limit of the provider or the like, and nothing about the transaction.
  const code = chain.map((e) => (e as { code?: unknown }).code).find((c) => typeof c === "number");
  if (!raw && code !== undefined && !NODE_CODES.includes(code as number)) {
    return new Refusal("unreachable", `the RPC of ${network} says: ${shortName(errorWords(words), 300)}`);
  }
  // Behind the name of a contract's own error come its bytes: those are in `data`.
  return new Refusal("would_fail", `${network} says: ${shortName(errorWords(words).replace(/(custom error 0x[0-9a-f]{8}).*/is, "$1"), 300)}`, raw ? { data: raw } : {});
}
