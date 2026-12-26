import { render, useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid";
import { createEffect, createMemo, createSignal, Show, For, onCleanup, onMount } from "solid-js";
import { bytesToHex } from "viem";
import type { Address, BalanceDiff, PendingRequest, RiskFinding, RiskLevel, RiskResult, SimulationResult } from "../core/types.ts";
import type { SemanticTx } from "../core/decode-tx.ts";
import { describeTypedData, sentAlong, typedDataChainId } from "../core/decode-tx.ts";
import { messageBytes, messageText, showInvisible } from "../core/message.ts";
import { fmtAddr } from "../cli/format.ts";
import { getKnownChain, reloadHotChains } from "../core/chains.ts";
import { getConfig } from "../core/config.ts";
import { getOrCreateSecret } from "../core/secret.ts";
import { copyToClipboard } from "../core/clipboard.ts";
import { attachRestoreHandlers, disableTerminalNotifications, quit, setActiveRenderer } from "../core/terminal.ts";

interface PendingDetail {
  request: PendingRequest;
  simulation?: SimulationResult;
  risk?: RiskResult;
  semantic?: SemanticTx;
  enriched?: boolean;
}

interface FeeData {
  gasPrice?: string;
  maxFeePerGas?: string;
  maxPriorityFeePerGas?: string;
}

const COLORS = {
  label: "#aaaaaa",
  value: "#e0e0e0",
  accent: "#88c0d0",
  ok: "#3ddc84",
  warn: "#ffc857",
  bad: "#ff5252",
  dim: "#888888",
};

const LEVEL_COLORS: Record<RiskLevel, string> = {
  safe: COLORS.ok,
  review: COLORS.warn,
  danger: COLORS.bad,
};

const LEVEL_LABEL: Record<RiskLevel, string> = {
  safe: "OK",
  review: "REVIEW",
  danger: "DANGER",
};

type View = "outcome" | "calldata" | "expanded";

interface PopupProps {
  initial: PendingDetail;
  // "gone" once the daemon no longer has the request.
  fetchLatest: () => Promise<PendingDetail | "gone" | null>;
  fetchFees: (chainId: number) => Promise<FeeData | null>;
  onDecide: (decision: "approve" | "reject") => Promise<void>;
  onGone: () => void;
  // How long a new popup takes no approval. The one before it may just have
  // gone, and the key was meant for that one.
  settleMs?: number;
}

// Sign requests as text for the calldata views. Undefined for everything else,
// which has real calldata.
function signedText(kind: string, payload: Record<string, unknown>): { label: string; text: string } | undefined {
  const params = (payload.params as unknown[]) ?? [];
  if (kind === "personal_sign") {
    const message = String(params[0] ?? "");
    const text = messageText(message);
    if (text !== undefined) return { label: "message", text };
    const bytes = messageBytes(message);
    return { label: `raw bytes (${bytes.length})`, text: bytesToHex(bytes) };
  }
  if (kind === "eth_signTypedData_v4") {
    const data = params[1];
    try {
      const parsed = typeof data === "string" ? JSON.parse(data) : data;
      return { label: "typed data (EIP-712)", text: showInvisible(JSON.stringify(parsed, null, 2) ?? "") };
    } catch {
      return { label: "typed data (EIP-712)", text: showInvisible(String(data ?? "")) };
    }
  }
  return undefined;
}

// The columns a character takes, rather one too many than one too few:
// terminals disagree about the width of symbols and emoji.
function columns(text: string): number {
  return [...text].reduce((sum, c) => sum + (c < "\u1100" ? 1 : 2), 0);
}

// Breaks long lines instead of cutting them, so nothing that gets signed is
// missing from the view.
const characters = new Intl.Segmenter();
function wrapLines(text: string, width: number): string[] {
  return text.replaceAll("\t", "  ").split("\n").flatMap((line) => {
    if (columns(line) <= width) return [line];
    const out: string[] = [];
    let row = "";
    let used = 0;
    for (const { segment } of characters.segment(line)) {
      const wide = columns(segment);
      if (row && used + wide > width) {
        out.push(row);
        row = "";
        used = 0;
      }
      row += segment;
      used += wide;
    }
    return [...out, row];
  });
}

// The window of rows a long text gets: as wide as the popup, and never more
// rows than are left next to the `taken` other ones. The popup draws rows that
// do not fit over each other.
function useWindow(text: () => string, most: number, taken: () => number, least = 1) {
  const size = useTerminalDimensions();
  const lines = createMemo(() => wrapLines(text(), Math.max(10, size().width - 2)));
  const rows = () => Math.max(least, Math.min(most, size().height - taken()));
  return {
    lines,
    offset: (scroll: number) => Math.max(0, Math.min(scroll, lines().length - rows())),
    from: (offset: number) => lines().slice(offset, offset + rows()),
  };
}

function cleanSource(src: string): string {
  // Strip the internal "shim:" / "tui:" / "cli:" prefix; show just the origin.
  return src.replace(/^(shim|tui|cli|mcp):/, "").replace(/^https?:\/\//, "");
}

function fmtAmt(raw: string | undefined, decimals: number): string {
  if (!raw) return "?";
  try {
    // BigInt division truncates toward zero and `%` carries the sign of the
    // dividend, so naively splitting -100000 / 10^6 produces "0" + "-1" = "0.-1".
    // Pull the sign first, format the absolute value, then prepend.
    const big = BigInt(raw);
    const sign = big < 0n ? "-" : "";
    const abs = big < 0n ? -big : big;
    const div = 10n ** BigInt(decimals);
    const whole = abs / div;
    const frac = abs % div;
    const fracStr = frac.toString().padStart(decimals, "0").replace(/0+$/, "");
    const digits = whole.toString();
    if (digits.length > 24) return `${sign}about ${digits[0]}.${digits.slice(1, 4)}e${digits.length - 1}`;
    return fracStr.length > 0 ? `${sign}${whole}.${fracStr}` : `${sign}${whole}`;
  } catch {
    return "?";
  }
}

function clip(text: string, width: number): string {
  if (columns(text) <= width) return text;
  let out = "";
  for (const c of text) {
    if (columns(out + c) > width - 3) break;
    out += c;
  }
  return `${out}...`;
}

export function Popup(props: PopupProps) {
  const [view, setView] = createSignal<View>("outcome");
  const [busy, setBusy] = createSignal(false);
  const [status, setStatus] = createSignal<string>("");
  const [detail, setDetail] = createSignal<PendingDetail>(props.initial);
  const [typedSummary, setTypedSummary] = createSignal<string>("");
  const [calldataScroll, setCalldataScroll] = createSignal(0);
  const [fees, setFees] = createSignal<FeeData | null>(null);
  const renderer = useRenderer();
  // When it came on the screen. A window that is drawn later than it starts gets
  // its real size at that moment. The renderer passes a new size on a little
  // later, so listen to the terminal too.
  let opened = Date.now();
  const drawn = () => { opened = Date.now(); };
  const size = useTerminalDimensions();
  createEffect(() => { size(); drawn(); });
  onMount(() => {
    process.on("SIGWINCH", drawn);
    onCleanup(() => process.off("SIGWINCH", drawn));
  });

  // Fetch current network fee data (gas price + EIP-1559 fields) so we can
  // display gas cost in ETH alongside the gas units. One-shot fetch on mount.
  onMount(() => {
    props.fetchFees(props.initial.request.chainId).then((f) => {
      if (f) setFees(f);
    }).catch(() => {});
  });

  onMount(() => {
    setActiveRenderer(renderer ?? null);
    onCleanup(() => setActiveRenderer(null));
  });

  // Poll daemon for enrichment updates (sim/risk/semantic land async, in
  // stages). Each piece arrives separately:
  //   - semantic: ~500ms (ABI decode + token meta)
  //   - simulation: 5-15s (Tenderly full-mode is slow on V4 swaps)
  //   - risk: depends on sim result
  // Once all three are present, OR after 60 attempts (~18s), keep asking once a
  // second whether the request is still there: the caller can take it back, and
  // then this popup has nothing left to decide.
  onMount(() => {
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout>;
    onCleanup(() => clearTimeout(timer));
    const isComplete = (d: PendingDetail): boolean => {
      const isWrite = d.request.kind === "eth_sendTransaction" || d.request.kind === "batch";
      if (!isWrite) return d.risk !== undefined;
      return d.semantic !== undefined && d.simulation !== undefined && d.risk !== undefined;
    };
    const tick = async () => {
      attempts += 1;
      const next = await props.fetchLatest().catch(() => null);
      if (busy()) return;
      if (next === "gone") {
        setBusy(true);
        setStatus("request withdrawn, closing");
        props.onGone();
        return;
      }
      if (next && !isComplete(detail())) setDetail(next);
      timer = setTimeout(tick, isComplete(detail()) || attempts > 60 ? 1000 : 300);
    };
    timer = setTimeout(tick, 250);
  });

  // Decode typed-data sign requests asynchronously (semantic decode involves
  // RPC + token meta lookups), then surface the result above the raw JSON dump.
  onMount(() => {
    const d = detail();
    if (d.request.kind !== "eth_signTypedData_v4") return;
    const params = ((d.request.payload as { params?: unknown[] }).params ?? []) as unknown[];
    const j = params[1];
    if (j === undefined) return;
    describeTypedData(j, d.request.chainId).then((s) => {
      if (s?.description) setTypedSummary(s.description);
    }).catch(() => setTypedSummary("kura cannot describe this, read the raw data"));
  });

  const calldataText = (): string => {
    return signedText(kind(), payload())?.text ?? (payload().data as string | undefined) ?? "0x";
  };

  useKeyboard((key) => {
    if (key.ctrl && key.name === "c") {
      quit(0);
      return;
    }
    if (busy()) return;
    const v = view();
    const inCalldata = v === "calldata" || v === "expanded";
    if (key.name === "tab") {
      // tab cycles outcome <-> calldata; from expanded, returns to outcome.
      setView(v === "outcome" ? "calldata" : "outcome");
      setCalldataScroll(0);
    } else if (inCalldata && key.name === "e") {
      setView(v === "expanded" ? "calldata" : "expanded");
    } else if (key.name === "j" || key.name === "down") {
      setCalldataScroll((s) => s + 1);
    } else if (key.name === "k" || key.name === "up") {
      setCalldataScroll((s) => Math.max(0, s - 1));
    } else if (inCalldata && key.name === "g") {
      setCalldataScroll(0);
    } else if (inCalldata && key.name === "c") {
      const text = calldataText();
      copyToClipboard(text).then((ok) => {
        setStatus(ok ? `copied ${text.length} chars` : "copy failed");
        setTimeout(() => setStatus(""), 2000);
      });
    } else if (key.name === "a") {
      if (Date.now() - opened < (props.settleMs ?? 800)) return void setStatus("just opened, press [a] again");
      setBusy(true);
      setStatus("awaiting Touch ID...");
      props.onDecide("approve").catch((e) => setStatus(`error: ${e.message}`));
    } else if (key.name === "r" || (v === "outcome" && key.name === "q") || key.name === "escape") {
      setBusy(true);
      setStatus("rejected");
      props.onDecide("reject").catch((e) => setStatus(`error: ${e.message}`));
    }
  });

  const risk = (): RiskResult => detail().risk ?? { level: "review", findings: [] };
  const sim = (): SimulationResult | undefined => detail().simulation;
  const semantic = (): SemanticTx | undefined => detail().semantic;
  const kind = () => detail().request.kind;
  const payload = () => (detail().request.payload ?? {}) as Record<string, unknown>;
  const enriched = () => detail().enriched ?? false;
  const source = () => cleanSource(detail().request.source);

  const kindLabel = () => {
    const k = kind();
    if (k === "connect") return "connect";
    if (k === "personal_sign") return "sign message";
    if (k === "eth_signTypedData_v4") return "sign typed data";
    if (k === "eth_sendTransaction") {
      const s = semantic();
      if (s) return s.kind;
      return "send";
    }
    if (k === "batch") return "batch";
    return k;
  };

  const chainInfo = () => {
    // Typed data names its own chain, which can differ from the one the site is
    // on. The signature holds on the chain in the data, so show that one.
    const typed = kind() === "eth_signTypedData_v4";
    const cid = typed
      ? typedDataChainId(((payload().params as unknown[]) ?? [])[1])
      : detail().request.chainId;
    const c = cid === undefined ? undefined : getKnownChain(cid);
    return {
      label: cid === undefined ? "any (none in the signature)" : c ? `${c.name} (${cid})` : String(cid),
      symbol: c?.symbol ?? "ETH",
      noSim: c?.capabilities.simulation === "rpc-only",
    };
  };

  return (
    <Show when={view() === "expanded"} fallback={<NormalView
      view={view()}
      kindLabel={kindLabel()}
      detail={detail()}
      semantic={semantic()}
      sim={sim()}
      risk={risk()}
      kind={kind()}
      payload={payload()}
      enriched={enriched()}
      source={source()}
      chainLabel={chainInfo().label}
      chainSymbol={chainInfo().symbol}
      chainNoSim={chainInfo().noSim}
      fees={fees()}
      typedSummary={typedSummary()}
      calldataScroll={calldataScroll()}
      busy={busy()}
      status={status()}
    />}>
      <ExpandedCalldata
        kindLabel={kindLabel()}
        kind={kind()}
        payload={payload()}
        semantic={semantic()}
        scroll={calldataScroll()}
        busy={busy()}
        status={status()}
      />
    </Show>
  );
}

interface NormalViewProps {
  view: View;
  kindLabel: string;
  detail: PendingDetail;
  semantic: SemanticTx | undefined;
  sim: SimulationResult | undefined;
  risk: RiskResult;
  kind: string;
  payload: Record<string, unknown>;
  enriched: boolean;
  source: string;
  chainLabel: string;
  chainSymbol: string;
  chainNoSim: boolean;
  fees: FeeData | null;
  typedSummary: string;
  calldataScroll: number;
  busy: boolean;
  status: string;
}

function NormalView(props: NormalViewProps) {
  const size = useTerminalDimensions();
  // The rows around a message. The site's name and the findings can wrap.
  const around = () => {
    const rows = (text: string, beside: number) => wrapLines(text, Math.max(10, size().width - 2 - beside)).length;
    const { agent } = props.detail.request;
    return 12 + rows(props.source, 8) + (agent ? rows(`asked for by the agent ${agent}`, 8) : 0) + props.risk.findings.reduce((sum, f) => sum + rows(f.message, 14 + f.id.length), 0);
  };
  return (
    <box flexDirection="column" paddingLeft={1} paddingRight={1} paddingBottom={1} width="100%" height="100%">
      <box flexDirection="row" justifyContent="space-between">
        <box flexDirection="row">
          <text attributes={1}>kura</text>
          <text fg={COLORS.dim}> · </text>
          <text fg={COLORS.accent} attributes={1}>{props.kindLabel}</text>
        </box>
        <text fg={COLORS.dim}>{`[tab] view: ${props.view}`}</text>
      </box>
      {/* In a popup too small for everything, the rows that say who asks, which
          wallet signs and how risky it is keep their place. */}
      <box flexDirection="row" marginTop={1} flexShrink={0}>
        <text fg={COLORS.label}>request </text>
        <text fg={COLORS.value}>{props.detail.request.id.slice(0, 8)}</text>
        <Show when={props.detail.request.wallet}>
          <text fg={COLORS.label}>  ·  wallet </text>
          <text fg={COLORS.value}>{props.detail.request.wallet!.name}</text>
        </Show>
        <text fg={COLORS.label}>  ·  chain </text>
        <text fg={COLORS.value}>{props.chainLabel}</text>
      </box>
      <box flexDirection="row" flexShrink={0}>
        <text fg={COLORS.label}>source  </text>
        <text fg={COLORS.accent}>{props.source}</text>
      </box>
      <Show when={props.detail.request.agent}>
        <box flexDirection="row" flexShrink={0}>
          <text fg={COLORS.label}>agent   </text>
          <text fg={COLORS.value}>{`asked for by the agent ${props.detail.request.agent}`}</text>
        </box>
      </Show>

      <Show when={props.view === "outcome"}>
        <OutcomeView
          kind={props.kind}
          payload={props.payload}
          sim={props.sim}
          semantic={props.semantic}
          typedSummary={props.typedSummary}
          enriched={props.enriched}
          fees={props.fees}
          chainSymbol={props.chainSymbol}
          chainNoSim={props.chainNoSim}
          around={around()}
          scroll={props.calldataScroll}
        />
      </Show>
      <Show when={props.view === "calldata"}>
        <CalldataView
          semantic={props.semantic}
          payload={props.payload}
          kind={props.kind}
          scroll={props.calldataScroll}
        />
      </Show>

      <Show when={props.view === "outcome"}>
        <box marginTop={1} flexDirection="column" flexShrink={0}>
          <box flexDirection="row">
            <text fg={COLORS.label}>risk    </text>
            <text fg={LEVEL_COLORS[props.risk.level]} attributes={1}>{`[${LEVEL_LABEL[props.risk.level]}]`}</text>
            <Show when={!props.enriched}>
              <text fg={COLORS.dim}>  loading...</text>
            </Show>
          </box>
          <For each={props.risk.findings}>
            {(f: RiskFinding) => (
              <box flexDirection="row">
                <text fg={COLORS.label}>          · </text>
                <text fg={LEVEL_COLORS[f.level]}>{f.id}</text>
                <text fg={COLORS.label}>  </text>
                <text fg={COLORS.value}>{f.message}</text>
              </box>
            )}
          </For>
        </box>
      </Show>

      {/* spacer pushes footer to absolute bottom */}
      <box flexGrow={1} />

      <FooterHints view={props.view} busy={props.busy} status={props.status} />
    </box>
  );
}

function FooterHints(props: { view: View; busy: boolean; status: string }) {
  return (
    <box flexDirection="row" justifyContent="space-between" flexShrink={0}>
      <box flexDirection="row">
        <text fg={COLORS.ok}>[a]</text><text fg={COLORS.dim}> approve (Touch ID)  </text>
        <text fg={COLORS.bad}>[r]</text><text fg={COLORS.dim}> reject  </text>
        <text fg={COLORS.accent}>[tab]</text><text fg={COLORS.dim}> toggle  </text>
        <Show when={props.view === "calldata"}>
          <text fg={COLORS.accent}>[j/k]</text><text fg={COLORS.dim}> scroll  </text>
          <text fg={COLORS.accent}>[e]</text><text fg={COLORS.dim}> expand  </text>
          <text fg={COLORS.accent}>[c]</text><text fg={COLORS.dim}> copy</text>
        </Show>
        <Show when={props.view === "outcome"}>
          <text fg={COLORS.dim}>[q] cancel</text>
        </Show>
      </box>
      <text fg={props.busy ? COLORS.warn : COLORS.dim}>{props.status}</text>
    </box>
  );
}

function OutcomeView(props: {
  kind: string;
  payload: Record<string, unknown>;
  sim: SimulationResult | undefined;
  semantic: SemanticTx | undefined;
  typedSummary: string;
  enriched: boolean;
  fees: FeeData | null;
  chainSymbol: string;
  chainNoSim: boolean;
  around: number;
  scroll: number;
}) {
  const isConnect = props.kind === "connect";
  const isSign = props.kind === "personal_sign" || props.kind === "eth_signTypedData_v4";
  const isBatch = props.kind === "batch";
  const isTx = props.kind === "eth_sendTransaction";
  return (
    <box marginTop={1} flexDirection="column" overflow="hidden" minHeight={2}>
      <Show when={isConnect}>
        <ConnectOutcome payload={props.payload} />
      </Show>
      <Show when={isSign}>
        <SignOutcome kind={props.kind} payload={props.payload} typedSummary={props.typedSummary} around={props.around} />
      </Show>
      <Show when={isBatch}>
        <BatchOutcome payload={props.payload} />
      </Show>
      <Show when={isTx}>
        <TxOutcome semantic={props.semantic} sim={props.sim} payload={props.payload} enriched={props.enriched} fees={props.fees} chainSymbol={props.chainSymbol} chainNoSim={props.chainNoSim} around={props.around} scroll={props.scroll} />
      </Show>
    </box>
  );
}

function ConnectOutcome(props: { payload: Record<string, unknown> }) {
  const origin = (props.payload.origin as string) ?? "(unknown origin)";
  const host = origin.replace(/^https?:\/\//, "").replace(/\/$/, "");
  return (
    <box flexDirection="column">
      <text attributes={1}>{`Connect wallet to ${host}`}</text>
      <text fg={COLORS.label} marginTop={1}>This shares your wallet address with the site (read-only).</text>
      <text fg={COLORS.label}>Each transaction or signature will ask for approval separately.</text>
    </box>
  );
}

function SignOutcome(props: { kind: string; payload: Record<string, unknown>; typedSummary: string; around: number }) {
  if (props.kind === "personal_sign") {
    const { label, text } = signedText(props.kind, props.payload)!;
    const view = useWindow(() => text, 10, () => props.around, 0);
    const left = () => view.lines().length - view.from(0).length;
    return (
      <box flexDirection="column">
        <text flexShrink={0}>{label === "message" ? "sign request:" : `sign request, ${label}:`}</text>
        <Show when={left() > 0}>
          <text fg={COLORS.warn} flexShrink={0}>{`${left()} more ${left() === 1 ? "line" : "lines"}, press [tab] to read ${left() === 1 ? "it" : "them"}`}</text>
        </Show>
        <text fg={COLORS.accent}>{view.from(0).join("\n")}</text>
      </box>
    );
  }
  return (
    <box flexDirection="column">
      <Show
        when={props.typedSummary}
        fallback={<text fg={COLORS.dim}>decoding typed data...</text>}
      >
        <text fg={COLORS.ok} attributes={1}>{props.typedSummary}</text>
        <text fg={COLORS.dim} marginTop={1}>press [tab] to inspect raw JSON</text>
      </Show>
    </box>
  );
}

function BatchOutcome(props: { payload: Record<string, unknown> }) {
  const steps = (props.payload.steps as Array<Record<string, unknown>>) ?? [];
  return (
    <box flexDirection="column">
      <text>{`batch (${steps.length} steps)`}</text>
      <For each={steps}>
        {(s, idx) => (
          <text>
            {`  ${idx() + 1}. ${(s.kind as string) ?? "tx"} -> ${(s.to as string) ?? "(no to)"}`}
          </text>
        )}
      </For>
      <text fg={COLORS.dim}>approve all at once. step-by-step approval not yet wired.</text>
    </box>
  );
}

function TxOutcome(props: {
  semantic: SemanticTx | undefined;
  sim: SimulationResult | undefined;
  payload: Record<string, unknown>;
  enriched: boolean;
  fees: FeeData | null;
  chainSymbol: string;
  chainNoSim: boolean;
  around: number;
  scroll: number;
}) {
  const size = useTerminalDimensions();
  const along = () => sentAlong(props.semantic, props.payload.value, props.chainSymbol);
  // The rows above and below the balance.
  const beside = () => {
    const s = props.semantic;
    const rows = (text: string, before = 0) => wrapLines(text, Math.max(10, size().width - 2 - before)).length;
    const amount = s?.token && ["approve", "transfer", "transferFrom", "permit"].includes(s.kind);
    return (along() ? 1 : 0) + (s ? rows(s.description) : 1) + (s?.contract ? 2 : 0) + (s?.fnSignature ? rows(s.fnSignature, 10) : 0)
      + (amount ? 1 : 0) + (s?.spender ? 1 : 0) + (s?.recipient && s.kind !== "transferFrom" ? 1 : 0) + (props.sim?.gasUsed ? 2 : 0) + 1;
  };
  return (
    <box flexDirection="column">
      <Show when={along()}>
        <text fg={COLORS.warn} attributes={1} flexShrink={0}>{along()}</text>
      </Show>
      <Show
        when={props.semantic}
        fallback={
          <Show when={!props.enriched} fallback={<text fg={COLORS.dim}>no decoded summary; see calldata view</text>}>
            <text fg={COLORS.dim}>decoding transaction...</text>
          </Show>
        }
      >
        <text attributes={1}>{props.semantic!.description}</text>

        <Show when={props.semantic!.contract}>
          <box flexDirection="row" marginTop={1}>
            <text fg={COLORS.label}>contract  </text>
            <Show
              when={props.semantic!.contract!.label}
              fallback={
                <Show
                  when={props.semantic!.token?.symbol}
                  fallback={<text fg={COLORS.value}>{fmtAddr(props.semantic!.contract!.address, 4)}</text>}
                >
                  <text fg={COLORS.ok}>{props.semantic!.token!.symbol}</text>
                  <text fg={COLORS.label}> ({fmtAddr(props.semantic!.contract!.address, 4)})</text>
                </Show>
              }
            >
              <text fg={COLORS.ok}>{props.semantic!.contract!.label}</text>
              <text fg={COLORS.label}> ({fmtAddr(props.semantic!.contract!.address, 4)})</text>
            </Show>
          </box>
        </Show>
        <Show when={props.semantic!.fnSignature}>
          <box flexDirection="row">
            <text fg={COLORS.label}>fn        </text>
            <text fg={COLORS.value}>{props.semantic!.fnSignature}</text>
          </box>
        </Show>
        <Show when={props.semantic!.token && (props.semantic!.kind === "approve" || props.semantic!.kind === "transfer" || props.semantic!.kind === "transferFrom" || props.semantic!.kind === "permit")}>
          <box flexDirection="row">
            <text fg={COLORS.label}>amount    </text>
            <text fg={COLORS.value} attributes={1}>
              {props.semantic!.unlimited ? "unlimited" : props.semantic!.token!.amount}
            </text>
            <text fg={COLORS.label}> {props.semantic!.token!.symbol}</text>
          </box>
        </Show>
        <Show when={props.semantic!.spender}>
          <box flexDirection="row">
            <text fg={COLORS.label}>spender   </text>
            <text fg={COLORS.accent}>{props.semantic!.spender!.label ?? fmtAddr(props.semantic!.spender!.address, 4)}</text>
            <Show when={props.semantic!.spender!.label}>
              <text fg={COLORS.label}> ({fmtAddr(props.semantic!.spender!.address, 4)})</text>
            </Show>
          </box>
        </Show>
        <Show when={props.semantic!.recipient && props.semantic!.kind !== "transferFrom"}>
          <box flexDirection="row">
            <text fg={COLORS.label}>to        </text>
            <text fg={COLORS.accent}>{props.semantic!.recipient!.label ?? fmtAddr(props.semantic!.recipient!.address, 4)}</text>
          </box>
        </Show>
      </Show>

      <BalanceBox sim={props.sim} semantic={props.semantic} payload={props.payload} enriched={props.enriched} chainNoSim={props.chainNoSim} rows={Math.max(1, size().height - props.around - beside())} scroll={props.scroll} />

      <Show when={props.sim?.gasUsed}>
        <GasLine gasUsed={props.sim!.gasUsed!} fees={props.fees} chainSymbol={props.chainSymbol} />
      </Show>
    </box>
  );
}

function GasLine(props: { gasUsed: string; fees: FeeData | null; chainSymbol: string }) {
  // Compose: gas units · gas price (gwei) · estimated cost (ETH)
  const formatted = () => {
    const gasUsed = BigInt(props.gasUsed);
    const gasUsedFmt = gasUsed.toLocaleString("en-US");
    const f = props.fees;
    if (!f) return { line: gasUsedFmt };
    const priceWei = BigInt(f.maxFeePerGas ?? f.gasPrice ?? "0");
    if (priceWei === 0n) return { line: gasUsedFmt };
    // gwei = wei / 1e9, format with 2 decimals
    const gweiNum = Number(priceWei) / 1e9;
    const gweiFmt = gweiNum >= 1 ? gweiNum.toFixed(2) : gweiNum.toFixed(4);
    // cost in wei = gasUsed * priceWei
    const costWei = gasUsed * priceWei;
    // ETH = wei / 1e18
    const ethStr = (() => {
      const div = 10n ** 18n;
      const whole = costWei / div;
      const frac = costWei % div;
      const fracStr = frac.toString().padStart(18, "0").replace(/0+$/, "");
      return fracStr.length > 0 ? `${whole}.${fracStr}` : whole.toString();
    })();
    return { line: gasUsedFmt, gwei: gweiFmt, eth: ethStr };
  };
  const f = formatted();
  return (
    <box flexDirection="row" marginTop={1}>
      <text fg={COLORS.label}>gas       </text>
      <text fg={COLORS.value}>{f.line}</text>
      <Show when={f.gwei}>
        <text fg={COLORS.label}>  ·  </text>
        <text fg={COLORS.value}>{f.gwei}</text>
        <text fg={COLORS.label}> gwei</text>
        <Show when={f.eth}>
          <text fg={COLORS.label}>  ·  ~</text>
          <text fg={COLORS.value}>{f.eth}</text>
          <text fg={COLORS.label}> {props.chainSymbol}</text>
        </Show>
      </Show>
    </box>
  );
}

function BalanceBox(props: {
  sim: SimulationResult | undefined;
  semantic: SemanticTx | undefined;
  payload: Record<string, unknown>;
  enriched: boolean;
  chainNoSim: boolean;
  rows: number;
  scroll: number;
}) {
  const diffs = () => props.sim?.diffs ?? [];
  const outDiffs = () => diffs().filter((d) => d.delta.startsWith("-"));
  const inDiffs = () => diffs().filter((d) => !d.delta.startsWith("-") && d.delta !== "0");
  const hasDiffs = () => outDiffs().length > 0 || inDiffs().length > 0;
  // What does not fit is counted, what goes out first.
  const from = () => Math.max(0, Math.min(props.scroll, outDiffs().length + inDiffs().length - props.rows));
  const shownOut = () => outDiffs().slice(from(), from() + props.rows);
  const shownIn = () => inDiffs().slice(Math.max(0, from() - outDiffs().length), Math.max(0, from() + props.rows - outDiffs().length));
  // One row each, whatever a token calls itself; its address stays readable.
  const size = useTerminalDimensions();
  const row = (d: BalanceDiff) => {
    const which = /^0x[0-9a-fA-F]{40}$/.test(d.token) ? `  (${fmtAddr(d.token as Address, 4)})` : "";
    const usd = d.usd ? `  ($${d.delta.startsWith("-") ? "-" : ""}${Math.abs(d.usd).toFixed(2)})` : "";
    return { what: clip(`${d.delta.startsWith("-") ? "" : "+"}${fmtAmt(d.delta, d.decimals)} ${d.symbol}`, Math.max(12, size().width - 9 - which.length - usd.length)), rest: which + usd };
  };
  const hidden = () => {
    const out = outDiffs().length - shownOut().length, inn = inDiffs().length - shownIn().length;
    return [out > 0 ? `${out} more out` : "", inn > 0 ? `${inn} more in` : ""].filter(Boolean).join(", ");
  };
  return (
    <box marginTop={1} flexDirection="column">
      <box flexDirection="row" flexShrink={0}>
        <text fg={COLORS.label}>predicted balance</text>
        <Show when={hidden()}>
          <text fg={COLORS.warn} attributes={1}>{`  ${hidden()}, [j/k] scroll`}</text>
        </Show>
      </box>
      <Show
        when={hasDiffs()}
        fallback={
          <Show
            when={props.sim}
            fallback={<text fg={COLORS.dim}>  simulating...</text>}
          >
            <Show
              when={props.sim!.ok}
              fallback={
                <text fg={COLORS.dim}>
                  {props.chainNoSim ? "  no simulation available for this chain" : `  simulation failed: ${props.sim!.reason}`}
                </text>
              }
            >
              <NoDiffsMessage semantic={props.semantic} />
            </Show>
          </Show>
        }
      >
        <For each={shownOut()}>
          {(d) => (
            <box flexDirection="row" flexShrink={0}>
              <text fg={COLORS.bad}>  OUT  </text>
              <text fg={COLORS.bad}>{row(d).what}</text>
              <text fg={COLORS.label}>{row(d).rest}</text>
            </box>
          )}
        </For>
        <For each={shownIn()}>
          {(d) => (
            <box flexDirection="row" flexShrink={0}>
              <text fg={COLORS.ok}>  IN   </text>
              <text fg={COLORS.ok}>{row(d).what}</text>
              <text fg={COLORS.label}>{row(d).rest}</text>
            </box>
          )}
        </For>
      </Show>
    </box>
  );
}

// Sim succeeded but produced no balance diffs. Branch on semantic kind so the
// copy is accurate: approve/permit really are allowance-only; everything else
// (self-transfer, opaque router calls Tenderly couldn't trace) shows the
// generic "no net balance change" line.
function NoDiffsMessage(props: { semantic: SemanticTx | undefined }) {
  const k = props.semantic?.kind;
  if (k === "approve" || k === "permit") {
    return <text fg={COLORS.dim}>  no balance change (allowance only)</text>;
  }
  return <text fg={COLORS.dim}>  no net balance change</text>;
}

function CalldataView(props: { semantic: SemanticTx | undefined; payload: Record<string, unknown>; kind: string; scroll: number }) {
  const signed = signedText(props.kind, props.payload);
  if (signed) {
    const view = useWindow(() => signed.text, 10, () => 10);
    const offset = () => view.offset(props.scroll);
    const visible = () => view.from(offset());
    return (
      <box marginTop={1} flexDirection="column">
        <text fg={COLORS.label}>{`${signed.label}  ·  ${offset() + 1}-${offset() + visible().length} / ${view.lines().length}`}</text>
        <For each={visible()}>{(c) => <text fg={COLORS.accent}>{c}</text>}</For>
      </box>
    );
  }
  const data = (props.payload.data as string) ?? "0x";
  const view = useWindow(() => data, 8, () => 15);
  const offset = () => view.offset(props.scroll);
  const visible = () => view.from(offset());
  const selector = props.semantic?.selector ?? data.slice(0, 10);
  return (
    <box marginTop={1} flexDirection="column">
      <box flexDirection="row">
        <text fg={COLORS.label}>selector  </text>
        <text fg={COLORS.value}>{selector}</text>
      </box>
      <Show when={props.semantic?.fnSignature}>
        <box flexDirection="row">
          <text fg={COLORS.label}>fn        </text>
          <text fg={COLORS.accent}>{props.semantic!.fnSignature}</text>
        </box>
      </Show>
      <Show when={props.semantic?.contract?.address}>
        <box flexDirection="row">
          <text fg={COLORS.label}>to        </text>
          <text fg={COLORS.value}>{props.semantic!.contract!.address}</text>
          <Show when={props.semantic!.contract!.label}>
            <text fg={COLORS.label}> ({props.semantic!.contract!.label})</text>
          </Show>
        </box>
      </Show>
      <text fg={COLORS.label} marginTop={1}>{`raw  ·  ${data.length} chars  ·  lines ${offset() + 1}-${offset() + visible().length} / ${view.lines().length}  ·  [e] expand`}</text>
      <For each={visible()}>{(c) => <text>{c}</text>}</For>
    </box>
  );
}

function ExpandedCalldata(props: {
  kindLabel: string;
  kind: string;
  payload: Record<string, unknown>;
  semantic: SemanticTx | undefined;
  scroll: number;
  busy: boolean;
  status: string;
}) {
  // Same flush-top padding as NormalView for visual consistency.
  const signed = signedText(props.kind, props.payload);
  // Reserves rows for the header, which may wrap, and the footer. Body fills the
  // rest; the user can scroll.
  const view = useWindow(() => signed?.text ?? (props.payload.data as string) ?? "0x", 28, () => 5);
  const offset = () => view.offset(props.scroll);
  const visible = () => view.from(offset());
  const tag = signed ? signed.label : "calldata";
  return (
    <box flexDirection="column" paddingLeft={1} paddingRight={1} paddingBottom={1} width="100%" height="100%">
      <box flexDirection="row" justifyContent="space-between">
        <box flexDirection="row">
          <text attributes={1}>kura</text>
          <text fg={COLORS.dim}> · </text>
          <text fg={COLORS.accent} attributes={1}>{props.kindLabel}</text>
          <text fg={COLORS.dim}> · </text>
          <text fg={COLORS.label}>{tag}</text>
        </box>
        <text fg={COLORS.label}>{`lines ${offset() + 1}-${offset() + visible().length} / ${view.lines().length}  ·  [j/k] scroll`}</text>
      </box>
      <For each={visible()}>{(c) => <text fg={signed ? COLORS.accent : COLORS.value}>{c}</text>}</For>
      <box flexGrow={1} />
      <box flexDirection="row" justifyContent="space-between">
        <box flexDirection="row">
          <text fg={COLORS.ok}>[a]</text><text fg={COLORS.dim}> approve  </text>
          <text fg={COLORS.bad}>[r]</text><text fg={COLORS.dim}> reject  </text>
          <text fg={COLORS.accent}>[tab]</text><text fg={COLORS.dim}> back  </text>
          <text fg={COLORS.accent}>[e]</text><text fg={COLORS.dim}> collapse  </text>
          <text fg={COLORS.accent}>[c]</text><text fg={COLORS.dim}> copy</text>
        </box>
        <text fg={props.busy ? COLORS.warn : COLORS.dim}>{props.status}</text>
      </box>
    </box>
  );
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

  const fetchDetail = () => fetchRequest(`${base}/requests/${id}`, fetchOpts);

  const fetchFees = async (chainId: number): Promise<FeeData | null> => {
    try {
      const resp = await fetch(`${base}/gas?chain=${chainId}`, fetchOpts);
      if (!resp.ok) return null;
      return (await resp.json()) as FeeData;
    } catch {
      return null;
    }
  };

  const initial = await fetchDetail();
  if (!initial || initial === "gone") {
    console.error(`request ${id} not found`);
    process.exit(1);
  }

  // Pre-disable async notification modes BEFORE opentui starts touching
  // the terminal, then install signal handlers that route through quit()
  // so SIGINT/SIGTERM never bypass renderer.destroy().
  disableTerminalNotifications();
  attachRestoreHandlers();

  // Long enough to read why the popup goes away, and to catch a key that was
  // already on its way instead of passing it to the pane below.
  const onGone = () => { setTimeout(() => quit(0), 800); };

  let resolved = false;
  const onDecide = async (decision: "approve" | "reject") => {
    if (resolved) return;
    resolved = true;
    const resp = await fetch(`${base}/requests/${id}/decision`, {
      method: "POST",
      headers: { "X-Kura-Key": secret, "Content-Type": "application/json" },
      body: JSON.stringify({ decision }),
      tls: { rejectUnauthorized: false },
    } as RequestInit);
    if (resp.status === 404) {
      onGone();
      throw new Error("request withdrawn, nothing was signed");
    }
    setTimeout(() => quit(0), 200);
  };

  render(
    () => <Popup initial={initial} fetchLatest={fetchDetail} fetchFees={fetchFees} onDecide={onDecide} onGone={onGone} />,
    { exitSignals: [], exitOnCtrlC: false },
  );
}
