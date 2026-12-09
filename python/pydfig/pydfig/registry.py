"""
dfig.registry — figure-type and structure-format registries for dFIG 2.0

The registry is deliberately kept as *data* rather than hard-coded logic in
``schema.py``. It serves three purposes:

1. **Self-description of the format itself.** A payload may declare a
   ``figure_type`` or a ``structure.format``; the registry gives the
   authoritative vocabulary, and a parser can ask "which figure types carry a
   structure block?" without downloading the Datasets tree.
2. **Material-domain coverage.** Every entry is tagged with a ``category``
   (spectroscopy, electronic structure, catalysis, electrochemistry, ...) so
   that consumers can restrict themselves to a sub-domain — the way a
   chemist filters for XRD/XPS/NMR rather than for "plots".
3. **Honest capability declaration.** ``STRUCTURE_FORMATS`` records whether
   this package can actually recover an element composition (``parser`` key)
   or only round-trip the text. Nothing here claims support it cannot deliver.

Everything is plain data; the module imports only the standard library.
"""

__all__ = [
    "FIGURE_TYPES", "STRUCTURE_FORMATS", "CONTEXT_FIELDS", "FIGTYPE_CATEGORIES",
    "figure_types_in", "categories", "supports_composition", "registry_digest",
]

# ---------------------------------------------------------------------------
# figure_type registry
# ---------------------------------------------------------------------------
# "data" tells a consumer what payload fields are meaningful for this type:
#   "points"  – the observations are a point cloud / series
#   "curves"  – the observations are one or more parallel x/y curves
#   "matrix"  – the payload is a 2-D grid (row/column labelled)
#   "spectrum"– x is an ordered axis (wavelength, 2θ, energy, ppm, ...)
#   "structure"– a structure block is meaningful (molecule / slab / crystal)
#   "image"   – the payload describes a raster image (SEM/TEM micrograph)
#   "stats"   – a statistical summary plot (box / violin / errorbar)
FIGURE_TYPES = {
    # ── general plotting ────────────────────────────────────────────────
    "scatter":        {"category": "general", "data": "points",
                       "description": "Scatter plot of discrete observations"},
    "line":           {"category": "general", "data": "curves",
                       "description": "One or more line series"},
    "bar":            {"category": "general", "data": "points",
                       "description": "Bar / column chart"},
    "histogram":      {"category": "general", "data": "points",
                       "description": "Distribution histogram"},
    "heatmap":        {"category": "general", "data": "matrix",
                       "description": "2-D intensity map with labelled axes"},
    "errorbar":       {"category": "general", "data": "points",
                       "description": "Observations with per-point uncertainty"},
    "box":            {"category": "stats", "data": "stats",
                       "description": "Box-and-whisker summary"},
    "violin":         {"category": "stats", "data": "stats",
                       "description": "Violin / kernel density summary"},
    "multi_panel":    {"category": "general", "data": "matrix",
                       "description": "Multi-panel composite figure"},

    # ── spectroscopy ────────────────────────────────────────────────────
    "xrd":            {"category": "spectroscopy", "data": "spectrum",
                       "description": "Powder X-ray diffraction pattern (2θ / counts)"},
    "xps":            {"category": "spectroscopy", "data": "spectrum",
                       "description": "X-ray photoelectron spectrum (binding energy)"},
    "raman":          {"category": "spectroscopy", "data": "spectrum",
                       "description": "Raman spectrum (Raman shift / cm⁻¹)"},
    "ftir":           {"category": "spectroscopy", "data": "spectrum",
                       "description": "FT-IR / mid-IR transmission spectrum"},
    "nmr":            {"category": "spectroscopy", "data": "spectrum",
                       "description": "NMR spectrum (1H / 13C / 31P / 19F, ppm)"},
    "solid_state_nmr":{"category": "spectroscopy", "data": "spectrum",
                       "description": "Solid-state MAS NMR spectrum"},
    "epr":            {"category": "spectroscopy", "data": "spectrum",
                       "description": "Electron paramagnetic resonance spectrum"},
    "esi_ms":         {"category": "spectroscopy", "data": "spectrum",
                       "description": "ESI mass spectrum (m/z)"},
    "gc_ms":          {"category": "spectroscopy", "data": "spectrum",
                       "description": "GC–MS chromatogram / mass spectrum"},
    "uvvis":          {"category": "spectroscopy", "data": "spectrum",
                       "description": "UV–Vis absorbance / transmittance spectrum"},
    "xas":            {"category": "spectroscopy", "data": "spectrum",
                       "description": "X-ray absorption spectrum (XANES / EXAFS region)"},
    "ellipsometry":   {"category": "spectroscopy", "data": "curves",
                       "description": "Ellipsometric Ψ / Δ versus wavelength"},
    "chromatogram":   {"category": "spectroscopy", "data": "spectrum",
                       "description": "HPLC / GC chromatogram"},

    # ── electronic structure & thermal physics ──────────────────────────
    "dos":            {"category": "electronic_structure", "data": "curves",
                       "description": "Density of states (total or projected)"},
    "band_structure": {"category": "electronic_structure", "data": "curves",
                       "description": "Band structure along a k-path"},
    "pdos":           {"category": "electronic_structure", "data": "curves",
                       "description": "Projected (orbital/atom-resolved) DOS"},
    "fatbands":       {"category": "electronic_structure", "data": "curves",
                       "description": "Fat-band structure with orbital projection"},
    "phonon":         {"category": "electronic_structure", "data": "curves",
                       "description": "Phonon dispersion / phonon DOS"},
    "charge_density": {"category": "electronic_structure", "data": "matrix",
                       "description": "Charge-density or ELF isosurface slice"},
    "molecular_orbitals": {"category": "electronic_structure", "data": "curves",
                       "description": "Molecular orbital energy levels"},
    "eels":           {"category": "spectroscopy", "data": "spectrum",
                       "description": "Electron energy-loss spectrum"},

    "free_energy":    {"category": "thermodynamics", "data": "curves",
                       "description": "Free-energy profile along a reaction coordinate"},
    "contour":        {"category": "thermodynamics", "data": "matrix",
                       "description": "Contour map of a scalar field (e.g. potential energy surface)"},

    # ── catalysis ───────────────────────────────────────────────────────
    "volcano":        {"category": "catalysis", "data": "points",
                       "description": "Volcano plot of descriptor versus activity"},
    "arrhenius":      {"category": "catalysis", "data": "points",
                       "description": "Arrhenius plot, ln(rate) versus 1/T"},
    "adsorption_isotherm": {"category": "catalysis", "data": "points",
                       "description": "Adsorption isotherm (pressure versus uptake)"},
    "langmuir_fit":   {"category": "catalysis", "data": "curves",
                       "description": "Langmuir / Freundlich fit with residual data"},
    "reaction_network": {"category": "catalysis", "data": "matrix",
                       "description": "Reaction network / energy profile graph"},
    "stability_test": {"category": "catalysis", "data": "curves",
                       "description": "Time-on-stream stability trace"},
    "selectivity":    {"category": "catalysis", "data": "curves",
                       "description": "Product selectivity versus conversion or time"},

    # ── electrochemistry ────────────────────────────────────────────────
    "cyclic_voltammetry": {"category": "electrochemistry", "data": "curves",
                       "description": "Cyclic voltammogram (potential versus current)"},
    "tafel":          {"category": "electrochemistry", "data": "curves",
                       "description": "Tafel plot (overpotential versus log current)"},
    "polarization":   {"category": "electrochemistry", "data": "curves",
                       "description": "Polarisation curve / fuel-cell polarisation"},
    "iv_curve":       {"category": "electrochemistry", "data": "curves",
                       "description": "Current–voltage characteristic"},
    "nyquist":        {"category": "electrochemistry", "data": "curves",
                       "description": "Nyquist impedance plot (−Z'' versus Z')"},
    "eis_bode":       {"category": "electrochemistry", "data": "curves",
                       "description": "Bode impedance plot (|Z| / phase versus frequency)"},
    "chronocoulometry": {"category": "electrochemistry", "data": "curves",
                       "description": "Chronocoulometric charge integration"},

    # ── thermal analysis ────────────────────────────────────────────────
    "dsc":            {"category": "thermal", "data": "curves",
                       "description": "Differential scanning calorimetry trace"},
    "tga":            {"category": "thermal", "data": "curves",
                       "description": "Thermogravimetric analysis trace (mass versus temperature)"},
    "dilatometry":    {"category": "thermal", "data": "curves",
                       "description": "Dilatometric dimensional change versus temperature"},

    # ── materials characterisation ──────────────────────────────────────
    "bet":            {"category": "characterization", "data": "points",
                       "description": "BET / Langmuir surface-area isotherm"},
    "rdf":            {"category": "characterization", "data": "curves",
                       "description": "Radial / pair distribution function g(r)"},
    "particle_size":  {"category": "characterization", "data": "points",
                       "description": "Particle-size distribution (DLS / laser diffraction)"},
    "porosity":       {"category": "characterization", "data": "points",
                       "description": "Pore-size distribution (BJH / DFT)"},
    "contact_angle":  {"category": "characterization", "data": "points",
                       "description": "Contact-angle measurement series"},
    "nanoindentation": {"category": "characterization", "data": "points",
                       "description": "Load–displacement nanoindentation curve"},
    "sem_image":      {"category": "characterization", "data": "image",
                       "description": "SEM micrograph with scale bar"},
    "tem_image":      {"category": "characterization", "data": "image",
                       "description": "TEM micrograph with scale bar"},

    # ── structure & phase ───────────────────────────────────────────────
    "molecule":       {"category": "structure", "data": "structure",
                       "description": "Molecular structure (SMILES + drawing)"},
    "slab":           {"category": "structure", "data": "structure",
                       "description": "Surface slab (POSCAR projection)"},
    "crystal":        {"category": "structure", "data": "structure",
                       "description": "Unit-cell crystal structure (CIF)"},
    "coordination":   {"category": "structure", "data": "structure",
                       "description": "Coordination polyhedron / bond network"},
    "phase_diagram":  {"category": "structure", "data": "matrix",
                       "description": "Binary or ternary phase diagram"},
    "pourbaix":       {"category": "structure", "data": "matrix",
                       "description": "Pourbaix diagram (potential–pH)"},
    "ternary":        {"category": "structure", "data": "points",
                       "description": "Ternary composition plot"},
}

