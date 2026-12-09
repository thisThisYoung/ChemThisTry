"""
dfig.structure — dependency-free structure utilities for dFIG payloads.

These helpers let a parser/agent verify or compare the *hidden* chemistry
inside a dFIG file without cheminformatics dependencies (no RDKit needed):

  * ``parse_smiles_composition`` : element multiset of a SMILES string
  * ``parse_poscar``             : elements/counts from a VASP POSCAR text
  * ``parse_pdb``                : elements/counts from PDB ATOM/HETATM records
  * ``structure_composition``    : dispatch on a dFIG ``structure`` block
  * ``composition_f1``           : multiset F1 between two compositions,
                                   used by the structure-reconstruction benchmark

Note on scope: the SMILES parser counts *explicitly written* atoms (heavy
atoms in the organic subset, bracket atoms, and bracket H counts). It does
not infer implicit hydrogens. Since both sides of a comparison (ground truth
and model output) go through the same parser, the comparison is consistent.
"""

import re

# Common two-letter element symbols that may appear in SMILES.
_TWO_LETTER = {
    "Cl", "Br", "Si", "Na", "Li", "Al", "Ca", "Fe", "Ni", "Cu", "Zn", "Ti",
    "Pt", "Mg", "Mn", "Co", "Cr", "Ag", "Au", "Pd", "Ir", "Rh", "Ru", "Os",
    "Sn", "Pb", "Hg", "Cd", "Se", "Te", "As", "Sb", "Bi", "Ga", "Ge", "In",
    "Tl", "Ba", "Sr", "Cs", "Rb", "La", "Ce", "Mo", "Nb", "Zr", "Hf", "Ta",
    "W", "Re", "Sc", "V", "K",
}
# Single uppercase organic-subset atoms valid outside brackets.
_ORGANIC = {"B", "C", "N", "O", "P", "S", "F", "I", "H"}
# Aromatic lowercase atoms -> their elements.
_AROMATIC = {"b": "B", "c": "C", "n": "N", "o": "O", "p": "P", "s": "S"}


def _add(comp, element, count=1):
    comp[element] = comp.get(element, 0) + count


def parse_smiles_composition(smiles):
    """Parse a SMILES string into an element multiset {element: count}.

    Handles: organic subset atoms, aromatic lowercase atoms, two-letter
    symbols (Cl, Br, Si, ...), and bracket atoms ``[...]`` including bracket
    hydrogen counts (e.g. ``[NH4+]`` -> N:1, H:4). Ring closures, bond
    symbols, charges and stereo markers are ignored.
    """
    comp = {}
    i, n = 0, len(smiles)
    while i < n:
        ch = smiles[i]
        if ch == "[":
            j = smiles.find("]", i + 1)
            if j < 0:
                break
            i = _parse_bracket(smiles[i + 1:j], comp, j + 1)
            continue
        if i + 1 < n and smiles[i:i + 2] in _TWO_LETTER:
            _add(comp, smiles[i:i + 2])
            i += 2
            continue
        if ch in _ORGANIC:
            _add(comp, ch)
            i += 1
            continue
        if ch in _AROMATIC:
            _add(comp, _AROMATIC[ch])
            i += 1
            continue
        # bond/ring/stereo/charge characters: skip
        i += 1
    return comp


def _parse_bracket(content, comp, next_i):
    """Parse the inside of a bracket atom expression like 'NH4+', 'nH', '13CH3'."""
    m = re.match(r"\d*([A-Z][a-z]?|[bcnops])", content)
    if not m:
        return next_i
    sym = m.group(1)
    element = _AROMATIC.get(sym, sym)
    _add(comp, element)
    # bracket hydrogens: 'H' optionally followed by a count
    rest = content[m.end():]
    hm = re.match(r"H(\d*)", rest)
    if hm:
        _add(comp, "H", int(hm.group(1)) if hm.group(1) else 1)
    return next_i


def parse_poscar(text):
    """Parse a VASP POSCAR/CONTCAR text.

    Returns {"elements": [...], "counts": [...], "composition": {el: n}}.
    Supports the VASP 5 format (element line followed by counts line).
    """
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    if len(lines) < 7:
        raise ValueError("POSCAR text too short")
    # lines: 0 comment, 1 scale, 2-4 lattice, 5 elements, 6 counts
    elements = lines[5].split()
    try:
        counts = [int(x) for x in lines[6].split()]
    except ValueError:
        raise ValueError("POSCAR counts line is not integers (VASP 4 format without element line is unsupported)")
    if len(elements) != len(counts):
        raise ValueError("POSCAR element/count length mismatch")
    return {
        "elements": elements,
        "counts": counts,
        "composition": dict(zip(elements, counts)),
    }


