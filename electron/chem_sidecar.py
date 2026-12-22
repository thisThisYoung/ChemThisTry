#!/usr/bin/env python3
"""ChemThisTry chemistry & vector-export sidecar.

Long-running helper process spawned by the Electron main process. It reads
newline-delimited JSON requests from stdin and writes newline-delimited JSON
responses to stdout. Each request carries an "id" (echoed back) and a "cmd":

  optimize (3D embed + force-field minimization, native RDKit):
    request : {"id": "<str>", "cmd": "optimize", "molfile": "<V2000 molfile>"}
    response: {"id": "<str>", "ok": true, "sdf": "...", "xyz": "..."}
    (A request with a "molfile" and no "cmd" is treated as optimize, for
     backwards compatibility with older callers.)

  convert (SVG -> vector, via cairosvg):
    request : {"id": "<str>", "cmd": "convert", "svg": "<svg>", "format": "pdf|eps|png|tiff", "dpi": 300}
    response: {"id": "<str>", "ok": true, "data": "<base64 bytes>"}

  molToSvg (2D depiction of a MOL structure, via native RDKit):
    request : {"id": "<str>", "cmd": "molToSvg", "molfile": "<V2000 molfile>", "size": 400}
    response: {"id": "<str>", "ok": true, "svg": "<SVG markup>"}

  exportStruct (write an atomic structure to a text format via ASE):
    request : {"id": "<str>", "cmd": "exportStruct",
               "format": "pdb|cif|xyz|extxyz|vasp|gen|cfg",
               "atoms": [["C", x, y, z], ...],
               "cell": [a, b, c, alpha, beta, gamma] | null,
               "pbc": [bool, bool, bool]}
    response: {"id": "<str>", "ok": true, "text": "<formatted structure>"}
    (Requires the `ase` package; the renderer supplies the live model's atoms
     + unit cell so the output matches what is displayed in Moleculer.)

  fit (nonlinear least-squares, via scipy):
    request : {"id": "<str>", "cmd": "fit", "x": [..], "y": [..],
               "model": "linear|poly2|poly3|exp|exp2|gaussian|lorentz|power|log|sigmoid|custom",
               "p0": [..] (optional), "custom": "<expr>" (required for model=custom)}
    response: {"id": "<str>", "ok": true, "data": "<json of FitResult>"}
    FitResult = {model, name, equation, params:{name:val}, errors:{name:err},
                 r2, n, x:[dense], y:[fitted]}

  embedDfig (embed exact figure data via pydfig / dFIG 2.0):
    request : {"id": "<str>", "cmd": "embedDfig", "carrier": "svg|png|pdf",
               "figure_type": "line", "caption": "", "axes": {}, "curves": [],
               "points": [], "provenance": {},
               "svg": "<svg>" (carrier=svg) | "data": "<base64>" (png/pdf)}
    response: {"id": "<str>", "ok": true, "svg": "<svg>"}
           or {"id": "<str>", "ok": true, "data": "<base64>"}

  decodeDfig (read dFIG payload hidden in a figure file):
    request : {"id": "<str>", "cmd": "decodeDfig", "data": "<base64 bytes>",
               "name": "<file name>"}
    response: {"id": "<str>", "ok": true, "payload": <dict|null>,
               "points": [{...}], "errors": [], "warnings": []}
    (payload=null means the file carries no dFIG data. All containers are
     auto-detected by pydfig.decode_any: PNG dDat / SVG metadata / .dfigz.
     PDF is handled by pydfig.decode_pdf.)

  ping (capability probe):
    request : {"id": "<str>", "cmd": "ping"}
    response: {"id": "<str>", "ok": true, "rdkit": bool, "cairosvg": bool,
               "scipy": bool, "ase": bool, "pydfig": bool, "python": "<version>"}

  Any failure: {"id": "<str>", "ok": false, "error": "<message>"}

Why a sidecar instead of the in-browser RDKit.js?
    The `@rdkit/rdkit` npm package only ships *MinimalLib*, a 2D-only WASM
    build without EmbedMolecule / MMFFOptimizeMolecule / UFFOptimizeMolecule.
    Real 3D embedding + MMFF/UFF minimization needs full native RDKit (here).
    Likewise, high-fidelity SVG->EPS/PDF export is done with cairosvg, and
    robust nonlinear curve fitting needs scipy (numpy).
"""

