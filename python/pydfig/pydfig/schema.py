"""
dfig.schema — dependency-free validation of dFIG payloads.

The formal JSON Schema (draft 2020-12) lives at
``schema/dfig-2.0.schema.json`` in the package and can be used with any JSON
Schema validator. This module provides a lightweight built-in check so the
package keeps working with zero dependencies.

Two levels of check are exposed:

* :func:`validate` returns **errors** only — conditions that make a payload
  non-conformant. It is what a writer should call before emitting a file.
* :func:`warnings_for` returns **advisory notes** — mostly the observation
  that a ``figure_type`` or ``structure.format`` is not in the registry.
  Unknown vocabulary is *not* an error: dFIG is designed to be extended by
  users, and a chemist with a domain-specific plot should not be blocked.

The authoritative vocabularies live in :mod:`dfig.registry`.
"""

from .registry import FIGURE_TYPES, STRUCTURE_FORMATS, CONTEXT_FIELDS

DFIG_NS = "https://dfig.ai4c/schema"
SCHEMA_VERSION = "2.0"
SCHEMA_URL = "https://dfig.ai4c/schema/dfig-2.0.schema.json"

_KNOWN_VERSIONS = {"1.0", "2.0"}

#: Payload fields that must be objects when present (scalar-valued metadata).
_OBJECT_FIELDS = ("axes", "provenance", "extra", "composition", "conditions",
                 "units", "instrument", "sample")

#: Payload fields that may be either an object or an array of records.
_OBJECT_OR_ARRAY_FIELDS = ("processing", "uncertainty")

#: Payload fields that must be arrays.
_ARRAY_FIELDS = ("references", "annotations")


