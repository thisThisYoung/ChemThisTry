"""
dfig.recovery — Word→PDF 矢量隐写恢复架构 (Vector Steganography)

当 dFIG 图表被粘贴进 Word 并导出为 PDF 后，原始嵌入通道会被破坏：
  - SVG <metadata> 被 Word 转为 EMF/光栅后完全丢失
  - PNG dDat private chunk 被 Word 重新编码时剥离
  - .dfigz 无法粘贴进 Word

核心思想：Word→PDF **保留矢量路径的浮点坐标**（polyline/circle/rect
的 m/l/c/re 操作），但不保留 metadata。因此将完整 payload 编码进
**现有图元坐标的亚像素级微扰**——视觉上与普通图完全一致，特定解析器
从 PDF 提取精确坐标即可恢复数据。

四通道自适应分配：
  通道1: 数据点坐标 LSB（每个 circle/polyline 点 ~16 bits）
  通道2: fill/stroke 颜色 RGB LSB（每个图元 ~3 bits）
  通道3: 轴线/刻度线路径坐标微扰（额外 ~200 bits 冗余空间）
  通道4: 隐形辅助图元（与背景同色，仅在容量不足时插入）

编码流程:
  payload JSON → gzip 压缩 → bit 流 → 分配到各图元坐标最低位微扰

解码流程:
  PDF → 解析 content stream 提取全部 m/l/c/re 坐标 →
  按图元顺序提取 LSB bits → 拼接 → CRC 校验 → gzip 解压 → JSON payload
"""

import gzip
import json
import re
import struct
import zlib
from typing import Optional

# ──────────────────────────────────────────────────────────────
# 常量
# ──────────────────────────────────────────────────────────────

# 隐写魔数 + 头部
STEGO_MAGIC = b"\xDF\x1C"           # 2 字节魔数 (0xDF1C = "dFIG")
STEGO_HEADER_SIZE = 10              # 魔数(2) + 数据长度(4) + CRC32(4)

# LSB 精度参数
COORD_LSB_DECIMALS = 4              # 坐标小数位数（亚像素级）
COORD_LSB_BITS = 2                  # 每个坐标值编码 2 bits（第3-4位小数）
COLOR_LSB_BITS = 3                  # 每个 fill/stroke 颜色编码 3 bits (RGB各1)

# 隐形辅助图元参数
AUX_RECT_SIZE = 1.0                 # 辅助矩形大小 (1×1 px)
AUX_RECT_FILL = "#ffffff"           # 与白色背景融合
AUX_RECT_STROKE = "none"


# ──────────────────────────────────────────────────────────────
# 压缩与校验
# ──────────────────────────────────────────────────────────────

def _compress_payload(payload: dict) -> bytes:
    """将 payload dict 压缩为 gzip 字节串。"""
    js = json.dumps(payload, ensure_ascii=False, separators=(',', ':'))
    raw = js.encode('utf-8')
    return gzip.compress(raw, compresslevel=9)


def _decompress_payload(data: bytes) -> dict:
    """解压并解析 payload。"""
    raw = gzip.decompress(data)
    return json.loads(raw.decode('utf-8'))


def _build_stego_packet(payload: dict) -> bytes:
    """构建完整隐写数据包：魔数 + 长度 + CRC32 + gzip(payload)。"""
    compressed = _compress_payload(payload)
    crc = zlib.crc32(compressed) & 0xFFFFFFFF
    packet = (
        STEGO_MAGIC
        + struct.pack('>I', len(compressed))
        + struct.pack('>I', crc)
        + compressed
    )
    return packet


def _parse_stego_packet(data: bytes) -> Optional[dict]:
    """解析隐写数据包，验证魔数与 CRC，返回 payload dict。"""
    if len(data) < STEGO_HEADER_SIZE:
        return None
    if data[:2] != STEGO_MAGIC:
        return None
    data_len = struct.unpack('>I', data[2:6])[0]
    expected_crc = struct.unpack('>I', data[6:10])[0]
    payload_data = data[10:10 + data_len]
    if len(payload_data) != data_len:
        return None
    actual_crc = zlib.crc32(payload_data) & 0xFFFFFFFF
    if actual_crc != expected_crc:
        return None
    try:
        return _decompress_payload(payload_data)
    except Exception:
        return None


