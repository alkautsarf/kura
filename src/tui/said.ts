import { createSignal, onCleanup, type Accessor } from "solid-js";

// A short word about the last key ("copied 0x..."). It goes by itself.
export function createSaid(): [Accessor<string>, (s: string) => void] {
  const [said, set] = createSignal("");
  let timer: ReturnType<typeof setTimeout> | undefined, gone = false;
  onCleanup(() => { gone = true; clearTimeout(timer); });
  return [said, (s) => { if (gone) return; clearTimeout(timer); set(s); timer = setTimeout(() => set(""), 2000); }];
}
