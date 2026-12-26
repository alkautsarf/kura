import { useKeyboard } from "@opentui/solid";
import { batch, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { isAddress, parseUnits } from "viem";
import { readAudit } from "../../core/audit-log.ts";
import { networkKind } from "../../core/chains.ts";
import { copyToClipboard } from "../../core/clipboard.ts";
import { listWallets } from "../../core/config.ts";
import { encodeErc20Transfer } from "../../core/decode-tx.ts";
import { errorWords } from "../../core/error-words.ts";
import { shortName } from "../../core/message.ts";
import { fromDollars, priceByAddress, priceBySymbol } from "../../core/prices.ts";
import { resolve as resolveName } from "../../core/resolve.ts";
import type { Address, KuraChainConfig, Portfolio, WalletProfile } from "../../core/types.ts";
import { Screen, type Input } from "../../look/index.ts";
import { glyphs } from "../../look/safe.ts";
import { post, rpcCall } from "../api.ts";
import type { ViewProps } from "../frame.tsx";
import { openUrl } from "../open-url.ts";
import { createSaid } from "../said.ts";
import { dateOf, dayOf } from "../paint/says.ts";
import { isName, paintSend, planOf, sendable, type SendField, type SendState } from "../paint/send.ts";

const ORDER: SendField[] = ["to", "amount", "token", "submit"];

// The name of a token for a field he types in: an input writes what is in it as it
// is, so nothing but plain characters may get there.
const typable = (symbol: string): string => glyphs(shortName(symbol)).map((g) => g.ch).join("") || "?";
// Signed and handed over, but nobody confirmed it (Unclear in core/signer.ts).
const unclearHash = (said = ""): string | undefined => /Look up (0x[0-9a-f]{64}) before you send it again/.exec(said)?.[1];
// No answer came. `unsent`: the question never got to the daemon, or it did not take it.
// Else he can have approved it all the same.
function noAnswer(err: unknown): Pick<SendState, "stage" | "said"> {
  const { code = "", message, name } = err as Error & { code?: string };
  if (code === "ConnectionRefused") return { stage: "unsent", said: "kura's daemon does not answer." };
  if (/^(ECONNRESET|ConnectionClosed)$/.test(code) || name === "TimeoutError") return { stage: "unclear", said: "The connection to kura's daemon broke before it answered." };
  return { stage: /^4\d\d: /.test(message) ? "unsent" : "unclear", said: errorWords(err) };
}

export function SendView(props: ViewProps & {
  wallet: WalletProfile;
  chainId: number;
  chain: KuraChainConfig | undefined;
  portfolio: Portfolio | null | undefined;
  onDone: () => void;
}) {
  const coin = () => props.chain?.symbol ?? "ETH";
  const [field, setField] = createSignal<SendField>("to");
  const [to, setTo] = createSignal("");
  const [amount, setAmount] = createSignal("");
  const [token, setToken] = createSignal(coin());
  // The address of the one he chose with the arrows, until he types a name.
  const [chosen, setChosen] = createSignal<string>();
  const [error, setError] = createSignal("");
  const [found, setFound] = createSignal<SendState["found"]>();
  const [after, setAfter] = createSignal<Pick<SendState, "stage" | "hash" | "block" | "said">>({});
  const [said, say] = createSaid();
  let gone = false;
  onCleanup(() => { gone = true; clearTimeout(looking); });

  // What he has here. The balances of another network or wallet say nothing.
  const tokens = () => (props.portfolio?.chainId === props.chainId && props.portfolio.address.toLowerCase() === props.wallet.address.toLowerCase() ? props.portfolio.tokens : null);

  // Whom a name belongs to, once he stops typing for a moment.
  let looking: ReturnType<typeof setTimeout> | undefined;
  createEffect(on(to, (typed) => {
    const name = typed.trim();
    clearTimeout(looking);
    if (!isName(name)) { setFound(undefined); return; }
    setFound({ name, address: null, looking: true });
    looking = setTimeout(async () => {
      const address = await lookUp(name).catch(() => null);
      if (!gone && to().trim() === name) setFound({ name, address });
    }, 400);
  }));
  const lookUp = async (name: string) => (await resolveName(name.toLowerCase())).address;

  // What kura knows about an address: his own ones, and where he sent before.
  const [own, setOwn] = createSignal<WalletProfile[]>([]);
  const [sent, setSent] = createSignal<{ to: string; ts: number }[] | null>(null);
  // Before some day kura wrote down only the contract of a token, not who got it.
  const [since, setSince] = createSignal<number | null>(0);
  onMount(() => {
    void listWallets().then(setOwn, () => {});
    const real = networkKind(props.chainId) === "real";
    void readAudit({ type: "tx_signed" }).then((all) => {
      const first = all.findIndex((e) => e.payload.recipient);
      setSince(first > 0 ? Date.parse(all[first]!.ts) : first < 0 && all.length ? null : 0);
      setSent(all
        .filter((e) => !real || networkKind(Number(e.payload.chainId)) === "real")
        .map((e) => ({ to: String(e.payload.recipient ?? e.payload.to ?? "").toLowerCase(), ts: Date.parse(e.ts) })));
    }, () => {});
  });
  const known = (): string | undefined => {
    const typed = to().trim(), address = (isAddress(typed) ? typed : found()?.address)?.toLowerCase();
    if (!address) return undefined;
    if (address === props.wallet.address.toLowerCase()) return "This is the wallet you send from.";
    const mine = own().find((w) => w.address.toLowerCase() === address);
    if (mine) return `Your own wallet ${mine.name}.`;
    const last = sent()?.filter((e) => e.to === address).at(-1);
    if (last) return `You sent here before, last ${dayOf(last.ts).replace(/^(Today|Yesterday)$/, (d) => d.toLowerCase()).replace(/^(?=[A-Z])/, "on ")}.`;
    const from = since();
    if (!sent() || from === null) return undefined;
    return from ? `You have not sent here from kura since ${dateOf(from)}. What was before that it cannot say.` : "You have not sent here from kura before.";
  };

  // In what order the fields can be left: enter goes to the next one that is empty.
  const missing = (): SendField | undefined => (!to().trim() ? "to" : !amount().trim() ? "amount" : undefined);
  const inHand = () => ({ amount: amount(), token: token(), chosen: chosen(), tokens: tokens() });
  const pickToken = (step: number) => {
    const list = sendable(tokens()), { held } = planOf(inHand(), coin());
    if (!list.length) return;
    const next = list[Math.max(0, Math.min(list.length - 1, list.findIndex((t) => t === held) + step))]!;
    batch(() => { setToken(typable(next.symbol)); setChosen(next.token); });
  };
  useKeyboard((key) => {
    const { stage, hash } = after();
    if (stage === "checking" || stage === "asking") return;
    if (stage) {
      if (key.name === "return") { setAfter({}); if (hash || stage === "unclear") { setAmount(""); setField("amount"); } }
      else if (key.name === "y" && hash) void copyToClipboard(hash).then((ok) => say(ok ? "copied the hash" : "copy failed"));
      else if (key.name === "o" && hash && props.chain?.explorer) void openUrl(`${props.chain.explorer.replace(/\/$/, "")}/tx/${hash}`);
      return;
    }
    if (key.name === "tab") setField(ORDER[(ORDER.indexOf(field()) + (key.shift ? ORDER.length - 1 : 1)) % ORDER.length]!);
    else if (field() === "token" && (key.name === "down" || key.name === "up")) pickToken(key.name === "down" ? 1 : -1);
    else if (key.name === "return") {
      const next = missing();
      if (!next) void submit();
      else if (field() === "submit") setError("It needs an address and an amount.");
      else setField(next === field() ? ORDER[(ORDER.indexOf(field()) + 1) % 3]! : next);
    }
  });

  async function submit(): Promise<void> {
    setError("");
    setAfter({ stage: "checking" });
    let request: { to: Address; data: `0x${string}`; value: string };
    try {
      request = await put();
    } catch (err) {
      setAfter({});
      setError(errorWords(err));
      return;
    }
    // He left while it was looked up.
    if (gone) return;
    setAfter({ stage: "asking" });
    try {
      const result = await post<{ decision: string; txHash?: string; error?: string }>("/requests", {
        kind: "eth_sendTransaction",
        chainId: props.chainId,
        source: "tui:send",
        payload: { walletName: props.wallet.name, from: props.wallet.address, ...request },
      });
      const hash = result.txHash ?? unclearHash(result.error);
      if (hash) { setAfter({ stage: result.txHash ? "sent" : "unclear", hash, said: result.error }); void follow(hash); }
      else if (result.decision === "approve") setAfter({ stage: "unsent", said: result.error ?? "no answer" });
      else setAfter({ stage: "rejected", said: result.error });
    } catch (err) {
      setAfter(noAnswer(err));
    }
  }

  async function put(): Promise<{ to: Address; data: `0x${string}`; value: string }> {
    const typed = to().trim(), shown = found()?.name === typed ? found()!.address : null;
    if (/^0x/i.test(typed) && !isAddress(typed) && !isName(typed)) throw new Error("This is not a right address: a letter of it is wrong or missing.");
    const dest = isAddress(typed) ? typed : isName(typed) ? await lookUp(typed) : null;
    if (!dest) throw new Error(`kura finds no address for ${typed}.`);
    if (shown && shown.toLowerCase() !== dest.toLowerCase()) { setFound({ name: typed, address: dest }); throw new Error(`${typed} belongs to another address now. Look at it again.`); }
    const { symbol, native, held } = planOf(inHand(), coin()), raw = amount().trim();
    if (!native && !held) throw new Error(tokens() ? `You have no ${symbol} on ${props.place.network}.` : `kura does not know yet what you have on ${props.place.network}, only ${coin()} can be sent.`);
    const decimals = native ? 18 : held!.decimals;
    let units: bigint;
    if (raw.startsWith("$")) units = fromDollars(raw, native ? await priceBySymbol(symbol) : await priceByAddress(props.chainId, held!.token, { now: true }), decimals, symbol);
    else try { units = parseUnits(raw, decimals); } catch { throw new Error(`${raw} is no amount.`); }
    if (units < 0n) throw new Error(`${raw} is no amount.`);
    return native ? { to: dest, data: "0x", value: units.toString() } : { to: held!.token as Address, data: encodeErc20Transfer(dest, units), value: "0" };
  }

  // What became of it: asks for the receipt until there is one.
  async function follow(hash: string): Promise<void> {
    for (let n = 0; n < 60 && !gone && after().hash === hash; n++) {
      const receipt = await rpcCall<{ status?: string; blockNumber?: string }>(props.chainId, "eth_getTransactionReceipt", [hash]);
      if (gone || after().hash !== hash) return;
      if (receipt?.blockNumber) { setAfter({ stage: receipt.status === "0x0" ? "failed" : "through", hash, block: Number(receipt.blockNumber) }); return; }
      await Bun.sleep(n < 10 ? 1000 : 3000);
    }
  }

  const state = (): SendState => ({ on: field(), to: to(), ...inHand(), found: found(), known: known(), error: error() || undefined, ...after() });
  const canvas = createMemo(() => paintSend(props.look, { ...props.place, toast: said() || props.place.toast }, state()));
  const input = (id: SendField, value: () => string, set: (v: string) => void): Input => ({ value: value(), set: (v) => { if (v !== value()) { setError(""); set(v); } }, on: !after().stage && field() === id });
  return <Screen canvas={canvas()} inputs={after().stage ? {} : { to: input("to", to, setTo), amount: input("amount", amount, setAmount), token: input("token", token, (v) => { setChosen(undefined); setToken(v); }) }} />;
}
