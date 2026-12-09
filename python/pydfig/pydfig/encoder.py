"""
dfig.encoder — minimal dFIG 2.0 writer (pure standard library).

Provides the payload builder plus three embedding primitives:

  * ``embed_in_svg``     : insert a <metadata> JSON payload into existing SVG text
  * ``inject_png_ddat``  : insert a `dDat` private chunk into existing PNG bytes
  * ``encode_dfigz``     : pack figure.png + data.json + manifest.json into a ZIP

For full-featured figure renderers (scatter/line/molecule/slab with axes and
styling), see the companion generator `dfig_svg.py` in the dFIG AI4C package.
"""

import json
import re
import struct
import zipfile
import zlib
from datetime import datetime, timezone

SVG_NS = "http://www.w3.org/2000/svg"
DFIG_NS = "https://dfig.ai4c/schema"
SCHEMA_VERSION = "2.0"

_PNG_SIG = b"\x89PNG\r\n\x1a\n"


def build_payload(figure_type, points=None, curves=None, axes=None, provenance=None,
                  extra=None, caption=None, smiles=None, structure=None,
                  eval_points=None, version=SCHEMA_VERSION, composition=None,
                  conditions=None, processing=None, uncertainty=None, units=None,
                  instrument=None, sample=None, references=None, annotations=None,
                  license=None, doi=None):
    """Construct a dFIG metadata payload.

    Parameters
    ----------
    figure_type : str   Semantic figure type (scatter, line, xrd, molecule, slab, ...).
    points      : list  Exact data points (dicts with numeric x,y; molecule/slab may add element,z).
    curves      : list  Continuous curves as {"x": [...], "y": [...], "label": ...}.
    axes        : dict  {"x": {"label","unit","range"}, "y": {...}}.
    provenance  : dict  Free-form domain/technique/method/project metadata.
    extra       : dict  Domain-specific extension fields.
    caption     : str   Human-readable figure caption.
    smiles      : str   SMILES of the depicted molecule (molecular figures).
    structure   : dict  Hidden structure file {"format": "pdb"|"cif"|"vasp"|"poscar"|"xyz",
                        "content": "..."} — not rendered, machine-readable only.
    eval_points : list  Ground-truth points for the OCR-vs-dFIG benchmark.

    Experimental-context fields (all optional, all first-class in dFIG 2.0 —
    see ``dfig.registry.CONTEXT_FIELDS``):

    composition : dict  Element multiset {element: count}, so a consumer can skip
                   re-parsing the structure block.
    conditions  : dict  Temperature, pressure, potential, atmosphere, solvent…
    processing  : dict|list  Baseline correction, smoothing, normalisation…
    uncertainty : dict|list  Per-point or per-series error bars.
    units       : dict  Unit dictionary {quantity: unit}.
    instrument  : dict  Instrument model and acquisition settings.
    sample      : dict  Sample identity, batch, synthesis route, pretreatment.
    references  : list  Related DOIs / citations.
    annotations : list  In-figure callouts.
    license     : str   Reuse license for the payload.
    doi         : str   DOI of the deposited dataset.
    """
    payload = {
        "format": "dFIG",
        "version": version,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "figure_type": figure_type,
        "caption": caption or "",
        "axes": axes or {},
        "points": points or [],
        "curves": curves or [],
        "provenance": provenance or {},
    }
    if smiles:
        payload["smiles"] = smiles
    if structure:
        payload["structure"] = structure
    if eval_points:
        payload["eval_points"] = eval_points
    if extra:
        payload["extra"] = extra
    # experimental-context fields: written in a stable order so that two
    # payloads built from the same inputs are byte-identical apart from
    # ``generated_at`` (which keeps re-embedding diff-friendly)
    for key, val in (("composition", composition), ("conditions", conditions),
                     ("processing", processing), ("uncertainty", uncertainty),
                     ("units", units), ("instrument", instrument),
                     ("sample", sample), ("references", references),
                     ("annotations", annotations), ("license", license),
                     ("doi", doi)):
        if val is not None:
            payload[key] = val
    return payload


def metadata_block(payload):
    """Render the payload as an SVG <metadata> block (JSON inside CDATA)."""
    js = json.dumps(payload, ensure_ascii=False, indent=2)
    return (
        "<metadata>\n"
        f'  <dfig:payload xmlns:dfig="{DFIG_NS}" format="dFIG" '
        f'version="{payload.get("version", SCHEMA_VERSION)}">\n'
        f"  <![CDATA[\n{js}\n]]>\n"
        "  </dfig:payload>\n"
        "</metadata>\n"
    )


def embed_in_svg(svg_text, payload):
    """Insert a dFIG <metadata> block right after the root <svg ...> tag.

    The visual content is untouched: every compliant SVG renderer ignores
    <metadata>, so the figure looks identical while becoming machine-readable.
    """
    if "<metadata>" in svg_text:
        raise ValueError("SVG already contains a <metadata> block; refusing to duplicate")
    m = re.search(r"<svg\b[^>]*>", svg_text)
    if m is None:
        raise ValueError("no root <svg> tag found")
    insert_at = m.end()
    return svg_text[:insert_at] + metadata_block(payload) + svg_text[insert_at:]


def _chunk(chunk_type, data):
    return (struct.pack(">I", len(data)) + chunk_type + data
            + struct.pack(">I", zlib.crc32(chunk_type + data) & 0xFFFFFFFF))


def inject_png_ddat(png_bytes, payload):
    """Insert a `dDat` private chunk (JSON payload) before IEND; return new PNG bytes.

    `dDat` is a legal ancillary/private PNG chunk (lowercase second letter),
    so the result remains a valid PNG that any viewer can open.
    """
    png_bytes = bytes(png_bytes)
    if png_bytes[:8] != _PNG_SIG:
        raise ValueError("not a PNG file")
    idx = png_bytes.rfind(b"IEND")
    if idx < 4:
        raise ValueError("PNG has no IEND chunk")
    chunk_start = idx - 4  # step back to the IEND length field
    ddat = _chunk(b"dDat", json.dumps(payload, ensure_ascii=False).encode("utf-8"))
    return png_bytes[:chunk_start] + ddat + png_bytes[chunk_start:]


def encode_dfigz(png_bytes, payload, out_path):
    """Pack figure.png + data.json + manifest.json into a .dfigz ZIP container.

    The ZIP form survives image re-encoding pipelines that would strip PNG
    private chunks: the data lives next to the pixels, not inside them.
    """
    manifest = {
        "format": "dFIGz",
        "version": payload.get("version", SCHEMA_VERSION),
        "contains": ["figure.png", "data.json"],
        "generated_at": payload.get("generated_at"),
    }
    with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("figure.png", bytes(png_bytes))
        z.writestr("data.json", json.dumps(payload, ensure_ascii=False, indent=2))
        z.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
    return out_path
