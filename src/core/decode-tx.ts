import { decodeFunctionData, encodeFunctionData, formatUnits, getTypesForEIP712Domain, isAddress, parseAbi, type Hex } from "viem";
import type { Address } from "./types.ts";
import { getKnownChain } from "./chains.ts";
import { getTokenMeta, getContractLabel, isPermit2, isUnlimited, isWrappedCoin, quoted, type TokenMeta } from "./token-meta.ts";
import { lookupSignature } from "./decode.ts";
import { shortName } from "./message.ts";
import { fmtAddr } from "../cli/format.ts";

export const COMMON_ABI = parseAbi([
  "function transfer(address to, uint256 amount)",
  "function transferFrom(address from, address to, uint256 amount)",
  "function approve(address spender, uint256 amount)",
  "function approve(address token, address spender, uint160 amount, uint48 expiration)",
  "function increaseAllowance(address spender, uint256 addedValue)",
  "function increaseApproval(address spender, uint256 addedValue)",
  "function setApprovalForAll(address operator, bool approved)",
  "function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)",
  "function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)",
  "function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable",
  "function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)",
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96)) payable returns (uint256)",
  "function exactInput((bytes path, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum)) payable returns (uint256)",
  "function deposit() payable",
  "function withdraw(uint256 wad)",
  "function multicall(bytes[] data) payable returns (bytes[])",
  "function execute(bytes commands, bytes[] inputs, uint256 deadline) payable",
  "function execute(bytes commands, bytes[] inputs) payable",
]);

export function encodeErc20Transfer(to: Address, amount: bigint): Hex {
  return encodeFunctionData({ abi: COMMON_ABI, functionName: "transfer", args: [to, amount] });
}

export type SemanticKind =
  | "native_send"
  | "approve"
  | "transfer"
  | "transferFrom"
  | "swap"
  | "permit"
  | "permit2"
  | "deposit"
  | "withdraw"
  | "execute"
  | "multicall"
  | "contract"
  | "unknown";

export interface TokenSummary {
  symbol: string;
  decimals: number;
  address?: Address;
  amount?: string;
  amountRaw?: string;
  usd?: number;
}

export interface SemanticTx {
  kind: SemanticKind;
  description: string;
  selector: Hex;
  fnSignature?: string;
  contract?: { address: Address; label?: string };
  token?: TokenSummary;
  spender?: { address: Address; label?: string };
  recipient?: { address: Address; label?: string };
  tokenIn?: TokenSummary;
  tokenOut?: TokenSummary;
  unlimited?: boolean;
  allows?: Allows;
  // How long a Permit2 allowance lasts, in words.
  until?: string;
}

// The end of a Permit2 allowance, in words. Undefined where none is named.
export function lasts(expiration: unknown): string | undefined {
  let s: number;
  try { s = Number(BigInt(expiration as string)); } catch { return undefined; }
  if (s === 0) return "only right now";
  if (s >= 1e11) return "with no end date";
  return `until ${new Date(s * 1000).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}`;
}

// What an approval or a permit lets its spender take; "transfer": whoever has
// the signature can send the tokens themselves.
export type Allows = "none" | "some" | "unlimited" | "unknown" | "transfer";

export interface DescribeInput {
  chainId: number;
  to: Address | null;
  data: Hex;
  value?: string;
  // Ask nobody but the chain itself for names.
  offline?: boolean;
}

// The chain's own coin that goes out with a call, in words. Undefined when none
// does, or when the description already is about that amount.
export function sentAlong(semantic: SemanticTx | undefined, value: unknown, symbol: string): string | undefined {
  let wei: bigint;
  try {
    wei = BigInt((value || 0) as string);
  } catch {
    return "sends an amount that cannot be read";
  }
  if (wei === 0n) return undefined;
  const named = [semantic?.token, semantic?.tokenIn].some((t) => t && !t.address && t.amountRaw === wei.toString());
  return named ? undefined : `sends ${trimNum(formatUnits(wei, 18))} ${symbol} with this call`;
}

