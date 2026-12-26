import { readFileSync } from "node:fs";
import mri from "mri";
import { formatUnits, stringToHex } from "viem";
import { agentsWallet, createAgentsWallet, finishStop, readAgentsLog, startAgents, stopAgents } from "../../core/agents.ts";
import { getKnownChain } from "../../core/chains.ts";
import { requireTouchId } from "../../core/keychain.ts";
import { getClient } from "../../core/rpc.ts";
import { withTimeout } from "../../core/promise.ts";
import { get, post } from "../client.ts";
import { COLOR } from "../format.ts";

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
  json?: boolean;
}

const USAGE = `usage: kura agents                                  what it is, and what is in it
       kura agents create                           make it (Touch ID)
       kura agents stop | start                     switch it off at once, or on again (Touch ID)
       kura agents log [-n 50] [--json]             what the agents did
       kura agents send --as NAME --chain ID [--to 0x..] [--data 0x..] [--value WEI] [--gas N]
       kura agents sign --as NAME (--message TEXT | --typed FILE --chain ID)`;

// Strings, so that no address, amount or data is read as a number, and the word
// after an option is its value, whatever it starts with. What is not known stops
// the command: an agent must not sign something else than it wrote.
const VALUES = ["as", "chain", "to", "data", "value", "gas", "message", "typed", "limit"];
export function parse(argv: string[]): AgentsArgs {
  const words: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i] === "-n" ? "limit" : argv[i] === "-c" ? "chain" : argv[i]!.replace(/^--/, "");
    const takes = argv[i]!.startsWith("-") && VALUES.includes(name);
    if (takes && i + 1 >= argv.length) throw new Error(`--${name} needs a value\n${USAGE}`);
    words.push(takes ? `--${name}=${argv[++i]}` : argv[i]!);
  }
  const args = mri<any>(words, { string: VALUES, boolean: ["json"] });
  const strange = [...Object.keys(args).filter((k) => k !== "_" && k !== "json" && !VALUES.includes(k)), ...args._.slice(1)];
  const twice = VALUES.filter((k) => Array.isArray(args[k]));
  if (strange.length || twice.length) throw new Error(`${strange.length ? `not known: ${strange.join(" ")}` : `given twice: ${twice.join(" ")}`}\n${USAGE}`);
  return args;
}

export async function run(args: AgentsArgs): Promise<void> {
  switch (args._[0] ?? "status") {
    case "status": return status();
    case "create": return create();
    case "stop": {
      await stopAgents().catch(async (err: Error) => {
        // The switch itself holds: only the key is still where it was.
        if (!(await agentsWallet())?.stopped) throw err;
        console.error(`${COLOR.yellow}its key could not be put behind Touch ID${COLOR.reset}: ${err.message}. Try again with kura agents stop`);
      });
      return console.log(`${COLOR.green}OK${COLOR.reset} stopped: the agents' wallet signs nothing any more`);
    }
    case "start": {
      if (!(await startAgents())) return console.log("the agents' wallet is not stopped");
      return console.log(`${COLOR.green}OK${COLOR.reset} agents can use their wallet again`);
    }
    case "log": return log(args);
    case "send": return send(args);
    case "sign": return sign(args);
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
Switch it off at any time: ${COLOR.bold}kura agents stop${COLOR.reset}`);
}

interface Status { exists: boolean; address?: `0x${string}`; stopped: boolean; error?: string; networks: { id: number; name: string; kind: string }[] }

async function status(): Promise<void> {
  const { exists, address, stopped, error, networks } = (await get("/agents")) as Status;
  if (!exists) {
    console.log("There is no agents' wallet yet. With one, agents can try things on test networks without you.");
    return console.log(`Make it: ${COLOR.bold}kura agents create${COLOR.reset}`);
  }
  if (stopped && !error) await finishStop().catch((err: Error) => console.error(`${COLOR.yellow}its key is not behind Touch ID yet${COLOR.reset}: ${err.message}`));
  if (error || !address) throw new Error(error ?? "the agents' wallet has no address");
  console.log(`${COLOR.bold}agents' wallet${COLOR.reset}  ${address}`);
  console.log(`${stopped ? `${COLOR.yellow}stopped${COLOR.reset}, it signs nothing (kura agents start)` : "agents sign with it without asking you"}`);
  console.log("real networks: off\n");
  const width = Math.max(...networks.map((n) => n.name.length));
  const rows = await Promise.all(networks.map(async ({ id, name }) => {
    const symbol = getKnownChain(id)?.symbol ?? "ETH";
    const amount = await withTimeout(getClient(id).then((c) => c.getBalance({ address })), 5_000, "no answer").then((b) => `${formatUnits(b, 18)} ${symbol}`, () => `${COLOR.dim}no answer${COLOR.reset}`);
    return `  ${name.padEnd(width)}  ${String(id).padEnd(9)}  ${amount}`;
  }));
  console.log(rows.join("\n"));
}

async function log(args: AgentsArgs): Promise<void> {
  const entries = (await readAgentsLog()).slice(-(Number(args.limit) || 50));
  if (args.json) return entries.forEach((e) => console.log(JSON.stringify(e)));
  if (!entries.length) return console.log("agents did nothing yet");
  const width = Math.max(...entries.map((e) => e.agent.length));
  let day = "";
  for (const e of entries) {
    const at = new Date(e.ts);
    const today = at.toLocaleDateString("en-CA");
    if (today !== day) console.log(`${day ? "\n" : ""}${COLOR.bold}${day = today}${COLOR.reset}`);
    const how = e.did === "refused" ? `${COLOR.yellow}refused: ${e.reason}${COLOR.reset}` : [e.did, e.reason, e.txHash].filter(Boolean).join(" ");
    const where = e.chainId && (getKnownChain(e.chainId)?.name ?? `network ${e.chainId}`);
    console.log(`  ${at.toTimeString().slice(0, 5)}  ${e.agent.padEnd(width)}  ${e.what}  ${COLOR.dim}${[where, e.site].filter(Boolean).join(", ")}${COLOR.reset}  ${how}`);
  }
}

// For agents: one line of JSON, and exit code 1 when the answer is no.
async function ask(args: AgentsArgs, kind: string, chainId: number, payload: Record<string, unknown>): Promise<void> {
  if (!args.as) throw new Error(`say who you are with --as NAME\n${USAGE}`);
  const answer = (await post("/agents/requests", { kind, chainId, source: "cli:agents", agent: args.as, payload })) as { decision: string };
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
  if (args.message !== undefined && args.typed === undefined) return ask(args, "personal_sign", Number(args.chain) || 1, { params: [stringToHex(args.message)] });
  if (args.typed === undefined || args.message !== undefined) throw new Error(USAGE);
  return ask(args, "eth_signTypedData_v4", chainOf(args), { params: [undefined, readFileSync(args.typed === "-" ? 0 : args.typed, "utf8")] });
}
