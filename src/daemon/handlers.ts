import pkg from "../../package.json" with { type: "json" };
import type { Address, PendingRequest, RequestKind, SigningWallet, SimulationResult } from "../core/types.ts";
import {
  getConfig,
  listSessions,
  listWallets,
  removeSession,
  upsertSession,
  updateSessionChain,
  getWallet,
} from "../core/config.ts";
import { loadAllChains, getKnownChain, isLocalChain, reloadHotChains } from "../core/chains.ts";
import { agentName, isAgentsAddress } from "../core/agents.ts";
import { lookalikeFinding, namedIn, namedInTyped, sentToBefore, takesBack } from "../core/lookalike.ts";
import { isMoneyAddress } from "../core/money/key.ts";
import { claim, decide, enqueue, enrich, get, list as listPending, reset as resetPending, withdraw, type Decision } from "./requests.ts";
import { clearProviderKeys, hasAnkrAdvanced } from "../core/providers.ts";
import { recentEvents, sseStream, subscribe } from "./events.ts";
import { readAudit, logAudit } from "../core/audit-log.ts";
import { fmtAddr } from "../cli/format.ts";
import { buildPortfolio, buildPortfolioAll } from "../core/portfolio.ts";
import { lastChange } from "../core/holdings.ts";
import { fetchActivity, type History } from "../core/history.ts";
import { forgetRefusals, MOST_ROWS } from "../core/history-sources.ts";
import { decodeCalldata } from "../core/decode.ts";
import { describeTx, describeTypedData, sentAlong, typedDataChainId, typedDataProblem, type SemanticTx } from "../core/decode-tx.ts";
import { simulate } from "../core/sim.ts";
import { fmtCompact } from "../core/format-amount.ts";
import { resolve as resolveName } from "../core/resolve.ts";
import { tokenSecurity, addressSecurity } from "../core/goplus.ts";
import { errorWords } from "../core/error-words.ts";
import { getClient, LOCAL_PATIENCE } from "../core/rpc.ts";
import { combine } from "../core/risk/engine.ts";
import { assess } from "../core/risk/index.ts";
import { signAndSend, signPersonalMessage, signTypedDataV4, type SignGuard, type Signer } from "../core/signer.ts";

export type JsonHandler = (req: Request, url: URL) => Promise<Response> | Response;

export function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
}

function badRequest(msg: string): Response {
  return json({ error: msg }, { status: 400 });
}

function notFound(): Response {
  return json({ error: "not found" }, { status: 404 });
}

// A grant may only ever be keyed by a real web origin. The shim reads
// `location.origin`, which serializes to the string "null" for every opaque
// origin (sandboxed iframe, data: URL) on every site: approving one such frame
// would otherwise write a sessions["null"] record that every unrelated sandboxed
// frame on the web would then be handed. Anything that isn't a bare http(s)
// scheme://host[:port] is refused.
export function validOrigin(origin: string | undefined | null): string | null {
  if (!origin) return null;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  // new URL("https://x/path").origin drops the path, so compare to reject any
  // input carrying more than the origin itself.
  if (parsed.origin !== origin) return null;
  return parsed.origin;
}

// getKnownChain only sees the hot-chain cache the daemon fills once at boot
// (daemon/index.ts). A chain added afterwards by `kura chain add` (a separate
// process, which reloads only its own cache) is on disk but invisible here, so
// re-read from disk before concluding a chain is unknown.
export async function knownChain(chainId: number): Promise<boolean> {
  if (getKnownChain(chainId)) return true;
  await reloadHotChains().catch(() => {});
  return !!getKnownChain(chainId);
}

export const handleHealth: JsonHandler = async () => {
  return json({ ok: true, version: pkg.version, features: ["agent_name", "agents_wallet"], ts: Date.now() });
};

export const handleChains: JsonHandler = async (_req, url) => {
  const all = await loadAllChains();
  const mode = url.searchParams.get("mode");
  let chains = all;
  if (mode === "mainnet") chains = all.filter((c) => !c.testnet);
  else if (mode === "testnet") chains = all.filter((c) => !!c.testnet);
  return json({ chains });
};

export const handleWallets: JsonHandler = async () => {
  const wallets = await listWallets();
  const cfg = await getConfig();
  return json({ wallets, defaultWallet: cfg.defaultWallet });
};

export const handleEvents: JsonHandler = (_req, url) => {
  if (url.searchParams.get("stream") === "1") {
    return sseStream();
  }
  const limit = Number(url.searchParams.get("limit") ?? "50");
  return json({ events: recentEvents(Number.isFinite(limit) ? limit : 50) });
};

export const handleConnections: JsonHandler = async () => {
  const sessions = await listSessions();
  return json({ sessions });
};

export const handleConnectionsRevoke: JsonHandler = async (req) => {
  if (req.method !== "DELETE") return badRequest("DELETE only");
  const url = new URL(req.url);
  const origin = url.searchParams.get("origin");
  if (!origin) return badRequest("origin required");
  await removeSession(origin);
  await withdrawMoved();
  // `source` is the key readAudit and `kura audit --source` filter on, so it has
  // to match the shim:<origin> form that request_resolved uses, or the
  // grant-lifecycle records drop out of exactly the query that looks for them.
  void logAudit("dapp_revoked", {
    origin,
    source: `shim:${origin}`,
    via: url.searchParams.get("via") === "dapp" ? "dapp" : "tui",
  }).catch(() => {});
  return json({ ok: true });
};