FIGTYPE_CATEGORIES = (
    "general", "stats", "spectroscopy", "electronic_structure",
    "thermodynamics", "catalysis", "electrochemistry", "thermal",
    "characterization", "structure",
)


def categories():
    """Return the category vocabulary in registry order."""
    return list(FIGTYPE_CATEGORIES)


def figure_types_in(category):
    """All registered figure types belonging to ``category`` (sorted)."""
    return sorted(k for k, v in FIGURE_TYPES.items()
                  if v.get("category") == category)


# ---------------------------------------------------------------------------
# structure.format registry
# ---------------------------------------------------------------------------
# "parser" names the routine in ``dfig.structure`` that can recover an element
# composition from the text. ``None`` means the format is accepted and
# round-tripped verbatim, but composition recovery is not implemented.
# "family" groups formats that are actually dialects of one another, which is
# what a consumer usually needs to know when choosing a parser.
STRUCTURE_FORMATS = {
    # ── already parsed by this package ──────────────────────────────────
    "pdb":        {"family": "protein", "parser": "parse_pdb",
                  "description": "Protein Data Bank coordinate records"},
    "cif":        {"family": "crystallography", "parser": "parse_cif",
                  "description": "Crystallographic Information File"},
    "mmcif":      {"family": "crystallography", "parser": "parse_mmcif",
                  "description": "macromolecular CIF (PDBx)"},
    "vasp":       {"family": "vasp", "parser": "parse_poscar",
                  "description": "VASP POSCAR/CONTCAR geometry"},
    "poscar":     {"family": "vasp", "parser": "parse_poscar",
                  "description": "VASP POSCAR (alias of vasp)"},
    "outcar":     {"family": "vasp", "parser": "parse_outcar",
                  "description": "VASP OUTCAR (geometry, ions per cell)"},
    "vasp_xml":   {"family": "vasp", "parser": None,
                  "description": "vasp.out XML tree (huge; verbatim only)"},
    "xyz":        {"family": "trajectory", "parser": "parse_xyz",
                  "description": "XYZ / extended-XYZ coordinates"},
    "extxyz":     {"family": "trajectory", "parser": "parse_xyz",
                  "description": "Extended XYZ with per-frame metadata comment"},
    "sdf":        {"family": "molecule", "parser": "parse_sdf",
                  "description": "MDL molfile (V2000) — PubChem / CTfile"},
    "mol":        {"family": "molecule", "parser": "parse_sdf",
                  "description": "MDL molfile (alias of sdf)"},
    "mol2":       {"family": "molecule", "parser": "parse_mol2",
                  "description": "Tripos MOL2 (SYBYL)"},
    "cml":        {"family": "molecule", "parser": "parse_cml",
                  "description": "Chemical Markup Language (XML)"},
    "pdbqt":      {"family": "docking", "parser": "parse_pdbqt",
                  "description": "AutoDock PDBQT (adds partial charges)"},
    "chemfile":   {"family": "molecule", "parser": "parse_chemfile",
                  "description": "ChemAxon / Marvin chemfile"},

    # ── molecular simulation ────────────────────────────────────────────
    "gro":        {"family": "molecular_dynamics", "parser": "parse_gro",
                  "description": "GROMACS coordinate file"},
    "gromacs_top":{"family": "molecular_dynamics", "parser": "parse_gromacs_top",
                  "description": "GROMACS topology ([ atoms ] block)"},
    "lammps_data":{"family": "molecular_dynamics", "parser": "parse_lammps_data",
                  "description": "LAMMPS data file"},
    "lammpstrj":  {"family": "molecular_dynamics", "parser": None,
                  "description": "LAMMPS trajectory dump (verbatim only)"},
    "deepmd":     {"family": "molecular_dynamics", "parser": "parse_ase_json",
                  "description": "DeePMD-kit / ASE JSON structure dump"},

    # ── electronic-structure inputs ─────────────────────────────────────
    "qe_input":   {"family": "quantum_chemistry", "parser": "parse_qe_input",
                  "description": "Quantum ESPRESSO pw.x input (CELL_PARAMETERS + ATOMIC_POSITIONS)"},
    "orca_input": {"family": "quantum_chemistry", "parser": "parse_generic_input",
                  "description": "ORCA input (geometry block)"},
    "psi4_input": {"family": "quantum_chemistry", "parser": "parse_generic_input",
                  "description": "Psi4 geometry block"},
    "xtb_xyz":    {"family": "quantum_chemistry", "parser": "parse_xyz",
                  "description": "xtb / tblite coordinate input"},

    # ── other DFT codes ─────────────────────────────────────────────────
    "castep":     {"family": "dft", "parser": "parse_generic_input",
                  "description": "CASTEP CELL / FOLD_CELL block"},
    "siesta":     {"family": "dft", "parser": "parse_siesta",
                  "description": "Siesta fdf (ChemicalSpeciesLabel + AtomicCoordinatesAndAtomicSpecies)"},
    "abinit":     {"family": "dft", "parser": "parse_abinit",
                  "description": "ABINIT varfile (composition from znucl; counts are a lower bound for multi-species inputs)"},
    "pwmat":      {"family": "dft", "parser": None,
                  "description": "PWmat atom.config (verbatim only)"},
    "ase_json":   {"family": "dft", "parser": "parse_ase_json",
                  "description": "ASE JSON single-configuration dump"},
}


