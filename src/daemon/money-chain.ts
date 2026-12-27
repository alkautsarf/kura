import { AbiDecodingDataSizeTooSmallError, ContractFunctionZeroDataError, erc20Abi, parseAbi, parseAbiItem, serializeTransaction, type Hex, type PublicClient, type TransactionReceipt } from "viem";
import { getBundledChain } from "../core/chains.ts";
import { moneyAccount } from "../core/money/key.ts";
import { lasts, refresh, toAsk, type Seen } from "../core/money/ledger.ts";
import { moneyNetwork } from "../core/money/networks.ts";
import { reader } from "../core/money/price.ts";
import type { MoneyWallet } from "../core/money/purse.ts";
import type { Item, MoneyTx, Open } from "../core/money/types.ts";
import { withTimeout } from "../core/promise.ts";
import { handOver, NODE_CODES, sendFrom, type SignGuard } from "../core/signer.ts";
import type { Address } from "../core/types.ts";
import { Refusal, refusalFor } from "./refusal.ts";

// What the money wallet asks of a network and gives to it. The addresses are
// those in the code, never any of the user's settings.

// How long a transaction may be on its way before its number is given to
// another, how long an answer waits for it, how often is asked, and how long
// until all addresses have to say the same. In ms.
export const times = { onItsWay: 2 * 60_000, counted: 15_000, again: 500, agree: 3_000 };

export const urlsOf = (id: number): string[] => moneyNetwork(id)?.urls ?? getBundledChain(id)?.publicRpcs?.map((r) => r.url) ?? [];
export const nameOf = (id: number): string => moneyNetwork(id)?.name ?? getBundledChain(id)?.name ?? `network ${id}`;

// A network at its newest block, and the wallet on it. `urls`: the address that
// said so first. `now`: never ahead of this Mac. `common`: the block that all
// addresses which answered have by now. `unsure`: the one that did not say about
// it what is still allowed, so that this stays counted.
export interface Look { chainId: number; urls: string[]; now: number; block: bigint; common: bigint; baseFee: bigint; count: number; pending: number; unsure?: string }

// How far the newest block may be from the clock of this Mac, in seconds. An
// address further away says nothing about what is free again.
const AHEAD_S = 60, OLD_S = 120;
export const clockOf = (): number => Math.floor(Date.now() / 1000);

// Both addresses are asked, and the one that counts more is the fresh one. The
// first that counts at least `least` waits only a moment for the other.
export async function look(chainId: number, address: Address, least = 0): Promise<Look> {
  const urls = urlsOf(chainId), seen: Look[] = [];
  let failed: unknown = new Refusal("unreachable", `kura has no address for ${nameOf(chainId)}`);
  const asked = urls.map(async (url) => {
    try {
      const client = reader([url]), block = await client.getBlock({ includeTransactions: false });
      const time = Number(block.timestamp), off = time - clockOf();
      if (off > AHEAD_S || (moneyNetwork(chainId) && off < -OLD_S)) throw new Refusal("unreachable", `the newest block of ${nameOf(chainId)} is ${lasts(Math.abs(off))} ${off > 0 ? "ahead of" : "behind"} the clock of this Mac: try again in a minute`);
      const [count, pending] = await Promise.all([
        client.getTransactionCount({ address, blockNumber: block.number }),
        client.getTransactionCount({ address, blockTag: "pending" }),
      ]);
      seen.push({ chainId, urls: [url, ...urls.filter((u) => u !== url)], now: Math.min(time, clockOf()), block: block.number, common: block.number, baseFee: block.baseFeePerGas ?? 0n, count, pending });
    } catch (err) {
      failed = err;
    }
  });
  const all = Promise.all(asked).then(() => {});
  await Promise.race([all, ...asked.map((one) => one.then(() => (seen.some((s) => s.count >= least) ? Bun.sleep(times.again) : all)))]);
  if (!seen.length) throw refusalFor(failed, nameOf(chainId));
  const [fresh] = seen.sort((a, b) => b.count - a.count || Number(b.block - a.block)) as [Look];
  return { ...fresh, common: seen.reduce((least, { block }) => (block < least ? block : least), fresh.block) };
}

