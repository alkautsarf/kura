// Pictures in the terminal (kitty graphics). Pictures keeps what the terminal
// holds and says what to write for the next screen: a picture is sent once and
// then only placed or taken away. Approvals never have any.
import { deflateSync } from "node:zlib";
import type { CellSize, Mode } from "./look.ts";
import { code, figures, pane, type Raster } from "./raster.ts";

export type Picture = { x: number; y: number; cols: number; rows: number } & (
  | { kind: "figures"; text: string; fg: string; faint: string }
  | { kind: "code"; text: string }
  | { kind: "pane"; color: string; alpha: number; edge: number; mode: Mode; behind?: { color: string; alpha: number } }
);

export function raster(p: Picture, cell: CellSize): Raster {
  if (p.kind === "pane") return pane(p, cell);
  const w = Math.round(p.cols * cell.w), h = Math.round(p.rows * cell.h);
  return p.kind === "figures" ? figures(p.text, p.fg, p.faint, w, h) : code(p.text, w, h);
}
// What makes two pictures the same one.
const nameOf = (p: Picture): string =>
  p.kind === "pane" ? `${p.mode} ${p.color} ${p.alpha.toFixed(3)} ${p.edge} ${p.behind?.color ?? ""}`
    : `${p.kind} ${p.cols}x${p.rows} ${p.text}${p.kind === "figures" ? ` ${p.fg} ${p.faint}` : ""}`;

export const APC = (keys: string, body = "") => `\x1b_G${keys}${body && `;${body}`}\x1b\\`;
function send(p: Picture, cell: CellSize, id: number): string {
  const { w, h, data } = raster(p, cell), parts = deflateSync(data).toString("base64").match(/.{1,4096}/g) ?? [];
  return parts.map((b, n) => APC(`${n ? "" : `a=t,f=32,o=z,s=${w},v=${h},i=${id},`}q=2,m=${n < parts.length - 1 ? 1 : 0}`, b)).join("");
}

// Numbers of our own, so that nobody else's picture is touched.
const FIRST = 0x6b75; // "ku"
const KEEP = 4;       // large pictures kept for when he comes back to a screen

export class Pictures {
  private ids = new Map<string, { id: number; large: boolean }>();
  private placed = new Map<string, { name: string; id: number; place: number }>();
  private next = 1;
  private size = "";

  // What brings the terminal from the last screen to this one; "" when nothing
  // changed. Another size of the window or of its letters: all anew.
  draw(list: Picture[], cell: CellSize | undefined, width: number, height: number): string {
    let out = "";
    const size = `${cell?.w} ${cell?.h} ${width} ${height}`;
    if (size !== this.size) { out += this.clear(); this.size = size; }
    const want = new Set<string>();
    if (cell) for (const p of list) {
      const name = nameOf(p), spot = `${name} at ${p.x} ${p.y} ${p.cols} ${p.rows}`;
      want.add(spot);
      const own = this.ids.get(name) ?? { id: FIRST + this.next++, large: p.kind !== "pane" };
      if (!this.ids.has(name)) out += send(p, cell, own.id);
      // The one used last stands last.
      this.ids.delete(name);
      this.ids.set(name, own);
      if (this.placed.has(spot)) continue;
      const place = this.next++;
      this.placed.set(spot, { name, id: own.id, place });
      out += `\x1b[${p.y + 1};${p.x + 1}H${APC(`a=p,i=${own.id},p=${place},c=${p.cols},r=${p.rows},${p.kind === "pane" ? "z=-1," : ""}C=1,q=2`)}`;
    }
    for (const [spot, { id, place }] of this.placed) if (!want.has(spot)) { out += APC(`a=d,d=i,i=${id},p=${place},q=2`); this.placed.delete(spot); }
    const shown = new Set([...this.placed.values()].map((s) => s.name));
    const spare = [...this.ids].filter(([name, o]) => o.large && !shown.has(name));
    for (const [name, { id }] of spare.slice(0, Math.max(0, spare.length - KEEP))) { out += APC(`a=d,d=I,i=${id},q=2`); this.ids.delete(name); }
    return out;
  }
  // Takes away everything that is ours. Can be written twice.
  forget(): string { return [...this.ids.values()].map(({ id }) => APC(`a=d,d=I,i=${id},q=2`)).join(""); }
  clear(): string {
    const out = this.forget();
    this.ids.clear();
    this.placed.clear();
    return out;
  }
}
