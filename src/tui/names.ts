// Names for the addresses on screen, as far as the daemon knows any.
import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js";
import { reverseLookup } from "./api.ts";
import type { Names } from "./paint/entry.ts";

export function createNames(addresses: Accessor<(string | null | undefined)[]>): Accessor<Names> {
  const [names, setNames] = createSignal<Names>({});
  let gone = false;
  onCleanup(() => { gone = true; });
  createEffect(() => {
    const list = [...new Set(addresses().flatMap((a) => (a ? [a.toLowerCase()] : [])))];
    void Promise.all(list.map(async (a) => [a, await reverseLookup(a)] as const)).then((all) => {
      const known = all.filter(([, name]) => name);
      if (known.length && !gone) setNames((before) => ({ ...before, ...Object.fromEntries(known) }));
    });
  });
  return names;
}