def parse_pdb(text):
    """Parse PDB ATOM/HETATM records into an element multiset.

    Uses the element column (77-78) when present, falling back to the
    leading letter(s) of the atom name.
    """
    comp = {}
    for line in text.splitlines():
        if not (line.startswith("ATOM") or line.startswith("HETATM")):
            continue
        element = line[76:78].strip() if len(line) >= 78 else ""
        if not element:
            name = line[12:16].strip()
            m = re.match(r"([A-Za-z]{1,2})", name)
            element = m.group(1).capitalize() if m else "X"
        else:
            element = element.capitalize()
        _add(comp, element)
    return comp


def structure_composition(structure):
    """Return the element multiset of a dFIG ``structure`` block.

    ``structure`` = {"format": "<registered format>", "content": "..."}.
    Dispatch goes through the registry so that adding a format is a one-line
    change in ``dfig.registry`` plus a parser entry, not an edit here.

    Raises ``ValueError`` for unregistered formats, and propagates the
    parser's own error when a registered format's text cannot be read.
    """
    from . import registry

    fmt = (structure.get("format") or "").lower()
    content = structure.get("content", "")
    if not fmt:
        raise ValueError("structure block has no 'format'")

    entry = registry.STRUCTURE_FORMATS.get(fmt)
    if entry is None:
        raise ValueError(
            f"unsupported structure format: {fmt!r} "
            f"(registered: {', '.join(sorted(registry.STRUCTURE_FORMATS))})"
        )
    parser_name = entry.get("parser")
    if not parser_name:
        raise ValueError(
            f"structure format {fmt!r} is accepted and round-tripped verbatim, "
            "but this package does not implement composition recovery for it"
        )
    return PARSERS[parser_name](content)


def _parse_xyz(text):
    comp = {}
    lines = text.splitlines()
    for line in lines[2:]:  # skip atom count + comment
        parts = line.split()
        if len(parts) >= 4:
            _add(comp, parts[0].capitalize())
    return comp


def _parse_cif(text):
    """Best-effort CIF composition: collects _atom_site_type_symbol values
    from the atom-site loop (falls back to _atom_site_label prefixes)."""
    lines = text.splitlines()
    # find the loop containing _atom_site_type_symbol or _atom_site_label
    tags = []
    data_lines = []
    in_loop = False
    for i, line in enumerate(lines):
        s = line.strip()
        if s.lower().startswith("loop_"):
            in_loop = True
            tags = []
            data_lines = []
            continue
        if in_loop and s.startswith("_"):
            tags.append(s)
            continue
        if in_loop and tags and s and not s.startswith("_") and not s.startswith("#"):
            data_lines = lines[i:]
            if any("_atom_site_type_symbol" in t or "_atom_site_label" in t for t in tags):
                break
            in_loop = False
    col = -1
    for k, t in enumerate(tags):
        if "_atom_site_type_symbol" in t:
            col = k
            break
    if col < 0:
        for k, t in enumerate(tags):
            if "_atom_site_label" in t:
                col = k
                break
    if col < 0:
        raise ValueError("CIF: no atom-site type/label column found")
    comp = {}
    for line in data_lines:
        s = line.strip()
        if not s or s.startswith("_") or s.startswith("#") or s.lower().startswith(("loop_", "data_")):
            if data_lines and comp:
                break
            continue
        parts = s.split()
        if len(parts) <= col:
            continue
        m = re.match(r"([A-Z][a-z]?)", parts[col])
        if m:
            _add(comp, m.group(1))
    return comp


def composition_f1(gt_comp, pred_comp):
    """Multiset F1 between two element compositions.

    tp = sum over elements of min(gt, pred); precision/recall are computed
    against the total atom counts. Returns (precision, recall, f1), each in
    [0, 1]; an exact composition match yields (1.0, 1.0, 1.0).
    """
    gt_total = sum(gt_comp.values())
    pred_total = sum(pred_comp.values())
    if gt_total == 0 or pred_total == 0:
        return 0.0, 0.0, 0.0
    tp = sum(min(gt_comp.get(e, 0), pred_comp.get(e, 0)) for e in set(gt_comp) | set(pred_comp))
    precision = tp / pred_total
    recall = tp / gt_total
    f1 = 2 * precision * recall / (precision + recall) if (precision + recall) else 0.0
    return precision, recall, f1


