#!/usr/bin/env python3
"""生成 HarmonyOS NEXT 分层图标（前景层 + 背景层，各 1024x1024）+ 启动页图标。

规范要点（API 9+ / target 6.1.1 强制分层）：
  - 必须分为前景图与背景图两层；
  - 两层尺寸都必须是 1024 x 1024 px；
  - 资源不允许自行裁切圆角（系统负责加蒙版，背景层必须是完整方块）；
  - 不允许在资源内添加内间距。

唯一矢量源：build/ctt.svg
  - 背景层 app_icon.png        = ctt.svg 的主背景色「纯色全方块」
                                  （四角不透明，不自切圆角，无内间距）。
  - 前景层 app_icon_foreground.png = 将 ctt.svg 的绿色背景 rect 删除、
                                  浅绿描边/填充(#9bea96) 改为白色后渲染，
                                  得到透明底 + 白色/灰色 logo。
  - 启动页 start_icon.png       = 同前景层内容，但输出 512x512 的**普通单层
                                  PNG**（见下方「启动页图标」说明）。

渲染依赖 rsvg-convert（librsvg）：
  - macOS:  brew install librsvg   （默认装到 /opt/homebrew/bin/rsvg-convert）
  - Linux:  apt install librsvg2-bin
脚本会自动探测其路径，找不到时给出明确提示。

layered_icon.json 把两层组合成一个分层图标资源（资源名 = 文件名，
即 $media:layered_icon）。module.json5 / app.json5 的 **icon** 必须引用
$media:layered_icon，**不能**引用 $media:app_icon——否则系统会忽略分层、
直接拿背景平图（绿底）当图标，导致前景 logo 丢失。
（这条注释是踩坑后补的：之前以为引用 $media:app_icon 也会自动合成，结果
设备上只显示绿底，参考华为官方 layered-image 文档确认引用名是分层资源。）

启动页图标（第二个坑，与上面相反！）：
  module.json5 的 **startWindowIcon 不能引用分层资源** $media:layered_icon。
  启动窗口只认普通单层图片，指向分层 JSON 时系统渲染不出任何东西，表现为
  「启动应用时没有应用 logo」（白屏一闪）。华为官方示例一律是：
      "icon":            "$media:layered_icon"   ← 分层
      "startWindowIcon": "$media:start_icon"     ← 普通单图
  同时 startWindowBackground 必须与图标配色形成对比：本项目前景 logo 是
  **白色**，所以启动背景色设为品牌绿 #28b894（见 element/color.json），
  绿底白 logo 与桌面分层图标合成后的观感一致；若沿用默认 #FFFFFF 白底，
  白 logo 会完全隐形——即使 startWindowIcon 配对了也还是「看不到 logo」。

用法（在项目根目录）：
  python3 scripts/gen-layered-icon.py
  # 或： npm run gen:icon
"""
import os
import re
import sys
import shutil
import struct
import subprocess
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC_SVG = os.path.join(ROOT, "build", "ctt.svg")
MEDIA = os.path.join(ROOT, "harmonyos", "entry", "src", "main", "resources", "base", "media")
BG_OUT = os.path.join(MEDIA, "app_icon.png")
FG_OUT = os.path.join(MEDIA, "app_icon_foreground.png")
START_OUT = os.path.join(MEDIA, "start_icon.png")
SIZE = 1024
# 启动页图标不需要 1024（系统居中缩放显示），过大反而拖慢冷启动。
START_SIZE = 512


def find_rsvg():
    for cand in ("/opt/homebrew/bin/rsvg-convert", "/usr/bin/rsvg-convert",
                 "/usr/local/bin/rsvg-convert"):
        if os.path.exists(cand):
            return cand
    found = shutil.which("rsvg-convert")
    if found:
        return found
    sys.exit(
        "找不到 rsvg-convert。请先安装 librsvg：\n"
        "  macOS:  brew install librsvg\n"
        "  Linux:  sudo apt install librsvg2-bin\n"
        "然后重试。"
    )


def png_size(path):
    with open(path, "rb") as f:
        assert f.read(8) == b"\x89PNG\r\n\x1a\n", "不是 PNG"
        f.read(4)  # IHDR length
        assert f.read(4) == b"IHDR", "缺少 IHDR"
        w, h = struct.unpack(">II", f.read(8))
        return w, h


def main():
    if not os.path.exists(SRC_SVG):
        sys.exit(f"找不到矢量源：{SRC_SVG}")
    rsvg = find_rsvg()
    print(f"using rsvg-convert: {rsvg}")

    svg = open(SRC_SVG, encoding="utf-8").read()

    # 提取品牌主色（来自 .cls-2 的 fill）
    m = re.search(r"cls-2\{fill:#([0-9a-fA-F]{6})", svg)
    brand = ("#" + m.group(1)) if m else "#28b894"
    print(f"brand color: {brand}")

    # ---- 前景层：去绿底 + 浅绿描边改白 ----
    fg_svg = re.sub(r'<rect class="cls-2"[^>]*></rect>|<rect class="cls-2"[^>]*/>', "", svg)
    fg_svg = fg_svg.replace("#9bea96", "#ffffff")
    with tempfile.NamedTemporaryFile("w", suffix=".svg", delete=False, encoding="utf-8") as tf:
        tf.write(fg_svg)
        fg_tmp = tf.name
    subprocess.run([rsvg, "-w", str(SIZE), "-h", str(SIZE),
                    "--background-color", "none", fg_tmp, "-o", FG_OUT], check=True)

    # ---- 启动页图标：同样的白色 logo，但输出普通单层 PNG（512x512）----
    # startWindowIcon 不支持分层资源，必须给它一张独立的普通图片。
    subprocess.run([rsvg, "-w", str(START_SIZE), "-h", str(START_SIZE),
                    "--background-color", "none", fg_tmp, "-o", START_OUT], check=True)
    os.unlink(fg_tmp)

    # ---- 背景层：纯色全方块 ----
    bg_svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000">'
        f'<rect width="1000" height="1000" fill="{brand}"/></svg>'
    )
    with tempfile.NamedTemporaryFile("w", suffix=".svg", delete=False, encoding="utf-8") as tf:
        tf.write(bg_svg)
        bg_tmp = tf.name
    subprocess.run([rsvg, "-w", str(SIZE), "-h", str(SIZE),
                    "--background-color", "none", bg_tmp, "-o", BG_OUT], check=True)
    os.unlink(bg_tmp)

    # ---- 校验 ----
    bg_w, bg_h = png_size(BG_OUT)
    fg_w, fg_h = png_size(FG_OUT)
    st_w, st_h = png_size(START_OUT)
    assert (bg_w, bg_h) == (SIZE, SIZE), f"背景层尺寸异常 {bg_w}x{bg_h}"
    assert (fg_w, fg_h) == (SIZE, SIZE), f"前景层尺寸异常 {fg_w}x{fg_h}"
    assert (st_w, st_h) == (START_SIZE, START_SIZE), f"启动图标尺寸异常 {st_w}x{st_h}"
    print(f"written & verified 1024x1024:\n  {BG_OUT}\n  {FG_OUT}")
    print(f"written & verified {START_SIZE}x{START_SIZE}:\n  {START_OUT}")


if __name__ == "__main__":
    main()
