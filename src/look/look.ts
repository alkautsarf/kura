// What a screen has to know about the terminal it is drawn for, and the colours'
// arithmetic. A painter is a function (look, data, state) => Canvas and nothing
// else: it reads no signal and writes nothing, so a test can call it.
export type Mode = "dark" | "light";
// How large a cell is in pixels.
export interface CellSize { w: number; h: number }
export interface Look {
  mode: Mode;
  bg: string; // the background the terminal told, or the one of the mode
  width: number;
  height: number;
  // The ground stays as the terminal has it: his window is see-through. Without
  // it everything is painted, as in an approval.
  open: boolean;
  // Set when the terminal draws pictures. Only an open look has it.
  cell?: CellSize;
}

export const BACKGROUND: Record<Mode, string> = { dark: "#000815", light: "#ffffff" };
// How light (or dark) the ground can be where it is open.
export const THROUGH: Record<Mode, string> = { dark: "#34383e", light: "#cfd3d8" };

export type Rgb = [number, number, number];
export const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
export const mix = (a: string, b: string, t: number): string => {
  const [x, y] = [rgb(a), rgb(b)];
  return `#${x.map((v, i) => Math.round(v + (y[i]! - v) * t).toString(16).padStart(2, "0")).join("")}`;
};
export const modeOf = (bg: string): Mode => { const [r, g, b] = rgb(bg); return r * 0.3 + g * 0.59 + b * 0.11 > 128 ? "light" : "dark"; };

const lum = (hex: string) => {
  const [r, g, b] = rgb(hex).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
// WCAG contrast. Text he has to read: 4.5 or more. The quietest text: 3.5.
export const contrast = (a: string, b: string): number => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m) as [number, number]; return (x + 0.05) / (y + 0.05); };
