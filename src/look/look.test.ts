import { describe, expect, test, setDefaultTimeout } from "bun:test";
import { OptimizedBuffer, RGBA } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import { takeApart } from "./ask.ts";
import { Canvas } from "./canvas.ts";
import { CELL, faults, HOSTILE, lookOf, words, wrong } from "./check.ts";
import { code, codeSize, total } from "./figures.ts";
import { panes } from "./glass.ts";
import { days, master, type Listed } from "./lists.ts";
import { answer, beside, card, cards, page, pick, typed, type Keys, type Place } from "./parts.ts";
import { Pictures } from "./pictures.ts";
import { Flow, plain } from "./plain.ts";
import { qr } from "./qr.ts";
import { raster } from "./pictures.ts";
import { clip, glyphs, width, wrap } from "./safe.ts";
import { modeOf, type Look } from "./look.ts";
import { palette } from "./palette.ts";

// Every size and state is painted: a slow machine takes its time.
setDefaultTimeout(60_000);

const ADDRESS = "0x5A11E0000000000000000000000000000000Feed";
const at: Place = { wallet: "main", address: ADDRESS, watchOnly: false, network: "Base", coin: "ETH", test: false, asOf: "", toast: "" };
const KEYS: Keys = [["j k", "Move"], ["enter", "Open"], ["a", "Add"], ["d", "Remove"], ["o", "Open in explorer"], ["y", "Copy hash"], ["g", "Ask again"], ["esc", "Back"]];

const shown = (s: string) => glyphs(s).map((g) => g.ch).join("");
describe("text from outside", () => {
  test("one glyph is one or two cells, and nothing else can come out", () => {
    for (const s of HOSTILE) for (const g of glyphs(s)) {
      expect(g.ch).not.toMatch(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029]/u);
      expect(glyphs(g.ch)).toEqual([g]);
    }
  });
  test("is written out where it hides or moves something", () => {
    expect(shown("\x1b[31mred")).toBe("\\u001b[31mred");
    expect(shown("\u202eCDSU")).toBe("\\u202eCDSU");
    expect(shown("one\ntwo\tthree")).toBe("one two three");
    expect(shown("🇺🇸DT")).toBe("\\u{1f1fa}\\u{1f1f8}DT");
    expect(shown("👍🏽 ok")).toBe("👍 ok");
    expect(shown("é 人民 가")).toBe("é 人民 가");
    expect(width("人民")).toBe(4);
  });
  test("the renderer gives every character the same width", async () => {
    await createTestRenderer({ width: 10, height: 1 });
    const white = RGBA.fromHex("#ffffff"), none = RGBA.fromInts(0, 0, 0, 0), odd: string[] = [];
    for (const method of ["unicode", "wcwidth"] as const) {
      const buffer = OptimizedBuffer.create(10, 1, method), { char } = buffer.buffers;
      for (let n = 0xa1; n < 0x33480; n++) {
        const c = String.fromCodePoint(n);
        if (/\p{C}/u.test(c)) continue;
        for (const s of /[\p{Mn}\p{Me}]/u.test(c) ? [`a${c}`] : [c]) {
          const all = glyphs(s);
          if (all.length !== 1 || all[0]!.ch !== s.normalize("NFC")) continue;
          buffer.clear(none);
          buffer.drawText(`${all[0]!.ch}~`, 0, 0, white, none);
          if (char[all[0]!.w] !== 126) odd.push(n.toString(16));
        }
      }
    }
    expect(odd).toEqual([]);
  }, 30_000);
  test("clip and wrap keep to the cells they get", () => {
    for (const s of HOSTILE) for (const n of [4, 9, 31]) {
      expect(width(clip(s, n))).toBeLessThanOrEqual(n);
      for (const line of wrap(s, n)) expect(width(line)).toBeLessThanOrEqual(n);
      expect(shown(wrap(s, n).join(" ")).replaceAll(" ", "")).toBe(shown(wrap(s, 5000).join(" ")).replaceAll(" ", ""));
    }
    expect(wrap(ADDRESS, 30)).toEqual([ADDRESS.slice(0, 21), ADDRESS.slice(21)]);
  });
  test("cannot leave its row or stand on a neighbour by half", () => {
    for (const s of HOSTILE) {
      const cv = new Canvas(lookOf(20, 3));
      cv.text(2, 1, clip(s, 16), cv.p.text);
      expect(wrong(cv)).toEqual([]);
      expect(words(cv)[0]).toBe("");
      expect(words(cv)[2]).toBe("");
      cv.text(3, 1, "x", cv.p.text);
      expect(cv.rows[1]!.filter((c, x) => c.ch === "" && glyphs(cv.rows[1]![x - 1]!.ch)[0]!.w !== 2)).toEqual([]);
    }
  });
});