# ===========================================================================
# Additional structure-format parsers
# ===========================================================================
# Every parser below returns a plain element multiset {element: count} so that
# it satisfies the contract of ``structure_composition``. They are all pure
# text processing — no RDKit, no ASE, no third-party dependency — which keeps
# pydfig installable with zero dependencies.
#
# Element-symbol normalisation: strip whitespace, then fix case. ``.capitalize()``
# turns "NI"/"ni"/"Ni" into "Ni" while leaving single-letter symbols correct.

_SYM_RE = re.compile(r"^([A-Z][a-z]?)$")

#: Symbols accepted as element names when a format stores *atom names*
#: (e.g. GROMACS "OW"/"HW", LAMMPS type names) rather than element symbols.
_SYMBOLS = {
    "H", "He", "Li", "Be", "B", "C", "N", "O", "F", "Ne", "Na", "Mg", "Al",
    "Si", "P", "S", "Cl", "Ar", "K", "Ca", "Sc", "Ti", "V", "Cr", "Mn", "Fe",
    "Co", "Ni", "Cu", "Zn", "Ga", "Ge", "As", "Se", "Br", "Kr", "Rb", "Sr",
    "Y", "Zr", "Nb", "Mo", "Tc", "Ru", "Rh", "Pd", "Ag", "Cd", "In", "Sn",
    "Sb", "Te", "I", "Xe", "Cs", "Ba", "La", "Ce", "Pr", "Nd", "Pm", "Sm",
    "Eu", "Gd", "Tb", "Dy", "Ho", "Er", "Tm", "Yb", "Lu", "Hf", "Ta", "W",
    "Re", "Os", "Ir", "Pt", "Au", "Hg", "Tl", "Pb", "Bi", "Po", "At", "Rn",
    "Fr", "Ra", "Ac", "Th", "Pa", "U", "Np", "Pu",
}

#: Standard atomic weights, used to recover an element from a mass value
#: when a format stores only masses (LAMMPS ``Masses`` block).
_MASSES = {
    "H": 1.008, "He": 4.003, "Li": 6.94, "Be": 9.012, "B": 10.81, "C": 12.011,
    "N": 14.007, "O": 15.999, "F": 18.998, "Ne": 20.180, "Na": 22.990,
    "Mg": 24.305, "Al": 26.982, "Si": 28.085, "P": 30.974, "S": 32.06,
    "Cl": 35.45, "Ar": 39.948, "K": 39.098, "Ca": 40.078, "Sc": 44.956,
    "Ti": 47.867, "V": 50.942, "Cr": 51.996, "Mn": 54.938, "Fe": 55.845,
    "Co": 58.933, "Ni": 58.693, "Cu": 63.546, "Zn": 65.38, "Ga": 69.723,
    "Ge": 72.630, "As": 74.922, "Se": 78.971, "Br": 79.904, "Kr": 83.798,
    "Rb": 85.468, "Sr": 87.62, "Y": 88.906, "Zr": 91.224, "Nb": 92.906,
    "Mo": 95.95, "Ru": 101.07, "Rh": 102.91, "Pd": 106.42, "Ag": 107.87,
    "Cd": 112.41, "In": 114.82, "Sn": 118.71, "Sb": 121.76, "Te": 127.60,
    "I": 126.90, "Xe": 131.29, "Cs": 132.91, "Ba": 137.33, "La": 138.91,
    "Ce": 140.12, "Nd": 144.24, "Sm": 150.36, "Eu": 151.96, "Gd": 157.25,
    "Tb": 158.93, "Dy": 162.50, "Ho": 164.93, "Er": 167.26, "Tm": 168.93,
    "Yb": 173.05, "Lu": 174.97, "Hf": 178.49, "Ta": 180.95, "W": 183.84,
    "Re": 186.21, "Os": 190.23, "Ir": 192.22, "Pt": 195.08, "Au": 196.97,
    "Hg": 200.59, "Tl": 204.38, "Pb": 207.2, "Bi": 208.98, "Th": 232.04,
    "U": 238.03,
}


def _norm(symbol):
    """Normalise a chemical symbol to correct case, or '' if not one."""
    s = (symbol or "").strip()
    if not s:
        return ""
    if s.isalpha() and len(s) <= 2:
        return s.capitalize()
    return s


