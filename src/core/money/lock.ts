import { Database } from "bun:sqlite";
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { place } from "./programs.ts";

// Only one daemon counts and signs. The system gives the lock back when the
// process ends, however it ends. It has to stay in use here: Bun closes a
// database nobody refers to any more.
let held: { database: Database; path: string; file: number } | undefined;

export const OTHER_DAEMON = "another kura daemon has the agents' money";

// The lock hangs on the file, so another file in its place is another lock.
const fileAt = (path: string): number | undefined => { try { return statSync(path).ino; } catch { return undefined; } };
export const lockHeld = (): boolean => !!held && held.database.inTransaction && fileAt(held.path) === held.file;

// Whether this process has it. Throws where there is no money wallet.
export function takeLock(): boolean {
  if (lockHeld()) return true;
  const { folder } = place(), path = join(folder, "agents.lock");
  dropLock();
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const database = new Database(path, { create: true });
  try {
    database.exec("BEGIN EXCLUSIVE");
    held = { database, path, file: fileAt(path) ?? -1 };
    return true;
  } catch (err) {
    database.close();
    if ((err as { code?: string }).code?.startsWith("SQLITE_BUSY")) return false;
    throw err;
  }
}

// Tries until it has it, and again should it lose it. `had` is called each time it gets it.
export function waitForLock(had: () => void = () => {}, every = 5_000): { stop: () => void } {
  const attempt = () => { try { if (!lockHeld() && takeLock()) had(); } catch {} };
  attempt();
  const timer = setInterval(attempt, every);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}

export function dropLock(): void {
  held?.database.close();
  held = undefined;
}
