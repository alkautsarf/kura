import { spawn } from "bun";
import { existsSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import type { PendingRequest, RiskFinding, RiskResult, SimulationResult } from "../core/types.ts";
import type { SemanticTx } from "../core/decode-tx.ts";
import { emit } from "./events.ts";
import { logAudit } from "../core/audit-log.ts";
import { resolveSelfBinary, isCompiledBinary } from "../core/self-binary.ts";
import { findRexApp, rexOpened, rexWindow } from "./rex.ts";

// When daemon is started under launchd / brew services, PATH is bare
// (/usr/bin:/bin:/usr/sbin:/sbin) and Homebrew binaries like tmux aren't
// reachable. Resolve tmux's absolute path once at module load. Falls back
// to "tmux" if none of the standard paths exist (assumes PATH-resolvable).
const TMUX_BIN = (() => {
  for (const p of ["/opt/homebrew/bin/tmux", "/usr/local/bin/tmux", "/usr/bin/tmux"]) {
    if (existsSync(p)) return p;
  }
  return "tmux";
})();

export type Decision = "approve" | "reject" | "timeout";

export interface PendingEntry {
  request: PendingRequest;
  simulation?: SimulationResult;
  risk?: RiskResult;
  semantic?: SemanticTx;
  // Known before the other checks are through, and whatever becomes of them.
  warned?: RiskFinding;
  enriched: boolean;
  // Fires when an approved request is taken back before it was signed.
  withdrawn: AbortController;
  resolver: (result: { decision: Decision; txHash?: string; error?: string }) => void;
  resolved: boolean;
}

const queue = new Map<string, PendingEntry>();

// One question at a time. tmux display-popup is also single-slot per attached
// client: a second invocation while one popup is open returns exit 0 but
// silently drops the inner shell command. Serialize spawns ourselves so
// anima-style rapid-fire flows (connect then personal_sign in the same tick)
// don't lose their second popup.
let currentPopupId: string | null = null;

function drainQueue(): void {
  if (currentPopupId !== null) return;
  const next = [...queue.values()].find((e) => !e.resolved);
  if (!next) return;
  currentPopupId = next.request.id;
  spawnPopup(next.request.id).catch((err) => {
    if (currentPopupId === next.request.id) currentPopupId = null;
    if (!next.resolved) {
      next.resolver({ decision: "reject", error: `popup spawn failed: ${err.message}` });
    }
    drainQueue();
  });
}

export function enqueue(
  request: PendingRequest,
  meta: { simulation?: SimulationResult; risk?: RiskResult; semantic?: SemanticTx } = {},
): Promise<{ decision: Decision; txHash?: string; error?: string }> {
  return new Promise((resolve) => {
    const entry: PendingEntry = {
      request,
      simulation: meta.simulation,
      risk: meta.risk,
      semantic: meta.semantic,
      enriched: meta.simulation !== undefined || meta.risk !== undefined || meta.semantic !== undefined,
      resolved: false,
      withdrawn: new AbortController(),
      resolver: (result) => {
        if (entry.resolved) return;
        entry.resolved = true;
        // An approved request stays listed until claim(): a reject still has to
        // find it while the simulation or Touch ID runs.
        if (result.decision !== "approve") queue.delete(request.id);
        emit("request:resolved", { id: request.id, decision: result.decision });
        logAudit("request_resolved", {
          id: request.id,
          source: request.source,
          decision: result.decision,
          chainId: request.chainId,
          kind: request.kind,
        });
        resolve(result);
      },
    };
    queue.set(request.id, entry);
    emit("request:pending", { id: request.id, kind: request.kind, source: request.source });
    // drainQueue spawns immediately if no popup is currently rendering, else
    // leaves the entry queued. proc.exited drains the next one when the
    // current popup's window is gone (not when /decision lands).
    drainQueue();
  });
}

export function enrich(
  id: string,
  meta: { simulation?: SimulationResult; risk?: RiskResult; semantic?: SemanticTx; warned?: RiskFinding },
): void {
  const entry = queue.get(id);
  if (!entry) return;
  if (meta.simulation !== undefined) entry.simulation = meta.simulation;
  if (meta.risk !== undefined) entry.risk = meta.risk;
  if (meta.semantic !== undefined) entry.semantic = meta.semantic;
  if (meta.warned !== undefined) entry.warned = meta.warned;
  entry.enriched = true;
  emit("request:enriched", { id });
}

export function get(id: string): PendingEntry | undefined {
  return queue.get(id);
}

export function list(): PendingEntry[] {
  return [...queue.values()];
}

export function decide(
  id: string,
  decision: Decision,
  result: { txHash?: string; error?: string } = {},
): boolean {
  const entry = queue.get(id);
  if (!entry) return false;
  // Already approved: only a no still changes anything.
  if (entry.resolved) return decision === "reject" && withdraw(id, result.error ?? "rejected");
  entry.resolver({ decision, ...result });
  return true;
}

// Takes a request back. One that waits for a decision is rejected, an approved
// one is stopped as long as it isn't signed. Returns false when there is
// nothing left to stop.
export function withdraw(id: string, error: string): boolean {
  const entry = queue.get(id);
  if (!entry) return false;
  if (!entry.resolved) {
    entry.resolver({ decision: "reject", error });
    return true;
  }
  queue.delete(id);
  entry.withdrawn.abort(new Error(error));
  emit("request:withdrawn", { id });
  void logAudit("request_withdrawn", {
    id,
    source: entry.request.source,
    chainId: entry.request.chainId,
    kind: entry.request.kind,
    error,
  }).catch(() => {});
  return true;
}

// The last step before an approved request takes effect. True exactly once, and
// only if nobody took the request back; from here on a reject comes too late.
export function claim(id: string): boolean {
  return queue.delete(id);
}

// Force-clear pending state. Used by `kura reset` to recover from a wedged
// popup pipeline (e.g., orphan kura-popup process holding currentPopupId set
// while no popup is visible). Auto-rejects every queued entry so the dapp's
// in-flight /requests fetches return cleanly, then nulls currentPopupId so
// the next enqueue can spawn fresh. Does NOT kill the popup processes
// themselves — the CLI does that externally via pkill so the kill survives
// even when the daemon is healthy but the popup is the wedge.
export function reset(): { cleared: number } {
  const entries = [...queue.values()];
  for (const entry of entries) {
    withdraw(entry.request.id, "reset by user");
  }
  currentPopupId = null;
  emit("request:reset", { cleared: entries.length });
  // Drain in case a new enqueue raced in after the snapshot but before the
  // currentPopupId null. Its drainQueue() call would have early-returned
  // because currentPopupId was still set; we need to retry now.
  drainQueue();
  return { cleared: entries.length };
}

function entrypoint(): string {
  const arg = process.argv[1];
  if (!arg) return "";
  return resolvePath(arg);
}

async function spawnPopup(id: string, tryRex = true): Promise<void> {
  const entry = entrypoint();
  const logFile = `/tmp/kura-popup-${id.slice(0, 8)}.log`;
  // Detect compiled-binary mode (`kura` shipped via brew) vs dev mode (`bun run`).
  // In compiled mode the bun JSX transform already ran at build time, so no
  // --preload is needed. The binary itself dispatches `popup <id>` directly,
  // so the entry script path is irrelevant — argv[1] is the subcommand name.
  const compiled = isCompiledBinary();
  const selfBin = compiled ? resolveSelfBinary() : process.execPath;
  const popupArgv = [selfBin, ...(compiled ? [] : ["--preload", "@opentui/solid/preload", entry]), "popup", id];
  const popupCmd = `${popupArgv.join(" ")} 2>${logFile}`;
  // Optional override: spawn into a fixed tmux pane so a tester can drive keypresses.
  // Set KURA_POPUP_PANE=main:5 (or similar) on the daemon process.
  const targetPane = process.env.KURA_POPUP_PANE;
  if (targetPane) {
    const proc = spawn({
      cmd: [TMUX_BIN, "send-keys", "-t", targetPane, `clear; ${popupCmd}`, "Enter"],
      stdout: "pipe",
      stderr: "pipe",
    });
    proc.exited.then((code) => {
      if (code !== 0) {
        new Response(proc.stderr).text()
          .then((err) => console.warn(`[daemon] popup-pane spawn failed (${targetPane}) code=${code}: ${err.slice(0, 200)}`))
          .catch(() => {});
      }
      onPopupExited(id, code);
    }).catch(() => onPopupExited(id, -1));
    return;
  }
  // Rex when its app is open, else tmux. A daemon that was started inside tmux
  // has $TMUX and tmux uses that as implicit target. Under launchd / brew
  // services it is empty and display-popup needs an attached session.
  const rexApp = tryRex ? await findRexApp() : null;
  const session = rexApp || process.env.TMUX ? null : await findAttachedTmuxSession();
  if (!rexApp && !process.env.TMUX && !session) {
    // Nowhere to ask. Reject so the caller isn't left hanging.
    onPopupExited(id, -1, "popup has no terminal to open in: open Rex or attach a tmux session, then try again");
    return;
  }
  // Taken back while we looked for a terminal: don't raise it.
  if (!queue.has(id)) {
    onPopupExited(id, 0);
    return;
  }
  // Steal focus FIRST so the terminal is foregrounded by the time the popup
  // renders inside it. Calling activate after spawn races: tmux sometimes
  // shows the popup before macOS finishes the activate, leaving qb on top.
  focusTerminalApp(rexApp ? "Rex" : undefined).catch((err) => console.warn(`[daemon] focus failed: ${err.message}`));
  // Both stay until the window is gone. For tmux, -B = no border (the inner
  // opentui box already draws one), -w/-h = popup size as % of pane.
  const proc = spawn({
    cmd: rexApp
      ? rexWindow(rexApp, ["/bin/sh", "-c", 'exec "$@" 2>"$0"', logFile, ...popupArgv])
      : [TMUX_BIN, "display-popup", "-E", "-B", "-d", process.cwd(), "-w", "70%", "-h", "60%", ...(session ? ["-t", `=${session}:`] : []), popupCmd],
    stdout: "pipe",
    stderr: "pipe",
  });
  proc.exited.then(async (code) => {
    if (code !== 0) {
      new Response(proc.stderr).text()
        .then((err) => console.warn(`[daemon] popup ${id.slice(0, 8)} exit ${code}: ${err.slice(0, 200)} (also see ${logFile})`))
        .catch(() => {});
      // Rex is there but opened nothing: nobody was asked yet.
      if (rexApp && !(await rexOpened(proc.stdout))) return spawnPopup(id, false);
    }
    onPopupExited(id, code);
  }).catch(() => onPopupExited(id, -1));
}

// Auto-reject the entry if the popup died without posting /decision (window
// closed, tmux silent-drop, crash, SIGKILL), then advance the queue.
// Double-resolve is guarded inside resolver, so this is safe if /decision
// already landed.
function onPopupExited(id: string, code: number, error = `popup exited without decision (code ${code})`): void {
  const entry = queue.get(id);
  if (entry && !entry.resolved) {
    console.warn(`[daemon] ${id.slice(0, 8)} auto-rejected: ${error}`);
    entry.resolver({ decision: "reject", error });
  }
  if (currentPopupId === id) {
    currentPopupId = null;
    drainQueue();
  }
}

async function findAttachedTmuxSession(): Promise<string | null> {
  try {
    const proc = spawn({
      cmd: [TMUX_BIN, "list-sessions", "-F", "#{session_attached} #{session_name}"],
      stdout: "pipe",
      stderr: "pipe",
    });
    if ((await proc.exited) !== 0) return null;
    const text = await new Response(proc.stdout).text();
    return /^[1-9]\d* (.+)$/m.exec(text)?.[1] ?? null;
  } catch {
    return null;
  }
}

// Bring the terminal app that shows the popup to the foreground so the user
// can immediately press a/r without alt-tabbing from the browser. For tmux it
// has to be found: inside tmux, TERM_PROGRAM is "tmux" (masking the real
// emulator), so we instead probe System Events for the first running
// terminal-class app and activate it, or the one KURA_TERM_APP names. macOS
// only (osascript).
async function focusTerminalApp(app?: string): Promise<void> {
  if (process.platform !== "darwin") return;
  const override = app ?? process.env.KURA_TERM_APP;
  // Detect the running terminal app first.
  const detectScript = override
    ? `return "${override}"`
    : `
tell application "System Events"
  set termApps to {"Ghostty", "iTerm", "iTerm2", "Terminal", "WezTerm", "kitty", "Alacritty", "Warp", "Hyper", "tabby"}
  repeat with appName in termApps
    if exists (application process appName) then
      return appName as string
    end if
  end repeat
  return ""
end tell`.trim();
  const detect = spawn({ cmd: ["osascript", "-e", detectScript], stdout: "pipe", stderr: "ignore" });
  const detected = (await new Response(detect.stdout).text()).trim();
  if (!detected) {
    console.warn(`[daemon] focusTerminalApp: no known terminal app running`);
    return;
  }

  // Two-pronged focus:
  // 1. `open -a` is treated as user-initiated by macOS LaunchServices, so it
  //    bypasses the "background process can't steal focus" guard that breaks
  //    plain AppleScript `activate` when qutebrowser is the user's frontmost.
  // 2. AppleScript `set frontmost` after as a belt-and-suspenders for cases
  //    where `open -a` only re-launches without focusing (rare).
  const openProc = spawn({ cmd: ["open", "-a", detected], stdout: "ignore", stderr: "pipe" });
  const openCode = await openProc.exited.catch(() => -1);
  if (openCode !== 0) {
    const err = await new Response(openProc.stderr).text();
    console.warn(`[daemon] open -a ${detected} exit=${openCode}: ${err.slice(0, 200)}`);
  }
  const frontProc = spawn({
    cmd: ["osascript", "-e", `tell application "System Events" to set frontmost of process "${detected}" to true`],
    stdout: "ignore", stderr: "ignore",
  });
  await frontProc.exited.catch(() => {});

  // Belt #3: macOS notification with sound. Always grabs attention even if
  // both focus calls were ignored — user sees a banner + hears the chime and
  // knows to alt-tab to the terminal.
  const notifyProc = spawn({
    cmd: ["osascript", "-e", `display notification "kura needs you to approve a request" with title "kura" sound name "Glass"`],
    stdout: "ignore", stderr: "ignore",
  });
  await notifyProc.exited.catch(() => {});

  console.log(`[daemon] focused terminal: ${detected}`);
}
