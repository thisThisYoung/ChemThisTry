"""
dfig.convert — turn any registered structure file into a dFIG figure.

This is the bridge that the paper's argument keeps returning to. A chemistry
or materials paper already *has* its structure on disk (a POSCAR, a CIF, an
XYZ, a PDB). Today that file and the figure are two separate artefacts. This
module closes the loop in one step:

    structure file  ->  element composition + drawing  ->  SVG / PNG / PDF
                                              each carrying the same payload

so that the figure an author already made *is* the file that carries the data.

Three carriers are produced, all reading back losslessly through this package:

* **SVG** — payload in ``<metadata>`` (W3C standard, renderers ignore it)
* **PNG** — payload in a private ancillary chunk ``dDat`` (ISO/IEC 15948)
* **PDF** — payload appended via :mod:`dfig.pdfembed` incremental update

Pure standard library. Rendering the PDF relies on a deliberately small
vector subset (lines, polylines, circles, rectangles, ASCII text) so that no
third-party drawing stack is required.
"""

import json
import math
import os
import zlib

from .encoder import build_payload, embed_in_svg, inject_png_ddat
from .pdfembed import embed_pdf
from .structure import structure_composition, PARSERS

__all__ = [
    "read_structure", "structure_to_svg", "svg_to_png", "svg_to_pdf",
    "structure_to_all", "render_payload", "svg_structure",
]

# --------------------------------------------------------------------------
# element data (no third-party table)
# --------------------------------------------------------------------------
# Covalent radii (Å) and standard colours for the elements we are likely to
# meet in a materials file. Unknown elements fall back to grey.
_COVALENT = {
    "H": 0.31, "He": 0.28, "Li": 1.28, "Be": 0.96, "B": 0.84, "C": 0.76,
    "N": 0.71, "O": 0.66, "F": 0.57, "Ne": 0.58, "Na": 1.66, "Mg": 1.41,
    "Al": 1.21, "Si": 1.11, "P": 1.07, "S": 1.05, "Cl": 1.02, "Ar": 1.06,
    "K": 2.03, "Ca": 1.76, "Sc": 1.70, "Ti": 1.60, "V": 1.53, "Cr": 1.39,
    "Mn": 1.39, "Fe": 1.32, "Co": 1.26, "Ni": 1.24, "Cu": 1.32, "Zn": 1.22,
    "Ga": 1.22, "Ge": 1.20, "As": 1.19, "Se": 1.20, "Br": 1.20, "Kr": 1.16,
    "Rb": 2.20, "Sr": 1.95, "Y": 1.90, "Zr": 1.75, "Nb": 1.64, "Mo": 1.54,
    "Ru": 1.46, "Rh": 1.42, "Pd": 1.39, "Ag": 1.45, "Cd": 1.44, "In": 1.42,
    "Sn": 1.39, "Sb": 1.39, "Te": 1.38, "I": 1.39, "Xe": 1.40,
    "Cs": 2.44, "Ba": 2.15, "La": 2.07, "Ce": 2.04, "Pt": 1.36, "Au": 1.36,
    "Hg": 1.32, "Tl": 1.45, "Pb": 1.46, "Bi": 1.48,
}
_COLOR = {
    "H": "#D9D9D9", "C": "#404040", "N": "#3050F8", "O": "#FF0D0D",
    "F": "#90E050", "Na": "#AB5CF2", "Mg": "#8AFF00", "Al": "#BFA6A6",
    "Si": "#F0C8A0", "P": "#FF8000", "S": "#FFFF30", "Cl": "#1FF01F",
    "K": "#8F40D4", "Ca": "#3DFF00", "Ti": "#BFC2C7", "V": "#A6A6AB",
    "Cr": "#8A99C7", "Mn": "#9C7AC7", "Fe": "#E06633", "Co": "#F090A0",
    "Ni": "#50D050", "Cu": "#C88033", "Zn": "#7D80B0", "Ga": "#C28F8F",
    "Ge": "#668F8F", "As": "#BD80E3", "Se": "#FFA100", "Br": "#A62929",
    "Sr": "#00FF00", "Zr": "#94E5E5", "Nb": "#73C2C9", "Mo": "#54B5B5",
    "Ag": "#C0C0C0", "Cd": "#FFD98F", "In": "#A67573", "Sn": "#668080",
    "Sb": "#9E63B5", "Te": "#D47A00", "I": "#940094", "Ba": "#00C900",
    "Pt": "#D0D0E0", "Au": "#FFD123", "Hg": "#B8B8D0", "Pb": "#575961",
    "Bi": "#9E4FB5",
}
_DEFAULT_COLOR = "#B0B0B0"
_DEFAULT_RADIUS = 0.80

