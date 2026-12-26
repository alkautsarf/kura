import { existsSync } from "node:fs";
import { render, useKeyboard, useRenderer } from "@opentui/solid";
import { createEffect, createMemo, createResource, createSignal, onCleanup, onMount, Show } from "solid-js";
import { formatUnits } from "viem";
import { fmtAddr } from "../cli/format.ts";
import { getKnownChain, reloadHotChains } from "../core/chains.ts";
import { copyToClipboard } from "../core/clipboard.ts";
import { getConfig, getWallet, isBiometryMigrated, listWallets, setDefaultWallet, writeConfig } from "../core/config.ts";
import type { History } from "../core/history.ts";
import { KURA_HOME } from "../core/paths.ts";
import type { AllChainsPortfolio } from "../core/portfolio.ts";
import { attachRestoreHandlers, disableTerminalNotifications, disableThemeReports, quit, setActiveRenderer } from "../core/terminal.ts";
import type { ActivityItem, Address, KuraChainConfig, NetworkMode, Portfolio, WalletProfile } from "../core/types.ts";
import { askTerminal, typeInto } from "../look/ask.ts";
import { createLook, type Place, type Told } from "../look/index.ts";
import { agentsToday } from "./agents-today.ts";
import { client, get, getSignal, tlsOpts } from "./api.ts";
import { openUrl } from "./open-url.ts";
import { held } from "./paint/coins.ts";
import type { HomeState } from "./paint/home.ts";
import { AgentsView } from "./views/agents.tsx";
import { AllChainsView } from "./views/all-chains.tsx";
import { ChainView } from "./views/chains.tsx";
import { ConnectionsView } from "./views/connections.tsx";
import { HistoryView } from "./views/history.tsx";
import { HomeView } from "./views/home.tsx";
import { KeysView } from "./views/keys.tsx";
import { ReceiveView } from "./views/receive.tsx";
import { SendView } from "./views/send.tsx";
import { TxDetailView } from "./views/tx.tsx";
import { WalletView } from "./views/wallets.tsx";
import { WatchView } from "./views/watch.tsx";

// Toggle debug keystroke / lifecycle logging by setting KURA_TUI_DEBUG=1. Writes
// to /tmp/kura-tui-keys.log. Used for diagnosing input pipeline bugs (e.g. the
// DEC 997 flood that drowned out ESC keystrokes pre-v0.1.19); off by default
// because the appendFileSync per byte adds measurable overhead.
const DEBUG_LOG = process.env.KURA_TUI_DEBUG === "1";
function dbglog(msg: string): void {
  if (!DEBUG_LOG) return;
  try {
    const t = process.hrtime.bigint();
    const ts = `${(Number(t) / 1e6).toFixed(3)}`;
    require("node:fs").appendFileSync("/tmp/kura-tui-keys.log", `${ts}ms ${msg}\n`);
  } catch { /* best effort */ }
}

type View = "home" | "send" | "receive" | "history" | "connections" | "watch" | "wallets" | "chains" | "tx" | "all-chains" | "agents" | "keys";

interface AppProps {
  wallet: WalletProfile;
  walletList: WalletProfile[];
  initialChainId: number;
  initialMode: NetworkMode;
  told: Told;
}

