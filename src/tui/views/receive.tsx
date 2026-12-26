import { useKeyboard } from "@opentui/solid";
import { createMemo } from "solid-js";
import { Screen } from "../../look/index.ts";
import type { ViewProps } from "../frame.tsx";
import { paintReceive } from "../paint/receive.ts";

export function ReceiveView(props: ViewProps & { onCopy: () => void; onNetworks: () => void; onWallets: () => void }) {
  useKeyboard((key) => {
    if (key.name === "y") props.onCopy();
    else if (key.name === "n" && key.shift) props.onNetworks();
    else if (key.name === "w") props.onWallets();
  });
  const canvas = createMemo(() => paintReceive(props.look, props.place));
  return <Screen canvas={canvas()} />;
}
