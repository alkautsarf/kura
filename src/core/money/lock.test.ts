import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { money, settle } from "../../testing/stand-ins.ts";
import { dropLock, lockHeld, takeLock, waitForLock } from "./lock.ts";

beforeEach(settle);
afterEach(dropLock);

// Another daemon: takes the lock, says so, leaves plenty of memory behind and waits.
async function other() {
  const code = `const { takeLock, lockHeld } = await import(${JSON.stringify(join(import.meta.dir, "lock.ts"))});
    console.log(takeLock()); for (let i = 0; i < 50; i++) { new Uint8Array(1e6); Bun.gc(true); } console.log(lockHeld()); await Bun.sleep(30_000);`;
  const proc = Bun.spawn({ cmd: [process.execPath, "-e", code], env: process.env, stdout: "pipe" });
  let said = "";
  const reader = proc.stdout.getReader(), text = new TextDecoder();
  while (said.split("\n").length < 3) {
    const { value, done } = await reader.read();
    if (done) throw new Error("the other daemon did not start");
    said += text.decode(value);
  }
  return { said: said.trim().split("\n"), kill: async () => { proc.kill("SIGKILL"); await proc.exited; } };
}

test("one process has it until it ends, however it ends", async () => {
  const daemon = await other();
  try {
    expect(daemon.said).toEqual(["true", "true"]);
    expect(takeLock()).toBe(false);
    expect(lockHeld()).toBe(false);
  } finally {
    await daemon.kill();
  }
  expect(takeLock()).toBe(true);
  expect(takeLock()).toBe(true);
  expect(lockHeld()).toBe(true);
  const late = await other();
  await late.kill();
  expect(late.said).toEqual(["false", "false"]);
});

test("a daemon that waits has it as soon as it is free", async () => {
  const daemon = await other();
  let had = 0;
  const waiting = waitForLock(() => had++, 20);
  await Bun.sleep(100);
  expect(had).toBe(0);
  await daemon.kill();
  for (let i = 0; i < 100 && !had; i++) await Bun.sleep(10);
  expect(had).toBe(1);
  expect(lockHeld()).toBe(true);
  waiting.stop();
});

test("hangs on its file: when that is gone, it is free, and is taken again", async () => {
  let had = 0;
  const waiting = waitForLock(() => had++, 20), file = join(money.folder, "agents.lock");
  rmSync(file);
  expect(lockHeld()).toBe(false);
  for (let i = 0; i < 100 && had < 2; i++) await Bun.sleep(10);
  expect([had, lockHeld()]).toEqual([2, true]);
  // Another daemon was faster.
  waiting.stop();
  rmSync(file);
  const daemon = await other();
  try { expect([daemon.said[0], takeLock(), lockHeld()]).toEqual(["true", false, false]); } finally { await daemon.kill(); }
});

test("a daemon alone has it at once", () => {
  let had = 0;
  waitForLock(() => had++).stop();
  expect(had).toBe(1);
  expect(existsSync(join(money.folder, "agents.lock"))).toBe(true);
});
