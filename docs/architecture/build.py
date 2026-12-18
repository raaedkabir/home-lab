"""Write the light and dark versions of the architecture diagram.

architecture.svg is the source. This script writes architecture-light.svg
and architecture-dark.svg from it. The README shows the version that
matches the GitHub theme of the reader.

The script makes two changes:

- The <style> of the source sets each colour with light-dark(LIGHT, DARK).
  Each output file gets one of the two colours, and the CSS variables are
  replaced by their values.
- GitHub shows an SVG as an image and does not let it load fonts. So the
  script draws each <text> element as a path, in Libre Franklin. The
  diagram then looks the same on every system. The script downloads the
  font from the jsDelivr CDN once, checks its SHA-256, and keeps it in
  ~/.cache/home-lab.

Install the packages in requirements.txt, then run the script from any
folder. README.md in this folder has the commands.
"""

import hashlib
import html
import io
import re
import urllib.request
from functools import lru_cache
from pathlib import Path

import uharfbuzz as hb
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

HERE = Path(__file__).resolve().parent
SOURCE = HERE / "architecture.svg"
# Libre Franklin from Fontsource, Latin characters, all weights. To use a
# newer version, change the version in FONT_URL and set FONT_SHA256 to the
# SHA-256 of the new file.
FONT_URL = (
    "https://cdn.jsdelivr.net/npm/@fontsource-variable/libre-franklin@5.3.1"
    "/files/libre-franklin-latin-wght-normal.woff2"
)
FONT_SHA256 = "52e605852c72cc2df1473df1fb7f26a3a0be58e31835bc8f33f29b1918c82cbd"
CACHE = Path.home() / ".cache" / "home-lab" / f"libre-franklin-{FONT_SHA256[:12]}.woff2"

LIGHT_DARK = re.compile(r"light-dark\(\s*([^,()]+?)\s*,\s*([^,()]+?)\s*\)")
VARIABLE = re.compile(r"(--[\w-]+)\s*:\s*([^;}]+)")
USE = re.compile(r"var\((--[\w-]+)\)")
TEXT = re.compile(r"<text\b([^>]*)>(.*?)</text>", re.S)
ATTRIBUTE = re.compile(r'([\w-]+)="([^"]*)"')
FONT_SIZE = re.compile(r"font-size:\s*([\d.]+)px")

# Size (px) and weight of each text class. Keep these the same as the
# ".d text" rules in the <style> of architecture.svg.
DEFAULT = (12.0, 400)
TEXT_CLASSES = {
    "h": (13.0, 600),
    "z": (17.0, 800),
    "lt": (12.0, 600),
    "la": (12.0, 600),
    "lg": (12.0, 600),
    "key": (13.0, 400),
}


# Characters that Libre Franklin does not have. On the web page the browser
# takes them from another font. Here each one is drawn in font units
# (1000 per em): the outline and the advance width for weights 400 and 600.
def right_arrow(weight: int) -> tuple[str, int]:
    middle = 373
    half = 34 if weight < 600 else 48
    low, high = middle - half, middle + half
    shaft = f"M60 {low}L560 {low}L560 {high}L60 {high}Z"
    head = f"M540 {middle - 150}L720 {middle}L540 {middle + 150}Z"
    return shaft + head, 780


DRAWN = {"\u2192": right_arrow}


def download_font() -> bytes:
    """Return the WOFF2 font, from the cache or else from the CDN."""
    if CACHE.exists():
        data = CACHE.read_bytes()
        if hashlib.sha256(data).hexdigest() == FONT_SHA256:
            return data
    print(f"Downloading {FONT_URL}")
    with urllib.request.urlopen(FONT_URL, timeout=30) as response:
        data = response.read()
    digest = hashlib.sha256(data).hexdigest()
    if digest != FONT_SHA256:
        raise SystemExit(
            f"The font from {FONT_URL} has SHA-256 {digest}, "
            f"not {FONT_SHA256}. Do not use it."
        )
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    CACHE.write_bytes(data)
    return data


@lru_cache(maxsize=None)
def font_bytes() -> bytes:
    """Return the font as TrueType data. HarfBuzz cannot read WOFF2."""
    font = TTFont(io.BytesIO(download_font()))
    font.flavor = None
    data = io.BytesIO()
    font.save(data)
    return data.getvalue()


