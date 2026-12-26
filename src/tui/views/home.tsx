import { createMemo } from "solid-js";
import type { History } from "../../core/history.ts";
import type { KuraChainConfig, Portfolio } from "../../core/types.ts";
import { Screen } from "../../look/index.ts";
import type { ViewProps } from "../frame.tsx";
import { entry } from "../paint/entry.ts";
import { type Agents, type HomeState, paintHome } from "../paint/home.ts";

export function HomeView(props: ViewProps & {
  // Both only for the wallet and the network he is on: undefined while they are
  // asked, null when there was no answer.
  portfolio: Portfolio | null | undefined;
  history: History | undefined;
  asking: boolean;
  chain: KuraChainConfig | undefined;
  showUnverified: boolean;
  agents: Agents | undefined;
  state: HomeState;
}) {
  const past = createMemo(() => props.history?.items.filter((it) => !it.isDust).map((it) => entry(it, props.place.coin)));
  const canvas = createMemo(() => paintHome(props.look, {
    place: props.place, has: props.portfolio, past: past(), dust: (props.history?.items.length ?? 0) - (past()?.length ?? 0),
    note: props.history?.note, asking: props.asking, unverified: props.showUnverified, explorer: !!props.chain?.explorer, agents: props.agents,
  }, props.state));
  return <Screen canvas={canvas()} />;
}