import base64
import io
import json
import math
import sys
import traceback

# numpy is imported at module level so the preset model lambdas in MODELS
# (which reference np.*) can resolve the name. scipy is imported lazily inside
# fit() so a missing scipy yields a friendly error instead of crashing startup.
import numpy as np  # noqa: E402  (kept above MODELS by design)


def optimize(molfile: str):
    # Import rdkit lazily so a missing install yields a clear error message
    # (returned as a JSON response) instead of crashing the whole process.
    try:
        from rdkit import Chem
        from rdkit.Chem import AllChem
    except ImportError:
        raise RuntimeError(
            "rdkit not found in the Python environment. Run `pip install rdkit`, "
            "or set the CHEMTHIS_PYTHON environment variable to point at a venv "
            "that has rdkit (e.g. "
            "~/.chemthistry/python/envs/rdkit_sidecar/bin/python3)"
        )

    mol = Chem.MolFromMolBlock(molfile, removeHs=False)
    if mol is None:
        raise ValueError("RDKit could not parse this MOL structure")
    if mol.GetNumAtoms() == 0:
        raise ValueError("Structure contains no atoms")

    # Explicit hydrogens are required for a chemically meaningful 3D embed.
    mol = Chem.AddHs(mol)

    params = AllChem.ETKDGv3()
    params.randomSeed = 0xF00D
    # First try the standard distance-geometry embed; if that fails (e.g. for
    # unusual topologies) fall back to random coordinates.
    if AllChem.EmbedMolecule(mol, params) != 0:
        params.useRandomCoords = True
        if AllChem.EmbedMolecule(mol, params) != 0:
            raise RuntimeError("3D embedding failed (EmbedMolecule)")

    # Minimize: MMFF is preferred; UFF is the universal fallback.
    if AllChem.MMFFHasAllMoleculeParams(mol):
        AllChem.MMFFOptimizeMolecule(mol, maxIters=2000)
    else:
        AllChem.UFFOptimizeMolecule(mol, maxIters=2000)

    sdf = Chem.MolToMolBlock(mol)  # 3D coordinates, with explicit Hs
    xyz = Chem.MolToXYZBlock(mol)
    return sdf, xyz


