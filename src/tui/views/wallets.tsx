import { useKeyboard, usePaste, useRenderer } from "@opentui/solid";
import { createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { isAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { fmtAddr } from "../../cli/format.ts";
import { confirm as cliConfirm } from "../../cli/prompt.ts";
import { readAudit } from "../../core/audit-log.ts";
import { getKnownChain } from "../../core/chains.ts";
import { copyToClipboard } from "../../core/clipboard.ts";
import { getConfig, isBiometryMigrated, listWallets, setDefaultWallet } from "../../core/config.ts";
import { errorWords } from "../../core/error-words.ts";
import { requireBiometry } from "../../core/keychain.ts";
import type { Address, WalletProfile } from "../../core/types.ts";
import {
  createGeneratedWallet,
  createImportedWallet,
  createWatchOnlyWallet,
  deleteWallet,
  isValidWalletName,
  removeWalletWithFallback,
  walletPresence,
} from "../../core/wallet.ts";
import { aside, Screen, type Input, type Keys } from "../../look/index.ts";
import { get } from "../api.ts";
import type { ViewProps } from "../frame.tsx";
import type { Form } from "../paint/form.ts";
import { createSaid } from "../said.ts";
import { choiceForm, CHOICES, importForm, nameForm, paintWallets, removeForm, watchForm, type Choice, type Signed, type WalletsState } from "../paint/wallets.ts";

type WalletMode = "list" | "name-add" | "add-choose" | "add-import" | "add-watch" | "confirm-remove";
const KEYS: Record<Exclude<WalletMode, "list">, Keys> = {
  "name-add": [["enter", "Go on"], ["esc", "Back"]],
  "add-choose": [["j k", "Move"], ["enter", "Choose"], ["esc", "Back"]],
  "add-import": [["enter", "Add it"], ["ctrl+u", "Empty it"], ["esc", "Back"]],
  "add-watch": [["enter", "Add it"], ["esc", "Back"]],
  "confirm-remove": [["y", "Remove it"], ["n", "Keep it"]],
};

// Whose key this is, as soon as it is a whole one.
function ownerOf(secret: string): string | null {
  if (!/^(0x)?[0-9a-f]{64}$/i.test(secret)) return null;
  try { return privateKeyToAccount(`0x${secret.replace(/^0x/i, "")}`).address; } catch { return null; }
}

export function WalletView(props: ViewProps & {
  current: WalletProfile;
  onSelect: (w: WalletProfile) => void;
  onListChange: (list: WalletProfile[]) => void;
  onClose: () => void;
}) {
  const renderer = useRenderer();
  const [rows, setRows] = createSignal<WalletProfile[]>([]);
  const [defaultName, setDefaultName] = createSignal<string>("");
  const [selected, setSelected] = createSignal(0);
  const [mode, setMode] = createSignal<WalletMode>("list");
  const [loaded, setLoaded] = createSignal(false);
  // What is said: what is under way, what went wrong, and a short word when it is done.
  const [busy, setBusy] = createSignal("");
  const [error, setError] = createSignal("");
  const [said, say] = createSaid();
  const [purgeOnRemove, setPurgeOnRemove] = createSignal(false);

  // pendingName carries the validated wallet name through the multi-step add flow
  // (name-add -> add-choose -> add-import|add-watch|generate); nameInput is the
  // unvalidated text the user is currently typing.
  const [pendingName, setPendingName] = createSignal("");
  const [taken, setTaken] = createSignal(false);
  const [nameInput, setNameInput] = createSignal("");
  const [addChoice, setAddChoice] = createSignal<Choice>("generate");
  // Kept here and nowhere else: it never gets to a painter or an input.
  const [secretInput, setSecretInput] = createSignal("");
  onCleanup(() => setSecretInput(""));
  const [addrInput, setAddrInput] = createSignal("");

  // What stands beside a wallet: who can ask for it, and what it signed.
  const [migrated, setMigrated] = createSignal(true);
  const [sites, setSites] = createSignal<Record<string, number>>();
  const [signed, setSigned] = createSignal<Record<string, Signed[]>>({});
  onMount(() => {
    void isBiometryMigrated().then(setMigrated, () => {});
    void get<{ sessions: Record<string, { walletName: string }> }>("/connections").then(({ sessions }) => {
      const count: Record<string, number> = {};
      for (const { walletName } of Object.values(sessions)) count[walletName] = (count[walletName] ?? 0) + 1;
      setSites(count);
    }, () => {});
    void readAudit().then((all) => {
      const by: Record<string, Signed[]> = {};
      for (const { type, ts, payload: e } of all) {
        if (type !== "tx_signed" && type !== "message_signed") continue;
        const what = type === "tx_signed" ? (e.to ? `A transaction to ${fmtAddr(String(e.recipient ?? e.to))}` : "A new contract") : e.kind === "personal_sign" ? "A message" : "Typed data";
        (by[String(e.walletName)] ??= []).unshift({ ts: Date.parse(ts), what, where: e.chainId ? getKnownChain(Number(e.chainId))?.name ?? `network ${e.chainId}` : "" });
      }
      setSigned(by);
    }, () => {});
  });

  async function reload(): Promise<WalletProfile[]> {
    const [list, cfg] = await Promise.all([listWallets(), getConfig()]);
    setRows(list);
    setDefaultName(cfg.defaultWallet);
    setLoaded(true);
    props.onListChange(list);
    return list;
  }

  onMount(() => {
    void reload().then((list) => {
      const idx = list.findIndex((w) => w.name === props.current.name);
      setSelected(idx >= 0 ? idx : 0);
    });
  });

  async function handleSelectDefault(): Promise<void> {
    const w = rows()[selected()];
    if (!w) return;
    if (w.name === defaultName()) return;
    setBusy("Changing to it");
    try {
      await setDefaultWallet(w.name);
      setDefaultName(w.name);
      props.onSelect(w);
      say(`${w.name} is in use now`);
    } catch (err) {
      setError(errorWords(err));
    } finally {
      setBusy("");
    }
  }

  async function startRemove(purge: boolean): Promise<void> {
    if (rows().length <= 1) {
      setError("This is the last wallet. Add another one first.");
      return;
    }
    setError("");
    setPurgeOnRemove(purge);
    setMode("confirm-remove");
  }

  async function performRemove(): Promise<void> {
    const w = rows()[selected()];
    if (!w) return;
    setBusy(purgeOnRemove() ? "Waiting for Touch ID" : "Removing it");
    try {
      const result = await removeWalletWithFallback(w.name, { purgeKey: purgeOnRemove() });
      const updated = await reload();
      if (result.wasDefault && result.newDefault) {
        const next = updated.find((x) => x.name === result.newDefault);
        if (next) props.onSelect(next);
      }
      setSelected((s) => Math.max(0, Math.min(updated.length - 1, s)));
      say(`removed ${w.name}`);
    } catch (err) {
      setError(errorWords(err));
    } finally {
      setBusy("");
      setMode("list");
    }
  }

  async function startAdd(): Promise<void> {
    setError("");
    setPendingName("");
    setNameInput("");
    setMode("name-add");
  }

  async function commitName(): Promise<void> {
    const name = nameInput().trim();
    if (!name) {
      setError("It needs a name.");
      return;
    }
    if (!isValidWalletName(name)) {
      setError("A name has only letters, digits, _ and -.");
      return;
    }
    const presence = await walletPresence(name);
    if (presence.inState) {
      setError(`There is a wallet ${name} already.`);
      return;
    }
    setTaken(presence.inKeychain);
    setPendingName(name);
    setError("");
    setAddChoice("generate");
    setMode("add-choose");
  }

  async function pickAddChoice(): Promise<void> {
    const choice = addChoice();
    if (choice === "generate") {
      await runGenerate();
    } else if (choice === "import") {
      setSecretInput("");
      setMode("add-import");
    } else {
      setAddrInput("");
      setMode("add-watch");
    }
  }

  async function runGenerate(): Promise<void> {
    const name = pendingName();
    setBusy("Waiting for Touch ID");
    let createdName: string | null = null;
    try {
      // Gate the export-to-screen first so an attacker can't trigger this flow
      // headlessly (e.g., via MCP) and have the key dumped to scrollback.
      const okBio = await requireBiometry(`kura: reveal new private key for ${name}`);
      if (!okBio) {
        say("not made");
        setMode("list");
        return;
      }
      setBusy("Making the key");
      const result = await createGeneratedWallet(name);
      createdName = result.profile.name;
      await aside(renderer, async () => {
        let ok = false;
        process.stdout.write("\n");
        process.stdout.write(`IMPORTANT  new wallet generated. address: ${result.profile.address}\n`);
        process.stdout.write(`IMPORTANT  private key WILL be stored in macOS Keychain only.\n`);
        process.stdout.write(`IMPORTANT  Keychain is NOT a backup. Write down the key NOW:\n`);
        process.stdout.write(`  ${result.privateKey}\n\n`);
        try {
          ok = await cliConfirm("backed up?", false);
        } finally {
          // Erase exactly the 7 lines we wrote (leading \n, 3 IMPORTANT lines,
          // key line, blank, "backed up? (y/N) y") so they don't reappear in the
          // main screen buffer when the user later quits and alt-screen exits.
          // \x1b[7F = cursor previous line 7 times; \x1b[J = erase to end of screen.
          // Before anything that can fail.
          process.stdout.write("\x1b[7F\x1b[J");
        }
        if (!ok) {
          await deleteWallet(name, { purgeKey: true });
          createdName = null;
        }
        process.stdout.write(createdName ? `kura: saved ${name}\n` : `kura: generation aborted\n`);
      });
      const list = await reload();
      const idx = createdName ? list.findIndex((w) => w.name === createdName) : -1;
      if (idx >= 0) setSelected(idx);
      say(createdName ? `added ${createdName}` : "not made");
    } catch (err) {
      setError(errorWords(err));
    } finally {
      setBusy("");
      setMode("list");
    }
  }

  async function commitCreate(label: string, create: () => Promise<unknown>): Promise<void> {
    const name = pendingName();
    setError("");
    setBusy(label);
    try {
      await create();
      const list = await reload();
      const idx = list.findIndex((w) => w.name === name);
      if (idx >= 0) setSelected(idx);
      setSecretInput("");
      say(`added ${name}`);
      setMode("list");
    } catch (err) {
      setError(errorWords(err));
    } finally {
      setBusy("");
    }
  }

  async function commitImport(): Promise<void> {
    const raw = secretInput();
    if (!ownerOf(raw)) {
      setError("This is no private key: one has 64 signs, 0 to 9 and a to f, and maybe 0x before them.");
      return;
    }
    await commitCreate("Putting it into the Keychain", () => createImportedWallet(pendingName(), raw));
  }

  async function commitWatch(): Promise<void> {
    const raw = addrInput().trim();
    if (!isAddress(raw)) {
      setError("This is not a right address: a letter of it is wrong or missing.");
      return;
    }
    await commitCreate("Adding it", () => createWatchOnlyWallet(pendingName(), raw as Address));
  }

  const leaveImport = () => { setSecretInput(""); setError(""); setMode("add-choose"); };
  const typeSecret = (s: string) => { setError(""); setSecretInput((v) => (v + s.replace(/\s/g, "")).slice(0, 200)); };
  usePaste((e) => { if (mode() === "add-import" && !busy()) typeSecret(new TextDecoder().decode(e.bytes)); });

  useKeyboard((key) => {
    if (busy()) return;
    const m = mode();
    if (m === "list") {
      if (key.name === "escape") {
        props.onClose();
        return;
      }
      const list = rows();
      if (list.length === 0) { if (key.name === "a") void startAdd(); return; }
      if (key.name === "j" || key.name === "down") {
        setError("");
        setSelected((s) => Math.min(list.length - 1, s + 1));
      } else if (key.name === "k" || key.name === "up") {
        setError("");
        setSelected((s) => Math.max(0, s - 1));
      } else if (key.name === "y") {
        void copyToClipboard(list[selected()]!.address).then((ok) => say(ok ? `copied ${fmtAddr(list[selected()]?.address)}` : "copy failed"));
      } else if (key.name === "return") {
        void handleSelectDefault();
      } else if (key.name === "a") {
        void startAdd();
      } else if (key.name === "d" && !key.shift) {
        void startRemove(false);
      } else if (key.name === "d" && key.shift) {
        void startRemove(true);
      }
      return;
    }
    if (m === "name-add") {
      if (key.name === "return") void commitName();
      else if (key.name === "escape") {
        setMode("list");
        setError("");
      }
      return;
    }
    if (m === "add-choose") {
      const cur = CHOICES.findIndex((c) => c.value === addChoice());
      if (key.name === "j" || key.name === "down") {
        setAddChoice(CHOICES[Math.min(CHOICES.length - 1, cur + 1)]!.value);
      } else if (key.name === "k" || key.name === "up") {
        setAddChoice(CHOICES[Math.max(0, cur - 1)]!.value);
      } else if (key.name === "return") void pickAddChoice();
      else if (key.name === "escape") setMode("list");
      return;
    }
    if (m === "add-import") {
      if (key.name === "return") void commitImport();
      else if (key.name === "escape") leaveImport();
      else if (key.name === "backspace") { setError(""); setSecretInput((v) => v.slice(0, -1)); }
      else if (key.ctrl && key.name === "u") setSecretInput("");
      else if (!key.ctrl && !key.meta && /^[\x21-\x7e]+$/.test(key.sequence)) typeSecret(key.sequence);
      return;
    }
    if (m === "add-watch") {
      if (key.name === "return") void commitWatch();
      else if (key.name === "escape") { setError(""); setMode("add-choose"); }
      return;
    }
    if (m === "confirm-remove") {
      if (key.name === "y") void performRemove();
      else if (key.name === "n" || key.name === "escape") {
        setMode("list");
        setError("");
      }
      return;
    }
  });

  const form = (): Form | undefined => {
    const told = { error: error() || undefined, busy: busy() || undefined }, name = pendingName();
    switch (mode()) {
      case "name-add": return nameForm(nameInput(), told);
      case "add-choose": return choiceForm(name, addChoice(), told, taken());
      case "add-import": return importForm(name, secretInput().length, ownerOf(secretInput()), told);
      case "add-watch": return watchForm(name, addrInput(), told);
      case "confirm-remove": { const w = rows()[selected()]; return w && removeForm(w, purgeOnRemove(), told); }
    }
  };
  const state = (): WalletsState => {
    const m = mode();
    return { list: rows(), loaded: loaded(), on: selected(), used: defaultName(), migrated: migrated(), sites: sites(), signed: signed(), form: form(), ...(m === "list" ? { error: error() || undefined } : { keys: KEYS[m] }) };
  };
  const canvas = createMemo(() => paintWallets(props.look, { ...props.place, toast: said() || props.place.toast }, state()));
  const inputs = (): Record<string, Input> => ({
    name: { value: nameInput(), set: (v) => { if (v !== nameInput()) setError(""); setNameInput(v); }, on: mode() === "name-add" && !busy() },
    address: { value: addrInput(), set: (v) => { if (v !== addrInput()) setError(""); setAddrInput(v); }, on: mode() === "add-watch" && !busy() },
  });
  return <Screen canvas={canvas()} inputs={inputs()} />;
}
