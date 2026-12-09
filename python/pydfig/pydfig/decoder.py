"""
dfig.decoder — read dFIG payloads from SVG / PNG / .dfigz files.

Three embedding channels are supported:

1. SVG ``<metadata>`` JSON payload (primary channel, dFIG 2.0).
2. SVG per-element ``data-*`` attributes (redundancy channel; useful for
   spot-checking and as a fallback when the metadata block is stripped).
3. PNG private ancillary chunk ``dDat`` + ``.dfigz`` ZIP container (dFIG 1.x).
"""

import io
import json
import re
import struct
import zipfile

_PNG_SIG = b"\x89PNG\r\n\x1a\n"


def _read_text(source):
    """Accept a filesystem path, raw text, or bytes; return text."""
    if isinstance(source, (bytes, bytearray)):
        return bytes(source).decode("utf-8")
    if isinstance(source, str) and source.lstrip().startswith("<"):
        return source
    with open(source, "r", encoding="utf-8") as f:
        return f.read()


def decode_svg(source):
    """Extract the dFIG JSON payload from an SVG file/string.

    Returns the payload dict, or None if no <metadata> payload is present.
    """
    text = _read_text(source)
    m = re.search(r"<metadata>(.*?)</metadata>", text, re.S)
    if not m:
        return None
    inner = m.group(1)
    cdata = re.search(r"<!\[CDATA\[(.*?)\]\]>", inner, re.S)
    js = cdata.group(1) if cdata else re.sub(r"<[^>]+>", "", inner)
    return json.loads(js)


def extract_datapoints(source):
    """Extract per-element ``data-*`` attributes (the redundancy channel).

    Every graphical element a dFIG encoder produces carries its own copy of
    the underlying values, e.g. ``<circle ... data-x="-1.95" data-y="0.42"
    data-material="NiO"/>``. This function collects them all.

    Returns a list of dicts; numeric-looking values are converted to float.
    """
    text = _read_text(source)
    out = []
    for m in re.finditer(r"<(circle|rect|path|line|polyline|text)\b[^>]*>", text):
        tag = m.group(0)
        attrs = dict(re.findall(r'(data-[\w-]+)="([^"]*)"', tag))
        if not attrs:
            continue
        rec = {}
        for k, v in attrs.items():
            key = k[len("data-"):]
            try:
                rec[key] = float(v)
            except ValueError:
                rec[key] = v
        out.append(rec)
    return out


def decode_png(source):
    """Extract the JSON payload from a PNG ``dDat`` private chunk.

    Accepts a path or raw PNG bytes. Returns the payload dict or None.
    """
    if isinstance(source, (bytes, bytearray)):
        data = bytes(source)
    else:
        with open(source, "rb") as f:
            data = f.read()
    if data[:8] != _PNG_SIG:
        raise ValueError("not a PNG/dFIG file")
    i = 8
    while i < len(data):
        length = struct.unpack(">I", data[i:i + 4])[0]
        ctype = data[i + 4:i + 8]
        cdata = data[i + 8:i + 8 + length]
        if ctype == b"dDat":
            return json.loads(cdata.decode("utf-8"))
        i += 12 + length
    return None


def decode_dfigz(source):
    """Unpack a .dfigz ZIP container and return the payload (data.json)."""
    with zipfile.ZipFile(source, "r") as z:
        return json.loads(z.read("data.json").decode("utf-8"))


def decode_any(source):
    """Auto-detect the container and decode the payload.

    Dispatch order: .dfigz extension -> PNG signature -> SVG text probe.
    Returns the payload dict or None.
    """
    if isinstance(source, str) and source.endswith(".dfigz"):
        return decode_dfigz(source)
    if isinstance(source, (bytes, bytearray)) and bytes(source)[:8] == _PNG_SIG:
        return decode_png(source)
    if isinstance(source, str):
        with open(source, "rb") as f:
            head = f.read(8)
        if head == _PNG_SIG:
            return decode_png(source)
    return decode_svg(source)
