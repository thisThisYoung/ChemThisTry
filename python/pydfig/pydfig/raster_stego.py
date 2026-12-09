"""
raster_stego — 像素域 LSB 隐写（用于真实 Word->PDF 恢复）

为什么不用矢量 LSB：
  当 dFIG 图被插入 Word 并导出 PDF 时，图元会被栅格化为 PNG 图像
  XObject（SVG/矢量坐标在 PDF 中不再保留，且即使保留，PDF 中路径
  的绘制顺序也与原始 SVG 图元顺序不一致，导致矢量 LSB 解码错位）。
  因此，唯一能稳定存活于真实 Word->PDF 的不可见图信道是
  **PNG 像素最低位（LSB）隐写**：
    - 图像本身即“普通科研图”，外观完全一致；
    - 数据写入 RGB 三通道最低位，单通道改动 < 1/256，肉眼不可辨；
    - Word 将 PNG 作为图像 XObject 嵌入 PDF（无损 FlateDecode），LSB 保留；
    - 解析器从 PDF 提取图像 XObject，读取 LSB 即可恢复。

包格式（与 recovery.py 一致）：
  HEADER_TAG(4) + STEGO_MAGIC(2) + len(4 BE) + CRC32(4 BE) + gzip(JSON)
冗余：整段重复 R 次（用 2 字节分隔），解码时扫描所有 HEADER_TAG 出现
位置，首个通过 CRC 的即为有效载荷，可容忍局部像素损坏。
"""
import io
import json
import struct
import zlib
import gzip
from PIL import Image

STEGO_MAGIC = b"\xDF\x1C"
HEADER_TAG = b"LSB1"
DEFAULT_REDUNDANCY = 3


def build_packet(payload: dict) -> bytes:
    raw = gzip.compress(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8"),
        compresslevel=9,
    )
    return (
        STEGO_MAGIC
        + struct.pack(">I", len(raw))
        + struct.pack(">I", zlib.crc32(raw) & 0xFFFFFFFF)
        + raw
    )


def parse_packet(data: bytes):
    if len(data) < 10 or data[:2] != STEGO_MAGIC:
        return None
    dlen = struct.unpack(">I", data[2:6])[0]
    crc = struct.unpack(">I", data[6:10])[0]
    body = data[10 : 10 + dlen]
    if len(body) != dlen:
        return None
    if (zlib.crc32(body) & 0xFFFFFFFF) != crc:
        return None
    try:
        return json.loads(gzip.decompress(body).decode("utf-8"))
    except Exception:
        return None


def _bits_of(stream: bytes):
    bits = []
    for b in stream:
        for i in range(7, -1, -1):
            bits.append((b >> i) & 1)
    return bits


def _bytes_from_bits(bits):
    out = bytearray()
    n = len(bits) - (len(bits) % 8)
    for i in range(0, n, 8):
        byte = 0
        for j in range(8):
            byte = (byte << 1) | bits[i + j]
        out.append(byte)
    return bytes(out)


