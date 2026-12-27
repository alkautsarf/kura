import { TransactionNotFoundError, createPublicClient, createWalletClient, formatUnits, http, keccak256, parseEther, parseTransaction, serializeTransaction, type Hex, type Address } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { getKnownChain, isLocalChain } from "./chains.ts";
import { refreshRpcSettings } from "./providers.ts";
import { chooseRoutes, type Routes } from "./rpc.ts";
import { errorWords } from "./error-words.ts";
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

// What an RPC that did not take a transaction means by it. "no": the network
// says that this one cannot go in. "closed": the RPC does not serve this, so it
// never looked at it. "open": anything else, since an RPC can pass one on and
// still answer with an error, or not at all.
export function howItSaid(err: unknown): "no" | "closed" | "open" {
  const causes: { status?: unknown; code?: unknown }[] = [];
  for (let e = err; e instanceof Error; e = e.cause) causes.push(e as never);
  const status = causes.map((e) => e.status).find((n) => typeof n === "number");
  if (status) return [401, 402, 403, 404, 405, 429].includes(status as number) ? "closed" : "open";
  const code = causes.map((e) => e.code).find((n) => typeof n === "number") as number | undefined;
  if (code !== undefined && [-32601, -32004, -32005].includes(code)) return "closed";
  if (code !== undefined && !NODE_CODES.includes(code)) return "open";
  return /insufficient funds|intrinsic|floor|initcode|underpriced|base fee|exceeds|gas limit|type not supported/i.test(errorWords(err)) ? "no" : "open";
}
// It has nothing to say about the transaction: it is down, or does not serve this.
function noService(err: unknown): boolean {
  if (howItSaid(err) === "closed") return true;
  for (let e = err; e instanceof Error; e = e.cause) {
    if (["HttpRequestError", "TimeoutError"].includes(e.name)) return true;
    const { code } = e as { code?: unknown };
    if (code === -32603) return !(e as { data?: unknown }).data && !/revert|insufficient/i.test(errorWords(err));
    if (typeof code === "number") return !NODE_CODES.includes(code) && code > -32700;
  }
  return false;
}
// No key, or no credit left on it.
function shutOut(err: unknown): boolean {
  for (let e = err; e instanceof Error; e = e.cause) if ([401, 402, 403].includes((e as { status?: number }).status ?? 0)) return true;
  return false;
}
// Codes under which a node speaks about a transaction. Others are a provider's.
export const NODE_CODES = [3, -32000, -32003, -32010, -32015, -32603];

// What each wallet sent on each network lately, by number. A public address
// stands for many nodes, and the next one may not know of a transaction yet:
// without this the next one could get the same number and take its place.
interface Sent { hash: Hex; at: number; before?: Sent }
const sentNumbers = new Map<string, Map<number, Sent>>();
const KEEP_MS = 24 * 60 * 60_000;
// So long nobody may know a transaction before its number is given away. Longer
// when an address does not answer the question.
const DROPPED_MS = 2 * 60_000;
const DROPPED_UNSURE_MS = 30 * 60_000;
const CATCH_UP_MS = 8_000;
const LOOK_AGAIN_MS = 2_500;

function remember(chainId: number, address: Address, { nonce, hash }: { nonce: number; hash: Hex }): void {
  const key = `${chainId} ${address}`, numbers = sentNumbers.get(key) ?? new Map<number, Sent>();
  sentNumbers.set(key, numbers);
  for (const [n, { at }] of numbers) if (Date.now() - at > KEEP_MS) numbers.delete(n);
  const before = numbers.get(nonce);
  numbers.set(nonce, { hash, at: Date.now(), before: before && { ...before, before: undefined } });
}

// It did not go in: its number is free again, or belongs to the one it was to
// replace.
export function freeNumber(chainId: number, address: Address, hash: Hex): void {
  const numbers = sentNumbers.get(`${chainId} ${address}`);
  for (const [n, sent] of numbers ?? []) {
    if (sent.hash !== hash) continue;
    if (sent.before) numbers!.set(n, sent.before);
    else numbers!.delete(n);
  }
}

// The highest count any address gave, and when it last did. One that counts
// fewer is behind, or something was dropped that kura did not send.
const highest = new Map<string, { count: number; at: number }>();

// Tests start their chains again.
export function forgetNumbers(): void {
  sentNumbers.clear();
  highest.clear();
}

export class NotCounted extends Error {}

