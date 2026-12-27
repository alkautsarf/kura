import { type BaseError, createPublicClient, formatUnits, hashTypedData, http, zeroAddress, type Hex, type PublicClient } from "viem";
import type { Address } from "../core/types.ts";
import { agentName, agentsAccount, agentsWallet, logAgents, type AgentsEntry, type AgentsWallet } from "../core/agents.ts";
import { getKnownChain, isLocalChain, listHotChains, loadAllChains, LOCAL_IDS, mergeChains, networkKind } from "../core/chains.ts";
import { errorWords } from "../core/error-words.ts";
import { describeTx, describeTypedData, sentAlong, typedDataChainId, typedDataContract } from "../core/decode-tx.ts";
import { messageBytes, messageText, shortName } from "../core/message.ts";
import { refreshRpcSettings, resolveChainRpcUrl } from "../core/providers.ts";
import { chooseRoutes, LOCAL_PATIENCE } from "../core/rpc.ts";
import { moneyNetwork } from "../core/money/networks.ts";
import { MoneyRefusal } from "../core/money/types.ts";
import { freeNumber, howItSaid, isKnown, sendFrom, signText, type SignGuard } from "../core/signer.ts";
import { quoted } from "../core/token-meta.ts";
import { json, knownChain, namedAddress, problemWith, sourceToOrigin, validOrigin, type IncomingRequest, type JsonHandler } from "./handlers.ts";
import type { Wanted } from "./money-chain.ts";
import { noWallet } from "../core/money/key.ts";
import { FIRST, nameIn, purse, withName } from "../core/money/purse.ts";
import { everyRealNetworks } from "./money-status.ts";
import { moneyAnswers, moneyRequest, everyMoney, namedMoney, noticeStop, theMoney, type MoneyAnswer, type MoneyLog } from "./money.ts";
import { Refusal, refusalFor } from "./refusal.ts";

// The agents' wallet: it signs without the user, on test networks and local
// chains only. Where he set a limit for real money, another one answers
// (money.ts). Nothing here opens a window, looks at one of his wallets or writes
// to his log, his connections or his list of requests.

export const handleAgents: JsonHandler = async () => {
  await refreshRpcSettings({ now: true });
  const networks = (await loadAllChains().catch(() => mergeChains(listHotChains()))).flatMap(({ id, name }) => {
    const kind = networkKind(id);
    return kind === "real" ? [] : [{ id, name, kind }];
  });
  const status = { ...(await everyRealNetworks()), networks };
  try {
    const wallet = await agentsWallet();
    return json(wallet ? { exists: true, address: wallet.address, stopped: wallet.stopped, ...status } : { exists: false, stopped: false, ...status });
  } catch (err) {
    // There is one, but nobody can say which: it signs nothing.
    return json({ exists: true, stopped: true, error: (err as Error).message, ...status });
  }
};

type About = Pick<AgentsEntry, "chainId" | "agent"> & MoneyLog;
interface Done {
  answer: MoneyAnswer;
  did: AgentsEntry["did"];
}

export const handleAgentsRequest: JsonHandler = async (req) => {
  const body = (await req.json().catch(() => null)) as (IncomingRequest & { wallet?: unknown }) | null;
  const agent = agentName(body?.agent);
  const site = siteOf(body);
  // What it is about, for the log: filled in as soon as it is known.
  // Only a transaction and typed data belong to a network.
  const bound = body?.kind === "eth_sendTransaction" || body?.kind === "eth_signTypedData_v4";
  const about: About = { agent: agent ?? "?", what: shortName(String(body?.kind ?? "nothing")), chainId: bound ? Number(body.chainId) || undefined : undefined };
  const log = (entry: Pick<AgentsEntry, "did" | "txHash" | "reason">) =>
    logAgents({ site, ...about, ...entry }).catch((err) => console.error(`[daemon] agents' log: ${(err as Error).message}`));
  try {
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Refusal("bad_request", "the request is not a JSON object");
    if (!agent) throw new Refusal("bad_agent", "say who asks in `agent`: 1 to 40 letters, digits, spaces or . _ - : / @ #");
    if (body.wallet !== undefined && body.wallet !== "agents" && nameIn(body.wallet) === undefined) throw new Refusal("no_such_wallet", 'here are only the wallets "agents" and "money:NAME"');
    const { answer, did } = await act(body, about, req.signal);
    await log({ did, txHash: answer.txHash, reason: answer.reason });
    return json({ decision: "approve", ...answer });
  } catch (thrown) {
    // Also for what nobody thought of: an agent gets a no it can read.
    const err = thrown instanceof MoneyRefusal ? thrown : new Refusal("bad_request", `kura could not do this: ${shortName(errorWords(thrown), 300)}`);
    if (err !== thrown) console.error("[daemon] agents' request failed:", thrown);
    // Nobody refused anything when the caller simply left.
    if (!req.signal.aborted) await log({ did: "refused", reason: err.reason });
    const name = nameIn(about.wallet);
    return json({ decision: "reject", reason: err.reason, error: name === undefined ? err.message : withName(err.message, { name }), ...err.more });
  }
};

