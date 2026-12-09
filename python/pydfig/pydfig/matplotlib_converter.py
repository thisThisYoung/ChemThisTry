"""
matplotlib-to-dFIG converter.

Extract data from matplotlib Axes and embed it into a dFIG 2.0 SVG.
No matplotlib import at module level — only needed when user calls convert().

Usage:
    import matplotlib.pyplot as plt
    from dfig.matplotlib_converter import convert

    fig, ax = plt.subplots()
    ax.plot([1,2,3], [4,5,6])
    convert(fig, "output.svg", caption="My experiment")
"""

import json
import math
import os
from .encoder import metadata_block, inject_png_ddat
from .schema import DFIG_NS

SVG_NS = "http://www.w3.org/2000/svg"


def _with_correct_ext(output_path, fmt):
    """Ensure the output path carries the extension matching the chosen format."""
    base, _ = os.path.splitext(output_path)
    return base + (".png" if fmt == "png" else ".svg")


def _extract_points(ax):
    """Extract scatter/line data points from a matplotlib Axes."""
    points = []
    curves = []
    for line in ax.get_lines():
        xdata = list(line.get_xdata())
        ydata = list(line.get_ydata())
        label = line.get_label() if line.get_label() else None
        # Filter NaN
        clean = [(x, y) for x, y in zip(xdata, ydata)
                 if x is not None and y is not None
                 and not (isinstance(x, float) and math.isnan(x))]
        if not clean:
            continue
        xs = [float(x) for x, _ in clean]
        ys = [float(y) for _, y in clean]
        linestyle = line.get_linestyle()
        if linestyle in (None, "", " ", "None", "none"):
            # scatter: emit as points
            for x, y in clean:
                points.append({"x": float(x), "y": float(y)})
        else:
            # line: emit as curve with parallel x/y arrays
            curve = {"x": xs, "y": ys}
            if label:
                curve["label"] = label
            curves.append(curve)
    # Also check for PathCollection (scatter)
    for coll in ax.collections:
        try:
            offsets = coll.get_offsets()
            for i in range(len(offsets)):
                x, y = offsets[i][0], offsets[i][1]
                if not (isinstance(x, float) and math.isnan(x)):
                    points.append({"x": float(x), "y": float(y)})
        except Exception:
            pass
    return points, curves


def _extract_axes(ax):
    """Extract axis metadata."""
    xlabel = ax.get_xlabel()
    ylabel = ax.get_ylabel()
    title = ax.get_title()
    xlim = ax.get_xlim()
    ylim = ax.get_ylim()

    axes = {}
    if xlabel:
        axes["x"] = {"label": xlabel, "range": [float(xlim[0]), float(xlim[1])]}
    if ylabel:
        axes["y"] = {"label": ylabel, "range": [float(ylim[0]), float(ylim[1])]}

    # Detect log scale
    if ax.get_xscale() == "log":
        axes.setdefault("x", {})["scale"] = "log"
    if ax.get_yscale() == "log":
        axes.setdefault("y", {})["scale"] = "log"

    info = {}
    if title:
        info["title"] = title
    return axes, info


def _guess_figure_type(ax):
    """Heuristic: guess the scientific figure type from axis labels."""
    xl = (ax.get_xlabel() or "").lower()
    yl = (ax.get_ylabel() or "").lower()
    combined = f"{xl} {yl}"
    if "2theta" in combined or "xrd" in combined or "diffraction" in combined:
        return "xrd"
    if "wavenumber" in combined or "ftir" in combined:
        return "ftir"
    if "wavelength" in combined and ("absorbance" in combined or "intensity" in combined):
        return "uvvis"
    if "binding energy" in combined or "xps" in combined:
        return "xps"
    if "temperature" in combined and ("weight" in combined or "deriv" in combined):
        return "tga"
    if "potential" in combined and ("current" in combined or "current density" in combined):
        if "cycle" in combined or "cv" in combined:
            return "cv"
        return "tafel"
    if "frequency" in combined and ("impedance" in combined or "z" in combined):
        return "nyquist"
    if "overpotential" in combined or "volcano" in combined:
        return "volcano"
    if "rdf" in combined or "radial distribution" in combined:
        return "rdf"
    if "dos" in combined or "density of states" in combined:
        return "dos"
    if "band" in combined and ("energy" in combined or "k-path" in combined):
        return "band_structure"
    if "p/p0" in combined or "bet" in combined or ("relative pressure" in combined):
        return "bet"
    if "heat flow" in combined or "dsc" in combined:
        return "dsc"
    if "1000/t" in combined or "ln(k)" in combined or "arrhenius" in combined:
        return "arrhenius"
    return "scatter_generic"


