import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { createSignal, Show } from "solid-js";
import { Canvas } from "./canvas.ts";
import { CELL, HOSTILE, lookOf, words } from "./check.ts";
import { askAgain } from "./ask.ts";
import type { Look } from "./look.ts";
import { card, page, typed } from "./parts.ts";
import { until } from "../testing/stand-ins.ts";
import { clip } from "./safe.ts";
import { createLook, Screen } from "./screen.tsx";
import { aside, Stage } from "./stage.ts";

const frameOf = (t: { captureCharFrame: () => string }) => t.captureCharFrame().split("\n").map((l) => l.trimEnd());
const BG = (hex: string) => `\x1b]11;rgb:${hex.match(/../g)!.map((h) => h + h).join("/")}\x1b\\`;

test("what is painted is what stands on the screen, also with text from outside", async () => {
  const paint = (look: Look) => {
    const cv = new Canvas(look);
    HOSTILE.forEach((s, y) => { cv.text(1, y, clip(s, 30), cv.p.text); cv.text(35, y, "|", cv.p.text); });
    return cv;
  };
  const cv = paint(lookOf(40, HOSTILE.length)), t = await testRender(() => <Screen canvas={cv} />, { width: 40, height: HOSTILE.length });
  await t.renderOnce();
  expect(frameOf(t).slice(0, HOSTILE.length)).toEqual(words(cv));
  t.renderer.destroy();
});

test("a field is typed into, the key that opens it is not, and others stay", async () => {
  const [on, setOn] = createSignal(false), [to, setTo] = createSignal("");
  const t = await testRender(() => {
    const look = createLook();
    const canvas = () => { const pg = page(look(), [["esc", "Back"]]), i = card(pg, pg.body, pg.p.quiet); const y = typed(pg, i, i.t, { id: "to", label: "To", value: to(), hint: "an address", on: on() }); typed(pg, i, y, { id: "token", label: "Token", value: "USDC", on: false }); return pg.cv; };
    return <Screen canvas={canvas()} inputs={{ to: { value: to(), set: setTo, on: on() } }} />;
  }, { width: 80, height: 24 });
  await t.renderOnce();
  expect(frameOf(t).join()).toContain("an address");
  setOn(true);
  t.mockInput.pressKey("s");
  await Bun.sleep(5);
  t.mockInput.pressKey("0");
  t.mockInput.pressKey("x");
  await Bun.sleep(5);
  await t.renderOnce();
  expect(to()).toBe("0x");
  expect(frameOf(t).join()).toMatch(/ 0x,.*USDC/);
  // What turns the direction of the line does not get in.
  await t.mockInput.pasteBracketedText("57\u202ed1\u2066");
  await Bun.sleep(5);
  expect(to()).toBe("0x57d1");
  t.renderer.destroy();
});

test("the look follows what the terminal says later", async () => {
  let look = () => lookOf(1, 1);
  const t = await testRender(() => { look = createLook({ bg: "#000815", pictures: true, cell: CELL }); return <box />; }, { width: 80, height: 24 });
  expect(look()).toEqual(lookOf(80, 24, { cell: CELL }));
  const before = look();
  t.renderer.stdin.emit("data", Buffer.from(BG("000815")));
  expect(look()).toBe(before);
  t.renderer.stdin.emit("data", Buffer.from(`${BG("ffffff")}\x1b[6;28;10t`));
  await Bun.sleep(5);
  expect(look()).toEqual(lookOf(80, 24, { mode: "light", cell: { w: 10, h: 28 } }));
  t.renderer.destroy();
});