// The shim calls this at first RPC on a page to rehydrate the provider after a
// reload. It never prompts: an empty accounts array is a valid "not authorized
// here" answer. Only eth_requestAccounts / wallet_requestPermissions prompt.
export const handleSessionGet: JsonHandler = async (_req, url) => {
  const raw = url.searchParams.get("origin");
  if (!raw) return badRequest("origin required");
  const origin = validOrigin(raw);
  const empty = { origin: raw, accounts: [] as string[], chainId: null };
  if (!origin) return json(empty);
  const sessions = await listSessions();
  const session = sessions[origin];
  if (!session) return json(empty);
  const wallet = await getWallet(session.walletName);
  // Wallet name no longer resolves. That could be a real deletion or a
  // transient read, and either way the grant is inert because there is nothing
  // to sign with, so report no accounts without destroying the record from
  // inside a GET.
  if (!wallet) return json(empty);
  // The name resolves to a different key than the one the grant was approved
  // for (wallet re-imported). This is definitive, so drop the grant: the user
  // must re-approve against the address the popup will actually show.
  if (wallet.address.toLowerCase() !== session.address.toLowerCase()) {
    await removeSession(origin);
    await withdrawMoved();
    void logAudit("dapp_revoked", {
      origin,
      source: `shim:${origin}`,
      via: "wallet-rotated",
    }).catch(() => {});
    return json(empty);
  }
  // A hot chain can be dropped after a grant; fall back to the shim default
  // rather than handing back a chainId that /rpc would reject.
  const chainId = (await knownChain(session.chainId)) ? session.chainId : null;
  // Only what the provider needs. The wallet's local nickname and connect time
  // are the TUI's business (/connections), and this response body is the one
  // thing here that travels toward a page.
  return json({ origin, accounts: [wallet.address], chainId });
};

// Persist a wallet_switchEthereumChain so the dapp lands on the right chain
// after a reload. Only meaningful for an origin that already has a grant;
// an un-connected origin keeps its switch in shim memory only.
export const handleSessionChain: JsonHandler = async (req) => {
  if (req.method !== "POST") return badRequest("POST only");
  let body: { origin?: string; chainId?: number };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return badRequest("invalid JSON body");
  }
  const origin = validOrigin(body.origin);
  const chainId = Number(body.chainId);
  if (!origin || !Number.isFinite(chainId) || chainId <= 0) {
    return badRequest("origin and chainId required");
  }
  if ((req.headers.get("origin") ?? origin) !== origin) {
    return json({ error: "a page can only ask for its own origin" }, { status: 403 });
  }
  // `known` is reported separately from `persisted` because the shim has to act
  // on them differently: an unknown chain must surface EIP-3085 4902 to the
  // dapp, whereas a known chain with no grant yet is a perfectly good in-page
  // switch that simply has nowhere to be stored.
  if (!(await knownChain(chainId))) {
    return json({ ok: false, known: false, persisted: false, reason: `unknown chain ${chainId}` });
  }
  const persisted = await updateSessionChain(origin, chainId);
  return json({ ok: true, known: true, persisted });
};

export const handleAudit: JsonHandler = async (_req, url) => {
  const limit = Number(url.searchParams.get("limit") ?? "200");
  const since = url.searchParams.get("since");
  const events = await readAudit({
    limit: Number.isFinite(limit) ? limit : 200,
    since: since ? Date.parse(since) : undefined,
  });
  return json({ events });
};

export const handleRequestsList: JsonHandler = async () => {
  return json({
    pending: listPending().map((e) => ({
      request: e.request,
      approved: e.resolved,
      simulation: e.simulation,
      risk: e.risk,
      semantic: e.semantic,
      enriched: e.enriched,
    })),
  });
};

export const handleRequestGet: JsonHandler = async (_req, url) => {
  const id = url.pathname.split("/").pop()!;
  const entry = get(id);
  if (!entry) return notFound();
  return json({
    request: entry.request,
    approved: entry.resolved,
    simulation: entry.simulation,
    risk: entry.risk,
    warned: entry.warned,
    semantic: entry.semantic,
    enriched: entry.enriched,
  });
};

export interface IncomingRequest {
  // The agent that asks, by the name it gives itself.
  agent?: unknown;
  kind: RequestKind;
  chainId: number;
  source: string;
  origin?: string;
  payload: {
    from?: Address;
    to?: Address | null;
    data?: `0x${string}`;
    value?: string;
    gas?: string;
    [k: string]: unknown;
  };
}

// Why a request cannot be shown or signed as it is. The same bytes can be
// written in more than one way: from here on there is only one of them.
export function problemWith(body: IncomingRequest): string | undefined {
  if (!body.kind || !body.chainId || !body.source) return "kind, chainId, source required";
  body.payload ??= {};
  const { payload } = body;
  // Only a signature is read from its params.
  if (/sign/i.test(body.kind) && payload.params !== undefined && payload.params !== null && !Array.isArray(payload.params)) return "params is not a list";
  if ((payload.to as unknown) === "") payload.to = null;
  if (payload.to !== undefined && payload.to !== null && !(typeof payload.to === "string" && /^0x[0-9a-f]{40}$/i.test(payload.to))) return "to is not an address";
  // `input` is another name for the same bytes.
  const { input } = payload;
  if (input !== undefined && input !== null) {
    if (payload.data !== undefined && payload.data !== null && String(payload.data).toLowerCase() !== String(input).toLowerCase()) return "data and input differ";
    payload.data = input as `0x${string}`;
  }
  if (body.payload.data !== undefined && body.payload.data !== null) {
    const data = String(body.payload.data).toLowerCase() || "0x";
    if (!/^0x[0-9a-f]*$/.test(data) || data.length % 2) return "data is not hex";
    body.payload.data = data as `0x${string}`;
  }
  return body.kind === "eth_signTypedData_v4" ? typedDataProblem((body.payload.params as unknown[] | undefined)?.[1]) : undefined;
}

