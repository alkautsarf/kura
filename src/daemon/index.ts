import { everyMoney, lookAgain, noticeStop } from "./money.ts";
import { start } from "./server.ts";
import { reloadHotChains } from "../core/chains.ts";
import { waitForLock } from "../core/money/lock.ts";

export async function run(): Promise<void> {
  await reloadHotChains();
  const handle = await start();
  console.log(`kura daemon listening on ${handle.scheme}://${handle.host}:${handle.port}`);
  if (handle.proxy) {
    console.log(`csp-strip proxy listening on http://${handle.proxy.host}:${handle.proxy.port} for ${handle.proxy.domains.join(", ")}`);
  }
  console.log(`pid ${process.pid}`);
  // The agents' real money belongs to one daemon at a time.
  waitForLock(() => { lookAgain(); void everyMoney().then(noticeStop).catch(() => {}); });
  const shutdown = async (signal: string) => {
    console.log(`\nreceived ${signal}, stopping daemon`);
    await handle.stop();
    process.exit(0);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  await new Promise<void>(() => {});
}
