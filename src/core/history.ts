import type { ActivityItem, Address, Hex } from "./types.ts";
import { getKnownChain } from "./chains.ts";
import { alike, ownAddresses, paidBefore } from "./lookalike.ts";
import { moneyToken } from "./money/networks.ts";
import { findHistory, type FoundTx } from "./history-sources.ts";
import { getTokenMeta, getContractLabel } from "./token-meta.ts";
import { describeTx } from "./decode-tx.ts";
import { fmtCompact } from "./format-amount.ts";
import { fmtAddr } from "../cli/format.ts";
import { getSpamContracts } from "./balance.ts";
import { priceByAddressBatch } from "./prices.ts";
import { getArchiveClient } from "./rpc.ts";

// Some chains write a transfer log for the coin itself, as from this address
// (EIP-7708).
const ETH_ITSELF = "0xfffffffffffffffffffffffffffffffffffffffe";

export interface History {
  items: ActivityItem[];
  // What is missing, when no source could tell.
  note?: string;
}

export async function fetchActivity(q: { chainId: number; address: Address; limit?: number }): Promise<History> {
  const limit = q.limit ?? 25;
  const me = q.address.toLowerCase();
  const { found, note } = await findHistory({ chainId: q.chainId, address: q.address, limit });
  const items: ActivityItem[] = [];
  const withTransfer = new Set(found.transfers.filter((t) => t.token.toLowerCase() !== ETH_ITSELF).map((t) => t.hash.toLowerCase()));
  const byHash = new Map(found.txs.map((t) => [t.hash.toLowerCase(), t]));
  for (const tx of found.txs) {
    const from = tx.from.toLowerCase();
    const direction: ActivityItem["direction"] = from !== me ? "in" : tx.to?.toLowerCase() === me ? "self" : "out";
    const isContract = tx.input === undefined || tx.input.length > 2;
    // An incoming contract call that brought tokens: the row of the transfer
    // already says so.
    if (isContract && direction === "in" && withTransfer.has(tx.hash.toLowerCase())) continue;
    items.push({
      hash: tx.hash as Hex,
      blockNumber: tx.block,
      timestamp: tx.at,
      from: tx.from as Address,
      to: tx.to as Address | null,
      value: tx.value,
      direction,
      kind: isContract ? "contract" : "native",
    });
  }
  for (const t of found.transfers) {
    let value: string;
    try {
      const big = BigInt(t.value);
      // Reject obviously fake/scam Transfer events: V4 hooks and other
      // malicious contracts can emit Transfer to the user with absurd values
      // (10^300+) to spoof the in/out side of a swap. Anything > 10^36 raw
      // (1 trillion units even at 24 decimals) is not a real balance.
      if (big > 10n ** 36n) continue;
      value = big.toString();
    } catch { continue; }
    const native = t.token.toLowerCase() === ETH_ITSELF;
    // What the transaction itself sends along is in its own row already.
    const own = native ? byHash.get(t.hash.toLowerCase()) : undefined;
    if (own && own.from.toLowerCase() === t.from.toLowerCase() && BigInt(own.value) === BigInt(value)) continue;
    items.push({
      hash: t.hash as Hex,
      blockNumber: t.block,
      timestamp: t.at,
      from: t.from as Address,
      to: t.to as Address,
      value,
      ...(native ? {} : { token: t.token }),
      direction: t.from.toLowerCase() === me ? "out" : "in",
      kind: native ? "native" : "erc20",
    });
  }
  // What is not in a block yet is the newest.
  const height = (it: ActivityItem) => it.blockNumber || Number.MAX_SAFE_INTEGER;
  items.sort((a, b) => height(b) - height(a));
  // Enrich the top N items with semantic descriptions + token meta so the TUI
  // can show "approve USDC -> Permit2" instead of "0 ETH" / "tok". Capped to
  // avoid blowing latency on long histories, but never in the middle of a
  // transaction: its transfers say what it did.
  const last = items[limit - 1]?.hash;
  const sliced = items.filter((it, i) => i < limit || it.hash === last);
  // Pre-warm token metadata cache for every distinct ERC20 we'll touch in
  // either enrichItems or groupAndEnrich. With the in-flight dedupe in
  // getTokenMeta, this collapses N concurrent identical RPCs into one.
  const tokenSet = new Set<string>();
  for (const it of sliced) {
    if (it.kind === "erc20" && it.token) tokenSet.add(it.token.toLowerCase());
  }
  await Promise.all([...tokenSet].map((t) => getTokenMeta(q.chainId, t as Address).catch(() => null)));
  await enrichItems(q.chainId, sliced, found.txs);
  // Final pass: fold ERC20 log rows into outgoing contract rows so the user
  // sees one consolidated "Swap X for Y on Router" line instead of contract +
  // N transfer logs. Runs AFTER enrichItems so contract rows already have
  // their semantic baseline; we just upgrade the description with real diffs.
  const grouped = await groupAndEnrich(q.chainId, sliced, me);
  // Address-poisoning pass: an attacker grinds a vanity address whose first
  // and/or last 6 hex chars match a recent recipient of OURS, or one of our wallets, then sends a
  // tiny inbound (1 wei native or 0 USDC) so the spoofed address pollutes
  // history. Next time the user copy-pastes from history they pick the wrong
  // address. Mark these as dust so the home view hides them.
  const [own, paid] = await Promise.all([ownAddresses(), paidBefore(q.chainId)]);
  const mine = new Set(found.txs.filter((tx) => tx.from.toLowerCase() === me).map((tx) => tx.hash.toLowerCase()));
  // Any token can write a transfer in the name of this wallet, only not the ones
  // whose code is known: with a signature, somebody else hands those in.
  const real = (it: ActivityItem) => it.kind !== "erc20" || mine.has(it.hash.toLowerCase()) || (!isNothing(it) && !!it.token && !!moneyToken(q.chainId, it.token));
  return { items: markPoisonAttempts(grouped, [...own.map((it) => it.address), ...paid].map((it) => it.toLowerCase()), real).slice(0, limit), note };
}

