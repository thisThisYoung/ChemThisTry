#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
dfig_svg.py — 自描述科学图（SVG 版，v2）
=======================================
把科研图（散点 / 曲线 / 线图 / 分子结构）渲染为 SVG，
并在标准 <metadata> 中内嵌结构化 JSON（精确数据点 + 图注 + SMILES + 隐藏的结构文件）。

核心思想（“图即数据 / Figure-as-Data”）：
  1. SVG 是 XML 文本，<metadata> 是 W3C 专为「机器可读元数据」设计的标准元素，
     任意渲染器都会忽略它 → 看图软件只看到图，解析器/LLM 可直接提取。
  2. 每个图形元素再附带 data-* 属性，形成「图元级」冗余，可人工抽查、可程序校验。
  3. 对于分子/晶体图，把 SMILES、PDB/CIF/VASP 等「源头结构文件」整体藏进元数据，
     使一张图即可无损还原或重建其背后的 3D/分子结构。

仅依赖 Python 标准库。
"""

import json
import math
from datetime import datetime, timezone

SVG_NS = "http://www.w3.org/2000/svg"
DFIG_NS = "https://dfig.ai4c/schema"

# CPK 风格的原子着色（材料/化学惯例）
ELEMENT_COLOR = {
    "C": "#333333", "H": "#FFFFFF", "O": "#C81E1E", "N": "#1F6FEB",
    "Pt": "#9AA0A6", "Ni": "#1FA89B", "Zn": "#B8860B", "Ti": "#6B3FA0",
    "Fe": "#C9732E", "Cu": "#B45B2E", "Si": "#8E44AD", "S": "#C9C900",
}


def build_payload(figure_type, points=None, curves=None, axes=None, provenance=None,
                 extra=None, caption=None, smiles=None, structure=None):
    """构造 dFIG 元数据载荷。

    caption    : 图注 / 图片说明（一句话描述这张图讲了什么）
    smiles     : 分子 SMILES 字符串（适用分子相关图）
    structure  : 隐藏的结构文件 {format:"pdb"|"cif"|"vasp", "content": "..."}
                 存放 PDB/CIF/VASP 等 3D/分子结构源文件，看图软件不显示，解析器可取。
    """
    payload = {
        "format": "dFIG",
        "version": "2.0",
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
        payload["structure"] = structure          # 隐藏：看图软件不渲染，仅解析器读取
    if extra:
        payload["extra"] = extra
    return payload


def _esc(s):
    return (str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;"))


def _metadata_block(payload):
    js = json.dumps(payload, ensure_ascii=False, indent=2)
    return (
        f'<metadata>\n'
        f'  <dfig:payload xmlns:dfig="{DFIG_NS}" format="dFIG" version="{payload.get("version","1.0")}">\n'
        f'  <![CDATA[\n{js}\n]]>\n'
        f'  </dfig:payload>\n'
        f'</metadata>\n'
    )


def _map_ranges(xs, ys, x_range, y_range, margin, W, H):
    if x_range is None:
        x_range = [min(xs), max(xs)] if xs else [0, 1]
    if y_range is None:
        y_range = [min(ys), max(ys)] if ys else [0, 1]
    def mx(v):
        if x_range[1] == x_range[0]:
            return W / 2
        return margin["l"] + (v - x_range[0]) / (x_range[1] - x_range[0]) * (W - margin["l"] - margin["r"])
    def my(v):
        if y_range[1] == y_range[0]:
            return H / 2
        return H - margin["b"] - (v - y_range[0]) / (y_range[1] - y_range[0]) * (H - margin["t"] - margin["b"])
    return mx, my, x_range, y_range


def _axes_svg(mx, my, x_range, y_range, margin, W, H, x_label, y_label):
    def fmt(v):
        return f"{v:g}"
    s = []
    x0, y0 = mx(x_range[0]), my(y_range[0])
    x1, y1 = mx(x_range[1]), my(y_range[1])
    s.append(f'<line x1="{x0:.1f}" y1="{y0:.1f}" x2="{x1:.1f}" y2="{y0:.1f}" stroke="#444" stroke-width="1.2"/>')
    s.append(f'<line x1="{x0:.1f}" y1="{y0:.1f}" x2="{x0:.1f}" y2="{y1:.1f}" stroke="#444" stroke-width="1.2"/>')
    for i in range(6):
        tx = x_range[0] + (x_range[1] - x_range[0]) * i / 5
        px = mx(tx)
        s.append(f'<line x1="{px:.1f}" y1="{y0:.1f}" x2="{px:.1f}" y2="{y0+5:.1f}" stroke="#444" stroke-width="1"/>')
        s.append(f'<text x="{px:.1f}" y="{y0+20:.1f}" text-anchor="middle" font-size="12.5" fill="#333">{fmt(tx)}</text>')
        ty = y_range[0] + (y_range[1] - y_range[0]) * i / 5
        py = my(ty)
        s.append(f'<line x1="{x0-5:.1f}" y1="{py:.1f}" x2="{x0:.1f}" y2="{py:.1f}" stroke="#444" stroke-width="1"/>')
        s.append(f'<text x="{x0-9:.1f}" y="{py+4:.1f}" text-anchor="end" font-size="12.5" fill="#333">{fmt(ty)}</text>')
    if x_label:
        s.append(f'<text x="{(x0+x1)/2:.1f}" y="{y0+42:.1f}" text-anchor="middle" font-size="14" fill="#222">{_esc(x_label)}</text>')
    if y_label:
        s.append(f'<text x="{x0-48:.1f}" y="{(y0+y1)/2:.1f}" text-anchor="middle" font-size="14" fill="#222" transform="rotate(-90 {x0-48:.1f} {(y0+y1)/2:.1f})">{_esc(y_label)}</text>')
    return "\n".join(s)


def scatter_svg(points, width=900, height=600, axes=None, provenance=None,
                dot_color="#C81E1E", dot_r=5, show_axes=True, x_range=None, y_range=None,
                x_label=None, y_label=None, dot_colors=None, title=None, extra=None,
                caption=None, smiles=None, structure=None):
    margin = {"l": 70, "r": 30, "t": 40, "b": 50}
    xs = [p["x"] for p in points]
    ys = [p["y"] for p in points]
    mx, my, x_range, y_range = _map_ranges(xs, ys, x_range, y_range, margin, width, height)

    body = []
    if title:
        body.append(f'<text x="{width/2:.1f}" y="26" text-anchor="middle" font-size="16" fill="#111">{_esc(title)}</text>')
    if show_axes:
        body.append(_axes_svg(mx, my, x_range, y_range, margin, width, height, x_label, y_label))
    palette = ["#C81E1E", "#1F6FEB", "#0A7D4B", "#B8860B", "#6B3FA0", "#1FA89B"]
    for i, p in enumerate(points):
        cx, cy = mx(p["x"]), my(p["y"])
        color = dot_colors[i] if dot_colors else dot_color
        attrs = f'data-x="{p["x"]}" data-y="{p["y"]}"'
        for k in ("material", "label", "sample", "catalyst", "strain"):
            if k in p:
                attrs += f' data-{k}="{_esc(p[k])}"'
        body.append(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{dot_r}" fill="{color}" stroke="#fff" stroke-width="1" class="dfig-pt" {attrs}/>')
    if dot_colors:
        seen = {}
        for i, p in enumerate(points):
            key = p.get("material") or p.get("label") or str(i)
            if key not in seen:
                seen[key] = palette[i % len(palette)]
        lx = width - margin["r"] - 150
        for j, (k, c) in enumerate(seen.items()):
            ly = margin["t"] + 10 + j * 18
            body.append(f'<rect x="{lx:.1f}" y="{ly-10:.1f}" width="12" height="12" fill="{c}"/>')
            body.append(f'<text x="{lx+18:.1f}" y="{ly:.1f}" font-size="12" fill="#222">{_esc(k)}</text>')

    svg = (
        f'<svg xmlns="{SVG_NS}" width="{width}" height="{height}" viewBox="0 0 {width} {height}">\n'
        f'<rect width="100%" height="100%" fill="#ffffff"/>\n'
        f'{_metadata_block(build_payload("scatter", points=points, axes=axes, provenance=provenance, extra=extra, caption=caption, smiles=smiles, structure=structure))}'
        f'<g>\n' + "\n".join(body) + '\n</g>\n'
        f'</svg>\n'
    )
    return svg


def line_svg(curves, width=900, height=600, axes=None, provenance=None,
             show_axes=True, x_range=None, y_range=None, x_label=None, y_label=None,
             title=None, marker_points=None, extra=None, caption=None, smiles=None, structure=None):
    margin = {"l": 70, "r": 30, "t": 40, "b": 50}
    allx, ally = [], []
    for c in curves:
        allx += list(c["x"]); ally += list(c["y"])
    if marker_points:
        allx += [p["x"] for p in marker_points]
        ally += [p["y"] for p in marker_points]
    mx, my, x_range, y_range = _map_ranges(allx, ally, x_range, y_range, margin, width, height)

    body = []
    if title:
        body.append(f'<text x="{width/2:.1f}" y="26" text-anchor="middle" font-size="16" fill="#111">{_esc(title)}</text>')
    if show_axes:
        body.append(_axes_svg(mx, my, x_range, y_range, margin, width, height, x_label, y_label))
    for c in curves:
        pts = " ".join(f"{mx(x):.1f},{my(y):.1f}" for x, y in zip(c["x"], c["y"]))
        color = c.get("color", "#1F6FEB")
        body.append(f'<polyline points="{pts}" fill="none" stroke="{color}" stroke-width="1.6"/>')
    if marker_points:
        for p in marker_points:
            cx, cy = mx(p["x"]), my(p["y"])
            attrs = f'data-x="{p["x"]}" data-y="{p["y"]}"'
            for k in ("hkl", "phase", "label"):
                if k in p:
                    attrs += f' data-{k}="{_esc(p[k])}"'
            body.append(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="4" fill="#C81E1E" stroke="#fff" stroke-width="1" class="dfig-pt" {attrs}/>')

    payload = build_payload("line", curves=curves, points=marker_points, axes=axes, provenance=provenance,
                           extra=extra, caption=caption, smiles=smiles, structure=structure)
    svg = (
        f'<svg xmlns="{SVG_NS}" width="{width}" height="{height}" viewBox="0 0 {width} {height}">\n'
        f'<rect width="100%" height="100%" fill="#ffffff"/>\n'
        f'{_metadata_block(payload)}'
        f'<g>\n' + "\n".join(body) + '\n</g>\n'
        f'</svg>\n'
    )
    return svg


# ----------------- 分子 / 结构示意 -----------------

def _pdb_block(name, atoms3d):
    """从 3D 原子坐标生成 PDB 文本（HETATM 记录）。atoms3d: [(el,x,y,z), ...]"""
    lines = ["REMARK   dFIG embedded molecular structure",
             f"COMPND  {name}",
             "AUTHOR  dfig.generator",
             "MODEL        1"]
    for i, (el, x, y, z) in enumerate(atoms3d, 1):
        elc = el[0] if len(el) > 1 else el
        lines.append(f"HETATM{i:5d} {el:>3s} MOL  A   1    {x:8.3f}{y:8.3f}{z:8.3f}  1.00  0.00          {elc:>2s}")
    lines += ["ENDMDL", "END"]
    return "\n".join(lines)


def _poscar_block(name, atoms3d, lat_a=3.20):
    """从 3D 原子坐标生成简化 POSCAR/VASP 文本（仅示意，Direct 坐标）。"""
    elems = {}
    for el, *_ in atoms3d:
        elems[el] = elems.get(el, 0) + 1
    lines = [f"{name} (synthetic slab)",
             "1.00000000000000",
             f" {lat_a:.4f}   0.00000000000000   0.00000000000000",
             " 0.00000000000000   {:.4f}   0.00000000000000".format(lat_a),
             " 0.00000000000000   0.00000000000000  12.00000000000000",
             "  ".join(elems.keys()),
             "  ".join(str(v) for v in elems.values()),
             "Direct",
             "  Selective Dynamics"]
    for el, x, y, z in atoms3d:
        lines.append(f"  {x:.5f}  {y:.5f}  {z:.5f}   T   T   T")
    return "\n".join(lines)


def molecule_svg(atoms, bonds, smiles, structure, caption, title=None,
                 width=900, height=620):
    """
    atoms:  [(el, sx, sy, x3, y3, z3), ...]  sx,sy 为 SVG 坐标；x3,y3,z3 为隐藏的 3D 坐标
    bonds:  [(i, j, order), ...]  order=1/2/3（双键/三键额外画平行线）
    structure: {"format": "pdb"/"vasp", "content": "..."}（隐藏的结构文件）
    """
    body = []
    if title:
        body.append(f'<text x="{width/2:.1f}" y="28" text-anchor="middle" font-size="16" fill="#111">{_esc(title)}</text>')

    # 先画键（在原子下方）
    for entry in bonds:
        i, j = entry[0], entry[1]
        order = entry[2] if len(entry) > 2 else 1
        ax, ay = atoms[i][1], atoms[i][2]
        bx, by = atoms[j][1], atoms[j][2]
        body.append(f'<line x1="{ax:.1f}" y1="{ay:.1f}" x2="{bx:.1f}" y2="{by:.1f}" stroke="#555" stroke-width="2.2"/>')
        if order == 2:  # 双键：偏移平行线
            dx, dy = bx - ax, by - ay
            nx, ny = -dy, dx
            L = math.hypot(nx, ny) or 1.0
            ox, oy = nx / L * 3.5, ny / L * 3.5
            body.append(f'<line x1="{ax+ox:.1f}" y1="{ay+oy:.1f}" x2="{bx+ox:.1f}" y2="{by+oy:.1f}" stroke="#555" stroke-width="2.2"/>')
            body.append(f'<line x1="{ax-ox:.1f}" y1="{ay-oy:.1f}" x2="{bx-ox:.1f}" y2="{by-oy:.1f}" stroke="#555" stroke-width="2.2"/>')
        elif order == 3:  # 三键
            dx, dy = bx - ax, by - ay
            nx, ny = -dy, dx
            L = math.hypot(nx, ny) or 1.0
            ox, oy = nx / L * 4.0, ny / L * 4.0
            for s in (-1, 0, 1):
                body.append(f'<line x1="{ax+ox*s:.1f}" y1="{ay+oy*s:.1f}" x2="{bx+ox*s:.1f}" y2="{by+oy*s:.1f}" stroke="#555" stroke-width="2.0"/>')

    # 原子
    for el, sx, sy, *_ in atoms:
        color = ELEMENT_COLOR.get(el, "#444444")
        stroke = "#222" if el == "H" else "none"
        body.append(f'<circle cx="{sx:.1f}" cy="{sy:.1f}" r="14" fill="{color}" stroke="{stroke}" stroke-width="1.2" class="dfig-atom" data-el="{el}"/>')
        txt = "C" if el == "C" else el
        body.append(f'<text x="{sx:.1f}" y="{sy+5:.1f}" text-anchor="middle" font-size="13" fill="#fff" font-family="sans-serif">{txt}</text>')

    payload = build_payload("molecule", points=[{"element": a[0], "x": a[3], "y": a[4], "z": a[5]} for a in atoms],
                            axes={"x": {"label": "x (Å)", "min": 0, "max": 900}, "y": {"label": "y (Å)", "min": 0, "max": 620}},
                            provenance={"domain": "molecular chemistry"},
                            caption=caption, smiles=smiles, structure=structure)
    payload["eval_points"] = [{"x": round(float(a[1]), 1), "y": round(float(a[2]), 1)} for a in atoms]

    svg = (
        f'<svg xmlns="{SVG_NS}" width="{width}" height="{height}" viewBox="0 0 {width} {height}">\n'
        f'<rect width="100%" height="100%" fill="#ffffff"/>\n'
        f'{_metadata_block(payload)}'
        f'<g>\n' + "\n".join(body) + '\n</g>\n'
        f'</svg>\n'
    )
    return svg, payload, len(atoms), True


def slab_svg(atoms3d, cell_label, structure, caption, title=None, width=900, height=620):
    """
    3D 晶体/表面 slab 的「俯视投影」示意图。
    atoms3d: [(el, x3, y3, z3), ...]，投影取 (x3,y3) 作为 SVG 平面坐标（归一化到画布）。
    structure: 隐藏的 CIF/VASP/POSCAR 源结构。
    """
    xs = [a[1] for a in atoms3d]; ys = [a[2] for a in atoms3d]
    minx, maxx = min(xs), max(xs); miny, maxy = min(ys), max(ys)
    W, H = width, height
    pad = 120
    def px(v):
        return pad + (v - minx) / (maxx - minx or 1) * (W - 2 * pad)
    def py(v):
        return pad + (v - miny) / (maxy - miny or 1) * (H - 2 * pad)

    body = []
    if title:
        body.append(f'<text x="{width/2:.1f}" y="28" text-anchor="middle" font-size="16" fill="#111">{_esc(title)}</text>')
    # 按 z 排序，远的先画
    for el, x3, y3, z3 in sorted(atoms3d, key=lambda a: a[3]):
        cx, cy = px(x3), py(y3)
        r = 12 + (z3 - min(a[3] for a in atoms3d)) / ((max(a[3] for a in atoms3d) - min(a[3] for a in atoms3d)) or 1) * 6
        color = ELEMENT_COLOR.get(el, "#444444")
        body.append(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{r:.1f}" fill="{color}" stroke="#222" stroke-width="1" class="dfig-atom" data-el="{el}"/>')
        body.append(f'<text x="{cx:.1f}" y="{cy+4:.1f}" text-anchor="middle" font-size="10" fill="#fff">{el[:1]}</text>')

    payload = build_payload("slab", points=[{"element":  a[0], "x": a[1], "y": a[2], "z": a[3]} for a in atoms3d],
                            axes={"x": {"label": "a (Å)", "min": 0, "max": 900}, "y": {"label": "b (Å)", "min": 0, "max": 620}},
                            provenance={"domain": "catalysis surface"},
                            caption=caption, structure=structure)
    payload["eval_points"] = [{"x": round(px(a[1]), 1), "y": round(py(a[2]), 1)} for a in atoms3d]
    svg = (
        f'<svg xmlns="{SVG_NS}" width="{width}" height="{height}" viewBox="0 0 {width} {height}">\n'
        f'<rect width="100%" height="100%" fill="#ffffff"/>\n'
        f'{_metadata_block(payload)}'
        f'<g>\n' + "\n".join(body) + '\n</g>\n'
        f'</svg>\n'
    )
    return svg, payload, len(atoms3d), True


def save_svg(svg_text, out_path):
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(svg_text)


def decode_svg(svg_text):
    """从 SVG 文本提取 <metadata> 中的 JSON（Python 侧校验用）。"""
    import re
    m = re.search(r"<metadata>(.*?)</metadata>", svg_text, re.S)
    if not m:
        return None
    inner = m.group(1)
    cdata = re.search(r"<!\[CDATA\[(.*?)\]\]>", inner, re.S)
    js = cdata.group(1) if cdata else re.sub(r"<[^>]+>", "", inner)
    return json.loads(js)


# ---------- 化学/材料领域演示 ----------

def _demo_files(out_dir="."):
    # 1) 火山图（催化活性 vs 吸附能描述符），含理论火山曲线
    volcano_pts = [
        {"x": -1.95, "y": -2.1, "material": "NiO",        "logTOF": -2.1, "role": "low-activity"},
        {"x": -1.55, "y":  0.3, "material": "TiO2",       "logTOF": 0.3,  "role": "near-optimal"},
        {"x": -1.20, "y":  0.9, "material": "ZnO",        "logTOF": 0.9,  "role": "optimal"},
        {"x": -0.85, "y":  0.1, "material": "ZnO-strain", "logTOF": 0.1,  "role": "over-bound"},
        {"x": -0.55, "y": -1.6, "material": "Cu",         "logTOF": -1.6, "role": "over-bound"},
    ]
    xs = [round(-2.0 + 0.05 * i, 2) for i in range(41)]
    curve = [{"x": x, "y": -(x + 1.2) ** 2 + 1.0} for x in xs]
    sv1 = scatter_svg(volcano_pts, dot_colors=["#C81E1E", "#0A7D4B", "#1F6FEB", "#B8860B", "#6B3FA0"],
                      x_range=[-2.1, -0.4], y_range=[-2.5, 1.2],
                      x_label="O* adsorption energy ΔG_O* (eV)",
                      y_label="log TOF (s⁻¹)", title="Volcano plot: methane activation activity",
                      axes={"x": {"label": "ΔG_O* (eV)", "unit": "eV"}, "y": {"label": "log TOF", "unit": "s⁻¹"}},
                      provenance={"domain": "heterogeneous catalysis", "method": "DFT/PBE", "note": "synthetic demo"},
                      caption="甲烷活化活性火山图：以 O* 吸附能 ΔG_O* 为描述符，抛物线为理论最优上限；数据点标注材料与实测 log TOF。")
    curve_pts = " ".join(f"{ (70 + (x+2.1)/1.7*(900-100)):.1f},{ (600-50 - (y+2.5)/3.7*(600-90)):.1f}" for x, y in zip(xs, [c['y'] for c in curve]))
    sv1 = sv1.replace("</g>\n</svg>", f'<polyline points="{curve_pts}" fill="none" stroke="#888" stroke-width="1.4" stroke-dasharray="6 4"/></g>\n</svg>')

    # 2) d 带中心 vs CH4 吸附能（应变工程）
    dband = [
        {"x": -2.10, "y": 0.42, "material": "NiO",           "strain": "0%",  "selectivity": 0.71},
        {"x": -1.85, "y": 0.55, "material": "NiO+2%",        "strain": "+2%", "selectivity": 0.83},
        {"x": -1.60, "y": 0.61, "material": "TiO2",          "strain": "0%",  "selectivity": 0.65},
        {"x": -1.35, "y": 0.73, "material": "ZnO",           "strain": "0%",  "selectivity": 0.58},
        {"x": -1.05, "y": 0.88, "material": "ZnO-3%",        "strain": "-3%", "selectivity": 0.49},
    ]
    sv2 = scatter_svg(dband, dot_colors=["#C81E1E", "#B8860B", "#0A7D4B", "#1F6FEB", "#6B3FA0"],
                      x_range=[-2.2, -1.0], y_range=[0.3, 0.95],
                      x_label="d-band center ε_d (eV)", y_label="CH4 adsorption energy (eV)",
                      title="Strain engineering: ε_d vs E_ads (methane coupling)",
                      axes={"x": {"label": "ε_d", "unit": "eV"}, "y": {"label": "E_ads", "unit": "eV"}},
                      provenance={"project": "strain_mc", "method": "CP2K/DFT", "note": "synthetic demo"},
                      caption="应变工程下 d 带中心与 CH4 吸附能的关系：横轴为催化剂 ε_d，纵轴为吸附能，标注应变条件与选择性。")

    # 3) XRD 谱线（2θ vs 强度），标注峰位 hkl
    tth = [round(10 + i * 0.5, 1) for i in range(160)]
    peaks = [(31.8, "100", "NiO"), (36.2, "111", "TiO2"), (59.5, "220", "NiO")]
    def intensity(t):
        v = 0.0
        for c, hkl, ph in peaks:
            v += 80 * math.exp(-((t - c) ** 2) / 0.6)
        v += 6 * (math.sin(t / 3.0) ** 2 + 0.2)
        return round(min(v, 100), 1)
    xrd = [{"x": t, "y": intensity(t)} for t in tth]
    peak_pts = [{"x": c, "y": 100, "hkl": hkl, "phase": ph} for c, hkl, ph in peaks]
    sv3 = line_svg([{"x": tth, "y": [p["y"] for p in xrd], "color": "#1F6FEB"}],
                   marker_points=peak_pts, x_range=[10, 90],  y_range=[0, 105],
                   x_label="2θ (degree)", y_label="Intensity (a.u.)",
                   title="XRD pattern with indexed peaks",
                   axes={"x": {"label": "2θ", "unit": "deg"}, "y": {"label": "Intensity", "unit": "a.u."}},
                   provenance={"technique": "XRD", "note": "synthetic demo"},
                   caption="XRD 衍射图谱：横轴为衍射角 2θ，纵轴为相对强度，红色圆点为已标定的晶面峰位（含 hkl 与物相）。")

    files = {
        "demo_volcano.svg": sv1,
        "demo_dband.svg": sv2,
        "demo_xrd.svg": sv3,
    }
    for name, txt in files.items():
        save_svg(txt, f"{out_dir}/{name}")
    return files


if __name__ == "__main__":
    import os, sys
    out = sys.argv[1] if len(sys.argv) > 1 else "."
    fs = _demo_files(out)
    for name in fs:
        p = decode_svg(open(f"{out}/{name}", encoding="utf-8").read())
        print(name, "-> payload OK, caption:", bool(p.get("caption")))