describe("the parts", () => {
  const list = Array.from({ length: 14 }, (_, n) => ({ day: `December ${26 - Math.floor(n / 3)}`, at: `1${n % 10}:05`, what: n % 5 ? "Swap on Uniswap V4" : "Send", name: n % 2 ? "no known name" : "studio.eth" }));
  type Entry = (typeof list)[number];
  const listed = (more: Partial<Listed<Entry>> = {}): Listed<Entry> => ({
    title: "History", place: at, keys: KEYS, list, on: 4, none: "Nothing happened here yet.", stacked: 10,
    paint: (pg, i, y, last, on) => void days(pg, i, y, last, list, (e) => e.day, on, (e, r) => { const x = pg.cv.right(i.r, r, "-25 USDC", pg.p.text); pg.cv.text(pg.cv.text(i.l, r, e.at, pg.cv.tone(i.l, r) === pg.p.field ? pg.p.second : pg.p.dim) + 3, r, clip(e.what, x - i.l - 10), pg.p.text); }),
    about: (e) => ({ title: e.what, mark: { s: "waiting", kind: "waiting" }, rows: [{ label: "To", value: ADDRESS, more: e.name }, { label: "When", value: `${e.day}, ${e.at}`, more: "not in a block yet" }] }),
    line: (e) => ({ s: `${e.at}  ${e.what}`, right: "-25 USDC" }), day: (e) => e.day, ...more,
  });
  test("a list and its entry at every size", () => {
    for (const on of [0, 4, 13]) expect(faults((look) => master(look, listed({ on })))).toEqual([]);
    expect(faults((look) => master(look, listed({ short: 5, note: "The history is only partly there." })))).toEqual([]);
  });
  test("a free row stands between a long list and what is said under it", () => {
    for (let on = 0; on < 14; on++) for (let h = 24; h < 40; h++) {
      const rows = words(master(lookOf(153, h), listed({ on }))).map((l) => l.slice(0, 80).trim()), at = rows.findIndex((l) => l.includes("more below"));
      if (at > 0 && h >= 29) expect([on, h, rows[at - 1]]).toEqual([on, h, ""]);
      expect(rows.filter((l) => /^1\d:05/.test(l)).length).toBeGreaterThan(3);
    }
  });
  test("an empty list says why", () => {
    const empty = (look: Look) => master(look, listed({ list: [] }));
    expect(faults(empty)).toEqual([]);
    expect(words(empty(lookOf(153, 31))).join()).toContain("Nothing happened here yet.");
    expect(words(empty(lookOf(60, 20))).join()).toContain("Nothing happened here yet.");
  });
  test("where he is stays on the screen, with its marks", () => {
    const place = { ...at, wallet: "a wallet with quite a long name for once", network: "Sepolia", test: true, asOf: "14:10", toast: "copied 0x5A11...Feed" };
    const paint = (look: Look) => master(look, listed({ place }));
    expect(faults(paint)).toEqual([]);
    for (const [w, h] of [[153, 31], [80, 24], [60, 20]] as const) for (const says of ["Sepolia", "test coins", "as of 14:10", "copied 0x5A11...Feed"]) expect(words(paint(lookOf(w, h))).join()).toContain(says);
  });
  test("names from outside in every place", () => {
    for (const s of HOSTILE) {
      const own = listed({ place: { ...at, wallet: s, network: s, asOf: "14:10" }, about: () => ({ title: s, rows: [{ label: "To", value: ADDRESS, more: clip(s, 60) }] }), line: () => ({ s: clip(s, 80) }) });
      for (const [w, h] of [[153, 31], [80, 24], [60, 20]] as const) expect(wrong(master(lookOf(w, h, { cell: CELL }), own))).toEqual([]);
    }
  });
  const form = (look: Look): Canvas => {
    if (!cards(look)) return plain(look, new Flow().add("Amount", "second").add("0.25", "text", { field: "amount", row: 0, right: "you have 1.2084" }), KEYS, { row: 0, place: at });
    const pg = page(look, KEYS), [a, b] = beside(pg.body, Math.floor(pg.body.w / 2)), i = card(pg, a, pg.p.hero), j = card(pg, b, pg.p.quiet);
    const y = typed(pg, i, i.t, { id: "amount", label: "Amount", value: "0.25", more: "you have 1.2084", on: true });
    typed(pg, i, y + 1, { id: "to", label: "To", value: "", hint: "a name or an address", on: false });
    total(pg.cv, j.l, j.t, "$4,218.64", j.w);
    pick(pg, j.box, j.t + 5);
    pg.cv.text(j.l, j.t + 5, "the one he is on", pg.p.text);
    answer(pg, j.l, j.t + 8, 24, "enter", "Look it over", true);
    return pg.cv;
  };
  test("fields, the total and answers at every size", () => {
    expect(faults(form)).toEqual([]);
    expect(form(lookOf(153, 31)).fields.map((f) => f.id)).toEqual(["amount", "to"]);
    expect(form(lookOf(60, 20)).fields.map((f) => f.id)).toEqual(["amount"]);
  });
  test("a long value in a field shows its end", () => {
    const cv = new Canvas(lookOf(20, 1));
    cv.field("key", 1, 0, 10, ADDRESS);
    expect(words(cv)[0]).toBe(` ${ADDRESS.slice(-9)}`);
  });
  test("the total stands there when it cannot be large", () => {
    for (const s of ["-$3.10", "$1,234,567,890,123.45", "?"]) for (const look of [lookOf(40, 4), lookOf(40, 4, { cell: CELL })]) {
      const cv = new Canvas(look);
      total(cv, 0, 0, s, 38);
      expect(words(cv).join()).toContain(s);
    }
  });
  test("a painted look has no pictures and no open ground", () => {
    const cv = form(lookOf(153, 31, { open: false }));
    expect([cv.pictures.length, panes(cv).length]).toEqual([0, 0]);
    expect(cv.rows.flat().every((c) => c.bg)).toBe(true);
  });
  test("on a ground between light and dark all words can be read", () => {
    const his = ["#000000", "#000815", "#1e1e2e", "#282a36", "#002b36", "#faf4ed", "#fdf6e3", "#ffffff"], between = ["#3b4252", "#555555", "#7f7f7f", "#0000ff", "#ff0000", "#008000", "#818181", "#999999", "#c0c0c0"];
    for (const bg of [...his, ...between]) for (const [w, h] of [[153, 31], [80, 24], [60, 20]] as const) for (const more of [{ open: false }, {}, ...(his.includes(bg) ? [] : [{ cell: CELL }])]) expect([bg, w, ...wrong(form(lookOf(w, h, { bg, mode: modeOf(bg), ...more })))]).toEqual([bg, w]);
    // One that is dark or light enough stays his.
    for (const bg of his) expect(palette({ mode: modeOf(bg), bg }).ground).toBe(bg);
  });
  test("a faulty canvas is noticed", () => {
    const cv = new Canvas(lookOf(10, 2));
    cv.text(0, 0, "over", cv.p.text);
    cv.text(2, 0, "it", cv.p.text);
    cv.text(5, 1, "too long", cv.p.text);
    cv.text(0, 1, "pale", "#111111");
    expect(wrong(cv).map((s) => s.split(" ").slice(0, 1).join())).toEqual(["overlap", "cut", "#111111"]);
  });
});