# Preset nonlinear models: (callable, [param names], human-readable equation).
# `x` is the independent variable (numpy array); parameters follow in order.
# Param-name order MUST match the frontend FIT_MODELS map in GraphViewer.tsx.
MODELS = {
    "linear": (
        lambda x, a, b: a * x + b,
        ["a", "b"],
        "y = a·x + b",
    ),
    "poly2": (
        lambda x, a, b, c: a * x * x + b * x + c,
        ["a", "b", "c"],
        "y = a·x² + b·x + c",
    ),
    "poly3": (
        lambda x, a, b, c, d: a * x**3 + b * x**2 + c * x + d,
        ["a", "b", "c", "d"],
        "y = a·x³ + b·x² + c·x + d",
    ),
    "exp": (
        lambda x, A, k: A * np.exp(k * x),
        ["A", "k"],
        "y = A·e^(k·x)",
    ),
    "exp2": (
        lambda x, A1, k1, A2, k2: A1 * np.exp(k1 * x) + A2 * np.exp(k2 * x),
        ["A1", "k1", "A2", "k2"],
        "y = A1·e^(k1·x) + A2·e^(k2·x)",
    ),
    "gaussian": (
        lambda x, A, x0, sigma: A * np.exp(-((x - x0) ** 2) / (2 * sigma**2)),
        ["A", "x0", "sigma"],
        "y = A·e^(−(x−x0)²/(2σ²))",
    ),
    "lorentz": (
        lambda x, A, x0, gamma: A / (1 + ((x - x0) / gamma) ** 2),
        ["A", "x0", "gamma"],
        "y = A / (1 + ((x−x0)/γ)²)",
    ),
    "power": (
        lambda x, A, k: A * np.power(np.abs(x), k),
        ["A", "k"],
        "y = A·x^k",
    ),
    "log": (
        lambda x, a, b: a + b * np.log(x),
        ["a", "b"],
        "y = a + b·ln(x)",
    ),
    "sigmoid": (
        lambda x, L, x0, k: L / (1 + np.exp(-k * (x - x0))),
        ["L", "x0", "k"],
        "y = L / (1 + e^(−k·(x−x0)))",
    ),
    # --- extended library ---
    "voigt": (
        lambda x, A, x0, sigma, gamma: _voigt(x, A, x0, sigma, gamma),
        ["A", "x0", "sigma", "gamma"],
        "y = A·Voigt(x−x₀; σ, γ)",
    ),
    "damped": (
        lambda x, A, w, phi, k: A * np.exp(-k * x) * np.cos(w * x + phi),
        ["A", "w", "phi", "k"],
        "y = A·e^(−k·x)·cos(ω·x + φ)",
    ),
    "rational": (
        lambda x, a, b, c, d: (a * x + b) / (c * x + d),
        ["a", "b", "c", "d"],
        "y = (a·x + b)/(c·x + d)",
    ),
    "gauss2": (
        lambda x, A1, x1, s1, A2, x2, s2: (
            A1 * np.exp(-((x - x1) ** 2) / (2 * s1**2))
            + A2 * np.exp(-((x - x2) ** 2) / (2 * s2**2))
        ),
        ["A1", "x1", "s1", "A2", "x2", "s2"],
        "y = A₁·e^(−(x−x₁)²/(2σ₁²)) + A₂·e^(−(x−x₂)²/(2σ₂²))",
    ),
    "hill": (
        lambda x, Vmax, Kh, n: Vmax * (x**n) / (Kh**n + x**n),
        ["Vmax", "Kh", "n"],
        "y = V_max·x^n / (K_h^n + x^n)",
    ),
}


def _voigt(x, A, x0, sigma, gamma):
    """Voigt profile; scipy.special is imported lazily so a missing scipy
    does not crash sidecar startup (only the voigt fit fails, with a clear msg)."""
    from scipy.special import voigt_profile
    return A * voigt_profile(x - x0, sigma, gamma)


def _default_p0(x, y, names):
    """Heuristic initial guesses for a model's parameters (per `names` order)."""
    if len(x) == 0:
        return [1.0 for _ in names]
    xmin, xmax = float(np.min(x)), float(np.max(x))
    xmid = 0.5 * (xmin + xmax)
    xspan = (xmax - xmin) or 1.0
    ymin, ymax = float(np.min(y)), float(np.max(y))
    yspan = (ymax - ymin) or 1.0
    amp = yspan
    guess = {
        "A": amp, "A1": amp / 2.0, "A2": amp / 2.0,
        "a": yspan / xspan, "b": ymin, "c": 1.0, "d": 1.0,
        "k": 1.0, "k1": 1.0, "k2": -1.0,
        "x0": xmid, "x1": xmin + xspan / 3.0, "x2": xmin + 2.0 * xspan / 3.0,
        "sigma": xspan / 4.0 or 1.0, "s1": xspan / 6.0 or 1.0, "s2": xspan / 6.0 or 1.0,
        "gamma": xspan / 4.0 or 1.0,
        "w": 2.0 * np.pi / xspan,
        "phi": 0.0,
        "L": ymax, "Vmax": ymax, "Kh": xmid, "n": 1.0,
    }
    return [float(guess.get(nm, 1.0)) for nm in names]


