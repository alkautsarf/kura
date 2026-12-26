import { useKeyboard } from "@opentui/solid";
import { createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { Screen } from "../../look/index.ts";
import { errorWords } from "../../core/error-words.ts";
import { client, tlsOpts } from "../api.ts";
import type { ViewProps } from "../frame.tsx";
import { paintLive, type LiveEvent } from "../paint/sites.ts";

const LISTENING = "Listening";

export function WatchView(props: ViewProps) {
  const [events, setEvents] = createSignal<LiveEvent[]>([]); // newest first
  const [status, setStatus] = createSignal("Connecting to kura's daemon");
  const [on, setOn] = createSignal(0);
  let ctrl: AbortController | null = null;
  onMount(() => {
    void (async () => {
      try {
        const c = await client();
        ctrl = new AbortController();
        const resp = await fetch(`${c.base}/events?stream=1`, {
          ...tlsOpts,
          headers: { "X-Kura-Key": c.secret },
          signal: ctrl.signal,
        });
        if (!resp.ok || !resp.body) {
          setStatus(`kura's daemon does not let this window listen: ${resp.status}`);
          return;
        }
        setStatus(LISTENING);
        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const { value, done } = await reader.read();
          if (done) {
            setStatus("The daemon hung up. Leave this screen and come back.");
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split("\n\n");
          buffer = blocks.pop() ?? "";
          for (const block of blocks) {
            const dataLine = block.split("\n").find((l) => l.startsWith("data: "));
            if (!dataLine) continue;
            const raw = dataLine.slice(6);
            try {
              const parsed = JSON.parse(raw);
              if (typeof parsed === "object" && parsed && "type" in parsed) {
                const event: LiveEvent = { type: String(parsed.type), payload: parsed.payload ?? {}, ts: Number(parsed.ts) || Date.now() };
                setEvents((prev) => [event, ...prev].slice(0, 30));
                // He stays on the entry he is reading; at the top he sees what is new.
                setOn((n) => (n ? Math.min(29, n + 1) : 0));
              }
            } catch {
              // skip
            }
          }
        }
      } catch (err) {
        if (!ctrl?.signal.aborted) setStatus(`kura's daemon does not answer: ${errorWords(err)}`);
      }
    })();
  });
  onCleanup(() => ctrl?.abort());
  useKeyboard((key) => {
    if (key.name === "j" || key.name === "down") setOn((n) => Math.max(0, Math.min(events().length - 1, n + 1)));
    else if (key.name === "k" || key.name === "up") setOn((n) => Math.max(0, n - 1));
  });
  const canvas = createMemo(() => paintLive(props.look, props.place, { events: events(), on: on(), status: status(), ok: status() === LISTENING }));
  return <Screen canvas={canvas()} />;
}
