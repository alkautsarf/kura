import { expect, test } from "bun:test";
import { kickstartDaemon, type LaunchctlRunner } from "./launchd.ts";

const NEW = "gui/501/sh.brew.kura";
const OLD = "gui/501/homebrew.mxcl.kura";
const INIT = "gui/501/xyz.kura.daemon";

// Stands in for launchctl, so no test can touch a real service.
function fakeLaunchctl(loaded: string[]) {
  const calls: string[][] = [];
  const run: LaunchctlRunner = async (args) => {
    calls.push(args);
    const target = args.at(-1)!;
    return loaded.includes(target)
      ? { code: 0, stderr: "" }
      : { code: 113, stderr: `Could not find service "${target}"` };
  };
  return { calls, run };
}

test("uses the new label and never touches the old one when the new one is loaded", async () => {
  const { calls, run } = fakeLaunchctl([NEW, OLD]);
  expect(await kickstartDaemon(501, run)).toEqual({ ok: true, label: "sh.brew.kura" });
  expect(calls).toEqual([["kickstart", "-k", NEW]]);
});

test("falls back to the old label when only that one is loaded", async () => {
  const { calls, run } = fakeLaunchctl([OLD]);
  expect(await kickstartDaemon(501, run)).toEqual({ ok: true, label: "homebrew.mxcl.kura" });
  expect(calls).toEqual([["kickstart", "-k", NEW], ["kickstart", "-k", OLD]]);
});

test("restarts the daemon that kura init installed without brew", async () => {
  const { run } = fakeLaunchctl([INIT]);
  expect(await kickstartDaemon(501, run)).toEqual({ ok: true, label: "xyz.kura.daemon" });
});

test("reports the error for each label when none is loaded", async () => {
  const { run } = fakeLaunchctl([]);
  expect(await kickstartDaemon(501, run)).toEqual({
    ok: false,
    errors: [
      { label: "sh.brew.kura", stderr: `Could not find service "${NEW}"` },
      { label: "homebrew.mxcl.kura", stderr: `Could not find service "${OLD}"` },
      { label: "xyz.kura.daemon", stderr: `Could not find service "${INIT}"` },
    ],
  });
});
