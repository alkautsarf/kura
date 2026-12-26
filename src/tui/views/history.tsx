import { createMemo } from "solid-js";
import type { ActivityItem, KuraChainConfig } from "../../core/types.ts";
import { Screen } from "../../look/index.ts";
import type { ViewProps } from "../frame.tsx";
import { createNames } from "../names.ts";
import { entry } from "../paint/entry.ts";
import { paintHistory } from "../paint/history.ts";

// Everything, dust too, so that he can look it over. Only home hides it.
export function HistoryView(props: ViewProps & { items: ActivityItem[] | undefined; note: string | undefined; chain: KuraChainConfig | undefined; cursor: number; loading: boolean }) {
  const names = createNames(() => (props.items ?? []).map((it) => (it.direction === "out" ? it.to : it.from)));
  const past = createMemo(() => props.items?.map((it) => entry(it, props.place.coin)));
  const canvas = createMemo(() => paintHistory(props.look, { place: props.place, past: past(), note: props.note, asking: props.loading, explorer: !!props.chain?.explorer, names: names() }, props.cursor));
  return <Screen canvas={canvas()} />;
}
