import { useKeyboard } from "@opentui/solid";
import { createMemo, createSignal } from "solid-js";
import { Screen } from "../../look/index.ts";
import type { ViewProps } from "../frame.tsx";
import { paintKeys } from "../paint/keys.ts";

export function KeysView(props: ViewProps) {
  const [from, setFrom] = createSignal(0);
  const canvas = createMemo(() => paintKeys(props.look, props.place, from()));
  useKeyboard((key) => {
    const { at, end, step } = canvas().window;
    if (key.name === "j" || key.name === "down") setFrom(Math.min(end, at + step));
    else if (key.name === "k" || key.name === "up") setFrom(Math.max(0, at - step));
  });
  return <Screen canvas={canvas()} />;
}
