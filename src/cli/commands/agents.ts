import { readFileSync } from "node:fs";
import { formatUnits, stringToHex } from "viem";
import type { RealNetworks } from "../../daemon/money-status.ts";
import { agentsWallet, createAgentsWallet, finishStop, readAgentsLog, startAgents, stopAgents } from "../../core/agents.ts";
import { getKnownChain } from "../../core/chains.ts";
import { nameIn } from "../../core/money/purse.ts";
import { requireTouchId } from "../../core/keychain.ts";
import { getClient } from "../../core/rpc.ts";
import { withTimeout } from "../../core/promise.ts";
import { get, post } from "../client.ts";
import { COLOR } from "../format.ts";
import { close, limit, money, out, realLine, startToo, stopToo } from "./agents-money.ts";

export interface AgentsArgs {
  _: string[];
  as?: string;
  chain?: string;
  to?: string;
  data?: string;
  value?: string;
  gas?: string;
  message?: string;
  typed?: string;
  limit?: string;
  for?: string;
  on?: string;
  wallet?: string;
  anew?: true;
  all?: true;
  json?: true;
}

const USAGE = `usage: kura agents [--json]                         the wallets agents use without you
       kura agents create                           make the one for test networks (Touch ID)
       kura agents stop | start                     switch both off at once | the one for test networks on again (Touch ID)
       kura agents log [-n 50] [--json]             what the agents did
       kura agents send --as NAME --chain ID [--to 0x..] [--data 0x..] [--value WEI] [--gas N]
       kura agents sign --as NAME (--message TEXT | --typed FILE --chain ID)
real money, within a limit you set:
       kura agents money [--json]                   what is in it, the limit, what agents signed for
       kura agents money create [NAME]              make a wallet for it, or one more with a name (Touch ID)
       kura agents limit RULE [--for 1h] [--on base] [--anew] [--json]
                                                    RULE is 25/day, 100 total, 25/day 100 total or none
                                                    Touch ID when it allows more. --anew: the total starts again
       kura agents limit off [--all]                off at once, --all: in every wallet
       kura agents close [--json]                   take back every approval that is still open
       kura agents out [--to NAME] [--json]         send all of it to a wallet of yours (Touch ID)
       --wallet NAME                                with money, limit, close, out, send and sign: the one with this name`;

// By command, the options that have a value, and how many words come after it.
const KNOWS: Record<string, { values?: string[]; words?: number }> = {
  status: {}, create: {}, stop: {}, start: {}, log: { values: ["limit"] },
  send: { values: ["as", "chain", "to", "data", "value", "gas", "wallet"] },
  sign: { values: ["as", "chain", "message", "typed", "wallet"] },
  money: { values: ["wallet"], words: 2 }, limit: { values: ["for", "on", "wallet"], words: 3 }, close: { values: ["wallet"] }, out: { values: ["to", "wallet"] },
};
const SHORT: Record<string, string> = { "-n": "limit", "-c": "chain" };

// Strings, so that no address, amount or data is read as a number, and the word
// after an option is its value, whatever it starts with. What is not known stops
// the command: an agent must not sign something else than it wrote.
export function parse(argv: string[]): AgentsArgs {
  const args: AgentsArgs & Record<string, unknown> = { _: [] }, given: [name: string, value: string | true, as: string][] = [];
  const takes = new Set(Object.values(KNOWS).flatMap((k) => k.values ?? []));
  const no = (why: string) => new Error(`${why}\n${USAGE}`);
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i]!, [, long, value] = /^--([a-z]+)(?:=(.*))?$/s.exec(word) ?? [], name = SHORT[word] ?? long;
    if (!word.startsWith("-")) { args._.push(word); continue; }
    if (name === undefined) throw no(`not known: ${word}`);
    if (!takes.has(name)) { given.push([name, value ?? true, word]); continue; }
    if (value === undefined && i + 1 >= argv.length) throw no(`--${name} needs a value`);
    given.push([name, value ?? argv[++i]!, word]);
  }
  const [command = "status", ...words] = args._, { values = [], words: most = 0 } = KNOWS[command] ?? {};
  if (!Object.hasOwn(KNOWS, command)) throw no(`not known: ${command}`);
  const strange = [...given.filter(([name, value]) => !(values.includes(name) || (value === true && (name === "json" || ((name === "anew" || name === "all") && command === "limit"))))).map(([, , word]) => word), ...words.slice(most)];
  if (command === "money" && words.length && words[0] !== "create") strange.push(...words);
  if (strange.length) throw no(`not known: ${strange.join(" ")}`);
  for (const [name, value] of given) {
    if (name in args) throw no(`given twice: ${name}`);
    args[name] = value;
  }
  if (args.wallet === "") throw no("--wallet needs a name");
  if (command === "money" && words[0] === "create" && args.wallet !== undefined) throw no("the name of a new wallet comes right after create");
  return args;
}

