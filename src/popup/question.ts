// What the approval window says about a request, in plain words and in one form for
// every kind of it. It draws nothing: paint.ts does. What kura does not know is left
// out or called unknown, and what a description of the daemon already says well is
// taken from there.
import { bytesToHex } from "viem";
import { fmtAddr } from "../cli/format.ts";
import { getKnownChain, networkKind } from "../core/chains.ts";
import { sentAlong, signedData, typedDataChainId, type SemanticTx } from "../core/decode-tx.ts";
import { fmtCompact } from "../core/format-amount.ts";
import { messageBytes, messageText, showInvisible } from "../core/message.ts";
import type { Address, BalanceDiff, PendingRequest, RiskFinding, RiskLevel, RiskResult, SimulationResult, SigningWallet } from "../core/types.ts";
import type { Typed } from "./typed.ts";

export interface PendingDetail {
  request: PendingRequest;
  simulation?: SimulationResult;
  risk?: RiskResult;
  // Told before the rest of the checks, and whatever becomes of them.
  warned?: RiskFinding;
  semantic?: SemanticTx;
  enriched?: boolean;
}
export interface FeeData { gasPrice?: string; maxFeePerGas?: string; maxPriorityFeePerGas?: string }
// What the wallet has, by token in small letters or "native".
export type Held = Record<string, string>;

export interface Amount { what: string; which?: string; usd?: string; more?: string; good?: boolean }
// One side of what moves. `none` is said where the list is empty.
export interface Side { label: string; list: Amount[]; none: string; note?: string }
export interface Question {
  level: RiskLevel;
  checking: boolean; // the checks are not through
  ready: boolean;    // kura knows what this is about, and the checks are through; before that there is no yes
  agent?: string; site?: string; here?: string; // who asks; `here` is where he sent it from himself
  wallet?: SigningWallet;
  asked: string;
  sides?: [Side, Side];
  words?: { label: string; text: string };
  to?: { label: string; address: string; name: string };
  // Two networks can have one name, so the number has to stand there too: `numbered` is
  // the network with it, `chain` the number alone.
  network: string; numbered: string; chain?: number; cost: string;
  findings: Pick<RiskFinding, "level" | "message">[];
  yes: string; done: string;
  raw: { facts: string[]; label: string; text: string };
}

// 1234567.5 as 1,234,567.5
export const grouped = (n: string): string => (/^-?\d+(\.\d+)?$/.test(n) ? n.replace(/^-?\d+/, (whole) => whole.replace(/\B(?=(\d{3})+$)/g, ",")) : n);

export function amount(raw: string, decimals: number): string {
  try {
    const n = BigInt(raw), all = (n < 0n ? -n : n).toString().padStart(decimals + 1, "0");
    const whole = all.slice(0, all.length - decimals), rest = decimals ? all.slice(-decimals).replace(/0+$/, "") : "";
    // Numbers nobody can count the digits of are said by their size.
    if (whole.length > 24) return `about ${whole[0]}.${whole.slice(1, 4)}e${whole.length - 1}`;
    return grouped(rest ? `${whole}.${rest}` : whole);
  } catch {
    return "?";
  }
}
// What he has is only for comparing: six places are enough.
const roughly = (n: bigint, decimals: number): string => amount(n.toString(), decimals).replace(/(\.\d{6})\d+$/, "$1");

const short = (token: string): string | undefined => (/^0x[0-9a-fA-F]{40}$/.test(token) ? fmtAddr(token as Address, 4) : undefined);
export function has(held: Held, token: string): bigint | undefined {
  const n = held[token.toLowerCase()];
  return n === undefined ? undefined : BigInt(n);
}
function moved(d: BalanceDiff, held: Held): Amount {
  const out = d.delta.startsWith("-"), have = has(held, d.token);
  const after = have === undefined ? undefined : have + BigInt(d.delta);
  return {
    what: `${amount(out ? d.delta.slice(1) : d.delta, d.decimals)} ${d.symbol}`, which: short(d.token), good: !out,
    usd: d.usd ? `$${Math.abs(d.usd).toFixed(2).replace(/\B(?=(\d{3})+\.)/g, ",")}` : undefined,
    more: after === undefined ? undefined
      : after < 0n ? `you have only ${roughly(have!, d.decimals)}`
      : out ? `you keep ${roughly(after, d.decimals)}${d.token === "native" ? ", less the fee" : ""}`
      : `you then have ${roughly(after, d.decimals)}`,
  };
}

