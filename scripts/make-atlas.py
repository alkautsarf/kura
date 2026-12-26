# Draws the figures once, from Ioskeley Mono Medium (SIL Open Font License 1.1),
# into src/look/atlas.ts. Run again only to change the weight or the size:
#   python3 scripts/make-atlas.py
import base64, os, zlib
from PIL import Image, ImageDraw, ImageFont

CAP = 150  # height of a figure in pixels
CHARS = "$0123456789,."
path = os.path.expanduser("~/Library/Fonts/IoskeleyMono-Medium.ttf")


def ink(font, c):
    im = Image.new("L", (1600, 1600), 0)
    ImageDraw.Draw(im).text((400, 1000), c, font=font, fill=255, anchor="ls")
    return im, im.getbbox()


_, (_, t, _, b) = ink(ImageFont.truetype(path, 1000), "8")
font = ImageFont.truetype(path, round(CAP * 1000 / (b - t)))
found = {c: ink(font, c) for c in CHARS}
boxes = {c: box for c, (_, box) in found.items()}
top, low = min(b[1] for b in boxes.values()), max(b[3] for b in boxes.values())
rows, glyphs = low - top, []
raw = b""
for c, (im, (l, _, r, _)) in found.items():
    glyphs.append(f'  "{c}": {r - l},')
    raw += im.crop((l, top, r, low)).tobytes()
eight = boxes["8"]
data = base64.b64encode(zlib.compress(raw, 9)).decode()
open(os.path.join(os.path.dirname(__file__), "../src/look/atlas.ts"), "w").write(f"""// Made by scripts/make-atlas.py from Ioskeley Mono Medium, SIL Open Font License 1.1.
// One byte of ink for each pixel, one glyph after the other, all ROWS high.
export const ROWS = {rows};
// The row on which a figure begins, and the one under it.
export const CAP_TOP = {eight[1] - top}, BASE = {eight[3] - top};
export const WIDTHS: Record<string, number> = {{
{chr(10).join(glyphs)}
}};
export const ORDER = "{CHARS}";
export const INK = "{data}";
""")
print(rows, len(raw), len(data))