def fit(req: dict) -> dict:
    """Nonlinear least-squares fit via scipy.optimize.curve_fit.

    Returns a dict that is JSON-serialised into the `data` field of the
    response, matching the renderer's `FitResult` shape.
    """
    try:
        from scipy.optimize import curve_fit
        from scipy.special import voigt_profile  # used by the "voigt" model
    except ImportError:
        raise RuntimeError(
            "scipy not found in the Python environment. Run scripts/setup_sidecar.sh "
            "to install the scientific dependencies (curve fitting needs it), or set "
            "the CHEMTHIS_PYTHON environment variable to point at a venv with scipy."
        )

    xs_raw = req.get("x", [])
    ys_raw = req.get("y", [])
    if len(xs_raw) < 2 or len(ys_raw) < 2:
        raise ValueError("Fitting needs at least 2 data points")
    if len(xs_raw) != len(ys_raw):
        raise ValueError("X and Y data have mismatched lengths")

    # Coerce each value to a float, treating missing / empty / non-numeric cells
    # as NaN (so they can be dropped rather than crashing float() or sneaking a
    # NaN into the optimizer). Accepts "nan"/"inf"/"-inf" case-insensitively.
    def _to_float(v):
        if v is None:
            return math.nan
        if isinstance(v, str) and v.strip() == "":
            return math.nan
        try:
            return float(v)
        except (ValueError, TypeError):
            return math.nan

    x = np.array([_to_float(v) for v in xs_raw], dtype=float)
    y = np.array([_to_float(v) for v in ys_raw], dtype=float)

    # Drop any row that is empty / non-finite in either coordinate. Without this
    # guard a single bad row poisons curve_fit and the whole result collapses to
    # NaN.
    keep = np.isfinite(x) & np.isfinite(y)
    x = x[keep]
    y = y[keep]
    if x.shape[0] < 2:
        raise ValueError(
            "Fitting needs at least 2 valid (finite, non-empty) data points; "
            "the rest were empty cells or non-numeric values"
        )

    model_name = (req.get("model") or "linear").lower()
    custom = req.get("custom")
    fix_req = req.get("fix") or {}
    bounds_req = req.get("bounds") or {}

    if model_name == "custom":
        if not custom or not custom.strip():
            raise ValueError("A custom model requires an expression (custom)")
        p0_in = req.get("p0") or []
        nparams = len(p0_in)
        if nparams == 0:
            raise ValueError("A custom model needs an initial p0 to set the parameter count")
        names = [f"p{i}" for i in range(nparams)]
        try:
            # NOTE: np must live in the *globals* dict — the lambda's __globals__
            # is this dict, so a locally-passed np would be invisible at call time.
            # We also expose the common math names both as `np.sin` and bare `sin`
            # so users may write either style.
            _math = {
                "np": np,
                "sin": np.sin, "cos": np.cos, "tan": np.tan,
                "asin": np.arcsin, "acos": np.arccos, "atan": np.arctan,
                "sinh": np.sinh, "cosh": np.cosh, "tanh": np.tanh,
                "exp": np.exp, "log": np.log, "log10": np.log10, "log2": np.log2,
                "sqrt": np.sqrt, "abs": np.abs, "power": np.power,
                "floor": np.floor, "ceil": np.ceil, "sign": np.sign,
                "pi": np.pi, "e": np.e,
            }
            f = eval(  # noqa: S307 - trusted, user-authored math expression only
                "lambda x, " + ", ".join(names) + ": " + custom,
                {"__builtins__": {}, **_math},
            )
        except Exception as exc:
            raise ValueError(f"Failed to parse custom expression: {exc}")
        eq = custom
    else:
        if model_name not in MODELS:
            raise ValueError(f"Unknown fitting model: {model_name}")
        f, names, eq = MODELS[model_name]

    # --- fixed parameters & bounds (keyed by parameter name) ---
    fixed = {}
    for nm, val in (fix_req or {}).items():
        if nm in names and val is not None and str(val).strip() != "":
            try:
                fixed[nm] = float(val)
            except (TypeError, ValueError):
                pass

    free_idx = [i for i, nm in enumerate(names) if nm not in fixed]

    def wrapped(xx, *free_p):
        args = []
        fi = 0
        for nm in names:
            if nm in fixed:
                args.append(fixed[nm])
            else:
                args.append(free_p[fi])
                fi += 1
        return f(xx, *args)

    # --- initial guesses & optimization ---
    full = []
    if free_idx:
        # initial guesses: caller p0 (full order) or heuristic
        p0_in = req.get("p0") or []
        p0_all = [float(v) for v in p0_in] if p0_in else _default_p0(x, y, names)
        p0_free = [p0_all[i] for i in free_idx]

        # --- bounds for free parameters ---
        lower, upper = [], []
        for i in free_idx:
            b = bounds_req.get(names[i])
            if isinstance(b, (list, tuple)) and len(b) == 2 and b[0] is not None and b[1] is not None:
                lower.append(float(b[0]))
                upper.append(float(b[1]))
            else:
                lower.append(-np.inf)
                upper.append(np.inf)

        # When bounds are supplied, scipy requires the initial guess to sit inside
        # them. The heuristic default (or a caller-supplied p0) can fall outside,
        # so clamp each free guess into its finite bound — using the midpoint when
        # both ends are finite, otherwise nudging just inside the finite end.
        for j in range(len(p0_free)):
            lo, hi = lower[j], upper[j]
            if np.isfinite(lo) or np.isfinite(hi):
                if not (lo <= p0_free[j] <= hi):
                    if np.isfinite(lo) and np.isfinite(hi):
                        p0_free[j] = 0.5 * (lo + hi)
                    elif np.isfinite(lo):
                        p0_free[j] = lo + max(abs(lo), 1.0) * 1e-3
                    else:
                        p0_free[j] = hi - max(abs(hi), 1.0) * 1e-3

        popt, pcov = curve_fit(
            wrapped, x, y, p0=p0_free,
            bounds=(np.array(lower), np.array(upper)), maxfev=60000,
        )
        # reconstruct full parameter set (fixed params recover their value)
        fi = 0
        for nm in names:
            if nm in fixed:
                full.append(fixed[nm])
            else:
                full.append(float(popt[fi]))
                fi += 1
    else:
        # every parameter is fixed — nothing to optimize; evaluate directly.
        pcov = np.zeros((0, 0))
        for nm in names:
            full.append(fixed[nm])

    yfit = f(x, *full)
    ss_res = float(np.sum((y - yfit) ** 2))
    ss_tot = float(np.sum((y - np.mean(y)) ** 2))
    r2 = 1.0 - ss_res / ss_tot if ss_tot > 0 else 1.0

    xd = np.linspace(float(np.min(x)), float(np.max(x)), 200)
    yd = f(xd, *full)

    params = {nm: float(v) for nm, v in zip(names, full)}
    errors = {}
    fi = 0
    for nm in names:
        if nm in fixed:
            errors[nm] = 0.0
        else:
            errors[nm] = float(np.sqrt(pcov[fi, fi])) if pcov.shape[0] > fi else 0.0
            fi += 1

    return {
        "model": model_name,
        "name": req.get("name") or model_name,
        "equation": eq,
        "params": params,
        "errors": errors,
        "fixedParams": list(fixed.keys()),
        "r2": float(r2),
        "n": int(len(x)),
        "x": [float(v) for v in xd],
        "y": [float(v) for v in yd],
    }


