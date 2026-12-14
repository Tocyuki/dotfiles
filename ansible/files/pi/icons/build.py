from pathlib import Path
from xml.etree import ElementTree
import pathops
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.svgLib.path import parse_path

family = "Pi Provider Logos"
cmap = {0xF6F0: "devin", 0xF6F1: "qwen"}
glyphs = {".notdef": TTGlyphPen(None).glyph()}
for name in cmap.values():
    svg = ElementTree.parse(Path("package/icons", name + ".svg"))
    pen = TTGlyphPen(None)
    for element in svg.findall("{*}path"):
        outline = pathops.Path()
        parse_path(element.attrib["d"], TransformPen(outline.getPen(), (40, 0, 0, -40, 20, 780)))
        outline.fillType = pathops.FillType.EVEN_ODD
        pathops.simplify(outline, clockwise=True).draw(Cu2QuPen(pen, 0.5))
    glyphs[name] = pen.glyph()

font = FontBuilder(1000, isTTF=True)
font.setupGlyphOrder(list(glyphs))
font.setupCharacterMap(cmap)
font.setupGlyf(glyphs)
font.setupHorizontalMetrics({k: (1000, getattr(g, "xMin", 0)) for k, g in glyphs.items()})
font.setupHorizontalHeader(ascent=800, descent=-200)
font.setupNameTable(dict(familyName=family, styleName="Regular", fullName=family,
                         psName="PiProviderLogos-Regular", copyright="Copyright (c) 2023 LobeHub",
                         licenseDescription=Path("LICENSE").read_text()))
font.setupOS2(sTypoAscender=800, sTypoDescender=-200, usWinAscent=800, usWinDescent=200)
font.setupPost(isFixedPitch=1)
font.setupMaxp()
font.font["head"].created = font.font["head"].modified = 3900000000
font.save("PiProviderLogos.ttf")