# CPK-ish colours, luminance-corrected for a white background.
_ABSENT = "#C8C8C8"


def read_structure(path_or_bytes, fmt=None):
    """Parse a structure file into ``(structure_block, composition)``.

    ``path_or_bytes`` may be a path, raw bytes, or text. ``fmt`` defaults to
    the file extension; for text input it is required.
    """
    from .registry import STRUCTURE_FORMATS

    if isinstance(path_or_bytes, (bytes, bytearray)):
        text = bytes(path_or_bytes).decode("utf-8", errors="replace")
        if fmt is None:
            raise ValueError("fmt is required when passing raw bytes")
    elif isinstance(path_or_bytes, str) and os.path.sep in path_or_bytes:
        if not os.path.exists(path_or_bytes):
            raise FileNotFoundError(path_or_bytes)
        if fmt is None:
            fmt = os.path.splitext(path_or_bytes)[1].lstrip(".").lower()
        with open(path_or_bytes, encoding="utf-8", errors="replace") as fh:
            text = fh.read()
    else:
        text = path_or_bytes
        if fmt is None:
            raise ValueError("fmt is required when passing text")

    if fmt not in STRUCTURE_FORMATS:
        raise ValueError("unregistered structure format: %r" % fmt)
    # ``.cif`` is shared by classic CIF and mmCIF (PDBx). The classic parser
    # looks for ``_atom_site_type_symbol``; mmCIF uses ``_atom_site.type_symbol``.
    # Sniff the content rather than trusting the extension, because both are
    # routinely distributed as "something.cif".
    if fmt == "cif" and "_atom_site." in text and "_atom_site_type_symbol" not in text:
        fmt = "mmcif"

    block = {"format": fmt, "content": text}
    comp = structure_composition(block)
    return block, comp


# --------------------------------------------------------------------------
# drawing
# --------------------------------------------------------------------------
def _atom_xy(parsed):
    """Best-effort atomic coordinates for drawing. Returns [(el, x, y), ...]."""
    elems = []
    if parsed is None:
        return elems
    # XYZ-like: (element, x, y)
    if isinstance(parsed, list) and parsed and isinstance(parsed[0], (list, tuple)):
        return parsed
    if isinstance(parsed, dict):
        if "positions" in parsed and "symbols" in parsed:
            return list(zip(parsed["symbols"], *[list(map(float, p)) for p in zip(*parsed["positions"])][:2]))
        if "sites" in parsed:
            return [(s.get("element", "X"), float(s.get("x", 0)), float(s.get("y", 0)))
                    for s in parsed["sites"]]
        if "positions" in parsed:
            syms = parsed.get("symbols") or parsed.get("elements") or ["X"] * len(parsed["positions"])
            return [(syms[i] if i < len(syms) else "X", float(p[0]), float(p[1]))
                    for i, p in enumerate(parsed["positions"])]
    if isinstance(parsed, list):
        for row in parsed:
            if isinstance(row, (list, tuple)) and len(row) >= 3:
                elems.append((row[0], float(row[1]), float(row[2])))
    return elems


