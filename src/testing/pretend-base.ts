// A small Base for the agents' real money: it keeps balances and allowances,
// runs what it is sent, and says beforehand what that would do.
import { decodeFunctionData, encodeAbiParameters, encodeFunctionData, keccak256, parseAbi, parseTransaction, recoverTransactionAddress, toFunctionSelector, toHex, type Hex } from "viem";
import { forgetPrices } from "../core/money/price.ts";
import type { Address } from "../core/types.ts";
import { money, serves, topic, TRANSFER, web } from "./stand-ins.ts";

export const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", WETH: Address = "0x4200000000000000000000000000000000000006", PERMIT2: Address = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
// A token with a price, one without, and an NFT.
export const CBETH: Address = "0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22", SHARE: Address = "0x00000000000000000000000000000000000000c5", APE: Address = "0x00000000000000000000000000000000000000af";
// Trades and takes what it is allowed to. A second one like it.
export const ROUTER: Address = "0x00000000000000000000000000000000000000d1", OTHER: Address = "0x00000000000000000000000000000000000000d2";
// One that kura knows by name.
export const UNISWAP: Address = "0x6fF5693b99212Da76ad316178A184AB56D299b43";
export const FRIEND: Address = "0x00000000000000000000000000000000000000f1";
export const HOSTS = ["one.base", "two.base"];
const COIN = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

export const abi = parseAbi([
  "function transfer(address,uint256)", "function approve(address,uint256)", "function transferFrom(address,address,uint256)",
  "function approve(address,address,uint160,uint48)", "function lockdown((address,address)[])", "function deposit() payable", "function withdraw(uint256)",
  // Gives so much of one token for another, or a share for it, and the share back.
  "function swap(address from, uint256 amount, address to, uint256 back) payable",
  // Lets a contract of NFTs do what it could be asked for directly.
  "function multicall(bytes[])", "function setApprovalForAll(address,bool)", "function safeTransferFrom(address,address,uint256)",
  "function nothing()",
]);
export const calls = (functionName: string, ...args: unknown[]): Hex => encodeFunctionData({ abi, functionName, args } as never);

interface State { coin: Map<string, bigint>; held: Map<string, bigint>; allowed: Map<string, bigint>; permits: Map<string, bigint> }
const nobody = (): State => ({ coin: new Map(), held: new Map(), allowed: new Map(), permits: new Map() });
interface Block { state: State; count: number; others: Map<string, number>; time: number }
interface Tx { from: string; to: string | null; data: Hex; value: bigint }
interface Signed extends Tx { hash: Hex; nonce: number; gas: bigint; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint; block?: bigint }
type Log = { address: string; topics: string[]; data: Hex };

const low = (a: string) => a.toLowerCase(), word = (n: bigint) => toHex(n, { size: 32 });
const names: Record<string, [string, bigint]> = { [low(USDC)]: ["USDC", 6n], [low(WETH)]: ["WETH", 18n], [low(CBETH)]: ["cbETH", 18n], [SHARE]: ["POOL", 18n] };
const contracts = new Set([...Object.keys(names), low(PERMIT2), APE, ROUTER, OTHER, low(UNISWAP)]);
const BASE_FEE = 5_000_000n;

export const chain = {
  time: 0,
  number: 1_000n,
  // The count of the wallet, and of each other one that a test names here.
  count: 0,
  others: new Map<string, number>(),
  state: nobody(),
  waiting: [] as Signed[],
  // Whether what it is sent goes into a block at once.
  mines: true,
  // Everything it was handed, and what it answers instead, by method.
  sent: [] as Signed[],
  instead: {} as Record<string, (params: any[], host: string) => unknown>,
  asked: [] as string[],
  failed: new Set<Hex>(),
  // The addresses that are behind by one transaction, and those that are by so many blocks.
  behind: new Set<string>(),
  lag: {} as Record<string, bigint>,
  // Tokens that take back no approval.
  keeps: new Set<string>(),
  // How it was at the end of each block, what moved in it, and what somebody
  // does in the next one before all others.
  past: new Map<bigint, Block>(),
  logs: new Map<bigint, Log[]>(),
  first: undefined as (() => void) | undefined,
};

