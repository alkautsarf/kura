# kura

Terminal-native EVM wallet for the qutebrowser-first workflow. Replaces MetaMask/Rabby with a small Bun daemon, an approval popup in Rex or tmux, and a userscript that injects `window.ethereum` into any web dapp.

```
qutebrowser ──┐                       ┌── TUI
              ├─ shim ──▶ kura daemon ─┤
   Aave/      │   :8421                │── CLI
   Uniswap/   │   (HTTPS, mkcert)      │
   ...        │                       └── popup (Rex window, or tmux display-popup)
              │
              └─ csp-strip proxy :8422 (qb-spawned, intercepts CSP-restricted dapps)
```

## Status

v0.1.0 — usable for daily browsing + signing on a single machine. macOS only. Tested live on Aave (Sepolia + mainnet) and Uniswap (Sepolia + mainnet via CSP-strip proxy). WalletConnect deferred to v0.2.

## Install

```sh
brew install alkautsarf/tap/kura
```

After install, run the wizard:

```sh
kura init
```

It walks 8 steps: per-install secret, daemon autostart (launchd / qutebrowser config / manual), wallet import or generate, keychain entry, qutebrowser shim install, service-key prompts (Alchemy / Tenderly), chain confirmation, sanity check.

## Usage

```sh
kura                  # open the TUI (portfolio + activity + send/receive/etc)
kura daemon           # run the wallet RPC daemon (auto-started by launchd by default)
kura proxy            # standalone CSP-strip HTTPS proxy (also spawned by qb)
kura send 0.01 ETH 0xVitalik
kura balance --chain 1
kura history --chain 11155111 --limit 50
kura connections      # list active dapp sessions
kura audit -n 20      # off-chain event log
kura watch            # live SSE stream of daemon events
kura wallet list      # manage wallets (also: add | use | remove | show | migrate)
kura chain list       # manage chains (also: add <id> <rpc> | remove | show)
kura rpc              # RPC routing: provider + per-chain overrides (also: provider | set | unset)
kura agents           # wallets AI agents use without you, on test networks (also: create | stop | start | log | send | sign)
kura agents money     # and with real money, within a limit you set (also: limit | close | out)
kura skill            # the guide for AI agents, for this version
kura install-shim     # (re)install the qutebrowser userscript
kura reset            # clear a stuck popup pipeline (add --hard to restart the daemon too)
```

`kura wallet add <name>` accepts `--generate`, `--import-key <hex|->`, `--watch-only <0x...>`, `--default`. Without flags it prompts interactively. `kura wallet use <name>` (alias `switch`) sets the default. `kura wallet remove <name> [--purge-key] [-y]` drops the wallet (and optionally its Keychain entry); the next remaining wallet becomes default.

`kura wallet migrate` rotates pre-v0.1.9 wallet entries (created with the old `security` CLI ACL) onto the new LAContext-gated path so future signs pop Touch ID instead of Mac password. Run once after `brew upgrade kura` if you have wallets predating v0.1.9.

## TUI

Cards on the terminal's own ground. In a see-through terminal that draws pictures (the kitty graphics protocol: Ghostty, Kitty, Rex and others) they are tinted glass, elsewhere they are painted. Below 78x24 everything stands in one column. Light or dark follows the background of the terminal.

On the home view: `j`/`k` move · `t` tokens or history · `enter` open · `y` copy address · `s` send · `r` receive (QR) · `h` history · `i` the agents' wallet · `c` connected sites · `w` wallets · `N` networks · `A` all networks · `e` live events · `tab` next network · `shift+tab` next wallet · `n` test networks · `u` unverified tokens · `g` ask again · `?` all keys · `q` quit · `esc` back

A transaction: `c` copies the hash · `o` opens the explorer · `tab` its data.

All networks: `enter` goes into the tokens of one, `esc` comes back out. The total counts real networks only and says what it leaves out.

## Architecture