// The address a page expects to sign with, where it says so.
export function namedAddress(body: IncomingRequest): string | undefined {
  const params = Array.isArray(body.payload.params) ? body.payload.params : [];
  const named = body.kind === "personal_sign" ? params[1] : body.kind === "eth_signTypedData_v4" ? params[0] : body.payload.from;
  return typeof named === "string" && /^0x[0-9a-f]{40}$/i.test(named) ? named : undefined;
}

// A browser puts the page's origin on every request a page makes, and the page
// can neither change nor drop it. kura's own command line and window send none.
// So a request that carries one speaks for exactly that origin, and a page
// without a name of its own ("null") speaks for none.
function speaksForItself(req: Request, body: IncomingRequest): boolean {
  const page = req.headers.get("origin");
  return page === null || (validOrigin(page) !== null && body.source === `shim:${page}` && (body.origin ?? page) === page);
}

// A wallet named in the payload counts only when kura's own command line or
// window sent it. The payload of a dapp request is the page's own object, and
// which wallet signs is the user's choice, not the page's.
function chosenWallet(body: Pick<IncomingRequest, "source" | "payload">): string | undefined {
  if (!body.source.startsWith("cli:") && !body.source.startsWith("tui:")) return undefined;
  return (body.payload as { walletName?: string }).walletName;
}

// The grant pins the wallet an origin was connected with. Signing has to honour
// that pin rather than the current global default: the user can change the TUI
// default at any moment, while the dapp is still displaying (and building
// calldata for) the address it was handed at connect. Resolving the default here
// would sign from an address the dapp never connected to.
//
// `connect` deliberately does NOT use this: connect is what establishes the pin,
// so it takes the default (or an explicit choice), and wallet_requestPermissions
// is how a user re-points an origin at a different wallet.
//
// Null when the grant is for an address its wallet no longer has.
async function walletForSigning(request: PendingRequest): Promise<SigningWallet | null> {
  const body = request as PendingRequest & Pick<IncomingRequest, "payload">;
  const explicit = chosenWallet(body);
  const origin = explicit ? null : validOrigin((body.payload.origin as string | undefined) ?? sourceToOrigin(body.source));
  const session = origin ? (await listSessions())[origin] : undefined;
  const name = explicit ?? session?.walletName ?? (await getConfig()).defaultWallet;
  const address = (await getWallet(name))?.address;
  if (session && session.address.toLowerCase() !== address?.toLowerCase()) return null;
  return { name, address, granted: !!session };
}

const WALLET_CHANGED = "the wallet of this site changed, ask again";

// A request belongs to the wallet it arrived for: that is the one the popup
// names and whose balances it predicts. When the grant or the default has moved
// on since, neither the old nor the new wallet signs it.
async function keepsWallet(request: PendingRequest): Promise<boolean> {
  const then = request.wallet;
  if (!then) return true;
  const now = await walletForSigning(request);
  return !!now && now.name === then.name && now.address === then.address && (now.granted || !then.granted);
}

// After a grant was replaced or removed.
async function withdrawMoved(): Promise<void> {
  for (const { request } of listPending()) {
    if (!(await keepsWallet(request))) withdraw(request.id, WALLET_CHANGED);
  }
}