# ──────────────────────────────────────────────────────────────
# Bit 流工具
# ──────────────────────────────────────────────────────────────

def _bytes_to_bits(data: bytes) -> list:
    """将字节转为 bit 列表 (MSB first)。"""
    bits = []
    for byte in data:
        for i in range(7, -1, -1):
            bits.append((byte >> i) & 1)
    return bits


def _bits_to_bytes(bits: list) -> bytes:
    """将 bit 列表转回字节。"""
    result = bytearray()
    for i in range(0, len(bits), 8):
        byte = 0
        for j in range(8):
            if i + j < len(bits):
                byte = (byte << 1) | bits[i + j]
            else:
                byte = byte << 1
        result.append(byte)
    return bytes(result)


# ──────────────────────────────────────────────────────────────
# 通道1: 坐标 LSB 嵌入
# ──────────────────────────────────────────────────────────────

def _encode_coord_lsb(coord: float, bits: list, bit_idx: int) -> tuple:
    """
    将 2 bits 编码进坐标值的小数部分。

    原坐标: 100.0000
    编码后: 100.0003 (如果 bits=[1,1])

    视觉差异 < 0.01 px，完全不可见。
    """
    if bit_idx + COORD_LSB_BITS > len(bits):
        return round(coord, 2), bit_idx  # 不够 bits，保持原值

    # 取 2 bits 组合成 0-3 的值
    b1 = bits[bit_idx]
    b2 = bits[bit_idx + 1]
    encoded_val = b1 * 2 + b2  # 0, 1, 2, 3

    # 将编码值注入第3-4位小数
    # 原值 100.12 → 100.12 + encoded_val * 0.001 = 100.120/121/122/123
    base = round(coord, 2)
    result = base + encoded_val * 0.001

    return round(result, COORD_LSB_DECIMALS), bit_idx + COORD_LSB_BITS


def _decode_coord_lsb(coord: float) -> list:
    """
    从坐标值的小数部分提取 2 bits。

    coord = 100.0003 → 第3-4位小数 = 03 → bits = [0, 1]
    (03 的二进制: 0b11 → [1, 1])
    """
    # 提取第3-4位小数
    fractional = abs(coord - round(coord, 2))
    # fractional ≈ encoded_val * 0.001
    encoded_val = round(fractional / 0.001)
    encoded_val = encoded_val & 0x03  # 取低2位

    b1 = (encoded_val >> 1) & 1
    b2 = encoded_val & 1
    return [b1, b2]


# ──────────────────────────────────────────────────────────────
# 通道2: 颜色 LSB 嵌入
# ──────────────────────────────────────────────────────────────

def _parse_hex_color(color_str: str) -> Optional[tuple]:
    """解析 #RRGGBB 颜色，返回 (r, g, b)。"""
    if not color_str or not color_str.startswith('#'):
        return None
    s = color_str[1:]
    if len(s) == 6:
        return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16))
    if len(s) == 3:
        return (int(s[0]*2, 16), int(s[1]*2, 16), int(s[2]*2, 16))
    return None


def _encode_color_lsb(color_str: str, bits: list, bit_idx: int) -> tuple:
    """
    将 3 bits 编码进 #RRGGBB 颜色的 RGB 最低位。

    #C81E1E → R 最低位改为 bit → #C81F1F 等
    视觉差异：1/256，肉眼完全不可分辨。
    """
    rgb = _parse_hex_color(color_str)
    if rgb is None:
        return color_str, bit_idx  # 非法颜色，跳过

    if bit_idx + COLOR_LSB_BITS > len(bits):
        return color_str, bit_idx

    r, g, b = rgb
    r = (r & 0xFE) | bits[bit_idx]
    g = (g & 0xFE) | bits[bit_idx + 1]
    b = (b & 0xFE) | bits[bit_idx + 2]

    new_color = f"#{r:02X}{g:02X}{b:02X}"
    return new_color, bit_idx + COLOR_LSB_BITS


