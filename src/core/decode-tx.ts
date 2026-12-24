import { decodeFunctionData, encodeFunctionData, formatUnits, getTypesForEIP712Domain, parseAbi, type Hex } from "viem";
import type { Address } from "./types.ts";
import { getKnownChain } from "./chains.ts";
import { getTokenMeta, getContractLabel, isMaxApproval, type TokenMeta } from "./token-meta.ts";
import { lookupSignature } from "./decode.ts";
import { shortName } from "./message.ts";
import { fmtAddr } from "../cli/format.ts";

export const COMMON_ABI = parseAbi([
  "function transfer(address to, uint256 amount)",
  "function transferFrom(address from, address to, uint256 amount)",
  "function approve(address spender, uint256 amount)",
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
}

export interface DescribeInput {
  chainId: number;
  to: Address | null;
  data: Hex;
  value?: string;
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
  return meta ? `${trimNum(formatUnits(amount, meta.decimals))} ${meta.symbol}` : `${amount} base units of ${UNKNOWN}`;
}

function summary(address: Address, amount: bigint, meta: TokenMeta | null): TokenSummary {
  return {
    symbol: meta?.symbol ?? "?",
    decimals: meta?.decimals ?? 0,
    address,
    amount: isMaxApproval(amount) ? "unlimited" : meta ? trimNum(formatUnits(amount, meta.decimals)) : amount.toString(),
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
  const found = await lookupSignature(selector).catch(() => null);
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
    const unlimited = isMaxApproval(amount);
    const spenderLabel = getContractLabel(input.chainId, spender) ?? undefined;
    return {
      kind: "approve",
      description: `Approve ${unlimited ? `unlimited ${meta?.symbol ?? UNKNOWN}` : amountOf(amount, meta)} to ${spenderLabel ?? fmtAddr(spender, 4)}`,
      selector,
      fnSignature: "approve(address,uint256)",
      contract,
      token: summary(input.to!, amount, meta),
      spender: { address: spender, label: spenderLabel },
      unlimited,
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
      description: `Transfer ${amountOf(amount, meta)} from ${fmtAddr(from, 4)} to ${fmtAddr(to, 4)}`,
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
      description: `Permit ${isMaxApproval(value) ? `unlimited ${meta?.symbol ?? UNKNOWN}` : amountOf(value, meta)} for ${spenderLabel ?? fmtAddr(spender, 4)}`,
      selector,
      fnSignature: "permit(address,address,uint256,uint256,uint8,bytes32,bytes32)",
      contract,
      token: summary(input.to!, value, meta),
      spender: { address: spender, label: spenderLabel },
      recipient: { address: owner },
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
  kind: "permit2" | "permit" | "generic";
  description: string;
  domain?: string;
  details?: Record<string, unknown>;
}

interface TypedData {
  types?: Record<string, unknown>;
  domain?: Record<string, unknown>;
  primaryType?: string;
  message?: Record<string, unknown>;
}

// The fields of a struct that its type lists. Only those go into an EIP-712
// signature; whatever else the data holds is not signed.
function signedFields(types: Record<string, unknown>, type: string, value: unknown): Record<string, unknown> {
  const fields = Array.isArray(types[type]) ? (types[type] as { name: string; type: string }[]) : [];
  const from = (value ?? {}) as Record<string, unknown>;
  return Object.fromEntries(fields.map(({ name, type: fieldType }) => {
    const inner = String(fieldType).replace(/\[.*$/, "");
    const v = from[name];
    if (!types[inner]) return [name, v];
    return [name, Array.isArray(v) ? v.map((x) => signedFields(types, inner, x)) : signedFields(types, inner, v)];
  }));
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

// How much a permit allows. Undefined when the signature does not say, which is
// not the same as zero.
function permitAmount(raw: unknown, meta: TokenMeta | null): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  try {
    const amount = BigInt(raw as string);
    if (isMaxApproval(amount)) return "unlimited";
    return meta ? trimNum(formatUnits(amount, meta.decimals)) : `${amount} base units`;
  } catch {
    return undefined;
  }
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

  // Permit2 PermitSingle
  if (domainName === "Permit2" && primary === "PermitSingle") {
    const det = (message.details as { token?: string; amount?: string; expiration?: string | number; nonce?: string | number }) ?? {};
    const spenderAddr = (message.spender as Address | undefined) ?? undefined;
    const tokenAddr = det.token as Address | undefined;
    const meta = tokenAddr && cid ? await getTokenMeta(cid, tokenAddr) : null;
    const symbol = meta?.symbol ?? UNKNOWN;
    const amount = permitAmount(det.amount, meta);
    const spenderLabel = (spenderAddr && cid) ? (getContractLabel(cid, spenderAddr) ?? undefined) : undefined;
    return {
      kind: "permit2",
      description: `Permit2: approve ${amount ?? "an unknown amount of"} ${amount?.endsWith(" units") ? "of " : ""}${symbol} to ${spenderLabel ?? (spenderAddr ? fmtAddr(spenderAddr, 4) : "?")}${amount ? "" : ", read the raw data"}`,
      domain: domainName,
      details: { token: tokenAddr, spender: spenderAddr, amount: det.amount, expiration: det.expiration, nonce: det.nonce },
    };
  }

  // Permit2 PermitBatch
  if (domainName === "Permit2" && primary === "PermitBatch") {
    const details = (message.details as Array<{ token?: string; amount?: string }>) ?? [];
    return {
      kind: "permit2",
      description: `Permit2 batch: ${details.length} token approvals`,
      domain: domainName,
      details: { count: details.length },
    };
  }

  // EIP-2612 Permit (per-token), and DAI's own, which has `allowed` instead of
  // an amount: everything or nothing.
  if (primary === "Permit" && message.spender) {
    const tokenAddr = domain.verifyingContract as Address | undefined;
    const meta = tokenAddr && cid ? await getTokenMeta(cid, tokenAddr) : null;
    const symbol = meta?.symbol ?? domainName;
    const amount = message.allowed === true ? "unlimited" : permitAmount(message.value, meta);
    const revokes = message.allowed === false && !("value" in message);
    const spenderAddr = message.spender as Address;
    const spender = (cid && getContractLabel(cid, spenderAddr)) || fmtAddr(spenderAddr, 4);
    return {
      kind: "permit",
      description: revokes
        ? `${symbol} permit: revoke the allowance of ${spender}`
        : `${symbol} permit: approve ${amount ?? "an unknown amount"} to ${spender}${amount ? "" : ", read the raw data"}`,
      domain: domainName,
      details: { token: tokenAddr, spender: spenderAddr, value: message.value, allowed: message.allowed },
    };
  }

  return {
    kind: "generic",
    description: `Sign ${domainName}${primary ? ` (${shortName(String(primary))})` : ""}`,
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
