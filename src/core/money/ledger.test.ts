import { describe, expect, test } from "bun:test";
import pkg from "../../../package.json" with { type: "json" };
import { allowances, allowsMore, count, DAY, ended, fits, freeAt, lasts, left, moment, newItem, nextFree, openCents, refresh, refusal, setRule, SLOT, stillUsable, switchOff, takenLately, toAsk, usableByLog, used, without, type Setting } from "./ledger.ts";
import type { Cost, Item, Rule } from "./types.ts";

const A = "0x00000000000000000000000000000000000000aa", USDC = "0x00000000000000000000000000000000000000cc", BASE = 8453;
const S1 = "0x0000000000000000000000000000000000000001", S2 = "0x0000000000000000000000000000000000000002", S3 = "0x0000000000000000000000000000000000000003";
// The start of a slot.
const T = 1000_000 * SLOT;
const CENT = 10_000n;
const at: Setting = { address: A, stop: "", now: T, counts: [] };
const rule = (more: Partial<Rule>): Rule => ({ rule: "limit", on: [BASE], ...more });
const day20 = rule({ daily: 2000 });
const start = (to: Rule = day20) => setRule(newItem(A, "", T), to, at);
const pays = (cents: number, until?: number): Cost => ({ cents, allows: [], what: "", ...(until && { until }) });
const allows = (cents: number, spender: `0x${string}` = S1, until?: number): Cost => ({ cents, allows: [{ token: USDC, spender, raw: BigInt(cents) * CENT, cents }], what: "", ...(until && { until }) });
// At Permit2, where it ends by itself.
const lends = (cents: number, until: number): Cost => ({ cents, allows: [{ token: USDC, spender: S1, raw: BigInt(cents) * CENT, cents, until }], what: "" });
const seen = (now: number, count: number, allowance: bigint | null = 0n, permits?: bigint) => ({ now, count, allowance: () => allowance ?? undefined, permits: (): [bigint, bigint] | undefined => (permits === undefined ? undefined : [permits, permits]) });

// So much went in the slot of T.
const spent = (item: Item, cents: number) => refresh(count(item, BASE, pays(cents), T, { nonce: 0, fee: 0 }), BASE, seen(T, 1));