def _parse_for_drawing(block):
    """Best-effort extraction of drawable sites; falls back to composition grid."""
    fmt = block["format"]
    text = block["content"]
    try:
        if fmt in ("xyz", "extxyz", "xtb_xyz"):
            lines = [l for l in text.splitlines()]
            try:
                n = int(lines[0].split()[0])
            except Exception:
                n = 0
            sites = []
            for line in lines[2:2 + n]:
                p = line.split()
                if len(p) >= 4:
                    sites.append((p[0].capitalize(), float(p[1]), float(p[2])))
            return sites
        if fmt in ("vasp", "poscar"):
            from .structure import parse_poscar
            info = parse_poscar(text)
            lines = [l for l in text.splitlines() if l.strip()]
            lattice = [[float(x) for x in lines[i].split()[:3]] for i in (2, 3, 4)]
            start = 8
            sites, counts = [], info["counts"]
            for idx, el in enumerate(info["elements"]):
                for _ in range(counts[idx]):
                    if start >= len(lines):
                        break
                    parts = lines[start].split()
                    if len(parts) >= 3:
                        # keep the same (element, x, y) shape as the XYZ branch
                        sites.append((el, float(parts[0]), float(parts[1])))
                    start += 1
            return sites, lattice
        if fmt in ("sdf", "mol"):
            from .structure import parse_sdf as _  # noqa: F401
            lines = text.splitlines()
            n = int(lines[3][0:3])
            out = []
            for i in range(4, 4 + n):
                ln = lines[i]
                out.append((ln[31:34].strip() if len(ln) >= 34 else ln.split()[0],
                            float(ln[0:10]), float(ln[10:20])))
            return out
        if fmt == "pdb":
            out = []
            for line in text.splitlines():
                if line.startswith(("ATOM", "HETATM")) and len(line) >= 54:
                    el = line[76:78].strip() or line[12:16].strip()[0]
                    out.append((el.capitalize(), float(line[30:38]), float(line[38:46])))
            return out
    except Exception:
        pass
    return None


