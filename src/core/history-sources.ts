import type { Address, Hex, KuraChainConfig } from "./types.ts";
import { getKnownChain } from "./chains.ts";
import { readEnvioToken } from "./keychain.ts";
import { ankrAdvanced, getAlchemyKeyOrNull, hasAnkrAdvanced } from "./providers.ts";
import { getClient } from "./rpc.ts";
import { readAudit } from "./audit-log.ts";
import { listWallets } from "./config.ts";

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const TIMEOUT_MS = 8_000;

export interface FoundTx {
  hash: string;
  block: number; // 0: not in a block yet
  at: number; // ms
  from: string;
  to: string | null;
  value: string;
  // Undefined: it calls something, and what could not be looked up.
  input: string | undefined;
}

// A token that went to or from the wallet. The amount is as the contract wrote
// it, so it can be nonsense.
export interface FoundTransfer {
  hash: string;
  block: number;
  at: number; // ms
  from: string;
  to: string;
  token: string;
  value: string;
}

export interface Found { txs: FoundTx[]; transfers: FoundTransfer[] }

export interface HistoryQuery {
  chainId: number;
  address: Address;
  limit: number;
}

function check(resp: Response): void {
  if (!resp.ok) throw Object.assign(new Error(`http ${resp.status}`), { status: resp.status });
}

interface Source {
  name: string;
  // Undefined: this source has nothing to do with the chain, or has no key.
  find: (q: HistoryQuery, chain: KuraChainConfig) => Promise<Found | undefined>;
}

// Each gets the newest rows of both lists, a few more than asked for: so the
// newest `limit` of the two together are complete, and so are the transfers of
// the last transaction among them.
const MARGIN = 50;
export const MOST_ROWS = 1000 - MARGIN; // Alchemy gives 1000 at a time
const SOURCES: Source[] = [
  { name: "Ankr", find: fromAnkr },
  { name: "Alchemy", find: fromAlchemy },
  { name: "HyperSync", find: fromHyperSync },
];

// A source that refused the key is left alone for a while: asking again only
// costs time and tells it the address once more.
const REFUSED_MS = 60 * 60_000;
const refused = new Map<string, number>();
export function forgetRefusals(): void {
  refused.clear();
}

// `note` says what is missing when no source answered.
export async function findHistory(asked: HistoryQuery): Promise<{ found: Found; note?: string }> {
  const q = { ...asked, limit: Math.min(asked.limit, MOST_ROWS) + MARGIN };
  const chain = getKnownChain(q.chainId);
  const silent: string[] = [];
  for (const source of chain ? SOURCES : []) {
    const key = `${source.name}:${q.chainId}`;
    if (Date.now() - (refused.get(key) ?? -Infinity) < REFUSED_MS) {
      silent.push(source.name);
      continue;
    }
    try {
      const found = await source.find(q, chain!);
      if (found) return { found };
    } catch (err) {
      silent.push(source.name);
      // Says no to this key, now and later.
      const { status } = err as { status?: number };
      if (status === 401 || status === 403) refused.set(key, Date.now());
      console.warn(`[history] ${source.name} on ${chain!.name}: ${status ? `http ${status}` : "no answer"}`);
    }
  }
  const tried = silent.length ? ` (${silent.join(", ")}: no access or no answer)` : "";
  const { missed, ...found } = await fromAudit({ ...q, limit: asked.limit });
  const gaps = missed ? ` ${missed} more could not be looked up.` : "";
  return { found, note: `${chain?.name ?? `Chain ${q.chainId}`}: only what kura sent is shown. No source lists the rest${tried}.${gaps}` };
}

// --- Ankr Advanced API -----------------------------------------------------

interface AnkrTx { hash: string; blockNumber: string; timestamp: string; from: string; to?: string | null; value?: string; input?: string }
interface AnkrTransfer { transactionHash: string; blockHeight: number; timestamp: number; fromAddress: string; toAddress?: string; contractAddress?: string; valueRawInteger?: string }

async function fromAnkr(q: HistoryQuery): Promise<Found | undefined> {
  const blockchain = await hasAnkrAdvanced(q.chainId);
  if (!blockchain) return undefined;
  const params = { address: [q.address], blockchain: [blockchain], descOrder: true, pageSize: q.limit };
  const [txs, transfers] = await Promise.all([
    ankrAdvanced<{ transactions?: AnkrTx[] }>("ankr_getTransactionsByAddress", params, TIMEOUT_MS),
    ankrAdvanced<{ transfers?: AnkrTransfer[] }>("ankr_getTokenTransfers", params, TIMEOUT_MS),
  ]);
  return {
    txs: (txs.transactions ?? []).map((t) => ({
      hash: t.hash, block: Number(t.blockNumber), at: Number(t.timestamp) * 1000,
      from: t.from, to: t.to || null, value: t.value || "0x0", input: t.input || "0x",
    })),
    transfers: (transfers.transfers ?? []).flatMap((t) => (t.contractAddress ? [{
      hash: t.transactionHash, block: t.blockHeight, at: t.timestamp * 1000,
      from: t.fromAddress, to: t.toAddress ?? "", token: t.contractAddress, value: t.valueRawInteger ?? "0",
    }] : [])),
  };
}

