"""
dfig — reference parser/encoder for the dFIG self-describing figure format (v2.0).

dFIG (Figure-as-Data): the visual layer of a scientific figure shows only the
plot, while the file itself embeds the exact underlying data as structured JSON:

  * SVG  -> JSON payload inside the standard W3C <metadata> element
            (renderers ignore it; parsers/LLMs read it losslessly),
            plus per-element `data-*` attribute redundancy.
  * PNG  -> JSON payload inside a private ancillary chunk `dDat`
            (a legal PNG; any viewer opens it).
  * .dfigz -> ZIP container (figure.png + data.json + manifest.json),
            robust to image re-encoding.

Pure standard library; no third-party dependencies.
"""

from .decoder import (
    decode_svg,
    decode_png,
    decode_dfigz,
    decode_any,
    extract_datapoints,
)
from .encoder import (
    build_payload,
    embed_in_svg,
    inject_png_ddat,
    encode_dfigz,
)
from .pdfembed import (
    embed_pdf,
    decode_pdf,
    pdf_has_payload,
    PdfEmbedError,
)
from .convert import (
    read_structure,
    svg_structure,
    svg_to_png,
    svg_to_pdf,
    structure_to_all,
)
from .schema import (
    validate,
    warnings_for,
    describe_registry,
    SCHEMA_VERSION,
    DFIG_NS,
)
from .registry import (
    FIGURE_TYPES,
    STRUCTURE_FORMATS,
    CONTEXT_FIELDS,
    figure_types_in,
    supports_composition,
    registry_digest,
)
from .svggen import (
    scatter_svg,
    line_svg,
    molecule_svg,
    slab_svg,
    save_svg,
)
from .bars import bar_svg
from .structure import (
    parse_mmcif,
    parse_sdf,
    parse_mol2,
    parse_cml,
    parse_outcar,
    parse_gro,
    parse_lammps_data,
    parse_qe_input,
    parse_siesta,
    parse_abinit,
    parse_ase_json,
    parse_smiles_composition,
    parse_poscar,
    parse_pdb,
    structure_composition,
    composition_f1,
)
from .recovery import (
    embed_stego_svg,
    decode_stego_from_svg,
    decode_stego_from_pdf,
    decode_any_robust,
    enhance_svg,
)
from .raster_stego import (
    embed as embed_raster_lsb,
    decode as decode_raster_lsb,
    embed_png_bytes,
    build_packet as build_raster_packet,
)

__version__ = "0.3.0"

__all__ = [
    "decode_svg", "decode_png", "decode_dfigz", "decode_any", "extract_datapoints",
    "build_payload", "embed_in_svg", "inject_png_ddat", "encode_dfigz",
    "validate", "warnings_for", "describe_registry", "SCHEMA_VERSION", "DFIG_NS",
    # pdfembed module (PDF carrier via incremental update)
    "embed_pdf", "decode_pdf", "pdf_has_payload", "PdfEmbedError",
    # convert module (structure file -> SVG/PNG/PDF)
    "read_structure", "svg_structure", "svg_to_png", "svg_to_pdf", "structure_to_all",
    # registry module
    "FIGURE_TYPES", "STRUCTURE_FORMATS", "CONTEXT_FIELDS",
    "figure_types_in", "supports_composition", "registry_digest",
    "parse_smiles_composition", "parse_poscar", "parse_pdb",
    "parse_mmcif", "parse_sdf", "parse_mol2", "parse_cml", "parse_outcar",
    "parse_gro", "parse_lammps_data", "parse_qe_input", "parse_siesta",
    "parse_abinit", "parse_ase_json",
    "structure_composition", "composition_f1",
    "scatter_svg", "line_svg", "molecule_svg", "slab_svg", "save_svg", "bar_svg",
    # recovery module (Word→PDF 矢量隐写)
    "embed_stego_svg", "decode_stego_from_svg", "decode_stego_from_pdf",
    "decode_any_robust", "enhance_svg",
    # raster_stego module (Word→PDF 像素 LSB 隐写 — 真实可用通道)
    "embed_raster_lsb", "decode_raster_lsb", "embed_png_bytes",
    "build_raster_packet",
    "__version__",
]