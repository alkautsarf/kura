import { spawn } from "bun";

// Homebrew 6.0.22+ names the service sh.brew.<formula>; older versions used
// homebrew.mxcl.<formula>. An install keeps its old label until the service
// is next restarted through brew, so both can be live in the wild.
// xyz.kura.daemon is the plist `kura init` writes for installs without brew.
export const DAEMON_LABELS = ["sh.brew.kura", "homebrew.mxcl.kura", "xyz.kura.daemon"] as const;

export interface LaunchctlResult {
  code: number;
  stderr: string;
}

export type LaunchctlRunner = (args: string[]) => Promise<LaunchctlResult>;

export type KickstartResult =
  | { ok: true; label: string }
  | { ok: false; errors: { label: string; stderr: string }[] };

async function runLaunchctl(args: string[]): Promise<LaunchctlResult> {
  const proc = spawn({ cmd: ["launchctl", ...args], stdout: "ignore", stderr: "pipe" });
  const stderr = (await new Response(proc.stderr).text()).trim();
  return { code: await proc.exited, stderr };
}

// Restart the launchd-managed daemon under the first label launchd accepts.
export async function kickstartDaemon(
  uid: number,
  launchctl: LaunchctlRunner = runLaunchctl,
): Promise<KickstartResult> {
  const errors: { label: string; stderr: string }[] = [];
  for (const label of DAEMON_LABELS) {
    const { code, stderr } = await launchctl(["kickstart", "-k", `gui/${uid}/${label}`]);
    if (code === 0) return { ok: true, label };
    errors.push({ label, stderr });
  }
  return { ok: false, errors };
}