// Not all at once: an RPC that is asked too much at a time refuses.
async function inTurns<T, R>(list: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < list.length; i += 10) out.push(...(await Promise.all(list.slice(i, i + 10).map(work))));
  return out;
}

// --- Alchemy Transfers API -------------------------------------------------

interface AlchemyTransfer {
  hash: string; blockNum: string; from: string; to: string | null; category: string;
  rawContract?: { value?: string | null; address?: string | null };
  metadata?: { blockTimestamp?: string };
}

async function fromAlchemy(q: HistoryQuery, chain: KuraChainConfig): Promise<Found | undefined> {
  const key = chain.alchemyNetwork ? await getAlchemyKeyOrNull() : null;
  if (!key) return undefined;
  const list = async (side: "fromAddress" | "toAddress"): Promise<AlchemyTransfer[]> => {
    const resp = await fetch(`https://${chain.alchemyNetwork}.g.alchemy.com/v2/${key}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "alchemy_getAssetTransfers",
        params: [{ [side]: q.address, category: ["external", "erc20"], order: "desc", withMetadata: true, excludeZeroValue: false, maxCount: `0x${q.limit.toString(16)}` }],
      }),
    });
    check(resp);
    const json = (await resp.json()) as { result?: { transfers?: AlchemyTransfer[] } };
    if (!json.result?.transfers) throw new Error("no list");
    return json.result.transfers;
  };
  const both = await Promise.all([list("fromAddress"), list("toAddress")]);
  const me = q.address.toLowerCase();
  // What a wallet sends to itself is in both lists.
  const all = [...both[0], ...both[1].filter((t) => t.from.toLowerCase() !== me)];
  const row = (t: AlchemyTransfer) => ({ hash: t.hash, block: Number(t.blockNum), at: Date.parse(t.metadata?.blockTimestamp ?? "") || 0, from: t.from, value: t.rawContract?.value || "0x0" });
  // The list does not say what a transaction calls: ask for those of the wallet.
  const client = await getClient(q.chainId).catch(() => null);
  const external = all.filter((t) => t.category === "external").sort((a, b) => Number(b.blockNum) - Number(a.blockNum)).slice(0, q.limit);
  return {
    txs: await inTurns(external, async (t) => ({
      ...row(t), to: t.to,
      input: t.from.toLowerCase() !== me ? "0x" : await client?.getTransaction({ hash: t.hash as Hex }).then((x) => x.input, () => undefined),
    })),
    transfers: all.flatMap((t) => (t.category === "erc20" && t.rawContract?.address ? [{ ...row(t), to: t.to ?? "", token: t.rawContract.address }] : [])),
  };
}

// --- Envio HyperSync, for those who have a token ---------------------------

interface SyncPage {
  blocks?: { number?: number; timestamp?: string }[];
  logs?: { address?: string; topic0?: string; topic1?: string; topic2?: string; data?: string; block_number?: number; transaction_hash?: string }[];
  transactions?: { hash?: string; block_number?: number; from?: string; to?: string; value?: string; input?: string }[];
}

async function fromHyperSync(q: HistoryQuery, chain: KuraChainConfig): Promise<Found | undefined> {
  const base = chain.hyperSyncUrl;
  const token = base ? await readEnvioToken().catch(() => null) : null;
  if (!token) return undefined;
  const height = await fetch(`${base}/height`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  check(height);
  const me = q.address.toLowerCase();
  const padded = topicOf(me);
  const query = {
    transactions: [{ from: [me] }, { to: [me] }],
    logs: [{ topics: [[TRANSFER_TOPIC], [padded]] }, { topics: [[TRANSFER_TOPIC], [], [padded]] }],
    field_selection: {
      block: ["number", "timestamp"],
      transaction: ["hash", "block_number", "from", "to", "value", "input"],
      log: ["address", "topic0", "topic1", "topic2", "data", "block_number", "transaction_hash"],
    },
    join_mode: "JoinAll",
  };
  // About 6 months on a chain with 2 s blocks. It reads an index, so a wide
  // window costs little.
  let cursor = Math.max(0, (((await height.json()) as { height?: number }).height ?? 0) - 5_000_000);
  const pages: SyncPage[] = [];
  // Each answer is capped at about 5000 items, and a swap brings hundreds of
  // logs along, so follow next_block. Bounded for very active wallets.
  for (let page = 0; page < 12; page++) {
    let json: { data?: SyncPage[]; next_block?: number; archive_height?: number };
    try {
      const resp = await fetch(`${base}/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        body: JSON.stringify({ ...query, from_block: cursor }),
      });
      check(resp);
      json = await resp.json();
    } catch (err) {
      if (page > 0) break; // a part is better than nothing
      throw err;
    }
    pages.push(...(json.data ?? []));
    if (typeof json.next_block !== "number" || json.next_block <= cursor || json.next_block > (json.archive_height ?? 0)) break;
    cursor = json.next_block;
  }
  const at = new Map<number, number>();
  for (const b of pages.flatMap((p) => p.blocks ?? [])) if (b.number !== undefined && b.timestamp) at.set(b.number, Number(b.timestamp) * 1000);
  return {
    txs: pages.flatMap((p) => p.transactions ?? []).map((t) => ({
      hash: t.hash ?? "0x", block: t.block_number ?? 0, at: at.get(t.block_number ?? -1) ?? 0,
      from: t.from ?? "0x", to: t.to ?? null, value: t.value ?? "0x0", input: t.input ?? "0x",
    })),
    transfers: transfersIn(pages.flatMap((p) => p.logs ?? []).map((l) => ({
      token: l.address ?? "", topics: [l.topic0, l.topic1, l.topic2], data: l.data ?? "0x",
      hash: l.transaction_hash ?? "0x", block: l.block_number ?? 0, at: at.get(l.block_number ?? -1) ?? 0,
    })), me),
  };
}