describe("what is signed", () => {
  test("a transaction is held until it is counted, then it went", () => {
    const signed = count(start(), BASE, pays(500), T, { nonce: 4, fee: 2 });
    expect(signed).toMatchObject({ next: [[BASE, 5]], sum: 0, open: [["t", BASE, "", "", "0", 502, 4]] });
    expect(left(signed, T)).toBe(1498);
    expect(refresh(signed, BASE, seen(T, 4))).toEqual(signed);
    expect(refresh(signed, 1, seen(T, 9))).toEqual(signed);
    const gone = refresh(signed, BASE, seen(T + 60, 5));
    expect(gone).toMatchObject({ sum: 502, slots: [[1000_000, 502]], open: [] });
    expect(left(gone, T + 60)).toBe(1498);
  });

  test("one that takes the place of another counts besides it, in one entry", () => {
    const once = count(start(), BASE, pays(500), T, { nonce: 4, fee: 2 });
    const twice = count(once, BASE, pays(100), T, { nonce: 4, fee: 3 });
    expect(twice).toMatchObject({ next: [[BASE, 5]], open: [["t", BASE, "", "", "0", 605, 4]] });
  });

  test("what can be used until later is held until its end, and went then", () => {
    const signed = count(count(start(), BASE, pays(500, T + 3600), T), BASE, pays(100, T + 3650), T);
    // What lies at Permit2 can be taken back, so it is known which one it is.
    const allowed = refresh(count(start(), BASE, lends(600, T + 3650), T, { nonce: 0, fee: 0 }), BASE, seen(T + 10, 1));
    for (const [item, ...of] of [[signed, "", "", "2"], [allowed, USDC, S1, "6000000"]] as [Item, string, string, string][]) {
      expect(item).toMatchObject({ sum: 0, slots: [], open: [["s", BASE, ...of, 600, T + 3650]] });
      expect(refresh(item, BASE, seen(T + 3650, 1)).open).toHaveLength(1);
      // However late that is seen.
      for (const now of [T + 3651, T + DAY]) expect(refresh(item, BASE, seen(now, 1))).toMatchObject({ sum: 600, slots: [[1000_002, 600]], open: [] });
      expect(refresh(item, BASE, seen(T + 3 * DAY, 1))).toMatchObject({ sum: 600, slots: [], open: [] });
    }
    // Also when nobody knows whether its transaction was ever counted.
    expect(refresh(count(start(), BASE, lends(500, T + 60), T, { nonce: 0, fee: 0 }), BASE, seen(T + 61, 0))).toMatchObject({ slots: [[1000_000, 500]], open: [["t", BASE, "", "", "0", 0, 0]] });
  });

  test("an allowance is held until it is used or taken back, and its fee with the transaction", () => {
    let item = count(start(), BASE, allows(1000), T, { nonce: 0, fee: 1 });
    expect(item.open).toEqual([["t", BASE, "", "", "0", 1, 0], ["a", BASE, USDC, S1, "10000000", 1000, 0]]);
    expect(toAsk(item, BASE, { now: T, count: 0 })).toEqual([]);
    expect(toAsk(item, BASE, { now: T, count: 1 })).toEqual([item.open[1]!]);
    item = refresh(item, BASE, seen(T, 1, 1000n * CENT));
    expect(used(item, T)).toEqual({ day: 1001, all: 1001 });
    // Three days later all of it is still held, and the fee is free again.
    item = refresh(item, BASE, seen(T + 3 * DAY, 1, null));
    expect(used(item, T + 3 * DAY)).toEqual({ day: 1000, all: 1001 });
    item = refresh(item, BASE, seen(T + 3 * DAY, 1, 1n));
    expect(item.open).toEqual([["a", BASE, USDC, S1, "1", 1, 0]]);
    expect(used(item, T + 3 * DAY)).toEqual({ day: 1000, all: 1001 });
    item = refresh(item, BASE, seen(T + 3 * DAY, 1, 0n));
    expect(item.open).toEqual([]);
    expect(used(item, T + 5 * DAY)).toEqual({ day: 0, all: 1001 });
  });

  test("a permit is looked at after its end", () => {
    const signed = count(start(), BASE, allows(1000, S1, T + 3600), T);
    expect(signed.open).toEqual([["p", BASE, USDC, S1, "10000000", 1000, T + 3600]]);
    expect(refresh(signed, BASE, seen(T + 3600, 9))).toMatchObject({ open: signed.open });
    expect(refresh(signed, BASE, seen(T + 3601, 9))).toMatchObject({ open: [], sum: 1000 });
  });

  test("a permit that was handed in is an allowance from then on", () => {
    const cost = allows(1000, S1, T + 3600), signed = count(start(), BASE, { ...cost, allows: [{ ...cost.allows[0]!, nonce: 7 }] }, T);
    expect(signed.open).toEqual([["p", BASE, USDC, S1, "10000000", 1000, T + 3600, 7]]);
    expect(toAsk(signed, BASE, seen(T, 0))).toEqual(signed.open);
    // Its number is still free, or nobody knows.
    for (const permits of [7n, undefined]) expect(refresh(signed, BASE, seen(T + 5, 0, 0n, permits)).open).toEqual(signed.open);
    expect(refresh(signed, BASE, seen(T + 5, 0, null, 8n)).open).toEqual(signed.open);
    expect(refresh(signed, BASE, seen(T + 5, 0, 1000n * CENT, 8n))).toMatchObject({ slots: [], open: [["a", BASE, USDC, S1, "10000000", 1000, -1]] });
    expect(refresh(signed, BASE, seen(T + 5, 0, 0n, 8n))).toMatchObject({ slots: [[1000_000, 1000]], open: [] });
  });

  test("one that was handed in is not judged by an older block", () => {
    const cost = allows(1000, S1, T + 3600), signed = count(start(), BASE, { ...cost, allows: [{ ...cost.allows[0]!, nonce: 7 }] }, T);
    const from = (block: number, raw: bigint, permits: bigint) => ({ ...seen(T + 5, 0, raw, permits), at: { now: T, count: 0, block } });
    const item = refresh(signed, BASE, from(20, 1000n * CENT, 8n));
    expect(item.open).toEqual([["a", BASE, USDC, S1, "10000000", 1000, -1, 20]]);
    expect(toAsk(item, BASE, seen(T, 0))).toEqual(item.open);
    expect(refresh(item, BASE, from(19, 0n, 7n))).toEqual(item);
    expect(refresh(item, BASE, from(20, 400n * CENT, 8n))).toMatchObject({ slots: [[1000_000, 600]], open: [["a", BASE, USDC, S1, "4000000", 400, -1, 20]] });
    expect(refresh(item, BASE, from(21, 0n, 8n)).open).toEqual([]);
  });

  test("a permit that nobody used went at its end, however late that is seen", () => {
    const cost = allows(1000, S1, T + 60), signed = count(start(), BASE, { ...cost, allows: [{ ...cost.allows[0]!, nonce: 7 }] }, T);
    expect(refresh(signed, BASE, seen(T + 3 * SLOT, 0, 0n, 7n))).toMatchObject({ slots: [[1000_000, 1000]], open: [] });
    // One that was used can have gone until now.
    expect(refresh(signed, BASE, seen(T + 3 * SLOT, 0, 0n, 8n))).toMatchObject({ slots: [[1000_003, 1000]], open: [] });
    expect(refresh(signed, BASE, seen(T + 3 * SLOT, 0, 0n))).toMatchObject({ slots: [[1000_003, 1000]], open: [] });
  });

  test("allowances are as of the block that all know", () => {
    const item = refresh(count(start(), BASE, allows(1000), T, { nonce: 4, fee: 0 }), BASE, { ...seen(T, 5), at: { now: T, count: 4, block: 7 } });
    expect(item).toMatchObject({ slots: [], open: [["a", BASE, USDC, S1, "10000000", 1000, 4]] });
    expect(refresh(item, BASE, { ...seen(T, 5), at: { now: T, count: 5, block: 8 } }).open).toEqual([]);
  });

  test("what others took by an allowance is known apart from what this wallet did", () => {
    const item = refresh(count(start(), BASE, allows(1000), T, { nonce: 0, fee: 0 }), BASE, seen(T, 1, 1000n * CENT));
    const taken = refresh(item, BASE, seen(T, 1, 400n * CENT));
    expect([takenLately(taken, T), used(taken, T).day]).toEqual([600, 1000]);
    expect(takenLately(refresh(taken, BASE, seen(T + SLOT + DAY, 1, 400n * CENT)), T + SLOT + DAY)).toBe(0);
    // Its own transaction explains it.
    expect(takenLately(refresh(count(item, BASE, pays(0), T, { nonce: 1, fee: 2 }), BASE, seen(T, 2)), T)).toBe(0);
  });

  test("what can happen no more went now, or never was used", () => {
    const item = count(count(start(), BASE, allows(300), T, { nonce: 0, fee: 0 }), BASE, allows(200, S2), T, { nonce: 1, fee: 0 }), [first] = allowances(structuredClone(item)) as [Item["open"][number]];
    expect(ended(item, T, [first])).toMatchObject({ slots: [[1000_000, 300]], open: item.open.filter((it) => it[5] !== 300) });
    expect(without(item.open, [first])).toHaveLength(3);
  });

  test("$10 through a permit and a swap counts $10 once", () => {
    let item = count(start(), BASE, allows(1000, S1, T + 3600), T);
    item = count(item, BASE, pays(0), T, { nonce: 0, fee: 2 });
    item = refresh(item, BASE, seen(T + 4000, 1, 0n));
    expect(used(item, T + 4000)).toEqual({ day: 1002, all: 1002 });
  });

  test("an older block puts nothing into an older slot", () => {
    const item = count(spent(start(), 100), BASE, pays(100), T, { nonce: 1, fee: 0 });
    expect(refresh(item, BASE, seen(T - DAY, 2)).slots).toEqual([[1000_000, 200]]);
  });

  test("one that never ends is not counted as over", () => {
    expect(() => count(start(), BASE, pays(1), T)).toThrow("until when");
  });

  test("changes nothing in the item it is given", () => {
    const item = count(start(), BASE, allows(1000), T, { nonce: 0, fee: 1 }), before = structuredClone(item);
    refresh(item, BASE, seen(T, 1, 5n));
    count(item, BASE, pays(5, T), T);
    setRule(item, day20, at);
    switchOff(item, T);
    expect(item).toEqual(before);
  });
});