def _element_from_name(name):
    """Map an *atom name* (not a symbol) onto an element symbol.

    Simulation codes name atoms rather than element-symbolise them: GROMACS
    writes ``OW``/``HW`` for water, ``NA`` for sodium, ``CL`` for chlorine;
    force fields append numeric suffixes (``C1``, ``HW2``). The rule used here
    is the conventional one: strip trailing digits, then accept a one- or
    two-letter token if it is a real symbol, otherwise fall back to the first
    letter when that letter alone is a real symbol.
    """
    s = re.sub(r"[\d_+\-]", "", (name or "").strip())
    if not s:
        return ""
    if not s.isalpha():
        return ""
    if len(s) == 1:
        return s.upper() if s.upper() in _SYMBOLS else ""
    two = s[:2].capitalize()
    if two in _SYMBOLS:
        return two
    one = s[0].upper()
    return one if one in _SYMBOLS else ""


def _element_from_mass(value):
    """Nearest standard atomic weight within a 0.6 amu tolerance."""
    try:
        m = float(value)
    except (TypeError, ValueError):
        return ""
    best, best_d = "", 1e9
    for sym, w in _MASSES.items():
        d = abs(w - m)
        if d < best_d:
            best, best_d = sym, d
    return best if best_d <= 0.6 else ""



def parse_mmcif(text):
    """Parse mmCIF (PDBx) ``_atom_site.type_symbol`` from the atom-site loop.

    mmCIF uses the same ``loop_`` construction as CIF but with underscore
    labels, so a small dedicated scanner is used rather than the CIF one.
    """
    comp = {}
    lines = text.splitlines()
    tags, data, in_loop, in_atomsite = [], [], False, False
    for i, line in enumerate(lines):
        s = line.strip()
        if s.lower().startswith("loop_"):
            in_loop, tags, data = True, [], []
            in_atomsite = False
            continue
        if in_loop and s.startswith("_"):
            tags.append(s)
            if "_atom_site.type_symbol" in s:
                in_atomsite = True
            continue
        if in_loop and tags and s and not s.startswith(("#", "_")) \
                and not s.lower().startswith(("loop_", "data_")):
            if in_atomsite:
                data.append(s)
            continue
        if in_atomsite and data:
            break
    if not in_atomsite or not tags:
        raise ValueError("mmCIF: no _atom_site.type_symbol column found")
    col = tags.index("_atom_site.type_symbol")
    for s in data:
        parts = s.split()
        if len(parts) > col:
            _add(comp, _norm(parts[col]))
    return comp


def parse_sdf(text):
    """Parse an MDL molfile (V2000) atom block: lines 4..4+N-1, col 32-34."""
    lines = text.splitlines()
    if len(lines) < 5:
        raise ValueError("SDF/molfile too short")
    try:
        na = int(lines[3][0:3])
    except ValueError:
        raise ValueError("SDF: counts line is not an integer")
    comp = {}
    for i in range(4, min(4 + na, len(lines))):
        ln = lines[i]
        sym = ln[31:34] if len(ln) >= 34 else (ln.split()[0] if ln.split() else "")
        _add(comp, _norm(sym))
    return comp


def parse_mol2(text):
    """Parse a Tripos MOL2 ``@<TRIPOS>ATOM`` block (SYBYL, used in drug discovery).

    Atom names carry a numeric suffix (``C1``, ``O12``) and are often suffixed
    with the aromaticity code (``C.ar``), so the name is mapped through
    ``_element_from_name``.
    """
    comp = {}
    lines = text.splitlines()
    i = 0
    while i < len(lines):
        if lines[i].strip().upper().startswith("@<TRIPOS>ATOM"):
            i += 1
            while i < len(lines) and not lines[i].strip().upper().startswith("@<TRIPOS>"):
                s = lines[i].strip()
                if s and not s.startswith("#"):
                    parts = s.split()
                    if len(parts) >= 2:
                        sym = _element_from_name(parts[1])
                        if not sym and len(parts) >= 6:
                            sym = _element_from_name(parts[5])  # SYBYL type column
                        if sym:
                            _add(comp, sym)
                i += 1
            continue
        i += 1
    if not comp:
        raise ValueError("MOL2: no @<TRIPOS>ATOM block found")
    return comp


def parse_cml(text):
    """Parse Chemical Markup Language ``<atom element="C" .../>`` nodes."""
    import xml.etree.ElementTree as ET
    root = ET.fromstring(text)
    comp = {}
    for el in root.iter():
        if el.tag.rsplit("}", 1)[-1] == "atom":
            sym = el.get("elementType") or el.get("element")
            if sym:
                _add(comp, _norm(sym))
    if not comp:
        raise ValueError("CML: no <atom element=...> nodes found")
    return comp


