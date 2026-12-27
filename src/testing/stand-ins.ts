// Loaded before every test (bunfig.toml). Gives kura a home folder of its own,
// throwaway keys, and stand-ins for Touch ID, the terminal, the keychain and the
// chain. Nothing a test does can reach the real wallet, the screen or the
// network: a program or an address that is not listed here fails.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll } from "bun:test";
import { encodeAbiParameters, keccak256, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

export const home = mkdtempSync(join(tmpdir(), "kura-test-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));
process.env.KURA_HOME = home;
process.env.KURA_SIGNER = join(home, "signer");
for (const name of ["TMUX", "KURA_NO_TLS", "KURA_POPUP_PANE", "KURA_TERM_APP", "TENDERLY_USER", "TENDERLY_ACCOUNT", "TENDERLY_PROJECT"]) {
  delete process.env[name];
}

// --- wallets ---------------------------------------------------------------

const keys = { main: generatePrivateKey(), second: generatePrivateKey() };
export const wallets = {
  main: privateKeyToAccount(keys.main),
  second: privateKeyToAccount(keys.second),
};
export const SITE = "https://dapp.example";

mkdirSync(join(home, "keys"));
for (const [name, key] of Object.entries(keys)) writeFileSync(join(home, "keys", name), key);

export function writeState(sessions: Record<string, unknown> = {}): void {
  const profile = (name: "main" | "second") => ({ name, address: wallets[name].address, createdAt: "", watchOnly: false, source: "generated" });
  writeFileSync(join(home, "state.json"), JSON.stringify({ wallets: { main: profile("main"), second: profile("second") }, sessions, lastUpdated: "" }));
}
export function grant(name: "main" | "second"): Record<string, unknown> {
  return { [SITE]: { walletName: name, address: wallets[name].address, chainId: 8453, connectedAt: 0 } };
}
writeState();

function writeConfig(port: number): void {
  writeFileSync(join(home, "config.toml"), `default_wallet = "main"\ndaemon_port = ${port}\ntenderly_account = "test"\ntenderly_project = "test"\n`);
}
writeConfig(0);

// --- Touch ID --------------------------------------------------------------

const touchLog = join(home, "touch.log");
const touchHold = join(home, "touch.hold");
const quoted = (path: string) => `'${path}'`;
const touchNo = join(home, "touch.no");
const signerScript = `#!/bin/sh
if [ "$1" = auth ]; then echo "up $3" >> ${quoted(touchLog)}; [ -f ${quoted(touchNo)} ] && exit 2; exit 0; fi
if [ "$1" = store ]; then cat > ${quoted(join(home, "keys"))}/"$2"; exit 0; fi
[ -f ${quoted(join(home, "keys"))}/"$2" ] || exit 3
[ "$1" = has ] && exit 0
trap 'echo closed >> ${quoted(touchLog)}; exit 143' TERM
echo "up $4" >> ${quoted(touchLog)}
while [ -f ${quoted(touchHold)} ]; do sleep 0.02; done
[ -f ${quoted(touchNo)} ] && exit 2
echo touched >> ${quoted(touchLog)}
cat ${quoted(join(home, "keys"))}/"$2"
`;
function script(path: string, text: string): void {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}
script(process.env.KURA_SIGNER, signerScript);

export const touchId = {
  hold: () => writeFileSync(touchHold, ""),
  touch: () => rmSync(touchHold, { force: true }),
  // Whether the user says no when only his finger is asked for.
  refuse: (no: boolean) => (no ? writeFileSync(touchNo, "") : rmSync(touchNo, { force: true })),
  // What happened to the prompts so far: "up <reason>", "touched", "closed".
  log: (): string[] => (existsSync(touchLog) ? readFileSync(touchLog, "utf8").trim().split("\n").filter(Boolean) : []),
};

// --- the agents' real money --------------------------------------------------

// The folder with everything their money wallet uses: a Keychain that keeps
// its entries in files, the same Touch ID as above, networks and the lock.
const standIns = join(home, "stand-ins"), entries = join(standIns, "entries");
mkdirSync(entries, { recursive: true });
process.env.KURA_STAND_INS = standIns;
script(join(standIns, "kura-signer"), signerScript);
// Knows the two calls kura makes. fail.* holds a code and how many times,
// hang.* makes it wait, other.write is stored in place of what it is given.
script(join(standIns, "security"), `#!/bin/sh
cd ${quoted(standIns)} || exit 1
way=read
if [ "$1" = -i ]; then
  way=write
  IFS= read -r line
  eval "set -- $line"
fi
echo "$way" >> calls
if [ -f hang.$way ]; then
  while [ -f hang.$way ]; do sleep 0.02; done
  echo ended >> calls
fi
if [ -f fail.$way ]; then
  read -r code times < fail.$way
  if [ "$times" -gt 1 ]; then echo "$code $((times - 1))" > fail.$way; else rm fail.$way; fi
  exit "$code"
fi
[ "$1" = "$([ $way = read ] && echo find || echo add)-generic-password" ] || exit 2
shift
service= account= value=
while [ $# -gt 0 ]; do
  case "$1" in
    -s) service=$2; shift ;;
    -a) account=$2; shift ;;
    -l) shift ;;
    -w) value=$2; [ $way = write ] && shift ;;
    *) exit 2 ;;
  esac
  shift
done
entry="entries/$service $account"
if [ $way = read ]; then
  [ -f "$entry" ] || exit 44
  cat "$entry"
  echo
  exit 0
fi
[ -f "$entry" ] && exit 45
[ -f other.write ] && value=$(cat other.write)
printf %s "$value" > "$entry"
`);

const file = (name: string) => join(standIns, name);
type Way = "read" | "write";
export const money = {
  folder: standIns,
  // An entry by "service account"; null takes it away.
  get: (entry: string): string | undefined => (existsSync(join(entries, entry)) ? readFileSync(join(entries, entry), "utf8") : undefined),
  set: (entry: string, value: string | null): void => (value === null ? rmSync(join(entries, entry), { force: true }) : writeFileSync(join(entries, entry), value)),
  hang: (way: Way): void => writeFileSync(file(`hang.${way}`), ""),
  fail: (way: Way, code: number, times = 1): void => writeFileSync(file(`fail.${way}`), `${code} ${times}\n`),
  // Stores this instead of what it is given.
  other: (value: string): void => writeFileSync(file("other.write"), value),
  // The calls so far, "read" or "write", and "ended" when one that hung came to its end.
  calls: (): string[] => (existsSync(file("calls")) ? readFileSync(file("calls"), "utf8").trim().split("\n") : []),
  // By id, the fields of MoneyNetwork; what is left out is as on Base.
  networks: (named: Record<number, unknown>): void => writeFileSync(file("networks.json"), JSON.stringify(named)),
  // As at the start: no wallet, no limit, Base at chain.test, and a second address nobody serves.
  reset(): void {
    for (const name of ["hang.read", "hang.write", "fail.read", "fail.write", "other.write", "calls", ...readdirSync(standIns).filter((it) => it.startsWith("agents-money"))]) rmSync(file(name), { force: true });
    rmSync(entries, { recursive: true, force: true });
    mkdirSync(entries);
    money.networks({ 8453: { urls: ["https://chain.test/8453", "https://second.test"] } });
  },
};
money.reset();

// --- programs --------------------------------------------------------------

// Every program that was asked for, by its path or name.
export const started: string[] = [];

interface FakePopup { id: string; close: () => void }
export const terminal = {
  popups: [] as FakePopup[],
  raised: 0,
  // Which terminals are open.
  rex: true,
  tmux: "0 away\n1 test\n",
  apps: [] as unknown[],
  sessions: null as { session_id: string }[] | null,
  // Rex answers but opens no window.
  rexFull: false,
  // Every window that was opened, as it was asked for.
  opened: [] as string[][],
  // Set to make the search for a terminal wait.
  sessionLookup: undefined as Promise<void> | undefined,
};

// What was written to the keychain: "service account" to password.
export const keychain = new Map<string, string>();

const realSpawn = Bun.spawn;
function program(stdout: string, exited: Promise<number> = Promise.resolve(0)): unknown {
  const text = (s: string) => new Response(s).body;
  return { stdout: text(stdout), stderr: text(""), stdin: undefined, exited, kill: () => {} };
}
function popup(cmd: string[], id: string): unknown {
  const exit = Promise.withResolvers<number>();
  terminal.opened.push(cmd);
  terminal.popups.push({ id, close: () => exit.resolve(0) });
  return program("", exit.promise);
}
export const REX_APP = { client_id: "client:mac", info: { kind: "app", platform: "macos" }, principal: { transport: "unix" }, connection_state: "connected", session_ids: ["session:mine"] };
function fakeSpawn(options: { cmd: string[] }): unknown {
  const [bin = "", ...args] = options.cmd;
  started.push(bin);
  // Another Bun is a second kura of a test.
  if (bin === process.env.KURA_SIGNER || bin === "openssl" || bin === process.execPath || bin.startsWith(`${standIns}/`)) return realSpawn(options as never);
  switch (bin === "/usr/bin/security" ? "" : basename(bin)) {
    case "tmux": {
      if (args[0] === "list-sessions") return program(terminal.tmux, (terminal.sessionLookup ?? Promise.resolve()).then(() => (terminal.tmux ? 0 : 1)));
      if (args[0] !== "display-popup") break;
      return popup(options.cmd, /popup ([0-9a-f-]{36})/.exec(args.at(-1)!)![1]!);
    }
    case "rex": {
      if (args.includes("client.list")) return program(JSON.stringify({ clients: terminal.apps }), (terminal.sessionLookup ?? Promise.resolve()).then(() => (terminal.rex ? 0 : 4)));
      if (args.includes("session.list")) return program(JSON.stringify({ sessions: terminal.sessions }));
      if (!args.includes("do")) break;
      if (terminal.rexFull) return program("", Promise.resolve(1));
      return popup(options.cmd, JSON.parse(args.at(-1)!).command.at(-1));
    }
    case "osascript":
      terminal.raised += 1;
      return program("");
    case "security":
      if (args[0] === "-i") {
        return { ...(program("") as object), stdin: { write: (line: string) => {
          const [, service, account, key] = /-s (\S+) -a (\S+) .*-w (\S+)\n$/.exec(line)!;
          keychain.set(`${service} ${account}`, key!);
        }, end: () => {} } };
      }
      if (args[0] === "delete-generic-password") return program("", Promise.resolve(keychain.delete(`${args[2]} ${args[4]}`) ? 0 : 44));
      if (keychain.has(`${args[2]} ${args[4]}`)) return program(`${keychain.get(`${args[2]} ${args[4]}`)}\n`);
      for (const service of ["dev.api.tenderly", ...web.keys]) if (args.includes(service)) return program(service === "dev.rpc.ankr" ? "https://rpc.ankr.com/eth/test-ankr-key-000000000000\n" : "test-key\n");
      return { ...(program("", Promise.resolve(44)) as object), stderr: new Response("could not be found").body };
  }
  throw new Error(`no stand-in for ${options.cmd.join(" ")}`);
}
Bun.spawn = fakeSpawn as unknown as typeof Bun.spawn;

// --- chain and web ---------------------------------------------------------

// A place where a test can make the outside world wait.
class Gate {
  private wait: PromiseWithResolvers<void> | undefined;
  private seen = Promise.withResolvers<void>();
  hold(): void { this.wait = Promise.withResolvers(); this.seen = Promise.withResolvers(); }
  open(): void { this.wait?.resolve(); this.wait = undefined; }
  // Resolves once something waits here.
  reached(): Promise<void> { return this.seen.promise; }
  async pass(): Promise<void> { if (this.wait) { this.seen.resolve(); await this.wait.promise; } }
}

export const chain = {
  sent: [] as Hex[],
  // Every call to a chain: "8453 eth_call".
  calls: [] as string[],
  nonce: new Gate(),
  send: new Gate(),
};
// `reason` makes the simulation fail with it.
// `swap` is what it shows to come in and to go out of the wallet that sends.
export const simulation = {
  gate: new Gate(),
  from: [] as string[],
  reason: undefined as string | undefined,
  swap: undefined as { wei: bigint; token: string; amount: bigint } | undefined,
  // Transfers it shows besides, as logs.
  logs: [] as { address: string; topics: string[]; data?: string }[],
};
export const topic = (address: string) => `0x${address.slice(2).toLowerCase().padStart(64, "0")}`;
export const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
// A token whose symbol is many lines long.
export const TALL_TOKEN = "0x00000000000000000000000000000000000000ee";

// A token that does not answer.
export const SILENT_TOKEN = "0x00000000000000000000000000000000000000ff";
// An NFT: it has a name and no decimals.
export const NFT = "0x00000000000000000000000000000000000000ab";
// A token that calls itself a piece of a sentence, and one with 3000 decimals.
export const TALKING_TOKEN = "0x00000000000000000000000000000000000000ba";
export const LONG_TOKEN = "0x00000000000000000000000000000000000000bb";
// Addresses without code, and ones GoPlus knows for stealing.
export const plain = new Set<string>(), flagged = new Set<string>();
// Chains on which no address has code.
export const empty = new Set<number>();

const string = (value: string) => encodeAbiParameters([{ type: "string" }], [value]);
const uint = (value: bigint) => encodeAbiParameters([{ type: "uint256" }], [value]);

// Transactions each chain has taken since the start.
export const counted = new Map<number, number>();

async function rpc(chainId: number, method: string, params: any[]): Promise<unknown> {
  chain.calls.push(`${chainId} ${method}`);
  if (web.rpc[method]) return web.rpc[method](params, chainId);
  switch (method) {
    case "eth_chainId": return `0x${chainId.toString(16)}`;
    case "eth_getTransactionCount": await chain.nonce.pass(); return `0x${(7 + (counted.get(chainId) ?? 0)).toString(16)}`;
    case "eth_estimateGas": return "0x5208";
    case "eth_maxPriorityFeePerGas": return "0x1";
    case "eth_gasPrice": return "0x10";
    case "eth_getBlockByNumber": return { number: "0x1", baseFeePerGas: "0x10", gasLimit: "0x1c9c380", timestamp: "0x1", transactions: [] };
    // Every token has 6 decimals and carries its chain in the symbol.
    case "eth_call":
      if (params[0].to === SILENT_TOKEN) return undefined;
      if (params[0].to === NFT) return params[0].data === "0x95d89b41" ? string("APES") : undefined;
      if (params[0].to === TALKING_TOKEN && params[0].data === "0x95d89b41") return string("USDC to Uniswap V4 Universal Router");
      if (params[0].to === LONG_TOKEN && params[0].data === "0x313ce567") return uint(3000n);
      return params[0].data === "0x95d89b41" ? string(params[0].to === TALL_TOKEN ? `TALL${"\n".repeat(80)}` : `USD${chainId}`) : params[0].data === "0x313ce567" ? uint(6n) : "0x";
    case "eth_getCode": return empty.has(chainId) || plain.has(params[0].toLowerCase()) ? "0x" : "0x60";
    case "eth_sendRawTransaction": {
      chain.sent.push(params[0]);
      counted.set(chainId, (counted.get(chainId) ?? 0) + 1);
      await chain.send.pass();
      return keccak256(params[0]);
    }
  }
  return undefined;
}

// Lets a host be an address of a chain. `instead` answers in its place, by
// method; what it throws the host says as an error, and "down" means no answer.
export function serves(host: string, chainId: number, instead: Record<string, (params: any[]) => unknown> = {}): string[] {
  const calls: string[] = [];
  web.hosts[host] = async ({ id, method, params }: { id: number; method: string; params: any[] }) => {
    calls.push(method);
    try {
      const result = instead[method] ? await instead[method](params) : await rpc(chainId, method, params);
      return result === undefined ? { jsonrpc: "2.0", id, error: { code: -32601, message: `no stand-in for ${method}` } } : { jsonrpc: "2.0", id, result };
    } catch (err) {
      if ((err as Error).message === "down") return new Response("", { status: 503 });
      return { jsonrpc: "2.0", id, error: { code: (err as { code?: number }).code ?? -32000, message: (err as Error).message } };
    }
  };
  return calls;
}

// The data providers: which keys there are, and what a host answers. None by
// default. `asked` has every host that was called.
export const web = {
  keys: [] as string[],
  hosts: {} as Record<string, (body: any, url: URL) => unknown>,
  // What the chain knows besides, by method.
  rpc: {} as Record<string, (params: any[], chainId?: number) => unknown>,
  asked: [] as string[],
};

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: Request | string | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname === "127.0.0.1") return realFetch(input, init);
  if (url.hostname === "chain.test") {
    const call = JSON.parse(String(init?.body)) as { id: number; method: string; params: any[] };
    const result = await rpc(Number(url.pathname.slice(1)), call.method, call.params);
    return Response.json(result === undefined
      ? { jsonrpc: "2.0", id: call.id, error: { code: -32601, message: `no stand-in for ${call.method}` } }
      : { jsonrpc: "2.0", id: call.id, result });
  }
  if (url.hostname !== "chain.test") web.asked.push(url.hostname);
  if (url.hostname === "api.tenderly.co") {
    const from = JSON.parse(String(init?.body)).from as string;
    simulation.from.push(from);
    await simulation.gate.pass();
    const ok = simulation.reason === undefined, { swap } = simulation;
    const transaction_info = {
      balance_diff: swap ? [{ address: from, original: swap.wei.toString(), dirty: "0" }] : [],
      logs: [...simulation.logs, ...(swap ? [{ address: swap.token, topics: [TRANSFER, topic(TALL_TOKEN), topic(from)], data: uint(swap.amount) }] : [])].map((raw) => ({ raw })),
    };
    return Response.json({ transaction: { status: ok, gas_used: 21000, error_message: simulation.reason, transaction_info }, simulation: { status: ok } });
  }
  if (url.hostname === "api.gopluslabs.io" && url.pathname.includes("/address_security/")) {
    return Response.json({ result: { stealing_attack: flagged.has(url.pathname.split("/").at(-1)!) ? "1" : "0" } });
  }
  if (url.hostname === "api.gopluslabs.io" && url.pathname.includes("/token_security/")) {
    const address = url.searchParams.get("contract_addresses")!;
    return Response.json({ result: { [address]: { is_honeypot: flagged.has(address) ? "1" : "0", is_open_source: "1" } } });
  }
  if (web.hosts[url.hostname]) {
    // Whoever asks may stop waiting.
    const { signal } = init ?? {}, gone = new Promise<never>((_, no) => signal?.addEventListener("abort", () => no(signal.reason)));
    gone.catch(() => {});
    const answer = await Promise.race([web.hosts[url.hostname]!(init?.body ? JSON.parse(String(init.body)) : undefined, url), gone]);
    return answer instanceof Response ? answer : Response.json(answer);
  }
  throw new Error(`no stand-in for ${url.hostname}`);
}) as typeof fetch;
writeFileSync(join(home, "rpc.toml"), `[overrides]\n"1" = "https://chain.test/1"\n"8453" = "https://chain.test/8453"\n"143" = "https://chain.test/143"\n"11155111" = "https://chain.test/11155111"\n`);