const NONCES = parseAbi(["function nonces(address) view returns (uint256)"]);
const allowanceBy = (client: PublicClient, owner: Address, token: string, spender: string, blockNumber: bigint) =>
  client.readContract({ address: token as Address, abi: erc20Abi, functionName: "allowance", args: [owner, spender as Address], blockNumber });

// The most that any address says of the newest block. Undefined when none does.
export async function allowanceAt({ urls, block }: Look, owner: Address, token: string, spender: string): Promise<bigint | undefined> {
  const said = (await Promise.all(urls.map((url) => allowanceBy(reader([url]), owner, token, spender, block).catch(() => undefined)))).filter((n) => n !== undefined);
  return said.length ? most(said) : undefined;
}
const most = (all: bigint[]) => all.reduce((a, b) => (a > b ? a : b)), least = (all: bigint[]) => all.reduce((a, b) => (a < b ? a : b));

// What all of them answer, or the name of one that does not. `patient`: asks again
// for a while, since one can be a block behind. One that is down gets no more time.
async function fromAll<T>(urls: string[], ask: (client: PublicClient) => Promise<T>, patient: boolean): Promise<T[] | string> {
  const deadline = performance.now() + times.agree;
  for (;;) {
    const said = await Promise.allSettled(urls.map((url) => withTimeout(ask(reader([url])), Math.max(0, deadline - performance.now()))));
    const no = said.findIndex((s) => s.status === "rejected");
    if (no < 0) return said.map((s) => (s as PromiseFulfilledResult<T>).value);
    if (!patient || performance.now() + times.again > deadline || said.some((s) => s.status === "rejected" && isDown(s.reason))) return new URL(urls[no]!).host;
    await Bun.sleep(times.again);
  }
}
function isDown(err: unknown): boolean {
  for (let e = err; e instanceof Error; e = e.cause) if (["HttpRequestError", "TimeoutError"].includes(e.name)) return (e as { status?: number }).status !== 429;
  return false;
}

// Undefined when the network ran it and the token itself gave no answer.
function silent(err: unknown): undefined {
  for (let e = err; e instanceof Error; e = e.cause) {
    if (e instanceof ContractFunctionZeroDataError || e instanceof AbiDecodingDataSizeTooSmallError) return undefined;
    const { code, details = "" } = e as { code?: number; details?: string };
    if (code === 3 || (NODE_CODES.includes(code!) && /revert|aborted|out ?of ?gas|opcode|jump|stack|overflow|evm error/i.test(details))) return undefined;
  }
  throw err;
}
// Whether some address hears nothing from this token, for which no waiting helps.
export async function isSilent({ urls, block }: Look, owner: Address, token: string, spender: string): Promise<boolean> {
  const said = await fromAll(urls, (client) => allowanceBy(client, owner, token, spender, block).catch(silent), false);
  return typeof said === "object" && said.includes(undefined);
}

// What all addresses say of the `common` block about these approvals and permits,
// or the name of one that does not know that block. Each token is asked on its
// own, and one that says nothing holds up no other. `unsure`: an address that
// did not get to the end of it.
export async function agreed({ urls, common, now, count }: Look, address: Address, asks: Open[], patient: boolean): Promise<Required<Pick<Seen, "allowance" | "permits" | "at">> & { unsure?: string } | string> {
  const pairs = [...new Set(asks.map(([, , token, spender]) => `${token} ${spender}`))], tokens = [...new Set(asks.filter(([kind]) => kind === "p").map(([, , token]) => token))];
  const [heads, allowed, permits] = await Promise.all([
    fromAll(urls, (client) => Promise.all([client.getTransactionCount({ address, blockNumber: common }), client.getBlock({ blockNumber: common, includeTransactions: false })]), patient),
    Promise.all(pairs.map((pair) => { const [token, spender] = pair.split(" ") as [string, string]; return fromAll(urls, (client) => allowanceBy(client, address, token, spender, common).catch(silent), patient); })),
    // Without an answer about its number a permit is held until its end.
    Promise.all(tokens.map((token) => fromAll(urls, (client) => client.readContract({ address: token as Address, abi: NONCES, functionName: "nonces", args: [address], blockNumber: common }).catch(silent), patient))),
  ]);
  if (typeof heads === "string") return heads;
  // Undefined unless all of them say one.
  const whole = (said: (bigint | undefined)[] | string | undefined) => (typeof said === "object" && said.every((n) => n !== undefined) ? said : undefined);
  return {
    at: { count: Math.min(count, ...heads.map(([mine]) => mine)), now: Math.min(now, ...heads.map(([, { timestamp }]) => Number(timestamp))), block: Number(common) },
    unsure: allowed.find((said) => typeof said === "string"),
    allowance: (token, spender) => { const all = whole(allowed[pairs.indexOf(`${token} ${spender}`)]); return all && most(all); },
    permits: (token) => { const all = whole(permits[tokens.indexOf(token)]); return all && [least(all), most(all)]; },
  };
}