def convert(svg: str, fmt: str, dpi: int = 300) -> str:
    """Convert an SVG string to pdf/eps/png/tiff bytes; return base64.

    `dpi` controls output resolution for raster formats (png/tiff) and the
    physical scale of vector formats (pdf/eps). 300 is the publication norm.
    """
    try:
        import cairosvg
    except ImportError:
        raise RuntimeError(
            "cairosvg not found in the Python environment. Run `pip install cairosvg` "
            "(EPS/vector PDF export needs it), or set CHEMTHIS_PYTHON to point at a "
            "venv that has cairosvg."
        )
    try:
        from PIL import Image
        import io
    except ImportError:
        Image = None  # type: ignore[assignment]
    fmt = (fmt or "pdf").lower()
    data = svg.encode("utf-8")
    if fmt == "pdf":
        out = cairosvg.svg2pdf(bytestring=data, dpi=dpi)
    elif fmt in ("eps", "ps"):
        out = cairosvg.svg2ps(bytestring=data, dpi=dpi)
    elif fmt == "png":
        out = cairosvg.svg2png(bytestring=data, dpi=dpi)
    elif fmt == "tiff":
        if Image is None:
            raise RuntimeError("TIFF export needs Pillow; run `pip install pillow`.")
        png = cairosvg.svg2png(bytestring=data, dpi=dpi)
        im = Image.open(io.BytesIO(png))
        buf = io.BytesIO()
        # LZW-compressed TIFF is broadly accepted by journal submission systems.
        im.save(buf, "TIFF", compression="tiff_lzw")
        out = buf.getvalue()
    else:
        raise ValueError(f"Unsupported export format: {fmt}")
    return base64.b64encode(out).decode("ascii")