export const handleRequestsCreate: JsonHandler = async (req) => {
  if (req.method !== "POST") return badRequest("POST only");
  let body: IncomingRequest;
  try {
    body = (await req.json()) as IncomingRequest;
  } catch {
    return badRequest("invalid JSON body");
  }
  // This is where the user's wallets are asked for, and only they: the agents'
  // wallet has a route of its own.
  if (body && typeof body === "object" && "wallet" in body) {
    return json({ decision: "reject", reason: "no_such_wallet", error: "this address is for the user's own wallet; the agents' wallet is at /agents/requests" });
  }
  const problem = problemWith(body);
  if (problem) return badRequest(problem);
  if (!speaksForItself(req, body)) {
    return json({ error: "a page can only ask for its own origin" }, { status: 403 });
  }
  if (body.agent !== undefined && req.headers.get("origin") !== null) {
    return json({ error: "a page cannot speak for an agent" }, { status: 403 });
  }
  const agent = body.agent === undefined ? undefined : agentName(body.agent);
  if (agent === null) return json({ decision: "reject", reason: "bad_agent", error: "the name of an agent has 1 to 40 letters, digits, spaces or . _ - : / @ #" });
  if ((await isAgentsAddress(namedAddress(body))) || isMoneyAddress(namedAddress(body))) {
    return json({ decision: "reject", reason: "no_such_wallet", error: "this is for the agents' wallet, not for one of the user's" });
  }
  if (!(await knownChain(body.chainId))) {
    return badRequest(`unknown chain ${body.chainId}`);
  }
  const pending: PendingRequest = {
    id: crypto.randomUUID(),
    kind: body.kind,
    chainId: body.chainId,
    source: body.source,
    payload: { ...body.payload, origin: body.origin ?? sourceToOrigin(body.source) },
    createdAt: Date.now(),
    ...(agent ? { agent } : {}),
  };
  if (body.kind !== "connect" && body.kind !== "switch_chain") {
    const wallet = await walletForSigning(pending);
    if (!wallet) return json({ decision: "reject", error: WALLET_CHANGED });
    if (!wallet.address) return json({ decision: "reject", error: `there is no wallet ${wallet.name}` });
    pending.wallet = wallet;
  }
  // Nobody is waiting for the answer any more, so there is nothing to ask.
  if (req.signal.aborted) return json({ decision: "reject", error: "caller went away" });
  // Spawn the popup IMMEDIATELY (empty meta) so the user sees something within
  // ~500ms. Enrichment runs in the background and pushes results in stages so
  // each piece appears as soon as it's ready instead of waiting for the slowest:
  //   1) semantic (fast: ABI decode + token meta lookup, ~500ms)
  //   2) sim (slow: Tenderly full mode, up to 15s for V4 swaps)
  //   3) risk (depends on sim for sim-failure rule, so chained after sim)
  // The popup polls /requests/:id and re-renders as each enrich() lands.
  const enqueuePromise = enqueue(pending);
  // The caller going away (tab closed, ctrl-c, a crash) takes its request back.
  req.signal.addEventListener("abort", () => withdraw(pending.id, "caller went away"), { once: true });
  const isWrite = body.kind === "eth_sendTransaction" || body.kind === "batch";
  // The balances the popup predicts are those of the wallet that signs, whatever
  // `from` the caller wrote.
  const from = pending.wallet?.address ?? body.payload.from ?? ("0x0000000000000000000000000000000000000000" as Address);
  const to = body.payload.to ?? null;
  const data = body.payload.data ?? "0x";
  const value = body.payload.value ?? "0";

  const semanticPromise = isWrite
    ? describeTx({ chainId: body.chainId, to, data, value }).catch(() => undefined as SemanticTx | undefined)
    : Promise.resolve(undefined as SemanticTx | undefined);
  semanticPromise.then((semantic) => {
    if (semantic) enrich(pending.id, { semantic });
  });

  const simPromise = isWrite
    ? simulate({ chainId: body.chainId, from, to, data, value, gas: body.payload.gas }).catch(() => undefined)
    : Promise.resolve(undefined);
  simPromise.then((simulation) => {
    if (simulation) enrich(pending.id, { simulation });
  });

  const typedPromise = body.kind === "eth_signTypedData_v4"
    ? describeTypedData((body.payload.params as unknown[] | undefined)?.[1], body.chainId).catch(() => ({ allows: "unknown" as const, spender: undefined, details: undefined }))
    : Promise.resolve(undefined);
  // Everybody who gets or may take something. To take a permission back is fine,
  // and an approval of 0 is only that where 0 is an amount and not the number of an NFT.
  const warnedPromise = Promise.all([semanticPromise, typedPromise]).then(([semantic, typed]) => ((isWrite ? takesBack(data, weiOf(value)) && (semantic?.kind !== "approve" || semantic.allows === "none") : typed?.allows === "none") ? undefined
    : lookalikeFinding(body.chainId, isWrite ? [to, semantic?.spender?.address, semantic?.recipient?.address, ...namedIn(data)]
      : typed ? [typed.spender, typed.details?.to as string | undefined, ...namedInTyped((body.payload.params as unknown[] | undefined)?.[1])] : []))).catch(() => undefined);
  warnedPromise.then((warned) => { if (warned) enrich(pending.id, { warned }); });

  const preprocessPromise = (async () => {
    const cfg = await getConfig();
    const [simulation, semantic] = await Promise.all([simPromise, semanticPromise]);
    const typed = await typedPromise;
    const riskKind = semantic?.kind === "approve" ? "approve" : semantic?.kind === "transfer" ? "send" : mapRiskKind(body.kind, data);
    const checked = await assess({
      kind: riskKind,
      chainId: body.chainId,
      from,
      to,
      data,
      value,
      origin: body.origin ?? sourceToOrigin(body.source),
      simulation,
      allows: typed?.allows ?? semantic?.allows,
      spender: typed?.spender ?? semantic?.spender?.address,
      spenderChainId: typed && typedDataChainId((body.payload.params as unknown[] | undefined)?.[1]),
      recipient: riskKind === "send" ? semantic?.recipient?.address : undefined,
      config: { safeThresholdUsd: cfg.safeThresholdUsd, knownRecipients: riskKind === "send" ? await sentToBefore(body.chainId) : undefined },
    }).catch(() => ({ level: "review" as const, findings: [] }));
    const warned = await warnedPromise, risk = warned ? combine([warned, ...checked.findings]) : checked;
    enrich(pending.id, { risk });
    return { simulation, risk, semantic };
  })();
  preprocessPromise.catch((err) => {
    console.warn(`[daemon] preprocess failed for ${pending.id.slice(0, 8)}: ${(err as Error).message}`);
  });
  const result = await enqueuePromise;
  if (result.decision !== "approve") return json(result);
  const signal = get(pending.id)?.withdrawn.signal;
  if (!signal) return json({ decision: "reject", error: "request withdrawn" });
  // Until it is signed the request can still be taken back. The caller hears
  // about that at once, not when the simulation or Touch ID is through.
  const withdrawn = new Promise<Response>((resolve) => {
    signal.addEventListener("abort", () => resolve(json({ decision: "reject", error: (signal.reason as Error).message })), { once: true });
  });
  // Asked twice: before Touch ID comes up, and right before the signature.
  const kept = async () => {
    if (await keepsWallet(pending)) return true;
    withdraw(pending.id, WALLET_CHANGED);
    return false;
  };
  const guard = { signal, claim: async () => (await kept()) && claim(pending.id) };
  const answer = async () => ((await kept()) ? fulfil(body, result, pending, preprocessPromise, guard) : withdrawn);
  try {
    return await Promise.race([withdrawn, answer()]);
  } finally {
    claim(pending.id);
  }
};

