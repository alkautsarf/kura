import { spawn } from "bun";
import { existsSync } from "node:fs";
import { homedir } from "node:os";

// launchd gives the daemon a bare PATH, so look where the command can be: linked
// into a folder for commands, or only where the app keeps it.
const REX_BIN = [
  "/opt/homebrew/bin/rex",
  "/usr/local/bin/rex",
  `${homedir()}/.local/bin/rex`,
  `${homedir()}/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex`,
].find((p) => existsSync(p)) ?? "rex";
// Never starts a server: without one there is nobody to ask there.
const rex = (...args: string[]) => [REX_BIN, "--autostart=false", "--timeout", "5s", ...args];

// `several`: the app has more than one session open, and does not say which one
// it shows.
export interface RexApp { client: string; session: string; several: boolean }

interface ClientList {
  clients: { client_id: string; connection_state?: string; info?: { platform?: string }; principal: { transport: string }; session_ids?: string[] }[];
}

async function api<T>(method: string, args: object): Promise<T | null> {
  try {
    const proc = spawn({ cmd: rex("api", "call", method, JSON.stringify(args)), stdout: "pipe", stderr: "ignore" });
    const text = await new Response(proc.stdout).text();
    return (await proc.exited) === 0 ? (JSON.parse(text) as T) : null;
  } catch {
    return null;
  }
}

// The Rex app on this Mac, not one that is connected from another device, and
// the session to ask in. Null when the app is closed.
export async function findRexApp(): Promise<RexApp | null> {
  const list = await api<ClientList>("client.list", { kinds: ["app"] });
  const app = list?.clients?.find((c) => c.info?.platform === "macos" && c.principal.transport === "unix" && c.connection_state !== "lost");
  if (!app) return null;
  // An app without an open window is attached to no session.
  const session = app.session_ids?.[0]
    ?? (await api<{ sessions: { session_id: string }[] | null }>("session.list", {}))?.sessions?.[0]?.session_id;
  return session ? { client: app.client_id, session, several: (app.session_ids?.length ?? 0) > 1 } : null;
}

// Opens a floating window and stays until it is gone, as `tmux display-popup`
// does. Rex can keep a closed window alive for an undo: once the block is in no
// tab any more, it is ended.
// A terminal has the size its owner gives it, and the owner is whoever made it.
// So this gives it up at once, and the app takes it when it draws it. If that
// does not happen, the app shows another tab than the one that is active on the
// server: ask it to go there, and always with several sessions. It may refuse
// (Remote Control), then the notification is left.
// It starts smaller than any real window, so that being drawn always
// changes its size: the popup counts from then.
const OPENED = "opened";
const WINDOW = `
local layout = rex.layout.block{ flavor = "com.superlogical.terminal.shell", label = "kura approval", options = {
  shell = "none", command = rex.args.command, cwd = rex.args.cwd, env = rex.args.env, size = { columns = 40, rows = 10 },
  exit = { quick_exit_threshold_ms = 0 } } }
local made, err = rex.session.new_layer{ bounds = { 0.15, 0.15, 0.7, 0.7 }, focus = true, layout = layout }
if not made then made, err = rex.session.new_window{ focus = true, layout = layout } end
if not made then error(err, 0) end
local id = made.block_ids[1]
print("${OPENED}")
rex.call("session.disown_block", { session_id = rex.session_id, block_ids = { id } })

local seen = os.time()
local function home()
  local view, why = rex.session.view{}
  if not view then
    -- A busy server is no closed window.
    if os.time() - seen > 15 then error(why, 0) end
    return
  end
  seen = os.time()
  for _, w in ipairs(view.windows or {}) do
    for _, l in ipairs(w.layers or {}) do
      for _, b in ipairs(l.blocks or {}) do
        if b.block_id == id then return w.window_id end
      end
    end
  end
  rex.call("block.close", { session_id = rex.session_id, block_id = id })
  rex.stop(0)
end

local function drawn()
  local size = rex.block.call("com.superlogical.terminal", "size", { block_id = id })
  return size and size.owner == rex.args.client
end

rex.on("session_view_changed", home)
rex.every(1, home)
local tries = 0
while rex.args.several or not drawn() do
  local window = home()
  tries = tries + 1
  if rex.args.several or tries > 15 then
    rex.call("client.perform", { client_id = rex.args.client, action = "session.select", session_id = rex.session_id,
      args = { session_id = rex.session_id, window_id = window }, timeout_ms = 3000 })
    break
  end
  rex.sleep(0.1)
end
home()
`;

export function rexWindow(app: RexApp, command: string[]): string[] {
  const { KURA_HOME } = process.env;
  const args = { client: app.client, several: app.several, command, cwd: process.cwd(), env: KURA_HOME ? { KURA_HOME } : undefined };
  return rex("do", "--fail-fast", "-s", app.session, "-e", WINDOW, "--args", JSON.stringify(args));
}

// Whether the script got as far as a window.
export async function rexOpened(stdout: ReadableStream<Uint8Array>): Promise<boolean> {
  return (await new Response(stdout).text()).startsWith(OPENED);
}