export async function run(args: AgentsArgs): Promise<void> {
  switch (args._[0] ?? "status") {
    case "status": return status(args);
    case "create": return create();
    case "stop": {
      await stopAgents().catch(async (err: Error) => {
        // The switch itself holds: only the key is still where it was.
        if (!(await agentsWallet())?.stopped) throw err;
        console.error(`${COLOR.yellow}its key could not be put behind Touch ID${COLOR.reset}: ${err.message}. Try again with kura agents stop`);
      });
      console.log(`${COLOR.green}OK${COLOR.reset} stopped: agents sign nothing any more`);
      return stopToo();
    }
    case "start": {
      if (!(await startAgents())) return console.log("the agents' wallet is not stopped");
      console.log(`${COLOR.green}OK${COLOR.reset} agents can use their wallet for test networks again`);
      return startToo();
    }
    case "log": return log(args);
    case "send": return send(args);
    case "sign": return sign(args);
    case "money": return money(args);
    case "limit": return limit(args);
    case "close": return close(args);
    case "out": return out(args);
    default: throw new Error(USAGE);
  }
}

async function create(): Promise<void> {
  if (await agentsWallet()) throw new Error("the agents' wallet is already there: see `kura agents`");
  if (!(await requireTouchId("make a wallet that agents use without you"))) throw new Error("not made");
  const { address } = await createAgentsWallet();
  console.log(`${COLOR.green}OK${COLOR.reset} the agents' wallet: ${COLOR.bold}${address}${COLOR.reset}`);
  console.log(`Agents sign with it without asking you, on test networks and local chains only.
It has a new key of its own and nothing to do with your other wallets. Never put real money in it.
Give it some test coins (for example on Sepolia) for what agents try there.
Switch it off at any time: ${COLOR.bold}kura agents stop${COLOR.reset}
For real money there is a wallet of its own, with a limit: ${COLOR.bold}kura agents money${COLOR.reset}`);
}

interface Status { exists: boolean; address?: `0x${string}`; stopped: boolean; error?: string; realNetworks?: RealNetworks; wallets?: (RealNetworks & { name: string })[]; networks: { id: number; name: string; kind: string }[] }

async function status(args: AgentsArgs): Promise<void> {
  const answer = (await get("/agents")) as Status, { exists, address, stopped, error, networks } = answer;
  if (args.json) return console.log(JSON.stringify(answer));
  if (!exists) {
    console.log("There is no agents' wallet yet. With one, agents can try things on test networks without you.");
    return console.log(`Make it: ${COLOR.bold}kura agents create${COLOR.reset}`);
  }
  if (stopped && !error) await finishStop().catch((err: Error) => console.error(`${COLOR.yellow}its key is not behind Touch ID yet${COLOR.reset}: ${err.message}`));
  if (error || !address) throw new Error(error ?? "the agents' wallet has no address");
  console.log(`${COLOR.bold}agents' wallet${COLOR.reset}  ${address}`);
  console.log(`${stopped ? `${COLOR.yellow}stopped${COLOR.reset}, it signs nothing (kura agents start)` : "agents sign with it without asking you"}`);
  const { wallets = [] } = answer;
  console.log(`${(wallets.length ? wallets.map((it) => realLine(it, wallets.length > 1 || it.name !== "default" ? it.name : undefined)) : [realLine(answer.realNetworks)]).join("\n")}\n`);
  const width = Math.max(...networks.map((n) => n.name.length));
  const rows = await Promise.all(networks.map(async ({ id, name }) => {
    const symbol = getKnownChain(id)?.symbol ?? "ETH";
    const amount = await withTimeout(getClient(id).then((c) => c.getBalance({ address })), 5_000, "no answer").then((b) => `${formatUnits(b, 18)} ${symbol}`, () => `${COLOR.dim}no answer${COLOR.reset}`);
    return `  ${name.padEnd(width)}  ${String(id).padEnd(9)}  ${amount}`;
  }));
  console.log(rows.join("\n"));
}