const UNKNOWN = "an unknown token";

// An amount in words. How many decimals a token has is looked up; when that
// fails, the bare number is said, never a guess that could be far too small.
function amountOf(amount: bigint, meta: TokenMeta | null): string {
  return meta?.decimals !== undefined ? `${written(amount, meta.decimals)} ${meta.symbol ?? UNKNOWN}` : `${written(amount, 0)} base units of ${meta?.symbol ?? UNKNOWN}`;
}

// Numbers nobody can count the digits of are said by their size.
function written(amount: bigint, decimals: number): string {
  const text = trimNum(formatUnits(amount, decimals));
  const whole = text.split(".")[0]!;
  return whole.length > 24 ? `about ${whole[0]}.${whole.slice(1, 4)}e${whole.length - 1}` : text;
}

function allowed(amount: bigint, meta: TokenMeta | null): Allows {
  if (isUnlimited(amount, meta?.decimals)) return "unlimited";
  // A token without decimals may be an NFT: then zero is the first one, and a
  // huge number just another.
  if (meta?.decimals === undefined) return amount >= 2n ** 127n ? "unknown" : "some";
  return amount === 0n ? "none" : "some";
}

// approve and transferFrom take the number of an NFT where they take the amount
// of other tokens.
function amountOrId(amount: bigint, meta: TokenMeta | null): string {
  if (meta?.decimals !== undefined) return amountOf(amount, meta);
  const id = amount.toString();
  return `${written(amount, 0)} base units, or NFT #${id.length > 12 ? `${id.slice(0, 6)}...${id.slice(-4)}` : id}, of ${meta?.symbol ?? UNKNOWN}`;
}

function summary(address: Address, amount: bigint, meta: TokenMeta | null): TokenSummary {
  return {
    symbol: meta?.symbol ?? "",
    decimals: meta?.decimals ?? 0,
    address,
    amount: meta?.decimals !== undefined ? written(amount, meta.decimals) : `${written(amount, 0)} base units`,
    amountRaw: amount.toString(),
  };
}

export async function describeTx(input: DescribeInput): Promise<SemanticTx> {
  const data = (input.data ?? "0x") as Hex;
  const selector = (data.length >= 10 ? data.slice(0, 10) : "0x") as Hex;
  const valueWei = BigInt(input.value ?? "0");

  // Pure native send: no calldata, value > 0, recipient is an address.
  if ((data === "0x" || data.length < 10) && valueWei > 0n && input.to) {
    const chain = getKnownChain(input.chainId);
    const symbol = chain?.symbol ?? "ETH";
    const amount = formatUnits(valueWei, 18);
    return {
      kind: "native_send",
      description: `Send ${trimNum(amount)} ${symbol} to ${fmtAddr(input.to, 4)}`,
      selector,
      recipient: { address: input.to },
      token: { symbol, decimals: 18, amount: trimNum(amount), amountRaw: valueWei.toString() },
    };
  }

  if (data === "0x" || data.length < 10 || !input.to) {
    return {
      kind: "contract",
      description: input.to ? `Call ${fmtAddr(input.to, 4)}` : "Deploy contract",
      selector,
      contract: input.to ? { address: input.to } : undefined,
    };
  }

  const contractLabel = getContractLabel(input.chainId, input.to) ?? undefined;
  const contract = { address: input.to, label: contractLabel };

  let decoded: ReturnType<typeof decodeFunctionData> | null = null;
  try {
    decoded = decodeFunctionData({ abi: COMMON_ABI, data });
  } catch {
    decoded = null;
  }

  if (decoded) {
    const sem = await fromDecoded(input, decoded, contract, selector);
    if (sem) return sem;
  }

  // Unknown selector: try external sig lookup
  const found = input.offline ? null : await lookupSignature(selector).catch(() => null);
  const fnSignature = found ? shortName(found, 200) : undefined;
  return {
    kind: "contract",
    description: contractLabel
      ? `Call ${fnSignature ? extractFnName(fnSignature) : selector} on ${contractLabel}`
      : `Call ${fnSignature ? extractFnName(fnSignature) : selector} on ${fmtAddr(input.to, 4)}`,
    selector,
    fnSignature,
    contract,
  };
}