export function App(props: AppProps) {
  const [view, setView] = createSignal<View>("home");
  const [chainId, setChainId] = createSignal(props.initialChainId);
  const [tick, setTick] = createSignal(0);
  const [mode, setModeSignal] = createSignal<NetworkMode>(props.initialMode);
  const [chains, setChains] = createSignal<KuraChainConfig[]>([]);
  const [wallet, setWallet] = createSignal<WalletProfile>(props.wallet);
  const [wallets, setWallets] = createSignal<WalletProfile[]>(props.walletList);
  // Hide unverified (no-USD-price) tokens by default; user toggles with [u].
  // Lives in App so it persists when navigating between views.
  const [showUnverified, setShowUnverified] = createSignal(false);
  // Vim-style cursor for activity rows in home + history. Reset when view or
  // wallet changes; clamped to visible items at render time.
  const [cursor, setCursor] = createSignal(0);
  // On home [t] goes to the tokens and back.
  const [side, setSide] = createSignal<HomeState["side"]>("history");
  const [coin, setCoin] = createSignal(0);
  const [txItem, setTxItem] = createSignal<ActivityItem | null>(null);
  const [txReturnView, setTxReturnView] = createSignal<View>("home");
  const [txDetailMode, setTxDetailMode] = createSignal<"overview" | "data">("overview");
  const [copyToast, setCopyToast] = createSignal("");
  let copyToastTimer: ReturnType<typeof setTimeout> | null = null;
  function showCopyToast(msg: string): void {
    if (copyToastTimer) clearTimeout(copyToastTimer);
    setCopyToast(msg);
    copyToastTimer = setTimeout(() => setCopyToast(""), 2000);
  }
  onCleanup(() => { if (copyToastTimer) clearTimeout(copyToastTimer); });
  const renderer = useRenderer();
  const look = createLook(props.told);

  // Hand the live renderer to terminal.ts so the centralized quit() (which
  // is what attachRestoreHandlers' SIGINT/SIGTERM/SIGHUP routes through) can
  // call destroy() before process.exit. Without this, signal-driven exits
  // would skip the native render pipeline's flush and pending writes would
  // leak into the parent shell after the process is gone.
  onMount(() => {
    setActiveRenderer(renderer ?? null);
    onCleanup(() => setActiveRenderer(null));
  });

  // Subscribe to the daemon's SSE event stream so we can refresh portfolio +
  // history within ~1s of a tx being signed, instead of waiting for the next
  // 30s tick. Only listens for `request:resolved` with decision=approve; the
  // 30s polling fallback still catches incoming txs the daemon doesn't know
  // about. Falls through silently if the stream can't connect (TUI keeps
  // working on the polling fallback alone).
  let sseCtrl: AbortController | null = null;
  onMount(() => {
    void (async () => {
      try {
        const c = await client();
        sseCtrl = new AbortController();
        const resp = await fetch(`${c.base}/events?stream=1`, {
          ...tlsOpts,
          headers: { "X-Kura-Key": c.secret },
          signal: sseCtrl.signal,
        });
        if (!resp.ok || !resp.body) return;
        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const { value, done } = await reader.read();
          if (done) return;
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split("\n\n");
          buffer = blocks.pop() ?? "";
          for (const block of blocks) {
            const dataLine = block.split("\n").find((l) => l.startsWith("data: "));
            if (!dataLine) continue;
            try {
              const ev = JSON.parse(dataLine.slice(6)) as { type?: string; payload?: { decision?: string } };
              if (ev.type === "request:resolved" && ev.payload?.decision === "approve") {
                setTick((t) => t + 1);
              }
            } catch { /* skip malformed */ }
          }
        }
      } catch {
        // ignore: poll fallback still works
      }
    })();
  });
  onCleanup(() => sseCtrl?.abort());

  const [chainsTick, setChainsTick] = createSignal(0);
  const [chainList] = createResource(
    () => [mode(), chainsTick()] as const,
    async ([m]) => {
      try { return (await get<{ chains: KuraChainConfig[] }>(`/chains?mode=${m}`)).chains; } catch {
        // The open network stays. Without a word [n] would seem to do nothing.
        if (chains().length) showCopyToast(`no answer about the ${m === "testnet" ? "test" : "real"} networks`);
        return [];
      }
    },
  );
  createEffect(() => {
    const cs = chainList();
    if (cs && cs.length > 0) {
      setChains(cs);
      // If current chain doesn't belong to the selected mode, jump to first chain in this mode
      if (!cs.some((c) => c.id === chainId())) setChainId(cs[0]!.id);
    }
  });

  // Persist mode + jump-to-first-chain when toggling
  async function toggleMode(): Promise<void> {
    const next: NetworkMode = mode() === "mainnet" ? "testnet" : "mainnet";
    setModeSignal(next);
    try {
      const cfg = await getConfig();
      await writeConfig({ ...cfg, networkMode: next });
    } catch {
      // non-fatal: TUI keeps mode in memory even if persistence fails
    }
  }

  // Cycle to the next wallet (insertion order from state.json) and persist
  // as the default. Reload the wallet list from disk first so an `add` from
  // another pane is reflected without restarting the TUI.
  async function cycleWallet(): Promise<void> {
    let list: WalletProfile[];
    try {
      list = await listWallets();
    } catch {
      list = wallets();
    }
    if (list.length <= 1) return;
    setWallets(list);
    const idx = list.findIndex((w) => w.name === wallet().name);
    const next = list[(idx + 1) % list.length]!;
    setWallet(next);
    try {
      await setDefaultWallet(next.name);
    } catch {
      // non-fatal: in-memory switch still works for the session
    }
  }

  // Debounced chain id: when the user spams `tab` to cycle visually, we don't
  // want to fire portfolio/history fetches on every press. Wait 200ms after the
  // last tab settled, then commit the new id so the heavy fetchers fire once.
  const [committedChainId, setCommittedChainId] = createSignal(props.initialChainId);
  let chainCommitTimer: ReturnType<typeof setTimeout> | null = null;
  createEffect(() => {
    const id = chainId();
    if (chainCommitTimer) clearTimeout(chainCommitTimer);
    chainCommitTimer = setTimeout(() => setCommittedChainId(id), 200);
  });
  onCleanup(() => { if (chainCommitTimer) clearTimeout(chainCommitTimer); });

  // Per-fetcher AbortController so a chain change cancels the in-flight request
  // on the daemon side instead of waiting for it to complete and discarding it.
  let portfolioCtrl: AbortController | null = null;
  let historyCtrl: AbortController | null = null;
  // [g]: the next history comes from its source, not from the daemon's memory.
  // Set by [g], each for one question.
  const askAnew = { portfolio: false, history: false, all: false };
  const anew = (what: keyof typeof askAnew) => {
    const fresh = askAnew[what] ? "&fresh=1" : "";
    askAnew[what] = false;
    return fresh;
  };
  let allPortfolioCtrl: AbortController | null = null;
  // When the numbers on screen are from. Said once they are no longer fresh.
  const [clock, setClock] = createSignal(Date.now());
  const [homeAt, setHomeAt] = createSignal(0);
  const [allAt, setAllAt] = createSignal(0);
  const asOf = () => {
    const at = view() === "all-chains" ? allAt() : homeAt();
    return at && clock() - at > 2 * 60_000 ? new Date(at).toTimeString().slice(0, 5) : "";
  };
  const [portfolio] = createResource<Portfolio | null, readonly [number, number, Address]>(
    () => [committedChainId(), tick(), wallet().address] as const,
    async ([cid, _t, addr], { value }) => {
      portfolioCtrl?.abort();
      portfolioCtrl = new AbortController();
      const before = value?.chainId === cid && value.address.toLowerCase() === addr.toLowerCase() ? value : null;
      if (!before) setHomeAt(0);
      try {
        const got = await getSignal<Portfolio>(`/portfolio?chain=${cid}&address=${addr}${anew("portfolio")}`, portfolioCtrl.signal);
        setHomeAt(Date.now());
        return got;
      } catch {
        return before;
      }
    },
  );
  // Cross-chain aggregate. Gated on view === "all-chains" so the daemon fan-out
  // (5-10s cold) doesn't fire when the user is on home. [g] inside the view
  // bypasses the daemon's 15s cache once.
  const [allPortfolio] = createResource<AllChainsPortfolio | null, readonly [number, Address, string]>(
    () => (view() === "all-chains" ? [tick(), wallet().address, wallet().name] as const : null),
    async ([_t, addr, name], { value }) => {
      const before = value?.address.toLowerCase() === addr.toLowerCase() ? value : null;
      if (!before) setAllAt(0);
      allPortfolioCtrl?.abort();
      allPortfolioCtrl = new AbortController();
      try {
        const qs = `address=${addr}&wallet=${encodeURIComponent(name)}${anew("all")}`;
        const got = await getSignal<AllChainsPortfolio>(`/portfolio/all?${qs}`, allPortfolioCtrl.signal);
        setAllAt(Date.now());
        return got;
      } catch {
        return before;
      }
    },
  );
  const [history] = createResource<History & { of: string }, readonly [number, number, Address]>(
    () => [committedChainId(), tick(), wallet().address] as const,
    async ([cid, _t, addr]) => {
      historyCtrl?.abort();
      historyCtrl = new AbortController();
      try {
        return { ...(await getSignal<History>(`/history?chain=${cid}&address=${addr}&limit=50${anew("history")}`, historyCtrl.signal)), of: `${cid} ${addr}` };
      } catch {
        return { items: [], note: "The history could not be loaded.", of: `${cid} ${addr}` };
      }
    },
  );
  // What is on screen belongs to the wallet and the network that stand above it.
  // While others are asked there is nothing: undefined.
  const hasHere = (): Portfolio | null | undefined => {
    const p = portfolio();
    if (p) return p.chainId === chainId() && p.address.toLowerCase() === wallet().address.toLowerCase() ? p : undefined;
    return portfolio.loading || chainId() !== committedChainId() ? undefined : p;
  };
  const pastHere = () => { const h = history(); return h?.of === `${chainId()} ${wallet().address}` ? h : undefined; };
  const [agents] = createResource(() => (view() === "home" ? [tick()] as const : null), () => agentsToday());

  // Only tick when the user can actually see the data , avoids racking up
  // background daemon roundtrips while they're managing wallets or sessions.
  // The window can stay open for days: it asks only while somebody looks at it,
  // and at once when he comes back.
  let away = false;
  let lastUsed = Date.now();
  const idle = () => Date.now() - lastUsed > 10 * 60_000;
  const refresh = () => {
    if (view() === "home" || view() === "history" || view() === "all-chains") setTick((t) => t + 1);
  };
  const back = () => {
    const wasUnused = away || idle();
    away = false;
    lastUsed = Date.now();
    if (wasUnused) refresh();
  };
  const left = () => { away = true; };
  renderer.on("focus", back);
  renderer.on("blur", left);
  useKeyboard(back);
  // Nobody touched it for a while: he may still be watching, so it goes on slowly.
  let beats = 0;
  const interval = setInterval(() => {
    setClock(Date.now());
    if (!away && (!idle() || ++beats % 10 === 0)) refresh();
  }, 30_000);
  onCleanup(() => {
    clearInterval(interval);
    renderer.off("focus", back);
    renderer.off("blur", left);
    portfolioCtrl?.abort();
    historyCtrl?.abort();
    allPortfolioCtrl?.abort();
  });

  // Reset cursor when wallet or chain changes (the underlying activity list is
  // different so old cursor is meaningless). Keep cursor when toggling between
  // home and history (same data shape) and across tx-detail in/out so the user
  // can drill down on a row, esc, and continue browsing from where they were.
  createEffect(() => {
    void wallet().address;
    void committedChainId();
    setCursor(0);
    setCoin(0);
  });

  // What the cursor goes through. Home leaves the dust out.
  const historyItems = () => (pastHere()?.items ?? []).slice(0, 50);
  // Undefined while it is asked. Not as `a && b` in the view: that would become false.
  const pastItems = () => (pastHere() ? historyItems() : undefined);
  const homeItems = () => historyItems().filter((it) => !it.isDust);
  const cursorList = () => (view() === "history" ? historyItems() : homeItems());
  const coins = () => { const p = hasHere(); return p ? held(p, { test: place().test, unverified: showUnverified() }).coins : []; };
  function moveCursor(delta: number): void {
    const [set, of] = view() === "home" && side() === "tokens" ? [setCoin, coins().length] as const : [setCursor, cursorList().length] as const;
    set((c) => Math.max(0, Math.min(Math.max(0, of - 1), Math.min(c, of - 1) + delta)));
  }
  // The same transaction stays chosen between home and the history.
  function toHistory(): void {
    const it = homeItems()[cursor()];
    setCursor(it ? historyItems().indexOf(it) : 0);
    setView("history");
  }
  function fromHistory(): void {
    setCursor((c) => Math.max(0, Math.min(homeItems().length - 1, historyItems().slice(0, c).filter((it) => !it.isDust).length)));
    setView("home");
  }
  const inExplorer = (path: string) => { const explorer = chain()?.explorer; if (explorer) void openUrl(`${explorer.replace(/\/$/, "")}/${path}`); };
  const copy = (what: string) => void copyToClipboard(what).then((ok) => showCopyToast(ok ? `copied ${fmtAddr(what)}` : "copy failed"));
  function openCoin(): void {
    const c = coins()[Math.min(coin(), coins().length - 1)];
    if (c) inExplorer(c.token === "native" ? `address/${wallet().address}` : `token/${c.token}`);
  }
  function openCurrentTx(): void {
    const list = cursorList();
    const it = list[cursor()];
    if (!it) return;
    setTxItem(it);
    setTxReturnView(view() as View);
    setTxDetailMode("overview");
    setView("tx");
  }

  // Kill opentui's theme-mode handler and re-disable color-scheme notifications.
  // Why: Ghostty (and likely other modern terminals) fires `\x1B[?997;1n` at
  // ~11k events/sec when DEC 996/2031 are enabled. opentui's themeModeHandler
  // responds to each by querying OSC 10/11, terminal replies, and the flood
  // drowns out user keystrokes (ESC, etc) until the parser drains on focus
  // loss. Disabling the modes once at startup is not enough because opentui's
  // native setup re-enables them; writing directly to stdout sidesteps the
  // renderer pipeline and the input handler removal kills the query loop.
  onMount(() => {
    try {
      const r = renderer as unknown as {
        removeInputHandler?: (h: unknown) => void;
        themeModeHandler?: unknown;
      };
      if (r.themeModeHandler && r.removeInputHandler) {
        r.removeInputHandler(r.themeModeHandler);
      }
    } catch { /* private API, best-effort */ }
    disableThemeReports();
  });
  useKeyboard((key) => {
    if (key.ctrl && key.name === "c") {
      quit(0);
    }
    if (view() === "home") {
      if (key.name === "q") quit(0);
      else if (key.name === "s") setView("send");
      else if (key.name === "r") setView("receive");
      else if (key.name === "h") toHistory();
      else if (key.name === "t") setSide((s) => (s === "tokens" ? "history" : "tokens"));
      else if (key.name === "left") setSide("tokens");
      else if (key.name === "right") setSide("history");
      else if (key.name === "c") setView("connections");
      else if (key.name === "w") setView("wallets");
      else if (key.name === "e") setView("watch");
      else if (key.name === "i") setView("agents");
      else if (key.name === "?") setView("keys");
      else if (key.name === "g") { askAnew.portfolio = askAnew.history = true; setTick((t) => t + 1); }
      else if (key.name === "u") setShowUnverified((v) => !v);
      else if (key.name === "n" && key.shift) setView("chains");
      else if (key.name === "a" && key.shift) setView("all-chains");
      else if (key.name === "n") void toggleMode();
      else if (key.name === "j" || key.name === "down") moveCursor(1);
      else if (key.name === "k" || key.name === "up") moveCursor(-1);
      else if (key.name === "return") { if (side() === "tokens") openCoin(); else openCurrentTx(); }
      else if (key.name === "y") copy(wallet().address);
      else if (key.name === "tab") {
        if (key.shift) {
          void cycleWallet();
          return;
        }
        // Defensive: ensure current chainId is always in the rotation, even if
        // the daemon's /chains list excludes it (e.g., user has a testnet as
        // default but the daemon doesn't return it). This way `tab` never
        // strands the user on a chain they can't get back to.
        let ids = chains().map((c) => c.id);
        if (!ids.includes(chainId())) ids = [chainId(), ...ids];
        if (ids.length === 0) return;
        const idx = ids.indexOf(chainId());
        const next = ids[(idx + 1) % ids.length]!;
        setChainId(next);
      }
      return;
    }
    if (view() === "history") {
      if (key.name === "j" || key.name === "down") { moveCursor(1); return; }
      if (key.name === "k" || key.name === "up") { moveCursor(-1); return; }
      if (key.name === "return") { openCurrentTx(); return; }
      if (key.name === "escape") { fromHistory(); return; }
      if (key.name === "g") { askAnew.history = true; setTick((t) => t + 1); return; }
      const it = historyItems()[cursor()];
      if (key.name === "o" && it) inExplorer(`tx/${it.hash}`);
      else if (key.name === "y" && it) copy(it.hash);
      return;
    }
    if (view() === "tx") {
      // tab / c / o / j / k are owned by TxDetailView's own useKeyboard so
      // sub-view state (overview vs data, scroll offset) stays local.
      if (key.name === "escape") {
        setView(txReturnView());
        setTxItem(null);
      }
      return;
    }
    // Non-home views: only Esc returns home. Lets text input handlers see all other keys.
    // wallets owns its escape so sub-modes (name input, add-choose, etc) can pop one level.
    if (view() === "wallets") return;
    if (view() === "chains") return;
    if (view() === "all-chains") return;
    if (view() === "connections" || view() === "agents") return;
    if (key.name === "escape") {
      setView("home");
    }
  });

  const chain = () => chains().find((c) => c.id === chainId()) ?? getKnownChain(chainId());
  // Derive native USD-per-token from the portfolio so detail view can show the
  // gas USD equivalent without a separate price fetch.
  const nativePriceUsd = (): number | null => {
    const native = hasHere()?.tokens.find((t) => t.token === "native");
    if (!native?.usd || !native?.balance) return null;
    try {
      const eth = Number(formatUnits(BigInt(native.balance), 18));
      if (eth === 0) return null;
      return native.usd / eth;
    } catch { return null; }
  };

  // What every view shows of where he is.
  const place = createMemo((): Place => ({
    wallet: wallet().name,
    address: wallet().address,
    watchOnly: wallet().watchOnly,
    network: chain()?.name ?? `chain ${chainId()}`,
    coin: chain()?.symbol ?? "ETH",
    // The network that is open says so itself: another mode does not make it one.
    test: chain() ? !!chain()!.testnet : mode() === "testnet",
    asOf: asOf(),
    toast: copyToast(),
  }));

  return (
    <>
      <Show when={view() === "home"}>
        <HomeView
          look={look()}
          place={place()}
          portfolio={hasHere()}
          history={pastHere()}
          asking={portfolio.loading || history.loading}
          chain={chain()}
          showUnverified={showUnverified()}
          agents={agents.latest}
          state={{ side: side(), on: cursor(), coin: coin() }}
        />
      </Show>
      <Show when={view() === "send"}>
        <SendView look={look()} place={place()} wallet={wallet()} chainId={chainId()} chain={chain()} portfolio={hasHere()} onDone={() => setView("home")} />
      </Show>
      <Show when={view() === "receive"}>
        <ReceiveView look={look()} place={place()} onCopy={() => copy(wallet().address)} onNetworks={() => setView("chains")} onWallets={() => setView("wallets")} />
      </Show>
      <Show when={view() === "history"}>
        <HistoryView look={look()} place={place()} items={pastItems()} note={pastHere()?.note} chain={chain()} cursor={cursor()} loading={history.loading} />
      </Show>
      <Show when={view() === "tx"}>
        <TxDetailView
          look={look()}
          place={place()}
          item={txItem()}
          chain={chain()}
          chainId={chainId()}
          nativePrice={nativePriceUsd()}
          mode={txDetailMode()}
          onModeChange={setTxDetailMode}
          onCopyToast={showCopyToast}
          onClose={() => { setView(txReturnView()); setTxItem(null); }}
        />
      </Show>
      <Show when={view() === "connections"}>
        <ConnectionsView look={look()} place={place()} onClose={() => setView("home")} />
      </Show>
      <Show when={view() === "agents"}>
        <AgentsView look={look()} place={place()} onClose={() => setView("home")} />
      </Show>
      <Show when={view() === "keys"}>
        <KeysView look={look()} place={place()} />
      </Show>
      <Show when={view() === "watch"}>
        <WatchView look={look()} place={place()} />
      </Show>
      <Show when={view() === "wallets"}>
        <WalletView
          look={look()}
          place={place()}
          current={wallet()}
          onSelect={(w) => setWallet(w)}
          onListChange={(list) => setWallets(list)}
          onClose={() => setView("home")}
        />
      </Show>
      <Show when={view() === "chains"}>
        <ChainView
          look={look()}
          place={place()}
          mode={mode()}
          currentChainId={chainId()}
          onSelect={async (c) => {
            const wantMode: NetworkMode = c.testnet ? "testnet" : "mainnet";
            if (mode() !== wantMode) {
              await toggleMode();
              // Wait for chainList resource to refetch so the createEffect
              // doesn't snap chainId back to the new mode's first entry.
              await new Promise((r) => setTimeout(r, 250));
            }
            setChainId(c.id);
          }}
          onChange={() => setChainsTick((t) => t + 1)}
          onClose={() => setView("home")}
        />
      </Show>
      <Show when={view() === "all-chains"}>
        <AllChainsView
          look={look()}
          place={place()}
          data={allPortfolio()?.address.toLowerCase() === wallet().address.toLowerCase() ? allPortfolio() : undefined}
          loading={allPortfolio.loading}
          onRefresh={() => { askAnew.all = true; setTick((t) => t + 1); }}
          onClose={() => setView("home")}
        />
      </Show>
    </>
  );
}

