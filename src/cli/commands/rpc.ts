import { COLOR } from "../format.ts";
import { BUNDLED_CHAINS, KNOWN_TESTNETS, getKnownChain, listHotChains } from "../../core/chains.ts";
import {
  RPC_PROVIDERS,
  readRpcSettings,
  writeRpcSettings,
  chainRoutes,
  redactUrl,
  ankrEnabled,
  type RpcProvider,
} from "../../core/providers.ts";
import { PATH_RPC } from "../../core/paths.ts";

const USAGE = `kura rpc                          show who answers for each chain
kura rpc provider <auto|public|ankr|alchemy>
kura rpc set <chainId> <url|keychain:service[:account]>   (placeholders: \${ANKR} \${ALCHEMY})
kura rpc unset <chainId>

Changes are written to ${PATH_RPC} and picked up live by the daemon.`;

export async function run(args: { _: string[] }): Promise<void> {
  const [sub, a, b] = args._;
  const s = await readRpcSettings();

  if (!sub || sub === "list" || sub === "show") {
    console.log(`${COLOR.bold}provider${COLOR.reset} ${s.provider}   ${COLOR.dim}${PATH_RPC}${COLOR.reset}`);
    const seen = new Set<number>();
    const chains = [...BUNDLED_CHAINS, ...listHotChains(), ...KNOWN_TESTNETS].filter((c) => !seen.has(c.id) && seen.add(c.id));
    for (const c of chains) {
      let url: string;
      try {
        url = (await chainRoutes(c)).map((r) => `${r.by} ${COLOR.dim}${redactUrl(r.url)}${COLOR.reset}`).join(", then ");
      } catch (e) {
        url = `${COLOR.red}error: ${(e as Error).message}${COLOR.reset}`;
      }
      const tag = s.overrides[String(c.id)] ? ` ${COLOR.dim}(override)${COLOR.reset}` : "";
      console.log(`  ${String(c.id).padEnd(9)} ${c.name.padEnd(14)} ${url}${tag}`);
    }
    console.log(`\nWho answers sees your address and where you are on the internet. Change one: kura rpc set <chainId> <url>`);
    if (await ankrEnabled()) console.log(`${COLOR.dim}Which tokens there are, their prices and the history: Ankr, asked seldom.${COLOR.reset}`);
    return;
  }

  if (sub === "provider") {
    if (!a || !RPC_PROVIDERS.includes(a as RpcProvider)) {
      console.error(`usage: kura rpc provider <${RPC_PROVIDERS.join("|")}>`);
      process.exit(1);
    }
    await writeRpcSettings({ ...s, provider: a as RpcProvider });
    console.log(`provider = ${a}`);
    return;
  }

  if (sub === "set") {
    const id = Number(a);
    if (!Number.isInteger(id) || !b) {
      console.error("usage: kura rpc set <chainId> <url|keychain:service[:account]>");
      process.exit(1);
    }
    if (!/^https?:\/\//.test(b) && !b.startsWith("keychain:")) {
      console.error("value must be an http(s) URL or keychain:service[:account]");
      process.exit(1);
    }
    if (!getKnownChain(id)) console.error(`${COLOR.dim}note: chain ${id} is not known to kura yet (add it with kura chain add)${COLOR.reset}`);
    await writeRpcSettings({ ...s, overrides: { ...s.overrides, [String(id)]: b } });
    console.log(`chain ${id} -> ${redactUrl(b)}`);
    return;
  }

  if (sub === "unset") {
    const id = String(Number(a));
    if (!s.overrides[id]) {
      console.log(`no override for chain ${a}`);
      return;
    }
    const { [id]: _removed, ...rest } = s.overrides;
    await writeRpcSettings({ ...s, overrides: rest });
    console.log(`chain ${id} override removed`);
    return;
  }

  console.log(USAGE);
}
