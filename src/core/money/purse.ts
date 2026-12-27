import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PATH_AGENTS_LOG } from "../paths.ts";
import type { Address } from "../types.ts";
import { place } from "./programs.ts";
import { MoneyRefusal, type Rule } from "./types.ts";

// The agents can have several wallets for real money, each with a key, a count,
// a limit and a line of its own. All that kura knows of one is in its purse, and
// whoever does something with a wallet is given that purse: there is none that
// is taken when nobody named one.
export interface Purse {
  readonly name: string;
  // Its place in the Keychain.
  readonly account: string;
  // Its tag in the log.
  readonly tag: MoneyTag;
  // What is kept of the key while kura runs: its address, and what seals the
  // count (item.ts). Neither can sign.
  known?: { address: Address; seal: Buffer };
  // That there is no key was found out, and only the daemon that has the lock makes one.
  none: boolean;
  // The count as this kura wrote it last, or read it first as the one daemon that writes.
  latest?: string;
  // One thing after the other, on all networks.
  line: Promise<unknown>;
  inside: number;
  // Rules that allow less, from the moment they are asked for until they are written.
  readonly ahead: Set<Rule>;
  // How often it was turned off: that also ends a question that is still open.
  offs: number;
  // When a network last did not answer. Who waited behind that request hears it at once.
  readonly quiet: Map<number, number>;
  // What was signed last on each network, and by whom. By the time this Mac was up.
  readonly last: Map<number, { nonce: number; at: number; agent: string }>;
}

// One that has a key: what signs, counts and speaks to a network is given this.
export interface MoneyWallet { of: Purse; address: Address }

export type MoneyTag = "money" | `money:${string}`;

// The first one. It was there before the others could have a name, so its key,
// its file and its lines in the log are where they always were.
export const FIRST = "default";
export const MOST_PURSES = 8;
const NAME = /^[a-z][a-z0-9-]{0,19}$/;
// `key` is where the first one lies in the Keychain, the others mean something else here.
export const EVERY = "all";
const TAKEN = ["key", "agents", EVERY, "money", "off", "none", "create", "test"];
const NAMES = "1 to 20 of a-z, 0-9 and -, with a letter first";

// What is wrong with a name for a new one, or undefined.
export function badName(name: unknown): string | undefined {
  if (typeof name !== "string" || !NAME.test(name)) return `a name is ${NAMES}`;
  return TAKEN.includes(name) ? `"${name}" is not free as a name` : undefined;
}

const purses = new Map<string, Purse>();
export function purse(name: string): Purse {
  const there = purses.get(name);
  if (there) return there;
  if (name !== FIRST && badName(name)) throw new MoneyRefusal("bad_request", badName(name)!);
  const made: Purse = {
    name, account: name === FIRST ? "key" : name, tag: name === FIRST ? "money" : `money:${name}`,
    none: false, line: Promise.resolve(), inside: 0, ahead: new Set(), offs: 0, quiet: new Map(), last: new Map(),
  };
  purses.set(name, made);
  return made;
}
export const allPurses = (): Purse[] => [...purses.values()];

// The file with its rule and its count (item.ts). A dash, since the temporary
// file of the first one has a dot.
export const itemPath = ({ name }: Pick<Purse, "name">): string => join(place().folder, name === FIRST ? "agents-money" : `agents-money-${name}`);

// What kura says names the command that helps. For another wallet than the first
// one that command has to name it too.
export const withName = (words: string, { name }: Pick<Purse, "name">): string => (name === FIRST ? words : words.replace(/kura agents (limit|close|out)\b(?! --wallet)/g, `kura agents $1 --wallet ${name}`));

// The name in a tag of the log. Undefined for what is not of real money.
export function nameIn(tag: unknown): string | undefined {
  if (tag === "money") return FIRST;
  const name = typeof tag === "string" && tag.startsWith("money:") ? tag.slice(6) : undefined;
  return name !== undefined && !badName(name) ? name : undefined;
}

// Names that something here speaks of: a line in the log, or a count. Whether
// there is a wallet says only the Keychain, so a file that somebody makes adds
// none, and one that is gone hides none that ever did something. The first one is
// always among them. What cannot be read takes away nothing that the rest knows,
// and `unread` hears it.
const MOST_FILES = 32;
export function namesSeen(unread: (err: unknown) => void = () => {}): string[] {
  const { folder } = place(), names = new Set([FIRST, ...allPurses().filter((it) => it.known).map((it) => it.name)]);
  try {
    // Of a wallet that is not there the log has only the no. This is asked for
    // often, so a line is read only when it has a name that is new.
    if (existsSync(PATH_AGENTS_LOG)) for (const line of readFileSync(PATH_AGENTS_LOG, "utf8").split("\n")) {
      const name = /"wallet":"money:([a-z0-9-]{1,20})"/.exec(line)?.[1];
      if (name === undefined || names.has(name) || badName(name)) continue;
      try { const { did, wallet } = JSON.parse(line) as { did?: string; wallet?: string }; if (did !== "refused" && wallet === `money:${name}`) names.add(name); } catch {}
    }
  } catch (err) { unread(err); }
  try {
    const files = existsSync(folder) ? readdirSync(folder).filter((it) => it.startsWith("agents-money-")).map((it) => it.slice(13)) : [];
    for (const name of files.filter((it) => !badName(it) && !names.has(it)).slice(0, MOST_FILES)) names.add(name);
  } catch (err) { unread(err); }
  return [...names];
}
