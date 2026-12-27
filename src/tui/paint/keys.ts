// All keys of the program, beside each other.
import { card, cards, Flow, key, page, plain, type Canvas, type Keys, type Look, type Place } from "../../look/index.ts";

type Group = { title: string; keys: Keys };
const MONEY: Group = { title: "Money", keys: [["s", "Send"], ["r", "Receive"], ["h", "History"], ["y", "Copy your address"], ["g", "Ask everything again"], ["u", "Unverified tokens too"]] };
const WHERE: Group = { title: "Where", keys: [["w", "Wallets"], ["shift+tab", "Next wallet"], ["N", "Networks"], ["tab", "Next network"], ["n", "Test networks"], ["A", "All networks at once"], ["c", "Connected sites"], ["i", "The agents' wallets"], ["e", "Questions, live"]] };
const MOVING: Group = { title: "Moving", keys: [["j k", "Down and up, arrows too"], ["enter", "Open what is chosen"], ["t", "Tokens or history"], ["esc", "Back"], ["?", "This list"], ["q", "Close kura"]] };
const ASKED: Group = { title: "In an approval", keys: [["a", "Approve, then Touch ID"], ["r", "Reject"], ["tab", "Raw data"], ["j k", "More warnings, more text"], ["esc", "Rejects too"]] };
const AGENTS: Group = { title: "With the agents", keys: [["x", "Stop them all"], ["m", "Make a wallet for real money"], ["l", "Set its limit"], ["f", "Real money off, at once"], ["c", "Take back what is open"], ["t", "Take everything out"], ["y Y", "Copy address, real or test"]] };
const BACK: Keys = [["esc", "Back"]];

export function paintKeys(look: Look, place: Place, from = 0): Canvas {
  if (!cards(look)) {
    const f = new Flow();
    for (const g of [MONEY, WHERE, MOVING, ASKED, AGENTS]) { f.gap().add(g.title, "second", { bold: true }); for (const [k, does] of g.keys) f.add(does, "text", { chip: { s: k.padEnd(9), kind: "plain" } }); }
    return plain(look, f, [["j k", "Move"], ...BACK], { from, place });
  }
  // As many columns as there is room for. What finds none comes with the next key.
  const wide = look.width >= 130, all: Group[][] = wide ? [[MONEY, ASKED], [WHERE], [MOVING, AGENTS]] : [[MONEY, ASKED], [WHERE, MOVING]], turned = !wide && from > 0;
  const pg = page(look, wide ? BACK : [["j k", turned ? "The other keys" : "With the agents"], ...BACK], { toast: place.toast, max: wide ? 150 : 124 }), { cv, p, body } = pg, gap = pg.tall ? 2 : 1;
  const cols = turned ? [[AGENTS], [ASKED]] : all, rows = (g: Group) => g.keys.length + 2 + gap, high = (col: Group[]) => col.reduce((n, g) => n + rows(g) + 1, -1);
  const most = Math.max(...cols.map(high)), top = body.y + Math.floor((body.h - most) / 2), w = Math.floor((body.w - 2 * (cols.length - 1)) / cols.length);
  cols.forEach((col, c) => {
    let y = top;
    col.forEach((g, n) => {
      // All columns end at the same row.
      const h = n === col.length - 1 ? top + most - y : rows(g), i = card(pg, { ...body, x: body.x + c * (w + 2), w, y, h }, p.quiet), long = Math.max(...g.keys.map(([k]) => k.length));
      cv.text(i.l, i.t, g.title, p.text, { bold: true });
      g.keys.forEach(([k, does], r) => key(cv, i.l, i.t + gap + r, k.padEnd(long), does));
      y += h + 1;
    });
  });
  if (!wide) cv.window = { at: Math.min(from, 1), end: 1, step: 1 };
  return cv;
}
