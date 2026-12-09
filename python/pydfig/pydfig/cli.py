"""
dfig.cli — command line interface.

Usage:
    python -m dfig decode <file>            # print the embedded JSON payload
    python -m dfig validate <file>          # validate payload against dFIG 2.0 schema
    python -m dfig info <file>              # one-line summary
    python -m dfig extract-structure <file> [-o OUT]  # write hidden structure to disk
    python -m dfig encode-png <png> --payload P.json [-o OUT]
                                            # inject a dFIG payload into a PNG (dDat chunk)
"""

import argparse
import json
import os
import sys

from .decoder import decode_any
from .schema import validate
from .structure import structure_composition, parse_smiles_composition
from .encoder import inject_png_ddat


def _info(payload):
    ft = payload.get("figure_type", "?")
    n_pts = len(payload.get("points", []))
    n_curves = len(payload.get("curves", []))
    parts = [f"type={ft}", f"version={payload.get('version', '?')}",
             f"points={n_pts}", f"curves={n_curves}"]
    if payload.get("smiles"):
        parts.append(f"smiles={payload['smiles']}")
    if payload.get("structure"):
        st = payload["structure"]
        try:
            comp = structure_composition(st)
            comp_s = ",".join(f"{e}:{n}" for e, n in sorted(comp.items()))
        except Exception:
            comp_s = "unparsed"
        parts.append(f"structure={st.get('format')}({comp_s})")
    if payload.get("caption"):
        cap = payload["caption"]
        parts.append(f"caption={cap[:60]}{'...' if len(cap) > 60 else ''}")
    return "  ".join(parts)


def main(argv=None):
    ap = argparse.ArgumentParser(prog="dfig", description="dFIG self-describing figure toolkit")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p_dec = sub.add_parser("decode", help="print the embedded JSON payload")
    p_dec.add_argument("file")

    p_val = sub.add_parser("validate", help="validate payload against the dFIG 2.0 schema")
    p_val.add_argument("file")

    p_inf = sub.add_parser("info", help="one-line summary of the payload")
    p_inf.add_argument("file")

    p_ext = sub.add_parser("extract-structure", help="write the hidden structure file to disk")
    p_ext.add_argument("file")
    p_ext.add_argument("-o", "--out", default=None)

    p_enc = sub.add_parser("encode-png", help="inject a dFIG payload into a PNG (dDat chunk)")
    p_enc.add_argument("png", help="input PNG file")
    p_enc.add_argument("--payload", required=True, help="JSON file with the dFIG payload")
    p_enc.add_argument("-o", "--out", default=None, help="output PNG (default: input name + _dfig.png)")

    args = ap.parse_args(argv)

    if args.cmd == "encode-png":
        with open(args.payload, encoding="utf-8") as f:
            pl = json.load(f)
        with open(args.png, "rb") as f:
            png_bytes = f.read()
        out = args.out or (os.path.splitext(args.png)[0] + "_dfig.png")
        with open(out, "wb") as f:
            f.write(inject_png_ddat(png_bytes, pl))
        print("dFIG payload injected ->", out)
        return 0

    payload = decode_any(args.file)
    if payload is None:
        print("no dFIG payload found in", args.file, file=sys.stderr)
        return 1

    if args.cmd == "decode":
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return 0

    if args.cmd == "validate":
        errors = validate(payload)
        if errors:
            print(f"INVALID ({len(errors)} error(s)):")
            for e in errors:
                print(" -", e)
            return 1
        print("VALID dFIG payload")
        return 0

    if args.cmd == "info":
        print(_info(payload))
        return 0

    if args.cmd == "extract-structure":
        st = payload.get("structure")
        if not st:
            print("payload has no hidden structure", file=sys.stderr)
            return 1
        out = args.out or f"structure.{st.get('format', 'txt')}"
        with open(out, "w", encoding="utf-8") as f:
            f.write(st["content"])
        print("written:", out)
        return 0

    return 1


if __name__ == "__main__":
    sys.exit(main())
