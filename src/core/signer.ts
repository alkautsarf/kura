import { createWalletClient, formatUnits, http, keccak256, type Hex, type Address } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { getKnownChain } from "./chains.ts";
import { refreshRpcSettings, resolveChainRpcUrl } from "./providers.ts";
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

// The wallet that signs: its name leads to a key, and the key must be the one of
// its address.
export interface Signer {
  name: string;
  address: Address;
}

async function accountOf({ name, address }: Signer, reason: string, signal: AbortSignal): Promise<PrivateKeyAccount> {
  const key = await readWalletKey(name, reason, signal);
  if (!key) throw new Error("the key of this wallet is not in the keychain");
  const account = privateKeyToAccount((key.startsWith("0x") ? key : "0x" + key) as Hex);
  if (account.address.toLowerCase() !== address.toLowerCase()) throw new Error("the key in the keychain is not the one of this wallet");
  return account;
}

export interface Transaction {
  chainId: number;
  to: Address | null;
  data?: Hex;
  value?: string;
  gas?: string;
  maxFeePerGas?: string;
  maxPriorityFeePerGas?: string;
  // For a transaction of the older kind, without the two above.
  gasPrice?: string;
  nonce?: number;
}

// Signs exactly this transaction and sends it. `signed` hears its hash and its
// number before it goes out.
export async function sendFrom(
  account: PrivateKeyAccount,
  input: Transaction,
  guard: SignGuard,
  { rpcUrl, timeout = 5_000, retries = 2, signed }: { rpcUrl?: string; timeout?: number; retries?: number; signed?: (hash: Hex, nonce: number) => void } = {},
): Promise<Hex> {
  await refreshRpcSettings({ now: true });
  const chain = getKnownChain(input.chainId);
  if (!chain) throw new Error(`unknown chain ${input.chainId}`);
  const url = rpcUrl ?? (await resolveChainRpcUrl(chain));
  const wanted = { to: input.to?.toLowerCase() || undefined, data: (input.data ?? "0x").toLowerCase(), value: input.value ? BigInt(input.value) : 0n };
  const walletClient = createWalletClient({
    // viem looks up nonce, gas and fees before it signs, which can take seconds.
    // Claiming inside signTransaction keeps the request stoppable until then.
    account: {
      ...account,
      signTransaction: async (tx, options) => {
        // viem lets the RPC fill in what is missing. What was asked for stays.
        if (tx.chainId !== chain.id || tx.to?.toLowerCase() !== wanted.to || (tx.data ?? "0x").toLowerCase() !== wanted.data || (tx.value ?? 0n) !== wanted.value) {
          throw new Error(`the RPC of ${chain.name} answers with another transaction`);
        }
        await claimOrThrow(guard);
        const raw = await account.signTransaction(tx, options);
        signed?.(keccak256(raw as Hex), Number(tx.nonce));
        return raw;
      },
    },
    chain: { id: chain.id, name: chain.name, nativeCurrency: { name: chain.symbol, symbol: chain.symbol, decimals: 18 }, rpcUrls: { default: { http: [url] } } },
    // Cap Alchemy hangs at 5s + 2 retries, same as the read client in rpc.ts.
    // Without this a sticky DNS or idle-closed connection on the write path
    // blocks the popup signer indefinitely.
    transport: http(url, { timeout, retryCount: retries, retryDelay: 200 }),
  });
  return walletClient.sendTransaction({
    to: input.to || undefined,
    data: input.data ?? "0x",
    value: wanted.value,
    gas: input.gas ? BigInt(input.gas) : undefined,
    maxFeePerGas: input.maxFeePerGas ? BigInt(input.maxFeePerGas) : undefined,
    maxPriorityFeePerGas: input.maxPriorityFeePerGas ? BigInt(input.maxPriorityFeePerGas) : undefined,
    gasPrice: input.gasPrice ? BigInt(input.gasPrice) : undefined,
    nonce: input.nonce,
  } as never);
}

export interface SignSendInput extends Transaction {
  wallet: Signer;
  description?: string;
  recipient?: Address;
  // Who asked, when it was an agent.
  agent?: string;
}

const asked = (agent: string | undefined) => (agent ? `, asked by the agent ${agent}` : "");

export async function signAndSend(input: SignSendInput, guard: SignGuard): Promise<{ txHash: Hex }> {
  const chain = getKnownChain(input.chainId);
  if (!chain) throw new Error(`unknown chain ${input.chainId}`);
  // LAContext renders this after "kura-signer is trying to <reason>": keep
  // it as a clean verb phrase without redundant "kura:" prefix.
  const action = input.description ?? fmtValueFor(`Send`, input.value, chain.symbol);
  const account = await accountOf(input.wallet, `${action} (${chain.name}, ${input.wallet.name}${asked(input.agent)})`, guard.signal);
  const txHash = await sendFrom(account, input, guard);
  await logAudit("tx_signed", {
    chainId: input.chainId,
    walletName: input.wallet.name,
    txHash,
    to: input.to,
    recipient: input.recipient,
  });
  return { txHash };
}

export async function signPersonalMessage(wallet: Signer, message: string, guard: SignGuard, agent?: string): Promise<{ signature: Hex }> {
  const account = await accountOf(wallet, `Sign message (${wallet.name}${asked(agent)})`, guard.signal);
  await claimOrThrow(guard);
  const signature = await signText(account, message);
  await logAudit("message_signed", { walletName: wallet.name, kind: "personal_sign" });
  return { signature };
}

// viem signMessage handles personal_sign EIP-191 framing automatically. It gets
// the bytes, not a string: a hash is not text and would not survive one.
export function signText(account: PrivateKeyAccount, message: string): Promise<Hex> {
  return account.signMessage({ message: { raw: messageBytes(message) } });
}

export async function signTypedDataV4(wallet: Signer, json: string, requestChainId: number, guard: SignGuard, agent?: string): Promise<{ signature: Hex }> {
  const parsed = JSON.parse(json);
  const chainId = typedDataChainId(parsed);
  const chain = chainId ? getKnownChain(chainId) : undefined;
  const semantic = await describeTypedData(parsed, requestChainId).catch(() => null);
  const verb = semantic?.description ?? `Sign ${quoted(shortName(String(parsed?.domain?.name ?? "typed data")))}`;
  // Capitalize first letter so it reads naturally after "is trying to".
  const action = verb.length > 0 ? verb[0]!.toUpperCase() + verb.slice(1) : verb;
  const account = await accountOf(wallet, `${action} (${chain ? `${chain.name}, ` : ""}${wallet.name}${asked(agent)})`, guard.signal);
  await claimOrThrow(guard);
  const signature = await account.signTypedData(parsed);
  await logAudit("message_signed", { walletName: wallet.name, kind: "eth_signTypedData_v4" });
  return { signature };
}