// --- kura's own log --------------------------------------------------------

// What this wallet signed with kura on this chain, looked up over the RPC.
// `missed` could not be: the RPC did not answer, or never saw it.
async function fromAudit(q: HistoryQuery): Promise<Found & { missed: number }> {
  const me = q.address.toLowerCase();
  const names = new Set((await listWallets()).filter((w) => w.address.toLowerCase() === me).map((w) => w.name));
  const signed = (await readAudit({ type: "tx_signed" }))
    .filter((e) => e.payload.chainId === q.chainId && e.payload.txHash && names.has(String(e.payload.walletName)))
    .slice(-q.limit)
    .reverse();
  const client = signed.length ? await getClient(q.chainId).catch(() => null) : null;
  if (!client) return { txs: [], transfers: [], missed: signed.length };
  const looked = await inTurns(signed, async (e) => {
    const tx = await client.getTransaction({ hash: e.payload.txHash as Hex }).catch(() => null);
    return tx && { tx, at: Date.parse(e.ts) };
  });
  // A name can have belonged to another wallet before.
  const sent = looked.filter((t) => t !== null).filter(({ tx }) => tx.from.toLowerCase() === me);
  const logs = await inTurns(sent, async ({ tx, at }) => {
    if (!tx.blockNumber) return [];
    const receipt = await client.getTransactionReceipt({ hash: tx.hash }).catch(() => null);
    return (receipt?.logs ?? []).map((l) => ({ token: l.address, topics: l.topics, data: l.data, hash: tx.hash, block: Number(tx.blockNumber), at }));
  });
  return {
    missed: looked.filter((t) => t === null).length,
    txs: sent.map(({ tx, at }) => ({ hash: tx.hash, block: Number(tx.blockNumber ?? 0), at, from: tx.from, to: tx.to, value: `0x${tx.value.toString(16)}`, input: tx.input })),
    transfers: transfersIn(logs.flat(), me),
  };
}

const topicOf = (address: string) => `0x${address.slice(2).padStart(64, "0")}`;

// The transfers to or from `me`. The rest of a transaction's logs is what
// routers do among themselves.
function transfersIn(logs: { token: string; topics: readonly (string | undefined)[]; data: string; hash: string; block: number; at: number }[], me: string): FoundTransfer[] {
  const mine = topicOf(me);
  return logs.flatMap(({ token, topics: [kind, from, to], data, ...where }) => {
    if (kind !== TRANSFER_TOPIC || !from || !to || (from.toLowerCase() !== mine && to.toLowerCase() !== mine)) return [];
    return [{ ...where, token, from: `0x${from.slice(-40)}`, to: `0x${to.slice(-40)}`, value: data === "0x" ? "0" : data }];
  });
}
