import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Address } from "../types.ts";

export interface MoneyNetwork {
  name: string;
  // The only addresses asked, the first one first.
  urls: string[];
  // The coin as a token: 18 decimals and the price of the coin.
  wrapped: Address;
  tokens: Record<Address, { symbol: string; decimals: number; usd: number }>;
  // Chainlink, coin in dollars, 8 decimals.
  feed: Address;
  // Tells what the network adds to the fee (GasPriceOracle).
  fees: Address;
}

// Every function of these tokens is known: they move only for the owner, an
// allowance or a signature. So the limit holds exactly for them and the coin.
export const MONEY: Record<number, MoneyNetwork> = {
  8453: {
    name: "Base",
    urls: ["https://mainnet.base.org", "https://base-rpc.publicnode.com"],
    wrapped: "0x4200000000000000000000000000000000000006",
    tokens: { "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913": { symbol: "USDC", decimals: 6, usd: 1 } },
    feed: "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70",
    fees: "0x420000000000000000000000000000000000000F",
  },
};

// With stand-ins only what their networks.json names. What an entry leaves out
// is as on Base, so that a copy of it needs only `urls`.
export function moneyNetworks(): Record<number, MoneyNetwork> {
  const folder = process.env.KURA_STAND_INS;
  if (folder === undefined) return MONEY;
  const file = join(folder, "networks.json");
  if (!existsSync(file)) return {};
  const named = JSON.parse(readFileSync(file, "utf8")) as Record<string, Partial<MoneyNetwork>>;
  return Object.fromEntries(Object.entries(named).map(([id, it]) => [id, { ...MONEY[8453]!, ...it, urls: it.urls ?? [] }]));
}

export const moneyNetwork = (id: number): MoneyNetwork | undefined => moneyNetworks()[id];

// One of the tokens the limit holds exactly for. No `usd`: it costs what the coin costs.
export function moneyToken(id: number, token: string): { symbol: string; decimals: number; usd?: number } | undefined {
  const network = moneyNetwork(id), wanted = token.toLowerCase();
  if (!network) return undefined;
  if (network.wrapped.toLowerCase() === wanted) return { symbol: "WETH", decimals: 18 };
  return Object.entries(network.tokens).find(([address]) => address.toLowerCase() === wanted)?.[1];
}