// Does what the user approved.
async function fulfil(
  body: IncomingRequest,
  result: { decision: Decision },
  { wallet: signs, agent }: PendingRequest,
  preprocessPromise: Promise<{ simulation?: SimulationResult; semantic?: SemanticTx }>,
  guard: SignGuard,
): Promise<Response> {
  const wallet = signs as Signer;
  if (result.decision === "approve" && body.kind === "eth_sendTransaction") {
    try {
      // Wait for preprocess so we have the human-readable description for the
      // Touch ID prompt. Typically preprocess completes well before the user
      // approves, so this is a no-op await.
      const meta = await preprocessPromise;
      const { text: action, coin } = enrichedDescription(meta.semantic, meta.simulation, weiOf(body.payload.value));
      const along = coin !== undefined && coin === weiOf(body.payload.value)
        ? undefined
        : sentAlong(meta.semantic, body.payload.value, getKnownChain(body.chainId)?.symbol ?? "ETH");
      const description = action && along ? `${action}, ${along}` : action;
      const { txHash } = await signAndSend({
        wallet,
        agent,
        chainId: body.chainId,
        to: body.payload.to ?? null,
        data: body.payload.data ?? "0x",
        value: body.payload.value,
        gas: body.payload.gas,
        description,
        recipient: meta.semantic?.recipient?.address,
      }, guard);
      return json({ ...result, txHash });
    } catch (err) {
      const msg = errorWords(err);
      console.error(`[daemon] sign failed: ${msg}`);
      return json({ decision: "approve" as const, error: msg });
    }
  }
  if (result.decision === "approve" && body.kind === "connect") {
    const cfg = await getConfig();
    const connected = chosenWallet(body) ?? cfg.defaultWallet;
    const w = await getWallet(connected);
    // Taken back in the meantime: leave no grant behind.
    if (!(await guard.claim())) return json({ decision: "reject", error: "request withdrawn" });
    // Persist the grant so eth_accounts survives a page reload. Without this
    // the dapp's provider comes back with [] and wagmi/EIP-1193 reconnect
    // silently fails, leaving dapps that persist their own auth state (Privy)
    // in a half-authenticated limbo.
    const origin = validOrigin(body.origin ?? sourceToOrigin(body.source));
    if (w?.address && origin) {
      try {
        await upsertSession(origin, {
          walletName: connected,
          address: w.address,
          chainId: body.chainId,
          connectedAt: Date.now(),
        });
        await withdrawMoved();
      } catch (err) {
        // The user approved this connect and the audit log already records it.
        // A failed write must not be reported back to the dapp as a rejection:
        // let the page connect and lose only reload-persistence.
        console.error(`[daemon] failed to persist session for ${origin}: ${(err as Error).message}`);
      }
      void logAudit("dapp_connected", {
        origin,
        source: body.source,
        walletName: connected,
        address: w.address,
        chainId: body.chainId,
      }).catch(() => {});
    }
    return json({ ...result, accounts: w?.address ? [w.address] : [] });
  }
  if (result.decision === "approve" && body.kind === "personal_sign") {
    try {
      const params = (body.payload as { params?: unknown[] }).params ?? [];
      const message = params[0];
      if (!message || typeof message !== "string") return json({ decision: "approve" as const, error: "no message" });
      const { signature } = await signPersonalMessage(wallet, message, guard, agent);
      return json({ ...result, signature });
    } catch (err) {
      const msg = errorWords(err);
      console.error(`[daemon] sign message failed: ${msg}`);
      return json({ decision: "approve" as const, error: msg });
    }
  }
  if (result.decision === "approve" && body.kind === "eth_signTypedData_v4") {
    try {
      const params = (body.payload as { params?: unknown[] }).params ?? [];
      const j = params[1];
      const jsonStr = typeof j === "string" ? j : JSON.stringify(j);
      const { signature } = await signTypedDataV4(wallet, jsonStr, body.chainId, guard, agent);
      return json({ ...result, signature });
    } catch (err) {
      const msg = errorWords(err);
      console.error(`[daemon] sign typed-data failed: ${msg}`);
      return json({ decision: "approve" as const, error: msg });
    }
  }
  return json(result);
}