def molToSvg(molfile: str, size: int = 400) -> str:
    """Depict a 2D MOL structure as SVG using native RDKit's vector drawer.

    Used by the Canvas linkage feature: when a linked Sketcher figure's source
    structure changes, the renderer asks the sidecar to redraw the (same)
    molecule so the canvas object stays in sync without reopening Ketcher.
    The incoming MOL already carries 2D coordinates from Ketcher's editor.
    """
    try:
        from rdkit import Chem
        from rdkit.Chem import Draw
    except ImportError:
        raise RuntimeError(
            "rdkit not found in the Python environment. Run `pip install rdkit`, "
            "or set the CHEMTHIS_PYTHON environment variable to point at a venv "
            "that has rdkit (e.g. "
            "~/.chemthistry/python/envs/rdkit_sidecar/bin/python3)"
        )
    mol = Chem.MolFromMolBlock(molfile)
    if mol is None:
        raise ValueError("RDKit could not parse this MOL structure")
    if mol.GetNumAtoms() == 0:
        raise ValueError("Structure contains no atoms")
    try:
        d = Draw.MolDraw2DSVG(size, size)
        d.DrawMolecule(mol)
        d.FinishDrawing()
    except Exception as exc:  # noqa: BLE001 - surface any RDKit drawing error
        raise RuntimeError(f"RDKit structure depiction failed: {exc}")
    return d.GetDrawingText()