const isNothing = (it: ActivityItem): boolean => it.kind === "erc20" && /^0*$|^0x0*$/.test(it.value);

function isSmallInbound(it: ActivityItem): boolean {
  try {
    const v = BigInt(it.value);
    if (v === 0n) return true;
    if (it.kind === "native") return v < 100_000_000_000_000n; // < 0.0001 ETH
    if (it.kind === "erc20") {
      const dec = it.decimals ?? 18;
      // 0.01 token units cap. 0.01 USDC = 10_000 (6dec); 0.01 USDT = 10_000 (6dec).
      const threshold = 10n ** BigInt(Math.max(0, dec - 2));
      return v < threshold;
    }
  } catch { /* fall through */ }
  return false;
}

function similarToAny(addr: string, refs: Set<string>): { hit: boolean; chars: number } {
  if (!addr) return { hit: false, chars: 0 };
  const lower = addr.toLowerCase();
  if (refs.has(lower)) return { hit: false, chars: 0 };
  const head = lower.slice(2);
  const tail = lower.slice(-8);
  let bestChars = 0;
  for (const ref of refs) {
    const rh = ref.slice(2);
    const rt = ref.slice(-8);
    let h = 0;
    while (h < head.length && h < rh.length && head[h] === rh[h]) h++;
    let t = 0;
    while (t < tail.length && t < rt.length && tail[tail.length - 1 - t] === rt[rt.length - 1 - t]) t++;
    bestChars = Math.max(bestChars, h, t);
  }
  return { hit: bestChars >= 3, chars: bestChars };
}

