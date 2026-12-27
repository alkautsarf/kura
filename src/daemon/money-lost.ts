import type { AgentsEntry } from "../core/agents.ts";
import { behind } from "../core/money/item.ts";
import { holdUntil, over, setRule, slotOf } from "../core/money/ledger.ts";
import { moneyToken } from "../core/money/networks.ts";
import { centsOf, tokenOf } from "../core/money/price.ts";
import type { Item, Open } from "../core/money/types.ts";
import type { Address } from "../core/types.ts";
import { agreed, allowanceAt, nameOf, unsureWords } from "./money-chain.ts";
import { aroundOf, type State } from "./money.ts";
import { Refusal } from "./refusal.ts";

// When the count was lost: what the log and the networks still know.

export const isLost = ({ item, wallet, looks }: Pick<State, "item" | "wallet" | "looks">): boolean => typeof item === "string" || item.address !== wallet.address || behind(item, looks.map((l) => [l.chainId, l.count])).length > 0;

const pairOf = ([, chain, token, spender]: Open) => `${chain} ${token} ${spender}`.toLowerCase();

// What a line of the log holds, as the count had it. The fee is in the amount, so
// a transaction with an approval holds no more than its number.
function heldBy({ chainId = 0, allowed, did, until, nonce, usd = 0 }: AgentsEntry): Open[] {
  const cents = Math.round(usd * 100);
  if (did === "signed") {
    if (until === undefined) return [];
    return [allowed ? ["p", chainId, ...allowed, cents, until, ...(nonce === undefined ? [] as [] : [nonce] as [number])] : ["s", chainId, "", "", "1", cents, until]];
  }
  return [
    ...(cents && nonce !== undefined ? [["t", chainId, "", "", "0", allowed ? 1 : cents, nonce] as Open] : []),
    ...(allowed ? [(until === undefined ? ["a", chainId, ...allowed, cents, nonce ?? -1] : ["s", chainId, ...allowed, cents, until]) as Open] : []),
  ];
}

// The count anew: off, with all that is still open. `all`: not without an answer
// about each approval of money, else those are open as they were logged.
export async function recovered(now: State, log: AgentsEntry[], all = true): Promise<Item> {
  const { wallet, stop } = now, { address } = wallet, counts = now.looks.map((l): [number, number] => [l.chainId, l.count]);
  const item = setRule(typeof now.item === "string" ? null : now.item, { rule: "off", on: [] }, { address, stop, now: now.now, counts, lost: true });
  const open = [...item.open];
  // What an older count knows of it too is there once, with the larger amount.
  const add = (it: Open, same = (o: Open) => o[6] === it[6] && o[4] === it[4] && pairOf(o) === pairOf(it)) => {
    const at = open.findIndex((o) => o[0] === it[0] && o[1] === it[1] && same(o));
    if (at < 0) open.push(it); else if (open[at]![5] < it[5]) open[at] = it;
  };
  let signatures: Open[] = [];
  for (const [chainId, held] of Map.groupBy(log.flatMap(heldBy), ([, chain]) => chain)) {
    const seen = now.looks.find((l) => l.chainId === chainId), asks = held.filter(([kind]) => kind === "a" || kind === "p");
    const said = seen && asks.length ? await agreed(seen, address, asks, true) : undefined, sure = typeof said === "object";
    if (all && asks.length && !seen) throw new Refusal("unreachable", `${nameOf(chainId)} does not say what is still allowed: try again in a minute`);
    if (seen && said) seen.unsure = typeof said === "string" ? said : said.unsure;
    const done = (it: Open) => (sure ? over(it, chainId, { now: now.now, count: 0, ...said }) : it[0] === "p" ? it[6] < now.now : it[6] < (seen?.count ?? Infinity));
    // By approval, what was given and can have been used by now.
    const given = new Map<string, Open[]>();
    for (const it of held) {
      const [kind, , token, , , cents, x] = it;
      if (kind === "s" ? x < now.now : kind === "t" && !(seen && x >= seen.count)) continue;
      if (kind === "s" && !token) signatures = holdUntil(signatures, chainId, cents, x);
      else if ((kind === "a" || kind === "p") && done(it)) given.set(pairOf(it), [...(given.get(pairOf(it)) ?? []), it]);
      else add(it);
    }
    for (const [pair, of] of given) {
      const [[, , token, spender]] = of as [Open], agree = sure ? said.allowance(token, spender) : undefined;
      if (agree === 0n) continue;
      const raw = agree ?? (seen && (await allowanceAt(seen, address, token, spender)));
      if (all && !raw && moneyToken(chainId, token)) throw new Refusal("unreachable", unsureWords(seen!));
      const known = open.findIndex((o) => o[0] === "a" && pairOf(o) === pair && done(o));
      // One that nobody knows about now can be as much as all of them together.
      const it: Open = raw ? ["a", chainId, token, spender, String(raw), 0, -1, sure && agree ? said.at.block : Number(seen!.block)]
        : ["a", chainId, token, spender, String(of.reduce((sum, o) => sum + BigInt(o[4]), 0n)), of.reduce((sum, o) => sum + o[5], 0), Math.max(...of.map((o) => (o[0] === "a" ? o[6] : -1)))];
      // Without a price it is asked for again before a rule is set.
      const around = seen && aroundOf(item, seen, wallet, true);
      if (raw && around) it[5] = await tokenOf(around, token as Address).then((t) => (t ? centsOf(around, t, raw) : 0)).catch(() => 0);
      if (known < 0) open.push(it); else if (BigInt(open[known]![4]) < BigInt(it[4])) open[known] = it;
    }
  }
  for (const it of signatures) add(it, (o) => !o[2] && slotOf(o[6]) === slotOf(it[6]));
  // What is on its way has a number that kura gave.
  const next = new Map(item.next);
  for (const [kind, chain, , , , , x] of open) if (kind === "t" || kind === "a") next.set(chain, Math.max(next.get(chain) ?? 0, x + 1));
  return { ...item, next: [...next], open };
}
