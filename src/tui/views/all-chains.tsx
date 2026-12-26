import { useKeyboard } from "@opentui/solid";
import { createMemo, createSignal } from "solid-js";
import { getKnownChain } from "../../core/chains.ts";
import type { AllChainsPortfolio } from "../../core/portfolio.ts";
import { Screen } from "../../look/index.ts";
import type { ViewProps } from "../frame.tsx";
import { nets, paintAll } from "../paint/all-chains.ts";

export function AllChainsView(props: ViewProps & {
  data: AllChainsPortfolio | null | undefined;
  loading: boolean;
  onRefresh: () => void;
  onClose: () => void;
}) {
  // By its number: the order follows the money and can change while he looks.
  const [id, setId] = createSignal<number>();
  const [open, setOpen] = createSignal(false);
  const [coin, setCoin] = createSignal(0);
  const all = createMemo(() => (props.data ? nets(props.data, (n) => getKnownChain(n)?.name ?? `chain ${n}`) : props.loading || props.data === undefined ? undefined : null));
  const on = () => Math.max(0, all()?.findIndex((n) => n.id === id()) ?? 0);
  const coins = () => all()?.[on()]?.has?.coins.length ?? 0;
  const move = (by: number) => {
    if (open() && coins()) { setCoin((c) => Math.max(0, Math.min(coins() - 1, Math.min(c, coins() - 1) + by))); return; }
    const list = all() ?? [];
    setId(list[Math.max(0, Math.min(list.length - 1, on() + by))]?.id);
  };
  useKeyboard((key) => {
    // The tokens first, then the view.
    if (key.name === "escape") { if (open() && coins()) setOpen(false); else props.onClose(); return; }
    if (key.name === "g") { props.onRefresh(); return; }
    if (key.name === "j" || key.name === "down") move(1);
    else if (key.name === "k" || key.name === "up") move(-1);
    else if (key.name === "return" && coins()) { setCoin(0); setOpen((o) => !o); }
  });
  const canvas = createMemo(() => paintAll(props.look, { place: props.place, nets: all(), asking: props.loading }, { on: on(), open: open(), coin: coin() }));
  return <Screen canvas={canvas()} />;
}