// Sign requests as text. Undefined for everything else, which has real calldata.
export function signedText(kind: string, payload: Record<string, unknown>): { label: string; text: string } | undefined {
  const params = (payload.params as unknown[]) ?? [];
  if (kind === "personal_sign") {
    const message = String(params[0] ?? ""), text = messageText(message);
    if (text !== undefined) return { label: "Message", text };
    const bytes = messageBytes(message);
    return { label: `${bytes.length} raw bytes, not a text`, text: bytesToHex(bytes) };
  }
  if (kind === "eth_signTypedData_v4") {
    const data = params[1];
    try {
      return { label: "Typed data (EIP-712)", text: showInvisible(JSON.stringify(typeof data === "string" ? JSON.parse(data) : data, null, 2) ?? "") };
    } catch {
      return { label: "Typed data (EIP-712)", text: showInvisible(String(data ?? "")) };
    }
  }
  return undefined;
}

// What of it is signed, with what it says before how it is built.
function signedPart(payload: Record<string, unknown>): { text: string; more: boolean } | undefined {
  try {
    const { more, ...signed } = signedData((payload.params as unknown[])[1])!;
    return { text: showInvisible(JSON.stringify(signed, null, 2)), more };
  } catch {
    return undefined;
  }
}

const NO_NAME = "no known name";
const SEPARATE = /[\s,;:]/;

// The question itself. `who` takes something, `what` is it.
export const letTake = (who: string | undefined, what: string, unlimited: boolean): string =>
  `Let ${who ?? "this address"} take ${unlimited ? `ALL your ${what}, now and later` : what}?`;

const addsTo = (s: SemanticTx): boolean => !!s.fnSignature?.startsWith("increase");

function askedAbout(s: SemanticTx, sim: SimulationResult | undefined): string {
  const { token } = s, known = !!token?.symbol && !!token.amount && !/base units|NFT/.test(token.amount), who = s.spender?.label;
  const what = known ? `${grouped(token.amount!)} ${token.symbol}` : "";
  if (s.kind === "approve" && s.spender) {
    if (s.fnSignature?.startsWith("setApprovalForAll") && token?.symbol) return s.allows === "none" ? `No longer let ${who ?? "this address"} take your NFTs of ${token.symbol}?` : letTake(who, `NFTs of ${token.symbol}`, true);
    if (known && s.allows === "unlimited") return letTake(who, token.symbol, true);
    // Adding nothing takes nothing back.
    if (known && addsTo(s)) return letTake(who, `${what} more than now`, false);
    if (known && s.allows === "none") return `No longer let ${who ?? "this address"} take your ${token.symbol}?`;
    if (known && s.allows === "some") return letTake(who, `up to ${what}`, false);
  }
  if (known && (s.kind === "native_send" || s.kind === "transfer")) return `Send ${what}?`;
  // A router says nothing about the tokens; the simulation does.
  if ((s.kind === "execute" || s.kind === "multicall") && s.description.startsWith("Swap") && sim?.ok) {
    const [out, inn] = [sim.diffs.filter((d) => d.delta.startsWith("-")), sim.diffs.filter((d) => !d.delta.startsWith("-"))];
    if (out.length === 1 && inn.length === 1) return `Swap ${out[0]!.symbol} for ${inn[0]!.symbol}?`;
  }
  return `${s.description}?`;
}

// Calls that have no use for the coin that is sent along with them.
const BESIDE = new Set<string>(["approve", "permit", "transfer", "transferFrom", "withdraw"]);

