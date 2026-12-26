// Text as cells. The one place that makes text from outside harmless: token
// names, sites, messages, reasons of a revert. What comes out has a known width in
// every terminal; anything else is written out as its number (\u202e), so nothing
// is hidden, and no text can move a row or write an escape sequence.
// Measure with width(), never with .length.
import { showInvisible, writtenOut } from "../core/message.ts";

export interface Glyph { ch: string; w: 1 | 2 }

const PLAIN = /^[\x20-\x7e]*$/;
// Terminals, and versions of Bun, do not agree how wide these are, or join them with what follows.
const UNSURE = /[\p{C}\p{Z}\p{M}\u0d4e\u0e33\u0eb3\u1100-\u11ff\ua960-\ua97f\ud7b0-\ud7ff\u203c\u2049\u2622\u2623\u269b\u26a0\u26d1\u2630-\u2637\u268a-\u268f\u2760-\u2767\u31e4\u31e5\u4dc0-\u4dff\u{16ff0}-\u{16fff}\u{1f6d8}\u{1fa8a}\u{1fa8e}\u{1fac8}\u{1facd}\u{1faea}\u{1faef}]/u;
// Beyond the first 65536 characters only these have one width everywhere.
const FAR = /[\p{Emoji_Presentation}\p{Script=Han}]/u;
// Accents belong to the letter before them. A pile of them does not.
const MARKED = /^.(?:(?![\u1acf-\u1aff\u{10000}-\u{10ffff}])[\p{Mn}\p{Me}]){1,3}$/u;
// Inside an emoji these only choose how it is drawn.
const JOINT = /[\u200d\ufe0f\u{1f3fb}-\u{1f3ff}]/u;

function wide(c: string): 0 | 1 | 2 {
  const code = c.codePointAt(0)!;
  if (UNSURE.test(c)) return 0;
  const w = Bun.stringWidth(c);
  return code > 0xffff ? (w === 2 && FAR.test(c) ? 2 : 0) : w === 1 || w === 2 ? w : 0;
}

const letters = new Intl.Segmenter("en", { granularity: "grapheme" });
function glyphsOf(text: string): Glyph[] {
  if (PLAIN.test(text)) return [...text].map((ch) => ({ ch, w: 1 }));
  const out: Glyph[] = [];
  const add = (c: string) => {
    const w = c === " " ? 1 : wide(c);
    if (w) out.push({ ch: c, w });
    else for (const ch of writtenOut(c)) out.push({ ch, w: 1 });
  };
  for (const { segment } of letters.segment(showInvisible(text.normalize("NFC").replace(/[\n\t\p{Zs}]/gu, " ")))) {
    const all = [...segment], emoji = /[\p{Extended_Pictographic}0-9#*]/u.test(all[0]!);
    const parts = emoji ? all.filter((c, n) => !n || !JOINT.test(c)) : all, w = wide(parts[0]!);
    if (w && MARKED.test(parts.join(""))) out.push({ ch: parts.join(""), w });
    else if (emoji || parts.length === 1) parts.forEach(add);
    // Two letters that become one: as numbers, so that nothing joins them again.
    else for (const c of parts) for (const ch of PLAIN.test(c) ? c : writtenOut(c)) out.push({ ch, w: 1 });
  }
  return out;
}

const known = new Map<string, Glyph[]>();
export function glyphs(text: string): Glyph[] {
  let got = known.get(text);
  if (!got) {
    if (known.size > 4000) known.clear();
    known.set(text, got = glyphsOf(text));
  }
  return got;
}
// How many cells a text takes.
export const width = (text: string): number => (PLAIN.test(text) ? text.length : glyphs(text).reduce((n, g) => n + g.w, 0));

// The first part of a text that fits into `n` cells.
function head(text: string, n: number): string {
  let used = 0, out = "";
  for (const g of glyphs(text)) { if (used + g.w > n) break; used += g.w; out += g.ch; }
  return out;
}
// Text that does not fit loses its end. An address, a site or an amount must
// never get here: those are wrapped, or shown in another place.
export const clip = (text: string, n: number): string => (width(text) <= n ? text : `${head(text, Math.max(0, n - 3)).trimEnd()}${"...".slice(0, Math.max(0, n))}`);

// Breaks words into lines; what has no space in it is broken where it must be.
export function wrap(text: string, w: number): string[] {
  const out: string[] = [], room = Math.max(1, w);
  for (const line of text.replaceAll("\t", "    ").split(/\r\n|\n/)) {
    let now = "";
    for (let word of line.split(" ")) {
      if (now && width(now) + 1 + width(word) > room) { out.push(now); now = ""; }
      if (width(word) > room) {
        // As cells, so that a character that is written out breaks like any other.
        const all = glyphs(word).map((g) => g.ch);
        const size = width(word), part = Math.max(2, Math.ceil(size / Math.ceil(size / room)));
        let piece = "";
        // An address or a hash falls into equal parts.
        for (const ch of all) { if (piece && width(piece) + width(ch) > Math.min(part, room)) { out.push(piece); piece = ""; } piece += ch; }
        word = piece;
      }
      now = now ? `${now} ${word}` : word;
    }
    out.push(now);
  }
  return out;
}