// The clock of this Mac and the time of the network go on together.
const clock = Date.now;
let ahead = 0;
export const later = (seconds: number): void => { chain.time += seconds; ahead += seconds * 1000; };
const now = () => Math.floor(Date.now() / 1000);

const add = (map: Map<string, bigint>, key: string, by: bigint) => {
  const n = (map.get(key) ?? 0n) + by;
  if (n < 0n) throw Object.assign(new Error("execution reverted: transfer amount exceeds balance"), { code: 3 });
  map.set(key, n);
};
const moves = (s: State, logs: Log[], token: string, from: string, to: string, n: bigint) => {
  if (low(token) === COIN) { add(s.coin, low(from), -n); add(s.coin, low(to), n); } else { add(s.held, `${low(token)} ${low(from)}`, -n); add(s.held, `${low(token)} ${low(to)}`, n); }
  logs.push({ address: low(token), topics: [TRANSFER, topic(from), topic(to)], data: word(n) });
};
export const holds = (token: string, who: string): bigint => (token === COIN ? chain.state.coin.get(low(who)) : chain.state.held.get(`${low(token)} ${low(who)}`)) ?? 0n;
export const allowance = (token: string, owner: string, spender: string): bigint => chain.state.allowed.get(low(`${token} ${owner} ${spender}`)) ?? 0n;
// Somebody uses an allowance as far as it goes, or gets one by a permit.
export function takes(token: string, owner: string, spender: string, most = 2n ** 255n): bigint {
  const key = low(`${token} ${owner} ${spender}`), can = [most, chain.state.allowed.get(key) ?? 0n, holds(token, owner)].reduce((a, b) => (a < b ? a : b));
  add(chain.state.allowed, key, -can);
  moves(chain.state, logsNow(), token, owner, spender, can);
  return can;
}
const logsNow = () => { const { logs, number } = chain; if (!logs.has(number)) logs.set(number, []); return logs.get(number)!; };
// Somebody hands in a permit of the wallet.
export function permitted(token: string, owner: string, spender: string, raw: bigint): void {
  allows(token, owner, spender, raw);
  chain.state.permits.set(low(`${token} ${owner}`), (chain.state.permits.get(low(`${token} ${owner}`)) ?? 0n) + 1n);
}
// What Permit2 lets somebody take.
export const atPermit2 = (token: string, owner: string, spender: string): bigint => chain.state.allowed.get(low(`${PERMIT2} ${token} ${owner} ${spender}`)) ?? 0n;
export const allows = (token: string, owner: string, spender: string, raw: bigint): void => void chain.state.allowed.set(low(`${token} ${owner} ${spender}`), raw);