function sidesOf(d: PendingDetail, value: bigint | undefined, coin: string, noSim: boolean, checking: boolean, held: Held): [Side, Side] {
  const { simulation: sim, semantic: s } = d, along = sentAlong(s, (d.request.payload as { value?: unknown } | null)?.value, coin);
  const diffs = sim?.ok ? sim.diffs.filter((x) => !/^-?0*$/.test(x.delta)) : [];
  const open = sim ? (noSim ? "not known, this network has no simulation" : "not known, the simulation failed") : checking ? "still checking" : "not known, the simulation gave no answer";
  const out = diffs.filter((x) => x.delta.startsWith("-")).map((x) => moved(x, held)), inn = diffs.filter((x) => !x.delta.startsWith("-")).map((x) => moved(x, held));
  const left: Side = { label: "Leaves your wallet", list: out, none: sim?.ok ? "nothing" : open };
  if (!sim?.ok) {
    // What the call itself says that leaves, as long as nothing else is known.
    const wei = value ? moved({ token: "native", symbol: coin, decimals: 18, delta: `-${value}` }, held) : undefined;
    if (wei) out.push(wei);
    if (s?.kind === "transfer" && s.token?.amountRaw && s.token.amount && s.token.address) {
      const { symbol, amount: said, address, decimals, amountRaw } = s.token;
      out.push(/base units/.test(said) ? { what: `${said} of ${symbol || "an unknown token"}`, which: short(address) } : moved({ token: address, symbol: symbol || "of an unknown token", decimals, delta: `-${amountRaw}` }, held));
    }
    if (out.length) left.note = sim ? "whether more leaves is not known" : checking ? "still checking what else leaves" : "whether more leaves is not known";
  } else if (along && !BESIDE.has(s?.kind ?? "") && !diffs.some((x) => x.token === "native" && value !== undefined && BigInt(x.delta) === -value)) {
    left.note = along;
  }
  const right: Side = { label: "Arrives", list: inn, none: sim?.ok ? "nothing" : open };
  if ((s?.kind === "approve" || s?.kind === "permit") && s.spender && s.token) {
    const { symbol, address, amount: said, decimals } = s.token, have = address ? has(held, address) : undefined, unknown = !symbol || /base units/.test(said ?? "");
    const all = s.allows === "unlimited" && s.unlimited;
    const more = [s.until ?? (s.allows === "unlimited" ? "now and later" : addsTo(s) ? "more than now" : ""), have === undefined || unknown || said === "every NFT" ? "" : `you have ${roughly(have, decimals)}`].filter(Boolean).join(", ");
    const allowance: Amount = { what: `${all ? "ALL" : grouped(said ?? "?")} ${unknown ? `of ${symbol || "an unknown token"}` : said === "every NFT" ? `of ${symbol}` : symbol}`, which: address && short(address), more: more || undefined };
    left.label = "Can leave your wallet";
    left.list = [allowance, ...left.list.map((a) => ({ ...a, more: ["leaves at once", a.more].filter(Boolean).join(", ") }))];
  }
  return [left, right];
}

function costOf(sim: SimulationResult | undefined, fees: FeeData | null, coin: string, checking: boolean): { cost: string; gas?: string } {
  if (!sim?.gasUsed) return { cost: checking && !sim ? "fee not known yet" : "fee not known" };
  const units = BigInt(sim.gasUsed), price = BigInt(fees?.maxFeePerGas ?? fees?.gasPrice ?? "0"), said = `${grouped(units.toString())} units`;
  if (price === 0n) return { cost: "fee not known", gas: said };
  const gwei = Number(price) / 1e9;
  return { cost: `fee about ${fmtCompact((units * price).toString(), 18)} ${coin}`, gas: `${said} at ${gwei >= 1 ? gwei.toFixed(2) : gwei.toFixed(4)} gwei, ${amount((units * price).toString(), 18)} ${coin}` };
}

const networkWords = (id: number | undefined, number = false): string => {
  if (id === undefined) return "any network, none is named";
  const chain = getKnownChain(id);
  return chain ? `${chain.name}${number ? ` (${id})` : ""}, ${networkKind(id) === "real" && !chain.testnet ? "real money" : "test coins"}` : `unknown network ${id}`;
};