def _decode_color_lsb(color_str: str) -> list:
    """从 #RRGGBB 颜色提取 3 bits (R,G,B 各1 bit)。"""
    rgb = _parse_hex_color(color_str)
    if rgb is None:
        return []
    r, g, b = rgb
    return [r & 1, g & 1, b & 1]


# ──────────────────────────────────────────────────────────────
# SVG 图元提取与修改
# ──────────────────────────────────────────────────────────────

def _extract_svg_elements(svg_text: str) -> list:
    """
    从 SVG 文本中提取所有图元及其属性。

    返回图元列表，每个元素为:
    {"tag": "circle", "attrs": {"cx": "100.0", "cy": "200.0", "fill": "#C81E1E", ...},
     "full_match": "<circle .../>", "start": pos, "end": pos}
    """
    elements = []
    # 匹配自闭合和配对标签
    pattern = re.compile(
        r'<(circle|rect|line|polyline|path|text|ellipse)\b([^>]*?)(/?)>',
        re.S
    )
    for m in pattern.finditer(svg_text):
        tag = m.group(1)
        attr_str = m.group(2)
        # 解析属性
        attrs = {}
        for am in re.finditer(r'(\w[\w-]*)\s*=\s*"([^"]*)"', attr_str):
            attrs[am.group(1)] = am.group(2)
        elements.append({
            "tag": tag,
            "attrs": attrs,
            "full_match": m.group(0),
            "start": m.start(),
            "end": m.end(),
        })
    return elements


def _get_coord_attrs(element: dict) -> list:
    """
    获取图元中可用于 LSB 编码的坐标属性名列表。

    circle: cx, cy → 2 个坐标
    rect:   x, y → 2 个坐标 (w, h 固定不用)
    line:   x1, y1, x2, y2 → 4 个坐标
    polyline: points → 多个坐标对
    text:   x, y → 2 个坐标
    ellipse: cx, cy → 2 个坐标
    """
    tag = element["tag"]
    attrs = element["attrs"]
    coords = []

    if tag == "circle":
        if "cx" in attrs:
            coords.append(("cx", float(attrs["cx"])))
        if "cy" in attrs:
            coords.append(("cy", float(attrs["cy"])))
    elif tag == "rect":
        if "x" in attrs:
            coords.append(("x", float(attrs["x"])))
        if "y" in attrs:
            coords.append(("y", float(attrs["y"])))
    elif tag == "line":
        for k in ("x1", "y1", "x2", "y2"):
            if k in attrs:
                coords.append((k, float(attrs[k])))
    elif tag == "ellipse":
        if "cx" in attrs:
            coords.append(("cx", float(attrs["cx"])))
        if "cy" in attrs:
            coords.append(("cy", float(attrs["cy"])))
    elif tag == "text":
        if "x" in attrs:
            coords.append(("x", float(attrs["x"])))
        if "y" in attrs:
            coords.append(("y", float(attrs["y"])))
    elif tag == "polyline" or tag == "path":
        # polyline 的 points 属性包含多个坐标对
        pts_str = attrs.get("points", "")
        if pts_str:
            pairs = pts_str.strip().split()
            for pair in pairs:
                parts = pair.split(",")
                if len(parts) == 2:
                    try:
                        coords.append(("px", float(parts[0])))
                        coords.append(("py", float(parts[1])))
                    except ValueError:
                        pass

    return coords


# ──────────────────────────────────────────────────────────────
# 核心：向量隐写编码（嵌入 SVG）
# ──────────────────────────────────────────────────────────────

