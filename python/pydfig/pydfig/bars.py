#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
pydfig.bars — dFIG bar / histogram SVG generation.

Every <rect> carries data-x / data-series / data-y so the exact value is
embedded on the shape itself, in addition to the <metadata> payload.
New in pydfig 0.2.0.
"""
import json
from .svggen import build_payload, _metadata_block

def bar_svg(categories, series, axes=None, provenance=None, title=None, caption=None,
            width=900, height=600, colors=None, numeric_x=False, extra=None):
    """Render a grouped bar chart as a self-describing dFIG SVG.

    categories : list of category labels (or numeric bin values when numeric_x=True)
    series     : {series_name: [value per category]}
    numeric_x  : embed the category itself as a numeric x in metadata points
                 (use True for histograms / numeric bin centres)
    """
    axes = axes or {}
    margin = {"l": 70, "r": 30, "t": 40, "b": 90}
    W, H = width, height
    ymax = max(max(v) for v in series.values()) * 1.15
    n = len(categories)
    plot_w = W - margin["l"] - margin["r"]
    plot_h = H - margin["t"] - margin["b"]
    ns = len(series)
    group_w = plot_w / max(n, 1)
    bar_w = group_w * 0.6 / ns
    body = []
    if title:
        body.append(f'<text x="{W/2:.1f}" y="26" text-anchor="middle" font-size="16" fill="#111">{title}</text>')
    body.append(f'<line x1="{margin["l"]}" y1="{H-margin["b"]}" x2="{W-margin["r"]}" y2="{H-margin["b"]}" stroke="#444" stroke-width="1.2"/>')
    body.append(f'<line x1="{margin["l"]}" y1="{H-margin["b"]}" x2="{margin["l"]}" y2="{margin["t"]}" stroke="#444" stroke-width="1.2"/>')
    for i in range(6):
        v = ymax * i / 5
        py = H - margin["b"] - plot_h * i / 5
        body.append(f'<line x1="{margin["l"]-5}" y1="{py:.1f}" x2="{margin["l"]}" y2="{py:.1f}" stroke="#444"/>')
        body.append(f'<text x="{margin["l"]-8}" y="{py+4:.1f}" text-anchor="end" font-size="12" fill="#222">{v:.0f}</text>')
    snames = list(series.keys())
    points = []
    for gi, cat in enumerate(categories):
        cx0 = margin["l"] + group_w * gi + group_w * 0.2
        for si, sname in enumerate(snames):
            v = series[sname][gi]
            bh = plot_h * v / ymax
            x = cx0 + si * bar_w
            y = H - margin["b"] - bh
            color = (colors or {}).get(sname, "#888")
            # x in the payload is ALWAYS numeric: the 0-based group index
            # (or the numeric bin centre when numeric_x=True). The category
            # name travels as `label` + a data-category attribute, so the
            # payload stays schema-valid (points[].x must be a number).
            px = float(cat) if numeric_x else float(gi)
            body.append(
                f'<rect x="{x:.1f}" y="{y:.1f}" width="{bar_w*0.92:.1f}" height="{bh:.1f}" '
                f'fill="{color}" class="dfig-bar" data-x="{px:g}" data-category="{cat}" '
                f'data-series="{sname}" data-y="{v}"/>')
            points.append({"x": px, "y": v, "series": sname, "label": str(cat)})
        lx = margin["l"] + group_w * gi + group_w / 2
        body.append(f'<text x="{lx:.1f}" y="{H-margin["b"]+18}" text-anchor="middle" font-size="12" fill="#222">{cat}</text>')
    if axes.get("y_label"):
        yl = axes["y_label"]
        body.append(f'<text x="{margin["l"]-46}" y="{H/2}" text-anchor="middle" font-size="14" fill="#222" '
                    f'transform="rotate(-90 {margin["l"]-46} {H/2})">{yl}</text>')
    lgx = W - margin["r"] - 200
    for j, sname in enumerate(snames):
        ly = margin["t"] + 8 + j * 20
        body.append(f'<rect x="{lgx}" y="{ly-11}" width="13" height="13" fill="{(colors or {}).get(sname,"#888")}"/>')
        body.append(f'<text x="{lgx+19}" y="{ly}" font-size="12.5" fill="#222">{sname}</text>')
    payload = build_payload("bar", points=points, axes=axes, provenance=provenance,
                            caption=caption, extra=extra)
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" viewBox="0 0 %d %d">\n'
            '<rect width="100%%" height="100%%" fill="#ffffff"/>\n' % (W, H, W, H)
            + _metadata_block(payload)
            + '<g>\n' + "\n".join(body) + '\n</g>\n</svg>\n')