def _draw_scatter_png(points, size=(720, 480), colors=None, x_range=None,
                     y_range=None, x_label="x", y_label="y", title="dFIG figure"):
    """用 PIL 绘制基础散点图（PNG），返回 PIL Image (RGB)。"""
    from PIL import ImageDraw, ImageFont
    W, H = size
    img = Image.new("RGB", (W, H), (255, 255, 255))
    d = ImageDraw.Draw(img)
    ml, mr, mt, mb = 70, 30, 50, 50
    px0, px1 = ml, W - mr
    py0, py1 = mt, H - mb
    if x_range is None:
        xs = [p["x"] for p in points]; x_range = [min(xs), max(xs)]
    if y_range is None:
        ys = [p["y"] for p in points]; y_range = [min(ys), max(ys)]
    def sx(v):
        return px0 + (v - x_range[0]) / (x_range[1] - x_range[0] + 1e-9) * (px1 - px0)
    def sy(v):
        return py1 - (v - y_range[0]) / (y_range[1] - y_range[0] + 1e-9) * (py1 - py0)
    # axes
    d.line([(px0, py0), (px0, py1), (px1, py1)], fill=(0, 0, 0), width=2)
    # ticks
    for i in range(6):
        tx = px0 + i * (px1 - px0) / 5
        d.line([(tx, py1), (tx, py1 + 5)], fill=(0, 0, 0), width=1)
        ty = py1 - i * (py1 - py0) / 5
        d.line([(px0 - 5, ty), (px0, ty)], fill=(0, 0, 0), width=1)
    if colors is None:
        colors = ["#C81E1E", "#0A7D4B", "#1F6FEB", "#B8860B", "#6B3FA0",
                  "#E07B00", "#7A3E9D", "#2E8B57"]
    for i, p in enumerate(points):
        c = colors[i % len(colors)]
        r, g, b = tuple(int(c[j:j + 2], 16) for j in (1, 3, 5))
        cx, cy = sx(p["x"]), sy(p["y"])
        d.ellipse([cx - 6, cy - 6, cx + 6, cy + 6], fill=(r, g, b), outline=(30, 30, 30))
    # labels
    try:
        fnt = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 14)
        tfnt = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 16)
    except Exception:
        fnt = ImageFont.load_default(); tfnt = fnt
    d.text((px0, py1 + 12), x_label, fill=(0, 0, 0), font=fnt)
    d.text((px0 - 60, py0 - 30), y_label, fill=(0, 0, 0), font=fnt)
    d.text((px0, 12), title, fill=(0, 0, 0), font=tfnt)
    return img


def embed(image, payload: dict, redundancy: int = DEFAULT_REDUNDANCY) -> Image.Image:
    """将 payload 以像素 LSB 隐写嵌入图像。image: PIL Image 或 PNG bytes。
    返回嵌入后的 PIL Image (RGB)。"""
    if isinstance(image, (bytes, bytearray)):
        img = Image.open(io.BytesIO(image)).convert("RGB")
    else:
        img = image.convert("RGB")
    px = img.load()
    W, H = img.size
    stream = HEADER_TAG + build_packet(payload)
    full = stream
    for _ in range(redundancy - 1):
        full = full + b"\x00\x00" + stream
    bits = _bits_of(full)
    total = len(bits)
    idx = 0
    out = img.copy()
    opx = out.load()
    for y in range(H):
        for x in range(W):
            r, g, b = px[x, y]
            if idx < total:
                r = (r & 0xFE) | bits[idx]; idx += 1
            if idx < total:
                g = (g & 0xFE) | bits[idx]; idx += 1
            if idx < total:
                b = (b & 0xFE) | bits[idx]; idx += 1
            opx[x, y] = (r, g, b)
    return out


def extract_bits_from_image(image) -> list:
    if isinstance(image, (bytes, bytearray)):
        img = Image.open(io.BytesIO(image)).convert("RGB")
    else:
        img = image.convert("RGB")
    px = img.load()
    W, H = img.size
    bits = []
    for y in range(H):
        for x in range(W):
            r, g, b = px[x, y]
            bits.append(r & 1)
            bits.append(g & 1)
            bits.append(b & 1)
    return bits


def decode(image) -> dict:
    """从图像（PIL Image 或 bytes）中恢复 payload。失败返回 None。"""
    bits = extract_bits_from_image(image)
    data = _bytes_from_bits(bits)
    tag = HEADER_TAG
    positions = [i for i in range(len(data) - len(tag)) if data[i:i + len(tag)] == tag]
    for pos in positions:
        rec = parse_packet(data[pos + len(tag):])
        if rec is not None:
            return rec
    return None


def embed_png_bytes(png_bytes: bytes, payload: dict, redundancy=DEFAULT_REDUNDANCY) -> bytes:
    """便捷：直接对 PNG 字节嵌入并返回新 PNG 字节。"""
    out = embed(png_bytes, payload, redundancy)
    buf = io.BytesIO()
    out.save(buf, "PNG")
    return buf.getvalue()