// Compose a Touch ID reason that's specific even for opaque router calls.
// `describeTx` produces "Swap via Uniswap V4 Universal Router" because it
// can't decode V4 commands bytes. Once the simulation lands with predicted
// balance diffs (OUT/IN), we can upgrade the description to
// "Swap 0.1 USDC for ~0.0000437 ETH" so the user sees real amounts on the
// Touch ID prompt.
function enrichedDescription(
  semantic: SemanticTx | undefined,
  simulation: SimulationResult | undefined,
  value: bigint | undefined,
): { text?: string; coin?: bigint } {
  if (!semantic) return {};
  // The called contract decides the order of the diffs and what it calls itself,
  // so what a description does not cover is counted.
  const diffs = simulation?.ok ? simulation.diffs : [];
  const out = diffs.filter((d) => d.delta.startsWith("-"));
  const goes = (list: typeof out) => {
    const named = list.slice(0, 2);
    const native = named.find((d) => d.token === "native");
    return {
      words: named.map((d) => `${fmtCompact(d.delta.slice(1), d.decimals)} ${d.symbol}`).join(" + ")
        + (list.length > named.length ? ` + ${list.length - named.length} more` : ""),
      coin: native && -(weiOf(native.delta) ?? 0n),
    };
  };
  // Decoders that already know amounts (approve/transfer/swapExact*) are
  // specific. The rest is read from the simulation.
  const known = ["approve", "transfer", "transferFrom", "swap", "permit", "deposit", "withdraw", "native_send"].includes(semantic.kind);
  if (known) {
    const said = [semantic.kind === "approve" || semantic.kind === "permit" ? undefined : semantic.token, semantic.tokenIn];
    const besides = out.filter((d) => {
      const amount = -(weiOf(d.delta) ?? 0n);
      if (d.token === "native" && amount === value) return false; // said on its own
      return !said.some((t) => t && (t.address?.toLowerCase() ?? "native") === d.token && amount <= BigInt(t.amountRaw ?? 0));
    });
    if (!besides.length) return { text: semantic.description };
    const { words, coin } = goes(besides);
    return { text: `${semantic.description}, and ${words} ${besides.length > 1 ? "go" : "goes"} out`, coin };
  }
  const inn = diffs.find((d) => !d.delta.startsWith("-") && d.delta !== "0");
  if (!out.length) return { text: semantic.description };
  const { words, coin } = goes(out);
  if (!inn) return { text: `${semantic.description}, ${words} ${out.length > 1 ? "go" : "goes"} out`, coin };
  const venue = semantic.contract?.label ? ` on ${semantic.contract.label}` : "";
  // A token gives itself its name: the address tells a false one from the real.
  const which = /^0x[0-9a-f]{40}$/.test(inn.token) ? ` (${fmtAddr(inn.token as Address, 4)})` : "";
  return { text: `Swap ${words} for ~${fmtCompact(inn.delta, inn.decimals)} ${inn.symbol}${which}${venue}`, coin };
}

function weiOf(value: unknown): bigint | undefined {
  try {
    return BigInt((value || 0) as string);
  } catch {
    return undefined;
  }
}

function mapRiskKind(kind: RequestKind, data: `0x${string}`): "send" | "swap" | "approve" | "connect" | "sign" | "switch_chain" | "batch" | "other" {
  if (kind === "connect") return "connect";
  if (kind === "switch_chain") return "switch_chain";
  if (kind === "personal_sign" || kind === "eth_signTypedData_v4") return "sign";
  if (kind === "batch") return "batch";
  if (kind === "eth_sendTransaction") {
    const sel = data.slice(0, 10).toLowerCase();
    if (sel === "0x095ea7b3") return "approve";
    if (data === "0x" || data.length <= 2) return "send";
    return "swap";
  }
  return "other";
}

export function sourceToOrigin(source: string): string | undefined {
  if (source.startsWith("shim:")) return source.slice(5);
  return undefined;
}

export const handleRequestDecide: JsonHandler = async (req) => {
  if (req.method !== "POST") return badRequest("POST only");
  const url = new URL(req.url);
  const parts = url.pathname.split("/");
  const id = parts[parts.length - 2];
  if (!id) return badRequest("missing id");
  let body: { decision: "approve" | "reject"; txHash?: string; error?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return badRequest("invalid JSON body");
  }
  if (body.decision !== "approve" && body.decision !== "reject") {
    return badRequest("decision must be approve|reject");
  }
  const ok = decide(id, body.decision, { txHash: body.txHash, error: body.error });
  if (!ok) return notFound();
  return json({ ok: true });
};

export const handleRequestsReset: JsonHandler = async (req) => {
  if (req.method !== "POST") return badRequest("POST only");
  const result = resetPending();
  return json({ ok: true, ...result });
};

export const handleNotImplemented: JsonHandler = (_req, url) => {
  return json({ error: "not implemented yet", path: url.pathname }, { status: 501 });
};

async function resolveAddress(walletParam: string | null): Promise<Address | null> {
  if (walletParam && walletParam.startsWith("0x")) return walletParam as Address;
  const cfg = await getConfig();
  const name = walletParam ?? cfg.defaultWallet;
  const w = await getWallet(name);
  return w?.address ?? null;
}

export const handleBalance: JsonHandler = async (_req, url) => {
  const chainId = Number(url.searchParams.get("chain"));
  const address = await resolveAddress(url.searchParams.get("address") ?? url.searchParams.get("wallet"));
  if (!chainId || !address) return badRequest("chain and address/wallet required");
  const client = await getClient(chainId);
  const balance = await client.getBalance({ address });
  return json({ chainId, address, balance: balance.toString() });
};

