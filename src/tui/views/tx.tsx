import { useKeyboard } from "@opentui/solid";
import { createEffect, createMemo, createResource, createSignal } from "solid-js";
import { fmtAddr } from "../../cli/format.ts";
import { copyToClipboard } from "../../core/clipboard.ts";
import type { ActivityItem, KuraChainConfig } from "../../core/types.ts";
import { Screen } from "../../look/index.ts";
import { post, rpcCall } from "../api.ts";
import type { ViewProps } from "../frame.tsx";
import { createNames } from "../names.ts";
import { openUrl } from "../open-url.ts";
import { entry } from "../paint/entry.ts";
import { paintData, paintTx, type TxData } from "../paint/tx.ts";

interface TxReceipt { status?: string; gasUsed?: string; effectiveGasPrice?: string }
interface TxFull { nonce?: string; input?: string }
interface Semantic { selector: string; fnSignature?: string; contract?: { address: string; label?: string } }

const big = (hex: string | undefined): bigint | undefined => { try { return hex ? BigInt(hex) : undefined; } catch { return undefined; } };

export function TxDetailView(props: ViewProps & {
  item: ActivityItem | null;
  chain: KuraChainConfig | undefined;
  chainId: number;
  nativePrice: number | null;
  mode: "overview" | "data";
  onModeChange: (mode: "overview" | "data") => void;
  onCopyToast?: (msg: string) => void;
  onClose: () => void;
}) {
  const hash = () => props.item?.hash ?? null;
  const [scroll, setScroll] = createSignal(0);
  const [receipt] = createResource(hash, (h) => rpcCall<TxReceipt>(props.chainId, "eth_getTransactionReceipt", [h]));
  const [tx] = createResource(hash, (h) => rpcCall<TxFull>(props.chainId, "eth_getTransactionByHash", [h]));
  // A string, so that only another transaction asks again.
  const [semantic] = createResource(() => (props.item && tx()?.input ? `${props.item.hash}:${tx()!.input!.length}` : null), async () => {
    const it = props.item, data = tx()?.input;
    if (!it || !data) return null;
    try {
      return (await post<{ semantic: Semantic | null }>("/describe-tx", { chainId: props.chainId, to: it.to, data, value: it.value })).semantic;
    } catch { return null; }
  });
  createEffect(() => { hash(); setScroll(0); });
  const names = createNames(() => [props.item?.from, props.item?.to]);

  const data = createMemo((): TxData => {
    const r = receipt(), t = tx(), s = semantic(), input = tx.loading ? undefined : t ? t.input ?? "0x" : null;
    return {
      place: props.place, entry: props.item ? entry(props.item, props.place.coin) : undefined, names: names(),
      receipt: receipt.loading ? undefined : r ? { ok: r.status === "0x1", used: big(r.gasUsed), price: big(r.effectiveGasPrice) } : null,
      nonce: tx.loading ? undefined : big(t?.nonce)?.toString() ?? null,
      data: input,
      called: tx.loading || semantic.loading ? undefined : s && input && input.length > 2 ? { name: s.fnSignature, selector: s.selector, label: s.contract?.label } : null,
      coinPrice: props.nativePrice, explorer: !!props.chain?.explorer,
    };
  });
  const canvas = createMemo(() => (props.mode === "data" ? paintData : paintTx)(props.look, data(), scroll()));

  const copy = (what: string | undefined, says: string) => {
    if (what) void copyToClipboard(what).then((ok) => props.onCopyToast?.(ok ? says : "copy failed"));
  };
  useKeyboard((key) => {
    // Owns escape so that the next transaction does not open with its raw data.
    if (key.name === "escape") { props.onModeChange("overview"); props.onClose(); return; }
    const by = key.name === "j" || key.name === "down" ? 1 : key.name === "k" || key.name === "up" ? -1 : 0;
    if (by) { const w = canvas().window; setScroll(Math.max(0, Math.min(w.end, w.at + by))); return; }
    if (key.name === "tab" && props.item) { props.onModeChange(props.mode === "data" ? "overview" : "data"); setScroll(0); return; }
    if (key.name === "c") {
      const input = tx()?.input;
      if (props.mode === "data") copy(input, `copied ${input?.length} characters of data`);
      else copy(props.item?.hash, `copied ${fmtAddr(props.item?.hash)}`);
      return;
    }
    const explorer = props.chain?.explorer;
    if (key.name === "o" && props.item && explorer) void openUrl(`${explorer.replace(/\/$/, "")}/tx/${props.item.hash}`);
  });
  return <Screen canvas={canvas()} />;
}
