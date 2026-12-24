import { expect, test } from "bun:test";
import "../testing/stand-ins.ts";
import { messageText, shortName, showInvisible } from "./message.ts";

test("characters that hide, turn or draw nothing are written out", () => {
  for (const code of [0x00, 0x1b, 0x9b, 0xad, 0x061c, 0x200b, 0x200d, 0x200e, 0x200f, 0x2028, 0x202e, 0x2060, 0x2066, 0x2800, 0x3164, 0xfe0f, 0xfeff]) {
    expect(showInvisible(`a${String.fromCodePoint(code)}b`)).toBe(`a\\u${code.toString(16).padStart(4, "0")}b`);
  }
  expect(showInvisible(`a${String.fromCodePoint(0xe0041)}b`)).toBe("a\\u{e0041}b");
  expect(shortName("US\u200bDC")).toBe("US\\u200bDC");
  expect(messageText("Pay\u200f me")).toBe("Pay\\u200f me");
});

test("line breaks, tabs, other scripts and emoji stay as they are", () => {
  for (const text of ["one\ntwo\tthree", "Bärbel, Łódź, 東京, привет, नमस्ते, עברית, العربية", "👍🏽 ❤️ 👩‍💻 👨‍👩‍👧 🏳️‍🌈 🕵️ 1️⃣"]) expect(showInvisible(text)).toBe(text);
});

test("a test without a home of its own does not run, wherever it is started from", () => {
  const { KURA_HOME: _, ...env } = process.env;
  const p = Bun.spawnSync([process.execPath, "-e", `await import(${JSON.stringify(new URL("./paths.ts", import.meta.url).pathname)})`], { env: { ...env, NODE_ENV: "test" }, stdout: "pipe", stderr: "pipe" });
  expect(p.exitCode).not.toBe(0);
  expect(p.stderr.toString()).toContain("a test needs a KURA_HOME of its own");
});
