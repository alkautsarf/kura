import { COLOR } from "../format.ts";
import { ask, choose, confirm } from "../prompt.ts";
import {
  DEFAULT_HOT_CAPABILITIES,
  getBundledChain,
  listHotChains,
  loadAllChains,
  validateRpc,
  changeHotChains,
  isLocalChain,
  LOCAL_IDS,
  networkKind,
} from "../../core/chains.ts";
import type { ChainCapabilities, KuraChainConfig, Tier } from "../../core/types.ts";

interface ChainArgs {
  _: string[];
  yes?: boolean;
  name?: string;
  symbol?: string;
  testnet?: boolean;
}

export async function run(args: ChainArgs): Promise<void> {
  const sub = args._[0] ?? "list";
  switch (sub) {
    case "list":
    case "ls":
      return listCmd();
    case "add":
      return addCmd(args);
    case "remove":
    case "rm":
      return removeCmd(args);
    case "show":
      return showCmd(args);
    default:
      throw new Error(`unknown chain subcommand: ${sub}\nusage: kura chain [list|add|remove|show]`);
  }
}

async function listCmd(): Promise<void> {
  const all = await loadAllChains();
  const hot = new Set(listHotChains().map((c) => c.id));
  if (all.length === 0) {
    console.log("no chains configured");
    return;
  }
  const idW = Math.max(2, ...all.map((c) => String(c.id).length));
  const nameW = Math.max(4, ...all.map((c) => c.name.length));
  const symW = Math.max(3, ...all.map((c) => c.symbol.length));
  const head = `${COLOR.dim}${"id".padEnd(idW)}  ${"name".padEnd(nameW)}  ${"sym".padEnd(symW)}  tier  source  capabilities${COLOR.reset}`;
  console.log(head);
  for (const c of all.sort((a, b) => a.id - b.id)) {
    const src = hot.has(c.id) ? `${COLOR.green}hot${COLOR.reset}` : `${COLOR.dim}bundled${COLOR.reset}`;
    const tnet = c.testnet ? ` ${COLOR.dim}(testnet)${COLOR.reset}` : "";
    const caps = `${c.capabilities.history}/${c.capabilities.simulation}/${c.capabilities.risk}`;
    console.log(`${String(c.id).padEnd(idW)}  ${c.name.padEnd(nameW)}  ${c.symbol.padEnd(symW)}  ${String(c.tier).padEnd(4)}  ${src.padEnd(15)}  ${COLOR.dim}${caps}${COLOR.reset}${tnet}`);
  }
}

async function showCmd(args: ChainArgs): Promise<void> {
  const id = Number(args._[1]);
  if (!Number.isFinite(id)) throw new Error("usage: kura chain show <id>");
  const all = await loadAllChains();
  const c = all.find((x) => x.id === id);
  if (!c) throw new Error(`chain ${id} not found`);
  console.log(`${COLOR.bold}${c.name}${COLOR.reset}  (${c.id})`);
  console.log(`  symbol         ${c.symbol}`);
  console.log(`  tier           ${c.tier}${c.testnet ? "  (testnet)" : ""}`);
  console.log(`  rpcUrl         ${c.rpcUrl}`);
  console.log(`  explorer       ${c.explorer || "(none)"}`);
  if (c.hyperSyncUrl) console.log(`  hyperSyncUrl   ${c.hyperSyncUrl}`);
  if (c.alchemyNetwork) console.log(`  alchemy        ${c.alchemyNetwork}`);
  console.log(`  capabilities`);
  console.log(`    history      ${c.capabilities.history}`);
  console.log(`    simulation   ${c.capabilities.simulation}`);
  console.log(`    risk         ${c.capabilities.risk}`);
  console.log(`    contractSrc  ${c.capabilities.contractSource}`);
}