def svg_structure(block, composition=None, width=760, height=520,
                   title=None, figsize_note=True):
    """Render a structure block as an SVG string carrying a dFIG payload.

    The payload holds the full structure text, the derived element composition,
    and provenance — so a reader can recover the exact file, not just a picture.
    """
    comp = composition
    if comp is None:
        comp = structure_composition(block)
    total = sum(comp.values())

    parsed = _parse_for_drawing(block)
    lattice = None
    if isinstance(parsed, tuple):
        sites, lattice = parsed
    else:
        sites = parsed

    caption = title or "%s 结构（%d 原子）" % (block["format"].upper(), total)
    payload = build_payload(
        figure_type="slab" if fmt_is_slab(block) else "crystal",
        points=None,
        axes={"x": {"label": "x (Å)"}, "y": {"label": "y (Å)"}},
        caption=caption,
        structure=block,
        composition=comp,
        sample={"format": block["format"], "n_atoms": total,
                "n_elements": len(comp)},
        provenance={"generator": "pydfig.convert.svg_structure",
                    "source_format": block["format"]},
    )

    el = []
    el.append('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" '
              'width="%d" height="%d">' % (width, height, width, height))
    payload = json.loads(json.dumps(payload, ensure_ascii=False))
    el.append(_metadata(payload))
    el.append('<rect width="%d" height="%d" fill="#ffffff"/>' % (width, height))
    el.append('<text x="%d" y="26" text-anchor="middle" font-size="15" '
              'font-family="Arial, Helvetica" fill="#111">%s</text>'
              % (width // 2, _esc(caption)))

    if sites:
        xs = [s[1] for s in sites]; ys = [s[2] for s in sites]
        if lattice:
            xs += [0, lattice[0][0], lattice[1][0], lattice[2][0]]
            ys += [0, lattice[0][1], lattice[1][1], lattice[2][1]]
        spanx = (max(xs) - min(xs)) or 1.0
        spany = (max(ys) - min(ys)) or 1.0
        pad = 70
        sx = (width - pad - 30) / spanx
        sy = (height - pad - 60) / spany
        s = min(sx, sy)
        ox = pad + ((width - pad - 30) - spanx * s) / 2 - min(xs) * s
        oy = height - pad - ((height - pad - 60) - spany * s) / 2 + min(ys) * s

        def px(x): return ox + x * s
        def py(y): return oy - y * s

        if lattice:
            pts = ["%.2f,%.2f" % (px(p[0]), py(p[1])) for p in
                   ((0, 0), (lattice[0][0], lattice[0][1]),
                    (lattice[0][0] + lattice[1][0], lattice[0][1] + lattice[1][1]),
                    (lattice[1][0], lattice[1][1]))]
            el.append('<polygon points="%s" fill="none" stroke="#BBB" '
                      'stroke-width="1" stroke-dasharray="4 3"/>' % " ".join(pts))

        # bonds: crude distance cutoff so the picture reads as a structure
        for i in range(len(sites)):
            for j in range(i + 1, len(sites)):
                dx = sites[i][1] - sites[j][1]
                dy = sites[i][2] - sites[j][2]
                d2 = dx * dx + dy * dy
                if 0.4 < d2 < 9.0:
                    el.append('<line x1="%.2f" y1="%.2f" x2="%.2f" y2="%.2f" '
                              'stroke="#999" stroke-width="2.4"/>'
                              % (px(sites[i][1]), py(sites[i][2]),
                                 px(sites[j][1]), py(sites[j][2])))
        for sym, x, y in sites:
            r = _COVALENT.get(sym, _DEFAULT_RADIUS) * s
            r = max(3.0, min(r, 34.0))
            col = _COLOR.get(sym, _DEFAULT_COLOR)
            el.append('<circle cx="%.2f" cy="%.2f" r="%.2f" fill="%s" '
                      'stroke="#5A5A5A" stroke-width="0.6"/>' % (px(x), py(y), r, col))
            el.append('<text x="%.2f" y="%.2f" text-anchor="middle" '
                      'font-size="%.1f" font-family="Arial" fill="#fff">%s</text>'
                      % (px(x), py(y) + 3.2, max(7.0, r * 0.55), _esc(sym)))
    else:
        el.append('<text x="%d" y="%d" text-anchor="middle" font-size="12" '
                  'font-family="Arial" fill="#666">（该格式未提供可绘制的原子坐标，'
                  '仅负载了组成与结构文本）</text>' % (width // 2, height // 2))

    # composition legend
    lx = 24
    ly = height - 22
    for sym, n in sorted(comp.items(), key=lambda kv: -kv[1])[:8]:
        el.append('<circle cx="%d" cy="%.d" r="5" fill="%s"/>'
                  % (lx + 6, ly - 4, _COLOR.get(sym, _DEFAULT_COLOR)))
        el.append('<text x="%d" y="%d" font-size="10" font-family="Arial" '
                  'fill="#333">%s×%d</text>' % (lx + 15, ly, _esc(sym), n))
        lx += 58
    el.append('</svg>')
    return "".join(el)


def fmt_is_slab(block):
    return block.get("format") in ("vasp", "poscar", "cif", "outcar", "castep")


def _esc(s):
    return (str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;"))


def _metadata(payload):
    body = json.dumps(payload, ensure_ascii=False)
    return ('<metadata>\n  <dfig:payload xmlns:dfig="https://dfig.ai4c/schema" '
            'format="dFIG" version="2.0">\n  <![CDATA[\n%s\n  ]]>\n  '
            '</dfig:payload>\n</metadata>\n' % body)


# --------------------------------------------------------------------------
# PNG (minimal encoder, no third-party imaging stack)
# --------------------------------------------------------------------------
def _png_chunk(kind, data):
    return (len(data).to_bytes(4, "big") + kind + data
            + (zlib.crc32(kind + data) & 0xFFFFFFFF).to_bytes(4, "big"))


def svg_to_png(svg_text, payload, scale=2):
    """Rasterise a *minimal* SVG subset to PNG and inject the dFIG chunk.

    Supported: ``<rect>`` (fill/stroke), ``<line>``, ``<polyline>``/``<polygon>``,
    ``<circle>``, ``<text>`` (ASCII only). Anything else is ignored.
    This exists so the package keeps its zero-dependency promise; for
    publication-quality rendering use a real renderer and keep the payload.
    """
    import re
    W = H = None
    m = re.search(r'viewBox="0 0 ([\d.]+) ([\d.]+)"', svg_text)
    if m:
        W, H = int(float(m.group(1))), int(float(m.group(2)))
    else:
        m = re.search(r'width="(\d+)"[^>]*height="(\d+)"', svg_text)
        W, H = (int(m.group(1)), int(m.group(2))) if m else (800, 600)
    w, h = W * scale, H * scale

    buf = bytearray(w * h * 3)

    def put(x, y, rgb, a=1.0):
        if 0 <= x < w and 0 <= y < h:
            i = (y * w + x) * 3
            for k in range(3):
                buf[i + k] = int(buf[i + k] * (1 - a) + rgb[k] * a)

    def hexcol(v, default=(0, 0, 0)):
        v = (v or "").strip()
        if v.startswith("#") and len(v) == 7:
            try:
                return tuple(int(v[1 + 2 * i:3 + 2 * i], 16) for i in range(3))
            except ValueError:
                pass
        if v.startswith("#") and len(v) == 4:
            # CSS shorthand: #rgb -> #rrggbb
            try:
                return tuple(int(c * 2, 16) for c in v[1:])
            except ValueError:
                pass
        if v in ("none", "", None):
            return None
        return default

    def line_pts(x0, y0, x1, y1, rgb, wd):
        steps = int(max(abs(x1 - x0), abs(y1 - y0)) * 2) + 1
        for k in range(steps + 1):
            t = k / steps
            put(int(x0 + (x1 - x0) * t), int(y0 + (y1 - y0) * t), rgb)

    # background rect
    m = re.search(r'<rect[^>]*width="%d"[^>]*height="%d"[^>]*fill="(#\w{6})"'
                  % (W, H), svg_text)
    if m:
        bg = hexcol(m.group(1), (255, 255, 255))
        for y in range(h):
            row = bytes(bg) * w
            buf[y * w * 3:(y + 1) * w * 3] = row

    for tag in ("line", "polyline", "polygon", "circle", "rect", "text"):
        if tag == "text":
            # <text> needs its body captured, not just its attributes.
            matches = re.finditer(r"<text\b([^>]*)>(.*?)</text>", svg_text, re.S)
        else:
            matches = re.finditer(r"<%s\b([^>]*)>" % tag, svg_text)
        for m in matches:
            attrs = dict(re.findall(r'([\w:-]+)="([^"]*)"', m.group(1)))
            fill = hexcol(attrs.get("fill"), (0, 0, 0))
            stroke = hexcol(attrs.get("stroke"), (0, 0, 0))
            sw = float(attrs.get("stroke-width", 1) or 1) * scale
            if tag == "line":
                x0, y0 = float(attrs["x1"]) * scale, float(attrs["y1"]) * scale
                x1, y1 = float(attrs["x2"]) * scale, float(attrs["y2"]) * scale
                if stroke:
                    line_pts(x0, y0, x1, y1, stroke, sw)
            elif tag in ("polyline", "polygon"):
                pts = []
                for p in (attrs.get("points") or "").split():
                    if "," in p:
                        a, b = p.split(",")[:2]
                        pts.append((float(a) * scale, float(b) * scale))
                for i in range(len(pts) - 1):
                    if stroke:
                        line_pts(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], stroke, sw)
            elif tag == "circle":
                cx = int(float(attrs["cx"]) * scale)
                cy = int(float(attrs["cy"]) * scale)
                r = float(attrs["r"]) * scale
                col = fill or stroke
                if not col:
                    continue
                rr = int(r)
                for dy in range(-rr, rr + 1):
                    dx = int((r * r - dy * dy) ** 0.5)
                    for x in range(cx - dx, cx + dx + 1):
                        put(x, cy + dy, col)
            elif tag == "rect" and attrs.get("x") is not None:
                x0 = float(attrs["x"]) * scale; y0 = float(attrs["y"]) * scale
                rw = float(attrs.get("width", 0)) * scale
                rh = float(attrs.get("height", 0)) * scale
                col = fill or stroke
                if col:
                    for y in range(int(y0), int(y0 + rh)):
                        for x in range(int(x0), int(x0 + rw)):
                            put(x, y, col)
            elif tag == "text":
                col = fill or (0, 0, 0)
                try:
                    x = float(attrs.get("x", 0)) * scale
                    y = float(attrs.get("y", 0)) * scale
                except ValueError:
                    continue
                _draw_text(buf, put, m.group(2),
                           attrs.get("text-anchor", "start"),
                           x, y, float(attrs.get("font-size", 12)) * scale, col)

    raw = bytearray()
    for y in range(h):
        raw.append(0)
        raw += buf[y * w * 3:(y + 1) * w * 3]
    png = (b"\x89PNG\r\n\x1a\n"
           + _png_chunk(b"IHDR", w.to_bytes(4, "big") + h.to_bytes(4, "big")
                        + bytes([8, 2, 0, 0, 0])))
    png += _png_chunk(b"IDAT", zlib.compress(bytes(raw), 6))
    png += _png_chunk(b"IEND", b"")
    return inject_png_ddat(png, payload)


_FONT5X7 = {
    "A": ("01110", "10001", "10001", "11111", "10001", "10001", "10001"),
    "B": ("11110", "10001", "10001", "11110", "10001", "10001", "11110"),
    "C": ("01111", "10000", "10000", "10000", "10000", "10000", "01111"),
    "D": ("11110", "10001", "10001", "10001", "10001", "10001", "11110"),
    "E": ("11111", "10000", "10000", "11110", "10000", "10000", "11111"),
    "F": ("11111", "10000", "10000", "11110", "10000", "10000", "10000"),
    "G": ("01111", "10000", "10000", "10111", "10001", "10001", "01111"),
    "H": ("10001", "10001", "10001", "11111", "10001", "10001", "10001"),
    "I": ("11111", "00100", "00100", "00100", "00100", "00100", "11111"),
    "J": ("00111", "00010", "00010", "00010", "00010", "10010", "01100"),
    "K": ("10001", "10010", "10100", "11000", "10100", "10010", "10001"),
    "L": ("10000", "10000", "10000", "10000", "10000", "10000", "11111"),
    "M": ("10001", "11011", "10101", "10101", "10001", "10001", "10001"),
    "N": ("10001", "11001", "10101", "10011", "10001", "10001", "10001"),
    "O": ("01110", "10001", "10001", "10001", "10001", "10001", "01110"),
    "P": ("11110", "10001", "10001", "11110", "10000", "10000", "10000"),
    "Q": ("01110", "10001", "10001", "10001", "10101", "10010", "01101"),
    "R": ("11110", "10001", "10001", "11110", "10100", "10010", "10001"),
    "S": ("01111", "10000", "10000", "01110", "00001", "00001", "11110"),
    "T": ("11111", "00100", "00100", "00100", "00100", "00100", "00100"),
    "U": ("10001", "10001", "10001", "10001", "10001", "10001", "01110"),
    "V": ("10001", "10001", "10001", "10001", "10001", "01010", "00100"),
    "W": ("10001", "10001", "10001", "10101", "10101", "10101", "01010"),
    "X": ("10001", "10001", "01010", "00100", "01010", "10001", "10001"),
    "Y": ("10001", "10001", "01010", "00100", "00100", "00100", "00100"),
    "Z": ("11111", "00001", "00010", "00100", "01000", "10000", "11111"),
    "0": ("01110", "10001", "10011", "10101", "11001", "10001", "01110"),
    "1": ("00100", "01100", "00100", "00100", "00100", "00100", "01110"),
    "2": ("01110", "10001", "00001", "00010", "00100", "01000", "11111"),
    "3": ("11110", "00001", "00001", "01110", "00001", "00001", "11110"),
    "4": ("00010", "00110", "01010", "10010", "11111", "00010", "00010"),
    "5": ("11111", "10000", "10000", "11110", "00001", "00001", "11110"),
    "6": ("01110", "10000", "10000", "11110", "10001", "10001", "01110"),
    "7": ("11111", "00001", "00010", "00100", "01000", "01000", "01000"),
    "8": ("01110", "10001", "10001", "01110", "10001", "10001", "01110"),
    "9": ("01110", "10001", "10001", "01111", "00001", "00001", "01110"),
    " ": ("00000",) * 7, "-": ("00000", "00000", "00000", "11111", "00000", "00000", "00000"),
    ".": ("00000", "00000", "00000", "00000", "00000", "01100", "01100"),
    "/": ("00001", "00010", "00010", "00100", "01000", "01000", "10000"),
    "(": ("00010", "00100", "01000", "01000", "01000", "00100", "00010"),
    ")": ("01000", "00100", "00010", "00010", "00010", "00100", "01000"),
    ":": ("00000", "01100", "01100", "00000", "01100", "01100", "00000"),
    "×": ("00000", "10001", "01010", "00100", "01010", "10001", "00000"),
    "Å": ("01110", "10001", "10101", "10101", "10001", "10001", "01110"),
}


def _unescape_xml(s):
    """Resolve the XML entities that can appear in SVG text content."""
    return (s.replace("&lt;", "<").replace("&gt;", ">")
             .replace("&quot;", '"').replace("&apos;", "'")
             .replace("&amp;", "&"))


def _draw_text(buf, put, text, anchor, x, y, size, rgb):
    """Blit a 5x7 bitmap string; used for axis labels in the PNG fallback.

    ``text`` is the element's character data. The built-in 5x7 font only
    covers ASCII (plus a handful of extras), so characters outside that set
    are skipped rather than drawn as garbage — the rasterised PNG stays
    legible, and the SVG (which is the authoritative artefact) keeps the
    full string.
    """
    text = _unescape_xml(text or "")
    px = max(1.0, size / 7.0)
    # Only glyphs that actually exist contribute to the measured width, so
    # text-anchor="middle" stays centred on the rendered part.
    drawable = [c for c in text if c in _FONT5X7 or c.upper() in _FONT5X7]
    total = len(drawable) * 6 * px
    cx = x - (total / 2 if anchor == "middle" else
              (total if anchor == "end" else 0))
    for ch in drawable:
        glyph = _FONT5X7.get(ch) or _FONT5X7.get(ch.upper())
        for ry, rowstr in enumerate(glyph):
            for rx, bit in enumerate(rowstr):
                if bit == "1":
                    for yy in range(int(ry * px), int((ry + 1) * px)):
                        for xx in range(int(rx * px), int((rx + 1) * px)):
                            put(int(cx + rx * px) + 0, int(y - size + yy), rgb)
        cx += 6 * px


# --------------------------------------------------------------------------
# PDF
# --------------------------------------------------------------------------
def svg_to_pdf(svg_text, payload, width=None, height=None):
    """Render the SVG vector subset into a PDF and embed ``payload``.

    Implemented as a hand-written PDF 1.4 writer (standard fonts only, so no
    font embedding is required) followed by
    :func:`dfig.pdfembed.embed_pdf`. Output is a normal, readable PDF that
    happens to carry the figure's data.
    """
    import re
    m = re.search(r'viewBox="0 0 ([\d.]+) ([\d.]+)"', svg_text)
    W = float(m.group(1)) if m else 800.0
    H = float(m.group(2)) if m else 600.0
    W = width or W
    H = height or H

    def hexcol(v, default=None):
        v = (v or "").strip()
        if v.startswith("#") and len(v) == 7:
            try:
                return tuple(int(v[1 + 2 * i:3 + 2 * i], 16) / 255.0 for i in range(3))
            except ValueError:
                pass
        if v.startswith("#") and len(v) == 4:
            # CSS shorthand: #rgb -> #rrggbb
            try:
                return tuple(int(c * 2, 16) / 255.0 for c in v[1:])
            except ValueError:
                pass
        return default

    ops = ["0.5 w", "1 J", "1 j"]
    for tag in ("line", "polyline", "polygon", "circle", "rect", "text"):
        if tag == "text":
            matches = re.finditer(r"<text\b([^>]*)>(.*?)</text>", svg_text, re.S)
        else:
            matches = re.finditer(r"<%s\b([^>]*)>" % tag, svg_text)
        for mm in matches:
            a = dict(re.findall(r'([\w:-]+)="([^"]*)"', mm.group(1)))
            col = hexcol(a.get("stroke")) or hexcol(a.get("fill"))
            if not col:
                continue
            ops.append("%.3f %.3f %.3f RG" % col)
            ops.append("%.3f %.3f %.3f rg" % col)
            lw = float(a.get("stroke-width", 1) or 1)
            ops.append("%.2f w" % max(0.3, lw))
            if tag == "line":
                ops.append("%.2f %.2f m %.2f %.2f l S"
                           % (float(a["x1"]), H - float(a["y1"]),
                              float(a["x2"]), H - float(a["y2"])))
            elif tag in ("polyline", "polygon"):
                pts = [p.split(",")[:2] for p in (a.get("points") or "").split() if "," in p]
                if len(pts) >= 2:
                    d = ["%.2f %.2f m" % (float(pts[0][0]), H - float(pts[0][1]))]
                    d += ["%.2f %.2f l" % (float(x), H - float(y)) for x, y in pts[1:]]
                    d.append("S" if tag == "polyline" else "h f")
                    ops.append(" ".join(d))
            elif tag == "circle":
                cx, cy, r = float(a["cx"]), float(a["cy"]), float(a["r"])
                k = r * 0.5523
                y = H - cy
                ops.append("%.2f %.2f m" % (cx + r, y))
                ops.append("%.2f %.2f %.2f %.2f %.2f %.2f c" % (cx + r, y + k, cx + k, y + r, cx, y + r))
                ops.append("%.2f %.2f %.2f %.2f %.2f %.2f c" % (cx - k, y + r, cx - r, y + k, cx - r, y))
                ops.append("%.2f %.2f %.2f %.2f %.2f %.2f c" % (cx - r, y - k, cx - k, y - r, cx, y - r))
                ops.append("%.2f %.2f %.2f %.2f %.2f %.2f c" % (cx + k, y - r, cx + r, y - k, cx + r, y))
                ops.append("f")
            elif tag == "rect" and a.get("x") is not None:
                x0 = float(a["x"]); y0 = H - (float(a["y"]) + float(a.get("height", 0)))
                ops.append("%.2f %.2f %.2f %.2f re f"
                           % (x0, y0, float(a.get("width", 0)), float(a.get("height", 0))))
            elif tag == "text":
                body = _unescape_xml(mm.group(2) or "")
                txt = "".join(ch if 32 <= ord(ch) < 127 else "?" for ch in body)
                if not txt.strip():
                    continue
                size = float(a.get("font-size", 12))
                x = float(a.get("x", 0)); y = H - float(a.get("y", 0))
                if a.get("text-anchor") == "middle":
                    x -= len(txt) * size * 0.3
                ops.append("BT /F1 %.2f Tf %.2f %.2f Td (%s) Tj ET"
                           % (size, x, y, _pdf_escape(txt)))

    content = ("\n".join(ops)).encode("latin-1", errors="replace")

    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %.2f %.2f] "
        b"/Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>"
        % (W, H),
        b"<< /Length %d >>\nstream\n" % len(content) + content + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]

    buf = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = [0]
    for i, body in enumerate(objs, start=1):
        offsets.append(len(buf))
        buf += b"%d 0 obj\n" % i + body + b"\nendobj\n"
    xref_at = len(buf)
    buf += b"xref\n0 %d\n" % (len(objs) + 1)
    buf += b"0000000000 65535 f \n"
    for off in offsets[1:]:
        buf += b"%010d 00000 n \n" % off
    buf += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (
        len(objs) + 1, xref_at)

    return embed_pdf(bytes(buf), payload)


def _pdf_escape(s):
    return s.replace("\\", r"\\").replace("(", r"\(").replace(")", r"\)")


# --------------------------------------------------------------------------
# one-shot API
# --------------------------------------------------------------------------
def structure_to_all(path_or_bytes, fmt=None, out_dir=".", stem=None,
                     title=None, png_scale=2):
    """Convert a structure file into ``.svg`` / ``.png`` / ``.pdf`` triplets.

    Returns ``(svg_path, png_path, pdf_path, composition)``. All three files
    carry an identical payload and all three read back through this package.
    """
    block, comp = read_structure(path_or_bytes, fmt)
    svg = svg_structure(block, comp, title=title)
    from .decoder import decode_svg  # local import to avoid a cycle
    payload = decode_svg(svg)
    if payload is None:
        raise RuntimeError("internal error: payload missing from generated SVG")
    png = svg_to_png(svg, payload, scale=png_scale)
    pdf = svg_to_pdf(svg, payload)

    stem = stem or (os.path.splitext(os.path.basename(
        path_or_bytes))[0] if isinstance(path_or_bytes, str)
        and os.path.sep in path_or_bytes else "structure")
    os.makedirs(out_dir, exist_ok=True)
    paths = []
    for ext, data in ((".svg", svg.encode()), (".png", png), (".pdf", pdf)):
        p = os.path.join(out_dir, stem + ext)
        mode = "wb"
        with open(p, mode) as fh:
            fh.write(data)
        paths.append(p)
    return paths[0], paths[1], paths[2], comp
