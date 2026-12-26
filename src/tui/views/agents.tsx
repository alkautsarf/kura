import { statSync } from "node:fs";
import { useKeyboard } from "@opentui/solid";
import { createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { fmtAddr } from "../../cli/format.ts";
import { agentsWallet, finishStop, readAgentsLog, stopAgents, type AgentsWallet } from "../../core/agents.ts";
import { getKnownChain } from "../../core/chains.ts";
import { copyToClipboard } from "../../core/clipboard.ts";
import { errorWords } from "../../core/error-words.ts";
import { PATH_AGENTS, PATH_AGENTS_LOG } from "../../core/paths.ts";
import { withTimeout } from "../../core/promise.ts";
import { Screen } from "../../look/index.ts";
import { get } from "../api.ts";
import type { ViewProps } from "../frame.tsx";
import { openUrl } from "../open-url.ts";
import { paintAgents, STOP, stopForm, type Coins, type Work } from "../paint/agents.ts";
import { amount } from "../paint/says.ts";
import { createSaid } from "../said.ts";

const BEHIND = "Its key is not behind Touch ID yet";
type Entry = Work & { chainId?: number };

export function AgentsView(props: ViewProps & { onClose: () => void }) {
  const [wallet, setWallet] = createSignal<AgentsWallet | null>(null);
  const [loaded, setLoaded] = createSignal(false);
  const [broken, setBroken] = createSignal<string>();
  const [coins, setCoins] = createSignal<Coins[] | null>(null);
  const [coinsWhy, setCoinsWhy] = createSignal<string>();
  const [work, setWork] = createSignal<Entry[]>([]);
  const [selected, setSelected] = createSignal(0);
  const [asking, setAsking] = createSignal(false);
  const [busy, setBusy] = createSignal("");
  const [error, setError] = createSignal("");
  const [said, say] = createSaid();
  let gone = false;

  async function readWallet(): Promise<void> {
    const before = wallet()?.address;
    try {
      const now = await agentsWallet();
      setWallet(now);
      setBroken(undefined);
      if (now && now.address !== before) void askCoins();
    } catch (err) {
      setWallet(null);
      setBroken((err as Error).message);
    }
    setLoaded(true);
  }
  async function readWork(): Promise<void> {
    const all = await readAgentsLog().catch(() => []), here = work()[selected()]?.ts, before = work().length;
    const next = all.filter((e) => Number.isFinite(Date.parse(e.ts))).reverse().map((e): Entry => ({
      ts: Date.parse(e.ts), agent: String(e.agent), what: String(e.what), site: e.site, did: e.did, hash: e.txHash, why: e.reason, chainId: e.chainId,
      network: e.chainId ? getKnownChain(e.chainId)?.name ?? `network ${e.chainId}` : undefined,
    }));
    setWork(next);
    // He stays on the entry he is reading; at the top he sees what is new.
    if (selected() && before && here) setSelected(Math.max(0, Math.min(next.length - 1, selected() + next.length - before)));
  }

  // What it has on every test network, each as soon as it answers.
  let round = 0;
  async function askCoins(): Promise<void> {
    const own = ++round, address = wallet()?.address, current = () => !gone && own === round;
    if (!address) return;
    try {
      const { networks } = await get<{ networks: { id: number; name: string }[] }>("/agents");
      if (!current()) return;
      setCoinsWhy(undefined);
      setCoins(networks.map(({ name }) => ({ name })));
      await Promise.all(networks.map(async ({ id, name }, n) => {
        const got = await withTimeout(get<{ balance: string }>(`/balance?chain=${id}&address=${address}`), 5_000).then(({ balance }): Coins => {
          const raw = BigInt(balance);
          return { name, amount: `${amount(raw, 18)} ${getKnownChain(id)?.symbol ?? "ETH"}`, some: raw > 0n };
        }, (): Coins => ({ name, silent: true }));
        if (current()) setCoins((all) => all && all.map((c, k) => (k === n ? got : c)));
      }));
    } catch (err) {
      if (current()) { setCoins(null); setCoinsWhy(`kura's daemon does not answer: ${errorWords(err)}`); }
    }
  }

  // Both files are on this Mac: a look at their age tells when agents did
  // something, or when it was made, stopped or started in a terminal.
  const age = (path: string) => { try { return statSync(path).mtimeMs; } catch { return 0; } };
  let seen: number[] = [];
  const look = () => {
    const now = [age(PATH_AGENTS), age(PATH_AGENTS_LOG)];
    if (now[0] !== seen[0]) void readWallet();
    if (now[1] !== seen[1]) void readWork();
    seen = now;
  };
  onMount(() => {
    look();
    // A stop that was cut off half way is brought to its end, as in the command line.
    void agentsWallet().then((w) => (w?.stopped ? finishStop() : undefined)).catch((err) => { if (!gone && !broken()) setError(`${BEHIND}: ${errorWords(err)}. Try again with ${STOP}`); });
  });
  const timer = setInterval(look, 1_500);
  onCleanup(() => { gone = true; clearInterval(timer); });

  async function stop(): Promise<void> {
    setError("");
    setBusy("Stopping them");
    try {
      await stopAgents();
      say("the agents are stopped");
    } catch (err) {
      // The switch itself can hold while the key is still where it was.
      const holds = (await agentsWallet().catch(() => null))?.stopped;
      setError(holds ? `They are stopped. ${BEHIND}: ${errorWords(err)}. Try again with ${STOP}` : `They are not stopped: ${errorWords(err)}`);
    }
    await readWallet();
    setBusy("");
    setAsking(false);
  }

  const chosen = () => work()[selected()];
  useKeyboard((key) => {
    if (asking()) {
      if (busy()) return;
      if (key.name === "y") void stop();
      else if (key.name === "n" || key.name === "escape") setAsking(false);
      return;
    }
    if (key.name === "escape") props.onClose();
    else if (key.name === "j" || key.name === "down") setSelected((n) => Math.max(0, Math.min(work().length - 1, n + 1)));
    else if (key.name === "k" || key.name === "up") setSelected((n) => Math.max(0, n - 1));
    else if (key.name === "g") { void readWallet().then(askCoins); void readWork(); }
    else if (key.name === "x" && wallet() && !wallet()!.stopped) setAsking(true);
    else if (key.name === "y" && wallet()) { const { address } = wallet()!; void copyToClipboard(address).then((ok) => say(ok ? `copied ${fmtAddr(address)}` : "copy failed")); }
    else if (key.name === "o") {
      const e = chosen(), explorer = e?.chainId && getKnownChain(e.chainId)?.explorer;
      if (e?.hash && explorer) void openUrl(`${explorer.replace(/\/$/, "")}/tx/${e.hash}`);
      else if (e?.hash) say("this network has no explorer");
    }
  });

  const canvas = createMemo(() => paintAgents(props.look, { ...props.place, toast: said() || props.place.toast }, {
    loaded: loaded(), broken: broken(), wallet: wallet(), coins: coins(), coinsWhy: coinsWhy(), work: work(), on: selected(), error: error() || undefined,
    form: asking() ? stopForm({ busy: busy() || undefined }) : undefined,
  }));
  return <Screen canvas={canvas()} />;
}