// The site that asks, from either of the two places it can stand in.
const siteOf = (body: Partial<IncomingRequest> | null): string | undefined =>
  validOrigin(typeof body?.origin === "string" ? body.origin : sourceToOrigin(String(body?.source ?? ""))) ?? undefined;

async function act(body: IncomingRequest & { wallet?: unknown }, about: About, signal: AbortSignal): Promise<Done> {
  const wallet = await theWallet();
  if (!["connect", "personal_sign", "eth_signTypedData_v4", "eth_sendTransaction"].includes(body.kind)) {
    throw new Refusal("not_supported", `the agents' wallet does not know ${quoted(shortName(String(body.kind)))}`);
  }
  if (!body.payload || typeof body.payload !== "object") body.payload = {};
  const problem = problemWith(body);
  if (problem) throw new Refusal(problem.startsWith("typed data") ? "unreadable" : "bad_request", problem);
  if (!Number.isSafeInteger(body.chainId) || body.chainId <= 0) throw new Refusal("bad_request", "chainId is not the number of a network");
  const named = namedAddress(body);
  // Whoever names one is answered by that one or by nobody.
  const name = nameIn(body.wallet);
  const real = name !== undefined ? await namedMoney(name, body.chainId) : networkKind(body.chainId) === "real" ? await moneyAnswers(body) : undefined;
  if (real) {
    const params = body.payload.params as unknown[] | undefined;
    return moneyRequest({
      kind: body.kind, chainId: body.chainId, agent: about.agent, site: siteOf(body), named,
      ...(body.kind === "eth_sendTransaction" && { tx: () => wantedOf(body.payload) }),
      ...(body.kind === "eth_signTypedData_v4" && { typed: typeof params?.[1] === "string" ? JSON.parse(params[1]) : params?.[1] }),
      ...(body.kind === "personal_sign" && { message: String(params?.[0] ?? "") }),
    }, real, about, signal);
  }
  if (named && named.toLowerCase() !== wallet.address.toLowerCase()) {
    throw new Refusal("bad_request", `this asks for ${named}, and the agents' wallet is ${wallet.address}: connect again`);
  }
  // Asked right before a signature: he may have stopped the wallet, or the
  // caller may have gone, since the request arrived.
  const guard: SignGuard = {
    signal,
    claim: async () => {
      signal.throwIfAborted();
      if ((await theWallet()).address !== wallet.address) throw new Refusal("no_such_wallet", "the agents' wallet is another one now: connect again");
      return true;
    },
  };
  await refreshRpcSettings({ now: true });
  switch (body.kind) {
    case "connect":
      return { did: "connected", answer: { accounts: [wallet.address] } };
    case "personal_sign":
      return signMessage(body, about, wallet, guard);
    case "eth_signTypedData_v4":
      return signTyped(body, about, wallet, guard);
    default:
      return send(body, about, wallet, guard);
  }
}