async function log(args: AgentsArgs): Promise<void> {
  if (args.limit !== undefined && !/^[1-9]\d{0,8}$/.test(args.limit)) throw new Error("-n needs a whole number above 0");
  const entries = (await readAgentsLog()).slice(-Number(args.limit ?? 50));
  if (args.json) return entries.forEach((e) => console.log(JSON.stringify(e)));
  if (!entries.length) return console.log("agents did nothing yet");
  const width = Math.max(...entries.map((e) => e.agent.length));
  let day = "";
  for (const e of entries) {
    const at = new Date(e.ts);
    const today = at.toLocaleDateString("en-CA");
    if (today !== day) console.log(`${day ? "\n" : ""}${COLOR.bold}${day = today}${COLOR.reset}`);
    const how = e.did === "refused" ? `${COLOR.yellow}refused: ${e.reason}${COLOR.reset}` : [e.usd ? `${e.did}, counted $${e.usd.toFixed(2)}` : e.did, e.reason, e.txHash].filter(Boolean).join(" ");
    const named = e.wallet && e.wallet !== "money" ? nameIn(e.wallet) : undefined;
    const where = e.chainId && (getKnownChain(e.chainId)?.name ?? `network ${e.chainId}`);
    console.log(`  ${at.toTimeString().slice(0, 5)}  ${e.agent.padEnd(width)}  ${e.what}  ${COLOR.dim}${[where, named && `wallet ${named}`, e.site].filter(Boolean).join(", ")}${COLOR.reset}  ${how}`);
  }
}

// For agents: one line of JSON, and exit code 1 when the answer is no.
async function ask(args: AgentsArgs, kind: string, chainId: number, payload: Record<string, unknown>): Promise<void> {
  if (!args.as) throw new Error(`say who you are with --as NAME\n${USAGE}`);
  const answer = (await post("/agents/requests", { kind, chainId, source: "cli:agents", agent: args.as, payload, ...(args.wallet !== undefined && { wallet: `money:${args.wallet}` }) })) as { decision: string };
  console.log(JSON.stringify(answer));
  if (answer.decision !== "approve") process.exitCode = 1;
}

function chainOf(args: AgentsArgs): number {
  const id = Number(args.chain);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`which network? --chain ID\n${USAGE}`);
  return id;
}

async function send(args: AgentsArgs): Promise<void> {
  if (args.to === "") throw new Error("--to is empty: leave it out to deploy a contract");
  if (!args.to && !args.data) throw new Error(USAGE);
  return ask(args, "eth_sendTransaction", chainOf(args), { to: args.to, data: args.data, value: args.value, gas: args.gas });
}

async function sign(args: AgentsArgs): Promise<void> {
  if (args.message === "") throw new Error("the message is empty");
  if (args.message !== undefined && args.typed === undefined) return ask(args, "personal_sign", Number(args.chain) || (args.wallet === undefined ? 1 : 8453), { params: [stringToHex(args.message)] });
  if (args.typed === undefined || args.message !== undefined) throw new Error(USAGE);
  return ask(args, "eth_signTypedData_v4", chainOf(args), { params: [undefined, readFileSync(args.typed === "-" ? 0 : args.typed, "utf8")] });
}