// In-memory response cache for the read-heavy /portfolio + /activity routes.
// Both endpoints aggregate multi-step work at the data providers that costs
// ~1-3s on a cold call. The TUI refetches every 30s plus on every chain/wallet
// switch, so without a cache the user pays the full latency on every tick.
// Invalidation: any approved tx clears both caches (SSE wakeup below). Manual
// [g] refresh in the TUI sends ?fresh=1 to bypass.
const TTL_MS = 15_000;
const QUIET_TTL_MS = 60_000;
const HISTORY_TTL_MS = 60 * 60_000;
const LATE_MS = 30 * 60_000;
let lastApproval = 0;
interface PortfolioCacheEntry { data: unknown; ts: number; }
const portfolioCache = new Map<string, PortfolioCacheEntry>();
const activityCache = new Map<string, PortfolioCacheEntry>();
const portfolioAllCache = new Map<string, PortfolioCacheEntry>();

subscribe((event) => {
  // Any tx the user just signed will change balances + activity. Clear both
  // caches so the next read returns fresh data within ~1s of the signature.
  if (event.type === "request:resolved" && event.payload.decision === "approve") {
    lastApproval = Date.now();
    portfolioCache.clear();
    activityCache.clear();
    portfolioAllCache.clear();
  }
});

export const handlePortfolio: JsonHandler = async (_req, url) => {
  const cfg = await getConfig();
  const chainId = Number(url.searchParams.get("chain") ?? cfg.defaultChain);
  const wallet = url.searchParams.get("wallet") ?? cfg.defaultWallet;
  const address = await resolveAddress(url.searchParams.get("address") ?? wallet);
  if (!chainId || !address) return badRequest("chain and address/wallet required");
  const fresh = url.searchParams.get("fresh") === "1";
  const key = `${chainId}:${address.toLowerCase()}:${wallet}`;
  if (!fresh) {
    const cached = portfolioCache.get(key);
    if (cached && Date.now() - cached.ts < TTL_MS) return json(cached.data);
  }
  const portfolio = await buildPortfolio(wallet, chainId, address, { fresh });
  portfolioCache.set(key, { data: portfolio, ts: Date.now() });
  return json(portfolio);
};

export const handlePortfolioAll: JsonHandler = async (_req, url) => {
  const cfg = await getConfig();
  const wallet = url.searchParams.get("wallet") ?? cfg.defaultWallet;
  const address = await resolveAddress(url.searchParams.get("address") ?? wallet);
  if (!address) return badRequest("address/wallet required");
  const fresh = url.searchParams.get("fresh") === "1";
  const key = `${address.toLowerCase()}:${wallet}`;
  if (!fresh) {
    const cached = portfolioAllCache.get(key);
    if (cached && Date.now() - cached.ts < TTL_MS) return json(cached.data);
  }
  const aggregate = await buildPortfolioAll(wallet, address, { fresh });
  portfolioAllCache.set(key, { data: aggregate, ts: Date.now() });
  return json(aggregate);
};

export const handleHistory: JsonHandler = async (_req, url) => {
  const cfg = await getConfig();
  const chainId = Number(url.searchParams.get("chain") ?? cfg.defaultChain);
  const wallet = url.searchParams.get("wallet") ?? cfg.defaultWallet;
  const address = await resolveAddress(url.searchParams.get("address") ?? wallet);
  if (!chainId || !address) return badRequest("chain and address/wallet required");
  const limit = Math.min(MOST_ROWS, Math.max(1, Math.trunc(Number(url.searchParams.get("limit") ?? "25")) || 25));
  const fresh = url.searchParams.get("fresh") === "1";
  if (fresh) {
    // Also with a key that was replaced.
    clearProviderKeys();
    forgetRefusals();
  }
  const key = `${chainId}:${address.toLowerCase()}:${limit}`;
  const cached = activityCache.get(key);
  // Each look costs the provider two calls. Right after a yes something new is
  // on its way, else it is asked when the wallet itself has changed.
  if (!fresh && cached) {
    const age = Date.now() - cached.ts;
    const soon = Date.now() - lastApproval < 2 * QUIET_TTL_MS || (cached.data as History).note;
    if (age < (soon ? TTL_MS : QUIET_TTL_MS)) return json(cached.data);
    // Without a list of tokens a look does not see the ones that come in.
    if (!soon && age < HISTORY_TTL_MS && (await hasAnkrAdvanced(chainId))) {
      const changed = await lastChange(chainId, address).catch(() => null);
      // The index can be some minutes behind the chain: for half an hour it is
      // asked again, less and less often. When nobody can say, not at all.
      if (changed === null || cached.ts > changed + LATE_MS || age < (Date.now() - changed) / 4) return json(cached.data);
    }
  }
  // How the wallet is now, to see later that it changed.
  const [found] = await Promise.all([fetchActivity({ chainId, address, limit }), lastChange(chainId, address).catch(() => 0)]);
  const data = { ...found, symbol: getKnownChain(chainId)?.symbol };
  activityCache.set(key, { data, ts: Date.now() });
  return json(data);
};

export const handleGas: JsonHandler = async (_req, url) => {
  const chainId = Number(url.searchParams.get("chain"));
  if (!chainId) return badRequest("chain required");
  const client = await getClient(chainId);
  const fees = await client.estimateFeesPerGas().catch(() => null);
  const gasPrice = fees ? null : await client.getGasPrice().catch(() => 0n);
  return json({
    chainId,
    maxFeePerGas: fees?.maxFeePerGas?.toString(),
    maxPriorityFeePerGas: fees?.maxPriorityFeePerGas?.toString(),
    gasPrice: gasPrice?.toString(),
  });
};

