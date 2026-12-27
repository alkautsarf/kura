import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { signerLock } from "../keychain.ts";
import { MoneyRefusal } from "./types.ts";

// The programs of the agents' money wallet, by their full path. What somebody
// sets in the environment or in a folder leads to no others.
export interface Place {
  security: string;
  signer?: string;
  // Where the count and the lock lie, and networks.json of the stand-ins.
  folder: string;
}

export const SECURITY = "/usr/bin/security";
export const SIGNERS = ["/opt/homebrew/bin/kura-signer", "/usr/local/bin/kura-signer"];

// The home folder this user has in the system. Bun's userInfo() repeats HOME.
let own: string | undefined;
const ownHome = () => (own ||= Bun.spawnSync(["/usr/bin/id", "-P"]).stdout.toString().trim().split(":").at(-2) ?? "");

// Throws where there is no money wallet. KURA_STAND_INS names a folder with
// both programs, networks.json, the count and the lock: all of it is pretended, or nothing.
export function place(): Place {
  const none = (why: string) => new MoneyRefusal("real_networks_off", `${why}: real money is off`);
  const folder = process.env.KURA_STAND_INS;
  if (folder !== undefined) {
    const [security, signer] = [join(folder, "security"), join(folder, "kura-signer")];
    if (!folder.startsWith("/") || !existsSync(security) || !existsSync(signer)) throw none("a stand-in is missing");
    return { security, signer, folder };
  }
  if (process.env.NODE_ENV === "test") throw none("this is a test without stand-ins");
  if (process.env.KURA_SIGNER !== undefined || process.env.KURA_HOME !== undefined || homedir() !== ownHome()) throw none("this kura runs with settings of its own");
  if (!existsSync(SECURITY)) throw none("there is no Keychain here");
  return { security: SECURITY, signer: SIGNERS.find((path) => existsSync(path)), folder: join(ownHome(), ".kura") };
}

// The file with the rule and the count (item.ts).
export const itemPath = (): string => join(place().folder, "agents-money");

// How long an answer of the Keychain may take, and how long until it is asked again.
export const patience = { call: 5_000, again: 50 };

interface Ran { stdout: string; stderr: string; code: number }

async function run(cmd: string[], options: { stdin?: string; signal?: AbortSignal } = {}): Promise<Ran> {
  const { stdin, signal } = options;
  const proc = Bun.spawn({ cmd, stdin: stdin === undefined ? "ignore" : new Blob([stdin]), stdout: "pipe", stderr: "pipe", signal });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { stdout, stderr, code };
}

// --- the Keychain ----------------------------------------------------------

// The whole Mac shares one Keychain service. So one call at a time, and one that
// runs is left to end by itself, however long it takes: the next one waits, and
// whoever waited too long is told so and starts none any more.
let last: Promise<unknown> = Promise.resolve();
async function security(args: string[], stdin?: string): Promise<Ran> {
  const { security } = place();
  const late = Promise.withResolvers<never>();
  let over = false;
  const timer = setTimeout(() => { over = true; late.reject(new MoneyRefusal("unreachable", "the Keychain does not answer: try again")); }, patience.call);
  const turn = last.then(() => (over ? late.promise : run([security, ...args], { stdin })));
  last = turn.catch(() => {});
  return Promise.race([turn, late.promise]).finally(() => clearTimeout(timer));
}

const NOT_THERE = 44;

// What `good` makes of an entry. One that fails is asked for twice more.
export async function entry<T>(service: string, account: string, good: (value: string) => T | undefined): Promise<T | "missing" | "unreadable"> {
  for (let again = 0; ; again++) {
    const { stdout, code } = await security(["find-generic-password", "-s", service, "-a", account, "-w"]);
    if (code === NOT_THERE) return "missing";
    const found = code === 0 ? good(stdout.replace(/\n$/, "")) : undefined;
    if (found !== undefined) return found;
    if (code === 0 || again === 2) return "unreadable";
    await Bun.sleep(patience.again);
  }
}

// Never over one that is there. Over stdin, where no other program sees it.
// Whether it is there says only what is read afterwards.
export async function keep(service: string, account: string, label: string, value: string): Promise<void> {
  await security(["-i"], `add-generic-password -s ${service} -a ${account} -l "${label}" -w ${value}\n`);
  if ((await entry(service, account, (found) => (found === value ? true : undefined))) !== true) {
    throw new MoneyRefusal("unreachable", "the Keychain did not take it: try again");
  }
}

// --- the finger ------------------------------------------------------------

async function signer(args: string[], signal?: AbortSignal): Promise<Ran> {
  const { signer } = place();
  if (!signer) throw new MoneyRefusal("real_networks_off", "this needs Touch ID, and the kura-signer helper is not installed");
  return signerLock(async () => {
    signal?.throwIfAborted();
    const ran = await run([signer, ...args], { signal });
    signal?.throwIfAborted();
    return ran;
  });
}

// Whether he put his finger on it. `signal` closes the question. One question
// at a time, also with those of his own wallets.
export async function finger(reason: string, signal?: AbortSignal): Promise<boolean> {
  const { code, stderr } = await signer(["auth", "-m", reason], signal);
  if (code !== 0 && code !== 2) throw new Error(`kura-signer auth failed: ${stderr.trim()}`);
  return code === 0;
}

// The key of one of his own wallets, which `out` pays to. Null after his no.
export async function ownKey(name: string, reason: string, signal?: AbortSignal): Promise<string | null> {
  const { code, stdout, stderr } = await signer(["get", name, "-m", reason], signal);
  if (code !== 0 && code !== 2) throw new Error(code === 3 ? `the key of ${name} is not in the Keychain` : `kura-signer get failed: ${stderr.trim()}`);
  return code === 0 ? stdout.trim() : null;
}