async function fromDecoded(
  input: DescribeInput,
  decoded: { functionName: string; args: readonly unknown[] | undefined },
  contract: { address: Address; label?: string },
  selector: Hex,
): Promise<SemanticTx | null> {
  const fn = decoded.functionName;
  const args = (decoded.args ?? []) as unknown[];

  if (fn === "approve" && args.length === 2) {
    const spender = args[0] as Address;
    const amount = args[1] as bigint;
    const meta = await getTokenMeta(input.chainId, input.to!);
    const allows = allowed(amount, meta), unlimited = allows === "unlimited";
    const spenderLabel = getContractLabel(input.chainId, spender) ?? undefined;
    return {
      kind: "approve",
      description: `Approve ${unlimited ? `unlimited ${meta?.symbol ?? UNKNOWN}` : amountOrId(amount, meta)} to ${spenderLabel ?? fmtAddr(spender, 4)}`,
      selector,
      fnSignature: "approve(address,uint256)",
      contract,
      token: summary(input.to!, amount, meta),
      spender: { address: spender, label: spenderLabel },
      unlimited,
      allows,
    };
  }

  if ((fn === "increaseAllowance" || fn === "increaseApproval") && args.length === 2) {
    const [spender, amount] = args as [Address, bigint];
    const meta = await getTokenMeta(input.chainId, input.to!);
    const allows = allowed(amount, meta), unlimited = allows === "unlimited";
    const label = getContractLabel(input.chainId, spender) ?? undefined;
    return {
      kind: "approve",
      description: `Approve ${unlimited ? `unlimited ${meta?.symbol ?? UNKNOWN}` : `${amountOf(amount, meta)} more`} to ${label ?? fmtAddr(spender, 4)}`,
      selector,
      fnSignature: `${fn}(address,uint256)`,
      contract,
      token: summary(input.to!, amount, meta),
      spender: { address: spender, label },
      unlimited,
      allows,
    };
  }

  // Permit2's own approve names the token.
  if (fn === "approve" && args.length === 4 && isPermit2(input.to!)) {
    const [token, spender, amount, expiration] = args as [Address, Address, bigint, number];
    const meta = await getTokenMeta(input.chainId, token);
    const allows = allowed(amount, meta), unlimited = allows === "unlimited";
    const label = getContractLabel(input.chainId, spender) ?? undefined;
    return {
      kind: "approve",
      description: `Permit2: let ${label ?? fmtAddr(spender, 4)} spend ${unlimited ? `unlimited ${meta?.symbol ?? UNKNOWN}` : amountOf(amount, meta)}`,
      selector,
      fnSignature: "approve(address,address,uint160,uint48)",
      contract,
      token: summary(token, amount, meta),
      spender: { address: spender, label },
      unlimited,
      allows,
      until: lasts(expiration),
    };
  }

  if (fn === "setApprovalForAll" && args.length === 2) {
    const [operator, on] = args as [Address, boolean];
    const meta = await getTokenMeta(input.chainId, input.to!);
    const label = getContractLabel(input.chainId, operator) ?? undefined;
    const who = label ?? fmtAddr(operator, 4), nfts = meta?.symbol ?? fmtAddr(input.to!, 4);
    return {
      kind: "approve",
      description: on ? `Let ${who} take every NFT of ${nfts}` : `No longer let ${who} take the NFTs of ${nfts}`,
      selector,
      fnSignature: "setApprovalForAll(address,bool)",
      contract,
      token: { symbol: meta?.symbol ?? "", decimals: 0, address: input.to!, amount: on ? "every NFT" : "none" },
      spender: { address: operator, label },
      allows: on ? "unlimited" : "none",
    };
  }

  if (fn === "transfer" && args.length === 2) {
    const to = args[0] as Address;
    const amount = args[1] as bigint;
    const meta = await getTokenMeta(input.chainId, input.to!);
    return {
      kind: "transfer",
      description: `Transfer ${amountOf(amount, meta)} to ${fmtAddr(to, 4)}`,
      selector,
      fnSignature: "transfer(address,uint256)",
      contract,
      token: summary(input.to!, amount, meta),
      recipient: { address: to },
    };
  }

  if (fn === "transferFrom" && args.length === 3) {
    const from = args[0] as Address;
    const to = args[1] as Address;
    const amount = args[2] as bigint;
    const meta = await getTokenMeta(input.chainId, input.to!);
    return {
      kind: "transferFrom",
      description: `Transfer ${amountOrId(amount, meta)} from ${fmtAddr(from, 4)} to ${fmtAddr(to, 4)}`,
      selector,
      fnSignature: "transferFrom(address,address,uint256)",
      contract,
      token: summary(input.to!, amount, meta),
      recipient: { address: to },
    };
  }

  if ((fn === "swapExactTokensForTokens" || fn === "swapExactTokensForETH") && args.length === 5) {
    const amountIn = args[0] as bigint;
    const amountOutMin = args[1] as bigint;
    const path = args[2] as Address[];
    if (path.length >= 2) {
      const inAddr = path[0]!;
      const outAddr = path[path.length - 1]!;
      const [inMeta, outMeta] = await Promise.all([
        getTokenMeta(input.chainId, inAddr),
        getTokenMeta(input.chainId, outAddr),
      ]);
      return {
        kind: "swap",
        description: `Swap ${amountOf(amountIn, inMeta)} for at least ${amountOf(amountOutMin, outMeta)}`,
        selector,
        fnSignature: `${fn}(uint256,uint256,address[],address,uint256)`,
        contract,
        tokenIn: summary(inAddr, amountIn, inMeta),
        tokenOut: summary(outAddr, amountOutMin, outMeta),
      };
    }
  }

  if (fn === "swapExactETHForTokens" && args.length === 4) {
    const amountOutMin = args[0] as bigint;
    const path = args[1] as Address[];
    const valueWei = BigInt(input.value ?? "0");
    if (path.length >= 2) {
      const outAddr = path[path.length - 1]!;
      const outMeta = await getTokenMeta(input.chainId, outAddr);
      const chain = getKnownChain(input.chainId);
      const inSym = chain?.symbol ?? "ETH";
      const inAmt = trimNum(formatUnits(valueWei, 18));
      return {
        kind: "swap",
        description: `Swap ${inAmt} ${inSym} for at least ${amountOf(amountOutMin, outMeta)}`,
        selector,
        fnSignature: "swapExactETHForTokens(uint256,address[],address,uint256)",
        contract,
        tokenIn: { symbol: inSym, decimals: 18, amount: inAmt, amountRaw: valueWei.toString() },
        tokenOut: summary(outAddr, amountOutMin, outMeta),
      };
    }
  }

  if (fn === "exactInputSingle" && args.length === 1) {
    const p = args[0] as { tokenIn: Address; tokenOut: Address; amountIn: bigint; amountOutMinimum: bigint };
    const [inMeta, outMeta] = await Promise.all([
      getTokenMeta(input.chainId, p.tokenIn),
      getTokenMeta(input.chainId, p.tokenOut),
    ]);
    return {
      kind: "swap",
      description: `Swap ${amountOf(p.amountIn, inMeta)} for at least ${amountOf(p.amountOutMinimum, outMeta)}`,
      selector,
      fnSignature: "exactInputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160))",
      contract,
      tokenIn: summary(p.tokenIn, p.amountIn, inMeta),
      tokenOut: summary(p.tokenOut, p.amountOutMinimum, outMeta),
    };
  }

  if (fn === "deposit") {
    // Any contract can have a function of that name.
    if (!isWrappedCoin(input.chainId, input.to!)) {
      return { kind: "contract", description: `Call deposit on ${contract.label ?? fmtAddr(input.to!, 4)}`, selector, fnSignature: "deposit()", contract };
    }
    const valueWei = BigInt(input.value ?? "0");
    const chain = getKnownChain(input.chainId);
    const symbol = chain?.symbol ?? "ETH";
    const amount = trimNum(formatUnits(valueWei, 18));
    return {
      kind: "deposit",
      description: `Wrap ${amount} ${symbol} to W${symbol}${contract.label ? ` (${contract.label})` : ""}`,
      selector,
      fnSignature: "deposit()",
      contract,
      token: { symbol, decimals: 18, amount, amountRaw: valueWei.toString() },
    };
  }

  if (fn === "withdraw" && args.length === 1) {
    if (!isWrappedCoin(input.chainId, input.to!)) {
      return { kind: "contract", description: `Call withdraw on ${contract.label ?? fmtAddr(input.to!, 4)}`, selector, fnSignature: "withdraw(uint256)", contract };
    }
    const amount = args[0] as bigint;
    const meta = await getTokenMeta(input.chainId, input.to!);
    return {
      kind: "withdraw",
      description: `Unwrap ${amountOf(amount, meta)}`,
      selector,
      fnSignature: "withdraw(uint256)",
      contract,
      token: summary(input.to!, amount, meta),
    };
  }

  if (fn === "permit") {
    const owner = args[0] as Address;
    const spender = args[1] as Address;
    const value = args[2] as bigint;
    const meta = await getTokenMeta(input.chainId, input.to!);
    const spenderLabel = getContractLabel(input.chainId, spender) ?? undefined;
    return {
      kind: "permit",
      description: `Permit ${allowed(value, meta) === "unlimited" ? `unlimited ${meta?.symbol ?? UNKNOWN}` : amountOf(value, meta)} for ${spenderLabel ?? fmtAddr(spender, 4)}`,
      selector,
      fnSignature: "permit(address,address,uint256,uint256,uint8,bytes32,bytes32)",
      contract,
      token: summary(input.to!, value, meta),
      spender: { address: spender, label: spenderLabel },
      recipient: { address: owner },
      unlimited: allowed(value, meta) === "unlimited",
      allows: allowed(value, meta),
    };
  }

  if (fn === "execute" || fn === "multicall") {
    // Universal Router's `execute(commands, inputs)` is the canonical Uniswap
    // swap entry point — surface that intent in the description rather than
    // the literal function name. multicall on a swap router is the same idea.
    const isRouter = (contract.label ?? "").toLowerCase().includes("router");
    const verb = isRouter ? "Swap" : capitalize(fn);
    const preposition = isRouter ? "via" : "on";
    return {
      kind: fn,
      description: contract.label
        ? `${verb} ${preposition} ${contract.label}`
        : `${capitalize(fn)} on ${fmtAddr(input.to!, 4)}`,
      selector,
      fnSignature: `${fn}(...)`,
      contract,
    };
  }

  return null;
}

