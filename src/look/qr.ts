// A code for an address: 42 letters fit exactly into version 3, level M (29 x 29
// dots, one block). Longer texts are refused, so nothing is ever cut.
const SIZE = 29, DATA = 44, CHECK = 26;
export const QUIET = 4; // the white frame a camera needs
export const DOTS = SIZE + QUIET * 2;

const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = EXP[i + 255] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
const times = (a: number, b: number) => (a && b ? EXP[LOG[a]! + LOG[b]!]! : 0);

function checkBytes(data: number[]): number[] {
  let g = [1];
  for (let i = 0; i < CHECK; i++) {
    const next = new Array<number>(g.length + 1).fill(0);
    g.forEach((v, j) => { next[j]! ^= v; next[j + 1]! ^= times(v, EXP[i]!); });
    g = next;
  }
  const rest = [...data, ...new Array<number>(CHECK).fill(0)];
  for (let i = 0; i < data.length; i++) { const f = rest[i]!; if (f) g.forEach((v, j) => { rest[i + j]! ^= times(v, f); }); }
  return rest.slice(data.length);
}

const MASKS: ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (_, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

const memo = new Map<string, boolean[][]>();
export function qr(text: string): boolean[][] {
  const known = memo.get(text);
  if (known) return known;
  const bytes = [...new TextEncoder().encode(text)];
  if (bytes.length > DATA - 2) throw new Error("too long for this code");
  // Mode "bytes" in 4 bits, the length in 8, the bytes, 4 bits of end, filling.
  const bits = [4, bytes.length >> 4, bytes.length & 15, ...bytes.flatMap((b) => [b >> 4, b & 15]), 0];
  const data = Array.from({ length: bits.length / 2 }, (_, i) => (bits[i * 2]! << 4) | bits[i * 2 + 1]!);
  for (let i = 0; data.length < DATA; i++) data.push(i % 2 ? 0x11 : 0xec);
  const stream = [...data, ...checkBytes(data)].flatMap((b) => [7, 6, 5, 4, 3, 2, 1, 0].map((i) => (b >> i) & 1));

  // The fixed marks. undefined is a place for data.
  const base: (boolean | undefined)[][] = Array.from({ length: SIZE }, () => new Array(SIZE).fill(undefined));
  const eye = (r: number, c: number) => { for (let y = -1; y <= 7; y++) for (let x = -1; x <= 7; x++) if (base[r + y] && c + x >= 0 && c + x < SIZE) { const d = Math.max(Math.abs(y - 3), Math.abs(x - 3)); base[r + y]![c + x] = d <= 1 || d === 3; } };
  eye(0, 0); eye(0, SIZE - 7); eye(SIZE - 7, 0);
  for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) base[22 + y]![22 + x] = Math.max(Math.abs(y), Math.abs(x)) !== 1;
  for (let i = 8; i < SIZE - 8; i++) base[6]![i] = base[i]![6] = i % 2 === 0;
  const format: [number, number][][] = [
    [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]],
    [...Array.from({ length: 7 }, (_, i) => [SIZE - 1 - i, 8] as [number, number]), ...Array.from({ length: 8 }, (_, i) => [8, SIZE - 8 + i] as [number, number])],
  ];
  for (const places of format) for (const [r, c] of places) base[r]![c] = false;
  base[SIZE - 8]![8] = true;

  const drawn = MASKS.map((mask, n) => {
    const m = base.map((row) => [...row]);
    let i = 0, up = true;
    for (let c = SIZE - 1; c > 0; c -= 2) {
      if (c === 6) c--;
      for (let k = 0; k < SIZE; k++) for (const x of [c, c - 1]) {
        const r = up ? SIZE - 1 - k : k;
        if (base[r]![x] === undefined) m[r]![x] = !!((stream[i++] ?? 0) ^ (mask(r, x) ? 1 : 0));
      }
      up = !up;
    }
    let rest = n << 10; // level M is 00
    for (let b = 14; b >= 10; b--) if ((rest >> b) & 1) rest ^= 0x537 << (b - 10);
    const word = ((n << 10) | rest) ^ 0x5412;
    for (const places of format) places.forEach(([r, c], b) => { m[r]![c] = !!((word >> (14 - b)) & 1); });
    return m as boolean[][];
  });
  // The calmest of the eight: few long runs, no large blocks.
  const cost = (m: boolean[][]) => {
    let sum = 0;
    for (let a = 0; a < SIZE; a++) for (const at of [(i: number) => m[a]![i], (i: number) => m[i]![a]]) {
      for (let i = 1, run = 1; i <= SIZE; i++) { if (i < SIZE && at(i) === at(i - 1)) run++; else { if (run >= 5) sum += run - 2; run = 1; } }
    }
    for (let r = 1; r < SIZE; r++) for (let c = 1; c < SIZE; c++) if (m[r]![c] === m[r - 1]![c] && m[r]![c] === m[r]![c - 1] && m[r]![c] === m[r - 1]![c - 1]) sum += 3;
    return sum;
  };
  const best = drawn.reduce((a, b) => (cost(b) < cost(a) ? b : a));
  memo.set(text, best);
  return best;
}
