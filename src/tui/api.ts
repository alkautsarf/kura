// The daemon, as the views ask it.
import { getConfig } from "../core/config.ts";
import { getOrCreateSecret } from "../core/secret.ts";

interface ApiClient {
  base: string;
  secret: string;
}

let api: ApiClient | null = null;

export async function client(): Promise<ApiClient> {
  if (!api) {
    const cfg = await getConfig();
    api = {
      base: `https://${cfg.daemonHost}:${cfg.daemonPort}`,
      secret: await getOrCreateSecret(),
    };
  }
  return api;
}
// For tests: the next question looks up again where the daemon is.
export function forgetClient(): void { api = null; }

export const tlsOpts = { tls: { rejectUnauthorized: false } } as RequestInit & { tls?: { rejectUnauthorized: boolean } };

export async function get<T>(path: string): Promise<T> {
  const c = await client();
  const resp = await fetch(`${c.base}${path}`, { ...tlsOpts, headers: { "X-Kura-Key": c.secret } });
  if (!resp.ok) throw new Error(`${resp.status}: ${(await resp.text()).slice(0, 200)}`);
  return resp.json() as Promise<T>;
}

export async function getSignal<T>(path: string, signal: AbortSignal): Promise<T> {
  const c = await client();
  const resp = await fetch(`${c.base}${path}`, { ...tlsOpts, headers: { "X-Kura-Key": c.secret }, signal });
  if (!resp.ok) throw new Error(`${resp.status}: ${(await resp.text()).slice(0, 200)}`);
  return resp.json() as Promise<T>;
}

export async function post<T>(path: string, body: unknown, more: RequestInit = {}): Promise<T> {
  const c = await client();
  const resp = await fetch(`${c.base}${path}`, {
    ...tlsOpts,
    ...more,
    method: "POST",
    headers: { "X-Kura-Key": c.secret, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!resp.ok) throw new Error(`${resp.status}: ${(await resp.text()).slice(0, 200)}`);
  return resp.json() as Promise<T>;
}

export async function del<T>(path: string): Promise<T> {
  const c = await client();
  const resp = await fetch(`${c.base}${path}`, { ...tlsOpts, method: "DELETE", headers: { "X-Kura-Key": c.secret } });
  if (!resp.ok) throw new Error(`${resp.status}: ${(await resp.text()).slice(0, 200)}`);
  return resp.json() as Promise<T>;
}

const nameCache = new Map<string, string | null>();
export async function reverseLookup(addr: string): Promise<string | null> {
  const key = addr.toLowerCase();
  if (nameCache.has(key)) return nameCache.get(key)!;
  try {
    const r = await get<{ input: string; address: string | null; source: string }>(`/resolve?name=${addr}`);
    if (r.source === "address") {
      nameCache.set(key, null);
      return null;
    }
  } catch {
    // ignore
  }
  nameCache.set(key, null);
  return null;
}

interface RpcResult<T> { result?: T; error?: { message: string } }
export async function rpcCall<T>(chainId: number, method: string, params: unknown[]): Promise<T | null> {
  try {
    const r = await post<RpcResult<T>>(`/rpc?chain=${chainId}`, { method, params });
    return (r.result ?? null) as T | null;
  } catch {
    return null;
  }
}