const known = (data: Hex) => { try { return decodeFunctionData({ abi, data }) as unknown as { functionName: string; args: any[] }; } catch { return undefined; } };
function run(s: State, { from, to, data, value }: Tx): Log[] {
  const logs: Log[] = [];
  if (!to) return logs;
  if (value) moves(s, logs, COIN, from, to, value);
  const call = data === "0x" ? undefined : known(data), args: any[] = call?.args ?? [];
  const token = !!names[low(to)];
  if (low(to) === low(WETH) && (data === "0x" || call?.functionName === "deposit")) add(s.held, `${low(WETH)} ${low(from)}`, value);
  switch (call?.functionName) {
    case "transfer": if (token) moves(s, logs, to, from, args[0], args[1]); break;
    case "approve":
      if (low(to) === low(PERMIT2)) s.allowed.set(low(`${to} ${args[0]} ${from} ${args[1]}`), args[2]);
      else if (token && (args[1] || !chain.keeps.has(low(to)))) s.allowed.set(low(`${to} ${from} ${args[0]}`), args[1]);
      break;
    case "lockdown": for (const [of, spender] of args[0]) s.allowed.set(low(`${to} ${of} ${from} ${spender}`), 0n); break;
    case "multicall": for (const data of args[0]) logs.push(...run(s, { from, to, data, value: 0n })); break;
    case "setApprovalForAll": logs.push({ address: low(to), topics: [FOR_ALL, topic(from), topic(args[0])], data: word(args[1] ? 1n : 0n) }); break;
    case "safeTransferFrom": logs.push({ address: low(to), topics: [TRANSFER, topic(args[0]), topic(args[1]), word(args[2])], data: "0x" }); break;
    case "transferFrom": add(s.allowed, low(`${to} ${args[0]} ${from}`), -(args[2] as bigint)); moves(s, logs, to, args[0], args[1], args[2]); break;
    case "withdraw": add(s.held, `${low(WETH)} ${low(from)}`, -(args[0] as bigint)); moves(s, logs, COIN, to, from, args[0]); break;
    case "swap": {
      const [gives, amount, gets, back] = args as [string, bigint, string, bigint];
      if (low(gives) !== COIN) {
        // A share goes back without an allowance.
        if (low(gives) !== SHARE) add(s.allowed, low(`${gives} ${from} ${to}`), -amount);
        moves(s, logs, gives, from, to, amount);
      }
      if (low(gets) === COIN) add(s.coin, low(to), back); else add(s.held, `${low(gets)} ${low(to)}`, back);
      moves(s, logs, gets, to, from, back);
    }
  }
  return logs;
}
const FOR_ALL = "0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31";
// A block as an address knows it, the newest one where it is not named.
const headOf = (host: string): bigint => chain.number - (chain.lag[host] ?? 0n);
const blockAt = (host: string, tag: unknown): Block & { number: bigint } => {
  const number = typeof tag === "string" && tag.startsWith("0x") ? BigInt(tag) : headOf(host);
  if (chain.lag[host] && number > headOf(host)) throw new Error("header not found");
  return { number, ...(chain.past.get(number) ?? { state: chain.state, count: chain.count, others: chain.others, time: chain.time }) };
};
const countIn = ({ count, others }: Pick<Block, "count" | "others">, who: string) => others.get(low(who)) ?? count;
const waitingOf = (who: string) => chain.waiting.filter((t) => chain.others.has(low(who)) ? low(t.from) === low(who) : !chain.others.has(low(t.from)));
const after = (host: string, tag: unknown): State => { const s = structuredClone(blockAt(host, tag).state); if (tag === "pending" && !chain.lag[host]) for (const tx of chain.waiting) try { run(s, tx); } catch {} return s; };

export function mine(): void {
  chain.past.set(chain.number, { state: structuredClone(chain.state), count: chain.count, others: new Map(chain.others), time: chain.time });
  chain.number++;
  chain.time = Math.max(chain.time, now());
  chain.first?.();
  chain.first = undefined;
  for (const tx of chain.waiting.splice(0)) {
    const before = structuredClone(chain.state);
    try { logsNow().push(...run(chain.state, tx)); } catch { chain.state = before; chain.failed.add(tx.hash); }
    add(chain.state.coin, low(tx.from), -21_000n * BASE_FEE);
    if (chain.others.has(low(tx.from))) chain.others.set(low(tx.from), tx.nonce + 1); else chain.count = tx.nonce + 1;
    tx.block = chain.number;
  }
}

