import { decodeAbiParameters, type Hex } from "viem";
import type { BalanceDiff, SimulationResult, Address } from "./types.ts";
import { readTenderlyKey } from "./keychain.ts";
import { withTimeout } from "./promise.ts";
import { getTokenMeta } from "./token-meta.ts";
import { getKnownChain } from "./chains.ts";
import { shortName } from "./message.ts";

export interface SimInput {
  chainId: number;
  from: string;
  to: string | null;
  data: string;
  value?: string;
  gas?: string;
}

export interface SimConfig {
  account?: string;
  project?: string;
}

let creds: { account: string; project: string; key: string } | null = null;

async function loadCreds(cfg: SimConfig = {}): Promise<typeof creds> {
  if (creds) return creds;
  let account = cfg.account ?? process.env.TENDERLY_USER ?? process.env.TENDERLY_ACCOUNT;
  let project = cfg.project ?? process.env.TENDERLY_PROJECT;
  if (!account || !project) {
    const { getConfig } = await import("./config.ts");
    const k = await getConfig();
    account = account ?? k.tenderlyAccount;
    project = project ?? k.tenderlyProject;
  }
  if (!account || !project) return null;
  const key = await readTenderlyKey();
  creds = { account, project, key };
  return creds;
}

export async function simulate(input: SimInput, cfg: SimConfig = {}): Promise<SimulationResult> {
  // Hot chains and bundled chains without Tenderly support skip the call
  // entirely. Without this, every send on a non-Tenderly chain pays the full
  // 15s + 8s timeout cycle and the popup hangs on "simulating...".
  const chain = getKnownChain(input.chainId);
  if (chain && chain.capabilities.simulation !== "tenderly") {
    return { ok: false, reason: "no simulation available for this chain", diffs: [] };
  }
  const c = await loadCreds(cfg);
  if (!c) {
    return {
      ok: false,
      reason: "tenderly account/project not configured",
      diffs: [],
    };
  }
  const url = `https://api.tenderly.co/api/v1/account/${c.account}/project/${c.project}/simulate`;
  const body = {
    network_id: String(input.chainId),
    from: input.from,
    to: input.to,
    input: input.data,
    value: input.value ?? "0",
    gas: input.gas ? Number(input.gas) : 8_000_000,
    gas_price: "0",
    save: false,
    save_if_fails: false,
    // Only "full" mode returns the logs and the balance diff that the predicted
    // balances are read from. They make opaque router calls (Uniswap Universal
    // Router execute(), 1inch swap, etc.) readable in the popup.
    simulation_type: "full",
  };
  // Full simulation_type is slow — Uniswap V4 Universal Router swaps can take
  // 10-12s for Tenderly to fully trace. First attempt 15s. On timeout retry
  // once with 8s cap (slow path is usually a cold cache; retry typically lands
  // fast). Retry only on the literal "tenderly timeout" — other errors (4xx,
  // network, malformed JSON) shape the response immediately and shouldn't retry.
  const callTenderly = (timeoutMs: number) => withTimeout(
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Access-Key": c.key },
      body: JSON.stringify(body),
    }),
    timeoutMs,
    "tenderly timeout",
  );
  let resp: Response;
  try {
    resp = await callTenderly(15000);
  } catch (err) {
    if ((err as Error).message === "tenderly timeout") {
      console.warn("[sim] tenderly timeout on first attempt, retrying with 8s cap");
      try {
        resp = await callTenderly(8000);
      } catch (err2) {
        return { ok: false, reason: (err2 as Error).message, diffs: [] };
      }
    } else {
      return { ok: false, reason: (err as Error).message, diffs: [] };
    }
  }
  if (!resp.ok) {
    return {
      ok: false,
      reason: `tenderly ${resp.status} ${resp.statusText}`,
      diffs: [],
    };
  }
  const json = (await resp.json()) as TenderlyResponse;
  const tx = json.transaction;
  const ok = tx?.status === true && (json.simulation?.status ?? true);
  const diffs = ok ? await diffsFromLogs(input.chainId, input.from as Address, json) : [];
  return {
    ok,
    reason: tx?.error_message && shortName(String(tx.error_message), 200),
    gasUsed: tx?.gas_used !== undefined ? String(tx.gas_used) : undefined,
    diffs,
    raw: json,
  };
}

interface TenderlyLog {
  raw?: { address?: string; topics?: string[]; data?: string };
  name?: string;
}

interface TenderlyBalanceDiff {
  address?: string;
  original?: string;
  dirty?: string;
  is_miner?: boolean;
}

