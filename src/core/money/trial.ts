import { BaseError, createPublicClient, encodeFunctionData, erc20Abi, parseAbi, serializeTransaction, toHex, type Hex } from "viem";
import { errorWords } from "../error-words.ts";
import { shortName } from "../message.ts";
import { howItSaid } from "../signer.ts";
import type { Address } from "../types.ts";
import { dollars } from "./ledger.ts";
import { amountOf, answered, asNothing, centsDown, centsUp, COIN, MOST_TOKENS, networkOf, priceFor, reader, same, centsOf, through, tokenOf, worth, type Around, type Price, type Token } from "./price.ts";
import { isUnlimited } from "../token-meta.ts";
import { isNft, nameOf, PERMIT2, type ReadCost } from "./read.ts";
import { MoneyRefusal, type Cost, type MoneyTx, type Open } from "./types.ts";

// What a transaction does when it runs now, beyond what it says itself. The
// money's own ways out are counted where they are opened, so this only finds
// mistakes: a contract can do something else later.
export interface TrialCost extends Cost {
  // In cents: what left minus what came back, as far as it has a price.
  gone: number;
  // The contract that got something and gave nothing with a price back.
  into?: Address;
  // The tokens that came in.
  got: Address[];
}

interface Log { address: string; topics: string[]; data: string }
interface Ran { status: string; returnData: Hex; logs: Log[]; error?: { message?: string } }
type Block = "pending" | "latest";

const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
// Those of ERC-1155, one kind and several at once.
const TRANSFER_KINDS = ["0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62", "0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb"];

// Both addresses are asked before kura gives up.
async function simulated(around: Around, calls: object[], validation: boolean, block: Block): Promise<Ran[]> {
  const { name } = networkOf(around.chainId);
  let no: MoneyRefusal | undefined;
  for (const url of around.urls) {
    try {
      const client = createPublicClient({ transport: through(url, 8_000) });
      const blocks = (await client.request({ method: "eth_simulateV1", params: [{ blockStateCalls: [{ calls }], traceTransfers: true, validation }, block] } as never)) as { calls?: Ran[] }[];
      const ran = blocks?.[0]?.calls;
      const whole = (r: Ran) => ["0x0", "0x1"].includes(r?.status) && typeof r.returnData === "string" && Array.isArray(r.logs) && r.logs.every((l) => l?.address && Array.isArray(l.topics) && typeof l.data === "string");
      if (Array.isArray(ran) && ran.length === calls.length && ran.every(whole)) return ran;
    } catch (err) {
      if (neverRuns(err)) no ??= new MoneyRefusal("would_fail", `${name} says: ${shortName((err instanceof BaseError && err.details) || errorWords(err), 300)}`);
    }
  }
  throw no ?? new MoneyRefusal("unreachable", `${name} does not say what this would do: try again in a minute`);
}

// Codes of eth_simulateV1 for a transaction that cannot go into a block.
function neverRuns(err: unknown): boolean {
  for (let e = err; e instanceof Error; e = e.cause) {
    const { code } = e as { code?: unknown };
    if (typeof code === "number" && code <= -38_010 && code >= -38_026) return true;
  }
  return howItSaid(err) === "no";
}

const APPROVAL = "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925", APPROVAL_FOR_ALL = "0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31";

// What is never signed for agents, also when it is packed into another call: an
// NFT that goes to somebody or that somebody may take, and approvals without an
// end. One that is burned is how a position ends.
function neverSigned(logs: Log[], wallet: Address): void {
  const mine = (topic: string | undefined) => !!topic && same(topic.slice(-40), wallet.slice(2)), some = (word: string | undefined) => !!word && /[1-9a-f]/i.test(word.slice(2));
  for (const { topics: [kind, first, second, third, ...rest], data } of logs) {
    if (rest.length) continue;
    if (kind === TRANSFER && third && mine(first) && some(second) && !mine(second)) throw isNft();
    if (TRANSFER_KINDS.includes(kind!) && mine(second) && some(third) && !mine(third)) throw isNft();
    if (kind === APPROVAL_FOR_ALL && mine(first) && some(data)) throw isNft();
    if (kind !== APPROVAL || !mine(first) || !some(second)) continue;
    if (third) throw isNft();
    if (/^0x[0-9a-f]{64}$/i.test(data) && isUnlimited(BigInt(data))) throw new MoneyRefusal("unlimited", "this makes an unlimited approval, and that is never signed for agents: approve the amount you need");
  }
}