const [DECIMALS, SYMBOL, HELD, ALLOWED, PERMITS, FEED, SIZE, OPERATOR] = ["decimals()", "symbol()", "balanceOf(address)", "allowance(address,address)", "nonces(address)", "latestRoundData()", "getL1FeeUpperBound(uint256)", "getOperatorFee(uint256)"].map(toFunctionSelector);
const uint = (...all: bigint[]) => encodeAbiParameters(all.map(() => ({ type: "uint256" as const })), all);
const revert = () => Object.assign(new Error("execution reverted"), { code: 3 });
function view(s: State, { to, data }: { to: string; data: Hex }): Hex {
  const token = names[low(to)], at = (n: number) => `0x${data.slice(10 + 64 * n + 24, 74 + 64 * n)}`;
  switch (data.slice(0, 10)) {
    case DECIMALS: if (token) return uint(token[1]); break;
    case SYMBOL: return encodeAbiParameters([{ type: "string" }], [token?.[0] ?? "APES"]);
    case HELD: if (token || low(to) === APE) return uint(s.held.get(`${low(to)} ${at(0)}`) ?? 0n); break;
    case ALLOWED: if (token) return uint(s.allowed.get(`${low(to)} ${at(0)} ${at(1)}`) ?? 0n); break;
    case PERMITS: if (token) return uint(s.permits.get(`${low(to)} ${at(0)}`) ?? 0n); break;
    case FEED: return uint(1n, 2_000n * 10n ** 8n, 0n, BigInt(chain.time), 1n);
    // A tenth of a cent for a transaction, times ten.
    case SIZE: return uint(5n * 10n ** 11n);
    case OPERATOR: return uint(0n);
  }
  throw revert();
}

const blockOf = (hash: Hex) => { const block = chain.sent.find((t) => t.hash === hash)?.block ?? chain.number; return { blockNumber: toHex(block), blockHash: word(block) }; };
const answers = (host: string): Record<string, (params: any[]) => unknown> => ({
  eth_getBlockByNumber: ([tag]) => ({ number: toHex(blockAt(host, tag).number), timestamp: toHex(blockAt(host, tag).time), baseFeePerGas: toHex(BASE_FEE), gasLimit: "0x1c9c380", transactions: [] }),
  eth_getTransactionCount: ([who, tag]) => toHex(Math.max(0, countIn(blockAt(host, tag), who) - (chain.behind.has(host) ? 1 : 0)) + (tag === "pending" && !chain.lag[host] ? waitingOf(who).length : 0)),
  eth_maxPriorityFeePerGas: () => toHex(1_000_000),
  eth_getBalance: ([who, tag]) => toHex(after(host, tag).coin.get(low(who)) ?? 0n),
  eth_getCode: ([who]) => (contracts.has(low(who)) ? "0x60" : "0x"),
  eth_call: ([call, tag]) => view(after(host, tag), call),
  eth_estimateGas: ([{ from, to = null, data = "0x", value = "0x0" }, tag = "pending"]) => { run(after(host, tag), { from, to, data, value: BigInt(value) }); return toHex(100_000); },
  eth_simulateV1: ([{ blockStateCalls: [{ calls: all }] }, tag]) => {
    const s = after(host, tag);
    return [{ calls: all.map(({ from, to = null, data = "0x", value = "0x0", nonce }: any) => {
      if (nonce === undefined) return { status: "0x1", returnData: view(s, { to, data }), logs: [] };
      const before = structuredClone(s);
      try { return { status: "0x1", returnData: "0x", logs: run(s, { from, to, data, value: BigInt(value) }) }; } catch (err) {
        Object.assign(s, before);
        return { status: "0x0", returnData: "0x", logs: [], error: { message: (err as Error).message } };
      }
    }) }];
  },
  eth_sendRawTransaction: async ([raw]) => {
    const tx = parseTransaction(raw as Hex), from = await recoverTransactionAddress({ serializedTransaction: raw as never }), nonce = tx.nonce ?? 0, hash = keccak256(raw as Hex);
    if (chain.sent.some((t) => t.hash === hash)) throw new Error("already known");
    if (nonce < countIn(chain, from)) throw new Error("nonce too low");
    if (nonce > countIn(chain, from) + waitingOf(from).length) throw new Error("nonce too high");
    const signed = { from, to: tx.to ?? null, data: tx.data ?? "0x", value: tx.value ?? 0n, hash, nonce, gas: tx.gas!, maxFeePerGas: tx.maxFeePerGas!, maxPriorityFeePerGas: tx.maxPriorityFeePerGas ?? 0n } as Signed;
    const other = waitingOf(from).find((t) => t.nonce === nonce), more = (is: bigint, was: bigint) => is * 10n >= was * 11n && is > was;
    if (other && !(more(signed.maxFeePerGas, other.maxFeePerGas) && more(signed.maxPriorityFeePerGas, other.maxPriorityFeePerGas))) throw new Error("replacement transaction underpriced");
    chain.sent.push(signed);
    chain.waiting = [...chain.waiting.filter((t) => t !== other), signed].sort((a, b) => a.nonce - b.nonce);
    if (chain.mines) mine();
    return hash;
  },
  eth_getTransactionByHash: ([hash]) => {
    const tx = chain.sent.find((t) => t.hash === hash);
    return tx ? { hash, blockNumber: null, from: tx.from, to: tx.to, value: toHex(tx.value), input: tx.data, nonce: toHex(tx.nonce), gas: toHex(tx.gas), type: "0x2", chainId: "0x2105" } : null;
  },
  eth_getLogs: ([{ blockHash, address, topics }]) => (chain.logs.get(BigInt(blockHash)) ?? []).filter((l) => l.address === low(address) && topics.every((t: string | null, i: number) => !t || low(l.topics[i] ?? "") === low(t)))
    .map((l, i) => ({ ...l, blockHash, blockNumber: toHex(BigInt(blockHash)), transactionHash: blockHash, transactionIndex: "0x0", logIndex: toHex(i), removed: false })),
  eth_getTransactionReceipt: ([hash]) => (!chain.sent.some((t) => t.hash === hash && t.block !== undefined && t.block <= headOf(host)) ? null : { transactionHash: hash, status: chain.failed.has(hash) ? "0x0" : "0x1", gasUsed: toHex(21_000), effectiveGasPrice: toHex(BASE_FEE), l1Fee: "0x1", logs: [], ...blockOf(hash), type: "0x2" }),
});

