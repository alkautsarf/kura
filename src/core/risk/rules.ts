import type { Rule } from "./engine.ts";
import { getKnownChain } from "../chains.ts";

export const ruleSimulationFails: Rule = (ctx) => {
  if (!ctx.simulation) return null;
  if (ctx.simulation.ok) return null;
  // Chains without Tenderly support (rpc-only) cannot be simulated; surface
  // that as a "review" hint instead of "danger" so an honest send on a hot
  // chain doesn't get the scariest badge.
  const chain = getKnownChain(ctx.chainId);
  const noSim = chain?.capabilities.simulation === "rpc-only";
  return {
    id: "sim-failed",
    level: noSim ? "review" : "danger",
    message: noSim
      ? "no simulation available for this chain"
      : `simulation failed${ctx.simulation.reason ? `: ${ctx.simulation.reason}` : ""}`,
    detail: { reason: ctx.simulation.reason, noSim },
  };
};

export const rulePhishingBlocked: Rule = (ctx) => {
  const v = ctx.external?.phishing;
  if (v === "blocked") {
    return {
      id: "phishing-blocked",
      level: "danger",
      message: `origin ${ctx.origin ?? "?"} on phishing blocklist`,
    };
  }
  if (v === "fuzzy") {
    return {
      id: "phishing-fuzzy",
      level: "review",
      message: `origin ${ctx.origin ?? "?"} matches phishing fuzzy list`,
    };
  }
  return null;
};

export const ruleAddressFlags: Rule = (ctx) => {
  const flags = ctx.external?.addressFlags;
  if (!flags || flags.length === 0) return null;
  return {
    id: "address-flagged",
    level: "danger",
    message: `recipient flagged: ${flags.join(", ")}`,
    detail: { flags },
  };
};

export const ruleTokenFlags: Rule = (ctx) => {
  const flags = ctx.external?.tokenFlags;
  if (!flags || flags.length === 0) return null;
  const dangerKeys = ["honeypot", "blacklisted", "fakeToken", "cannotSellAll"];
  const isDanger = flags.some((f) => dangerKeys.includes(f));
  return {
    id: "token-flagged",
    level: isDanger ? "danger" : "review",
    message: `token flagged: ${flags.join(", ")}`,
    detail: { flags },
  };
};

export const ruleSpenderFlags: Rule = (ctx) => {
  const flags = ctx.external?.spenderFlags;
  if (!flags || flags.length === 0) return null;
  return {
    id: "spender-flagged",
    level: "danger",
    message: `spender flagged: ${flags.join(", ")}`,
    detail: { flags },
  };
};

export const ruleSpenderIsPlainAddress: Rule = (ctx) => {
  if (!ctx.external?.spenderIsEoa || ctx.allows === "none") return null;
  return {
    id: "approve-to-eoa",
    level: "danger",
    message: "the spender is a plain address, not a contract",
  };
};

export const ruleAllows: Rule = (ctx) => {
  switch (ctx.allows) {
    case "unlimited": return { id: "unlimited-approval", level: "review", message: "lets the spender take an unlimited amount" };
    case "unknown": return { id: "unknown-approval", level: "review", message: "how much this allows cannot be read" };
    case "transfer": return { id: "signed-transfer", level: "review", message: "whoever has this signature can send these tokens" };
    default: return null;
  }
};

export const ruleAmountAboveThreshold: Rule = (ctx) => {
  const usd = ctx.amountUsd;
  if (usd === undefined) return null;
  if (usd <= ctx.config.safeThresholdUsd) return null;
  return {
    id: "amount-above-threshold",
    level: "review",
    message: `amount $${usd.toFixed(2)} above safe threshold $${ctx.config.safeThresholdUsd}`,
  };
};

export const ruleNewRecipient: Rule = (ctx) => {
  if (ctx.kind !== "send") return null;
  const to = ctx.recipient ?? ctx.to;
  if (!to || ctx.config.knownRecipients?.has(to.toLowerCase())) return null;
  return {
    id: "new-recipient",
    level: "review",
    message: "first time sending to this address",
  };
};

export const ruleDappNotVerified: Rule = (ctx) => {
  if (ctx.kind !== "connect") return null;
  if (ctx.external?.dappVerified) return null;
  return {
    id: "dapp-not-verified",
    level: "review",
    message: `${ctx.origin ?? "origin"} not in DefiLlama verified set`,
  };
};

export const DEFAULT_RULES: Rule[] = [
  ruleSimulationFails,
  rulePhishingBlocked,
  ruleAddressFlags,
  ruleTokenFlags,
  ruleSpenderFlags,
  ruleSpenderIsPlainAddress,
  ruleAllows,
  ruleAmountAboveThreshold,
  ruleNewRecipient,
  ruleDappNotVerified,
];