function markPoisonAttempts(items: ActivityItem[], known: string[], real: (it: ActivityItem) => boolean): ActivityItem[] {
  const recipients = new Set<string>();
  for (const it of items) {
    if (it.direction === "out" && it.to && real(it)) recipients.add(it.to.toLowerCase());
  }
  const hasRecentSends = recipients.size > 0;
  for (const address of known) if (address) recipients.add(address);
  for (const it of items) {
    const faked = it.direction === "out" && !real(it);
    if (!faked && (it.direction !== "in" || !(it.isDust || isSmallInbound(it)))) continue;
    const other = faked ? it.to : it.from;
    if (!other) continue;
    // Two ways to flag as poison:
    //  1. Sender address shares 3+ leading or trailing hex chars with one of our
    //     recent outbound recipients or our own wallets (vanity-grind poisoning).
    //  2. Tiny inbound that arrives while we're actively sending (blind dust
    //     spray that polluters fan out to anyone with recent activity).
    // One that names an amount may still be real, so it has to be alike at both ends.
    const sim = faked && !isNothing(it) && ![...recipients].some((known) => alike(other, known)) ? { hit: false, chars: 0 } : similarToAny(other, recipients);
    if (sim.hit) {
      it.isDust = true;
      it.description = `${it.description ?? ""} [poison ${sim.chars}-char match]`.trim();
    } else if (faked ? isNothing(it) : hasRecentSends && !it.isDust) {
      it.isDust = true;
      it.description = `${it.description ?? ""} [dust spray]`.trim();
    }
  }
  return items;
}

async function enrichItems(chainId: number, items: ActivityItem[], txs: FoundTx[]): Promise<void> {
  const txByHash = new Map(txs.map((tx) => [tx.hash.toLowerCase(), tx]));
  // Pre-collect incoming ERC20 tokens that are candidates for the no-price
  // spam check. Tokens on the Alchemy spam list and self-mints are already
  // obviously spam, no need to spend a price call on them.
  const candidateTokens = new Set<string>();
  for (const it of items) {
    if (it.kind === "erc20" && it.direction === "in" && it.token) {
      candidateTokens.add(it.token.toLowerCase());
    }
  }
  // Spam list + price batch are independent: kick them off in parallel. The
  // price batch may include tokens we'll later discover are on the spam list,
  // but priceByAddressBatch's miss-cache absorbs the extra cost.
  const [spam, priceMap] = await Promise.all([
    getSpamContracts(chainId).catch(() => new Set<string>()),
    candidateTokens.size > 0
      ? priceByAddressBatch(chainId, [...candidateTokens]).catch(() => new Map<string, number | null>())
      : Promise.resolve(new Map<string, number | null>()),
  ]);
  await Promise.all(items.map(async (it) => {
    if (it.kind === "erc20" && it.token) {
      const meta = await getTokenMeta(chainId, it.token as Address).catch(() => null);
      if (meta?.symbol) it.symbol = meta.symbol;
      if (meta?.decimals !== undefined) it.decimals = meta.decimals;
      // Spam filtering for incoming ERC20s. Four heuristics layered:
      //   1) Alchemy-known spam contract → isDust (airdrop spam)
      //   2) Token contract self-mints to user (from === token) → isDust
      //      (canonical spam pattern: scam tokens mint directly to victims)
      //   3) No USD price + has metadata → isDust (legit airdrops have prices,
      //      scams that go through the trouble of looking real don't trade)
      //   4) Microscopic value (< 1 unit at resolved decimals) → isDust
      // Outgoing transfers are the user's own tx , keep regardless.
      if (it.direction === "in") {
        const tokenLc = it.token.toLowerCase();
        if (spam.has(tokenLc)) {
          it.isDust = true;
        } else if (it.from.toLowerCase() === tokenLc) {
          it.isDust = true;
        } else {
          const dec = meta?.decimals ?? 18;
          const minUnit = 10n ** BigInt(Math.max(dec - 6, 0));
          try {
            if (BigInt(it.value) < minUnit) {
              it.isDust = true;
            } else if (meta) {
              // Has metadata but no USD price → likely spam airdrop wearing
              // a real-looking symbol. Lookup served from the pre-batched
              // priceMap above (one HTTP call covers all tokens).
              const px = priceMap.get(it.token.toLowerCase());
              if (px === null || px === undefined) it.isDust = true;
            }
          } catch {
            it.isDust = true;
          }
        }
      }
      return;
    }
    if (it.kind === "contract") {
      const tx = txByHash.get(it.hash.toLowerCase());
      const data = tx?.input as Hex | undefined;
      const sem = data && await describeTx({ chainId, to: it.to, data, value: it.value }).catch(() => null);
      if (sem) {
        it.description = sem.description;
        it.semanticKind = sem.kind;
        if (sem.token?.symbol) it.symbol = sem.token.symbol;
        if (sem.token?.decimals) it.decimals = sem.token.decimals;
      } else if (it.to) {
        it.description = `Call ${getContractLabel(chainId, it.to) ?? fmtAddr(it.to, 4)}`;
        it.semanticKind = "contract";
      }
    }
  }));
}