def parse_pdbqt(text):
    """Parse AutoDock PDBQT (ATOM/HETATM records, element in columns 77-78)."""
    comp = {}
    for line in text.splitlines():
        if not (line.startswith("ATOM") or line.startswith("HETATM")):
            continue
        element = line[76:78].strip() if len(line) >= 78 else ""
        if not element:
            # fall back to the atom-name field (columns 13-16), stripping the
            # trailing digit suffix used by AutoDock names such as " C1 " / " NA2"
            name = line[12:16].strip() if len(line) >= 16 else ""
            m = re.match(r"([A-Za-z]{1,2})", name)
            element = m.group(1) if m else (line.split()[2] if len(line.split()) > 2 else "")
        _add(comp, _norm(element))
    return comp


def parse_chemfile(text):
    """Parse a ChemAxon / Marvin chemfile.

    The ``$atoms`` block lists one atom per line as ``<symbol> <index>``,
    though the compact ``$atoms O H H`` variant also occurs, so both shapes
    are accepted.
    """
    comp = {}
    lines = text.splitlines()
    in_atoms = False
    for raw in lines:
        s = raw.strip()
        if not s or s.startswith("#"):
            continue
        if s.startswith("$"):
            in_atoms = s.lower().startswith("$atoms")
            rest = s[len("$atoms"):].strip() if in_atoms else ""
            for tok in rest.split():
                sym = _norm(tok)
                if sym in _SYMBOLS:
                    _add(comp, sym)
            continue
        if not in_atoms:
            continue
        parts = s.split()
        sym = _element_from_name(parts[0])
        if sym:
            # one atom per line; a bare symbol line still counts once
            _add(comp, sym)
    if not comp:
        raise ValueError("chemfile: no $atoms block found")
    return comp


def parse_gro(text):
    """Parse a GROMACS ``.gro`` coordinate file.

    Line 1 is a title, line 2 the atom count, then one line per atom in the
    fixed-width layout ``%5d%-5s%5s%5d%8.3f%8.3f%8.3f`` — so the atom *name*
    occupies columns 11-15. GROMACS writes names, not symbols (``OW``, ``HW``,
    ``NA``), so ``_element_from_name`` does the mapping.
    """
    lines = text.splitlines()
    if len(lines) < 3:
        raise ValueError("GRO too short")
    comp = {}
    for line in lines[2:]:
        if not line.strip():
            break
        if len(line) < 15:
            continue
        sym = _element_from_name(line[10:15])
        if sym:
            _add(comp, sym)
    if not comp:
        raise ValueError("GRO: no atom lines found")
    return comp


def parse_gromacs_top(text):
    """Parse a GROMACS topology ``[ atoms ]`` block's atom-type column.

    The type column also holds names rather than symbols (``OW``, ``HW``,
    ``NA``), so it goes through ``_element_from_name``.
    """
    comp = {}
    lines = text.splitlines()
    i = 0
    while i < len(lines):
        if lines[i].strip().lower() == "[ atoms ]":
            i += 1
            while i < len(lines) and (not lines[i].strip() or lines[i].strip().startswith(";")):
                i += 1
            while i < len(lines) and lines[i].strip() \
                    and not lines[i].strip().startswith("["):
                parts = lines[i].split()
                if len(parts) >= 2:
                    sym = _element_from_name(parts[1])
                    if sym:
                        _add(comp, sym)
                i += 1
            break
        i += 1
    if not comp:
        raise ValueError("GROMACS top: no [ atoms ] block found")
    return comp