export interface SemanticTypedData {
  kind: "permit2" | "permit" | "transfer" | "generic";
  description: string;
  allows?: Allows;
  spender?: Address;
  domain?: string;
  details?: Record<string, unknown>;
}

interface TypedData {
  types?: Record<string, unknown>;
  domain?: Record<string, unknown>;
  primaryType?: string;
  message?: Record<string, unknown>;
}

type Fields = Map<string, string>;
function fieldsOf(types: Record<string, unknown>, type: string, known: Map<string, Fields>): Fields {
  let fields = known.get(type);
  if (!fields) {
    const list = Array.isArray(types[type]) ? (types[type] as ({ name?: unknown; type?: unknown } | null)[]) : [];
    known.set(type, (fields = new Map(list.map((f) => [String(f?.name), String(f?.type)]))));
  }
  return fields;
}

// The fields of a struct that its type lists. Only those go into an EIP-712
// signature; whatever else the data holds is not signed. Types and data come
// from the page: only what the data holds is looked at, and no deeper than a
// description reads.
const DEEPEST = 3;
function signedFields(types: Record<string, unknown>, type: string, value: unknown, depth = 0, known = new Map<string, Fields>(), deepest = DEEPEST): Record<string, unknown> {
  if (!value || typeof value !== "object") return {};
  const fields = fieldsOf(types, type, known);
  return Object.fromEntries(Object.entries(value).filter(([name]) => fields.has(name)).map(([name, v]) => {
    const inner = fields.get(name)!.replace(/\[.*$/, "");
    if (!v || typeof v !== "object" || !Array.isArray(types[inner]) || depth === deepest) return [name, v];
    const signed = (x: unknown): unknown => (Array.isArray(x) ? x.map(signed) : signedFields(types, inner, x, depth + 1, known, deepest));
    return [name, signed(v)];
  }));
}

// Why typed data is not shown to anyone, let alone signed: a value that is not
// what its type says. The signature would be about something else than what is
// read (a name given as a list of bytes signs like the name itself).
const LARGEST = 512 * 1024;
export function typedDataProblem(json: unknown): string | undefined {
  try {
    const text = typeof json === "string" ? json : JSON.stringify(json);
    if (typeof text !== "string" || text.length > LARGEST) return "typed data is missing or too large";
    const obj = JSON.parse(text) as TypedData | null;
    if (!obj || typeof obj !== "object" || !obj.types || typeof obj.types !== "object") return "typed data cannot be read";
    const types = { EIP712Domain: getTypesForEIP712Domain({ domain: obj.domain }), ...obj.types } as Record<string, unknown>;
    const known = new Map<string, Fields>();
    const wrong = (type: string, value: unknown): boolean => {
      if (value === undefined || value === null) return false;
      const list = /^(.*)\[\d*\]$/.exec(type);
      if (list) return !Array.isArray(value) || value.some((v) => wrong(list[1]!, v));
      if (Array.isArray(types[type])) {
        if (typeof value !== "object" || Array.isArray(value)) return true;
        const fields = fieldsOf(types, type, known);
        return Object.entries(value).some(([name, v]) => fields.has(name) && wrong(fields.get(name)!, v));
      }
      if (type === "bool") return typeof value !== "boolean";
      if (type === "address") return typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value);
      if (/^u?int\d*$/.test(type)) return typeof value !== "string" && typeof value !== "number";
      // Some sites put a number where a text belongs; it is signed, and shown, as one.
      return typeof value !== "string" && !(type === "string" && typeof value === "number");
    };
    const domain = obj.domain ?? {};
    // Without a domain type of its own, viem leaves out what it cannot use.
    if (["name", "version"].some((k) => typeof (domain[k] ?? "") === "object")) return "typed data does not fit its types";
    return wrong("EIP712Domain", domain) || wrong(String(obj.primaryType), obj.message) ? "typed data does not fit its types" : undefined;
  } catch {
    return "typed data cannot be read";
  }
}