export const handleResolve: JsonHandler = async (_req, url) => {
  const name = url.searchParams.get("name");
  if (!name) return badRequest("name required");
  const r = await resolveName(name);
  return json(r);
};

interface SimReq {
  chainId: number;
  from: string;
  to: string | null;
  data: string;
  value?: string;
  gas?: string;
}

export const handleSimulate: JsonHandler = async (req) => {
  if (req.method !== "POST") return badRequest("POST only");
  let body: SimReq;
  try {
    body = (await req.json()) as SimReq;
  } catch {
    return badRequest("invalid JSON body");
  }
  const result = await simulate(body);
  return json(result);
};

interface DecodeReq {
  to: Address | null;
  data: `0x${string}`;
}

export const handleDecode: JsonHandler = async (req) => {
  if (req.method !== "POST") return badRequest("POST only");
  let body: DecodeReq;
  try {
    body = (await req.json()) as DecodeReq;
  } catch {
    return badRequest("invalid JSON body");
  }
  const decoded = await decodeCalldata(body.to, body.data);
  return json(decoded);
};

interface DescribeReq {
  chainId: number;
  to: Address | null;
  data: `0x${string}`;
  value?: string;
}

export const handleDescribeTx: JsonHandler = async (req) => {
  if (req.method !== "POST") return badRequest("POST only");
  let body: DescribeReq;
  try {
    body = (await req.json()) as DescribeReq;
  } catch {
    return badRequest("invalid JSON body");
  }
  if (!body.chainId) return badRequest("chainId required");
  const sem = await describeTx({
    chainId: body.chainId,
    to: body.to,
    data: body.data,
    value: body.value,
  }).catch(() => null);
  return json({ semantic: sem });
};

// Allowlisted RPC methods that the shim's eth_* catch-all may proxy through
// /rpc. Read-only only , write methods (eth_sendTransaction, etc.) MUST go
// through /requests so they hit the approval flow and signing logic. Anything
// not on this list is rejected with -32601.
const ALLOWED_RPC_METHODS: Set<string> = new Set([
  "eth_chainId",
  "eth_blockNumber",
  "eth_call",
  "eth_estimateGas",
  "eth_gasPrice",
  "eth_feeHistory",
  "eth_maxPriorityFeePerGas",
  "eth_getBalance",
  "eth_getCode",
  "eth_getStorageAt",
  "eth_getLogs",
  "eth_getBlockByNumber",
  "eth_getBlockByHash",
  "eth_getTransactionByHash",
  "eth_getTransactionReceipt",
  "eth_getTransactionCount",
  "eth_syncing",
  "eth_protocolVersion",
  "eth_subscribe",
  "eth_unsubscribe",
  "net_version",
  "net_listening",
  "web3_clientVersion",
]);

interface RpcProxyBody {
  method: string;
  params?: unknown[];
  id?: number | string;
}

export const handleRpcProxy: JsonHandler = async (req, url) => {
  if (req.method !== "POST") return badRequest("POST only");
  const chainParam = url.searchParams.get("chain");
  const chainId = chainParam ? Number(chainParam) : NaN;
  if (!Number.isFinite(chainId) || chainId <= 0) return badRequest("chain query param required");
  let body: RpcProxyBody;
  try {
    body = (await req.json()) as RpcProxyBody;
  } catch {
    return badRequest("invalid JSON body");
  }
  const method = body.method;
  if (!method || typeof method !== "string") {
    return json({ error: { code: -32600, message: "method required" } });
  }
  if (!ALLOWED_RPC_METHODS.has(method)) {
    return json({ error: { code: -32601, message: `kura: method ${method} not allowed via /rpc` } });
  }
  if (!(await knownChain(chainId))) {
    return json({ error: { code: -32602, message: `unknown chain ${chainId}` } });
  }
  try {
    const client = await getClient(chainId, isLocalChain(chainId) ? LOCAL_PATIENCE : undefined);
    // viem's client.request takes { method, params } and returns the raw RPC result
    const result = await client.request({ method, params: body.params } as never);
    return json({ result });
  } catch (err) {
    // With the bytes an app reads a contract's errors from.
    const said: { code?: unknown; data?: unknown; name: string }[] = [];
    for (let e = err; e instanceof Error; e = e.cause) said.push(e as never);
    const node = said.find((e) => e.name === "RpcRequestError");
    const data = said.map((e) => e.data).find((d) => typeof d === "string");
    return json({ error: { code: typeof node?.code === "number" ? node.code : -32603, message: errorWords(err), ...(data ? { data } : {}) } });
  }
};

interface RiskReq {
  chainId: number;
  contract?: string;
  address?: string;
}

export const handleRisk: JsonHandler = async (req) => {
  if (req.method !== "POST") return badRequest("POST only");
  let body: RiskReq;
  try {
    body = (await req.json()) as RiskReq;
  } catch {
    return badRequest("invalid JSON body");
  }
  const out: Record<string, unknown> = {};
  if (body.contract) out.token = await tokenSecurity(body.chainId, body.contract);
  if (body.address) out.address = await addressSecurity(body.address, body.chainId);
  return json(out);
};