def parse_lammps_data(text):
    """Parse a LAMMPS data file: ``Atoms`` type column resolved via ``Masses``.

    A LAMMPS data file does not store element symbols — atom identity is a
    numeric *type*, and the ``Masses`` block gives only atomic weights. So the
    composition is recovered by (a) preferring an element column when the
    ``Atoms`` line happens to carry one, then (b) matching each type's mass
    against the standard atomic weights within a 0.6 amu tolerance.
    """
    lines = text.splitlines()
    # ── locate the two blocks ──
    masses_idx = atoms_idx = None
    for i, l in enumerate(lines):
        s = l.strip()
        if masses_idx is None and s.startswith("Masses"):
            masses_idx = i
        elif atoms_idx is None and s.startswith("Atoms"):
            atoms_idx = i
    if masses_idx is None and atoms_idx is None:
        raise ValueError("LAMMPS data: neither Atoms nor Masses block found")

    # ── type number -> element symbol, via mass matching ──
    type2sym = {}
    if masses_idx is not None:
        seen = False
        for l in lines[masses_idx + 1:]:
            s = l.strip()
            if not s:
                continue
            parts = s.split()
            if len(parts) < 2 or not parts[0].isdigit():
                if seen:
                    break
                continue
            seen = True
            sym = _norm(parts[1]) if parts[1].isalpha() else ""
            if sym not in _SYMBOLS:
                sym = _element_from_mass(parts[1])
            if sym:
                type2sym[int(parts[0])] = sym
    if not type2sym and atoms_idx is None:
        raise ValueError("LAMMPS data: no Masses block and no Atoms block")

    comp = {}
    if atoms_idx is not None:
        for l in lines[atoms_idx + 1:]:
            s = l.strip()
            if not s:
                continue
            parts = s.split()
            if len(parts) < 2:
                continue
            t = int(parts[1]) if parts[1].isdigit() else None
            sym = type2sym.get(t, "") if t is not None else ""
            if not sym:
                # some data files put a per-atom element in the last column
                for tok in reversed(parts):
                    cand = _norm(tok)
                    if cand in _SYMBOLS:
                        sym = cand
                        break
            if sym:
                _add(comp, sym)
    if not comp and type2sym:
        # mass-only file: one atom per type
        for sym in type2sym.values():
            _add(comp, sym)
    if not comp:
        raise ValueError("LAMMPS data: could not resolve any element")
    return comp


def parse_outcar(text):
    """Parse a VASP OUTCAR for the cell composition.

    The OUTCAR has no per-atom table, but the ``POTCAR:`` echo lines list the
    POTCAR species in order and ``ions per type =  ...  32  32`` gives the
    multiplicity of each. Pairing the two recovers the composition. VASP
    echoes POTCAR lines in more than one style across versions, so several
    patterns are accepted:

        POTCAR:    PAW_PBE Ni 06Sep2000
        POTCAR:   PAW_PBE Ni 05Jan2001
                 TITEL  = PAW_PBE Ni
    """
    species, counts = [], []
    for line in text.splitlines():
        if "ions per type" in line and not counts:
            m = re.search(r"ions per type\s*=\s*(.+)", line)
            if m:
                counts = [int(x) for x in m.group(1).split() if x.isdigit()]
            continue
        m = None
        if "POTCAR:" in line:
            # token after "POTCAR:" looks like PAW_PBE <sym> <date>
            m = re.search(r"POTCAR:\s+\S*\s*([A-Z][a-z]?)\s+\d{2}\w{3}\d{4}", line)
            if not m:
                m = re.search(r"POTCAR:\s+(\S*_)?([A-Z][a-z]?)\s", line)
        elif "TITEL" in line and "=" in line:
            m = re.search(r"TITEL\s*=\s*\S*\s*([A-Z][a-z]?)", line)
        if m:
            sym = _norm(m.group(1) if m.lastindex == 1 else m.group(2))
            if sym in _SYMBOLS and sym not in species:
                species.append(sym)
    if not species:
        raise ValueError("OUTCAR: no POTCAR/TITEL species lines found")
    if not counts:
        raise ValueError("OUTCAR: no 'ions per type' line found")
    comp = {}
    for sym, n in zip(species, counts):
        _add(comp, sym, n)
    return comp


def parse_qe_input(text):
    """Parse a Quantum ESPRESSO pw.x input for ``ATOMIC_POSITIONS``.

    Handles both atomic species labels (``Si  0.0 0.0 0.0``) and, when
    ``ATOMIC_SPECIES`` is present, indexed references into that list.
    """
    species = []
    lines = text.splitlines()
    for i, l in enumerate(lines):
        if re.match(r"\s*ATOMIC_SPECIES", l, re.I):
            for l2 in lines[i + 1:]:
                s = l2.strip()
                if not s or s.startswith("#"):
                    continue
                parts = s.split()
                if not parts:
                    break
                species.append(_norm(parts[0]))
            break
    comp = {}
    for i, l in enumerate(lines):
        if re.match(r"\s*(ATOMIC_POSITIONS|CARTESIAN_COORDINATES)", l, re.I):
            for l2 in lines[i + 1:]:
                s = l2.strip()
                if not s or s.startswith("#"):
                    continue
                parts = s.split()
                if len(parts) >= 4:
                    tok = parts[0]
                    if tok.isdigit() and 1 <= int(tok) <= len(species):
                        _add(comp, species[int(tok) - 1])
                    else:
                        _add(comp, _norm(tok))
                else:
                    break
            if comp:
                break
    if not comp:
        raise ValueError("QE input: no ATOMIC_POSITIONS block found")
    return comp


