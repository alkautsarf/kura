// Words and pictures in one step. The renderer writes a frame between "begin" and
// "end" of a synchronized update. Right before it, in the same turn, this writes
// "begin" and the pictures: the terminal shows both together or neither. One stage
// for each renderer; whatever canvas is on it says which pictures are there, and
// without one there are none.
import type { CliRenderer } from "@opentui/core";
import { disableThemeReports, onLeaving } from "../core/terminal.ts";
import type { Canvas } from "./canvas.ts";
import { panes } from "./glass.ts";
import type { CellSize } from "./look.ts";
import { Pictures, type Picture } from "./pictures.ts";

const BEGIN = "\x1b[?2026h", END = "\x1b[?2026l";

export class Stage {
  private readonly pictures = new Pictures();
  private canvas: Canvas | null = null;
  private cell: CellSize | undefined; // stays when the canvas leaves: so do pictures that were sent
  private list: Picture[] = [];
  private torn = false;
  constructor(private readonly renderer: CliRenderer, private readonly write: (s: string) => void) {
    renderer.addPostProcessFn(this.frame);
    this.watchSize();
    onLeaving(() => this.pictures.forget());
  }
  private readonly frame = () => {
    if (this.renderer.currentControlState === "explicit_suspended") return;
    const before = this.torn ? this.pictures.clear() : "";
    this.torn = false;
    const out = before + this.pictures.draw(this.list, this.cell, this.renderer.width, this.renderer.height);
    if (!out) return;
    this.write(`${BEGIN}\x1b7${out}\x1b8`);
    // The frame itself ends the update, unless it had nothing to write.
    queueMicrotask(() => this.write(END));
  };
  // A window made small and large again at once has lost what stood outside of the
  // small one, but the renderer sees the size it knows and writes nothing. So after
  // every change all is written anew.
  private watchSize(): void {
    const r = this.renderer as unknown as { resizeDebounceDelay: number; forceFullRepaintRequested: boolean };
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Right after the renderer has looked at the new size itself.
    const sized = () => { clearTimeout(timer); timer = setTimeout(() => { r.forceFullRepaintRequested = true; this.torn = true; this.renderer.requestRender(); }, r.resizeDebounceDelay + 5); };
    process.on("SIGWINCH", sized);
    this.renderer.once("destroy", () => { clearTimeout(timer); process.off("SIGWINCH", sized); });
  }
  show(canvas: Canvas): void {
    this.canvas = canvas;
    this.cell = canvas.look.cell;
    this.list = [...panes(canvas), ...canvas.pictures];
    this.renderer.requestRender();
  }
  // Only the canvas that is on it can leave: the next one may be there already.
  leave(canvas: Canvas): void {
    if (this.canvas !== canvas) return;
    this.canvas = null;
    this.list = [];
    this.renderer.requestRender();
  }
  // At once, for when the terminal goes to somebody else.
  clear(): void {
    const out = this.pictures.clear();
    if (out) this.write(out);
  }
}

const stages = new WeakMap<CliRenderer, Stage>();
export function stageOf(renderer: CliRenderer): Stage {
  let own = stages.get(renderer);
  if (!own) {
    // Private, but only the renderer's own way out keeps the order with its frames.
    const r = renderer as unknown as { lib: { writeOut: (to: unknown, s: string) => void }; rendererPtr: unknown };
    stages.set(renderer, own = new Stage(renderer, (s) => { if (!renderer.isDestroyed) r.lib.writeOut(r.rendererPtr, s); }));
  }
  return own;
}

// Hands the terminal to something that writes plain lines, and takes it back.
export async function aside<T>(renderer: CliRenderer, work: () => Promise<T>): Promise<T> {
  stageOf(renderer).clear();
  renderer.suspend();
  try {
    return await work();
  } finally {
    renderer.resume();
    disableThemeReports();
  }
}