def supports_composition(fmt):
    """True when this package can recover an element composition for ``fmt``."""
    entry = STRUCTURE_FORMATS.get(fmt.lower())
    return bool(entry and entry.get("parser"))


# ---------------------------------------------------------------------------
# experimental-context fields
# ---------------------------------------------------------------------------
# The three columns these already exist to fix: the metadata that a chemist
# needs in order to interpret — or even reproduce — a figure, and which a
# rasterised plot silently discards.
CONTEXT_FIELDS = {
    "composition":  ("object", "Element multiset {element: count}; lets a consumer skip "
                                 "re-parsing the structure block."),
    "conditions":   ("object", "Experimental conditions, e.g. temperature, pressure, "
                                 "potential, atmosphere, solvent, dose, irradiation."),
    "processing":   ("object or array", "Data-processing chain applied before plotting: "
                                         "baseline correction, smoothing, normalisation, "
                                         "background subtraction, peak fitting."),
    "uncertainty":  ("object or array", "Per-point or per-series uncertainty, mirroring the "
                                         "`_errors` convention of NeXus and JCAMP-DX."),
    "units":        ("object", "Unit dictionary {quantity: unit} for axes and traces."),
    "instrument":   ("object", "Instrument model, detector, and acquisition settings."),
    "sample":       ("object", "Sample identity, batch, synthesis route, pretreatment."),
    "references":   ("array", "Related DOIs / citations the figure depends on."),
    "annotations":  ("array", "In-figure callouts with anchor coordinates."),
    "license":      ("string", "Reuse license for the data payload."),
    "doi":          ("string", "DOI of the deposited dataset behind this figure."),
}


def registry_digest():
    """A short stable string summarising registry size (useful in papers)."""
    parsable = sum(1 for v in STRUCTURE_FORMATS.values() if v.get("parser"))
    return (f"dFIG 2.0 registry: {len(FIGURE_TYPES)} figure types in "
            f"{len(FIGTYPE_CATEGORIES)} categories; {len(STRUCTURE_FORMATS)} structure "
            f"formats ({parsable} with composition recovery)")