// --- daemon ----------------------------------------------------------------

export interface Answer { decision?: string; txHash?: Hex; signature?: Hex; accounts?: string[]; error?: string }

let daemon: Promise<{ base: string; init: RequestInit }> | undefined;
let at = 0;
// The daemon's own server on a port the system picks, shared by all tests.
export function startDaemon(): Promise<{ base: string; init: RequestInit }> {
  daemon ??= (async () => {
    const { start } = await import("../daemon/server.ts");
    const { port, scheme, host } = await start();
    writeConfig(at = port);
    const secret = readFileSync(join(home, "secret"), "utf8").trim();
    return { base: `${scheme}://${host}:${port}`, init: { headers: { "X-Kura-Key": secret }, tls: { rejectUnauthorized: false } } as RequestInit };
  })();
  return daemon;
}

// `page` is the origin a browser would put on the call.
export async function call(path: string, body?: unknown, options: { signal?: AbortSignal; page?: string; method?: string } = {}): Promise<{ status: number; body: any }> {
  const { base, init } = await startDaemon();
  const resp = await fetch(base + path, {
    ...init,
    headers: { ...(init.headers as Record<string, string>), ...(options.page ? { Origin: options.page } : {}) },
    signal: options.signal,
    method: options.method ?? (body === undefined ? "GET" : "POST"),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: resp.status, body: await resp.json() };
}

let made = 0;
// Sends a request and waits until it is listed. `leave` hangs up, the way a
// closed tab does.
export async function ask(body: { kind: string; payload?: Record<string, unknown>; source?: string; chainId?: number }) {
  const mark = `ask-${made++}`;
  const caller = new AbortController();
  const page = !body.source;
  const answer: Promise<Answer> = call("/requests", {
    chainId: 8453,
    ...body,
    source: body.source ?? `shim:${SITE}`,
    origin: page ? SITE : undefined,
    payload: { ...body.payload, testMark: mark },
  }, { signal: caller.signal, page: page ? SITE : undefined }).then((r) => r.body, () => ({ error: "hung up" }));
  let id = "";
  await until(async () => {
    const { pending } = (await call("/requests")).body as { pending: { request: { id: string; payload: { testMark?: string } } }[] };
    id = pending.find((e) => e.request.payload.testMark === mark)?.request.id ?? "";
    return id !== "";
  });
  return {
    id,
    answer,
    leave: () => caller.abort(),
    decide: async (decision: "approve" | "reject") => (await call(`/requests/${id}/decision`, { decision })).status,
    listed: async () => (await call(`/requests/${id}`)).status === 200,
  };
}

export async function until(check: () => boolean | Promise<boolean>, what = "condition"): Promise<void> {
  const deadline = Date.now() + 4_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`${what} never came true`);
    await Bun.sleep(5);
  }
}