// quit / restoreTerminal / signal wiring all live in core/terminal.ts.
// Shared with popup.

export async function run(): Promise<void> {
  if (!existsSync(KURA_HOME)) {
    const { run: runInit } = await import("../cli/commands/init.ts");
    await runInit({});
    return;
  }
  await reloadHotChains();
  const cfg = await getConfig();
  const all = await listWallets();
  if (all.length === 0) {
    console.error(`no wallets configured. run 'kura init' first.`);
    process.exit(1);
  }
  const wallet = (await getWallet(cfg.defaultWallet)) ?? all[0]!;
  const hotWallets = all.filter((w) => !w.watchOnly && w.source !== "keychain-shared");
  if (hotWallets.length > 0 && !(await isBiometryMigrated())) {
    process.stderr.write("note: run 'kura wallet migrate' to enable Touch ID on existing wallets\n");
  }
  // Pre-disable async notification modes BEFORE opentui starts touching the
  // terminal. If a prior unclean exit (e.g., kill -9) left mode 996/2031
  // enabled, opentui's own startup writes (color detection queries, alt-screen
  // entry, cursor positioning) would trigger ?997;1n floods immediately.
  disableTerminalNotifications();
  // attachRestoreHandlers must be installed BEFORE render so a SIGINT during
  // opentui startup (before App.onMount has a chance to wire setActiveRenderer)
  // still routes through quit(), which is a no-op on the renderer in that
  // window but still disables modes and drains stdin via the 'exit' handler.
  attachRestoreHandlers();
  if (DEBUG_LOG) {
    try { require("node:fs").writeFileSync("/tmp/kura-tui-keys.log", `=== TUI started ${new Date().toISOString()} ===\n`); } catch {}
    // Mirror raw stdin bytes when KURA_TUI_DEBUG=1 so we can diagnose input
    // pipeline issues. Removed on process exit so a hot-reload doesn't double
    // the listener.
    const stdinListener = (chunk: Buffer) => {
      try {
        const hex = Array.from(chunk).map((b) => b.toString(16).padStart(2, "0")).join(" ");
        dbglog(`[stdin] ${chunk.length}B raw=${hex}`);
      } catch {}
    };
    process.stdin.on("data", stdinListener);
    process.once("exit", () => process.stdin.removeListener("data", stdinListener));
  }
  const told = await askTerminal();
  // exitSignals: [] tells opentui's CliRenderer NOT to register its own
  // SIGINT/SIGTERM/etc. listeners. We own all signal handling so the
  // disable -> destroy -> drain ordering is preserved. Without this, opentui
  // would call destroy() from its own SIGINT handler BEFORE our disable runs,
  // and destroy()'s color-reset writes would re-trigger ?997 floods.
  // exitOnCtrlC: false stops opentui's keypress handler from auto-destroying
  // on Ctrl+C; the App's useKeyboard handler routes Ctrl+C through quit()
  // explicitly so we keep one canonical shutdown path.
  await render(
    () => <App wallet={wallet} walletList={all} initialChainId={cfg.defaultChain} initialMode={cfg.networkMode} told={told} />,
    { exitSignals: [], exitOnCtrlC: false, openConsoleOnError: false },
  );
  typeInto(told.typed);
}
