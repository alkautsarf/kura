import { statSync } from "node:fs";
import { useKeyboard, useRenderer } from "@opentui/solid";
import { batch, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { fmtAddr } from "../../cli/format.ts";
import { agentsWallet, finishStop, readAgentsLog, stopAgents, type AgentsWallet } from "../../core/agents.ts";
import { getKnownChain } from "../../core/chains.ts";
import { copyToClipboard } from "../../core/clipboard.ts";
import { listWallets } from "../../core/config.ts";
import { errorWords, tooOld } from "../../core/error-words.ts";
import { MONEY } from "../../core/money/networks.ts";
import { EVERY, FIRST, itemPath, nameIn, purse } from "../../core/money/purse.ts";
import type { MoneyStatus } from "../../core/money/types.ts";
import { PATH_AGENTS, PATH_AGENTS_LOG } from "../../core/paths.ts";
import { withTimeout } from "../../core/promise.ts";
import { cards, Screen, type Input } from "../../look/index.ts";
import { get, post } from "../api.ts";
import type { ViewProps } from "../frame.tsx";
import { openUrl } from "../open-url.ts";
import { paintAgents, STOP, stopForm, type Coins, type Work } from "../paint/agents.ts";
import type { Form } from "../paint/form.ts";
import { type Changed, closable, closeForm, counts, doneForm, fieldsOf, FINGER, FORM_KEYS, kindForm, KINDS, limitForm, type LimitField, makeForm, type Mine, outForm, raises, ruleOf, typedFrom, type Typed, yours } from "../paint/money.ts";
import { amount } from "../paint/says.ts";
import { createSaid } from "../said.ts";

const BEHIND = "Its key is not behind Touch ID yet";
type Entry = Work & { chainId?: number };
// The networks a limit can hold on. There is one by now, so nobody is asked.
const ON = Object.keys(MONEY).map(Number);
const SETTING = "Setting it", SENDING = "Sending it. This can take some minutes. esc stops after the one that is on its way.";
type Step = "stop" | "make" | "kind" | "limit" | "close" | "out" | "done";

// No answer came. What it was asked for can have been done all the same.
const noAnswer = (err: unknown): string => ((err as { code?: string }).code === "ConnectionRefused"
  ? "kura's daemon does not answer, so nothing was done."
  : `${/^\d{3}: /.test(errorWords(err)) ? "kura's daemon could not do this" : "The connection to kura's daemon broke before it answered"}: ${errorWords(err)}`);

export function AgentsView(props: ViewProps & { onClose: () => void }) {
  const [wallet, setWallet] = createSignal<AgentsWallet | null>(null);
  const [loaded, setLoaded] = createSignal(false);
  const [broken, setBroken] = createSignal<string>();
  const [coins, setCoins] = createSignal<Coins[] | null>(null);
  const [coinsWhy, setCoinsWhy] = createSignal<string>();
  const [work, setWork] = createSignal<Entry[]>([]);
  const [selected, setSelected] = createSignal(0);
  const [atTop, setAtTop] = createSignal(true);
  const [step, setStep] = createSignal<Step>();
  const [busy, setBusy] = createSignal("");
  const [error, setError] = createSignal("");
  const [said, say] = createSaid();
  let gone = false;

  async function readWallet(): Promise<void> {
    const before = wallet()?.address;
    try {
      const now = await agentsWallet();
      setWallet(now);
      setBroken(undefined);
      if (now && now.address !== before) void askCoins();
    } catch (err) {
      setWallet(null);
      setBroken((err as Error).message);
    }
    setLoaded(true);
  }
  async function readWork(): Promise<void> {
    const all = await readAgentsLog().catch(() => []), here = work()[selected()]?.ts, before = work().length;
    const next = all.filter((e) => Number.isFinite(Date.parse(e.ts))).reverse().map((e): Entry => ({
      ts: Date.parse(e.ts), money: nameIn(e.wallet) !== undefined, purse: nameIn(e.wallet), usd: e.usd, gone: e.gone, fee: e.fee, into: e.into, until: e.until, agent: String(e.agent), what: String(e.what), site: e.site, did: e.did, hash: e.txHash, why: e.reason, nonce: e.nonce, chainId: e.chainId,
      network: e.chainId ? getKnownChain(e.chainId)?.name ?? `network ${e.chainId}` : undefined,
    }));
    setWork(next);
    // He stays on the entry he is reading; at the top he sees what is new.
    if (selected() && before && here) setSelected(Math.max(0, Math.min(next.length - 1, selected() + next.length - before)));
  }

  // What it has on every test network, each as soon as it answers.
  let round = 0;
  async function askCoins(): Promise<void> {
    const own = ++round, address = wallet()?.address, current = () => !gone && own === round;
    if (!address) return;
    try {
      const { networks } = await get<{ networks: { id: number; name: string }[] }>("/agents");
      if (!current()) return;
      setCoinsWhy(undefined);
      setCoins(networks.map(({ name }) => ({ name })));
      await Promise.all(networks.map(async ({ id, name }, n) => {
        const got = await withTimeout(get<{ balance: string }>(`/balance?chain=${id}&address=${address}`), 5_000).then(({ balance }): Coins => {
          const raw = BigInt(balance);
          return { name, amount: `${amount(raw, 18)} ${getKnownChain(id)?.symbol ?? "ETH"}`, some: raw > 0n };
        }, (): Coins => ({ name, silent: true }));
        if (current()) setCoins((all) => all && all.map((c, k) => (k === n ? got : c)));
      }));
    } catch (err) {
      if (current()) { setCoins(null); setCoinsWhy(`kura's daemon does not answer: ${errorWords(err)}`); }
    }
  }

  // --- the real money, which only the daemon touches ---

  const [money, setMoney] = createSignal<MoneyStatus>();
  // The one on the screen, which is also the one that everything he does here is for.
  const which = () => money()?.name || FIRST, pathOf = (name: string) => (name === FIRST ? "/agents/money" : `/agents/money/${name}`), asked = (name: string) => get<MoneyStatus>(pathOf(name));
  const [moneyWhy, setMoneyWhy] = createSignal<string>();
  const [moneyError, setMoneyError] = createSignal("");
  const [turningOff, setTurningOff] = createSignal(false);
  let reading = false, again = false;
  async function askMoney(): Promise<void> {
    if (reading) { again = true; return; }
    reading = true;
    const before = changes, name = which();
    try {
      let now = await asked(name);
      const was = money();
      // The one he sees stays, also while nobody can read it. Only where none was
      // there yet the next one is shown, and never under a form.
      if (!now.exists && now.error && was?.exists) now = { ...was, error: now.error };
      else if (!now.exists && !step()) for (const other of now.names ?? []) {
        if (other === name) continue;
        const it = await asked(other);
        if (it.exists && !step()) { now = it; break; }
      }
      // What a change answered meanwhile is newer, and he can be at another one by now.
      if (!gone && before === changes && name === which()) { setMoney(now); setMoneyWhy(undefined); }
    } catch (err) {
      if (!gone && !money()) setMoneyWhy(tooOld(err) ?? `kura's daemon says nothing about real money: ${errorWords(err)}`);
      else if (!gone) setMoney((m) => m && { ...m, error: `kura's daemon does not answer, so this is from before: ${errorWords(err)}` });
    }
    reading = false;
    if (again && !gone) { again = false; void askMoney(); }
  }

  // The next one takes the place of this one as soon as it is known, and not before:
  // until then his keys are for the one he sees.
  let turning = false;
  async function turn(): Promise<void> {
    const now = money(), names = now?.names ?? [], at = names.indexOf(which());
    if (turning || turningOff() || names.length < 2) return;
    turning = true;
    try {
      for (const name of [...names.slice(at + 1), ...names.slice(0, at)]) {
        const next = await asked(name);
        if (gone || step() || turningOff() || which() !== now!.name) break;
        if (next.exists) { changes++; batch(() => { setMoney(next); setMoneyError(""); }); break; }
        say(`the wallet ${name} does not answer`);
      }
    } catch (err) {
      if (!gone) say(`kura's daemon does not answer: ${errorWords(err)}`);
    }
    turning = false;
  }

  // One change at a time. A question that is dropped closes its Touch ID.
  let changes = 0, caller: AbortController | undefined;
  async function change(body: object, words: string): Promise<Changed | undefined> {
    const own = caller = new AbortController(), name = which();
    // A form is for the wallet it was opened with.
    if (name !== formOf) { setError("another wallet is on the screen by now: go back and start again"); return undefined; }
    batch(() => { setError(""); setBusy(words); });
    let failed = "", done: Changed | undefined;
    try {
      // Nobody knows how long he takes, or a network.
      const answer = await post<Changed>(pathOf(name), body, { signal: own.signal, timeout: false } as RequestInit);
      changes++;
      if (answer.money && !gone) setMoney(answer.money);
      if (answer.ok || answer.wallets) done = answer;
      else failed = answer.error === "the user said no" ? "You said no, so nothing was done." : yours(answer.error ?? "it was not done");
    } catch (err) {
      failed = noAnswer(err);
    }
    if (gone || own.signal.aborted) return undefined;
    batch(() => { setBusy(""); setError(failed); });
    if (!done?.money) void askMoney();
    return done;
  }
  function cancel(): void {
    const at = step(), words = busy();
    caller?.abort();
    batch(() => { setBusy(""); setError(""); if (at !== "limit") setStep(undefined); });
    say(words === SETTING ? "it is set all the same" : at === "close" || at === "out" ? "cancelled, what was sent already stays sent" : "cancelled");
    void askMoney();
  }

  const [typed, setTyped] = createSignal<Typed>(typedFrom({ rule: "off", on: [] }));
  const [field, setField] = createSignal<LimitField>("daily");
  const [mine, setMine] = createSignal<Mine[]>();
  const [mineAt, setMineAt] = createSignal(0);
  const [done, setDone] = createSignal<Form>();
  let formOf = FIRST;
  const open = (at: Step) => batch(() => { if (!step()) formOf = which(); setError(""); setMoneyError(""); setStep(at); });
  // Where a short word is not enough, it stays on the screen until he has read it.
  const ended = (title: string, short: string, got: Changed) => {
    const long = !!(got.left?.length || got.moved?.length || got.closed?.some((c) => c.unclear));
    batch(() => { setDone(doneForm(title, got)); setStep(long ? "done" : undefined); });
    if (!long) say(short);
  };

  async function make(): Promise<void> {
    if (await change({ do: "create" }, FINGER)) { setStep(undefined); say("made, and still off"); }
  }
  async function setLimit(): Promise<void> {
    const { to, forSeconds, bad, at } = ruleOf(typed(), ON), now = money();
    if (!to || !now) { setError(bad ?? ""); if (at) setField(at); return; }
    const { until, ...rule } = to, got = await change({ do: "limit", ...rule, forSeconds }, raises(now, to) ? FINGER : SETTING);
    if (got) ended("The limit is set", "the limit is set", got);
  }
  async function close(): Promise<void> {
    const now = money(), got = await change({ do: "close" }, now?.lost && now.off ? FINGER : "Taking it back. This can take a minute.");
    if (got) ended("What became of it", got.money?.open.length ? "not everything is taken back" : "nothing is open any more", got);
  }
  async function toOut(): Promise<void> {
    batch(() => { open("out"); setMine(undefined); setMineAt(0); });
    // The daemon says which of his wallets can take it.
    const [got, all] = await Promise.all([change({ do: "out" }, ""), listWallets().catch(() => [])]);
    if (got?.wallets && step() === "out") setMine(got.wallets.flatMap((name) => all.find((w) => w.name === name) ?? []));
  }
  async function out(): Promise<void> {
    const to = mine()?.[mineAt()];
    if (!to) return;
    batch(() => { setOutSince(Date.now()); setWasOn(!!money() && counts(money()!)); });
    const got = await change({ do: "out", to: to.name }, `${FINGER} Then everything is sent, which can take some minutes.`);
    setOutSince(undefined);
    if (got) ended(!got.moved?.length ? "Nothing was sent" : got.unsent?.length ? `Not everything went to ${to.name}` : `It went to ${to.name}`, "there was nothing to send", got);
  }
  // His finger was on it: the limit is off then, and kura signs.
  const [outSince, setOutSince] = createSignal<number>(), [wasOn, setWasOn] = createSignal(false);
  const sending = () => { const since = outSince(), m = money(); return since !== undefined && ((wasOn() && !!m && !counts(m)) || work().some((w) => w.money && w.agent === "kura" && w.ts >= since)); };
  // At once, whatever else goes on: the daemon counts it before it is written down.
  async function off(alone = true): Promise<void> {
    setMoneyError("");
    setTurningOff(true);
    try {
      // With a stop, every one of them.
      const to = (name: string) => post<Changed>(pathOf(name), { do: "limit", rule: "off" });
      // A daemon from before there were names has only the first one.
      const got = await (alone ? to(which()) : to(EVERY).catch((err) => { if (tooOld(err)) return to(FIRST); throw err; }));
      changes++;
      if (gone) return;
      const mine = got.all?.find((it) => it.name === which()) ?? got.money;
      if (mine) setMoney(mine);
      // To turn it off waits for no network, so not all is known yet.
      if (mine?.error) void askMoney();
      if (got.ok) { if (alone) say((mine?.names ?? []).length > 1 ? `the wallet ${mine!.name} is off` : "real money is off"); } else if (alone) setMoneyError(yours(got.error ?? "it could not be turned off"));
    } catch (err) {
      if (!gone && alone) setMoneyError((err as { code?: string }).code === "ConnectionRefused" ? "kura's daemon is not running, so nothing is signed now. The limit is still set: x stops it for good." : `${noAnswer(err)}. x stops it for good.`);
    }
    setTurningOff(false);
  }

  // The files are on this Mac: a look at their age tells when agents did something,
  // or when one was made, stopped, started or limited in a terminal.
  const age = (path: () => string) => { try { return statSync(path()).mtimeMs; } catch { return 0; } };
  let seen: number[] = [];
  const look = () => {
    const now = [age(() => PATH_AGENTS), age(() => PATH_AGENTS_LOG), age(() => itemPath(purse(which())))], first = !seen.length;
    if (now[0] !== seen[0]) void readWallet();
    if (now[1] !== seen[1]) void readWork().then(() => { if (!first && work()[0]?.money) void askMoney(); });
    if (now[0] !== seen[0] || now[2] !== seen[2]) void askMoney();
    seen = now;
  };
  // What is allowed can be used by others, which no file tells: once a minute, while he looks.
  const renderer = useRenderer();
  const stale = () => !!money()?.exists || !!moneyWhy();
  let away = false;
  const left = () => { away = true; }, back = () => { if (away && stale()) void askMoney(); away = false; };
  renderer.on("blur", left);
  renderer.on("focus", back);
  const minute = setInterval(() => { if (!away && stale()) void askMoney(); }, 60_000);
  onMount(() => {
    look();
    // A stop that was cut off half way is brought to its end, as in the command line.
    void agentsWallet().then((w) => (w?.stopped ? finishStop() : undefined)).catch((err) => { if (!gone && !broken()) setError(`${BEHIND}: ${errorWords(err)}. Try again with ${STOP}`); });
  });
  const timer = setInterval(look, 1_500);
  onCleanup(() => { gone = true; caller?.abort(); clearInterval(timer); clearInterval(minute); renderer.off("blur", left); renderer.off("focus", back); });

  async function stop(): Promise<void> {
    setError("");
    setBusy("Stopping them");
    // That it is stopped ends the limit too. The daemon writes it down.
    if (money()?.exists) void off(false);
    try {
      await stopAgents();
      say("the agents are stopped");
    } catch (err) {
      // The switch itself can hold while the key is still where it was.
      const holds = (await agentsWallet().catch(() => null))?.stopped;
      setError(holds ? `They are stopped. ${BEHIND}: ${errorWords(err)}. Try again with ${STOP}` : `They are not stopped: ${errorWords(err)}`);
    }
    await readWallet();
    setBusy("");
    setStep(undefined);
  }

  const chosen = () => work()[selected()];
  const alone = () => atTop() && !!money()?.exists && !cards(props.look);
  const next = <T,>(list: readonly T[], at: number, by: number) => Math.max(0, Math.min(list.length - 1, at + by));
  function answer(key: { name: string; shift: boolean }): void {
    const at = step(), enter = key.name === "return", esc = key.name === "escape", by = key.name === "down" || key.name === "j" ? 1 : key.name === "up" || key.name === "k" ? -1 : 0;
    if (busy()) { if (esc && at !== "stop") cancel(); return; }
    if (at === "stop") { if (key.name === "y") void stop(); else if (key.name === "n" || esc) setStep(undefined); }
    else if (at === "done") { if (enter || esc) setStep(undefined); }
    else if (at === "limit") {
      const all = fieldsOf(typed().kind);
      if (esc) open("kind");
      else if (enter) void setLimit();
      else if (key.name === "tab" || key.name === "down" || key.name === "up") setField(all[(all.indexOf(field()) + (key.name === "up" || key.shift ? all.length - 1 : 1)) % all.length]!);
    } else if (esc) batch(() => { setError(""); setStep(undefined); });
    else if (at === "make" && enter) void make();
    else if (at === "close" && enter) void close();
    else if (at === "out") { if (enter) void out(); else if (by) setMineAt((n) => next(mine() ?? [], n, by)); }
    else if (at === "kind") {
      if (by) { const kind = KINDS[next(KINDS, KINDS.findIndex((k) => k.value === typed().kind), by)]!.value; setTyped((t) => ({ ...t, kind })); }
      else if (enter) batch(() => { open("limit"); setField(fieldsOf(typed().kind)[0]!); });
    }
  }
  useKeyboard((key) => {
    if (step()) { answer(key); return; }
    const m = money()?.exists ? money() : undefined, running = !!wallet() && !wallet()!.stopped;
    const copy = (address: string, what: string) => void copyToClipboard(address).then((ok) => say(ok ? `copied ${what}${fmtAddr(address)}` : "copy failed"));
    if (key.name === "escape") props.onClose();
    else if (key.name === "j" || key.name === "down") { if (alone()) setAtTop(false); else setSelected((n) => next(work(), n, 1)); }
    else if (key.name === "k" || key.name === "up") { if (selected() === 0) setAtTop(true); else setSelected((n) => next(work(), n, -1)); }
    else if (key.name === "g") { void readWallet().then(askCoins); void readWork(); void askMoney(); }
    else if (key.name === "x" && running) open("stop");
    else if (key.name === "m" && running && money() && !m && !money()!.error) open("make");
    else if (key.name === "f" && m && running && counts(m) && !turningOff()) void off();
    else if (key.name === "l" && m) { if (running) batch(() => { setTyped(typedFrom(m.rule)); open("kind"); }); else say("the agents are stopped, let them go on first"); }
    else if (key.name === "c" && m && closable(m)) open("close");
    else if (key.name === "t" && m) void toOut();
    else if (key.name === "w" && m) void turn();
    // The one he looks at first: a transfer to the other one is not what he wants.
    else if (key.name === "y" && !key.shift && m?.address) copy(m.address, "the real one, ");
    else if (key.name === "y" && (key.shift || !m) && wallet()) copy(wallet()!.address, m ? "the test one, " : "");
    else if (key.name === "o") {
      const e = chosen(), explorer = e?.chainId && getKnownChain(e.chainId)?.explorer;
      if (e?.hash && explorer) void openUrl(`${explorer.replace(/\/$/, "")}/tx/${e.hash}`);
      else if (e?.hash) say("this network has no explorer");
    }
  });

  const form = (): Form | undefined => {
    const told = { error: error() || undefined, busy: (busy() && sending() ? SENDING : busy()) || undefined }, m = money();
    switch (step()) {
      case "stop": return stopForm({ busy: told.busy }, m);
      case "make": return makeForm(told);
      case "kind": return kindForm(typed().kind, told);
      case "limit": return m && limitForm(m, typed(), field(), ON, told);
      case "close": return m && closeForm(m, told);
      case "out": return m && outForm(m, mine(), mineAt(), told);
      case "done": return done();
    }
  };
  const keys = () => { const at = step(); return !at || at === "stop" ? undefined : busy() ? FORM_KEYS.busy : at === "limit" && fieldsOf(typed().kind).length === 1 ? FORM_KEYS.limit.slice(1) : FORM_KEYS[at]; };
  const canvas = createMemo(() => paintAgents(props.look, { ...props.place, toast: said() || props.place.toast }, {
    loaded: loaded(), broken: broken(), wallet: wallet(), coins: coins(), coinsWhy: coinsWhy(), work: work(), on: selected(), top: atTop(), error: (!step() && error()) || undefined,
    money: money(), moneyWhy: moneyWhy(), moneyError: moneyError() || undefined, moneyBusy: turningOff() ? "Off from now on. Writing it down." : undefined, form: form(), keys: keys(),
  }));
  const input = (id: LimitField): Input => ({ value: typed()[id], set: (v) => { if (v !== typed()[id]) batch(() => { setError(""); setTyped((t) => ({ ...t, [id]: v })); }); }, on: step() === "limit" && !busy() && field() === id });
  return <Screen canvas={canvas()} inputs={step() === "limit" && !busy() ? Object.fromEntries(fieldsOf(typed().kind).map((id) => [id, input(id)])) : {}} />;
}