test("a window that told nothing is asked again when it gets its size", async () => {
  const { TMUX } = process.env;
  try {
    delete process.env.TMUX;
    expect(askAgain({})).toMatch(/\]11;\?.*_Gi=1.*\[16t$/);
    expect(askAgain({ pictures: true })).toMatch(/\]11;\?[^G]*\[16t$/);
    expect(askAgain({ pictures: false })).toBe("\x1b]11;?\x1b\\");
    process.env.TMUX = "x";
    expect(askAgain({})).toBe("\x1b]11;?\x1b\\");
  } finally { if (TMUX === undefined) delete process.env.TMUX; else process.env.TMUX = TMUX; }
  let look = () => lookOf(1, 1);
  const t = await testRender(() => { look = createLook(); return <box />; }, { width: 80, height: 24 });
  expect(look().open).toBe(false);
  for (const s of [BG("000815"), "\x1b_Gi=1;OK\x1b\\", "\x1b[6;56;20t"]) t.renderer.stdin.emit("data", Buffer.from(s));
  await Bun.sleep(5);
  expect(look()).toEqual(lookOf(80, 24, { cell: CELL }));
  t.renderer.destroy();
});

test("pictures come in the step of their words, and go with them", async () => {
  const out: string[] = [], [there, setThere] = createSignal(true);
  const t = await testRender(() => <Show when={there()}><text>words</text></Show>, { width: 80, height: 24 });
  const stage = new Stage(t.renderer, (s) => void out.push(s)), pg = page(lookOf(80, 24, { cell: CELL }), [["esc", "Back"]]);
  card(pg, pg.body, pg.p.quiet);
  stage.show(pg.cv);
  await t.renderOnce();
  expect([out.length, out[0]!.startsWith("\x1b[?2026h"), out[0]!.includes("a=p"), out[1]]).toEqual([2, true, true, "\x1b[?2026l"]);
  await t.renderOnce();
  expect(out.length).toBe(2);
  // A canvas that has been replaced cannot take the next one away.
  stage.leave(new Canvas(lookOf(80, 24)));
  await t.renderOnce();
  expect(out.length).toBe(2);
  setThere(false);
  stage.leave(pg.cv);
  await t.renderOnce();
  expect(out[2]!.match(/a=d,d=i/g)!.length).toBe(out[0]!.match(/a=p/g)!.length);
  stage.clear();
  expect(out.at(-1)).toMatch(/^(\x1b_Ga=d,d=I[^\x1b]*\x1b\\)+$/);
  t.renderer.destroy();
});

test("a window made small and large again at once is written anew", async () => {
  const out: string[] = [], t = await testRender(() => <text>words</text>, { width: 80, height: 24 });
  const stage = new Stage(t.renderer, (s) => void out.push(s)), pg = page(lookOf(80, 24, { cell: CELL }), [["esc", "Back"]]);
  card(pg, pg.body, pg.p.quiet);
  stage.show(pg.cv);
  await t.renderOnce();
  const first = out[0]!.match(/a=p/g)!.length, listening = process.listenerCount("SIGWINCH");
  const native = t.renderer as unknown as { forceFullRepaintRequested: boolean; renderNative: () => void }, whole: boolean[] = [], real = native.renderNative.bind(t.renderer);
  native.renderNative = () => { whole.push(native.forceFullRepaintRequested); real(); };
  process.emit("SIGWINCH");
  process.emit("SIGWINCH");
  await until(async () => { await t.renderOnce(); return out.length > 2; }, "all of it again");
  await t.renderOnce();
  expect([out.length, out[2]!.match(/a=p/g)!.length, whole.filter(Boolean).length]).toEqual([4, first, 1]);
  t.renderer.destroy();
  expect(process.listenerCount("SIGWINCH")).toBeLessThan(listening);
});

test("the screen comes back after the terminal was lent", async () => {
  const cv = page(lookOf(80, 24), [["esc", "Back"]]).cv, t = await testRender(() => <Screen canvas={cv} />, { width: 80, height: 24 });
  expect(await aside(t.renderer, async () => "done")).toBe("done");
  await expect(aside(t.renderer, async () => { throw new Error("no"); })).rejects.toThrow("no");
  await t.renderOnce();
  expect(frameOf(t).join()).toContain("esc");
  t.renderer.destroy();
});
