// What the terminal says about itself, asked once before the first screen: its
// background, whether it draws pictures, how large a cell is. Its answers come in
// on the same way as his keys, so this takes them apart: nothing of an answer may
// reach a text field or the shell, and no key he pressed meanwhile is lost.
import type { CellSize } from "./look.ts";
import { APC } from "./pictures.ts";

export interface Told { bg?: string; cell?: CellSize; pictures?: boolean }
export const ASK_BG = "\x1b]11;?\x1b\\";
// A terminal that knows neither the pictures nor the size still answers the last one.
const ASK_PICTURES = APC("i=1,s=1,v=1,a=q,t=d,f=24", "AAAA");
const ASK_CELL = "\x1b[16t";
const ASK_LAST = "\x1b[c";
// A window that nobody has seen yet tells no background and a wrong cell: asked again
// as soon as it gets its size. tmux passes no pictures on.
export const askAgain = ({ pictures }: Told): string =>
  ASK_BG + (process.env.TMUX || pictures === false ? "" : (pictures ? "" : ASK_PICTURES) + ASK_CELL);

const BG = /\x1b\]11;rgb:([0-9a-f]{2,4})\/([0-9a-f]{2,4})\/([0-9a-f]{2,4})(?:\x07|\x1b\\)/i;
const CELL = /\x1b\[6;(\d+);(\d+)t/;
const PICTURES = /\x1b_Gi=1(?:,[^;\x1b]*)?;([^\x1b]*)\x1b\\/;
const LAST = /\x1b\[\?[\d;]*c/;

// Takes the answers out of what came in. What is left was typed.
export function takeApart(got: string): { told: Told; done: boolean; rest: string } {
  const told: Told = {};
  let done = false;
  const rest = got
    .replace(BG, (_, ...c: string[]) => { told.bg = `#${c.slice(0, 3).map((h) => h.slice(0, 2)).join("").toLowerCase()}`; return ""; })
    .replace(CELL, (_, h: string, w: string) => { if (Number(h) > 0 && Number(w) > 0) told.cell = { h: Number(h), w: Number(w) }; return ""; })
    .replace(PICTURES, (_, says: string) => { told.pictures = says === "OK"; return ""; })
    .replace(LAST, () => { done = true; return ""; });
  return { told, done, rest };
}

const MOST_MS = 300;
// A new pane often gets its real size only a moment after it was opened: the first
// screen waits for that, but no longer than this.
const SETTLE_MS = 90;

// Leaves stdin raw, so that nothing a slow terminal still says is echoed; the
// renderer takes over from here. `typed` goes to it with typeInto(); an approval
// throws it away instead, nothing typed before it was there may answer it.
export async function askTerminal(io: { stdin: NodeJS.ReadStream; stdout: NodeJS.WriteStream } = process): Promise<Told & { typed: string }> {
  const { stdin, stdout } = io;
  if (!stdin.isTTY || !stdout.isTTY) return { typed: "" };
  return new Promise((resolve) => {
    const began = Date.now();
    let got = "", sized = false, timer: ReturnType<typeof setTimeout>;
    const finish = () => {
      clearTimeout(timer);
      stdin.off("data", hear);
      stdout.off("resize", resized);
      stdin.pause();
      const { told, rest } = takeApart(got);
      resolve({ ...told, typed: rest });
    };
    const look = () => {
      clearTimeout(timer);
      const spent = Date.now() - began, wait = takeApart(got).done ? (sized ? 0 : SETTLE_MS - spent) : MOST_MS - spent;
      if (wait <= 0) finish(); else timer = setTimeout(look, wait);
    };
    const hear = (d: Buffer | string) => { got += d.toString(); look(); };
    const resized = () => { sized = true; look(); };
    stdin.setRawMode(true);
    stdin.on("data", hear);
    stdin.resume();
    stdout.on("resize", resized);
    // In tmux pictures would land beside their place.
    stdout.write(ASK_BG + (process.env.TMUX ? "" : ASK_PICTURES + ASK_CELL) + ASK_LAST);
    look();
  });
}

// Gives the renderer the keys that came before it was there.
export function typeInto(typed: string, stdin: NodeJS.ReadStream = process.stdin): void {
  if (typed) stdin.emit("data", Buffer.from(typed));
}