async function theWallet(): Promise<AgentsWallet> {
  const wallet = await agentsWallet().catch((err: Error) => { throw new Refusal("stopped", err.message); });
  if (!wallet) throw new Refusal("no_such_wallet", "there is no agents' wallet yet: the user makes it with `kura agents create`");
  if (wallet.stopped) {
    await noticeStop();
    throw new Refusal("stopped", "the user stopped the agents' wallet");
  }
  return wallet;
}

const account = (wallet: AgentsWallet) => agentsAccount(wallet).catch((err: Error) => { throw new Refusal("no_such_wallet", err.message); });

// --- networks --------------------------------------------------------------

// How the user allows a real network, where he can.
async function byTheUser(id: number | undefined): Promise<string> {
  if (!moneyNetwork(id ?? 0)) return "";
  const made = await theMoney(purse(FIRST)).catch(() => true), { wallets } = await everyMoney(1_000);
  if (!made && wallets.length) return `. ${noWallet(purse(FIRST)).replace(/^t/, "T")}`;
  return `. The user can allow it within a limit: ${made ? "" : "`kura agents money create`, then "}\`kura agents limit\``;
}

const LOCALS = `${LOCAL_IDS.first} to ${LOCAL_IDS.last}`;

// A network on which the wallet may act, and which kura can reach.
async function testNetwork(id: number, what: string): Promise<{ name: string; client: PublicClient; urls: string[]; all: string[]; fresh: string[] }> {
  if (networkKind(id) === "real") {
    const known = getKnownChain(id)?.name ?? (Object.values(await import("viem/chains")) as { id?: number; name?: string }[]).find((c) => c.id === id)?.name;
    if (!known) throw new Refusal("unknown_network", `unknown chain ${id}: a local chain needs a number from ${LOCALS}, as in \`anvil --chain-id ${LOCAL_IDS.first}\``);
    throw new Refusal("real_networks_off", `${what} ${known} (${id}), a real network, and those are off for the agents' wallet. For a local copy of it: \`anvil --fork-url URL --chain-id ${LOCAL_IDS.first}\`${await byTheUser(id)}`);
  }
  if (!(await knownChain(id))) {
    throw new Refusal("unknown_network", `unknown chain ${id}: add it with \`kura chain add ${id} ${isLocalChain(id) ? "http://127.0.0.1:8545" : "RPC-URL"} --yes\``);
  }
  const chain = getKnownChain(id)!;
  const { through: urls, all, fresh } = await (chain.publicRpcs ? chooseRoutes(chain) : resolveChainRpcUrl(chain).then((u) => ({ through: [u], all: [u], fresh: [] }))).catch((err: Error) => { throw new Refusal("unreachable", `${chain.name} has no RPC: ${errorWords(err)}`); });
  const client = clientOf(id, urls[0]!);
  const answers = await client.getChainId().catch((err) => { throw refusalFor(err, chain.name); });
  if (answers !== id) throw new Refusal("unreachable", `the RPC of ${chain.name} is for network ${answers}, not ${id}`);
  return { name: chain.name, client, urls, all, fresh };
}

const clientOf = (id: number, url: string) => createPublicClient({ transport: http(url, patience(id)) });
const patience = (id: number) => (isLocalChain(id) ? LOCAL_PATIENCE : { timeout: 10_000, retryCount: 1 });

// --- signatures ------------------------------------------------------------

