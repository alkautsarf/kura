// Base as the agents' real money sees it: its two addresses, the prices and a
// few contracts. Nothing is there until `up`, and nothing is left after `down`.
import { encodeAbiParameters, toFunctionSelector, type Hex } from "viem";
import { forgetPrices } from "../core/money/price.ts";
import type { Address } from "../core/types.ts";
import { serves, web } from "./stand-ins.ts";

export const WALLET: Address = "0x71a94f3ce1b2d7a0c9e6b5f4838271605f4e3d2c";
export const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", WETH: Address = "0x4200000000000000000000000000000000000006", CBETH: Address = "0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22";
export const NOW = 1_798_318_000;
// A contract, somebody's own address, one that borrows code, a token without a
// price and an NFT.
export const ROUTER: Address = "0x2626664c2603336E57B271c5C0b26F421741e481", FRIEND: Address = "0x00000000000000000000000000000000000000f1", BORROWS: Address = "0x00000000000000000000000000000000000000f2", SHARE: Address = "0x00000000000000000000000000000000000000c5", APE: Address = "0x00000000000000000000000000000000000000af";

const HOSTS = ["mainnet.base.org", "base-rpc.publicnode.com"];
export const urls = HOSTS.map((host) => `https://${host}`);
export const around = { chainId: 8453, wallet: WALLET, now: NOW, urls };

const uint = (...all: bigint[]) => encodeAbiParameters(all.map(() => ({ type: "uint256" as const })), all);
const text = (value: string) => encodeAbiParameters([{ type: "string" }], [value]);
const tokens: Record<string, [string, bigint]> = {
  [CBETH]: ["cbETH", 18n], [SHARE]: ["POOL", 18n], "0x4e65fe4dba92790696d040ac24aa414708f5c0ab": ["aBasUSDC", 6n], "0xb125e6687d4313864e53df431d5425969c15eb2f": ["cUSDCv3", 6n],
  "0xedc817a28e8b93b03976fbd4a3ddbc9f7d176c22": ["mUSDC", 8n], "0xcf3d55c10db69f28fd1a75bd73f3d8a2d9c595ad": ["aBascbETH", 18n],
};

export const base = {
  // Dollars by address, and those of the coin at both sources. "none": the
  // source knows of none. "down": it does not answer.
  prices: {} as Record<string, number>,
  coin: 2_500 as number | "down",
  tokens: "up" as "up" | "down",
  feed: { usd: 2_400, at: NOW - 60 },
  // Those of DefiLlama by its names, as of a moment. It does not answer without.
  llama: {} as Record<string, [usd: number, at: number]> | undefined,
  // What the wallet holds, and what it lets others take, of every token.
  held: 0n,
  allowed: 0n,
  // What eth_simulateV1 answers, one after the other, by address.
  runs: {} as Record<string, unknown[]>,
  // What it was asked.
  ran: [] as any[],
};

const [DECIMALS, SYMBOL, FEED, HELD, ALLOWED, SIZE, OPERATOR] = ["decimals()", "symbol()", "latestRoundData()", "balanceOf(address)", "allowance(address,address)", "getL1FeeUpperBound(uint256)", "getOperatorFee(uint256)"].map(toFunctionSelector);
function call({ to, data }: { to: string; data: Hex }): Hex {
  const token = Object.entries(tokens).find(([address]) => address.toLowerCase() === to.toLowerCase())?.[1];
  switch (data.slice(0, 10)) {
    case DECIMALS: if (token) return uint(token[1]); break;
    case SYMBOL: if (token || to.toLowerCase() === APE) return text(token?.[0] ?? "APES"); break;
    case FEED: return uint(1n, BigInt(base.feed.usd * 1e8), 0n, BigInt(base.feed.at), 1n);
    case HELD: return uint(base.held);
    case ALLOWED: return uint(base.allowed);
    // 0.00001 of the coin for each byte, and 0.0001 besides.
    case SIZE: return uint(BigInt(`0x${data.slice(10)}`) * 10n ** 13n);
    case OPERATOR: return uint(10n ** 14n);
  }
  throw Object.assign(new Error("execution reverted"), { code: 3 });
}

export function up(): void {
  forgetPrices();
  Object.assign(base, { prices: { [CBETH.toLowerCase()]: 2_700 }, coin: 2_500, tokens: "up", feed: { usd: 2_400, at: NOW - 60 }, llama: {}, held: 0n, allowed: 0n, runs: {}, ran: [] });
  for (const host of HOSTS) {
    serves(host, 8453, {
      eth_call: ([asked]) => call(asked),
      eth_getCode: ([who]) => (who.toLowerCase() === FRIEND || who.toLowerCase() === WALLET ? "0x" : who.toLowerCase() === BORROWS ? "0xef0100aa" : "0x60"),
      eth_simulateV1: (params) => {
        base.ran.push([host, ...params]);
        const next = base.runs[host]?.shift();
        if (next instanceof Error) throw next;
        return next ? [{ calls: next }] : undefined;
      },
    });
  }
  web.hosts["api.coingecko.com"] = (_, url) => {
    const token = url.searchParams.get("contract_addresses");
    if (token === null) return base.coin === "down" ? new Response("", { status: 429 }) : { ethereum: { usd: base.coin } };
    if (base.tokens === "down") return new Response("", { status: 429 });
    return token in base.prices ? { [token]: { usd: base.prices[token] } } : {};
  };
  web.hosts["coins.llama.fi"] = (_, url) => {
    if (!base.llama) return new Response("", { status: 503 });
    const names = url.pathname.split("/").at(-1)!.split(",");
    return { coins: Object.fromEntries(names.flatMap((name) => { const [price, timestamp] = base.llama![name] ?? []; return price === undefined ? [] : [[name, { price, timestamp, symbol: "X", confidence: 0.99 }]]; })) };
  };
}
export function down(): void {
  for (const host of [...HOSTS, "api.coingecko.com", "coins.llama.fi"]) delete web.hosts[host];
  forgetPrices();
}
