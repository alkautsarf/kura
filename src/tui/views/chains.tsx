import { useKeyboard } from "@opentui/solid";
import { createMemo, createSignal, onMount } from "solid-js";
import { changeHotChains, DEFAULT_HOT_CAPABILITIES, getBundledChain, mergeChains, reloadHotChains, validateRpc } from "../../core/chains.ts";
import { errorWords } from "../../core/error-words.ts";
import { chainRoutes, redactUrl } from "../../core/providers.ts";
import type { KuraChainConfig, NetworkMode } from "../../core/types.ts";
import { Screen, type Input, type Keys } from "../../look/index.ts";
import type { ViewProps } from "../frame.tsx";
import type { Form } from "../paint/form.ts";
import { createSaid } from "../said.ts";
import { addressForm, detailsForm, inOrder, numberForm, paintNetworks, removeNetwork, type Detailed, type NetworksState, type Route } from "../paint/networks.ts";

type ChainMode = "list" | "add-id" | "add-rpc" | "add-meta" | "confirm-remove";
const BUNDLED = "It comes with kura and stays. Only one you added can be removed.";
const ORDER: Detailed[] = ["name", "symbol", "explorer", "testnet", "submit"];
const KEYS: Record<Exclude<ChainMode, "list">, Keys> = {
  "add-id": [["enter", "Go on"], ["esc", "Back"]],
  "add-rpc": [["enter", "Ask it"], ["esc", "Back"]],
  "add-meta": [["tab", "Next field"], ["enter", "Next, then add"], ["esc", "Back"]],
  "confirm-remove": [["y", "Remove it"], ["n", "Keep it"]],
};