// Moves what the network says to have happened. What an approval still holds is
// only given back when all addresses say so, about one and the same block.
export async function refreshed(item: Item, seen: Look, address: Address, { patient = false } = {}): Promise<Item> {
  const { chainId, now, count } = seen, asks = toAsk(item, chainId, seen), said = asks.length ? await agreed(seen, address, asks, patient) : undefined;
  seen.unsure = typeof said === "string" ? said : said?.unsure;
  return refresh(item, chainId, { now, count, ...(typeof said === "object" ? said : { allowance: () => undefined }) });
}
export const unsureWords = ({ chainId, unsure }: Look): string => `${unsure ?? nameOf(chainId)} does not say what became of the approvals on ${nameOf(chainId)}, so kura counts them as open: try again later`;

// Whether an approval took the place of one of at least `raw` before anybody
// used that: it was whole in the block before, and in its own block nothing left.
// Each address says itself which block that is. Not every one gives out logs, so
// those of one are enough, and all say that the balance did not fall.
const TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
export async function untouched({ urls }: Look, owner: Address, token: Address, spender: Address, raw: bigint, hash: Hex): Promise<boolean> {
  const balance = (client: PublicClient, blockNumber: bigint) => client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [owner], blockNumber });
  const said = await fromAll(urls, async (client) => {
    const { status, blockNumber, blockHash } = await client.getTransactionReceipt({ hash });
    const [whole, had, has, left] = await Promise.all([
      allowanceBy(client, owner, token, spender, blockNumber - 1n), balance(client, blockNumber - 1n), balance(client, blockNumber),
      client.getLogs({ address: token, event: TRANSFER, args: { from: owner }, blockHash }).then((logs) => logs.length, () => undefined),
    ]);
    return { fine: status === "success" && whole >= raw && has >= had && !left, logs: left !== undefined };
  }, true);
  return typeof said === "object" && said.every((s) => s.fine) && said.some((s) => s.logs);
}

// The receipt from whoever has it. `patient`: somebody may just not know it yet.
export async function receiptAt({ urls }: Look, hash: Hex, patient: boolean): Promise<TransactionReceipt | undefined> {
  const deadline = performance.now() + times.agree;
  for (;;) {
    const asked = urls.map((url) => reader([url]).getTransactionReceipt({ hash }).catch(() => undefined));
    // The first one that has it is enough.
    const found = await Promise.any(asked.map(async (it) => (await it) ?? Promise.reject(new Error("not known")))).catch(() => undefined);
    if (found || !patient || performance.now() + times.again > deadline) return found;
    await Bun.sleep(times.again);
  }
}

// What an agent named itself is signed as it stands.
export interface Wanted { to: Address | null; data: Hex; value: bigint; gas?: bigint; nonce?: number; maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint }

// A network takes one in the place of another only for a tenth more, in both parts of the fee.
const above = (n: bigint) => (n * 11n) / 10n + 1n;
const larger = (a: bigint, b: bigint) => (a > b ? a : b);