def export_struct(payload: dict) -> str:
    """Write an atomic structure to a text format using ASE.

    The renderer sends the *currently displayed* 3Dmol model as a flat list of
    atoms (element symbol + Cartesian coordinates in Å) plus, for crystals, the
    unit-cell parameters. ASE then writers the requested format — covering the
    broad family of structure files the user asked for (PDB, CIF, XYZ, extended
    XYZ, POSCAR/VASP, GEN, CFG, …).

    request : {"id": "<str>", "cmd": "exportStruct",
               "format": "pdb|cif|xyz|extxyz|vasp|gen|cfg",
               "atoms": [["C", x, y, z], ...],
               "cell": [a, b, c, alpha, beta, gamma] | null,
               "pbc": [bool, bool, bool]}
    response: {"id": "<str>", "ok": true, "text": "<formatted structure>"}
    """
    try:
        from ase import Atoms
        from ase.io import write as ase_write
        from ase.geometry import cellpar_to_cell
    except ImportError:
        raise RuntimeError(
            "ase (Atomic Simulation Environment) not found in the Python environment; "
            "structure-format export needs it. Run `pip install ase`, or set the "
            "CHEMTHIS_PYTHON environment variable to point at a venv with ase."
        )

    atoms_in = payload.get("atoms") or []
    if not atoms_in:
        raise ValueError("No atoms available to export")
    symbols = [a[0] for a in atoms_in]
    positions = [[float(a[1]), float(a[2]), float(a[3])] for a in atoms_in]

    cell = payload.get("cell")
    pbc = payload.get("pbc") or [False, False, False]
    if cell and any(cell):
        cell_matrix = cellpar_to_cell([float(x) for x in cell])
    else:
        cell_matrix = None
        pbc = [False, False, False]

    fmt = (payload.get("format") or "pdb").lower()
    ase_atoms = Atoms(
        symbols=symbols,
        positions=positions,
        cell=cell_matrix,
        pbc=pbc,
    )

    # ASE 3.x renamed the PDB writer: the format key is now "proteindatabank"
    # rather than the old "pdb". Map the user-facing keys onto ASE's real
    # writer names so the renderer's "pdb" request keeps working.
    ASE_FORMAT_MAP = {
        "pdb": "proteindatabank",
        "cif": "cif",
        "xyz": "xyz",
        "extxyz": "extxyz",
        "vasp": "vasp",
        "gen": "gen",
        "cfg": "cfg",
    }
    ase_fmt = ASE_FORMAT_MAP.get(fmt, fmt)

    # ASE 3.x CIF writer calls fd.detach(), which a text-mode StringIO does not
    # support — so we write to a real temp file and read the text back. This
    # works uniformly for every ASE writer (PDB, CIF, XYZ, VASP, GEN, CFG, …).
    import os
    import tempfile

    fd, tmppath = tempfile.mkstemp(prefix="chemthis_export_", suffix=".tmp")
    os.close(fd)
    try:
        ase_write(tmppath, ase_atoms, format=ase_fmt)
        with open(tmppath, "r", encoding="utf-8") as fh:
            text = fh.read()
    except Exception as exc:  # noqa: BLE001 - surface ASE's own error text
        raise RuntimeError(f"ASE failed to write format {fmt!r}: {exc}")
    finally:
        try:
            os.unlink(tmppath)
        except OSError:
            pass
    return text


def embed_dfig(req: dict) -> dict:
    """Embed a dFIG 2.0 payload into an SVG, PNG, or PDF. Returns svg or data."""
    try:
        from pydfig import build_payload, embed_in_svg, embed_pdf, inject_png_ddat
    except ImportError:
        raise RuntimeError(
            "pydfig not found in the Python environment. Run scripts/setup_sidecar.sh "
            "or `pip install` the repo's python/pydfig package."
        )
    payload = build_payload(
        req.get("figure_type") or "line",
        points=req.get("points") or [],
        curves=req.get("curves") or [],
        axes=req.get("axes") or {},
        caption=req.get("caption") or "",
        provenance=req.get("provenance") or {},
    )
    carrier = req.get("carrier") or "svg"
    if carrier == "svg":
        return {"svg": embed_in_svg(req.get("svg") or "", payload)}
    raw = base64.b64decode(req.get("data") or "")
    if carrier == "png":
        out = inject_png_ddat(raw, payload)
    elif carrier == "pdf":
        out = embed_pdf(raw, payload)
    else:
        raise ValueError(f"Unknown dFIG carrier: {carrier!r}")
    return {"data": base64.b64encode(out).decode("ascii")}