// What the wallet got minus what left it, by token, and the NFTs that came in.
function movedIn(logs: Log[], wallet: Address): { net: Map<string, bigint>; nfts: Address[] } {
  const net = new Map<string, bigint>(), nfts: Address[] = [];
  const mine = (topic: string | undefined) => !!topic && same(topic.slice(-40), wallet.slice(2));
  for (const { address, topics, data } of logs) {
    const [kind, from, to, third] = topics;
    if (topics.length === 4 && ((kind === TRANSFER && mine(to)) || (TRANSFER_KINDS.includes(kind!) && mine(third)))) nfts.push(address as Address);
    if (kind !== TRANSFER || topics.length !== 3 || !/^0x[0-9a-f]{64}/i.test(data)) continue;
    const amount = BigInt(data.slice(0, 66)), change = (mine(to) ? amount : 0n) - (mine(from) ? amount : 0n);
    if (change) net.set(address.toLowerCase(), (net.get(address.toLowerCase()) ?? 0n) + change);
  }
  return { net: new Map([...net].filter(([, n]) => n)), nfts };
}

interface Moved { token: Token; raw: bigint; price?: Price | null }
// A trade may lose so much, in percent of what it gives.
const LEAST_BACK = 85n;
const enough = (back: bigint, given: bigint) => back * 100n >= given * LEAST_BACK;
const sum = (all: bigint[]) => all.reduce((a, b) => a + b, 0n);

// `open`: the approvals that are still open. `replaces`: the transaction takes
// the place of one that waits, so its number is below the pending state.
export async function trial(tx: MoneyTx, read: ReadCost, around: Around, { open = [], replaces = false }: { open?: Open[]; replaces?: boolean } = {}): Promise<TrialCost> {
  const { wallet, chainId, none } = around, { name } = networkOf(chainId), block = replaces ? "latest" : "pending";
  const call = {
    from: tx.from, ...(tx.to ? { to: tx.to } : {}), data: tx.data, value: toHex(tx.value), gas: toHex(tx.gas),
    maxFeePerGas: toHex(tx.maxFeePerGas), maxPriorityFeePerGas: toHex(tx.maxPriorityFeePerGas), nonce: toHex(tx.nonce),
  };
  const [ran] = (await simulated(around, [call], true, block)) as [Ran];
  if (ran.status !== "0x1") {
    const data = (ran.returnData !== "0x" ? ran.returnData : (ran.error as { data?: Hex } | undefined)?.data) ?? "0x";
    throw new MoneyRefusal("would_fail", `${name} says: ${shortName(ran.error?.message || "execution reverted", 300)}`, data === "0x" ? {} : { data });
  }
  neverSigned(ran.logs, wallet);
  const { net, nfts } = movedIn(ran.logs, wallet);
  if (net.size > MOST_TOKENS) throw new MoneyRefusal("unreadable", "this moves more tokens at once than kura looks through");
  const moved: Moved[] = await Promise.all([...net].map(async ([address, raw]) => {
    const token = await tokenOf(around, address as Address);
    return token ? { token, raw } : { token: { address: address as Address, symbol: "an unknown token", decimals: 0, money: false }, raw, price: null };
  }));
  const left = moved.filter((m) => m.raw < 0n), came = moved.filter((m) => m.raw > 0n);
  const look = (all: Moved[]) => Promise.all(all.map(async (m) => { if (m.price === undefined) m.price = await priceFor(around, m.token.address); }));
  await look(left);
  const given = left.filter((m) => m.price), value = ({ token, raw, price }: Moved) => worth(-raw, token.decimals, price!.high, true);
  // Only where something is given for it does a price matter.
  if (given.length) await look(came);
  else await look(came.filter((m) => m.token.money));
  const back = ({ token, raw, price }: Moved) => (price ? worth(raw, token.decimals, price.low, false) : 0n);

  // Tokens that leave although the call does not name them: a protocol takes its
  // share back, a bridge burns.
  const unnamed = left.filter((m) => !m.token.money && !(read.token && same(read.token, m.token.address)));
  const money = came.filter((m) => m.token.money), moneyBack = sum(money.map(back));
  const unpaid = (all: Moved[]) => (enough(moneyBack, sum(all.map(value))) ? [] : all);
  let priced = unpaid(unnamed.filter((m) => m.price));
  if (priced.length) priced = unpaid(await unexplained(priced));
  const extra = priced.reduce((all, m) => all + centsUp(value(m)), 0);
  const unpriced = money.length ? undefined : unnamed.find((m) => !m.price);

  const out = sum(given.map(value)), returned = sum(came.map(back));
  const strange = came.filter((m) => !m.price);
  const judged = given.length > 0 && (came.length > 0 || nfts.length > 0), words = (all: Moved[]) => all.slice(0, 4).map(({ token, raw }) => amountOf(raw < 0n ? -raw : raw, token));
  const pieces = nfts.length ? [`${nfts.length} NFT${nfts.length > 1 ? "s" : ""}`] : [];
  let note = read.note ?? (unpriced && asNothing(unpriced.token.symbol));
  if (judged && (strange.length || nfts.length)) note = `got ${[...pieces, ...words(strange)].join(" and ")}, kura knows no price for it`;
  else if (judged && !none && !enough(returned, out)) throw new MoneyRefusal("bad_trade", `${dollars(centsUp(out))} leave and ${dollars(centsDown(returned))} come back, less than ${LEAST_BACK} percent`);

  const got = [...words(came), ...pieces], gave = words(left).join(" and ");
  return {
    ...read,
    cents: read.cents + extra,
    what: read.kind !== "call" || !gave ? read.what : got.length ? `Swap ${gave} for ${got.join(" and ")}` : tx.to ? `Put ${gave} into ${nameOf(chainId, tx.to)}` : read.what,
    note,
    gone: read.kind === "stays" ? 0 : Math.max(0, centsUp(out - returned)),
    into: read.kind === "call" && tx.to && given.length && !returned ? tx.to : undefined,
    got: [...new Set([...came.map((m) => m.token.address), ...nfts])],
  };

  // Without what went through an allowance: that was counted when it was given.
  async function unexplained(all: Moved[]): Promise<Moved[]> {
    const asks = all.flatMap(({ token }) => [...new Set([PERMIT2, ...open.filter(([kind, chain, of]) => kind !== "t" && chain === chainId && same(of, token.address)).map((o) => o[3] as Address)].map((s) => s.toLowerCase() as Address))]
      .map((spender) => ({ token, call: { to: token.address, data: encodeFunctionData({ abi: erc20Abi, functionName: "allowance", args: [wallet, spender] }) } })));
    const reads = asks.map((a) => a.call);
    const again = await simulated(around, [...reads, call, ...reads], false, block).catch(() => undefined);
    const shown = again && movedIn(again[reads.length]!.logs, wallet).net;
    // It has to be the same thing that happens.
    if (!again || shown?.size !== net.size || [...net].some(([address, n]) => shown.get(address) !== n)) return all;
    const said = ({ status, returnData }: Ran) => (status === "0x1" && returnData.length === 66 ? BigInt(returnData) : undefined);
    return all.flatMap((m) => {
      const fell = sum(asks.map((a, i) => {
        const before = said(again[i]!), after = said(again[reads.length + 1 + i]!);
        return a.token === m.token && before !== undefined && after !== undefined && before > after ? before - after : 0n;
      }));
      return m.raw + fell < 0n ? [{ ...m, raw: m.raw + fell }] : [];
    });
  }
}

