// For the tests of the painters. The usual one:
//   test("the history", () => expect(faults((look) => paintHistory(look, data, {}))).toEqual([]));
// It paints at every size, in light and dark, with and without pictures, and says
// what is cut, laid over something else, hard to read, or not under exactly one pane.
import type { Canvas } from "./canvas.ts";
import { panes, under } from "./glass.ts";
import { BACKGROUND, contrast, mix, THROUGH, type CellSize, type Look, type Mode } from "./look.ts";
import { glyphs } from "./safe.ts";

export const CELL: CellSize = { w: 20, h: 56 };
export const SIZES: readonly (readonly [number, number])[] = [[48, 16], [60, 14], [60, 20], [72, 24], [77, 40], [78, 24], [80, 24], [80, 31], [90, 45], [100, 24], [100, 29], [100, 33], [120, 40], [130, 24], [130, 29], [153, 24], [153, 31], [192, 35], [220, 60]];
// Other grounds than his own must stay readable too.
const GROUNDS: [Mode, string][] = [["dark", BACKGROUND.dark], ["light", BACKGROUND.light], ["dark", "#1e1e2e"], ["light", "#faf4ed"]];
// What can stand behind his see-through window.
const BEHIND: Record<Mode, string[]> = { dark: ["#080c13", "#34383e", "#6b5a45"], light: ["#cfd3d8", "#8f9296", "#505256", "#ffffff"] };

export const lookOf = (width: number, height: number, more: Partial<Look> = {}): Look => ({ mode: "dark", bg: BACKGROUND[more.mode ?? "dark"], width, height, open: true, ...more });
// `solid`: as an approval is painted, with no pictures.
export function looks(solid = false): Look[] {
  return SIZES.flatMap(([w, h]) => GROUNDS.flatMap(([mode, bg]) => {
    const look = lookOf(w, h, { mode, bg, open: !solid });
    return solid ? [look] : [look, { ...look, cell: CELL }, ...(bg === BACKGROUND[mode] ? [{ ...look, open: false }] : [])];
  }));
}

// Names and messages as somebody would send them who wants to break a row.
export const HOSTILE: readonly string[] = [
  "\x1b[31mred\x1b[0m", "\x1b]0;title\x07", "\x9b2J", "\x1b_Ga=d\x1b\\", "one\ntwo\r\nthree\tfour", "\0\x08\x7f",
  "\u202eCDSU", "US\u200bDC", "\u2066USDC\u2069", "\ufeffUSDC", "\u2800\u2800\u2800", "\u115f\u1160\u3164",
  "人民币稳定币", "コイン・トークン", "대한민국", "\u1112\u1161\u11ab", "👨‍👩‍👧‍👦 family", "🇮🇩🇺🇸", "👍🏽", "❤️", "1️⃣",
  "Z\u0301\u0302\u0303\u0304\u0305\u0306\u0307\u0308algo", "น้ำ", "क्षि", "\u{1f9ff}".repeat(80), "W".repeat(400), "a b ".repeat(200), "", " ",
];

const BLOCKS = new Set([..." ▄▀█■▟▙▜▛▘▝▖▗", ""]);
const seen = new Map<string, number>();
const between = (a: string, b: string): number => { const k = a + b; let v = seen.get(k); if (v === undefined) seen.set(k, v = contrast(a, b)); return v; };

// What the terminal shows, row by row, without the spaces at the end.
export const words = (cv: Canvas): string[] => cv.rows.map((r) => r.map((c) => c.ch).join("").trimEnd());

// What is wrong with one canvas.
export function wrong(cv: Canvas): string[] {
  const { look, p } = cv, out = new Set(cv.problems), glass = under(cv), list = panes(cv);
  if (cv.rows.length !== look.height || cv.rows.some((r) => r.length !== look.width)) out.add("another size than the window");
  if (!look.open && cv.pictures.length) out.add("a picture where everything is painted");
  for (const pic of cv.pictures) {
    if (pic.x < 0 || pic.y < 0 || pic.x + pic.cols > cv.w || pic.y + pic.rows > cv.h) out.add("a picture outside");
    for (let r = pic.y; r < pic.y + pic.rows; r++) for (let c = pic.x; c < pic.x + pic.cols; c++) if ((cv.rows[r]?.[c]?.ch ?? " ") !== " ") out.add("words under a picture");
  }
  const on = cv.rows.map((r) => r.map(() => [] as typeof list));
  for (const t of list) for (let y = t.y; y < t.y + t.rows; y++) for (let x = t.x; x < t.x + t.cols; x++) on[y]![x]!.push(t);
  cv.rows.forEach((row, y) => row.forEach((c, x) => {
    const own = on[y]![x]!;
    if (own.length !== (glass(c) ? 1 : 0)) out.add(`${own.length} panes at ${x},${y}`);
    if ((c.ch === "") !== (x > 0 && glyphs(row[x - 1]!.ch)[0]?.w === 2)) out.add(`half a character at ${x},${y}`);
    if (BLOCKS.has(c.ch)) return;
    const is = glyphs(c.ch);
    if (is.length !== 1 || is[0]!.ch !== c.ch) out.add(`more than a character at ${x},${y}`);
    const grounds = own[0] ? BEHIND[look.mode].map((g) => mix(g, own[0]!.color, own[0]!.alpha)) : c.bg ? [c.bg] : look.mode === "light" ? [look.bg, ...BEHIND.light] : [look.bg, THROUGH.dark];
    const least = Math.min(...grounds.map((g) => between(c.fg, g)));
    if (least < (c.fg === p.dim ? 3.5 : 4.5)) out.add(`${c.fg} on ${c.bg ?? "the ground"} is only ${least.toFixed(2)}`);
  }));
  return [...out];
}

// The same for a painter, at all sizes and in all colours. Each fault once, with the
// first place it was found at.
export function faults(paint: (look: Look) => Canvas, solid = false): string[] {
  const out = new Map<string, string>();
  for (const look of looks(solid)) for (const s of wrong(paint(look))) {
    const at = `${look.width}x${look.height} ${look.mode}${look.cell ? " with pictures" : look.open ? "" : " painted"}`;
    if (!out.has(s)) out.set(s, `${at}: ${s}`);
  }
  return [...out.values()];
}