// Fold ERC20 log rows into the outgoing contract row in the same tx so the
// user sees a single consolidated "Swap X TOKEN for Y TOKEN on Router" line.
// The sources give us the on-chain transfers after the fact, which we treat
// as the ground-truth balance diff (Tenderly equivalent at signing time, but
// retroactive). Skips:
//   - incoming contract rows (already deduped earlier; ERC20 log is the row)
//   - rows where describeTx already gave a specific description
//     (approve/transfer/etc , overwriting would hide the recipient/spender)
//   - native-only contract calls (no logs to fold)
//   - txs where both sides resolve to the same delta (self-transfers etc)
const GENERIC_KINDS = new Set(["execute", "multicall", "contract"]);
// What was, stays: asked once.
const balances = new Map<string, bigint>();
async function balanceAt(chainId: number, address: Address, blockNumber: bigint): Promise<bigint> {
  const key = `${chainId} ${address} ${blockNumber}`;
  const known = balances.get(key);
  if (known !== undefined) return known;
  const found = await (await getArchiveClient(chainId)).getBalance({ address, blockNumber });
  balances.set(key, found);
  return found;
}

async function groupAndEnrich(chainId: number, items: ActivityItem[], me: string): Promise<ActivityItem[]> {
  // Group ERC20 log items by tx hash for fast lookup.
  const logsByTx = new Map<string, ActivityItem[]>();
  for (const it of items) {
    if (it.kind !== "erc20") continue;
    const k = it.hash.toLowerCase();
    const arr = logsByTx.get(k) ?? [];
    arr.push(it);
    logsByTx.set(k, arr);
  }
  // Coin that came back within a call of ours, where the chain logs that.
  const coinBack = new Map<string, ActivityItem[]>();
  for (const it of items) {
    if (it.kind === "native" && it.direction === "in") coinBack.set(it.hash.toLowerCase(), [...(coinBack.get(it.hash.toLowerCase()) ?? []), it]);
  }
  const dropped = new Set<ActivityItem>();
  // Parallelize per-row processing so the per-tx balance-diff RPC calls
  // overlap. Each iteration only mutates its own `it` and adds to the shared
  // `dropped` Set; Set.add is sync and JS is single-threaded, so concurrent
  // adds are safe.
  await Promise.all(items.map(async (it) => {
    if (it.kind !== "contract" || it.direction !== "out") return;
    // For specific descriptions like "Transfer 0.5 USDC to 0xabc" or
    // "Approve unlimited USDC to Permit2", keep the description as-is but
    // STILL drop matching ERC20 log rows from the same tx, since they're
    // already represented in the description. Without this dedup, USDC.permit
    // and similar combo calls show as "Approve" + a duplicate raw log row.
    if (it.semanticKind && !GENERIC_KINDS.has(it.semanticKind)) {
      const sameTxLogs = logsByTx.get(it.hash.toLowerCase()) ?? [];
      for (const log of sameTxLogs) dropped.add(log);
      return;
    }
    const logs = logsByTx.get(it.hash.toLowerCase());
    if (!logs || logs.length === 0) return;
    // Aggregate signed delta per token from the user's perspective.
    const perToken = new Map<string, bigint>();
    for (const log of logs) {
      const fromMe = log.from.toLowerCase() === me;
      const toMe = (log.to ?? "").toLowerCase() === me;
      if (!fromMe && !toMe) continue;
      let delta = 0n;
      try {
        const v = BigInt(log.value);
        if (fromMe) delta -= v;
        if (toMe) delta += v;
      } catch { continue; }
      if (delta === 0n) continue;
      const key = (log.token ?? "").toLowerCase();
      perToken.set(key, (perToken.get(key) ?? 0n) + delta);
    }
    // Native ETH outflow attached to the contract call (eg ETH-to-token swap)
    // doesn't appear in Transfer logs but lives in tx.value. Treat it as a
    // synthetic OUT side so V4 ETH->token swaps render as "Swap" not "Receive".
    let nativeOut = 0n;
    try {
      const v = it.value && it.value !== "0x" ? BigInt(it.value) : 0n;
      if (v > 0n) nativeOut = v;
    } catch { /* skip */ }
    if (perToken.size === 0 && nativeOut === 0n) return;
    // Pre-fetch token meta for all involved tokens so we can prefer tokens
    // WITH known metadata when picking the OUT/IN side. This defends against
    // V4 hook scams that inject Transfer events for a fake "token" (no meta)
    // alongside the real token (USDC etc). Picking the largest-delta token
    // would otherwise label a real swap as "Swap X for HUGE_SCAM".
    const metaByToken = new Map<string, { symbol: string; decimals: number } | null>();
    await Promise.all([...perToken.keys()].map(async (k) => {
      const m = await getTokenMeta(chainId, k as Address).catch(() => null);
      metaByToken.set(k, m?.symbol && m.decimals !== undefined ? { symbol: m.symbol, decimals: m.decimals } : null);
    }));
    const isReal = (k: string) => metaByToken.get(k) !== null;
    // Find the largest-magnitude OUT and IN side, preferring known tokens.
    let outKey: string | null = null, outDelta = 0n;
    let inKey: string | null = null, inDelta = 0n;
    for (const [k, d] of perToken) {
      if (d < 0n) {
        const better = outKey === null
          || (isReal(k) && !isReal(outKey))
          || (isReal(k) === isReal(outKey) && d < outDelta);
        if (better) { outKey = k; outDelta = d; }
      }
      if (d > 0n) {
        const better = inKey === null
          || (isReal(k) && !isReal(inKey))
          || (isReal(k) === isReal(inKey) && d > inDelta);
        if (better) { inKey = k; inDelta = d; }
      }
    }
    // If the chosen side is unknown (no meta), drop it , better to fall back
    // to a one-sided "Swap X via Router" than show a meaningless huge number.
    if (outKey && !isReal(outKey)) { outKey = null; outDelta = 0n; }
    if (inKey && !isReal(inKey)) { inKey = null; inDelta = 0n; }
    const venue = getContractLabel(chainId, it.to!) ?? null;
    const venueSuffix = venue ? ` on ${venue}` : "";
    // A router-labeled venue means the user's intent was a swap, even if we
    // can only see one side of the trade in logs (the receipt may have come
    // back via internal call , common for Relay, 1inch with native ETH, etc.).
    // Label outflow-only as "Swap" instead of "Send" in that case.
    const isRouterVenue = !!venue && /router|swap|aggregator/i.test(venue);
    const chain = getKnownChain(chainId);
    const nativeSym = chain?.symbol ?? "ETH";
    // V4 router USDC→ETH (and similar) unwraps WETH and sends ETH to the user
    // via internal call , no Transfer log we can see. To recover the receipt
    // amount, query the user's native balance at blockN vs blockN-1. Only do
    // this when we have a clear "missing IN side on a router swap" pattern
    // to avoid extra RPC for non-swap calls.
    const back = coinBack.get(it.hash.toLowerCase()) ?? [];
    let nativeIn = back.reduce((sum, b) => sum + BigInt(b.value), 0n);
    if (nativeIn === 0n && outKey && !inKey && nativeOut === 0n && isRouterVenue) {
      try {
        const blockNum = BigInt(it.blockNumber);
        const [before, after] = await Promise.all([
          balanceAt(chainId, me as Address, blockNum - 1n),
          balanceAt(chainId, me as Address, blockNum),
        ]);
        const diff = after - before;
        // Positive diff = received ETH (gas paid is small on L2, accept the
        // few-thousand-wei skew rather than spending a getTransactionReceipt
        // call to subtract it precisely).
        if (diff > 0n) nativeIn = diff;
      } catch { /* historical state unavailable; fall through */ }
    }
    const nativeInStr = nativeIn > 0n ? `${fmtCompact(nativeIn.toString(), 18)} ${nativeSym}` : null;
    const fmtSide = (key: string, raw: bigint): string => {
      const meta = metaByToken.get(key);
      // Without its decimals the amount is not known.
      if (!meta) return "an unknown token";
      const abs = raw < 0n ? -raw : raw;
      return `${fmtCompact(abs.toString(), meta.decimals)} ${meta.symbol}`;
    };
    const nativeStr = nativeOut > 0n ? `${fmtCompact(nativeOut.toString(), 18)} ${nativeSym}` : null;
    if (outKey && inKey) {
      it.description = `Swap ${fmtSide(outKey, outDelta)} for ${fmtSide(inKey, inDelta)}${venueSuffix}`;
      for (const log of logs) {
        const key = (log.token ?? "").toLowerCase();
        if (key === outKey || key === inKey) dropped.add(log);
      }
    } else if (nativeStr && inKey) {
      // Native ETH -> ERC20 (V4 router style)
      it.description = `Swap ${nativeStr} for ${fmtSide(inKey, inDelta)}${venueSuffix}`;
      for (const log of logs) if ((log.token ?? "").toLowerCase() === inKey) dropped.add(log);
    } else if (outKey && nativeStr) {
      // Unusual: user sent both ERC20 + ETH to the contract; surface both.
      it.description = `Send ${fmtSide(outKey, outDelta)} + ${nativeStr}${venueSuffix}`;
      for (const log of logs) if ((log.token ?? "").toLowerCase() === outKey) dropped.add(log);
    } else if (outKey && nativeInStr) {
      // Common V4 case: swap USDC->ETH where the receipt is via internal call,
      // recovered via the balance-diff query above.
      it.description = `Swap ${fmtSide(outKey, outDelta)} for ${nativeInStr}${venueSuffix}`;
      for (const b of back) dropped.add(b);
      for (const log of logs) if ((log.token ?? "").toLowerCase() === outKey) dropped.add(log);
    } else if (outKey) {
      const outStr = fmtSide(outKey, outDelta);
      it.description = isRouterVenue
        ? `Swap ${outStr}${venueSuffix}`
        : `Send ${outStr}${venueSuffix}`;
      for (const log of logs) if ((log.token ?? "").toLowerCase() === outKey) dropped.add(log);
    } else if (inKey) {
      // ERC20 inflow only (no outflow we can see), likely a withdraw/claim.
      const inStr = fmtSide(inKey, inDelta);
      it.description = isRouterVenue
        ? `Swap for ${inStr}${venueSuffix}`
        : `Receive ${inStr}${venueSuffix}`;
      for (const log of logs) if ((log.token ?? "").toLowerCase() === inKey) dropped.add(log);
    } else if (nativeStr) {
      // Plain native send to a contract (no logs)
      it.description = isRouterVenue
        ? `Swap ${nativeStr}${venueSuffix}`
        : `Send ${nativeStr}${venueSuffix}`;
    }
  }));
  return dropped.size === 0 ? items : items.filter((it) => !dropped.has(it));
}