export function ChainView(props: ViewProps & {
  mode: NetworkMode;
  currentChainId: number;
  onSelect: (chain: KuraChainConfig) => void;
  onChange: () => void;
  onClose: () => void;
}) {
  const [rows, setRows] = createSignal<KuraChainConfig[]>([]);
  const [hotIds, setHotIds] = createSignal<Set<number>>(new Set());
  const [selected, setSelected] = createSignal(0);
  const [view, setViewMode] = createSignal<ChainMode>("list");
  const [loaded, setLoaded] = createSignal(false);
  // What is said: what is under way, what went wrong, and a short word when it is done.
  const [busy, setBusy] = createSignal("");
  const [error, setError] = createSignal("");
  const [said, say] = createSaid();

  const [idInput, setIdInput] = createSignal("");
  const [rpcInput, setRpcInput] = createSignal("");
  const [pendingId, setPendingId] = createSignal(0);
  const [pendingRpc, setPendingRpc] = createSignal("");

  const [nameInput, setNameInput] = createSignal("");
  const [symbolInput, setSymbolInput] = createSignal("ETH");
  const [explorerInput, setExplorerInput] = createSignal("");
  const [isTestnet, setIsTestnet] = createSignal(false);
  const [metaField, setMetaField] = createSignal<Detailed>("name");

  const [answers, setAnswers] = createSignal(new Map<number, Route[] | string>());
  async function reload(): Promise<KuraChainConfig[]> {
    const hot = await reloadHotChains();
    const all = mergeChains(hot);
    const list = inOrder(all);
    setRows(list);
    setLoaded(true);
    void Promise.all(all.map(async (c) => [c.id, await chainRoutes(c).then((r) => r.map(({ url, ...x }) => ({ ...x, url: redactUrl(url) })), errorWords)] as const))
      .then((asked) => setAnswers(new Map<number, Route[] | string>(asked)));
    setHotIds(new Set(hot.map((c) => c.id)));
    return list;
  }

  onMount(() => {
    void reload().then((all) => {
      const idx = all.findIndex((c) => c.id === props.currentChainId);
      setSelected(idx >= 0 ? idx : 0);
    });
  });

  function startAdd(): void {
    setError("");
    setIdInput("");
    setRpcInput("");
    setPendingId(0);
    setPendingRpc("");
    setViewMode("add-id");
  }

  async function commitId(): Promise<void> {
    const idStr = idInput().trim();
    const id = Number(idStr);
    if (!Number.isFinite(id) || id <= 0) {
      setError("This is not the number of a network.");
      return;
    }
    const there = getBundledChain(id);
    if (there) {
      setError(`${id} is ${there.name}, which comes with kura.`);
      return;
    }
    setPendingId(id);
    setError("");
    setRpcInput("");
    setViewMode("add-rpc");
  }

  async function commitRpc(): Promise<void> {
    const rpc = rpcInput().trim();
    if (!rpc.startsWith("http")) {
      setError("The address has to begin with https:// or http://.");
      return;
    }
    setError("");
    setBusy("Asking it which network it is");
    try {
      await validateRpc(rpc, pendingId());
      setPendingRpc(rpc);
      setNameInput(`Chain ${pendingId()}`);
      setSymbolInput("ETH");
      setExplorerInput("");
      setIsTestnet(props.mode === "testnet");
      setMetaField("name");
      setViewMode("add-meta");
    } catch (err) {
      setError(errorWords(err));
    } finally {
      setBusy("");
    }
  }

  async function commitAdd(): Promise<void> {
    const id = pendingId();
    const name = nameInput().trim() || `Chain ${id}`;
    const symbol = (symbolInput().trim() || "ETH").toUpperCase();
    const explorer = explorerInput().trim();
    const testnet = isTestnet();
    setError("");
    setBusy("Adding it");
    try {
      const chain: KuraChainConfig = {
        id,
        name,
        symbol,
        tier: 2,
        testnet: testnet || undefined,
        rpcUrl: pendingRpc(),
        explorer,
        capabilities: { ...DEFAULT_HOT_CAPABILITIES },
      };
      await changeHotChains((chains) => [...chains.filter((x) => x.id !== id), chain]);
      props.onChange();
      const all = await reload();
      const idx = all.findIndex((c) => c.id === id);
      if (idx >= 0) setSelected(idx);
      say(`added ${name}`);
      setViewMode("list");
    } catch (err) {
      setError(errorWords(err));
    } finally {
      setBusy("");
    }
  }

  async function performRemove(): Promise<void> {
    const c = rows()[selected()];
    if (!c) return;
    if (!hotIds().has(c.id)) {
      setError(BUNDLED);
      setViewMode("list");
      return;
    }
    setBusy("Removing it");
    try {
      await changeHotChains((chains) => chains.filter((x) => x.id !== c.id));
      props.onChange();
      const all = await reload();
      setSelected((s) => Math.max(0, Math.min(all.length - 1, s)));
      say(`removed ${c.name}`);
    } catch (err) {
      setError(errorWords(err));
    } finally {
      setBusy("");
      setViewMode("list");
    }
  }

  useKeyboard((key) => {
    if (busy()) return;
    const v = view();
    if (v === "list") {
      if (key.name === "escape") { props.onClose(); return; }
      const list = rows();
      if (list.length === 0) {
        if (key.name === "a") startAdd();
        return;
      }
      if (key.name === "j" || key.name === "down") { setError(""); setSelected((s) => Math.min(list.length - 1, s + 1)); }
      else if (key.name === "k" || key.name === "up") { setError(""); setSelected((s) => Math.max(0, s - 1)); }
      else if (key.name === "return") {
        const c = list[selected()];
        if (c) { props.onSelect(c); say(`${c.name} is open now`); }
      }
      else if (key.name === "a") startAdd();
      else if (key.name === "d") {
        const c = list[selected()];
        setError(c && hotIds().has(c.id) ? "" : BUNDLED);
        if (c && hotIds().has(c.id)) setViewMode("confirm-remove");
      }
      return;
    }
    if (v === "add-id") {
      if (key.name === "return") void commitId();
      else if (key.name === "escape") { setViewMode("list"); setError(""); }
      return;
    }
    if (v === "add-rpc") {
      if (key.name === "return") void commitRpc();
      else if (key.name === "escape") { setViewMode("add-id"); setError(""); }
      return;
    }
    if (v === "add-meta") {
      if (key.name === "tab") {
        const idx = ORDER.indexOf(metaField());
        setMetaField(ORDER[(idx + 1) % ORDER.length]!);
      } else if (key.name === "return") {
        if (metaField() === "submit") void commitAdd();
        else {
          const idx = ORDER.indexOf(metaField());
          setMetaField(ORDER[Math.min(ORDER.length - 1, idx + 1)]!);
        }
      } else if (key.name === "escape") {
        setViewMode("add-rpc"); setError("");
      } else if (metaField() === "testnet" && (key.name === "y" || key.name === "n")) {
        setIsTestnet(key.name === "y");
      }
      return;
    }
    if (v === "confirm-remove") {
      if (key.name === "y") void performRemove();
      else if (key.name === "n" || key.name === "escape") { setViewMode("list"); setError(""); }
      return;
    }
  });

  const form = (): Form | undefined => {
    const told = { error: error() || undefined, busy: busy() || undefined };
    switch (view()) {
      case "add-id": return numberForm(idInput(), told);
      case "add-rpc": return addressForm(pendingId(), rpcInput(), told);
      case "add-meta": return detailsForm(pendingId(), { name: nameInput(), symbol: symbolInput(), explorer: explorerInput(), testnet: isTestnet() }, metaField(), told);
      case "confirm-remove": { const c = rows()[selected()]; return c && removeNetwork(c, told); }
    }
  };
  const state = (): NetworksState => {
    const v = view();
    return { list: rows(), loaded: loaded(), on: selected(), open: props.currentChainId, added: hotIds(), answers: answers(), form: form(), ...(v === "list" ? { error: error() || undefined } : { keys: KEYS[v] }) };
  };
  const canvas = createMemo(() => paintNetworks(props.look, { ...props.place, toast: said() || props.place.toast }, state()));
  const input = (value: () => string, set: (v: string) => void, on: boolean): Input => ({ value: value(), set: (v) => { if (v !== value()) { setError(""); set(v); } }, on: on && !busy() });
  const inputs = (): Record<string, Input> => {
    const meta = view() === "add-meta";
    return {
      id: input(idInput, setIdInput, view() === "add-id"),
      rpc: input(rpcInput, setRpcInput, view() === "add-rpc"),
      name: input(nameInput, setNameInput, meta && metaField() === "name"),
      symbol: input(symbolInput, setSymbolInput, meta && metaField() === "symbol"),
      explorer: input(explorerInput, setExplorerInput, meta && metaField() === "explorer"),
    };
  };
  return <Screen canvas={canvas()} inputs={inputs()} />;
}
