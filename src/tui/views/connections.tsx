import { useKeyboard } from "@opentui/solid";
import { createMemo, createResource, createSignal } from "solid-js";
import { readAudit } from "../../core/audit-log.ts";
import { getKnownChain } from "../../core/chains.ts";
import { errorWords } from "../../core/error-words.ts";
import { Screen } from "../../look/index.ts";
import { del, get } from "../api.ts";
import type { ViewProps } from "../frame.tsx";
import { createSaid } from "../said.ts";
import { kindWords, siteName } from "../paint/says.ts";
import { disconnectAll, paintSites, type Site } from "../paint/sites.ts";

interface ConnectionRecord {
  walletName: string;
  address: string;
  chainId: number;
  connectedAt: number;
}

export function ConnectionsView(props: ViewProps & { onClose: () => void }) {
  const [data, { refetch }] = createResource(async (): Promise<{ list: Site[]; failed?: string }> => {
    try {
      const [{ sessions }, asked] = await Promise.all([get<{ sessions: Record<string, ConnectionRecord> }>("/connections"), readAudit({ type: "request_resolved" }).catch(() => [])]);
      return { list: Object.entries(sessions).map(([origin, s]) => ({
        origin, wallet: s.walletName, address: s.address, network: getKnownChain(s.chainId)?.name ?? `network ${s.chainId}`, since: s.connectedAt,
        asked: asked.filter((e) => e.payload.source === `shim:${origin}`).reverse().map((e) => ({ ts: Date.parse(e.ts), what: kindWords(String(e.payload.kind)), answer: e.payload.decision === "approve" ? "approved" : "rejected" })),
      })) };
    } catch (err) {
      return { list: [], failed: `The connected sites could not be loaded: ${errorWords(err)}` };
    }
  });
  const list = () => data.latest?.list ?? [];
  const [selected, setSelected] = createSignal(0);
  const [asking, setAsking] = createSignal(false);
  // `busy`: with all of them. `one`: with a single one, which holds up nothing else.
  const [busy, setBusy] = createSignal("");
  let one = false;
  const [error, setError] = createSignal("");
  const [said, say] = createSaid();

  async function disconnect(sites: Site[], all = false): Promise<void> {
    setError("");
    if (all) setBusy("Disconnecting"); else one = true;
    try {
      for (const { origin } of sites) await del(`/connections?origin=${encodeURIComponent(origin)}`);
      say(sites.length === 1 ? `disconnected ${siteName(sites[0]!.origin)}` : `disconnected ${sites.length} sites`);
    } catch (err) {
      setError(errorWords(err));
    }
    await refetch();
    setSelected((n) => Math.max(0, Math.min(list().length - 1, n)));
    if (all) { setAsking(false); setBusy(""); } else one = false;
  }

  useKeyboard((key) => {
    if (asking()) {
      if (busy()) return;
      if (key.name === "y") void disconnect(list(), true);
      else if (key.name === "n" || key.name === "escape") setAsking(false);
      return;
    }
    if (key.name === "escape") { props.onClose(); return; }
    const sites = list();
    if (sites.length === 0) return;
    if (key.name === "j" || key.name === "down") { setError(""); setSelected((s) => Math.min(sites.length - 1, s + 1)); }
    else if (key.name === "k" || key.name === "up") { setError(""); setSelected((s) => Math.max(0, s - 1)); }
    else if (key.name === "d" && key.shift) setAsking(true);
    else if (key.name === "d" && !one) void disconnect([sites[selected()]!]);
  });

  const canvas = createMemo(() => paintSites(props.look, { ...props.place, toast: said() || props.place.toast }, {
    list: list(), loaded: data.latest !== undefined, failed: data.latest?.failed, on: selected(), error: error() || undefined,
    form: asking() ? disconnectAll(list().length, { busy: busy() || undefined }) : undefined,
  }));
  return <Screen canvas={canvas()} />;
}
