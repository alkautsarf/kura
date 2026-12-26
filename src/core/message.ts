import { hexToBytes, isHex } from "viem";

// personal_sign takes hex bytes. Some dapps pass plain text instead; those
// characters are the message.
export function messageBytes(message: string): Uint8Array {
  return isHex(message) ? hexToBytes(message) : new TextEncoder().encode(message);
}

// Characters that move or hide what is drawn, or draw nothing: controls, the
// marks that change the reading direction, zero-width ones, line separators and
// the blank Braille cell.
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800]/gu;
// Within an emoji two of them only choose how it is drawn.
const EMOJI = /\p{Extended_Pictographic}\p{Emoji_Modifier}?\ufe0f?(?:\u200d\p{Extended_Pictographic}\p{Emoji_Modifier}?\ufe0f?)*|[0-9#*]\ufe0f\u20e3/gu;

// A character as its number: \u202e.
export function writtenOut(c: string): string {
  const code = c.codePointAt(0)!.toString(16);
  return code.length > 4 ? `\\u{${code}}` : `\\u${code.padStart(4, "0")}`;
}

// The text with those written out, apart from line breaks and tabs.
export function showInvisible(text: string): string {
  const escaped = (part: string) => part.replace(INVISIBLE, (c) => (c === "\n" || c === "\t" ? c : writtenOut(c)));
  let out = "";
  let from = 0;
  for (const m of text.matchAll(EMOJI)) {
    out += escaped(text.slice(from, m.index)) + m[0];
    from = m.index + m[0].length;
  }
  return out + escaped(text.slice(from));
}

// A name kura does not choose (a token's symbol, the domain of typed data) as
// one short line, so that it cannot push away what is drawn next to it.
export function shortName(name: string, most = 40): string {
  const chars = [...showInvisible(name.replace(/\s+/g, " ").trim())];
  return chars.length > most ? `${chars.slice(0, most).join("")}...` : chars.join("");
}

// The same bytes for a reader. Undefined when they are not text (a hash).
export function messageText(message: string): string | undefined {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(messageBytes(message));
    return showInvisible(text.replaceAll("\r\n", "\n"));
  } catch {
    return undefined;
  }
}