**Daemon** (`kura daemon`): Bun.serve over HTTPS on `127.0.0.1:8421`, mkcert-issued cert, X-Kura-Key auth, 22 endpoints (`/balance`, `/portfolio`, `/portfolio/all`, `/history`, `/requests`, `/session` (per-origin grant rehydration), `/simulate`, `/decode`, `/risk`, `/rpc` (read-only allowlist proxy for `eth_blockNumber`, `eth_call`, `eth_estimateGas`, etc.), ...). A web page may use only `/requests` (to ask), `/session`, `/rpc` and its own disconnect, each for its own origin; everything else answers kura's own command line and windows. Opens approval popups in [Rex](https://www.superlogical.com/rex/docs) when its app is open, else via `tmux display-popup -E -B` in an attached session; with neither, the request is rejected. Never holds keys in memory; reads from Keychain only when an approve fires.

**CSP-strip proxy** (`kura proxy`, port 8422): tiny TLS-MITM that intercepts only the dapps that ship a restrictive `<meta http-equiv="Content-Security-Policy">` (Uniswap, OpenSea). Per-host certs signed by your mkcert root CA. Auto-spawned by qutebrowser's `config.py` on startup, dies cleanly with the browser. Daemon-independent — killing the wallet daemon does not break browsing.

**TUI** (`kura`): opentui+solid renderer, multi-screen router. Subscribes to daemon SSE so events appear without polling.

**Popup** (spawned by daemon): also opentui+solid. Spawns immediately; preprocess (Tenderly + GoPlus + risk + semantic decode) runs in the background and the popup polls `/requests/:id` to refresh as enrichment arrives. It asks one question ("Swap ETH for USDC?") and says what leaves and what arrives (tokens and NFTs from the transfer logs of the Tenderly simulation, the coin from its balance diff), who gets it with the whole address, who asks, which wallet signs, the network, the fee and what the checks found. `a` approves, `r` or `esc` rejects, `tab` shows the raw data. `a` counts only when the checks are through and everything was on the screen once (`j` reads on), and no key decides in the first moment or right after another one. A dangerous one needs `YES`, typed. The popup closes by itself when its request is taken back: by a reject, `kura reset`, or a caller that went away (a closed tab), which counts until the moment of signing. Steals focus to your terminal app on spawn (osascript + macOS notification).

