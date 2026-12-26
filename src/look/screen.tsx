// The way of a canvas onto the terminal, and the look the painters need:
//   const look = createLook(told);
//   const canvas = createMemo(() => paintHome(look(), data(), state()));
//   return <Screen canvas={canvas()} />;
// A screen fills the whole window. Words and pictures come in one step (stage.ts).
import { RGBA, type OptimizedBuffer } from "@opentui/core";
import { useRenderer, useTerminalDimensions } from "@opentui/solid";
import { createEffect, createMemo, createSignal, For, onCleanup, Show, type Accessor, type JSX } from "solid-js";
import { ASK_BG, askAgain, takeApart, type Told } from "./ask.ts";
import type { Canvas, Field } from "./canvas.ts";
import { under } from "./glass.ts";
import { BACKGROUND, modeOf, type Look } from "./look.ts";
import { stageOf } from "./stage.ts";

// The look of this terminal, right again after every resize, and when he comes back
// to the window: the colours of the terminal can be others by then. `solid`: everything
// painted and no pictures, for approvals.
export function createLook(told: Told = {}, solid = false): Accessor<Look> {
  const renderer = useRenderer(), size = useTerminalDimensions();
  const [now, setNow] = createSignal<Told>(told);
  // Late answers, and those after a resize: larger letters make larger cells.
  const hear = (s: string): boolean => {
    const { told: more, rest } = takeApart(s);
    if (rest === s || !(more.bg || more.cell || more.pictures !== undefined)) return false;
    setNow((t) => {
      const next = { ...t, ...more };
      return next.bg === t.bg && next.pictures === t.pictures && next.cell?.w === t.cell?.w && next.cell?.h === t.cell?.h ? t : next;
    });
    return true;
  };
  const ask = () => { if (!solid) process.stdout.write(askAgain(now())); };
  const back = () => { if (!solid) process.stdout.write(ASK_BG); };
  renderer.prependInputHandler(hear);
  renderer.on("resize", ask);
  renderer.on("focus", back);
  onCleanup(() => { renderer.removeInputHandler(hear); renderer.off("resize", ask); renderer.off("focus", back); });
  return createMemo(() => {
    const { bg, cell, pictures } = now(), mode = bg ? modeOf(bg) : "dark";
    // A ground nobody told is not trusted: then it is painted.
    const open = !solid && !!bg;
    return { mode, bg: bg ?? BACKGROUND[mode], width: size().width, height: size().height, open, ...(open && pictures && cell ? { cell } : {}) };
  });
}

const NONE = RGBA.fromInts(0, 0, 0, 0);
const colours = new Map<string, RGBA>();
const colour = (hex: string | null): RGBA => {
  if (!hex) return NONE;
  let c = colours.get(hex);
  if (!c) { if (colours.size > 500) colours.clear(); colours.set(hex, c = RGBA.fromHex(hex)); }
  return c;
};

// `live`: the fields that have an input; what is in them the input shows itself.
export function drawCanvas(cv: Canvas, buffer: OptimizedBuffer, live: string[] = []): void {
  const glass = under(cv), typed = (x: number, y: number) => cv.fields.some((f) => live.includes(f.id) && f.y === y && x >= f.x && x < f.x + f.w);
  cv.rows.forEach((row, y) => {
    let from = 0, text = "", like = "", fg = "", bg: string | null = null, bold = false;
    const flush = () => { if (text) buffer.drawText(text, from, y, colour(fg), colour(bg), bold ? 1 : 0); text = ""; };
    row.forEach((c, x) => {
      if (c.ch === "") return;
      const behind = glass(c) ? null : c.bg, key = `${c.fg} ${behind} ${c.bold}`;
      // What is not plain begins anew at its own place: no width can add up.
      const odd = c.ch.length > 1 || row[x + 1]?.ch === "";
      if (key !== like || odd || !text) { flush(); from = x; like = key; fg = c.fg; bg = behind; bold = c.bold; }
      text += typed(x, y) ? " " : c.ch;
      if (odd) flush();
    });
    flush();
  });
}

export interface Input { value: string; set: (value: string) => void; on: boolean }

// What turns the direction of a line: pasted into a field it would hide what is there.
const TURNS = /[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

export function Screen(props: { canvas: Canvas; inputs?: Record<string, Input>; children?: JSX.Element }) {
  const renderer = useRenderer(), stage = stageOf(renderer);
  let last: Canvas | undefined;
  createEffect(() => { last = props.canvas; stage.show(last); });
  onCleanup(() => { if (last) stage.leave(last); });
  // The key that brings him to a field is still on its way through the program:
  // the field listens only after it, or the key would be typed into it.
  const [ready, setReady] = createSignal("");
  createEffect(() => {
    const on = Object.entries(props.inputs ?? {}).find(([, i]) => i.on)?.[0] ?? "";
    const timer = setTimeout(() => setReady(on));
    onCleanup(() => clearTimeout(timer));
  });
  return (
    <box position="absolute" left={0} top={0} width="100%" height="100%" renderBefore={(buffer: OptimizedBuffer) => drawCanvas(props.canvas, buffer, Object.keys(props.inputs ?? {}))}>
      <For each={Object.keys(props.inputs ?? {})}>{(id) => (
        <Show when={props.canvas.fields.find((f) => f.id === id)}>{(f: Accessor<Field>) => {
          const p = () => props.canvas.p, own = () => props.inputs![id]!;
          return (
            <input
              position="absolute" left={f().x} top={f().y} width={f().w}
              focused={own().on && ready() === id} value={own().value} onInput={(v: string) => own().set(v.replace(TURNS, ""))} placeholder={f().hint}
              textColor={p().text} focusedTextColor={p().text} placeholderColor={p().dim}
              backgroundColor="transparent" focusedBackgroundColor="transparent"
              cursorColor={p().accent} cursorStyle={{ style: "block", blinking: false }}
            />
          );
        }}</Show>
      )}</For>
      {props.children}
    </box>
  );
}