_GENERIC_HEADERS = ("%BLOCK", "CELL_PARAMETERS", "AtomicCoordinates",
                    "AtomicSpecies", "Coordinates", "ATOMS", "Znucl", "acell")

#: Tokens that look like element symbols but are code keywords.
_GENERIC_STOPWORDS = {
    "At", "To", "Atoms", "Atom", "Species", "Speciesandcoordinates", "Unit",
    "Cell", "Ions", "Charges", "Coordinates", "Direct", "Cartesian",
    "Cif", "Pbc", "Angular", "Bohr", "Ang", "F", "K", "L", "X", "Y", "Z",
}


def parse_generic_input(text):
    """Best-effort element multiset for DFT-code inputs.

    Covers the inputs of ORCA, CASTEP, Siesta and ABINIT, which differ in
    syntax but all contain either an explicit ``<symbol> <x> <y> <z>``
    coordinate line or a per-line element list. Two shapes are recognised:

    * a coordinate line — a valid symbol followed by at least two numbers;
    * a bare element line — a single valid symbol, which is how ORCA writes
      the first (central) atom of a ``* xyz 0 1`` block.

    Because this parser is intentionally generic, it also has to be
    defensive about code keywords. DFT inputs are full of tokens such as
    ``POSITIONS_FRAC``, ``CELL_PARAMETERS`` or ``ATOMIC_SPECIES``; without a
    guard, ``PO`` from ``POSITIONS`` would be read as the element polonium.
    Two cheap rules remove that whole class of false positive: a token
    containing an underscore, or a token that is entirely uppercase and
    longer than three characters, is never an element symbol.
    """
    comp = {}
    for raw in text.splitlines():
        s = raw.strip()
        if not s or s.startswith(("#", "!", "%")):
            continue
        parts = s.replace(",", " ").split()
        if not parts:
            continue
        tok = parts[0]
        if "_" in tok or (tok.isupper() and len(tok) > 3):
            continue
        sym = _element_from_name(tok)
        if not sym or sym in _GENERIC_STOPWORDS:
            continue
        if len(parts) == 1:
            # bare element line (ORCA's central atom, species lists)
            _add(comp, sym)
            continue
        nums = parts[1:]
        if sum(1 for p in nums if re.fullmatch(r"[-+0-9.eEdD]+", p)) >= 2:
            _add(comp, sym)
    if not comp:
        raise ValueError("generic input: no element/coordinate pattern recognised")
    return comp


def parse_siesta(text):
    """Parse a Siesta input: ``%block AtomicCoordinatesAndAtomicSpecies``.

    Siesta writes coordinates *then* the species index, i.e. ``x y z label``,
    and the index-to-element map lives in ``ChemicalSpeciesLabel`` lines
    outside the block. Both halves are needed to recover a composition.
    """
    lines = text.splitlines()
    species = {}
    for l in lines:
        m = re.match(r"\s*ChemicalSpeciesLabel\s+(\d+)\s+(\S+)", l, re.I)
        if m:
            species[int(m.group(1))] = _element_from_name(m.group(2))
    comp = {}
    i = 0
    while i < len(lines):
        if re.search(r"%block\s+AtomicCoordinatesAndAtomicSpecies", lines[i], re.I):
            i += 1
            while i < len(lines) and not lines[i].strip().lower().startswith("%endblock"):
                s = lines[i].split()
                if len(s) >= 4:
                    label = s[3]
                    sym = species.get(int(label), "") if label.lstrip("-").isdigit() \
                        else _element_from_name(label)
                    if sym:
                        _add(comp, sym)
                i += 1
            break
        i += 1
    if not comp:
        raise ValueError("Siesta: no AtomicCoordinatesAndAtomicSpecies block found")
    return comp