const JUMP = 20;
const countOf = (url: string, address: Address) =>
  createPublicClient({ transport: http(url, { timeout: 5_000, retryCount: 1, retryDelay: 200 }) }).getTransactionCount({ address, blockTag: "pending" });

// What a transaction may cost at most, in the coin of the network, when a public
// address names the fees. Above the first amount another address has to name fees
// like it. When there is none to ask, the second is the limit.
const FEES: Record<number, [string, string]> = {
  1: ["0.005", "0.5"], 8453: ["0.0005", "0.05"], 42161: ["0.0005", "0.05"], 56: ["0.002", "0.1"], 143: ["20", "1000"],
};

async function checkFee(chain: { id: number; name: string; symbol: string }, tx: { gas?: bigint; maxFeePerGas?: bigint; gasPrice?: bigint }, others: string[]): Promise<void> {
  const limits = FEES[chain.id], price = tx.maxFeePerGas ?? tx.gasPrice ?? 0n;
  const cost = (tx.gas ?? 0n) * price;
  if (!limits || cost <= parseEther(limits[0])) return;
  const theirs = (await Promise.all(others.map((url) =>
    createPublicClient({ transport: http(url, { timeout: 4_000, retryCount: 0 }) }).getGasPrice().catch(() => undefined)))).filter((n) => n !== undefined);
  const agrees = theirs.some((n) => price <= n * 4n);
  if (agrees || (!theirs.length && cost <= parseEther(limits[1]))) return;
  throw new Error(`the fee would be up to ${formatUnits(cost, 18)} ${chain.symbol}, far above what ${chain.name} usually costs: not signed. Try again in a minute, or name an address of your own with kura rpc set ${chain.id}`);
}

// The next number, and the address to send through. `all` are asked what became
// of an earlier transaction, also those that nothing is sent through.
async function nextNumber({ through, all, fresh }: Routes, chain: { id: number; name: string }, address: Address): Promise<{ nonce: number; url: string; ahead: boolean }> {
  const key = `${chain.id} ${address}`, numbers = sentNumbers.get(key);
  const deadline = Date.now() + CATCH_UP_MS;
  for (;;) {
    let count: number | undefined, url = "", failed: unknown;
    for (url of through) {
      count = await countOf(url, address).catch((err) => { failed ??= err; return undefined; });
      if (count !== undefined) break;
    }
    if (count === undefined) throw failed;
    const top = highest.get(key);
    // A jump needs a second word: a number far ahead would wait for all those
    // between.
    if (count > (top?.count ?? 0) + JUMP) {
      const heard = await Promise.all(fresh.filter((u) => u !== url).map((u) => countOf(u, address).catch(() => undefined)));
      const second = heard.filter((n) => n !== undefined);
      if (second.length && !second.some((n) => Math.abs(n - count!) <= JUMP)) throw new NotCounted(`the addresses of ${chain.name} do not agree on the number of the next transaction (${[count, ...second].join(", ")}): try again in a minute`);
    }
    if (!top || count >= top.count || Date.now() - top.at > DROPPED_UNSURE_MS) highest.set(key, { count, at: Date.now() });
    // Those that this address does not count, but that are on their way.
    let nonce = count, wait = 0;
    for (;;) {
      const sent = numbers?.get(nonce);
      if (!sent) {
        // Not kura's, but another address counted it: on to the next of kura's,
        // or behind the last one counted.
        const most = highest.get(key)!.count;
        if (nonce >= most) break;
        nonce = Math.min(most, ...[...(numbers?.keys() ?? [])].filter((n) => n > nonce));
        continue;
      }
      const { by, sure } = await whoKnows(sent.hash, all);
      if (by) {
        if (through.includes(by)) url = by;
        nonce++;
        continue;
      }
      const left = (certain: boolean) => Math.max(0, sent.at + (certain ? DROPPED_MS : DROPPED_UNSURE_MS) - Date.now());
      wait = left(sure);
      // Asked again before its number is given away: each question can reach
      // another node.
      if (!wait) {
        await Bun.sleep(LOOK_AGAIN_MS);
        const again = await whoKnows(sent.hash, all);
        wait = again.by ? 1 : left(again.sure);
      }
      break;
    }
    if (!wait) return { nonce, url, ahead: nonce > count };
    if (Date.now() > deadline) throw new NotCounted(`${chain.name} does not know the transaction before this one yet: try again in ${wait > 60_000 ? `${Math.ceil(wait / 60_000)} minutes` : "a minute"}`);
    await Bun.sleep(400);
  }
}

