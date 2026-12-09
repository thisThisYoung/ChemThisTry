"""
dfig.pdfembed — PDF as a first-class dFIG carrier (via incremental update).

Why this module exists
----------------------
An earlier experiment (``pydfig.recovery``) tried to hide the payload in the
*vector path coordinates* of a PDF. That works inside an SVG but **dies the
moment a document passes through Word or PowerPoint**, because those writers
rewrite the content stream and re-emit coordinates from their own model. We
measured 0/6 recoveries on genuine Word→PDF output.

This module takes the opposite approach: instead of hiding data *inside* the
drawing, it **appends** it to the file as a new top-level object using the
PDF incremental-update mechanism (ISO 32000-1 §7.5.6). Consequences:

* The original page content is **byte-for-byte untouched**, so every viewer,
  editor and printer still renders the figure normally.
* The payload lives in a plain, uncompressed stream that a parser can read
  without decompressing anything.
* It survives any tool that preserves incremental updates — which, unlike a
  Word round-trip, is the common case for "author exports PDF and submits it".
* It is *not* invisible: the object is an ordinary, declared object. That is a
  deliberate trade — invisible-but-fragile versus visible-but-robust. A reader
  with ``qpdf`` or any PDF inspector can see the data, which is consistent
  with dFIG's goal of being *findable*, not covert.

What it is not: this does not make the payload survive a Word/PDF re-save.
Nothing can, short of re-embedding. See ``载体能力实测报告.md``.
"""

import json
import re
import zlib

__all__ = ["embed_pdf", "decode_pdf", "pdf_has_payload", "PdfEmbedError"]

#: Marker key written into the appended object so the decoder can find it fast.
_MARK = b"/dFIGPayload"

_OBJ_RE = re.compile(rb"(\d+)\s+(\d+)\s+obj\b")
_STARTXREF_RE = re.compile(rb"startxref\s+(\d+)")
_ROOT_RE = re.compile(rb"/Root\s+(\d+)\s+(\d+)\s+R")
_INFO_RE = re.compile(rb"/Info\s+(\d+)\s+(\d+)\s+R")


class PdfEmbedError(ValueError):
    """Raised when a byte string is not a usable PDF for embedding."""


def _looks_like_pdf(data: bytes) -> bool:
    return data[:5] == b"%PDF-" or b"%PDF-" in data[:1024]


def _scan(data: bytes):
    """Extract (max_object_number, last_startxref_offset, root, info)."""
    objs = _OBJ_RE.findall(data)
    max_obj = 0
    for num, _gen in objs:
        n = int(num)
        if n > max_obj:
            max_obj = n
    starts = _STARTXREF_RE.findall(data)
    last_start = int(starts[-1]) if starts else None
    roots = _ROOT_RE.findall(data)
    infos = _INFO_RE.findall(data)
    root = b"%d 0 R" % int(roots[-1][0]) if roots else b"1 0 R"
    info = b"%d 0 R" % int(int(infos[-1][0])) if infos else None
    return max_obj, last_start, root, info


def embed_pdf(pdf_bytes: bytes, payload: dict, compress: bool = False) -> bytes:
    """Append ``payload`` to a PDF as an incremental update; return new bytes.

    The original bytes are preserved verbatim — only new data is appended, and
    the new trailer points back at the previous cross-reference table via
    ``/Prev`` so the file stays a valid, openable PDF.

    Parameters
    ----------
    pdf_bytes : bytes
        An existing PDF. It is not modified.
    payload : dict
        A dFIG payload (must be JSON-serialisable).
    compress : bool
        Wrap the stream in a FlateDecode filter. Off by default so that the
        payload stays greppable with ``strings`` — useful when a reviewer or
        a reader wants to confirm what the file carries.
    """
    if not isinstance(pdf_bytes, (bytes, bytearray)):
        raise PdfEmbedError("pdf_bytes must be bytes")
    pdf_bytes = bytes(pdf_bytes)
    if not _looks_like_pdf(pdf_bytes):
        raise PdfEmbedError("input does not look like a PDF (missing %PDF- header)")

    body = json.dumps(payload, ensure_ascii=False, sort_keys=True).encode("utf-8")
    if compress:
        body = zlib.compress(body, 9)
        dict_extra = b" /Filter /FlateDecode"
    else:
        dict_extra = b""

    max_obj, last_start, root, info = _scan(pdf_bytes)

    out = bytearray(pdf_bytes)
    if not out.endswith(b"\n"):
        out += b"\n"

    new_obj = max_obj + 1
    obj_offset = len(out)

    out += b"%d 0 obj\n" % new_obj
    out += b"<< /Type /dFIGPayload /Version %s%s /Length %d >>\n" % (
        b'"2.0"', dict_extra, len(body))
    out += b"stream\n"
    out += body
    out += b"\nendstream\nendobj\n"

    xref_offset = len(out)
    # A cross-reference table must be sorted by object number and start with
    # the obligatory free entry for object 0.
    out += b"xref\n0 1\n0000000000 65535 f \n"
    out += b"%d 1\n%010d 00000 n \n" % (new_obj, obj_offset)

    out += b"trailer\n<< /Size %d /Root %s" % (new_obj + 1, root)
    if info:
        out += b" /Info %s" % info
    if last_start is not None:
        out += b" /Prev %d" % last_start
    out += b" >>\nstartxref\n%d\n%%%%EOF\n" % xref_offset

    return bytes(out)


def pdf_has_payload(pdf_bytes: bytes) -> bool:
    """True when the PDF carries a dFIG payload (cheap check, no parsing)."""
    return _MARK in bytes(pdf_bytes)


def decode_pdf(pdf_bytes: bytes):
    """Return the dFIG payload embedded by :func:`embed_pdf`, else ``None``.

    Scans for every object carrying the ``/dFIGPayload`` marker and returns the
    most recently appended one, so a PDF that has been re-embedded several
    times resolves to its latest payload.
    """
    if not isinstance(pdf_bytes, (bytes, bytearray)):
        return None
    data = bytes(pdf_bytes)
    if _MARK not in data:
        return None

    best = None
    # Walk every "... N 0 obj << ... /dFIGPayload ... >> stream ... endstream"
    for m in re.finditer(
            rb"(\d+)\s+(\d+)\s+obj\s*<<(.*?)>>\s*stream\r?\n", data, re.S):
        header = m.group(3)
        if _MARK not in header:
            continue
        start = m.end()
        end = data.find(b"endstream", start)
        if end < 0:
            continue
        raw = data[start:end]
        # A stream declared /Length may be followed by a newline before
        # "endstream"; strip only line breaks so binary payloads stay intact.
        if raw.endswith(b"\n"):
            raw = raw[:-1]
        if raw.endswith(b"\r"):
            raw = raw[:-1]
        if b"/FlateDecode" in header:
            try:
                raw = zlib.decompress(raw)
            except zlib.error:
                continue
        try:
            obj = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            continue
        best = (int(m.group(1)), obj)

    return best[1] if best else None