def _is_number(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def validate(payload):
    """Validate a payload dict against the dFIG 2.0 schema.

    Returns a list of human-readable error strings; an empty list means valid.
    """
    errors = []
    if not isinstance(payload, dict):
        return ["payload is not a JSON object"]

    if payload.get("format") != "dFIG":
        errors.append('missing or invalid "format" (must be the string "dFIG")')

    version = payload.get("version")
    if version not in _KNOWN_VERSIONS:
        errors.append('missing or unsupported "version" (got %r, expected one of %s)'
                      % (version, sorted(_KNOWN_VERSIONS)))

    if not isinstance(payload.get("figure_type"), str) or not payload["figure_type"]:
        errors.append('missing or invalid "figure_type" (non-empty string required)')

    if "generated_at" in payload and not isinstance(payload["generated_at"], str):
        errors.append('"generated_at" must be an ISO 8601 string')

    if "caption" in payload and not isinstance(payload["caption"], str):
        errors.append('"caption" must be a string')

    if "smiles" in payload and not isinstance(payload["smiles"], str):
        errors.append('"smiles" must be a string')

    if "doi" in payload and not isinstance(payload["doi"], str):
        errors.append('"doi" must be a string')
    if "license" in payload and not isinstance(payload["license"], str):
        errors.append('"license" must be a string')

    # ── structure block ──────────────────────────────────────────────────
    if "structure" in payload:
        st = payload["structure"]
        if not isinstance(st, dict):
            errors.append('"structure" must be an object {"format", "content"}')
        else:
            fmt = st.get("format")
            if fmt not in STRUCTURE_FORMATS:
                errors.append('"structure.format" %r is not in the dFIG registry '
                              "(%d registered formats; see dfig.registry.STRUCTURE_FORMATS)"
                              % (fmt, len(STRUCTURE_FORMATS)))
            if not isinstance(st.get("content"), str) or not st.get("content"):
                errors.append('"structure.content" must be a non-empty string (the structure file text)')

    # ── observation arrays ───────────────────────────────────────────────
    for field in ("points", "eval_points"):
        if field in payload:
            pts = payload[field]
            if not isinstance(pts, list):
                errors.append('"%s" must be an array' % field)
            else:
                for i, p in enumerate(pts):
                    if not isinstance(p, dict):
                        errors.append('"%s[%d]" must be an object' % (field, i))
                        continue
                    for k in ("x", "y"):
                        if k in p and not _is_number(p[k]):
                            errors.append('"%s[%d].%s" must be a number' % (field, i, k))

    if "curves" in payload:
        curves = payload["curves"]
        if not isinstance(curves, list):
            errors.append('"curves" must be an array')
        else:
            for i, c in enumerate(curves):
                if not isinstance(c, dict) or not isinstance(c.get("x"), list) or not isinstance(c.get("y"), list):
                    errors.append('"curves[%d]" must be an object with parallel "x"/"y" arrays' % i)
                    continue
                if len(c["x"]) != len(c["y"]):
                    errors.append('"curves[%d]" has mismatched x/y lengths (%d vs %d)'
                                  % (i, len(c["x"]), len(c["y"])))

    # ── experimental-context metadata ────────────────────────────────────
    for field in _OBJECT_FIELDS:
        if field in payload and not isinstance(payload[field], dict):
            errors.append('"%s" must be an object' % field)

    for field in _OBJECT_OR_ARRAY_FIELDS:
        if field in payload and not isinstance(payload[field], (dict, list)):
            errors.append('"%s" must be an object or an array' % field)

    for field in _ARRAY_FIELDS:
        if field in payload and not isinstance(payload[field], list):
            errors.append('"%s" must be an array' % field)

    if isinstance(payload.get("composition"), dict):
        for el, n in payload["composition"].items():
            if not isinstance(el, str) or not el:
                errors.append('"composition" keys must be element symbols, got %r' % el)
                break
            if not _is_number(n) or n < 0:
                errors.append('"composition[%r]" must be a non-negative number' % el)
                break

    return errors


def warnings_for(payload):
    """Advisory notes about a payload — unknown vocabulary, thin context.

    These are *not* errors. dFIG intends to be extensible, so an unregistered
    ``figure_type`` is reported rather than rejected.
    """
    notes = []
    if not isinstance(payload, dict):
        return ["payload is not a JSON object"]

    ftype = payload.get("figure_type")
    if isinstance(ftype, str) and ftype and ftype not in FIGURE_TYPES:
        notes.append('figure_type %r is not registered (%d types available); '
                     "consumers filtering by category will not recognise it"
                     % (ftype, len(FIGURE_TYPES)))
    elif isinstance(ftype, str) and ftype in FIGURE_TYPES:
        data_kind = FIGURE_TYPES[ftype].get("data")
        if data_kind == "structure" and "structure" not in payload and "smiles" not in payload:
            notes.append('figure_type %r normally carries a "structure" or "smiles" block' % ftype)
        if data_kind in ("points", "spectrum", "matrix") and "points" not in payload \
                and "curves" not in payload:
            notes.append('figure_type %r normally carries "points" or "curves"' % ftype)

    st = payload.get("structure")
    if isinstance(st, dict):
        fmt = st.get("format")
        entry = STRUCTURE_FORMATS.get(fmt)
        if entry and not entry.get("parser"):
            notes.append('structure.format %r is verbatim-only: a consumer cannot '
                         "recover the composition without an external parser" % fmt)

    if isinstance(payload.get("composition"), dict) and "structure" in payload:
        notes.append('both "composition" and "structure" are present; prefer '
                     '"composition" for the element multiset and treat the structure '
                     "block as the authoritative record")

    for field in ("conditions", "processing", "uncertainty"):
        if field not in payload:
            notes.append('payload carries no "%s"; for a materials figure this is '
                         "information a rasterised plot can never recover" % field)

    if isinstance(payload.get("caption"), str) and len(payload["caption"]) < 10:
        notes.append('"caption" is very short; a self-describing figure should state '
                     "what is plotted, not only what it is called")

    return notes


def describe_registry():
    """Human-readable summary of the vocabularies this build understands."""
    cats = {}
    for name, meta in FIGURE_TYPES.items():
        cats.setdefault(meta["category"], []).append(name)
    lines = ["dFIG 2.0 registered vocabularies",
             "figure types (%d in %d categories):" % (len(FIGURE_TYPES), len(cats))]
    for cat in sorted(cats):
        lines.append("  %-22s %s" % (cat, ", ".join(sorted(cats[cat]))))
    with_parser = [f for f, m in STRUCTURE_FORMATS.items() if m.get("parser")]
    verbatim = [f for f, m in STRUCTURE_FORMATS.items() if not m.get("parser")]
    lines.append("structure formats with composition recovery (%d): %s"
                 % (len(with_parser), ", ".join(sorted(with_parser))))
    lines.append("structure formats accepted verbatim only (%d): %s"
                 % (len(verbatim), ", ".join(sorted(verbatim))))
    lines.append("experimental-context fields: %s" % ", ".join(sorted(CONTEXT_FIELDS)))
    return "\n".join(lines)
