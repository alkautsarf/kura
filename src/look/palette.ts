// The colours, made from the terminal's own background.
import { BACKGROUND, contrast, mix, type Look, type Mode } from "./look.ts";

export interface Palette {
  ground: string; quiet: string; hero: string; field: string; // surfaces, from low to high
  text: string; second: string; dim: string;                  // words, from loud to quiet
  accent: string; onAccent: string;                           // the usual answer, what is selected
  agents: string;                                             // what agents did, as words only
  agentsFill: string; onAgents: string;                       // the one tag "AN AGENT ASKS, NOT YOU"
  danger: string; band: string; onBand: string; dangerCard: string; dangerTile: string;
  warnFill: string; onWarn: string; good: string;
  shares: string[]; // the bar of what he has
}

const from = (mode: Mode, bg: string): Palette => {
  const dark = mode === "dark";
  const lift = (t: number) => mix(bg, dark ? "#2f76bd" : "#3f74e0", t);
  return dark ? {
    ground: bg, quiet: lift(0.13), hero: lift(0.23), field: lift(0.4),
    text: "#e3eaf5", second: "#a4bbd0", dim: "#8ea8bf",
    accent: "#82aaff", onAccent: "#00102b",
    agents: "#ff9b7c", agentsFill: "#f78c6c", onAgents: "#240a02",
    danger: "#ff8d97", band: "#c4122f", onBand: "#ffffff", dangerCard: mix(bg, "#d0102f", 0.17), dangerTile: mix(bg, "#d0102f", 0.06),
    warnFill: "#ffd45e", onWarn: "#1f1600", good: "#addb67",
    shares: ["#82aaff", "#5f86dc", "#45669f", "#2f4a78"],
  } : {
    ground: bg, quiet: lift(0.045), hero: lift(0.13), field: lift(0.26),
    text: "#1f2136", second: "#474a61", dim: "#565a72",
    accent: "#2456c4", onAccent: "#ffffff",
    agents: "#8a2c08", agentsFill: "#f58c6e", onAgents: "#240a02",
    danger: "#9a0c25", band: "#c4122f", onBand: "#ffffff", dangerCard: mix(bg, "#e0203f", 0.1), dangerTile: mix(bg, "#e0203f", 0.025),
    warnFill: "#ffce3d", onWarn: "#1f1600", good: "#045440",
    shares: ["#2456c4", "#5b85de", "#8fabe8", "#b4c6ef"],
  };
};

const holds = (p: Palette, spare: number): boolean => {
  const read = (least: number, words: string[], on: string[]) => words.every((w) => on.every((g) => contrast(w, g) >= least * spare));
  return read(4.5, [p.text, p.second, p.agents, p.danger, p.good], [p.ground, p.quiet, p.hero]) && read(4.5, [p.text, p.second], [p.field, p.dangerCard, p.dangerTile])
    && read(4.5, [p.danger], [p.dangerCard, p.dangerTile]) && read(3.5, [p.dim], [p.ground, p.quiet, p.hero, p.field, p.dangerCard, p.dangerTile]);
};
// The colours of the words are fixed. On a ground between light and dark they could
// not be read, so ours is then as much darker or lighter than his as they need, and
// a little more: through glass something else can show.
const made = new Map<string, Palette>();
export function palette({ mode, bg }: Pick<Look, "mode" | "bg">): Palette {
  let p = made.get(mode + bg);
  for (let t = 0; !p; t += 0.05) { const next = from(mode, mix(bg, BACKGROUND[mode], Math.min(1, t))); if (t >= 1 || holds(next, t ? 1.2 : 1)) p = next; }
  if (made.size > 50) made.clear();
  made.set(mode + bg, p);
  return p;
}