describe("the code", () => {
  test("has the marks a camera looks for, and refuses what does not fit", () => {
    const m = qr(ADDRESS), eye = (r: number, c: number) => [0, 6].every((n) => m[r + n]!.slice(c, c + 7).every(Boolean)) && m[r + 3]![c + 3];
    expect([m.length, eye(0, 0), eye(0, 22), eye(22, 0)]).toEqual([29, true, true, true]);
    expect(() => qr("x".repeat(43))).toThrow();
  });
  test("out of cells it is the same code as the picture", () => {
    const cv = new Canvas(lookOf(60, 24)), size = codeSize(undefined, 60, 24)!;
    code(cv, 0, 0, ADDRESS, size);
    const dark = (r: number, c: number) => { const cell = cv.rows[r >> 1]![c]!; return (cell.ch === "▀" && !(r & 1) ? cell.fg : cell.bg) === "#101828"; };
    const pic = raster({ kind: "code", text: ADDRESS, x: 0, y: 0, cols: 37, rows: 37 }, { w: 1, h: 1 });
    for (let r = 0; r < 37; r++) for (let c = 0; c < 37; c++) expect(dark(r, c)).toBe(pic.data[(r * 37 + c) * 4] === 16);
    expect(codeSize(undefined, 30, 30)).toBeUndefined();
  });
});

