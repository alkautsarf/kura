// What a typed signature allows, for the approval window. Only what kura can say
// whole gets sides; for everything else he reads the data itself.
import { fmtAddr } from "../cli/format.ts";
import { describeTypedData, lasts, signedData, typedDataChainId, typedDataContract, type SemanticTypedData, type SignedData } from "../core/decode-tx.ts";
import { withTimeout } from "../core/promise.ts";
import { getContractLabel, getTokenMeta, isUnlimited } from "../core/token-meta.ts";
import type { Address } from "../core/types.ts";
import { amount, has, letTake, type Held, type Side } from "./question.ts";

export interface Typed {
  asked: string;
  said: string; // the whole sentence, for the raw data
  to?: { label: string; address: string; name: string };
  sides?: (held: Held) => [Side, Side];
  tokens: { chainId: number; list: string[] };
}
interface Item { token: Address; symbol: string; decimals: number; raw: bigint; all: boolean; until?: string }

const PATIENCE_MS = 8_000;
const big = (v: unknown): bigint | undefined => { try { return typeof v === "string" || typeof v === "number" ? BigInt(v) : undefined; } catch { return undefined; } };
// What the card tells of each kind, or what changes nothing about it. A signature that
// is about anything else as well, such as an order, has to be read itself.
const TOLD: Record<string, string[]> = {
  permit2: ["details", "permitted", "spender", "nonce", "deadline", "sigDeadline"],
  permit: ["owner", "holder", "spender", "value", "allowed", "nonce", "deadline", "expiry"],
  transfer: ["from", "to", "value", "validAfter", "validBefore", "nonce"],
};
const ITEM = ["token", "amount", "expiration", "nonce"];
function whole(kind: string, signed: SignedData | undefined): boolean {
  if (!signed) return false;
  const { details, permitted } = signed.message, items = [details, permitted].flat().filter((i) => i && typeof i === "object");
  return Object.keys(signed.message).every((k) => TOLD[kind]?.includes(k)) && items.every((i) => Object.keys(i as object).every((k) => ITEM.includes(k)));
}

async function itemsOf(d: SemanticTypedData, chainId: number): Promise<Item[] | undefined> {
  const it = d.details as { token?: Address; value?: unknown; allowed?: unknown; tokens?: { token?: Address; amount?: unknown; expiration?: unknown }[] } | undefined;
  const list = d.kind === "permit2" ? it?.tokens ?? [] : [{ token: it?.token, amount: it?.allowed === true ? (2n ** 256n - 1n).toString() : it?.value ?? (it?.allowed === false ? "0" : undefined), expiration: undefined }];
  if (!list.length || list.length > 3) return undefined;
  const items = await Promise.all(list.map(async ({ token, amount: n, expiration }) => {
    const raw = big(n), meta = token ? await getTokenMeta(chainId, token).catch(() => null) : null;
    return raw === undefined || !token || !meta?.symbol || meta.decimals === undefined ? undefined
      : { token, symbol: meta.symbol, decimals: meta.decimals, raw, all: isUnlimited(raw, meta.decimals), until: lasts(expiration) };
  }));
  return items.every((i) => i !== undefined) ? items : undefined;
}

async function read(json: unknown, siteChain: number): Promise<Typed> {
  const d = await describeTypedData(json, siteChain), own = typedDataChainId(json), chainId = own ?? siteChain;
  const named = (label: string, address: string) => ({ label, address, name: getContractLabel(chainId, address as Address) ?? "no known name" });
  const contract = typedDataContract(json), to = d.kind === "transfer" ? (d.details?.to as string | undefined) : d.spender;
  const plain: Typed = { asked: `${d.description}?`, said: d.description, tokens: { chainId, list: [] }, to: to ? named(d.kind === "transfer" ? "Goes to" : "Can take it", to) : contract ? named("Made for the contract", contract) : undefined };
  if (d.kind === "generic" || d.allows === "unknown" || !to) return plain;
  const items = await itemsOf(d, chainId);
  if (!items) return plain;
  // The type says whether it is for once. The words of a description are partly those of a token.
  const signed = signedData(json), once = d.kind === "transfer" || (d.kind === "permit2" && !!signed?.primaryType.endsWith("TransferFrom")), who = getContractLabel(chainId, to as Address) ?? undefined;
  const words = (i: Item) => `${i.all ? "ALL" : amount(i.raw.toString(), i.decimals)} ${i.symbol}`, [first] = items as [Item];
  const asked = items.length > 1 ? `Let ${who ?? "this address"} take these ${items.length} tokens?`
    : d.kind === "transfer" ? `Sign a transfer of ${words(first)}?`
    : first.raw === 0n && !once ? `No longer let ${who ?? "this address"} take your ${first.symbol}?`
    : first.all && !once ? letTake(who, first.symbol, true)
    : letTake(who, `${once ? "" : "up to "}${words(first)}`, false);
  if (!whole(d.kind, signed)) return { ...plain, asked };
  return {
    ...plain, asked, tokens: { chainId, list: items.map((i) => i.token) },
    sides: (held) => [{
      label: "Can leave your wallet", none: "nothing",
      list: items.map((i) => {
        const have = has(held, i.token);
        return { what: words(i), which: fmtAddr(i.token, 4), more: [once ? "once" : i.until ?? (i.all ? "now and later" : ""), have === undefined ? "" : `you have ${amount(have.toString(), i.decimals).replace(/(\.\d{6})\d+$/, "$1")}`].filter(Boolean).join(", ") || undefined };
      }),
    }, { label: "Arrives", list: [], none: "nothing, this only allows" }],
  };
}

export async function readTyped(json: unknown, siteChain: number): Promise<Typed> {
  return withTimeout(read(json, siteChain), PATIENCE_MS, "no answer").catch(() => ({
    asked: "Sign this data, which kura cannot describe?", said: "kura cannot describe this, read the raw data", tokens: { chainId: siteChain, list: [] },
  }));
}
