// Receive: the address whole, and as a code for a phone.
import { answer, answerSize, Canvas, card, cards, clip, code, codeSize, Flow, mark, marks, page, plain, wrap, type Keys, type Look, type Place } from "../../look/index.ts";

export const RECEIVE_KEYS: Keys = [["y", "Copy address"], ["N", "Other network"], ["w", "Other wallet"], ["esc", "Back"]];

export function paintReceive(look: Look, place: Place): Canvas {
  const { address, network, wallet } = place;
  const warn = place.test
    ? `Only test coins of ${clip(network, 40)}, they are worth nothing. Real money sent to this address shows up on its own network, not here.`
    : `Send only on ${clip(network, 40)}. The same address works on the other networks kura knows, but the money then shows up there, not here.`;
  const only = place.watchOnly ? "kura has no key for this wallet: what arrives here it can show, not send." : "";
  if (!cards(look)) {
    const f = new Flow().add("Receive", "text", { bold: true }).gap().fact("The address", address).gap();
    if (only) f.add(only, "text", { bold: true });
    return plain(look, f.add(warn, "second").gap().add("For the code, make the window larger (78 x 24).", "second"), RECEIVE_KEYS, { place });
  }
  const pg = page(look, RECEIVE_KEYS, { toast: place.toast, max: 124 }), { cv, p, body } = pg;
  const h = Math.min(body.h, 24), i = card(pg, { ...body, y: body.y + Math.floor((body.h - h) / 2), h }, p.hero);
  // Beside the code when the address fits there in one line, else under both.
  const beside = i.w >= address.length + 41, room = i.b - i.t + (beside ? 1 : 0);
  const size = codeSize(look.cell, beside ? i.w - address.length - 4 : 37, room);
  const top = i.t + Math.floor((room - (size?.rows ?? room)) / 2);
  if (size) code(cv, i.l, top, address, size);
  const x = i.l + (size ? size.cols + 4 : 0), w = Math.min(i.r - x, 58);
  let y = top + (pg.tall ? 1 : 0);
  cv.text(x, y, clip(`Receive in ${wallet}`, w), p.text, { bold: true });
  cv.text(x, y + 2, "Network", p.second);
  let at = cv.text(x, y + 3, clip(network, w - 14), p.text, { bold: true });
  for (const m of marks({ ...place, asOf: "" })) at = mark(cv, at + 2, y + 3, m);
  y += 5;
  if (beside) {
    cv.text(x, y, "The address", p.second);
    cv.text(x, y + 1, address, p.text, { bold: true });
    y += 3;
  } else cv.text(cv.text(i.l, i.b, "The address", p.second) + 2, i.b, address, p.text, { bold: true });
  const last = i.b - (beside ? 0 : 1);
  for (const [text, fg] of [[only, p.text], [warn, p.second]] as const) if (text) for (const line of wrap(text, w)) if (y <= last) cv.text(x, y++, line, fg);
  if (pg.tall && y + 3 <= last) answer(pg, x, y + 1, answerSize("y", "Copy address", true) + 2, "y", "Copy address", true);
  return cv;
}