// Follows what is written, as a terminal would.
class Terminal {
  sent = new Set<string>(); on = new Map<string, string>(); sends = 0; faults: string[] = [];
  private at = "";
  read(s: string): void {
    for (const m of s.matchAll(/\x1b\[(\d+);(\d+)H|\x1b_G([^;\x1b]*)[^\x1b]*\x1b\\/g)) {
      if (m[1]) { this.at = `${Number(m[2]) - 1},${Number(m[1]) - 1}`; continue; }
      const k = Object.fromEntries(m[3]!.split(",").map((x) => x.split("="))) as Record<string, string>;
      if (k.a === "t") { this.sent.add(k.i!); this.sends++; }
      else if (k.a === "p") { if (!this.sent.has(k.i!)) this.faults.push(`not sent: ${m[3]}`); this.on.set(`${k.i}/${k.p}`, `${this.at} ${k.c}x${k.r}`); }
      else if (k.d === "i") { if (!this.on.delete(`${k.i}/${k.p}`)) this.faults.push(`not there: ${m[3]}`); }
      else if (k.d === "I") { this.sent.delete(k.i!); for (const p of [...this.on.keys()]) if (p.startsWith(`${k.i}/`)) this.on.delete(p); }
    }
  }
}
describe("pictures", () => {
  const screen = (n: number, look: Look) => {
    const pg = page(look, KEYS), [a, b] = beside(pg.body, 40 + n * 3), i = card(pg, a, pg.p.hero);
    card(pg, b, pg.p.quiet);
    pick(pg, a, i.t + 5 + n);
    if (n % 2) total(pg.cv, i.l, i.t, `$${n}.50`, i.w);
    return [...panes(pg.cv), ...pg.cv.pictures];
  };
  test("are sent once, only placed after that, and leave with their screen", () => {
    const pictures = new Pictures(), term = new Terminal();
    const show = (n: number, look = lookOf(153, 31, { cell: CELL })) => {
      const list = screen(n, look), before = term.sends;
      term.read(pictures.draw(list, look.cell, look.width, look.height));
      expect([...term.on.values()].sort()).toEqual(list.map((p) => `${p.x},${p.y} ${p.cols}x${p.rows}`).sort());
      return term.sends - before;
    };
    expect(show(0)).toBeGreaterThan(0);
    expect(pictures.draw(screen(0, lookOf(153, 31, { cell: CELL })), CELL, 153, 31)).toBe("");
    expect(show(2)).toBe(0);
    expect(show(1)).toBe(1);
    show(0);
    expect(show(1)).toBe(0);
    // Another size: all anew.
    expect(show(1, lookOf(140, 31, { cell: CELL }))).toBeGreaterThan(1);
    expect(show(1, lookOf(140, 31, { cell: { w: 10, h: 28 } }))).toBeGreaterThan(1);
    // Many totals do not pile up.
    for (let n = 1; n < 30; n += 2) show(n % 20, lookOf(153, 31, { cell: CELL }));
    expect(term.sent.size).toBeLessThan(40);
    term.read(pictures.draw([], CELL, 153, 31));
    expect(term.on.size).toBe(0);
    term.read(pictures.forget() + pictures.clear());
    expect([term.sent.size, term.on.size, term.faults]).toEqual([0, 0, []]);
    expect(pictures.clear()).toBe("");
  });
});

describe("what the terminal says", () => {
  test("is taken out of what he typed", () => {
    const { told, done, rest } = takeApart("s\x1b]11;rgb:0000/0808/1515\x1b\\\x1b_Gi=1;OK\x1b\\h\x1b[6;56;20t\x1b[?62;4c\x1b[A");
    expect(told).toEqual({ bg: "#000815", cell: { w: 20, h: 56 }, pictures: true });
    expect([done, rest]).toEqual([true, "sh\x1b[A"]);
  });
  test("a refused picture is no picture, and half an answer stays", () => {
    expect(takeApart("\x1b_Gi=1;ENOTSUP:no\x1b\\\x1b]11;rgb:ff/ff/ff\x07").told).toEqual({ bg: "#ffffff", pictures: false });
    expect(takeApart("\x1b]11;rgb:00")).toEqual({ told: {}, done: false, rest: "\x1b]11;rgb:00" });
  });
});
