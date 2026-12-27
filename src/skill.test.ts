import { expect, test } from "bun:test";
import { hashTypedData } from "viem";
import { parse } from "./cli/commands/agents.ts";
import type { MoneyReason } from "./core/money/types.ts";
import guide from "./skill.md" with { type: "text" };

// What agents read has to be what kura does.
test("every command for agents in it is one", () => {
  const commands = [...guide.matchAll(/kura agents((?: (?:"[^"]*"|[^\s`#"]+))*)/g)].map(([, words]) => [...words!.matchAll(/"([^"]*)"|(\S+)/g)].map(([, quoted, word]) => quoted ?? word!));
  expect(commands.length).toBeGreaterThan(10);
  for (const words of commands) expect(() => parse(words)).not.toThrow();
});

test("it knows every reason for a no", () => {
  const reasons: Record<MoneyReason, true> = {
    limit: true, unlimited: true, no_price: true, bad_trade: true, real_networks_off: true, no_such_wallet: true, stopped: true, unknown_network: true,
    would_fail: true, unreachable: true, unreadable: true, danger: true, bad_agent: true, bad_request: true, not_supported: true,
  };
  const table = guide.slice(guide.indexOf("## When it says no"), guide.indexOf("## A local chain"));
  for (const reason of Object.keys(reasons)) expect(table).toContain(`\`${reason}\``);
});

test("the permit in it is one that kura reads", () => {
  const permit = JSON.parse(/```json\n([\s\S]+?)\n```/.exec(guide)![1]!);
  expect(Object.keys(permit).sort()).toEqual(["domain", "message", "primaryType", "types"]);
  const [me, router] = ["0x00000000000000000000000000000000000000aa", "0x00000000000000000000000000000000000000bb"];
  expect(() => hashTypedData({ ...permit, message: { ...permit.message, owner: me, spender: router, deadline: "1800000000" } })).not.toThrow();
  expect(permit.types.Permit.map((f: { name: string }) => f.name)).toEqual(["owner", "spender", "value", "nonce", "deadline"]);
});