async function addCmd(args: ChainArgs): Promise<void> {
  const idArg = args._[1];
  const rpcArg = args._[2];
  if (!idArg || !rpcArg) {
    throw new Error("usage: kura chain add <id> <rpc-url> [--yes] [--name NAME] [--symbol SYM] [--testnet]");
  }
  const id = Number(idArg);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`bad chain id: ${idArg}`);
  if (getBundledChain(id)) {
    throw new Error(`${id} is a bundled chain; cannot override via chain.toml. For a local copy of it: anvil --fork-url URL --chain-id ${LOCAL_IDS.first}`);
  }
  const kind = networkKind(id);
  // A network with real money is the user's to add: he answers the questions.
  if (kind === "real" && !process.stdin.isTTY) {
    throw new Error(`${id} is not a test network, so only the user adds it, in a terminal. For a chain on this machine: anvil --chain-id ${LOCAL_IDS.first} (up to ${LOCAL_IDS.last})`);
  }
  const quiet = kind !== "real" && (args.yes || !process.stdin.isTTY);
  const entry = (chains: KuraChainConfig[]) => chains.find((c) => c.id === id);
  const existing = entry(listHotChains());
  if (quiet) await keepsItsNumber(existing, rpcArg);
  else if (existing && !args.yes) {
    const ok = await confirm(`chain ${id} (${existing.name}) already in chains.toml; overwrite?`, false);
    if (!ok) {
      console.log("cancelled");
      return;
    }
  }

  process.stdout.write(`${COLOR.dim}validating ${rpcArg}...${COLOR.reset} `);
  try {
    const { chainId } = await validateRpc(rpcArg, id);
    console.log(`${COLOR.green}ok${COLOR.reset} (chain id ${chainId})`);
  } catch (err) {
    console.log(`${COLOR.red}FAIL${COLOR.reset}`);
    throw new Error(`rpc validation failed: ${(err as Error).message}`);
  }

  const known = kind === "test" ? (Object.values(await import("viem/chains")) as { id?: number; name?: string; nativeCurrency?: { symbol: string } }[]).find((c) => c.id === id) : undefined;
  const usual = args.name || existing?.name || known?.name || (kind === "local" ? `Local ${id}` : `Chain ${id}`);
  const coin = args.symbol || existing?.symbol || known?.nativeCurrency?.symbol || "ETH";
  const name = quiet ? usual : await ask("name", usual);
  const symbol = (quiet ? coin : await ask("native symbol", coin)).toUpperCase();
  const explorer = quiet ? (existing?.explorer ?? "") : await ask("explorer url (optional)", "");
  const testnet = kind !== "real" || args.testnet || (await confirm("is this a testnet?", false));
  const hyperSync = quiet ? existing?.hyperSyncUrl : await ask("hypersync url (optional, leave blank for none)", "");
  const alchemyNet = quiet ? existing?.alchemyNetwork : await ask("alchemy network slug (optional, leave blank for none)", "");

  const capabilities: ChainCapabilities = { ...DEFAULT_HOT_CAPABILITIES };
  if (hyperSync) capabilities.history = "hypersync";
  if (alchemyNet) capabilities.risk = "goplus-partial";

  const tier: Tier = 2;
  const chain: KuraChainConfig = {
    id,
    name,
    symbol,
    tier,
    testnet: testnet || undefined,
    explorer,
    hyperSyncUrl: hyperSync || undefined,
    alchemyNetwork: alchemyNet || undefined,
    capabilities,
    // Without questions only the address changes.
    ...(quiet && existing ? { ...existing, name, symbol } : {}),
    rpcUrl: rpcArg,
  };

  await changeHotChains((chains) => {
    const now = entry(chains);
    if (quiet && now && now.rpcUrl !== existing?.rpcUrl && !sameNode(now.rpcUrl, rpcArg)) {
      throw new Error(`${id} was just taken by ${now.rpcUrl}. Start yours with a number of its own`);
    }
    return [...chains.filter((c) => c.id !== id), chain];
  });
  console.log(`${COLOR.green}OK${COLOR.reset} added ${name} (${id})`);
}

const answers = (chain: KuraChainConfig) => validateRpc(chain.rpcUrl, chain.id).then(() => true, () => false);

function sameNode(a: string, b: string): boolean {
  const plain = (url: string) => {
    try {
      const u = new URL(url);
      if (u.hostname === "localhost") u.hostname = "127.0.0.1";
      return u.href;
    } catch {
      return url;
    }
  };
  return plain(a) === plain(b);
}

// Several agents, each with a chain of its own: a number stays with the node it
// has as long as that one answers. A test network stays with its RPC for good.
async function keepsItsNumber(existing: KuraChainConfig | undefined, rpcUrl: string): Promise<void> {
  if (!existing || sameNode(existing.rpcUrl, rpcUrl)) return;
  const { id } = existing;
  if (!isLocalChain(id)) throw new Error(`${existing.name} (${id}) is already there. To give it another RPC: kura chain remove ${id}, then add it again`);
  if (!(await answers(existing))) return;
  const listed = new Map(listHotChains().map((c) => [c.id, c]));
  const locals = Array.from({ length: LOCAL_IDS.last - LOCAL_IDS.first + 1 }, (_, i) => LOCAL_IDS.first + i);
  const busy = await Promise.all(locals.map((n) => (listed.has(n) ? answers(listed.get(n)!) : false)));
  const free = locals.find((n) => !listed.has(n)) ?? locals.find((_, i) => !busy[i]);
  throw new Error(`${id} is in use at ${existing.rpcUrl}. ${free ? `Start yours with a number of its own: anvil --chain-id ${free}` : `All local numbers (${LOCAL_IDS.first} to ${LOCAL_IDS.last}) are in use: stop a chain first`}`);
}

async function removeCmd(args: ChainArgs): Promise<void> {
  const id = Number(args._[1]);
  if (!Number.isFinite(id)) throw new Error("usage: kura chain remove <id>");
  if (networkKind(id) === "real" && !process.stdin.isTTY) throw new Error(`${id} is not a test network, so only the user removes it, in a terminal`);
  if (getBundledChain(id)) {
    console.log(`${COLOR.yellow}WARN${COLOR.reset} ${id} is a bundled chain; nothing to remove`);
    return;
  }
  const hot = listHotChains();
  const found = hot.find((c) => c.id === id);
  if (!found) throw new Error(`chain ${id} not in chains.toml`);
  // Nobody there to ask: only a test network or a local chain gets this far.
  if (!args.yes && process.stdin.isTTY) {
    const ok = await confirm(`remove chain ${COLOR.bold}${found.name}${COLOR.reset} (${id})?`, false);
    if (!ok) {
      console.log("cancelled");
      return;
    }
  }
  await changeHotChains((chains) => chains.filter((c) => c.id !== id));
  console.log(`${COLOR.green}OK${COLOR.reset} removed ${found.name} (${id})`);
}