// Everything a signature of typed data is about, and nothing else, for somebody who
// reads it. The types as EIP-712 writes them, first that of the message. `more`: the
// message or the domain hold something that is not signed.
export interface SignedData { primaryType: string; message: Record<string, unknown>; domain: Record<string, unknown>; types: string[]; more: boolean }
export function signedData(json: unknown): SignedData | undefined {
  const obj = (typeof json === "string" ? safeJson(json) : json) as TypedData | null;
  if (!obj?.types) return undefined;
  const primaryType = String(obj.primaryType), known = new Map<string, Fields>();
  const all = { EIP712Domain: getTypesForEIP712Domain({ domain: obj.domain }), ...obj.types } as Record<string, unknown>;
  const message = signedFields(all, primaryType, obj.message, 0, known, Infinity), domain = signedFields(all, "EIP712Domain", obj.domain, 0, known, Infinity);
  // Of the types only those the message is made of are signed.
  const names = new Set([primaryType]);
  for (const name of names) for (const type of fieldsOf(all, name, known).values()) if (Array.isArray(all[type.replace(/\[.*$/, "")])) names.add(type.replace(/\[.*$/, ""));
  const types = [...names].map((name) => `${name}(${[...fieldsOf(all, name, known)].map(([field, type]) => `${type} ${field}`).join(", ")})`);
  return { primaryType, message, domain, types, more: JSON.stringify([message, domain]) !== JSON.stringify([obj.message ?? {}, obj.domain ?? {}]) };
}

function signedDomain(data: TypedData): Record<string, unknown> {
  // Without a domain type of its own the data gets the one viem derives.
  return signedFields({ EIP712Domain: getTypesForEIP712Domain({ domain: data.domain }), ...data.types }, "EIP712Domain", data.domain);
}

// The chain an EIP-712 signature is bound to: the domain's chainId, and only
// when the domain type has that field. Undefined means the signature names no
// chain and holds on any of them.
export function typedDataChainId(json: unknown): number | undefined {
  const obj = (typeof json === "string" ? safeJson(json) : json) as TypedData | null;
  const domain = obj ? signedDomain(obj) : {};
  return "chainId" in domain ? Number(domain.chainId) : undefined;
}

// The contract it is for, when that is part of what is signed.
export function typedDataContract(json: unknown): Address | undefined {
  const obj = (typeof json === "string" ? safeJson(json) : json) as TypedData | null;
  const contract = obj ? signedDomain(obj).verifyingContract : undefined;
  return typeof contract === "string" && isAddress(contract, { strict: false }) ? (contract as Address) : undefined;
}

// How much a permit allows. Undefined when the signature does not say, which is
// not the same as zero.
function permitAmount(raw: unknown): bigint | undefined {
  if (typeof raw !== "string" && typeof raw !== "number") return undefined;
  try {
    return BigInt(raw);
  } catch {
    return undefined;
  }
}
// The same in words, with the token.
function permitted(raw: unknown, meta: TokenMeta | null, token: string): string {
  const amount = permitAmount(raw);
  if (amount === undefined) return `an unknown amount of ${token}`;
  if (isUnlimited(amount, meta?.decimals)) return `unlimited ${token}`;
  return meta?.decimals !== undefined ? `${written(amount, meta.decimals)} ${token}` : `${written(amount, 0)} base units of ${token}`;
}
function most(all: Allows[]): Allows {
  return (["unknown", "unlimited", "some"] as const).find((a) => all.includes(a)) ?? "none";
}

// `fallbackChainId` only helps to look up a token when the data names no chain.
export async function describeTypedData(json: unknown, fallbackChainId?: number): Promise<SemanticTypedData> {
  const obj = (typeof json === "string" ? safeJson(json) : json) as TypedData | null;
  if (!obj) return { kind: "generic", description: "Sign typed data" };
  const domain = signedDomain(obj);
  const domainName = shortName(String(domain.name ?? "typed data"));
  const primary = obj.primaryType;
  const message = signedFields(obj.types ?? {}, String(primary), obj.message);
  const cid = typedDataChainId(obj) ?? fallbackChainId;
  const address = (v: unknown) => (typeof v === "string" ? (v as Address) : undefined);
  const contract = address(domain.verifyingContract);
  const nameOf = (a: Address | undefined) => (a ? ((cid && getContractLabel(cid, a)) || fmtAddr(a, 4)) : "nobody named");
  const metaOf = async (token: Address | undefined) => (token && cid ? getTokenMeta(cid, token) : null);
  const spender = address(message.spender);

  // Permit2: an allowance (details), or tokens the spender takes with this very
  // signature (permitted). One token or a list of them. The spender comes first:
  // the names of the tokens are their own.
  const permit2 = (contract && isPermit2(contract)) || domainName === "Permit2";
  if (permit2 && /^Permit(Single|Batch|(Batch)?(Witness)?TransferFrom)$/.test(String(primary))) {
    const takes = String(primary).endsWith("TransferFrom");
    const held = takes ? message.permitted : message.details;
    const items = ((Array.isArray(held) ? held : [held ?? {}]) as Array<{ token?: Address; amount?: string } | null>).map((i) => i ?? {});
    const first = await Promise.all(items.slice(0, 3).map(async ({ token, amount }) => {
      const meta = await metaOf(address(token));
      const raw = permitAmount(amount);
      return { words: permitted(amount, meta, meta?.symbol ?? UNKNOWN), allows: raw === undefined ? "unknown" as const : allowed(raw, meta) };
    }));
    const rest = items.slice(3).map(({ amount }) => { const raw = permitAmount(amount); return raw === undefined ? "unknown" as const : allowed(raw, null); });
    const allows = most([...first.map((f) => f.allows), ...rest]);
    const tokens = (first.map((f) => f.words).join(", ") || "nothing") + (rest.length ? ` and ${rest.length} more` : "");
    return {
      kind: "permit2",
      description: `Permit2: let ${nameOf(spender)} ${takes ? "take" : "spend"} ${tokens}${allows === "unknown" || rest.length ? ", read the raw data" : ""}`,
      allows,
      spender,
      domain: domainName,
      details: { spender, tokens: items },
    };
  }

  // EIP-2612 Permit (per-token), and DAI's own, which has `allowed` instead of
  // an amount: everything or nothing.
  if (primary === "Permit" && spender) {
    const meta = await metaOf(contract);
    const symbol = meta?.symbol ?? quoted(domainName);
    const raw = permitAmount(message.value);
    const revokes = message.allowed === false && !("value" in message);
    const allows: Allows = revokes ? "none" : message.allowed === true ? "unlimited" : raw === undefined ? "unknown" : allowed(raw, meta);
    const amount = allows === "unlimited" ? "unlimited" : raw === undefined ? "an unknown amount" : meta?.decimals !== undefined ? written(raw, meta.decimals) : `${written(raw, 0)} base units`;
    return {
      kind: "permit",
      description: revokes
        ? `${symbol} permit: revoke the allowance of ${nameOf(spender)}`
        : `${symbol} permit: approve ${amount} to ${nameOf(spender)}${allows === "unknown" ? ", read the raw data" : ""}`,
      allows,
      spender,
      domain: domainName,
      details: { token: contract, spender, value: message.value, allowed: message.allowed },
    };
  }

  // EIP-3009: the signature itself sends the tokens.
  if (primary === "TransferWithAuthorization" || primary === "ReceiveWithAuthorization") {
    const meta = await metaOf(contract);
    const to = address(message.to);
    return {
      kind: "transfer",
      description: `Send ${permitted(message.value, meta, meta?.symbol ?? quoted(domainName))} to ${nameOf(to)}`,
      allows: permitAmount(message.value) === undefined ? "unknown" : "transfer",
      domain: domainName,
      details: { token: contract, to, value: message.value },
    };
  }

  return {
    kind: "generic",
    description: `Sign ${quoted(domainName)}${primary ? ` (${shortName(String(primary))})` : ""}`,
    domain: domainName,
  };
}

function safeJson(s: string): unknown {
  try { return JSON.parse(s); } catch { return null; }
}

function trimNum(s: string): string {
  if (!s.includes(".")) return s;
  return s.replace(/\.?0+$/, "");
}

function extractFnName(sig: string): string {
  const i = sig.indexOf("(");
  return i > 0 ? sig.slice(0, i) : sig;
}

function capitalize(s: string): string {
  return s.length === 0 ? s : s[0]!.toUpperCase() + s.slice(1);
}