@lru_cache(maxsize=None)
def font_at(weight: int):
    """Return the HarfBuzz font, the glyph outlines and the units per em."""
    face = hb.Face(font_bytes())
    shaper = hb.Font(face)
    shaper.set_variations({"wght": weight})
    font = TTFont(io.BytesIO(font_bytes()))
    instance = instantiateVariableFont(font, {"wght": weight})
    return shaper, instance.getGlyphSet(), face.upem


def text_to_path(attributes: str, content: str, glyph_defs: dict) -> str:
    """Return a group that draws the text with glyphs from glyph_defs."""
    attrs = dict(ATTRIBUTE.findall(attributes))
    classes = attrs.get("class", "").split()
    size, weight = DEFAULT
    for name in classes:
        size, weight = TEXT_CLASSES.get(name, (size, weight))
    style = FONT_SIZE.search(attrs.get("style", ""))
    if style:
        size = float(style.group(1))

    string = html.unescape(content)
    shaper, glyphs, upem = font_at(weight)
    buffer = hb.Buffer()
    buffer.add_str(string)
    buffer.guess_segment_properties()
    hb.shape(shaper, buffer)

    scale = size / upem
    uses = []
    advance = 0
    for info, position in zip(buffer.glyph_infos, buffer.glyph_positions):
        x_advance = position.x_advance
        if info.codepoint == 0:
            character = string[info.cluster]
            if character not in DRAWN:
                raise SystemExit(
                    f"{SOURCE.name}: Libre Franklin has no {character!r} "
                    f"(U+{ord(character):04X}). Add it to DRAWN in build.py."
                )
            key = (weight, character)
            if key not in glyph_defs:
                path, _ = DRAWN[character](weight)
                glyph_defs[key] = (f"f{weight}-{len(glyph_defs)}", path)
            x_advance = DRAWN[character](weight)[1]
        else:
            name = shaper.glyph_to_string(info.codepoint)
            key = (weight, name)
            if key not in glyph_defs:
                pen = SVGPathPen(glyphs, ntos=lambda n: str(round(n)))
                glyphs[name].draw(pen)
                glyph_defs[key] = (f"f{weight}-{len(glyph_defs)}", pen.getCommands())
        glyph_id, path = glyph_defs[key]
        if path:
            dx = advance + position.x_offset
            dy = position.y_offset
            uses.append(f'<use href="#{glyph_id}" x="{dx}" y="{dy}"/>')
        advance += x_advance

    x = float(attrs["x"])
    y = float(attrs["y"])
    anchor = attrs.get("text-anchor", "start")
    if anchor == "end":
        x -= advance * scale
    elif anchor == "middle":
        x -= advance * scale / 2

    label = html.escape(string, quote=True)
    css = " ".join(["txt", *classes])
    transform = f"translate({x:.2f} {y:.2f}) scale({scale:.6f} {-scale:.6f})"
    return (
        f'<g class="{css}" aria-label="{label}" '
        f'transform="{transform}">{"".join(uses)}</g>'
    )


def build(text: str, theme: str) -> str:
    index = 1 if theme == "light" else 2
    text = LIGHT_DARK.sub(lambda m: m.group(index), text)
    text = text.replace("color-scheme:light dark", f"color-scheme:{theme}")
    values = dict(VARIABLE.findall(text))

    def value(match: re.Match) -> str:
        name = match.group(1)
        if name not in values:
            raise SystemExit(f"{SOURCE.name}: {name} has no value")
        return values[name].strip()

    text = USE.sub(value, text)
    text = text.replace(".d text{", ".d .txt{")
    glyph_defs: dict = {}
    text = TEXT.sub(lambda m: text_to_path(m.group(1), m.group(2), glyph_defs), text)
    paths = "\n".join(
        f'<path id="{glyph_id}" d="{path}"/>'
        for glyph_id, path in glyph_defs.values()
        if path
    )
    glyph_block = f"<defs>\n<!-- Glyphs of Libre Franklin -->\n{paths}"
    return text.replace("<defs>", glyph_block, 1)


def main() -> None:
    text = SOURCE.read_text(encoding="utf-8")
    for theme in ("light", "dark"):
        target = HERE / f"architecture-{theme}.svg"
        target.write_text(build(text, theme), encoding="utf-8")
        print(f"Wrote {target.relative_to(HERE.parents[1])}")


if __name__ == "__main__":
    main()