// --- the fee ---------------------------------------------------------------

const FEES = parseAbi(["function getL1FeeUpperBound(uint256 size) view returns (uint256)", "function getOperatorFee(uint256 gas) view returns (uint256)"]);
const FULL = `0x${"ff".repeat(32)}` as Hex;

// The most it can cost, in the smallest unit of the coin. What the network adds
// for its own costs has no upper end in a transaction: ten times that of now.
export async function feeOf(tx: MoneyTx, around: Around): Promise<bigint> {
  const { gas, maxFeePerGas, maxPriorityFeePerGas, nonce, value, data, chainId } = tx;
  const signed = serializeTransaction({ type: "eip1559", chainId, gas, maxFeePerGas, maxPriorityFeePerGas, nonce, value, data, to: tx.to ?? undefined }, { r: FULL, s: FULL, yParity: 1 });
  const client = reader(around.urls), address = networkOf(chainId).fees;
  const [size, operator] = await answered(around, Promise.all([
    client.readContract({ address, abi: FEES, functionName: "getL1FeeUpperBound", args: [BigInt(signed.length / 2 - 1)] }),
    client.readContract({ address, abi: FEES, functionName: "getOperatorFee", args: [gas] }),
  ]));
  return gas * maxFeePerGas + 10n * size + operator;
}

export const feeCents = async (tx: MoneyTx, around: Around): Promise<number> => centsOf(around, (await tokenOf(around, COIN))!, await feeOf(tx, around));