interface TenderlyResponse {
  transaction?: {
    status?: boolean;
    gas_used?: number;
    error_message?: string;
    transaction_info?: { logs?: TenderlyLog[]; balance_diff?: TenderlyBalanceDiff[] };
  };
  simulation?: { status?: boolean };
}

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

const TRANSFER_SINGLE_TOPIC = "0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62";
const TRANSFER_BATCH_TOPIC = "0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb";

// What a log says that moved: how much of a token, or of one id of an NFT.
function movedIn(topics: string[], data: Hex): { from: string; to: string; what: { id?: bigint; amount: bigint }[] } | null {
  const [topic, a, b, c] = topics.map((t) => t.toLowerCase());
  const address = (t: string | undefined) => `0x${(t ?? "").slice(-40)}`;
  if (topic === TRANSFER_TOPIC && topics.length === 3) return { from: address(a), to: address(b), what: [{ amount: data.length > 2 ? BigInt(data.slice(0, 66)) : 0n }] };
  if (topic === TRANSFER_TOPIC && topics.length === 4) return { from: address(a), to: address(b), what: [{ id: BigInt(c!), amount: 1n }] };
  if (topic === TRANSFER_SINGLE_TOPIC && topics.length === 4) {
    const [id, amount] = decodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], data);
    return { from: address(b), to: address(c), what: [{ id, amount }] };
  }
  if (topic === TRANSFER_BATCH_TOPIC && topics.length === 4) {
    const [ids, amounts] = decodeAbiParameters([{ type: "uint256[]" }, { type: "uint256[]" }], data);
    return { from: address(b), to: address(c), what: ids.map((id, i) => ({ id, amount: amounts[i] ?? 0n })) };
  }
  return null;
}

function shortId(id: bigint): string {
  const text = id.toString();
  return text.length > 12 ? `${text.slice(0, 6)}...${text.slice(-4)}` : text;
}

async function diffsFromLogs(chainId: number, user: Address, json: TenderlyResponse): Promise<BalanceDiff[]> {
  const logs = json.transaction?.transaction_info?.logs ?? [];
  const me = user.toLowerCase();
  // Signed delta per token and id (positive = received, negative = sent).
  const moved = new Map<string, { token: string; id?: bigint; delta: bigint }>();
  for (const { raw } of logs) {
    const token = raw?.address?.toLowerCase();
    if (!raw?.topics || !token) continue;
    let log: ReturnType<typeof movedIn> = null;
    try {
      log = movedIn(raw.topics, (raw.data ?? "0x") as Hex);
    } catch {
      // not what its topic says
    }
    if (!log || log.from === log.to) continue;
    for (const { id, amount } of log.what) {
      const delta = (log.to === me ? amount : 0n) - (log.from === me ? amount : 0n);
      if (delta === 0n) continue;
      const key = `${token}:${id ?? ""}`;
      moved.set(key, { token, id, delta: (moved.get(key)?.delta ?? 0n) + delta });
    }
  }
  const tokenDiffs: BalanceDiff[] = await Promise.all(
    [...moved.values()].filter((m) => m.delta !== 0n).map(async ({ token, id, delta }) => {
      const meta = await getTokenMeta(chainId, token as Address).catch(() => null);
      if (id !== undefined) return { token, symbol: `${meta?.symbol ?? "unknown NFT"} #${shortId(id)}`, decimals: 0, delta: delta.toString() };
      return meta?.decimals !== undefined
        ? { token, symbol: meta.symbol ?? "of an unknown token", decimals: meta.decimals, delta: delta.toString() }
        : { token, symbol: `base units of ${meta?.symbol ?? "an unknown token"}`, decimals: 0, delta: delta.toString() };
    }),
  );
  // Native ETH balance change. ETH receipts via low-level transfer don't emit
  // Transfer logs, so the only way to know if a swap delivered ETH to the user
  // is Tenderly's `balance_diff[]`. Subtract gas cost is NOT done here because
  // sim runs at gas_price=0 (no fees deducted), so the diff is pure value flow.
  const balanceDiffs = json.transaction?.transaction_info?.balance_diff ?? [];
  for (const bd of balanceDiffs) {
    if (!bd.address || bd.is_miner) continue;
    if (bd.address.toLowerCase() !== me) continue;
    try {
      const orig = BigInt(bd.original ?? "0");
      const dirty = BigInt(bd.dirty ?? "0");
      const delta = dirty - orig;
      if (delta === 0n) continue;
      const meta = await getTokenMeta(chainId, "native").catch(() => null);
      tokenDiffs.unshift({
        token: "native",
        symbol: meta?.symbol ?? "ETH",
        decimals: 18,
        delta: delta.toString(),
      });
    } catch {
      // skip malformed
    }
  }
  return tokenDiffs;
}