async function signMessage(body: IncomingRequest, about: { what: string }, wallet: AgentsWallet, guard: SignGuard): Promise<Done> {
  const message = (body.payload.params as unknown[] | undefined)?.[0];
  if (typeof message !== "string" || !message) throw new Refusal("bad_request", "no message in params[0]");
  about.what = "Sign a message";
  const text = messageText(message);
  // 32 bytes are what a hash has, and a hash can happen to be readable.
  if (text === undefined || messageBytes(message).length === 32 || /^\s*(0x)?[0-9a-f]{64,}\s*$/i.test(text)) {
    throw new Refusal("unreadable", "this message is a hash or no text: nobody can see what it allows. Use typed data that names the network and the contract");
  }
  about.what = `Sign ${quoted(shortName(text, 80))}`;
  // Sign-in texts name the network they count for.
  const signIn = /(\S+) wants you to sign in with your/i.exec(text);
  if (signIn) {
    const networks = [...text.matchAll(/^\s*chain id:\s*(\S+)/gim)].map((m) => Number(m[1]));
    const real = networks.find((id) => networkKind(id) === "real");
    if (!networks.length || real !== undefined) {
      throw new Refusal("real_networks_off", `this signs in ${real === undefined ? "without naming a network" : `on network ${real}, a real one`}, and those are off for the agents' wallet: switch the page to a test network first${await byTheUser(real)}`);
    }
    const site = siteOf(body), host = site && new URL(site).host;
    const domain = signIn[1]!.replace(/^https?:\/\//i, "").toLowerCase();
    if (domain !== host && !body.source.startsWith("cli:")) {
      const message = `${host ?? "a page without a name"} asks to sign in to ${shortName(domain)}`;
      throw new Refusal("danger", message, { findings: [{ level: "danger", id: "other-site", message }] });
    }
  }
  const signer = await account(wallet);
  await guard.claim();
  return { did: "signed", answer: { signature: await signText(signer, message) } };
}

async function signTyped(body: IncomingRequest, about: Pick<AgentsEntry, "what" | "chainId">, wallet: AgentsWallet, guard: SignGuard): Promise<Done> {
  const given = (body.payload.params as unknown[])[1];
  const data = (typeof given === "string" ? JSON.parse(given) : given) as { primaryType?: unknown };
  const id = typedDataChainId(data);
  about.what = `Sign ${quoted(shortName(String(data.primaryType)))}`;
  if (id === undefined) {
    throw new Refusal("real_networks_off", "this typed data names no network, so it would hold on real ones too: add chainId to its domain");
  }
  about.chainId = id;
  const { name, client } = await testNetwork(id, "this signature holds on");
  if (id !== body.chainId) throw new Refusal("bad_request", `this typed data is for network ${id} and the page is on ${body.chainId}: switch first`);
  if (data.primaryType === "EIP712Domain") throw new Refusal("unreadable", "this typed data says nothing but its domain");
  // Services beside a chain take signatures that name a test network for real
  // ones. A contract that stands on the test network cannot.
  const named = typedDataContract(data);
  const contract = named?.toLowerCase() === zeroAddress ? undefined : named;
  const code = contract && (await client.getCode({ address: contract }).catch((err) => { throw refusalFor(err, name); }));
  if (!code || code === "0x") {
    throw new Refusal("unreadable", contract
      ? `there is no contract at ${contract} on ${name}, the one this typed data is for: was the chain started again?`
      : "this typed data names no contract that would check it: add verifyingContract to its domain");
  }
  try {
    hashTypedData(data as never);
  } catch (err) {
    throw new Refusal("unreadable", `the values of this typed data do not fit its types: ${shortName((err as BaseError).shortMessage ?? (err as Error).message, 200)}`);
  }
  about.what = (await describeTypedData(data, id).catch(() => null))?.description ?? about.what;
  const signer = await account(wallet);
  await guard.claim();
  return { did: "signed", answer: { signature: await signer.signTypedData(data as never) } };
}

// --- transactions ----------------------------------------------------------

const MOST_WEI = BigInt(Number.MAX_SAFE_INTEGER);

// Which agent has which number on which network, as far as this daemon knows.
const numbers = new Map<string, string>();

// The fields of a transaction as they were asked for. What an agent sets itself
// is signed as it stands: with a number of its own it replaces a transaction.
function fieldsOf(payload: IncomingRequest["payload"]): { to: Address | null; data: Hex; value: bigint; gas?: bigint; nonce?: number; price?: bigint; most?: bigint; tip?: bigint } {
  const to = payload.to ?? null, data = payload.data ?? "0x";
  const extra = ["authorizationList", "blobs", "blobVersionedHashes", "accessList"].find((k) => payload[k] !== undefined && payload[k] !== null && !(k === "accessList" && Array.isArray(payload[k]) && !payload[k].length));
  if (extra) throw new Refusal("not_supported", `the agents' wallet sends no transactions with ${extra}`);
  let value: bigint, gas: bigint | undefined, nonce: bigint | undefined, price: bigint | undefined, most: bigint | undefined, tip: bigint | undefined;
  try {
    value = BigInt(payload.value || 0);
    gas = payload.gas ? BigInt(payload.gas) : undefined;
    const given = (name: string) => (payload[name] === undefined || payload[name] === null || payload[name] === "" ? undefined : BigInt(payload[name] as string));
    [nonce, price, most, tip] = ["nonce", "gasPrice", "maxFeePerGas", "maxPriorityFeePerGas"].map(given);
    if (price !== undefined && (most !== undefined || tip !== undefined)) throw new Error("two kinds of fees");
    if ([gas, nonce, price, most, tip].some((n) => n !== undefined && (n < 0n || n > MOST_WEI))) throw new Error("out of range");
  } catch {
    throw new Refusal("bad_request", "value, gas, nonce or a fee is not a number that fits");
  }
  if (value < 0n || (to !== null && !/^0x[0-9a-f]{40}$/i.test(String(to)))) throw new Refusal("bad_request", "value or to does not fit");
  return { to, data, value, gas, nonce: nonce === undefined ? undefined : Number(nonce), price, most, tip };
}

// For real money a fee of the older kind is the same as both of the newer.
function wantedOf(payload: IncomingRequest["payload"]): Wanted {
  const { price, most = price, tip = price, ...rest } = fieldsOf(payload);
  return { ...rest, maxFeePerGas: most, maxPriorityFeePerGas: tip };
}

async function send(body: IncomingRequest, about: About, wallet: AgentsWallet, guard: SignGuard): Promise<Done> {
  const { chainId } = body, { to, data, value, gas, nonce, price, most, tip } = fieldsOf(body.payload);
  const own = { nonce, gasPrice: price?.toString(), maxFeePerGas: most?.toString(), maxPriorityFeePerGas: tip?.toString() };
  about.what = to ? `Call ${to}` : "Deploy contract";
  const { name, urls, all, fresh } = await testNetwork(chainId, "this goes to");
  const local = isLocalChain(chainId);
  const symbol = getKnownChain(chainId)!.symbol;
  const semantic = await describeTx({ chainId, to, data, value: value.toString(), offline: true }).catch(() => undefined);
  if (semantic) about.what = [semantic.description, sentAlong(semantic, value.toString(), symbol)].filter(Boolean).join(", ");

  // Two addresses of one network are one queue.
  const queue = local ? urls[0]! : name;
  const through = async (url: string): Promise<Done> => {
    const client = clientOf(chainId, url);
    let limit = gas;
    guard.signal.throwIfAborted();
    const refuse = (err: unknown): never => { throw refusalFor(err, name); };
    // As the chain will be after what is still on its way. One that replaces a
    // transaction comes in its place, so there it is as the chain is now.
    let blockTag: "pending" | "latest" = "pending";
    if (own.nonce !== undefined) {
      const next = await client.getTransactionCount({ address: wallet.address, blockTag: "pending" }).catch(refuse);
      if (own.nonce > next) throw new Refusal("would_fail", `the next number of the agents' wallet on ${name} is ${next}: with ${own.nonce} it would wait for those between, and so would every one after it`);
      if (own.nonce < next) blockTag = "latest";
      const other = numbers.get(`${chainId} ${own.nonce}`);
      if (own.nonce < next && other && other !== about.agent) throw new Refusal("would_fail", `number ${own.nonce} on ${name} is a transaction of the agent ${other}: leave the number out to get one of your own`);
    }
    const balance = await client.getBalance({ address: wallet.address, blockTag }).catch(refuse);
    if (balance === 0n || balance < value) {
      const has = `the agents' wallet ${wallet.address} has ${balance ? formatUnits(balance, 18) : "no"} ${symbol} on ${name}`;
      throw new Refusal("would_fail", local
        ? `${has}. Give it some: \`cast rpc anvil_setBalance ${wallet.address} 0x3635C9ADC5DEA00000 --rpc-url URL\``
        : `${has}: ask the user for some test coins`);
    }
    const call = { account: wallet.address, to: to ?? undefined, data, value, blockTag };
    if (limit === undefined) limit = await client.estimateGas(call).catch(refuse);
    else {
      const err = await client.call({ ...call, gas: limit }).then(() => null, (e) => refusalFor(e, name));
      // On a local chain it may fail in the contract: an app has to show that
      // too. But the node must be able to run it. One that cannot takes it all
      // the same and drops it later, and the next ones with it.
      const cannotRun = err && !err.more.data && /intrinsic|floor|initcode|insufficient funds/i.test(err.message);
      if (err && (!local || err.reason === "unreachable" || cannotRun)) throw err;
    }
    const signer = await account(wallet);
    let sent: { hash: Hex; nonce: number } | undefined;
    try {
      const txHash = await sendFrom(signer, { chainId, to, data, value: value.toString(), gas: limit.toString(), ...own }, guard, {
        rpcUrl: url,
        others: all.filter((u) => u !== url),
        fresh,
        timeout: patience(chainId).timeout,
        retries: patience(chainId).retryCount,
        signed: (hash, nonce) => { sent = { hash, nonce }; numbers.set(`${chainId} ${nonce}`, about.agent); },
      });
      if (await counted(client, wallet.address, sent!.nonce, local ? 2_000 : 15_000)) return { did: "sent", answer: { txHash } };
      return (await client.getTransaction({ hash: txHash }).catch(() => null)) ? { did: "sent", answer: { txHash } } : unclear(name, txHash);
    } catch (err) {
      if (!sent) return refuse(err);
      // It was signed and handed over. Only the network knows what became of it.
      const { hash } = sent;
      const said = howItSaid(err);
      if (await isKnown(hash, all, { twice: said === "closed" })) return { did: "sent", answer: { txHash: hash } };
      const refusal = refusalFor(err, name);
      // Only a clear no is one. An RPC can pass a transaction on and still
      // answer with an error of its own.
      if (said !== "open") {
        freeNumber(chainId, wallet.address, hash);
        throw refusal;
      }
      // A number of its own that is used up. One that kura chose can only be
      // used up by this very transaction.
      if (own.nonce !== undefined && /nonce (is )?too low/i.test(refusal.message)) throw refusal;
      if (refusal.silent) silent.set(queue, performance.now());
      return unclear(name, hash);
    }
  };
  return inTurn(queue, name, async () => {
    let first: unknown;
    for (const url of urls) {
      try {
        return await through(url);
      } catch (err) {
        first ??= err;
        // Nothing went out, and this address had nothing to say about it.
        if (!(err instanceof Refusal) || err.reason !== "unreachable") throw err;
      }
    }
    throw first;
  });
}

const unclear = (network: string, txHash: Hex): Done => ({
  did: "sent",
  answer: { txHash, reason: "unclear", error: `${network} did not confirm that it took this transaction: look the hash up, do not send it again` },
});

// Until the network counts it, the next transaction would get the same number.
async function counted(client: PublicClient, address: Address, nonce: number, most: number): Promise<boolean> {
  const deadline = Date.now() + most;
  while (Date.now() < deadline) {
    const next = await client.getTransactionCount({ address, blockTag: "pending" }).catch(() => 0);
    if (next > nonce) return true;
    await Bun.sleep(150);
  }
  return false;
}

// One transaction at a time per local node or network. When it stops answering, those that waited
// behind that one hear it at once.
const turns = new Map<string, Promise<unknown>>();
const silent = new Map<string, number>();
function inTurn<T>(queue: string, network: string, act: () => Promise<T>): Promise<T> {
  const came = performance.now();
  const turn = (turns.get(queue) ?? Promise.resolve()).then(async () => {
    if ((silent.get(queue) ?? 0) > came) throw new Refusal("unreachable", `${network} does not answer in time`);
    try {
      return await act();
    } catch (err) {
      if (err instanceof Refusal && err.silent) silent.set(queue, performance.now());
      throw err;
    }
  });
  turns.set(queue, turn.catch(() => {}));
  return turn;
}