**Qutebrowser shim** (`~/.qutebrowser/greasemonkey/kura.user.js`): announces kura via EIP-6963, masquerades as MetaMask, routes JSON-RPC through `GM.xmlHttpRequest` to the daemon. Per-install secret in `X-Kura-Key`. Authorization is per-origin and lives in the daemon (`~/.kura/state.json`), not the page: an approved connect pins the wallet and chain for that origin, and the provider rehydrates from `GET /session` on load so `eth_accounts` survives a reload without re-prompting (wagmi's reconnect needs a non-empty `eth_accounts`). Revoke from the connected sites in the TUI (`c`) or the dapp's own disconnect (`wallet_revokePermissions`). Signing always uses the wallet the origin was granted, even if the global `default_wallet` changes afterwards. Regenerate with `kura install-shim` after upgrading — the daemon does not rewrite the userscript.

**Keys**: stored in macOS Keychain at `xyz.<wallet>.kura`. The Swift `kura-signer` binary gates every read through `LAContext.evaluatePolicy(.deviceOwnerAuthentication)`, so each signature pops a Touch ID prompt with a meaningful reason ("kura: Approve 0.5 USDC to Permit2 on Base (main)", "kura: Swap via Uniswap V4 Universal Router on Base (main)", "kura: Permit2: let Uniswap V4 Universal Router spend unlimited USDC (main)"). Description is computed by the semantic tx decoder (`src/core/decode-tx.ts`) before signing. Mac password is the automatic fallback when biometry is hardware-disabled. Brew installs `kura-signer` alongside `kura` (since v0.1.10) so this works out of the box. For dev (`bun run dev`), build the Swift signer once: `cd swift && swift build -c release`. Without it, the runtime falls back to plain `security` CLI with Mac password on every read.

## Chains

Mainnet (tier 1, full risk + sim): Ethereum, Base, Arbitrum, BSC, Monad.
Testnet (tier 2, minimal risk engine): Sepolia, Monad Testnet.

Toggle mainnet/testnet with `n` in the TUI. Add any other EVM chain via the TUI Networks view (`Shift+N` → `a`) or the CLI: `kura chain add <id> <rpc>`. The RPC is validated by calling `eth_chainId`; metadata (name, symbol, explorer, testnet flag) is prompted, then the entry is written to `~/.kura/chains.toml` and reloaded across daemon, TUI, CLI, and popup. With `--yes`, or without a terminal, nothing is asked (`--name`, `--symbol` and `--testnet` set what matters). Hot chains default to RPC-only capabilities (no HyperSync archive, no Tenderly simulation, no GoPlus risk); native sends and the audit-log activity fallback work out of the box, but inbound transfers and predicted-balance diffs require those services per chain.

## Configuration

`~/.kura/config.toml`:

```toml
default_wallet = "main"
default_chain = 1
safe_threshold_usd = 100      # txs above this get the [REVIEW] risk badge
daemon_port = 8421
daemon_host = "127.0.0.1"
proxy_enabled = true          # spawn the CSP-strip proxy alongside the daemon
proxy_port = 8422
proxy_domains = ["app.uniswap.org", "*.uniswap.org", "opensea.io", "*.opensea.io"]
tenderly_account = "your-account"
tenderly_project = "your-project"
network_mode = "mainnet"      # "mainnet" or "testnet" — drives TUI tab cycle
```

API keys live in macOS Keychain (set during `kura init`):
- `dev.rpc.ankr / rpc-url`: which tokens a wallet has, their prices and the history (Ankr URL; the key is read from it). Also the second RPC where a network has only one public address
- `dev.api.alchemy / api-key`: the same from Alchemy, when there is no Ankr key
- `dev.api.envio / hypersync-token`: optional. A HyperSync token is asked for the history when neither of the two above has it. Free ones expire after 14 days.
- `dev.api.tenderly / access-key` — simulation

The history comes from the first of these that answers: Ankr (Ethereum, Base, Arbitrum, BSC, Sepolia), Alchemy, HyperSync. When none does, `kura history` and the TUI show what kura itself sent on that chain and say that the rest is missing. With only an Ankr key that is the case on Monad and on chains you add yourself. A source that refuses its key is left alone for an hour; `kura history --fresh` or `g` in the TUI asks it again.

### RPC routing (`~/.kura/rpc.toml`)

Sending, gas, balances, contract reads and what a page asks through kura go to the free public addresses of each network, so none of it needs a key or credit:

| Network | asked first | then |
|---|---|---|
| Ethereum, Sepolia | PublicNode | Ankr, with your key |
| Base | Coinbase | PublicNode |
| Arbitrum | Offchain Labs | PublicNode |
| BSC | BNB Chain | PublicNode |
| Monad, Monad Testnet | Monad Foundation | Ankr, without a key |

Who answers sees your address and your IP address. `kura rpc` and the networks view (`Shift+N`) name them, and you can put your own node in their place.

A transaction takes its number, its fees and the balance from the one address that sends it: the first that is on the right network and up to date. If that one falls silent, the same signed transaction goes to the next.

The Ankr index is asked which tokens there are every half hour while you look and after something changed; the amounts are read from the token contracts. The history is asked for when the wallet changed.

This is decided at runtime, so changing it needs no release or restart. The daemon re-reads the file when it changes.

```toml
provider = "auto"   # auto = as above | public = never with a key | ankr | alchemy

[overrides]
"8453" = "https://rpc.ankr.com/base/${ANKR}"        # ${ANKR} / ${ALCHEMY} expand to keychain keys
"1"    = "keychain:dev.rpc.quicknode:rpc-url"        # or a whole URL stored in the keychain
```

```sh
kura rpc                                  # show who answers for each chain (keys redacted)
kura rpc provider ankr
kura rpc set 1 https://my-node.example/abc
kura rpc unset 1
```

An override that cannot be resolved (missing keychain item, missing key) is an error, never a silent fallback to a public RPC.

## A wallet for agents

`kura skill` prints a guide for agents, always the one of the installed version: which wallet to use, how to send and sign, and what to do after a no. To let an agent know of it, a skill or instruction of one line is enough: "Before using the wallet, run `kura skill` and follow it."

AI agents that build or test an app need a wallet that does not wait for you. `kura agents create` (Touch ID) makes one: a new key of its own, apart from your wallets, that signs without a window.

- **Test networks and local chains only.** The test networks are a fixed list in the code; local chains are the numbers 31337 to 31346. Everything else counts as real and is refused, whatever `chains.toml` or an RPC says.
- **Signatures too.** Typed data has to name a test network and a contract that exists there, and a bare hash is refused.
- **You keep the switch.** `kura agents stop` ends it at once and puts the key behind Touch ID, so only you start it again (`kura agents start`). `kura agents log` shows what each agent did.
- **What an agent sets is signed as it stands:** `nonce`, `maxFeePerGas`, `maxPriorityFeePerGas` and `gasPrice`, so it can replace a transaction that is stuck.

```bash
anvil --chain-id 31337                                     # a copy of a real network needs a number of its own too
kura chain add 31337 http://127.0.0.1:8545 --yes
kura agents send --as my-agent --chain 31337 --to 0x... --data 0x...   # one line of JSON; exit code 1 when refused
kura agents sign --as my-agent --message "hello"
```

Any program that runs as you can use this wallet: keep only test coins in it.

Over HTTP (with the `X-Kura-Key` header): `GET /agents` says what there is, `POST /agents/requests` takes `{ agent, kind, chainId, source, payload }`. A refusal has a `reason` for the program and an `error` for the reader. `/requests` stays for your own wallets, with window and Touch ID; an optional `agent` there is shown in the window.

### Real money, within a limit

Agents can also pay, trade and sign on Base without asking you, up to an amount you set. They use one more wallet for that, with a key of its own, apart from the one for test networks and from all of yours. It is off until you turn it on, and off again after every update of kura.

```sh
kura agents create                 # the wallet for test networks comes first (Touch ID)
kura agents money create           # the one for real money (Touch ID). It prints an address
                                   # send ETH for the fees and USDC to that address, on Base
kura agents limit 25/day           # says all of what that allows, then asks for Touch ID
kura agents money                  # what is in it, what agents signed for, what is still open
kura agents limit off              # off at once
```

**Several wallets.** `kura agents money create trading` (Touch ID) makes one more, with a key, an address, a limit and a count of its own, so each job can have its own budget. `--wallet trading` then says which one is meant, for `money`, `limit`, `close`, `out`, `send` and `sign`; without it, it is the first one, called `default`. No wallet ever takes the place of another: a name that is not there is a no. The limits add up, and kura says so before Touch ID. `kura agents stop` and `kura agents limit off --all` hold for all of them. The names keep budgets apart, they keep no agent out: any agent can use each wallet within its limit. There can be eight, and none can be taken away again, only emptied with `out`.

**The limit.** `25/day` holds in any 24 hours, `100 total` in all, `25/day 100 total` is both, `none` is no limit. `--for 1h` ends it by itself, after 365 days at the latest. A total goes on from what went before, also under a higher one and after it was off; `--anew` starts it again. Each command states the whole rule. What allows more needs your finger; lowering, `limit off` and `kura agents stop` do not. Each wallet has one limit, for all agents and sites together. Agents can read it and can ask for a higher one, and only your finger grants that.

**What counts.** What can leave the wallet is counted in dollars before the signature that makes it possible:

- A payment or a trade counts in full with the most its fee can be, whatever comes back. $10 into a protocol and out again is $10 and the fees.
- An approval or a permit counts when it is given and holds its part of the limit until it is used, taken back or replaced by another approval for the same contract. `kura agents close` takes back all that are open, also those at Permit2; they are free again 24 hours later. What a permit held that nobody used is free 24 hours after its end.
- So "signed for" can be more than what is really gone. `kura agents money` shows both, as far as kura sees it.
- kura asks two addresses of the network, and gives something back only when both say that it is used up. While one does not answer, approvals stay counted, and `money` and `close` name it.
- What is free again goes by the time of the network and by the clock of this Mac. When they are minutes apart, nothing is signed.

**What agents get a no for,** also without a limit: unlimited approvals, signatures that hold longer than an hour, orders, NFTs that leave, and what kura cannot read. Under a limit also a trade that gives back less than 85 percent. Each no says why and, where there is one, the way that works.

**What the limit does not cover:**

- It holds exactly for ETH, WETH and USDC, so put only those in. What agents buy with them (other tokens, deposits in a protocol) is counted when they buy it, and can still be lost later on top of the limit. With $25 a day, that can be $125 after five days.
- A token no source has a price for counts $0 when it leaves, and the answer says so. While a source does not answer, the token stays where it is. Some tokens take no approval back, or do not say what they still allow: `close` says so and stops counting it.
- The limit holds for what agents do through kura. An agent that runs commands on this Mac could take the key itself, so never keep more in this wallet than you can lose.
- `limit off` and `stop` end new signatures. What was signed before can still be used: both commands say what that is, and `kura agents close` takes the approvals back. A signature that nobody used yet cannot be taken back; it ends within the hour.

`kura agents out --to NAME` sends all of it back to one of your own wallets (Touch ID), also from the other networks kura comes with if something was sent there by mistake, turns the limit off and names what it could not move. When something should have gone and did not, it says that first. It looks for the coin, the dollars, what agents had, and with an Ankr key for the tokens Ankr knows; where it cannot list them all, it says so.

A transaction that stays on its way holds up the next one for two minutes. After that any new one takes its place, for a higher fee; `close` and `out` do so right away when it is one of an agent. One that no block ever takes keeps its amount until its number is used: by the next transaction, or by `kura agents close`, which sends an empty one for it. 24 hours later the amount is free again.

When the file with the count is lost, nothing is signed any more. `money`, `stop` and `limit off` then say what the log knows to be open, `close` takes that back (Touch ID) without a limit, and with a new limit the first day counts as used up. That is also so when `money create` finds a key without a count.

For programs: `kura agents`, `log`, `money`, `limit`, `close` and `out` take `--json`; the exit code is 1 when the answer is no, when `close` leaves an approval open and when `out` could not send something (`unsent`). In `GET /agents`, `realNetworks` has the rule, what is left, the address of this wallet and the networks it answers for; on all others it is `address`. `wallets` has the same for each wallet there is, with its `name`. In `POST /agents/requests`, `wallet: "money:trading"` asks for that one and no other, also when an address of it is in the request; without `wallet` it is the first one. An answer of `POST /agents/requests` on those has `countedUsd`, `leftUsd` and sometimes a `note`. A no has `leftUsd`, `freeAt` when waiting alone helps, `instead` when there is another way, and `countedUsd` when it was signed and the network did not take it. While the network is slow, `GET /agents` answers with what is written down and says so in `error`.

## qutebrowser integration

`kura init` writes the userscript to `~/.qutebrowser/greasemonkey/kura.user.js` and prints the snippet you should add to `~/.qutebrowser/config.py`:

```python
# kura csp-strip proxy: spawned with qb, dies with qb
_kura_proxy_script = os.path.expanduser("~/Documents/kura/src/index.ts")
_kura_proxy_port = 8422
if os.path.exists(_kura_proxy_script) and os.path.exists(_bun) and not _is_port_alive(_kura_proxy_port):
    subprocess.run(["bash", "-c", "pgrep -f 'bun.*src/index\\.ts proxy' | xargs kill 2>/dev/null"], capture_output=True)
    # ... see install-shim output for the full block
if _is_port_alive(_kura_proxy_port):
    c.content.proxy = f'http://127.0.0.1:{_kura_proxy_port}'
else:
    c.content.proxy = 'system'
```

Plus the Chromium PNA disable in `c.qt.args` (see `install-shim` output) so public-origin dapps can reach `127.0.0.1` at all.

## Development

```sh
git clone https://github.com/alkautsarf/kura
cd kura
bun install
bun run dev           # TUI / wizard
bun run daemon        # daemon mode
bun run typecheck
bun run build         # local single-binary at dist/kura
```

CI builds darwin-arm64 + linux-x64 binaries on every `v*` tag. macOS binaries get the bun --compile signature stripped and re-signed adhoc (bun's signature is rejected by macOS Tahoe's mach-o loader).

## License

MIT — see [LICENSE](LICENSE).

The large figures are drawn from [Ioskeley Mono](https://github.com/ahatem/IoskeleyMono), SIL Open Font License 1.1.
