import { render, useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid";
import { createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { encodeFunctionData, erc20Abi } from "viem";
import { reloadHotChains } from "../core/chains.ts";
import { copyToClipboard } from "../core/clipboard.ts";
import { getConfig, getWallet } from "../core/config.ts";
import { getOrCreateSecret } from "../core/secret.ts";
import { attachRestoreHandlers, disableTerminalNotifications, quit, setActiveRenderer } from "../core/terminal.ts";
import type { Address } from "../core/types.ts";
import { askTerminal } from "../look/ask.ts";
import { createLook, Screen, type Told } from "../look/index.ts";
import { paint, paintRaw, Seen, type State } from "./paint.ts";
import { questionOf, type FeeData, type Held, type PendingDetail, type Question } from "./question.ts";
import { readTyped, type Typed } from "./typed.ts";

interface PopupProps {
  initial: PendingDetail;
  told?: Told;
  // "gone" once the daemon no longer has the request.
  fetchLatest: () => Promise<PendingDetail | "gone" | null>;
  fetchFees: (chainId: number) => Promise<FeeData | null>;
  // What the wallet has of these tokens. Leaves out what nobody can tell.
  fetchHeld?: (chainId: number, owner: Address, tokens: string[]) => Promise<Held>;
  onDecide: (decision: "approve" | "reject") => Promise<void>;
  onGone: () => void;
  onClose?: () => void;
  // How long a new popup, or a new thing in it, takes no answer. The one before it
  // may just have gone, and the key was meant for that one.
  settleMs?: number;
  // And how long after any other key: what he types elsewhere answers nothing.
  quietMs?: number;
  // How long the checks may take before he decides without them.
  patienceMs?: number;
}
// The letters of YES may follow each other faster, but not as fast as a paste.
const PASTE_MS = 40;
// Longer than the renderer and the stage wait with a new size (100 ms and a little).
const SETTLED_MS = 150;
const CLOSES = "esc closes this window";

const isTx = (d: PendingDetail) => d.request.kind === "eth_sendTransaction";
// The daemon tells the risk last, when all the others are in.
const complete = (d: PendingDetail) => d.risk !== undefined && d.request.kind !== "connect";

export function Popup(props: PopupProps) {
  const renderer = useRenderer(), size = useTerminalDimensions(), look = createLook(props.told, true);
  const settleMs = props.settleMs ?? 800, quietMs = props.quietMs ?? 700;
  const [detail, setDetail] = createSignal<PendingDetail>(props.initial);
  const [fees, setFees] = createSignal<FeeData | null>(null);
  const [held, setHeld] = createSignal<Held>({});
  const [typed, setTyped] = createSignal<Typed>();
  const [raw, setRaw] = createSignal<"no" | "card" | "window">("no");
  const [from, setFrom] = createSignal(0);
  const [rawFrom, setRawFrom] = createSignal(0);
  const [yes, setYes] = createSignal<string | null>(null);
  const [wait, setWait] = createSignal(settleMs > 0);
  const [toast, setToast] = createSignal("");
  // The daemon signs only when its checks are through, so waiting for them costs nothing.
  const [gaveUp, setGaveUp] = createSignal(false);
  const patience = setTimeout(() => setGaveUp(true), props.patienceMs ?? 40_000);
  onCleanup(() => clearTimeout(patience));
  // Set once there is nothing left to answer.
  const [done, setDone] = createSignal<State["done"]>();

  const question = createMemo<Question>(() => questionOf(detail(), { fees: fees(), held: held(), typed: typed(), gaveUp: gaveUp() }), questionOf(props.initial), { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  // Counts how often the terminal told a new size, also one that is the old one again.
  const [turn, setTurn] = createSignal(0);
  const seen = new Seen(), sized = () => `${size().width} ${size().height} ${turn()}`;
  let seenIn = "";
  const front = createMemo(() => {
    // What was read in another size does not count for this one.
    if (sized() !== seenIn) { seen.clear(); seenIn = sized(); }
    return paint(question(), look(), { from: from(), yes: yes(), wait: wait(), done: done() }, seen);
  });
  const unread = () => front().parts.some((part) => seen.misses(part, false));
  const shown = createMemo(() => (raw() === "no" ? front() : paintRaw(question(), look(), { from: rawFrom(), unread: unread(), yes: yes(), wait: wait(), done: done(), toast: toast() }, raw() === "window")));
  createEffect(on(sized, () => { setFrom(0); setRawFrom(0); }, { defer: true }));

  // No answer counts before this time.
  let until = 0, timer: ReturnType<typeof setTimeout> | undefined;
  const hush = (ms: number) => {
    if (ms <= 0 || Date.now() + ms <= until) return;
    until = Date.now() + ms;
    setWait(true);
    clearTimeout(timer);
    timer = setTimeout(() => setWait(false), ms);
  };
  hush(settleMs);
  // Read is what a frame has shown. A question that says something new is a new one:
  // what is new in it has to be read, and it takes no answer for a moment.
  let drawn = "", blind: ReturnType<typeof setTimeout> | undefined;
  const content = () => `${sized()} ${front().id}`;
  const frame = () => {
    if (done() || blind) return;
    if (raw() === "no") front().parts.forEach((part) => seen.add(part));
    if (drawn === content()) return;
    drawn = content();
    queueMicrotask(() => { setYes(null); hush(settleMs); });
  };
  renderer.addPostProcessFn(frame);
  // A window that is drawn later than it starts gets its real size at that moment.
  // The renderer passes a new size on a little later, and not at all when it is the old
  // one again by then, although the terminal may have thrown away what did not fit in
  // between. So listen to the terminal too: nothing counts as read any more until the
  // stage has written everything anew.
  const resized = () => {
    hush(settleMs);
    clearTimeout(blind);
    blind = setTimeout(() => {
      blind = undefined;
      renderer.requestRender();
    }, SETTLED_MS);
    setTurn((n) => n + 1);
  };
  process.on("SIGWINCH", resized);
  onCleanup(() => { renderer.removePostProcessFn(frame); process.off("SIGWINCH", resized); clearTimeout(timer); clearTimeout(blind); });

  onMount(() => {
    setActiveRenderer(renderer);
    onCleanup(() => setActiveRenderer(null));
    if (isTx(props.initial)) props.fetchFees(props.initial.request.chainId).then((f) => f && setFees(f)).catch(() => {});
    if (props.initial.request.kind === "eth_signTypedData_v4") {
      const { params } = (props.initial.request.payload ?? {}) as { params?: unknown[] };
      void readTyped(params?.[1], props.initial.request.chainId).then(setTyped);
    }
  });

  // The daemon adds what it finds out in steps: what the call does, then the
  // simulation (5 to 15 s), then the risk. After that, or after 18 s, keep asking
  // once a second whether the request is still there: the caller can take it back,
  // and then this window has nothing left to decide.
  onMount(() => {
    let attempts = 0, next: ReturnType<typeof setTimeout>;
    onCleanup(() => clearTimeout(next));
    const tick = async () => {
      attempts++;
      const latest = await props.fetchLatest().catch(() => null);
      if (done()) return;
      if (latest === "gone") {
        setDone({ text: "The question was taken back. Nothing was signed. This window closes." });
        props.onGone();
        return;
      }
      if (latest && !complete(detail())) setDetail(latest);
      next = setTimeout(tick, detail().risk || attempts > 60 ? 1000 : 300);
    };
    next = setTimeout(tick, 250);
  });

  // What he has of the tokens that move.
  const asked = new Set<string>();
  createEffect(() => {
    const d = detail(), own = typed()?.tokens, owner = d.request.wallet?.address;
    if (!props.fetchHeld || !owner || !(isTx(d) || own)) return;
    const diffs = (d.simulation?.diffs ?? []).filter((x) => !/ #\S+$/.test(x.symbol)).map((x) => x.token);
    const tokens = own?.list ?? [...((d.request.payload as { value?: string } | null)?.value ? ["native"] : []), ...(d.semantic?.token?.address ? [d.semantic.token.address] : []), ...diffs];
    const ask = [...new Set(tokens.map((t) => t.toLowerCase()))].filter((t) => !asked.has(t)).slice(0, Math.max(0, 8 - asked.size));
    ask.forEach((t) => asked.add(t));
    if (ask.length) props.fetchHeld(own?.chainId ?? d.request.chainId, owner, ask).then((more) => setHeld((h) => ({ ...h, ...more }))).catch(() => {});
  });

  const decide = (decision: "approve" | "reject") => {
    setDone({ text: decision === "approve" ? question().done : "Rejected. This window closes." });
    props.onDecide(decision).catch((err: Error) => setDone({ text: err.message, key: CLOSES }));
  };
  // Everything there is to say was on the screen, in this size.
  const readAll = () => question().ready && drawn === content() && !unread();
  const move = (by: number) => {
    const { window: w } = shown().canvas, to = Math.max(0, Math.min(w.end, w.at + by * w.step));
    if (raw() !== "no") return void setRawFrom(to);
    // Something new above the end is reached by going on, too.
    setFrom(by > 0 && w.at >= w.end && front().parts.some((part) => seen.misses(part)) ? 0 : to);
  };
  let last = 0;
  useKeyboard((key) => {
    if (key.ctrl && key.name === "c") return quit(0);
    const now = Date.now(), since = now - last, quiet = now >= until && !key.repeated;
    last = now;
    if (done()) {
      if (done()!.key && (key.name === "escape" || key.name === "q")) (props.onClose ?? (() => quit(0)))();
      return;
    }
    // A no that came too early does not make the next one wait longer.
    if (key.name !== "r" && key.name !== "escape") hush(quietMs);
    if (key.ctrl || key.meta || key.option || key.super) return;
    const letters = yes();
    if (letters !== null) {
      if (key.name === "backspace") return void setYes(letters.slice(0, -1));
      if (key.name.toUpperCase() === "YES"[letters.length]) {
        // Capitals only, so that habit does not type it.
        if (key.repeated || key.shift === !!key.capsLock) return;
        if (since < PASTE_MS) return void setYes("");
        if (letters.length < 2) return void setYes(letters + "YES"[letters.length]);
        return readAll() ? decide("approve") : void setYes(null);
      }
    }
    if (key.name === "tab") { setRaw((r) => (r === "no" ? "card" : "no")); setRawFrom(0); }
    else if (key.name === "j" || key.name === "down") move(1);
    else if (key.name === "space") move(2);
    else if (key.name === "k" || key.name === "up") move(-1);
    else if (key.name === "g") (raw() === "no" ? setFrom : setRawFrom)(0);
    else if (raw() !== "no" && key.name === "e") setRaw((r) => (r === "card" ? "window" : "card"));
    else if (raw() !== "no" && key.name === "c") {
      const { text } = question().raw;
      void copyToClipboard(text).then((ok) => { setToast(ok ? `copied ${text.length} characters` : "copying failed"); setTimeout(() => setToast(""), 2000); });
    } else if (key.name === "r" || key.name === "escape" || (raw() === "no" && key.name === "q")) { if (quiet) decide("reject"); }
    else if (key.name === "a" && letters === null && quiet && readAll()) { if (question().level === "danger") setYes(""); else decide("approve"); }
  });

  return <Screen canvas={shown().canvas} />;
}

// "gone" is the daemon saying it has no such request. Null is a call that
// failed, which may pass.
export async function fetchRequest(url: string, init: RequestInit): Promise<PendingDetail | "gone" | null> {
  try {
    const resp = await fetch(url, init);
    if (resp.status === 404) return "gone";
    if (!resp.ok) return null;
    return (await resp.json()) as PendingDetail;
  } catch {
    return null;
  }
}

export async function run(args: string[]): Promise<void> {
  const id = args[0];
  if (!id) {
    console.error("usage: kura popup <id>");
    process.exit(1);
  }
  await reloadHotChains();
  const cfg = await getConfig();
  const secret = await getOrCreateSecret();
  const base = `https://${cfg.daemonHost}:${cfg.daemonPort}`;
  const fetchOpts: RequestInit & { tls?: { rejectUnauthorized: boolean } } = { headers: { "X-Kura-Key": secret }, tls: { rejectUnauthorized: false } };

  const fetchDetail = async () => {
    const found = await fetchRequest(`${base}/requests/${id}`, fetchOpts);
    if (!found || found === "gone" || found.request.kind !== "connect") return found;
    // A site is connected to the wallet that is the usual one at that moment.
    const { source, payload } = found.request, chosen = /^(cli|tui):/.test(source) ? (payload as { walletName?: string }).walletName : undefined;
    const name = chosen ?? (await getConfig()).defaultWallet;
    return { ...found, request: { ...found.request, wallet: { name, address: (await getWallet(name))?.address, granted: false } } };
  };

  const fetchHeld = async (chainId: number, owner: Address, tokens: string[]): Promise<Held> => {
    const ask = async (token: string): Promise<[string, string][]> => {
      const data = () => encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [owner.toLowerCase() as Address] });
      const body = token === "native" ? { method: "eth_getBalance", params: [owner, "latest"] } : { method: "eth_call", params: [{ to: token, data: data() }, "latest"] };
      const { result } = (await (await fetch(`${base}/rpc?chain=${chainId}`, { ...fetchOpts, method: "POST", body: JSON.stringify(body) })).json()) as { result?: string };
      return /^0x[0-9a-f]{1,64}$/i.test(result ?? "") ? [[token, BigInt(result!).toString()]] : [];
    };
    return Object.fromEntries((await Promise.all(tokens.map((t) => ask(t).catch(() => [])))).flat());
  };

  const fetchFees = async (chainId: number): Promise<FeeData | null> => {
    try {
      const resp = await fetch(`${base}/gas?chain=${chainId}`, fetchOpts);
      if (!resp.ok) return null;
      return (await resp.json()) as FeeData;
    } catch {
      return null;
    }
  };

  // Pre-disable async notification modes BEFORE opentui starts touching
  // the terminal, then install signal handlers that route through quit()
  // so SIGINT/SIGTERM never bypass renderer.destroy().
  disableTerminalNotifications();
  attachRestoreHandlers();
  // What was typed before the window was there is thrown away.
  const [initial, told] = await Promise.all([fetchDetail(), askTerminal()]);
  if (!initial || initial === "gone") {
    console.error(`request ${id} not found`);
    process.exit(1);
  }

  // Long enough to read why the popup goes away, and to catch a key that was
  // already on its way instead of passing it to the pane below.
  const onGone = () => { setTimeout(() => quit(0), 2500); };

  let resolved = false;
  const onDecide = async (decision: "approve" | "reject") => {
    if (resolved) return;
    resolved = true;
    const resp = await fetch(`${base}/requests/${id}/decision`, {
      method: "POST",
      headers: { "X-Kura-Key": secret, "Content-Type": "application/json" },
      body: JSON.stringify({ decision }),
      tls: { rejectUnauthorized: false },
    } as RequestInit).catch((err: Error) => {
      throw new Error(`kura gave no answer to that: ${err.message}.${decision === "approve" ? " If Touch ID still asks, say no there." : ""}`);
    });
    if (resp.status === 404) {
      onGone();
      throw new Error("The question was taken back before that. Nothing was signed.");
    }
    if (!resp.ok) throw new Error(`kura did not take that answer (${resp.status}). Nothing was signed.`);
    setTimeout(() => quit(0), 200);
  };

  render(
    () => <Popup initial={initial} told={told} fetchLatest={fetchDetail} fetchFees={fetchFees} fetchHeld={fetchHeld} onDecide={onDecide} onGone={onGone} />,
    { exitSignals: [], exitOnCtrlC: false, openConsoleOnError: false },
    // A window that cannot be drawn goes away: that is a no, and the next question can come.
  ).catch(() => quit(1));
}