describe("a slot", () => {
  test("is free again when its end is 24 hours old", () => {
    const item = spent(start(), 2000);
    expect(nextFree(item, T)).toEqual({ at: T + SLOT + DAY, cents: 2000 });
    expect(freeAt(item, T, 1)).toBe(T + SLOT + DAY);
    expect(left(item, T + SLOT + DAY - 1)).toBe(0);
    expect(left(item, T + SLOT + DAY)).toBe(2000);
    expect(nextFree(start(), T)).toBeUndefined();
  });
});

describe("the words for what does not fit", () => {
  const time = new Date((T + SLOT + DAY) * 1000);
  const again = `${time.toTimeString().slice(0, 5)} on ${time.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;

  test("name the moment at which it fits again", () => {
    const item = spent(start(), 1690);
    expect(refusal(item, T, 310)).toBeUndefined();
    expect(refusal(item, T, 1002)).toMatchObject({ reason: "limit", message: `this counts $10.02 and $3.10 of $20 a day are left: it fits again at ${again}`, more: { leftUsd: 3.1, freeAt: time.toISOString() } });
    // Also when the one before can be used for a while.
    expect(refusal(count(start(), BASE, pays(1690, T + 60), T), T, 1002)!.more.freeAt).toBe(time.toISOString());
  });

  test("or that waiting does not help", () => {
    expect(refusal(start(), T, 2500)).toMatchObject({ message: "this alone counts $25.00, more than the limit of $20 a day", more: { leftUsd: 20 } });
    expect(refusal(start(rule({ total: 3000 })), T, 3001)!.message).toBe("this alone counts $30.01, more than the limit of $30 in all");
    const all = refusal(spent(start(rule({ total: 3000 })), 2690), T, 1002)!;
    expect(all.message).toBe("this counts $10.02 and $3.10 of $30 in all are left: only the user can raise it (kura agents limit)");
    expect(all.more.freeAt).toBeUndefined();
    const held = count(count(start(), BASE, allows(700), T, { nonce: 0, fee: 0 }), BASE, allows(500, S2), T, { nonce: 1, fee: 0 });
    const words = refusal(held, T, 1000)!;
    expect(words.message).toBe("$12.00 are held by 2 open approvals: kura agents close, then they are free again 24 hours later");
    expect(words.more).toEqual({ leftUsd: 8 });
    // Nor does it for one that no block took yet, also not once more than a day went.
    const sent = count(start(), BASE, pays(1690), T, { nonce: 0, fee: 0 });
    for (const now of [T, T + 6 * DAY]) expect(refusal(sent, now, 1002)).toMatchObject({ message: "$16.90 are held by 1 transaction still on the way: kura agents close, then they are free again 24 hours later", more: { leftUsd: 3.1 } });
    expect(refusal(sent, T, 1002)!.more.freeAt).toBeUndefined();
    expect(refusal(count(held, BASE, pays(100), T, { nonce: 1, fee: 0 }), T, 1000)!.message).toStartWith("$13.00 are held by 2 open approvals and 1 transaction still on the way: ");
  });

  test("a ninth approval is one too many, also without a limit", () => {
    for (const to of [day20, { rule: "none", on: [BASE] } as Rule]) {
      let item = start(to);
      for (let i = 0; i < 8; i++) { expect(refusal(item, T, 1, 1)).toBeUndefined(); item = count(item, BASE, allows(1), T, { nonce: i, fee: 0 }); }
      expect(refusal(item, T, 1, 1)!.message).toBe("8 approvals are open, and kura keeps track of no more: kura agents close");
      expect(refusal(item, T, 1)).toBeUndefined();
    }
  });

  test("signatures that are still out end by themselves, and close is only named for approvals", () => {
    const end = (s: number) => ({ at: new Date((T + s + 1) * 1000).toTimeString().slice(0, 5), iso: new Date((T + s + 1) * 1000).toISOString() });
    let item = start();
    for (let i = 0; i < 8; i++) item = count(item, BASE, allows(1, S1, T + 600 + i * 300), T);
    expect(refusal(item, T, 1, 1)).toMatchObject({ message: expect.stringMatching(new RegExp(`^8 signatures can still be used, and kura keeps track of no more: ask again at ${end(600).at} `)), more: { freeAt: end(600).iso } });
    item = start();
    for (let i = 0; i < 8; i++) item = count(item, BASE, allows(1, S1, T + 600), T, i < 6 ? { nonce: i, fee: 0 } : undefined);
    expect(refusal(item, T, 1, 1)!.message).toStartWith("6 approvals are open and 2 signatures can still be used, and kura keeps track of no more: kura agents close, or ask again at ");
    // An amount they hold is free a day after their end.
    const held = count(start(), BASE, allows(2000, S1, T + 600), T);
    expect(refusal(held, T, 1000)).toMatchObject({ message: expect.stringContaining("it fits again at"), more: { freeAt: time.toISOString() } });
    expect(refusal(count(held, BASE, allows(1, S2), T, { nonce: 0, fee: 0 }), T, 2000)!.message).toStartWith("$0.01 are held by 1 open approval: ");
  });

  test("nothing is left when it is off, and there is no end without a limit", () => {
    expect(left(newItem(A, "", T), T)).toBe(0);
    expect(left(start({ rule: "none", on: [BASE] }), T)).toBe(Infinity);
  });
});

describe("a new rule", () => {
  const more = (from: Rule, to: Rule, counts = true, anew = false) => allowsMore(start(from), counts, to, anew);
  const both = rule({ daily: 2000, total: 3000 }), none: Rule = { rule: "none", on: [BASE] }, off: Rule = { rule: "off", on: [] };

  test("needs the finger when it allows more", () => {
    expect(allowsMore(null, false, day20)).toBe(true);
    expect(allowsMore(newItem(A, "", T), true, day20)).toBe(true);
    for (const [from, to] of [
      [day20, rule({ daily: 2001 })], [both, day20], [both, rule({ total: 3000 })], [both, rule({ daily: 2000, total: 3001 })], [day20, none],
      [day20, rule({ daily: 2000, on: [BASE, 10] })], [day20, rule({ daily: 2000, on: [10] })],
      [rule({ daily: 2000, until: T + 60 }), day20], [rule({ daily: 2000, until: T + 60 }), rule({ daily: 2000, until: T + 61 })],
    ] as [Rule, Rule][]) expect(more(from, to)).toBe(true);
    expect(more(day20, day20, false)).toBe(true);
    expect(more(day20, day20, true, true)).toBe(true);
  });

  test("and not when it allows less or the same", () => {
    for (const [from, to] of [
      [day20, day20], [day20, rule({ daily: 1 })], [day20, both], [none, day20], [none, none], [both, rule({ daily: 1000, total: 3000 })],
      [rule({ daily: 2000, on: [BASE, 10] }), day20], [day20, rule({ daily: 2000, until: T + 60 })], [day20, off], [none, off],
    ] as [Rule, Rule][]) expect(more(from, to)).toBe(false);
    expect(allowsMore(null, false, off)).toBe(false);
  });

  test("forgets nothing that went or is open", () => {
    const item = count(spent(start(both), 700), BASE, allows(300), T, { nonce: 3, fee: 1 });
    for (const to of [day20, both, none, rule({ total: 100 })]) for (const anew of [false, true]) {
      expect(setRule(item, to, { ...at, anew })).toMatchObject({ slots: item.slots, open: item.open, next: [[BASE, 4]] });
    }
    expect(switchOff(item, T)).toEqual({ v: 1, by: pkg.version, address: A, rule: "off", on: [], setAt: item.setAt + 1, stop: "", next: item.next, sum: 700, totalled: true, slots: item.slots, open: item.open });
  });

  test("the total goes on under every other one, and starts again only with --anew", () => {
    const item = spent(start(both), 700);
    const sum = (to: Rule, anew = false) => setRule(item, to, { ...at, anew }).sum;
    expect(sum(both)).toBe(700);
    expect(sum(rule({ total: 100 }))).toBe(700);
    expect(sum(rule({ total: 3001 }))).toBe(700);
    expect(sum(both, true)).toBe(0);
    for (const between of [day20, none]) expect(setRule(setRule(item, between, at), both, at).sum).toBe(700);
    expect(setRule(switchOff(item, T), rule({ total: 4000 }), at).sum).toBe(700);
    // What went before there was any total is none of it.
    expect(setRule(spent(start(), 700), both, at).sum).toBe(0);
  });

  test("a lowering can leave less than nothing", () => {
    const item = setRule(spent(start(), 700), rule({ daily: 100 }), at);
    expect(left(item, T)).toBe(-600);
    expect(refusal(item, T, 50)!.more).toEqual({ leftUsd: 0, freeAt: new Date((T + SLOT + DAY) * 1000).toISOString() });
  });

  test("starts with the day used up when the count was lost", () => {
    const counts: Setting["counts"] = [[BASE, 12]];
    const item = setRule(null, both, { ...at, counts });
    expect(item).toMatchObject({ next: [[BASE, 12]], sum: 0 });
    expect(left(item, T)).toBe(0);
    expect(left(item, T + SLOT + DAY)).toBe(2000);
    const old = count(start(), BASE, pays(700, T), T, { nonce: 3, fee: 0 });
    expect(setRule(old, day20, { ...at, counts, lost: true })).toMatchObject({ next: [[BASE, 12]], open: old.open, slots: [[1000_000, 2000]] });
    expect(left(setRule(null, none, at), T)).toBe(Infinity);
  });

  test("whatever he sets on the day the count was lost, that day is used up", () => {
    const lost = setRule(null, { rule: "off", on: [] }, at), later = T + 5 * 3600;
    expect(lost.lostAt).toBe(T);
    for (const before of [lost, setRule(lost, rule({ total: 3000 }), at), setRule(lost, rule({ daily: 500 }), at), switchOff(setRule(lost, day20, at), T)]) {
      const item = setRule(before, day20, { ...at, now: later });
      expect([left(item, later), left(item, T + SLOT + DAY)]).toEqual([0, 2000]);
      expect(setRule(item, day20, { ...at, now: later }).slots).toEqual(item.slots);
    }
    // What went before it says nothing about that day, and what went after it counts besides.
    const old = setRule(refresh(count(start(), BASE, pays(1500), T - DAY / 2, { nonce: 0, fee: 0 }), BASE, seen(T - DAY / 2, 1)), day20, { ...at, lost: true });
    expect(left(old, T + DAY / 2 + SLOT)).toBe(0);
    expect(setRule(lost, day20, { ...at, now: T + SLOT + DAY }).lostAt).toBeUndefined();
  });

  test("is always a change that can be seen", () => {
    const item = start();
    expect(setRule(item, day20, at).setAt).toBe(item.setAt + 1);
    expect(setRule(item, day20, { ...at, now: T + 60 }).setAt).toBe(T + 60);
  });

  test("has to be one", () => {
    for (const to of [rule({}), rule({ daily: 0 }), rule({ daily: 0.5 }), rule({ total: -1 }), rule({ daily: 1, on: [] }), { rule: "none", on: [] }, { rule: "none", on: [BASE], daily: 1 }] as Rule[]) {
      expect(() => start(to)).toThrow("a limit is an amount");
    }
  });

  test("fits when what is open fits into it", () => {
    const item = count(start(), BASE, allows(1000), T, { nonce: 0, fee: 0 });
    expect([fits(item, day20), fits(item, rule({ daily: 999 })), fits(item, rule({ daily: 2000, total: 999 })), fits(item, none), fits(null, day20)]).toEqual([true, false, false, true, true]);
  });
});

test("moments and spans say all that matters", () => {
  const now = new Date(2026, 11, 27, 1, 40).getTime() / 1000;
  expect([3_600, DAY, 2 * DAY, 365 * DAY].map((s) => moment(now + s, now))).toEqual(["02:40 today", "01:40 on Dec 28", "01:40 on Dec 29", "01:40 on Dec 27, 2027"]);
  expect([1_800, 3_600, 5_400, 7_200, DAY, 7 * DAY, 365 * DAY].map(lasts)).toEqual(["30 minutes", "1 hour", "90 minutes", "2 hours", "1 day", "7 days", "365 days"]);
});

test("what can still happen besides the approvals", () => {
  let item = count(start(), BASE, pays(500), T, { nonce: 4, fee: 2 });
  item = count(count(count(item, BASE, pays(50, T + 60), T), BASE, allows(300, S1, T + 90), T), BASE, lends(100, T + 60), T, { nonce: 4, fee: 0 });
  const at = (s: number) => new Date((T + s) * 1000).toTimeString().slice(0, 5);
  expect(stillUsable(item, T)).toEqual([`one signature over $0.50 can still be used until ${at(60)}`, `one signature over $3.00 can still be used until ${at(90)}`, "one transaction over $5.02 is still on its way (number 4)"]);
  expect(stillUsable(count(item, BASE, pays(70, T + 60), T), T)).toContain(`2 signatures over $1.20 can still be used until ${at(60)}`);
  const entry = { ts: "", agent: "a", what: "", wallet: "money" as const, usd: 3, until: T + 60 };
  expect(usableByLog([{ ...entry, did: "signed" }, { ...entry, did: "sent" }, { ...entry, did: "signed", until: T - 1 }, { ...entry, did: "signed", wallet: undefined }], T)).toEqual([`one signature over $3.00 can still be used until ${at(60)}`, `one approval at Permit2 over $3.00 can still be used until ${at(60)}`]);
});

// Whoever holds what was signed uses it whenever and as often as he can. The
// numbers are always the same ones.
test("in random runs never more leaves than the limit", () => {
  let seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648, upTo = (n: number) => Math.floor(random() * n);
  const some = (n: bigint) => (n * BigInt(upTo(1_000_001))) / 1_000_000n;
  let signed = 0, refused = 0, waited = 0, exchanged = 0, most = 0n, mostInAll = 0n;
  for (let run = 0; run < 900; run++) {
    const daily = random() < 0.8 ? 2000 : undefined, total = daily === undefined || random() < 0.4 ? 3000 : undefined;
    const to = rule({ ...(daily && { daily }), ...(total && { total }) });
    let now = T + upTo(100_000), counted = 0, item = setRule(newItem(A, "", now), to, { ...at, now }), inAll = 0n;
    const allowed = new Map<string, bigint>(), gone: [number, bigint][] = [];
    // The number of the next permit the token takes.
    let permits = 0, replaced = 0;
    // Signed and not yet in a block, and what can be used until some moment.
    let waiting: (() => void)[] = [];
    const usable: { until: number; use: (when: number) => void }[] = [];
    const leaves = (raw: bigint, when = now) => { if (raw > 0n) { gone.push([when, raw]); inAll += raw; } };
    const mined = () => { waiting[upTo(waiting.length)]!(); counted++; waiting = []; };
    for (let step = 0; step < 100; step++) {
      const free = nextFree(item, now);
      now = free && random() < 0.2 ? free.at : now + (random() < 0.5 ? upTo(60) : upTo(DAY / 3));
      // Some are used at their last moment.
      for (const it of usable.splice(0)) if (now <= it.until && random() < 0.7) usable.push(it); else if (random() < 0.8) it.use(Math.min(now, it.until));
      for (const spender of [S1, S2, S3]) if (random() < 0.25) {
        const has = allowed.get(spender) ?? 0n, takes = random() < 0.5 ? has : some(has);
        allowed.set(spender, has - takes);
        leaves(takes);
      }
      if (waiting.length && random() < 0.6) mined();

      item = refresh(item, BASE, { now, count: counted, allowance: (_, spender) => (random() < 0.1 ? undefined : allowed.get(spender) ?? 0n), permits: () => (random() < 0.1 ? undefined : [BigInt(permits), BigInt(permits)]) });
      // The rule again: the same, a lower one, or the total anew.
      if (random() < 0.03) {
        const anew = random() < 0.1;
        if (anew && fits(item, to)) { item = setRule(item, to, { ...at, now, anew }); inAll = 0n; }
        else if (!anew && random() < 0.5) item = setRule(switchOff(item, now), to, { ...at, now });
        else if (!anew) item = setRule(setRule(item, rule({ daily: 1000, ...(total && { total }) }), { ...at, now }), to, { ...at, now });
      }
      const room = left(item, now) - 5;
      const raw = room > 0 && random() < 0.2 ? BigInt(room) * CENT : BigInt(1 + upTo(15_000_000)), cents = Number((raw + CENT - 1n) / CENT), fee = upTo(5);
      const kind = upTo(6), spender = ([S1, S2, S3] as const)[upTo(3)]!, until = now + upTo(3600), all = cents + (kind < 4 ? fee : 0);
      const opens = kind === 1 || kind === 2 || kind === 4 ? 1 : 0;
      if (refusal(item, now, all, opens)) {
        refused++;
        const free = freeAt(item, now, all);
        if (free !== undefined) {
          // Nobody uses a permit until its end, and nobody says anything about the approvals.
          const as = { ...item, open: item.open.map((it) => (it[0] === "p" ? it.with(3, "nobody") as typeof it : it)) };
          const then = (when: number) => left(refresh(as, BASE, { now: when, count: counted, allowance: (_, who) => (who === "nobody" ? 0n : undefined), permits: () => [0n, 0n] }), when);
          expect([then(free) >= all, free > now && then(free - 1) >= all]).toEqual([true, false]);
          waited++;
        }
        continue;
      }
      const cost: Cost = { cents, what: "", allows: opens || kind === 3 ? [{ token: USDC, spender, raw, cents, ...(kind === 3 && { until }), ...(kind === 4 && { nonce: permits }) }] : [], ...(kind > 3 && { until }) };
      signed++;
      if (kind > 3) {
        item = count(item, BASE, cost, now);
        const own = permits;
        usable.push({ until, use: (when) => { if (kind !== 4) leaves(raw, when); else if (own === permits) { permits++; allowed.set(spender, raw); } } });
        continue;
      }
      const nonce = counted;
      item = count(item, BASE, cost, now, { nonce, fee });
      waiting.push(() => {
        leaves(BigInt(fee) * CENT);
        if (kind === 0) leaves(raw);
        else if (kind === 3) usable.push({ until, use: (when) => leaves(raw, when) });
        else {
          // Another one in the place of those that nobody touched.
          const before = item.open.filter(([k, , , of, , , x]) => k === "a" && of === spender && x !== nonce), has = allowed.get(spender) ?? 0n;
          if (kind === 1 && before.length && has >= before.reduce((sum, it) => sum + BigInt(it[4]), 0n)) { item = { ...item, open: without(item.open, before) }; replaced++; }
          allowed.set(spender, (kind === 2 ? has : 0n) + raw);
        }
      });
      if (random() < 0.7) mined();
    }
    exchanged += replaced;
    gone.sort(([a], [b]) => a - b);
    if (daily) for (let i = 0; i < gone.length; i++) {
      let day = 0n;
      for (let j = i; j < gone.length && gone[j]![0] < gone[i]![0] + DAY; j++) day += gone[j]![1];
      if (day > most) most = day;
    }
    if (total && inAll > mostInAll) mostInAll = inAll;
    expect(allowances(item).length).toBeLessThanOrEqual(8);
    expect(openCents(item)).toBeGreaterThanOrEqual(0);
  }
  expect(most).toBeLessThanOrEqual(2000n * CENT);
  expect(mostInAll).toBeLessThanOrEqual(3000n * CENT);
  // The runs reach both.
  expect([most > 1950n * CENT, mostInAll > 2950n * CENT, signed > 10_000, refused > 10_000, waited > 1_000, exchanged > 100]).toEqual([true, true, true, true, true, true]);
}, 30_000);