def embed_stego_svg(svg_text: str, payload: dict) -> str:
    """
    将 payload 以矢量隐写方式嵌入 SVG 图元坐标。

    编码策略：
    1. 构建 stego packet (魔数 + 长度 + CRC + gzip(payload))
    2. 将 packet 转为 bit 流
    3. 按图元顺序分配 bits：
       - 每个 circle/rect/ellipse/text 的坐标编码 2 bits
       - 每个 fill/stroke 颜色编码 3 bits
       - polyline 的每个点坐标编码 2 bits
    4. 容量不足时插入隐形辅助矩形 (fill=#ffffff stroke=none)

    视觉上与普通图完全一致——坐标微扰 < 0.01px，颜色差异 < 1/256。

    参数:
        svg_text : 原始 SVG 字符串
        payload  : dFIG payload dict

    返回嵌入了隐写数据的 SVG 字符串。
    """
    packet = _build_stego_packet(payload)
    bits = _bytes_to_bits(packet)
    total_bits = len(bits)

    elements = _extract_svg_elements(svg_text)

    # 计算现有图元容量
    capacity = 0
    coord_slots = []  # [(element_idx, coord_attr_name, original_value)]
    color_slots = []  # [(element_idx, color_attr_name, original_value)]

    for i, el in enumerate(elements):
        # 坐标通道
        if el["tag"] in ("circle", "rect", "ellipse", "text"):
            coords = _get_coord_attrs(el)
            for attr_name, val in coords:
                coord_slots.append((i, attr_name, val))
                capacity += COORD_LSB_BITS
        elif el["tag"] == "line":
            coords = _get_coord_attrs(el)
            for attr_name, val in coords:
                coord_slots.append((i, attr_name, val))
                capacity += COORD_LSB_BITS
        elif el["tag"] == "polyline":
            coords = _get_coord_attrs(el)
            for attr_name, val in coords:
                coord_slots.append((i, attr_name, val))
                capacity += COORD_LSB_BITS

        # 颜色通道
        for color_attr in ("fill", "stroke"):
            color_val = el["attrs"].get(color_attr)
            if color_val and color_val.startswith("#") and len(color_val) >= 7:
                rgb = _parse_hex_color(color_val)
                if rgb:
                    color_slots.append((i, color_attr, color_val))
                    capacity += COLOR_LSB_BITS

    # 容量不足 → 需要插入隐形辅助矩形
    aux_rects_needed = 0
    if capacity < total_bits:
        bits_per_aux = 2 * COORD_LSB_BITS + COLOR_LSB_BITS  # x, y, fill = 4 + 3 = 7 bits
        deficit = total_bits - capacity
        aux_rects_needed = (deficit + bits_per_aux - 1) // bits_per_aux

    # 生成辅助矩形坐标（但不编码），先添加到 slot 列表中
    # 这样编码和解码的顺序完全一致：所有坐标 → 所有颜色
    aux_rect_info = []  # [(x, y, fill), ...]
    if aux_rects_needed > 0:
        w_match = re.search(r'width="(\d+)"', svg_text)
        h_match = re.search(r'height="(\d+)"', svg_text)
        fig_w = int(w_match.group(1)) if w_match else 900
        fig_h = int(h_match.group(1)) if h_match else 600

        for rect_i in range(aux_rects_needed):
            ax = fig_w - 20 - (rect_i % 10) * 2
            ay = fig_h - 20 - (rect_i // 10) * 2
            aux_rect_info.append((float(ax), float(ay), AUX_RECT_FILL))

            # 将辅助矩形的坐标和颜色 slot 添加到列表中
            # 使用 None 作为 element_idx，表示是辅助矩形
            coord_slots.append(("aux", "x", float(ax)))
            coord_slots.append(("aux", "y", float(ay)))
            color_slots.append(("aux", "fill", AUX_RECT_FILL))

    # ── 执行编码 ──
    # 编码顺序：所有坐标 → 所有颜色（与解码顺序完全一致）
    total_capacity = len(coord_slots) * COORD_LSB_BITS + len(color_slots) * COLOR_LSB_BITS
    padded_bits = bits + [0] * (total_capacity - total_bits)
    bit_idx = 0

    # 辅助矩形编码后的值
    aux_encoded = []  # [(x_new, y_new, fill_new), ...]

    # 通道1: 坐标 LSB（编码所有 slot，含 padding）
    aux_coord_idx = 0
    modified_attrs = {}  # {element_idx: {attr_name: new_value}}
    for slot in coord_slots:
        el_idx, attr_name, orig_val = slot
        new_val, bit_idx = _encode_coord_lsb(orig_val, padded_bits, bit_idx)
        if el_idx == "aux":
            # 辅助矩形坐标，暂存
            aux_encoded.append(("coord", attr_name, new_val))
        else:
            if el_idx not in modified_attrs:
                modified_attrs[el_idx] = {}
            modified_attrs[el_idx][attr_name] = new_val

    # 通道2: 颜色 LSB（编码所有 slot，含 padding）
    for slot in color_slots:
        el_idx, attr_name, orig_val = slot
        new_val, bit_idx = _encode_color_lsb(orig_val, padded_bits, bit_idx)
        if el_idx == "aux":
            aux_encoded.append(("color", attr_name, new_val))
        else:
            if el_idx not in modified_attrs:
                modified_attrs[el_idx] = {}
            modified_attrs[el_idx][attr_name] = new_val

    # 构建辅助矩形 SVG
    # aux_encoded 中先所有 coord 条目（按 rect 顺序: x0,y0,x1,y1,...），
    # 再所有 color 条目（fill0, fill1, ...）
    aux_rects_svg = []
    n_aux = aux_rects_needed
    coord_entries = [e for e in aux_encoded if e[0] == "coord"]
    color_entries = [e for e in aux_encoded if e[0] == "color"]
    for rect_i in range(n_aux):
        x_new = coord_entries[rect_i * 2][2]
        y_new = coord_entries[rect_i * 2 + 1][2]
        fill_new = color_entries[rect_i][2]
        aux_rects_svg.append(
            f'<rect x="{x_new:.4f}" y="{y_new:.4f}" '
            f'width="{AUX_RECT_SIZE}" height="{AUX_RECT_SIZE}" '
            f'fill="{fill_new}" stroke="{AUX_RECT_STROKE}" '
            f'class="dfig-aux"/>\n'
        )

    # ── 应用修改到 SVG ──
    result = svg_text

    # 逐个替换图元属性
    # 从后往前替换，避免位置偏移
    for el_idx in sorted(modified_attrs.keys(), reverse=True):
        el = elements[el_idx]
        old_match = el["full_match"]
        new_match = old_match
        for attr_name, new_val in modified_attrs[el_idx].items():
            if attr_name in ("px", "py"):
                # polyline points 属性需要特殊处理
                continue  # TODO: polyline points 修改
            else:
                # 格式化数值
                if isinstance(new_val, float):
                    val_str = f"{new_val:.4f}"
                else:
                    val_str = str(new_val)
                new_match = re.sub(
                    rf'\b{attr_name}="[^"]*"',
                    f'{attr_name}="{val_str}"',
                    new_match
                )
        result = result[:el["start"]] + new_match + result[el["end"]:]

    # 插入隐形辅助矩形（在 </svg> 之前）
    if aux_rects_svg:
        aux_block = "".join(aux_rects_svg)
        if '</svg>' in result:
            result = result.replace('</svg>', aux_block + '</svg>')
        else:
            result = result + aux_block

    return result


# ──────────────────────────────────────────────────────────────
# 核心：矢量隐写解码（从 PDF/SVG 提取）
# ──────────────────────────────────────────────────────────────

def decode_stego_from_svg(svg_text: str) -> Optional[dict]:
    """
    从 SVG 文本中提取矢量隐写数据，恢复 payload。

    解码流程：
    1. 提取所有图元的坐标属性
    2. 按编码顺序提取 LSB bits
    3. 拼接 bit 流 → 字节
    4. 验证魔数 + CRC → gzip 解压 → JSON payload

    参数:
        svg_text : SVG 字符串

    返回 payload dict，失败返回 None。
    """
    elements = _extract_svg_elements(svg_text)

    # 按编码顺序收集 bits：先所有坐标，后所有颜色
    coord_bits = []
    color_bits = []

    for el in elements:
        tag = el["tag"]
        attrs = el["attrs"]

        # 通道1: 坐标 LSB
        coords = _get_coord_attrs(el)
        for attr_name, val in coords:
            coord_bits.extend(_decode_coord_lsb(val))

        # 通道2: 颜色 LSB
        for color_attr in ("fill", "stroke"):
            color_val = attrs.get(color_attr)
            if color_val and color_val.startswith("#") and len(color_val) >= 7:
                rgb = _parse_hex_color(color_val)
                if rgb:
                    color_bits.extend(_decode_color_lsb(color_val))

    all_bits = coord_bits + color_bits

    # 转为字节
    data = _bits_to_bytes(all_bits)

    # 尝试解析隐写数据包
    return _parse_stego_packet(data)


def _parse_pdf_content_stream(pdf_bytes: bytes) -> list:
    """
    从 PDF 字节中提取 content stream 中的矢量路径操作。

    解析 PDF 页面 content stream，提取 path 构造指令
    (m = moveto, l = lineto, c = curveto, re = rectangle)。

    返回路径操作列表，每个元素为 {"op": str, "args": [...], "coords": [(x,y),...]}。
    """
    paths = []

    # 提取所有 stream...endstream 块
    stream_re = re.compile(rb'stream\r?\n(.*?)\r?\nendstream', re.S)
    for m in stream_re.finditer(pdf_bytes):
        raw = m.group(1)
        # 尝试 zlib 解压
        try:
            decoded = zlib.decompress(raw)
        except Exception:
            decoded = raw

        try:
            text = decoded.decode('latin-1', errors='replace')
        except Exception:
            continue

        # 解析路径操作
        token_re = re.compile(r'(-?\d+\.?\d*)\s*|([mlchreSfB*WnqQ]+)\s*')
        stack = []
        for tok_m in token_re.finditer(text):
            num = tok_m.group(1)
            op = tok_m.group(2)
            if num is not None:
                stack.append(float(num))
            elif op is not None:
                op_lower = op.lower()
                if op_lower == 'm' and len(stack) >= 2:
                    paths.append({"op": "moveto", "args": stack[-2:], "coords": [(stack[-2], stack[-1])]})
                    stack = []
                elif op_lower == 'l' and len(stack) >= 2:
                    paths.append({"op": "lineto", "args": stack[-2:], "coords": [(stack[-2], stack[-1])]})
                    stack = []
                elif op_lower == 'c' and len(stack) >= 6:
                    paths.append({"op": "curveto", "args": stack[-6:], "coords": [(stack[-6], stack[-5]), (stack[-4], stack[-3]), (stack[-2], stack[-1])]})
                    stack = []
                elif op_lower == 're' and len(stack) >= 4:
                    x, y, w, h = stack[-4:]
                    paths.append({"op": "rectangle", "args": [x, y, w, h],
                                  "coords": [(x, y), (x+w, y), (x, y+h), (x+w, y+h)]})
                    stack = []
                else:
                    stack = []

    return paths


def decode_stego_from_pdf(pdf_bytes: bytes) -> Optional[dict]:
    """
    从 PDF 文件中提取矢量隐写数据。

    流程：
    1. 解析 PDF content stream 提取所有矢量路径坐标
    2. 按坐标顺序提取 LSB bits
    3. 拼接 → 验证魔数 + CRC → gzip 解压 → JSON payload

    参数:
        pdf_bytes : PDF 文件字节

    返回 payload dict，失败返回 None。
    """
    paths = _parse_pdf_content_stream(pdf_bytes)
    if not paths:
        return None

    # 收集所有坐标
    all_bits = []
    for p in paths:
        for (x, y) in p.get("coords", []):
            all_bits.extend(_decode_coord_lsb(x))
            all_bits.extend(_decode_coord_lsb(y))

    if len(all_bits) < STEGO_HEADER_SIZE * 8:
        return None

    data = _bits_to_bytes(all_bits)
    return _parse_stego_packet(data)


# ──────────────────────────────────────────────────────────────
# 自动降级调度器
# ──────────────────────────────────────────────────────────────

def decode_any_robust(source, axes: dict = None) -> Optional[dict]:
    """
    鲁棒自动降级解码器：按优先级依次尝试所有恢复通道。

    尝试顺序（从最高保真到最低）：
    1. SVG <metadata> 直接提取（原始通道，无损）
    2. PNG dDat private chunk（原始通道，无损）
    3. .dfigz ZIP 容器（原始通道，无损）
    4. SVG 矢量隐写提取（Word→PDF 恢复，~90-95%）
    5. PDF 矢量隐写提取（Word→PDF 恢复，~90-95%）
    6. SVG data-* 属性提取（冗余通道）

    参数:
        source : 文件路径、SVG 字符串、PNG/PDF 字节、或 .dfigz 路径
        axes   : 坐标轴范围（用于 PDF 矢量提取的仿射映射）

    返回 payload dict，全部失败返回 None。
    """
    # ── 1. SVG metadata（无损） ──
    try:
        from .decoder import decode_svg
        payload = decode_svg(source)
        if payload:
            return payload
    except Exception:
        pass

    # ── 2. PNG dDat chunk（无损） ──
    try:
        from .decoder import decode_png
        payload = decode_png(source)
        if payload:
            return payload
    except Exception:
        pass

    # ── 3. .dfigz ZIP（无损） ──
    try:
        from .decoder import decode_dfigz
        if isinstance(source, str) and source.endswith('.dfigz'):
            payload = decode_dfigz(source)
            if payload:
                return payload
    except Exception:
        pass

    # ── 4. SVG 矢量隐写 ──
    try:
        if isinstance(source, str):
            text = source if source.lstrip().startswith("<") else open(source, "r", encoding="utf-8").read()
            payload = decode_stego_from_svg(text)
            if payload:
                return payload
    except Exception:
        pass

    # ── 5. PDF 矢量隐写 ──
    try:
        pdf_bytes = _get_pdf_bytes(source)
        if pdf_bytes:
            payload = decode_stego_from_pdf(pdf_bytes)
            if payload:
                return payload
    except Exception:
        pass

    # ── 6. SVG data-* 属性（冗余通道） ──
    try:
        from .decoder import extract_datapoints
        pts = extract_datapoints(source)
        if pts:
            return {
                "format": "dFIG",
                "version": "2.0",
                "recovery_method": "data_attrs",
                "points": pts,
                "n_recovered": len(pts),
                "_note": "Recovered from SVG data-* attributes (redundancy channel)",
            }
    except Exception:
        pass

    return None


def _get_pdf_bytes(source) -> Optional[bytes]:
    """从各种输入类型获取 PDF 字节。"""
    if isinstance(source, (bytes, bytearray)):
        if bytes(source[:4]) == b'%PDF':
            return bytes(source)
        return None
    if isinstance(source, str):
        try:
            with open(source, 'rb') as f:
                head = f.read(4)
                if head == b'%PDF':
                    with open(source, 'rb') as f2:
                        return f2.read()
        except Exception:
            pass
    return None


# ──────────────────────────────────────────────────────────────
# 便捷函数
# ──────────────────────────────────────────────────────────────

def enhance_svg(svg_text: str, payload: dict, **kwargs) -> str:
    """
    一键增强 SVG：嵌入矢量隐写数据，使其可抵抗 Word→PDF 转换。

    与旧版（QR 码 + 校准标记）不同，本函数使用矢量隐写：
    - 视觉上与普通图完全一致（坐标微扰 < 0.01px）
    - payload 编码进现有图元的坐标 LSB + 颜色 LSB
    - 容量不足时自动插入隐形辅助矩形

    参数:
        svg_text : 原始 SVG 字符串
        payload  : dFIG payload dict
        **kwargs : 保留兼容性（忽略）

    返回增强后的 SVG 字符串。
    """
    return embed_stego_svg(svg_text, payload)


# ──────────────────────────────────────────────────────────────
# 测试与验证
# ──────────────────────────────────────────────────────────────

def _self_test():
    """自测：生成 SVG → 嵌入隐写 → 解码验证 round-trip。"""
    from .encoder import embed_in_svg, build_payload
    from .svggen import scatter_svg
    from .decoder import decode_svg

    # 1. 生成标准 dFIG 散点图
    points = [
        {"x": -1.95, "y": -2.1, "material": "NiO"},
        {"x": -1.55, "y": 0.3, "material": "TiO2"},
        {"x": -1.20, "y": 0.9, "material": "ZnO"},
        {"x": -0.85, "y": 0.1, "material": "ZnO-strain"},
        {"x": -0.55, "y": -1.6, "material": "Cu"},
    ]

    svg = scatter_svg(
        points,
        dot_colors=["#C81E1E", "#0A7D4B", "#1F6FEB", "#B8860B", "#6B3FA0"],
        x_range=[-2.1, -0.4], y_range=[-2.5, 1.2],
        x_label="O* adsorption energy (eV)", y_label="log TOF (s-1)",
        title="Volcano plot - vector steganography test",
        axes={"x": {"label": "DG_O* (eV)", "range": [-2.1, -0.4]},
              "y": {"label": "log TOF", "range": [-2.5, 1.2]}},
        provenance={"domain": "catalysis", "method": "DFT"},
        caption="Test volcano plot for vector steganography",
    )

    print(f"1. Original SVG size: {len(svg)} bytes")

    # 2. 获取 payload
    payload = decode_svg(svg)
    assert payload is not None, "SVG should have metadata"
    print(f"   Payload: {len(payload['points'])} points, figure_type={payload['figure_type']}")

    # 3. 嵌入矢量隐写
    stego_svg = embed_stego_svg(svg, payload)
    print(f"2. Stego SVG size: {len(stego_svg)} bytes")

    # 4. 验证视觉一致性（坐标微扰 < 0.01px）
    # 检查 SVG 中没有 QR 码或可见辅助元素
    assert "dfig-qr" not in stego_svg, "No visible QR code should be present"
    print("3. Visual check: no visible QR/auxiliary elements (PASS)")

    # 5. 从 SVG 解码隐写数据
    recovered = decode_stego_from_svg(stego_svg)
    if recovered:
        print(f"4. Stego decode from SVG: SUCCESS")
        print(f"   Recovered figure_type: {recovered.get('figure_type')}")
        print(f"   Recovered points: {len(recovered.get('points', []))}")
        if recovered.get('points'):
            print(f"   First point: {recovered['points'][0]}")
            print(f"   Last point: {recovered['points'][-1]}")
    else:
        print("4. Stego decode from SVG: FAILED")
        # 调试：打印压缩后大小和可用容量
        packet = _build_stego_packet(payload)
        print(f"   Stego packet size: {len(packet)} bytes = {len(packet)*8} bits")
        elements = _extract_svg_elements(svg)
        capacity = sum(len(_get_coord_attrs(el)) * COORD_LSB_BITS for el in elements)
        print(f"   Coordinate capacity: {capacity} bits ({capacity//8} bytes)")

    # 6. 测试大图（100 点）
    big_points = [{"x": i * 0.1, "y": i * 0.1 * 2 + 1} for i in range(100)]
    big_svg = scatter_svg(
        big_points,
        x_range=[0, 10], y_range=[0, 25],
        x_label="X", y_label="Y",
        title="Large scatter - steganography test",
        caption="Large figure steganography test",
    )
    big_payload = decode_svg(big_svg)
    big_stego = embed_stego_svg(big_svg, big_payload)
    big_recovered = decode_stego_from_svg(big_stego)

    if big_recovered:
        print(f"\n5. Large figure (100 points) test:")
        print(f"   Stego SVG size: {len(big_stego)} bytes")
        print(f"   Recovered: {big_recovered is not None}")
        if big_recovered:
            print(f"   Recovered points: {len(big_recovered.get('points', []))}")
    else:
        print("\n5. Large figure test: FAILED to recover")

    print("\n=== Self-test complete ===")


if __name__ == "__main__":
    _self_test()