def convert(fig, output_path, caption=None, smiles=None, structure=None,
            figure_type=None, provenance=None, width=680, height=480,
            fmt="svg"):
    """
    Convert a matplotlib Figure to a dFIG 2.0 self-describing figure.

    The SAME payload (exact points/curves/axes/structure) is embedded regardless
    of the container format; only the carrier differs:

      * fmt="svg" (default) -> SVG file, payload inside the <metadata> element
      * fmt="png"           -> PNG file, payload inside a `dDat` private chunk

    In both cases the figure renders normally in any viewer, while a dFIG
    parser reads the data back losslessly.

    Parameters:
        fig: matplotlib.figure.Figure
        output_path: str — output path (extension is auto-fixed to match fmt)
        caption: str — figure caption (optional)
        smiles: str — SMILES string for molecular figures (optional)
        structure: dict — {format, content} for crystal structure data (optional)
        figure_type: str — override the auto-detected figure type (optional)
        provenance: dict — {tool, version, date, doi, ...} (optional)
        width: int — SVG width in px (ignored for PNG)
        height: int — SVG height in px (ignored for PNG)
        fmt: str — "svg" (default) or "png"

    Returns:
        dict — the embedded payload
    """
    fmt = (fmt or "svg").lower()
    if fmt not in ("svg", "png"):
        raise ValueError("fmt must be 'svg' or 'png'")
    out_path = _with_correct_ext(output_path, fmt)

    # Use first axes
    axes_list = fig.get_axes()
    if not axes_list:
        raise ValueError("Figure has no axes")
    ax = axes_list[0]

    points, curves = _extract_points(ax)
    axes_info, extra_info = _extract_axes(ax)
    ftype = figure_type or _guess_figure_type(ax)

    payload = {
        "format": "dFIG",
        "version": "2.0",
        "figure_type": ftype,
        "caption": caption or "",
        "axes": axes_info,
        "points": points,
        "curves": curves,
    }
    if smiles:
        payload["smiles"] = smiles
    if structure:
        payload["structure"] = structure
    if provenance:
        payload["provenance"] = provenance
    if extra_info:
        payload["extra"] = extra_info

    if fmt == "svg":
        import io
        import re
        buf = io.StringIO()
        fig.savefig(buf, format="svg", bbox_inches="tight")
        svg_text = buf.getvalue()
        meta = metadata_block(payload)
        m = re.search(r"<svg\b[^>]*>", svg_text)
        if m:
            insert_pos = m.end()
            svg_text = svg_text[:insert_pos] + meta + svg_text[insert_pos:]
        with open(out_path, "w", encoding="utf-8") as f:
            f.write(svg_text)
    else:  # png
        import io
        buf = io.BytesIO()
        fig.savefig(buf, format="png", dpi=150, bbox_inches="tight")
        png_bytes = buf.getvalue()
        dfig_png = inject_png_ddat(png_bytes, payload)
        with open(out_path, "wb") as f:
            f.write(dfig_png)

    return payload


def quick_convert(output_path, **kwargs):
    """
    Decorator/context: convert the current matplotlib figure to dFIG.

    Usage:
        import matplotlib.pyplot as plt
        from dfig.matplotlib_converter import quick_convert

        plt.plot([1,2,3], [4,5,6])
        plt.xlabel("X")
        plt.ylabel("Y")
        quick_convert("output.svg", caption="My experiment")
    """
    import matplotlib.pyplot as plt
    fig = plt.gcf()
    return convert(fig, output_path, **kwargs)
