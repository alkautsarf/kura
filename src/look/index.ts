// kura's look. What a painter needs, in one import:
//   page() with its keys, cards on it, words and marks in them (parts, lists,
//   figures); under 78 x 24 a Flow for plain(). It returns a Canvas, and Screen
//   puts that on the terminal. Text from outside may go in as it is (safe.ts), but
//   is measured with width() and shortened with clip() or wrap().
export { BACKGROUND, type CellSize, type Look, type Mode } from "./look.ts";
export type { Palette } from "./palette.ts";
export { clip, width, wrap } from "./safe.ts";
export { Canvas, windowOf, type Window } from "./canvas.ts";
export * from "./parts.ts";
export { days, detail, master, table, type Detail, type Listed, type Row } from "./lists.ts";
export { Flow, plain, type PlainState, type Tone } from "./plain.ts";
export { BIG_ROWS, code, codeSize, large, total } from "./figures.ts";
export { createLook, Screen, type Input } from "./screen.tsx";
export { aside } from "./stage.ts";
export type { Told } from "./ask.ts";