const has = (err: unknown) => /already (known|imported)/i.test(errorWords(err));

// The first of these addresses that knows the transaction. `sure` when one said
// that it does not and none was silent. One that takes no questions from us at
// all is not silent: waiting for it changes nothing.
async function whoKnows(hash: Hex, urls: string[]): Promise<{ by?: string; sure: boolean }> {
  const said = await Promise.all(urls.map((url) =>
    createPublicClient({ transport: http(url, { timeout: 5_000, retryCount: 0 }) }).getTransaction({ hash }).then(() => "yes", (err) => (err instanceof TransactionNotFoundError ? "no" : shutOut(err) ? "shut" : "silent"))));
  return { by: urls[said.indexOf("yes")], sure: said.includes("no") && !said.includes("silent") };
}

// Whether one of them knows it. Asks twice: the node behind an address can be
// another one each time.
export async function isKnown(hash: Hex, urls: string[], { twice = false } = {}): Promise<boolean> {
  if ((await whoKnows(hash, urls)).by) return true;
  if (!twice) return false;
  await Bun.sleep(LOOK_AGAIN_MS);
  return !!(await whoKnows(hash, urls)).by;
}

// It was signed and handed over, and no hash came back. Looks it up, and hands
// the same transaction to the next address, which can never send it twice.
export async function handOver(err: unknown, raw: Hex, hash: Hex, network: string, urls: string[]): Promise<Hex> {
  if (has(err) || (await isKnown(hash, urls))) return hash;
  const said = [howItSaid(err)];
  if (said[0] === "no") throw err;
  if (/nonce too (low|high)/i.test(errorWords(err))) {
    // Used up by another one, or by this one a moment ago.
    if (await isKnown(hash, urls, { twice: true })) return hash;
    throw err;
  }
  for (const url of urls.slice(1)) {
    const client = createPublicClient({ transport: http(url, { timeout: 5_000, retryCount: 0 }) });
    const refused = await client.sendRawTransaction({ serializedTransaction: raw }).then(() => null, (e: Error) => e);
    if (!refused || has(refused)) return hash;
    said.push(howItSaid(refused));
  }
  if (await isKnown(hash, urls, { twice: true })) return hash;
  // Nobody took it, and everybody said so.
  if (said.every((s) => s === "closed")) throw err;
  throw new Unclear(network, hash, errorWords(err));
}

export class Unclear extends Error {
  constructor(network: string, readonly hash: Hex, said: string) {
    super(`${network} did not confirm that it took this transaction. Look up ${hash} before you send it again. What it said: ${said}`);
  }
}

