import { createWalletClient, formatUnits, http, type Hex, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getKnownChain } from "./chains.ts";
import { resolveChainRpcUrl } from "./providers.ts";
import { readWalletKey } from "./keychain.ts";
import { logAudit } from "./audit-log.ts";
import { describeTypedData, typedDataChainId } from "./decode-tx.ts";
import { messageBytes, shortName } from "./message.ts";
import { quoted } from "./token-meta.ts";

function fmtValueFor(reason: string, valueWei: string | undefined, symbol: string): string {
  if (!valueWei || valueWei === "0") return reason;
  try {
    const eth = formatUnits(BigInt(valueWei), 18);
    // Trim trailing zeros so "0.10000000000000000" → "0.1".
    const clean = eth.includes(".") ? eth.replace(/0+$/, "").replace(/\.$/, "") : eth;
    return `${reason} ${clean} ${symbol}`;
  } catch {
    return reason;
  }
}

// The request a signature is made for. `signal` fires when the request is taken
// back, which also closes Touch ID. `claim` is asked right before the signature
// and says no when the request is gone or no longer belongs to its wallet.
export interface SignGuard {
  signal: AbortSignal;
  claim: () => Promise<boolean>;
}

async function claimOrThrow(guard: SignGuard): Promise<void> {
  if (!(await guard.claim())) throw new Error("request withdrawn before it was signed");
}

export interface SignSendInput {
  walletName: string;
  chainId: number;
  to: Address | null;
  data?: Hex;
  value?: string;
  gas?: string;
  maxFeePerGas?: string;
  maxPriorityFeePerGas?: string;
  nonce?: number;
  description?: string;
  recipient?: Address;
}

export async function signAndSend(input: SignSendInput, guard: SignGuard): Promise<{ txHash: Hex }> {
  const chain = getKnownChain(input.chainId);
  if (!chain) throw new Error(`unknown chain ${input.chainId}`);
  // LAContext renders this after "kura-signer is trying to <reason>" — keep
  // it as a clean verb phrase without redundant "kura:" prefix.
  const action = input.description ?? fmtValueFor(`Send`, input.value, chain.symbol);
  const reason = `${action} (${chain.name}, ${input.walletName})`;
  const key = await readWalletKey(input.walletName, reason, guard.signal);
  if (!key) throw new Error("the key of this wallet is not in the keychain");
  const normalized = (key.startsWith("0x") ? key : "0x" + key) as Hex;
  const account = privateKeyToAccount(normalized);
  const url = await resolveChainRpcUrl(chain);
  const walletClient = createWalletClient({
    // viem looks up nonce, gas and fees before it signs, which can take seconds.
    // Claiming inside signTransaction keeps the request stoppable until then.
    account: {
      ...account,
      signTransaction: async (tx, options) => {
        await claimOrThrow(guard);
        return account.signTransaction(tx, options);
      },
    },
    chain: { id: chain.id, name: chain.name, nativeCurrency: { name: chain.symbol, symbol: chain.symbol, decimals: 18 }, rpcUrls: { default: { http: [url] } } },
    // Cap Alchemy hangs at 5s + 2 retries, same as the read client in rpc.ts.
    // Without this a sticky DNS or idle-closed connection on the write path
    // blocks the popup signer indefinitely.
    transport: http(url, { timeout: 5_000, retryCount: 2, retryDelay: 200 }),
  });
  const txHash = await walletClient.sendTransaction({
    to: input.to ?? undefined,
    data: input.data ?? "0x",
    value: input.value ? BigInt(input.value) : 0n,
    gas: input.gas ? BigInt(input.gas) : undefined,
    maxFeePerGas: input.maxFeePerGas ? BigInt(input.maxFeePerGas) : undefined,
    maxPriorityFeePerGas: input.maxPriorityFeePerGas ? BigInt(input.maxPriorityFeePerGas) : undefined,
    nonce: input.nonce,
  } as never);
  await logAudit("tx_signed", {
    chainId: input.chainId,
    walletName: input.walletName,
    txHash,
    to: input.to,
    recipient: input.recipient,
  });
  return { txHash };
}

export async function signPersonalMessage(walletName: string, message: string, guard: SignGuard): Promise<{ signature: Hex }> {
  const key = await readWalletKey(walletName, `Sign message (${walletName})`, guard.signal);
  if (!key) throw new Error("the key of this wallet is not in the keychain");
  const normalized = (key.startsWith("0x") ? key : "0x" + key) as Hex;
  const account = privateKeyToAccount(normalized);
  await claimOrThrow(guard);
  // viem signMessage handles personal_sign EIP-191 framing automatically. It
  // gets the bytes, not a string: a hash is not text and would not survive one.
  const signature = await account.signMessage({ message: { raw: messageBytes(message) } });
  await logAudit("message_signed", { walletName, kind: "personal_sign" });
  return { signature };
}

export async function signTypedDataV4(walletName: string, json: string, requestChainId: number, guard: SignGuard): Promise<{ signature: Hex }> {
  const parsed = JSON.parse(json);
  const chainId = typedDataChainId(parsed);
  const chain = chainId ? getKnownChain(chainId) : undefined;
  const semantic = await describeTypedData(parsed, requestChainId).catch(() => null);
  const verb = semantic?.description ?? `Sign ${quoted(shortName(String(parsed?.domain?.name ?? "typed data")))}`;
  // Capitalize first letter so it reads naturally after "is trying to".
  const action = verb.length > 0 ? verb[0]!.toUpperCase() + verb.slice(1) : verb;
  const ctx = chain ? `(${chain.name}, ${walletName})` : `(${walletName})`;
  const reason = `${action} ${ctx}`;
  const key = await readWalletKey(walletName, reason, guard.signal);
  if (!key) throw new Error("the key of this wallet is not in the keychain");
  const normalized = (key.startsWith("0x") ? key : "0x" + key) as Hex;
  const account = privateKeyToAccount(normalized);
  await claimOrThrow(guard);
  const signature = await account.signTypedData(parsed);
  await logAudit("message_signed", { walletName, kind: "eth_signTypedData_v4" });
  return { signature };
}