def parse_abinit(text):
    """Parse an ABINIT varfile for the cell composition.

    ABINIT keeps geometry in sibling files, not in the varfile: the only
    nuclear information in the input itself is ``znucl``, the list of atomic
    numbers. That is enough to recover the composition when the varfile also
    declares one species per atom, which is the usual geometry-optimisation
    setup. Multi-species inputs (several atoms sharing one type) are read as
    one atom per listed type, so the counts are a lower bound — the docstring
    is explicit about this rather than silently returning a wrong number.
    """
    for line in text.splitlines():
        s = line.strip()
        if s.lower().startswith("znucl"):
            body = s[5:].split("!")[0]
            zs = [int(t) for t in body.split() if t.lstrip("-").isdigit()]
            comp = {}
            for z in zs:
                sym = _ELEMENT_BY_Z.get(z, "")
                if not sym:
                    raise ValueError("ABINIT: znucl lists unknown atomic number %d" % z)
                _add(comp, sym)
            if comp:
                return comp
    raise ValueError("ABINIT: no 'znucl' line found in varfile")


def parse_ase_json(text):
    """Parse an ASE ``json`` structure dump (atoms object with numbers/names)."""
    import json as _json
    d = _json.loads(text)
    atoms = d.get("atoms") if isinstance(d, dict) else None
    if not isinstance(atoms, dict):
        raise ValueError("ASE json: no 'atoms' object")
    comp = {}
    if isinstance(atoms.get("symbols"), list):
        for sym in atoms["symbols"]:
            _add(comp, _norm(sym))
        return comp
    if isinstance(atoms.get("numbers"), list):
        for z in atoms["numbers"]:
            try:
                _add(comp, _ELEMENT_BY_Z[int(z)])
            except (KeyError, ValueError, TypeError):
                continue
        if comp:
            return comp
    raise ValueError("ASE json: neither symbols nor usable numbers present")


# Minimal periodic table for Z -> symbol (only what structure dumps need).
_ELEMENT_BY_Z = {
    1: "H", 2: "He", 3: "Li", 4: "Be", 5: "B", 6: "C", 7: "N", 8: "O", 9: "F", 10: "Ne",
    11: "Na", 12: "Mg", 13: "Al", 14: "Si", 15: "P", 16: "S", 17: "Cl", 18: "Ar",
    19: "K", 20: "Ca", 21: "Sc", 22: "Ti", 23: "V", 24: "Cr", 25: "Mn", 26: "Fe",
    27: "Co", 28: "Ni", 29: "Cu", 30: "Zn", 31: "Ga", 32: "Ge", 33: "As", 34: "Se",
    35: "Br", 36: "Kr", 37: "Rb", 38: "Sr", 39: "Y", 40: "Zr", 41: "Nb", 42: "Mo",
    43: "Tc", 44: "Ru", 45: "Rh", 46: "Pd", 47: "Ag", 48: "Cd", 49: "In", 50: "Sn",
    51: "Sb", 52: "Te", 53: "I", 54: "Xe", 55: "Cs", 56: "Ba", 57: "La", 58: "Ce",
    59: "Pr", 60: "Nd", 61: "Pm", 62: "Sm", 63: "Eu", 64: "Gd", 65: "Tb", 66: "Dy",
    67: "Ho", 68: "Er", 69: "Tm", 70: "Yb", 71: "Lu", 72: "Hf", 73: "Ta", 74: "W",
    75: "Re", 76: "Os", 77: "Ir", 78: "Pt", 79: "Au", 80: "Hg", 81: "Tl", 82: "Pb",
    83: "Bi", 84: "Po", 85: "At", 86: "Rn",
}


#: Maps ``registry.STRUCTURE_FORMATS[*]['parser']`` names to callables.
#: Every callable takes the file text and returns a plain element multiset.
PARSERS = {
    "parse_pdb": parse_pdb,
    "parse_cif": _parse_cif,
    "parse_mmcif": parse_mmcif,
    "parse_poscar": lambda t: parse_poscar(t)["composition"],
    "parse_outcar": parse_outcar,
    "parse_xyz": _parse_xyz,
    "parse_sdf": parse_sdf,
    "parse_mol2": parse_mol2,
    "parse_cml": parse_cml,
    "parse_pdbqt": parse_pdbqt,
    "parse_chemfile": parse_chemfile,
    "parse_gro": parse_gro,
    "parse_gromacs_top": parse_gromacs_top,
    "parse_lammps_data": parse_lammps_data,
    "parse_qe_input": parse_qe_input,
    "parse_generic_input": parse_generic_input,
    "parse_siesta": parse_siesta,
    "parse_abinit": parse_abinit,
    "parse_ase_json": parse_ase_json,
}
