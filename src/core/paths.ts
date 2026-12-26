import { homedir } from "node:os";
import { join } from "node:path";

// A test names a home of its own (src/testing/stand-ins.ts), wherever it is
// started from, or it does not run.
if (process.env.NODE_ENV === "test" && !process.env.KURA_HOME) {
  throw new Error("a test needs a KURA_HOME of its own: run `bun test src` from the root of the repo");
}

export const KURA_HOME = process.env.KURA_HOME ?? join(homedir(), ".kura");

export const PATH_CONFIG = join(KURA_HOME, "config.toml");
export const PATH_CHAINS = join(KURA_HOME, "chains.toml");
// Runtime RPC routing (provider choice + per-chain URL overrides). Re-read by
// the daemon whenever its mtime changes, so swapping RPCs needs no release.
export const PATH_RPC = join(KURA_HOME, "rpc.toml");
export const PATH_STATE = join(KURA_HOME, "state.json");
export const PATH_POLICY = join(KURA_HOME, "policy.json");
export const PATH_AGENTS = join(KURA_HOME, "agents.json");
export const PATH_AGENTS_LOG = join(KURA_HOME, "agents.jsonl");
export const PATH_AUDIT = join(KURA_HOME, "audit.jsonl");
export const PATH_SECRET = join(KURA_HOME, "secret");
export const PATH_TLS_CERT = join(KURA_HOME, "tls.cert.pem");
export const PATH_TLS_KEY = join(KURA_HOME, "tls.key.pem");
// Which tokens each wallet has, as last heard.
export const PATH_TOKENS = join(KURA_HOME, "cache", "tokens.json");
export const PATH_DAPPS_CACHE = join(KURA_HOME, "cache", "dapps.json");
export const PATH_PHISHING_CACHE = join(KURA_HOME, "cache", "phishing.json");

export const QUTEBROWSER_LEGACY = join(homedir(), ".qutebrowser", "greasemonkey");
export const QUTEBROWSER_XDG = join(homedir(), ".config", "qutebrowser", "greasemonkey");
