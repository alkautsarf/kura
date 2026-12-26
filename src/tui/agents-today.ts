// What the agents did today with their own wallet, for the line on home. Undefined
// when there is no such wallet.
import { agentsWallet, readAgentsLog } from "../core/agents.ts";
import type { Agents } from "./paint/home.ts";

export async function agentsToday(now = new Date()): Promise<Agents | undefined> {
  try {
    const wallet = await agentsWallet();
    if (!wallet) return undefined;
    const today = (await readAgentsLog()).filter((e) => new Date(e.ts).toDateString() === now.toDateString() && e.did !== "connected");
    return {
      names: [...new Set(today.map((e) => e.agent))], stopped: wallet.stopped,
      done: today.filter((e) => e.did !== "refused").length, refused: today.filter((e) => e.did === "refused").length,
    };
  } catch {
    return undefined;
  }
}