// All fields of it, so that nobody fills in anything later. `over`: what the one
// offers whose place it takes, as far as kura knows.
export async function filled({ to, data, value, ...own }: Wanted, seen: Look, from: Address, replaces = false, over?: { fee: bigint; tip: bigint }): Promise<MoneyTx> {
  const { chainId, baseFee, count: nonce } = seen, name = nameOf(chainId), client = reader(seen.urls);
  const no = (err: unknown): never => { throw refusalFor(err, name); };
  const needs = replaces && over ? { fee: above(over.fee), tip: above(over.tip) } : { fee: 0n, tip: 0n };
  const tip = own.maxPriorityFeePerGas ?? larger(needs.tip, own.maxFeePerGas === undefined || own.maxFeePerGas > baseFee ? await client.estimateMaxPriorityFeePerGas().catch(no) : 0n);
  const maxFeePerGas = own.maxFeePerGas ?? larger(needs.fee, 3n * baseFee + tip);
  if (maxFeePerGas < baseFee) throw new Refusal("would_fail", `the fee is below what ${name} asks now`);
  const maxPriorityFeePerGas = own.maxPriorityFeePerGas ?? (tip < maxFeePerGas ? tip : maxFeePerGas);
  if (maxPriorityFeePerGas > maxFeePerGas) throw new Refusal("bad_request", "maxPriorityFeePerGas is above maxFeePerGas");
  if (maxFeePerGas < needs.fee || maxPriorityFeePerGas < needs.tip) throw new Refusal("would_fail", `to take the place of number ${nonce} it has to offer more: maxFeePerGas at least ${needs.fee} and maxPriorityFeePerGas at least ${needs.tip}, or neither, and kura fills them in`);
  // What is due by the time it runs can take more than now.
  const gas = own.gas ?? ((await client.estimateGas({ account: from, to: to ?? undefined, data, value, blockTag: replaces ? "latest" : "pending" }).catch(no)) * 3n) / 2n;
  return { chainId, from, to, data, value, gas, nonce, maxFeePerGas, maxPriorityFeePerGas };
}

// Signs exactly this and hands it over, to the other address too when the first
// says nothing clear. `signed` hears that there is a signature now.
export async function sendOut(tx: MoneyTx, wallet: MoneyWallet, { urls }: Look, guard: SignGuard, signed: (hash: Hex) => void): Promise<Hex> {
  const { chainId, to, data, value, gas, nonce, maxFeePerGas, maxPriorityFeePerGas } = tx, name = nameOf(chainId);
  if (tx.from !== wallet.address) throw new Refusal("unreachable", "this transaction is of another wallet");
  const account = await moneyAccount(wallet.of, wallet.address);
  const bytes = serializeTransaction({ type: "eip1559", chainId, to: to ?? undefined, data, value, gas, nonce, maxFeePerGas, maxPriorityFeePerGas });
  const exact = { ...account, signTransaction: (async (finished: never, options: never) => {
    if (serializeTransaction(finished) !== bytes) throw new Refusal("unreachable", `the RPC of ${name} answers with another transaction`);
    return account.signTransaction(finished, options);
  }) as typeof account.signTransaction };
  let sent: { hash: Hex; raw: Hex } | undefined;
  try {
    return await sendFrom(exact, {
      chainId, to, data, value: String(value), gas: String(gas), nonce, maxFeePerGas: String(maxFeePerGas), maxPriorityFeePerGas: String(maxPriorityFeePerGas),
    }, guard, { rpcUrl: urls[0], others: urls.slice(1), fresh: urls, timeout: 5_000, retries: 1, signed: (hash, _nonce, raw) => { sent = { hash, raw }; signed(hash); } });
  } catch (err) {
    if (!sent) throw refusalFor(err, name);
    return handOver(err, sent.raw, sent.hash, name, urls);
  }
}

// Undefined when it was not in a block in time.
export async function counted({ chainId, urls }: Look, address: Address, nonce: number): Promise<Look | undefined> {
  const deadline = Date.now() + times.counted, client = reader(urls);
  while (Date.now() < deadline) {
    if ((await client.getTransactionCount({ address, blockTag: "latest" }).catch(() => 0)) > nonce) {
      const seen = await look(chainId, address, nonce + 1).catch(() => undefined);
      if (seen && seen.count > nonce) return seen;
    }
    await Bun.sleep(times.again);
  }
  return undefined;
}