def decode_dfig(req: dict) -> dict:
    """Read a dFIG payload from SVG/PNG/PDF bytes via pydfig.

    Returns payload=None when the figure carries no dFIG data (an ordinary
    image), plus validation errors/warnings. `points` holds the redundancy
    channel (per-element data-* attributes) when present.
    """
    try:
        from pydfig import decode_any, decode_pdf, extract_datapoints
        from pydfig.schema import validate, warnings_for
    except ImportError:
        raise RuntimeError(
            "pydfig not found in the Python environment. Run scripts/setup_sidecar.sh "
            "or `pip install` the repo's python/pydfig package."
        )
    import os
    import tempfile
    raw = base64.b64decode(req.get("data") or "")
    name = (req.get("name") or "").lower()
    if name.endswith(".pdf") or raw[:4] == b"%PDF":
        payload = decode_pdf(raw)
        points = []
    else:
        # decode_any dispatches .dfigz by file extension and tries to open
        # non-PNG strings as paths, so hand it a real temp file (preserving
        # the original extension) rather than in-memory bytes/text.
        ext = os.path.splitext(name)[1][:12] or ".bin"
        fd, tmppath = tempfile.mkstemp(prefix="ctt_dfig_", suffix=ext)
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(raw)
            payload = decode_any(tmppath)
            try:
                points = extract_datapoints(raw.decode("utf-8", "replace")) if payload else []
            except Exception:
                points = []
        finally:
            try:
                os.unlink(tmppath)
            except OSError:
                pass
    errors = validate(payload) if payload else []
    warnings = warnings_for(payload) if payload else []
    return {"payload": payload, "points": points, "errors": errors, "warnings": warnings}


def ping() -> dict:
    caps = {
        "python": sys.version.split()[0],
        "rdkit": False,
        "cairosvg": False,
        "scipy": False,
        "ase": False,
        "pydfig": False,
    }
    try:
        import rdkit  # noqa: F401

        caps["rdkit"] = True
    except Exception:
        pass
    try:
        import cairosvg  # noqa: F401

        caps["cairosvg"] = True
    except Exception:
        pass
    try:
        import scipy  # noqa: F401

        caps["scipy"] = True
    except Exception:
        pass
    try:
        import ase  # noqa: F401

        caps["ase"] = True
    except Exception:
        pass
    try:
        import pydfig  # noqa: F401

        caps["pydfig"] = True
    except Exception:
        pass
    return caps


def handle(req: dict) -> dict:
    rid = req.get("id", "")
    cmd = req.get("cmd")
    # Backwards compatibility: a bare {id, molfile} means optimize.
    if cmd is None and "molfile" in req:
        cmd = "optimize"

    if cmd == "optimize":
        sdf, xyz = optimize(req["molfile"])
        return {"id": rid, "ok": True, "sdf": sdf, "xyz": xyz, "error": None}
    if cmd == "convert":
        dpi = int(req.get("dpi", 300) or 300)
        data = convert(req.get("svg", ""), req.get("format", "pdf"), dpi)
        return {"id": rid, "ok": True, "data": data, "error": None}
    if cmd == "fit":
        result = fit(req)
        return {"id": rid, "ok": True, "data": json.dumps(result, ensure_ascii=False), "error": None}
    if cmd == "molToSvg":
        svg = molToSvg(req.get("molfile", ""), int(req.get("size", 400) or 400))
        return {"id": rid, "ok": True, "svg": svg, "error": None}
    if cmd == "exportStruct":
        text = export_struct(req)
        return {"id": rid, "ok": True, "text": text, "error": None}
    if cmd == "embedDfig":
        embedded = embed_dfig(req)
        return {"id": rid, "ok": True, "error": None, **embedded}
    if cmd == "decodeDfig":
        decoded = decode_dfig(req)
        return {"id": rid, "ok": True, "error": None, **decoded}
    if cmd == "ping":
        caps = ping()
        return {"id": rid, "ok": True, "error": None, **caps}
    raise ValueError(f"Unknown command: {cmd!r}")


def main() -> None:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:
            continue
        rid = req.get("id", "")
        try:
            out = handle(req)
        except Exception as exc:  # noqa: BLE001 - report any failure to caller
            out = {"id": rid, "ok": False, "error": f"{type(exc).__name__}: {exc}"}
        sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