export function audit(): { type: string; payload: Record<string, unknown> }[] {
  const path = join(home, "audit.jsonl");
  return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
}

// Back to a quiet daemon: nothing pending, no popup, no Touch ID, no memory.
export async function settle(): Promise<void> {
  for (const gate of [chain.nonce, chain.send, simulation.gate]) gate.open();
  touchId.touch();
  terminal.sessionLookup = undefined;
  await call("/requests/reset", {});
  for (const popup of terminal.popups.splice(0)) popup.close();
  await Bun.sleep(30);
  terminal.popups.length = 0;
  terminal.raised = 0;
  terminal.opened.length = 0;
  terminal.rex = true;
  terminal.rexFull = false;
  terminal.tmux = "0 away\n1 test\n";
  terminal.apps = [REX_APP];
  terminal.sessions = [{ session_id: "session:first" }];
  chain.sent.length = 0;
  chain.calls.length = 0;
  web.rpc = {};
  (await import("../core/signer.ts")).forgetNumbers();
  simulation.from.length = 0;
  simulation.reason = undefined;
  simulation.swap = undefined;
  simulation.logs = [];
  plain.clear();
  empty.clear();
  flagged.clear();
  touchId.refuse(false);
  money.reset();
  (await import("../core/money/key.ts")).forgetKey();
  (await import("../core/money/item.ts")).forgetItem();
  (await import("../daemon/money.ts")).forgetMoney();
  (await import("../daemon/money-rule.ts")).forgetNo();
  rmSync(touchLog, { force: true });
  rmSync(join(home, "audit.jsonl"), { force: true });
  // Also what a test of the wallet's own screens chose.
  writeConfig(at);
  writeState();
}