// From now on the money wallet's Base is this one. The coin costs $2,000, cbETH
// $2,200, and nobody has a price for a share.
export function up(): void {
  ahead = 0;
  Date.now = () => clock() + ahead;
  Object.assign(chain, { time: now(), number: 1_000n, count: 0, others: new Map(), state: nobody(), waiting: [], mines: true, sent: [], instead: {}, asked: [], failed: new Set(), behind: new Set(), lag: {}, keeps: new Set(), past: new Map(), logs: new Map(), first: undefined });
  forgetPrices();
  money.networks({ 8453: { urls: HOSTS.map((host) => `https://${host}`) } });
  for (const host of HOSTS) {
    const own = answers(host);
    serves(host, 8453, Object.fromEntries(Object.keys(own).map((method) => [method, (params: any[]) => {
      chain.asked.push(`${host} ${method}`);
      return chain.instead[method] ? chain.instead[method]!(params, host) : own[method]!(params);
    }])));
  }
  web.hosts["api.coingecko.com"] = (_, url) => {
    const token = url.searchParams.get("contract_addresses");
    return token === null ? { ethereum: { usd: 2_000 } } : token === low(CBETH) ? { [token]: { usd: 2_200 } } : {};
  };
  web.hosts["coins.llama.fi"] = () => ({ coins: {} });
}
export function down(): void {
  Date.now = clock;
  for (const host of [...HOSTS, "api.coingecko.com", "coins.llama.fi"]) delete web.hosts[host];
  forgetPrices();
}
export const gives = (who: string, { usdc = 0n, coin = 0n, cbeth = 0n }: { usdc?: bigint; coin?: bigint; cbeth?: bigint }): void => {
  add(chain.state.coin, low(who), coin);
  add(chain.state.held, `${low(USDC)} ${low(who)}`, usdc);
  add(chain.state.held, `${low(CBETH)} ${low(who)}`, cbeth);
};
