// All keys of the program, beside each other.
import { beside, card, cards, Flow, key, page, plain, type Canvas, type Keys, type Look, type Place } from "../../look/index.ts";

type Group = { title: string; keys: Keys };
const MONEY: Group = { title: "Money", keys: [["s", "Send"], ["r", "Receive"], ["h", "History"], ["y", "Copy your address"], ["g", "Ask everything again"], ["u", "Unverified tokens too"]] };
const WHERE: Group = { title: "Where", keys: [["w", "Wallets"], ["shift+tab", "Next wallet"], ["N", "Networks"], ["tab", "Next network"], ["n", "Test networks"], ["A", "All networks at once"], ["c", "Connected sites"], ["i", "The agents' wallet"], ["e", "Questions, live"]] };
const MOVING: Group = { title: "Moving", keys: [["j k", "Down and up, arrows too"], ["enter", "Open what is chosen"], ["t", "Tokens or history"], ["esc", "Back"], ["?", "This list"], ["q", "Close kura"]] };
const ASKED: Group = { title: "In an approval", keys: [["a", "Approve, then Touch ID"], ["r", "Reject"], ["tab", "Raw data"], ["j k", "More warnings, more text"], ["esc", "Rejects too"]] };
const BACK: Keys = [["esc", "Back"]];

export function paintKeys(look: Look, place: Place, from = 0): Canvas {
  if (!cards(look)) {
    const f = new Flow();
    for (const g of [MONEY, WHERE, MOVING, ASKED]) { f.gap().add(g.title, "second", { bold: true }); for (const [k, does] of g.keys) f.add(does, "text", { chip: { s: k.padEnd(9), kind: "plain" } }); }
    return plain(look, f, [["j k", "Move"], ...BACK], { from, place });
  }
  const pg = page(look, BACK, { toast: place.toast, max: 124 }), { cv, p, body } = pg, gap = pg.tall ? 2 : 1;
  const rows = (g: Group) => g.keys.length + 2 + gap, most = rows(WHERE) + 1 + rows(MOVING), top = body.y + Math.floor((body.h - most) / 2);
  const [a, b] = beside(body, Math.floor((body.w - 2) / 2));
  for (const [box, first, last] of [[a, MONEY, ASKED], [b, WHERE, MOVING]] as const) {
    // Both columns end at the same row.
    const parts = [[first, top, rows(first)], [last, top + rows(first) + 1, most - rows(first) - 1]] as const;
    for (const [g, y, h] of parts) {
      const i = card(pg, { ...box, y, h }, p.quiet), wide = Math.max(...g.keys.map(([k]) => k.length));
      cv.text(i.l, i.t, g.title, p.text, { bold: true });
      g.keys.forEach(([k, does], r) => key(cv, i.l, i.t + gap + r, k.padEnd(wide), does));
    }
  }
  return cv;
}