// `gaveUp`: the checks take so long that he decides without them.
export interface Known { fees?: FeeData | null; held?: Held; typed?: Typed; gaveUp?: boolean }
export function questionOf(d: PendingDetail, { fees = null, held = {}, typed, gaveUp = false }: Known = {}): Question {
  const { request, simulation: sim, semantic: s } = d, { kind, source } = request;
  const payload = (request.payload ?? {}) as Record<string, unknown>;
  const isTx = kind === "eth_sendTransaction", isBatch = kind === "batch", isTyped = kind === "eth_signTypedData_v4", isSign = isTyped || kind === "personal_sign";
  const checking = d.risk === undefined && !gaveUp;
  const chainId = isTyped ? typedDataChainId(((payload.params as unknown[]) ?? [])[1]) : request.chainId, chain = chainId === undefined ? undefined : getKnownChain(chainId);
  const coin = chain?.symbol ?? "ETH", noSim = chain?.capabilities.simulation === "rpc-only";
  let value: bigint | undefined;
  try { value = BigInt((payload.value || 0) as string); } catch { /* said as a finding */ }

  const findings: Question["findings"] = [...(d.risk?.findings ?? [])];
  if (d.warned && !findings.some((f) => f.message === d.warned!.message)) findings.push(d.warned);
  if (isTx) {
    const along = value === undefined || BESIDE.has(s?.kind ?? "") ? sentAlong(s, payload.value, coin) : undefined;
    if (along) findings.push({ level: "review", message: along });
    if (sim && !sim.ok && !d.risk?.findings.some((f) => f.id === "sim-failed")) findings.push({ level: "review", message: noSim ? "no simulation available for this chain" : `simulation failed${sim.reason ? `: ${sim.reason}` : ""}` });
    if (!sim && !checking) findings.push({ level: "review", message: "the simulation gave no answer, so nobody checked the outcome" });
    if (!s && !checking) findings.push({ level: "review", message: "kura cannot read what this call does, look at the raw data" });
  }
  if (!checking && !d.risk?.findings.length && d.risk?.level !== "safe") findings.push({ level: d.risk?.level ?? "review", message: d.risk?.level === "danger" ? "the checks say danger and give no reason" : "the checks could not be done" });
  const rank = { danger: 0, review: 1, safe: 2 };
  findings.sort((a, b) => rank[a.level] - rank[b.level]);

  const text = signedText(kind, payload), short8 = request.id.slice(0, 8), { cost, gas } = isTx ? costOf(sim, fees, coin, checking) : { cost: "no fee", gas: undefined };
  // What only somebody who looks closely wants to know.
  const facts = [
    `Request ${short8}${chainId === undefined ? "" : `, chain ${chainId}`}`,
    ...(s ? [s.description] : []), ...(typed?.said ? [typed.said] : []),
    ...(isTx ? [
      `To ${(payload.to as string) || "nobody, it deploys a contract"}${s?.contract?.label ? ` (${s.contract.label})` : ""}`,
      `Selector ${s?.selector ?? String(payload.data ?? "0x").slice(0, 10)}${s?.fnSignature ? `, function ${s.fnSignature}` : ""}`,
      ...(value ? [`Value ${amount(value.toString(), 18)} ${coin}`] : []),
      ...(gas ? [`Gas ${gas}`] : []),
    ] : []),
    ...(d.risk?.findings.length ? [`Checks ${d.risk.findings.map((f) => f.id).join(", ")}`] : []),
  ];
  const part = isTyped ? signedPart(payload) : undefined;
  if (part?.more) facts.push("The site sent more than is signed. Here it stands with the rest.");
  const data = String(payload.data ?? "0x"), steps = (Array.isArray(payload.steps) ? payload.steps : []) as Record<string, unknown>[];
  const json = () => showInvisible(JSON.stringify(payload, null, 2) ?? "");
  const own = source.startsWith("tui:") ? "in kura's window" : source.startsWith("cli:") ? "on the command line" : undefined;
  const site = source.replace(/^(shim|tui|cli|mcp):/, "").replace(/^https:\/\//, "");
  const host = String(payload.origin ?? site).replace(/^https:\/\//, "").replace(/\/$/, "");
  const q: Question = {
    level: d.warned?.level ?? d.risk?.level ?? "review", checking, ready: !checking,
    agent: request.agent, ...(own && !request.agent ? { here: own } : { site }), wallet: request.wallet,
    asked: "", network: networkWords(chainId), numbered: networkWords(chainId, true), ...(chain ? { chain: chain.id } : {}), cost, findings, yes: "Approve", done: "Approved. This window closes.",
    raw: text ? { facts, ...text } : isTx ? { facts, label: `Data, ${data.length} characters`, text: data } : { facts, label: "Everything it holds", text: json() },
  };
  const touch = (yes: string) => { q.yes = `${yes} with Touch ID`; q.done = "Approved. Touch ID is asked now."; };

  if (isTx) {
    touch(own ? "Send" : "Approve");
    q.asked = s ? askedAbout(s, sim) : checking ? "kura is reading what this does." : "Approve a call that kura cannot read?";
    q.sides = sidesOf(d, value, coin, noSim, checking, held);
    const to = (payload.to as string) || "";
    if (s?.spender) q.to = { label: "Can take it", address: s.spender.address, name: s.spender.label ?? NO_NAME };
    else if (s?.recipient && s.kind !== "permit") q.to = { label: "Goes to", address: s.recipient.address, name: s.recipient.label ?? NO_NAME };
    else q.to = { label: "Goes to", address: to || "a new contract", name: !to ? "this puts it on the network" : s?.contract?.label ?? NO_NAME };
    // The contract that is called, where it is neither that nor the token itself.
    const via = s?.contract;
    if (via && [q.to.address, s.token?.address].every((a) => a?.toLowerCase() !== via.address.toLowerCase())) q.to.name += `, through ${via.label ?? short(via.address)}`;
    // Any token can call itself USDC: its address stands somewhere, always.
    const token = s?.token?.address && short(s.token.address);
    if (token && s.token!.address!.toLowerCase() !== q.to.address.toLowerCase() && !q.sides.some((side) => side.list.some((a) => a.which === token))) q.to.name += `, token ${token}`;
  } else if (kind === "personal_sign") {
    touch("Sign");
    q.asked = "Sign this message?";
    q.words = { label: text!.label === "Message" ? "What you sign" : `What you sign: ${text!.label}`, text: text!.text };
  } else if (isTyped) {
    touch("Sign");
    q.ready &&= !!typed;
    q.asked = typed?.asked ?? "kura is reading what this allows.";
    q.to = typed?.to;
    if (typed?.sides) q.sides = typed.sides(held);
    else q.words = !typed ? { label: "What you sign", text: "One moment." } : part ? { label: "What you sign", text: part.text } : { label: "What the site sent", text: text!.text };
  } else if (kind === "connect") {
    q.yes = "Connect";
    q.done = "Connected. This window closes.";
    q.asked = `Connect your wallet to ${host || "a site without a name"}?`;
    q.words = { label: "What it can do then", text: "See this address and what it has.\nAsk you to sign and to send. This window opens each time, and you decide.\n\nIt cannot move anything on its own. You end it in kura under Connected sites (c)." };
  } else if (isBatch) {
    q.asked = `Approve all ${steps.length} calls with one yes?`;
    q.words = { label: "Every call, in this order", text: steps.map((step, n) => [
      `${n + 1}. ${showInvisible(String(step.kind ?? "tx"))} to ${showInvisible(String(step.to ?? "(no to)"))}`,
      ...(step.value ? [`   ${sentAlong(undefined, step.value, coin) ?? "sends no coin"}`] : []),
      ...(step.data && step.data !== "0x" ? [`   data ${showInvisible(String(step.data))}`] : []),
    ].join("\n")).join("\n") || "There is no call in it." };
  } else {
    q.asked = kind === "switch_chain" ? `Let the site use ${chain?.name ?? `network ${chainId}`}?` : `Approve ${SEPARATE.test(kind) ? `"${kind}"` : kind}?`;
    q.words = { label: "What is asked for", text: json() };
  }
  // An agent does it, not he.
  if (q.agent) q.asked = q.asked.replace(/^(Send|Swap) /, (does) => `Let ${q.agent} ${does.toLowerCase()}`);
  return q;
}
