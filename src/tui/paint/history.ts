// Everything that happened, dust too, and all about the one he is on.
import { type Canvas, cards, type Keys, type Look, master, type Place, wrap } from "../../look/index.ts";
import { about, type Entry, list, type Names, right } from "./entry.ts";

export interface HistoryData {
  place: Place;
  past: Entry[] | undefined; // undefined: it is still asked
  note?: string;
  asking: boolean;
  explorer: boolean;
  names?: Names;
}

export function paintHistory(look: Look, d: HistoryData, on: number): Canvas {
  const keys: Keys = [...(d.past?.length ? [["j k", "Move"], ["enter", "Open"], ...(d.explorer ? [["o", "Open in explorer"]] : []), ["y", "Copy hash"]] as Keys : []), ["g", d.note && !d.past?.length ? "Try again" : "Ask again"], ["esc", "Back"]];
  return master(look, {
    title: d.asking && d.past ? "History, asking again" : "History", place: d.place, keys, list: d.past ?? [], on, stacked: 14,
    none: d.past ? d.note ?? "Nothing happened here yet." : `Asking ${d.place.network} what happened`,
    note: d.past?.length && !cards(look) ? d.note : undefined,
    paint: (pg, i, y, last, on) => {
      if (d.note) { for (const l of wrap(d.note, i.w).slice(0, 4)) pg.cv.text(i.l, y++, l, pg.p.second); if (pg.tall) y++; }
      list(pg, i, y, last, d.past!, on);
    },
    day: (e) => e.day,
    line: (e) => { const r = right(e); return { s: `${e.at}  ${e.what}${e.waits ? ", waiting" : e.dust ? ", dust" : ""}`, right: r.s, tone: r.tone }; },
    about: (e) => about(e, d.place, d.names),
  });
}