// Signs exactly this transaction and sends it. `signed` hears its hash, its
// number and its bytes before it goes out.
export async function sendFrom(
  account: PrivateKeyAccount,
  input: Transaction,
  guard: SignGuard,
  { rpcUrl, others = [], fresh = [], timeout = 5_000, retries = 2, signed }: { rpcUrl?: string; others?: string[]; fresh?: string[]; timeout?: number; retries?: number; signed?: (hash: Hex, nonce: number, raw: Hex) => void } = {},
): Promise<Hex> {
  await refreshRpcSettings({ now: true });
  const chain = getKnownChain(input.chainId);
  if (!chain) throw new Error(`unknown chain ${input.chainId}`);
  const wanted = { to: input.to?.toLowerCase() || undefined, data: (input.data ?? "0x").toLowerCase(), value: input.value ? BigInt(input.value) : 0n };

  // Everything about it comes from the one address that sends it.
  const send = async (routes: Routes): Promise<Hex> => {
    const { through, all } = routes;
    let sent: { raw: Hex; hash: Hex; nonce: number } | undefined;
    let url = through[0]!;
    try {
      // A local chain that starts again counts from the beginning.
      const next = input.nonce !== undefined || isLocalChain(chain.id) ? undefined : await nextNumber(routes, chain, account.address);
      if (next) url = next.url;
      const walletClient = createWalletClient({
        // viem looks up gas and fees before it signs, which can take seconds.
        // Claiming inside signTransaction keeps the request stoppable until then.
        account: {
          ...account,
          signTransaction: async (tx, options) => {
            // viem lets the RPC fill in what is missing. What was asked for stays:
            // looked at in the bytes that are signed, where each thing is said once.
            const real = parseTransaction(serializeTransaction(tx as never)) as { type?: string; chainId?: number; to?: string | null; data?: Hex; value?: bigint; nonce?: number; gas?: bigint; maxFeePerGas?: bigint; gasPrice?: bigint };
            const number = input.nonce ?? next?.nonce;
            if (real.chainId !== chain.id || (real.to?.toLowerCase() || undefined) !== wanted.to || (real.data ?? "0x").toLowerCase() !== wanted.data || (real.value ?? 0n) !== wanted.value
              || (number !== undefined && (real.nonce ?? 0) !== number) || !["legacy", "eip2930", "eip1559"].includes(real.type ?? "")) {
              throw new Error(`the RPC of ${chain.name} answers with another transaction`);
            }
            if (chain.publicRpcs?.some((r) => r.url === url)) await checkFee(chain, real, routes.fresh.filter((u) => u !== url));
            await claimOrThrow(guard);
            const raw = await account.signTransaction(tx, options);
            sent = { raw: raw as Hex, hash: keccak256(raw as Hex), nonce: Number(tx.nonce) };
            remember(chain.id, account.address, sent);
            signed?.(sent.hash, sent.nonce, sent.raw);
            return raw;
          },
        },
        chain: { id: chain.id, name: chain.name, nativeCurrency: { name: chain.symbol, symbol: chain.symbol, decimals: 18 }, rpcUrls: { default: { http: [url] } } },
        // Cap Alchemy hangs at 5s + 2 retries, same as the read client in rpc.ts.
        // Without this a sticky DNS or idle-closed connection on the write path
        // blocks the popup signer indefinitely.
        transport: http(url, { timeout, retryCount: retries, retryDelay: 200 }),
      });
      const txHash = await walletClient.sendTransaction({
        to: input.to || undefined,
        data: input.data ?? "0x",
        value: wanted.value,
        gas: input.gas ? BigInt(input.gas) : undefined,
        maxFeePerGas: input.maxFeePerGas ? BigInt(input.maxFeePerGas) : undefined,
        maxPriorityFeePerGas: input.maxPriorityFeePerGas ? BigInt(input.maxPriorityFeePerGas) : undefined,
        gasPrice: input.gasPrice ? BigInt(input.gasPrice) : undefined,
        nonce: input.nonce ?? next?.nonce,
        // With everything said, viem lets no RPC fill in anything.
        ...(input.gas && input.maxFeePerGas && input.maxPriorityFeePerGas && input.nonce !== undefined ? { chainId: chain.id } : {}),
      } as never);
      // It comes behind others that this address may not have: the ones that do
      // get it too.
      if (next?.ahead) for (const other of all) if (other !== url) void createPublicClient({ transport: http(other, { timeout: 5_000, retryCount: 0 }) }).sendRawTransaction({ serializedTransaction: sent!.raw }).catch(() => {});
      return txHash;
    } catch (err) {
      if (!sent) {
        // Nothing is signed yet, so another address may do it from the start.
        const rest = through.filter((u) => u !== url);
        if (rest.length && noService(err)) return send({ ...routes, through: rest });
        throw err;
      }
      // The agents' wallet looks up its own.
      if (rpcUrl) throw err;
      const { raw, hash } = sent;
      return handOver(err, raw, hash, chain.name, [url, ...all.filter((u) => u !== url)]).catch((e) => {
        if (!(e instanceof Unclear)) freeNumber(chain.id, account.address, hash);
        throw e;
      });
    }
  };
  // One at a time: the next one gets its number when this one has its own.
  return inLine(`${chain.id} ${account.address}`, async () => {
    if (rpcUrl) return send({ through: [rpcUrl], all: [rpcUrl, ...others], fresh });
    return send(await chooseRoutes(chain));
  });
}

const lines = new Map<string, Promise<unknown>>();
function inLine<T>(key: string, act: () => Promise<T>): Promise<T> {
  const turn = (lines.get(key) ?? Promise.resolve()).then(act);
  const settled = turn.then(() => {}, () => {});
  lines.set(key, settled);
  void settled.then(() => { if (lines.get(key) === settled) lines.delete(key); });
  return turn;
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
  let unclear: Unclear | undefined;
  const txHash = await sendFrom(account, input, guard).catch((err) => {
    if (!(err instanceof Unclear)) throw err;
    unclear = err;
    return err.hash;
  });
  await logAudit("tx_signed", {
    chainId: input.chainId,
    walletName: input.wallet.name,
    txHash,
    to: input.to,
    recipient: input.recipient,
    // It is on its way: a full disk must not turn that into "not sent".
  }).catch((err) => console.error(`[daemon] could not log ${txHash}: ${errorWords(err)}`));
  if (unclear) throw unclear;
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
