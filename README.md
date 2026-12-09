# ChemThisTry

跨平台一体化科研绘图工作站，集数据作图、化学结构绘制、3D 分子/晶体可视化、文档写作、流程图绘制与图版排版于一体，并提供可选 Python 侧车用于曲线拟合与 3D 构象优化。A cross-platform scientific graphics workstation unifying data plotting, chemical-structure drawing, 3D molecular / crystal visualization, document writing, diagram editing, and figure compositing — with an optional Python sidecar for curve fitting and 3D conformer optimization.

[![Latest release](https://img.shields.io/github/v/release/thisThisYoung/ChemThisTry?label=release)](https://github.com/thisThisYoung/ChemThisTry/releases/latest)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Platforms](https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-lightgrey.svg)](#下载-download)

<!-- Screenshot placeholder — replace with a real image:
![ChemThisTry main window](assets/screenshot-main.png)
-->

## 功能速览 Features

ChemThisTry 由七个相互联动的模块组成，共享一个无限画布工作区；各模块之间实时联动——修改结构，画布上关联的图形会自动更新。ChemThisTry bundles seven linked modules on an infinite-canvas workspace, with live updates between them — edit a structure and the linked figure updates automatically.

### 📊 DataViewer — 电子表格与数据编辑 Spreadsheet & data editor
电子表格式数据编辑器，支持自定义分隔符、公式列、描述统计与绘图控制台，是 GraphViewer 的数据来源。A spreadsheet-style data editor with custom delimiters, formula columns, descriptive statistics, and a plotting console — the data source for GraphViewer.
- 导入 Import: `.csv` · `.tsv` · `.tab` · `.txt` · `.dat` · `.prn`（空格 / 逗号 / 制表符 / 自定义分隔符，支持剪贴板粘贴）(space / comma / tab / custom delimiters, plus clipboard paste)
- 导出 Export: `.csv`

### 📈 GraphViewer — 数据作图 Data plotting
基于 ECharts 的出版级数据图（散点 / 折线 / 柱状等），数据来自 DataViewer 数据集，支持透明背景与出版分辨率导出；曲线拟合由 Python 侧车提供。导出的 SVG / PNG / PDF 在侧车装有 `pydfig` 时会嵌入 dFIG 数据（精确数据点，可用 `pydfig` 无损解码）。Publication-quality plots (scatter, line, bar, and more) via ECharts, driven by DataViewer datasets, with transparent backgrounds and print-resolution output; curve fitting is available through the Python sidecar. SVG / PNG / PDF exports embed a dFIG payload when the sidecar has `pydfig`, so the exact series can be decoded losslessly.
- 导出 Export: `.png` · `.svg` · `.pdf` · `.eps`

### ⚗️ Sketcher — 化学结构 2D chemical structures
基于 Ketcher 的分子 / 反应式绘制编辑器，可直接输入 SMILES；一键将结构发送到 Moleculer（3D）或画布。Draw and edit molecules and reactions with a Ketcher-based editor; type SMILES directly and send structures to Moleculer (3D) or the Canvas with one click.
- 导入 Import: `.mol` · `.rxn` · `.sdf` · `.cml` · `.ket` · `.smi` · `.inchi` · SMILES 文本 (SMILES text)
- 导出 Export: `.png` · `.svg` · `.pdf` · `.eps` → Moleculer / → Canvas

### 🧪 Moleculer — 3D 分子与晶体 3D molecules & crystals
基于 3Dmol.js 的晶胞与配位多面体，支持超胞扩展、左右手坐标系切换，并可通过 Python 侧车（RDKit）优化构象。Unit cells and coordination polyhedra powered by 3Dmol.js, with supercell expansion, handedness switching, and conformer optimization via the Python sidecar (RDKit).
- 导入 Import: `.cif` · `.pdb` · `.xyz` · `.mol` · `.mol2` · `.sdf` · `.pqr` · `.vesta` · `.mlcl` · VASP（`POSCAR` / `CONTCAR`）
- 结构导出 Export structure (ASE): `.pdb` · `.cif` · `.xyz` · extended XYZ · VASP · GEN · CFG
- 图片导出 Export image: `.png` · `.pdf` · 保存 `.mlcl` (save `.mlcl`)

### 🎨 Canvas — 矢量画布排版 Vector figure compositing
在无限画布上排版示意图、流程图、标注与多面板图版；将数据图、结构、3D 快照组合在一起，并与来源模块保持实时联动。Compose schematics, flowcharts, annotations, and multi-panel figures on an infinite canvas, placing plots, structures, and 3D snapshots together while keeping them live-linked to their source modules.
- 导入 Import: 图片 images (`image/*`)
- 导出 Export: `.svg` · `.pdf` · `.eps` · `.png` · `.tiff`

### 📝 Articler — 文档写作 Document writing
所见即所得的科研文档编辑器，支持源码（Markdown）双模式编辑：粗体 / 斜体 / 删除线 / 高亮 / 上下标等行内标记、LaTeX 数学公式、图片与图注、页面间 `[[链接]]`；支持分页打印排版。A WYSIWYG scientific document editor with a Markdown source mode — inline marks (bold / italic / strikethrough / highlight / super- & subscript), LaTeX math, images with captions, `[[wiki-links]]` between pages, and paginated print layout.
- 导出 Export: `.docx` · `.pdf`

### 🔀 Flow — 流程图 Diagram editing
基于 React Flow 的节点 / 连线示意图编辑器：内置形状、连线与文本，支持正交连线与对齐参考。A node-and-connector diagram editor built on React Flow — built-in shapes, connectors, and text, with orthogonal routing and alignment guides.
- 导出 Export: `.svg`

### 🌐 其他 More
- 工程文件 Project file: `.ctt`（基于 SQLite 的工程包 / SQLite-based project bundle）
- 多语言界面 Multilingual UI: 简体中文 · 繁體中文 · English · 日本語 · Français · Español · Dansk
- 新建工程模板 Project templates: 空白 / 动力学示例 / 结构编辑器（Sketcher）/ 分子视图（Moleculer）/ 画布（Canvas）/ 流程图（Flow）/ 文章（Articler）七种起始模板，一键以对应模块为首页新建工程。Seven starter templates — Blank / Kinetics example / Sketcher / Moleculer / Canvas / Flow / Articler — spin up a project pre-opened to the matching module as its home page.
- 首选项 Preferences: 左侧分组导航 + 内容区的主从式设置面板，涵盖外观 / 主题、图表默认、导出默认、快捷键一览、AI 助手、插件；支持顶部搜索定位与分区 / 全局「恢复默认」。A master-detail settings panel (grouped left-side navigation + content area) covering appearance / theme, graph defaults, export defaults, a keyboard-shortcut reference, the AI assistant, and plugins — with a search box and per-section / global "Reset to defaults".
- 帮助中心 Help center: 内置的分节文档（快速上手、各模块指南、疑难排查）与「关于」页（版本号、官网 / 源码链接、许可证、技术栈）。Built-in sectioned documentation (getting started, per-module guides, troubleshooting) plus an About page (version, website / source links, license, tech stack).

### ✨ v0.1.7 新增 What's new in v0.1.7

- **绘图控制台误差棒全面升级:** 新增 X 轴误差棒（水平、逐点含端帽）；柱宽设置过宽时误差棒精确对齐每根柱子的实际中心；柱状图数值标签可锚定在误差棒端帽上方，不再被遮挡。Upgraded error bars: new X (horizontal) error bars with caps, precise centering on over-wide bars, and value labels anchored above the caps.
- **散点标记扩充至 12 种:** 新增圆角矩形、图钉、箭头与四种空心标记。Scatter markers expanded to 12 shapes (round rect, pin, arrow, and four hollow variants).
- **统一取色器:** 全应用 19 处颜色控件统一为新取色弹层（色板 + 色相条 + RGB / Hex 输入 + 草稿式确定）。A unified color picker across 19 color controls (palette + hue bar + RGB / Hex input, draft-then-confirm editing).
- **DataViewer 选区增强:** Shift+方向键扩展选区、整行 / 整列拖选与点击选择。Enhanced selection: Shift+Arrow extension, whole-row / whole-column drag and click selection.
- **拖入数据文件直接导入:** 数据文件拖入窗口即弹出导入对话框，支持批量。Drag data files onto the window to open the import dialog (batch supported).
- **Sketcher 拖拽与导出修复:** 拖动 modifier 语义对齐画布（Ctrl=复制、Shift=轴向锁定），原子别名标签对齐修正，→ Canvas 导出所见即所得。Sketcher drag modifiers aligned with the canvas, alias label alignment fixed, and WYSIWYG → Canvas export.

完整变更见 [CHANGELOG.md](CHANGELOG.md)。For the full history, see the [changelog](CHANGELOG.md).

## 下载 Download

macOS / Windows / Linux 的预编译安装包发布在 Releases 页面。Pre-built installers for macOS, Windows, and Linux are published on the Releases page.

👉 最新版 Latest: https://github.com/thisThisYoung/ChemThisTry/releases/latest

| 平台 Platform | 文件 File |
|---------------|-----------|
| macOS（Apple Silicon） | `ChemThisTry-0.1.7-arm64.dmg` |
| macOS（Intel） | `ChemThisTry-0.1.7.dmg` |
| Windows | `ChemThisTry Setup 0.1.7.exe` |
| Linux（便携版 portable） | `ChemThisTry-0.1.7.AppImage` |
| Linux（Debian/Ubuntu） | `chemthistry_0.1.7_amd64.deb` |

下载对应平台的文件按常规安装即可，无需账号或构建步骤。Apple Silicon（M 系列）Mac 用 `-arm64` 版本；Intel Mac 用无芯片后缀的版本。Download the file for your platform and install as usual — no account or build step required. On Apple Silicon Macs use the `-arm64` build; Intel Macs use the file with no arch suffix.

## 首次运行 First launch

当前安装包未签名、未公证，首次打开时系统可能弹出安全提示，属正常现象，不代表文件损坏。The binaries are currently distributed without code-signing / notarization, so your OS may show a security warning on first open — this is expected and does not mean the file is broken.

### macOS（Gatekeeper）
1. 若提示"无法打开，因为无法验证开发者"，先点取消。If a dialog says "ChemThisTry cannot be opened because the developer cannot be verified", click Cancel.
2. 右键（或 Control+点击）应用 → 选打开 → 弹窗中再点打开。Right-click (or Control-click) the app and choose Open, then click Open in the dialog.
3. 若仍被拦截，在终端执行：If it still refuses, run in Terminal:
   ```bash
   sudo xattr -rd com.apple.quarantine /Applications/ChemThisTry.app
   ```

### Windows（SmartScreen）
1. 当出现"Windows 已保护你的电脑"，点更多信息。When SmartScreen shows "Windows protected your PC", click More info.
2. 点仍要运行。Click Run anyway.

### Linux
- **AppImage:** 赋予执行权限后运行。chmod +x then run: `chmod +x ChemThisTry-0.1.7.AppImage`
- **.deb:** 用 `sudo dpkg -i chemthistry_0.1.7_amd64.deb` 安装，缺依赖时 `sudo apt-get install -f` 补齐。Install with `sudo dpkg -i chemthistry_0.1.7_amd64.deb` (resolve deps via `sudo apt-get install -f` if needed).

## Python 侧车 Python sidecar

部分功能——3D 构象优化（Sketcher → Moleculer）、基于 ASE 的结构导出（PDB/CIF/XYZ/VASP）、EPS / 矢量 PDF 导出、非线性曲线拟合，以及作图导出里的 dFIG 数据嵌入——需要带 RDKit / ASE / SciPy / cairosvg / pydfig 的 Python 侧车；可用时状态栏显示 `Python: connected`，其余功能无需侧车即可使用。未安装 `pydfig` 时图仍正常导出，只是文件里没有可解码的 dFIG 数据。Some features — 3D conformer optimization (Sketcher → Moleculer), ASE-based structure export (PDB/CIF/XYZ/VASP), EPS / vector-PDF export, nonlinear curve fitting, and dFIG data embedded in graph exports — use a Python sidecar with RDKit / ASE / SciPy / cairosvg / pydfig; the status bar shows `Python: connected` when available, and everything else works without it. Without `pydfig`, graphs still export; the file just has no decodable dFIG payload.

### 方式一（推荐）：一键脚本 Option 1 (recommended): setup script

macOS / Linux 下运行仓库自带脚本，自动在 `~/.chemthistry/python/envs/rdkit_sidecar` 创建虚拟环境并装好全部依赖，包括仓库内的 `python/pydfig`（可重复执行）：On macOS / Linux, run the bundled script — it creates a venv at `~/.chemthistry/python/envs/rdkit_sidecar` and installs all dependencies, including the in-repo `python/pydfig` package (idempotent):

```bash
bash scripts/setup_sidecar.sh          # 可用 CHEMTHIS_VENV / PYTHON_BIN 覆盖路径 (overridable via CHEMTHIS_VENV / PYTHON_BIN)
```

### 方式二：使用系统 Python Option 2: system Python

应用会自动检测 PATH 上的 Python 3.9+，缺依赖时安装：The app also auto-detects Python 3.9+ on your PATH; install deps if missing:

```bash
pip install rdkit-pypi ase scipy cairosvg
pip install ./python/pydfig
```

在 Debian/Ubuntu 上也可用 `sudo apt install python3-rdkit python3-scipy`（另加 `pip install cairosvg` 与 `pip install ./python/pydfig`）。On Debian/Ubuntu you can instead use `sudo apt install python3-rdkit python3-scipy` (plus `pip install cairosvg` and `pip install ./python/pydfig`).

### Windows

安装包不含 Python，请从 python.org 安装 Python 3.9+（勾选 Add Python to PATH）后执行：The installer does not bundle Python — install Python 3.9+ from python.org (tick Add Python to PATH), then:

```powershell
pip install rdkit-pypi ase scipy cairosvg
pip install .\python\pydfig
```

> 自定义解释器：把环境变量 `CHEMTHIS_PYTHON` 设为 Python 可执行文件的完整路径后重启应用，它的优先级高于上述所有自动检测。Custom interpreter: set the `CHEMTHIS_PYTHON` environment variable to the full path of a Python executable and relaunch — it takes priority over all of the above.

> Windows 上 RDKit 包名是 `rdkit-pypi`，不是 `rdkit`；若侧车报 9009 错误，把 `CHEMTHIS_PYTHON` 设为 `python.exe` 的完整路径后重启。On Windows the RDKit package is `rdkit-pypi`, not `rdkit`; if the sidecar fails with exit code 9009, set `CHEMTHIS_PYTHON` to the full path of your `python.exe` and relaunch.

## 从源码构建 Build from source

> 前置要求 Prerequisites: [Node.js](https://nodejs.org) ≥ 18（开发环境使用 Node 22）、npm、git；打包需要目标平台本机（better-sqlite3 等原生模块须在目标 OS 上编译，Windows 打包还需 NSIS，electron-builder 会自动下载）。Node.js ≥ 18 (Node 22 in development), npm and git; packaging must be done on the target OS — native modules like better-sqlite3 are compiled for the host platform, and Windows packaging additionally needs NSIS (downloaded automatically by electron-builder).

```bash
git clone https://github.com/thisThisYoung/ChemThisTry.git
cd ChemThisTry
npm install
npm run dev          # 开发模式（首次运行自动下载 Pyodide 资源 / fetches Pyodide assets on first run）
npm run build        # 构建产物 Build
npm run typecheck    # 类型检查 Type check
npm test             # 跑 scripts/test_*.mjs 与 scripts/verify_*.mjs
```

### 依赖补丁 Dependency patches

`patches/` 目录存放 4 个依赖补丁（`ketcher-core@3.15.0` / `ketcher-react@3.15.0` / `tiptap-markdown@0.8.10` / `codemirror-live-markdown`），用于修正上游依赖的渲染问题。`npm install` 会通过 `postinstall` 运行 `scripts/apply-patches.mjs` 自动打上（已打过的会跳过）。需要时也可手动重放：

The `patches/` directory contains 4 patches for upstream dependencies (`ketcher-core@3.15.0`, `ketcher-react@3.15.0`, `tiptap-markdown@0.8.10`, `codemirror-live-markdown`) fixing upstream rendering issues. `npm install` applies them via `postinstall` (`scripts/apply-patches.mjs`); patches that are already present are skipped. To reapply by hand:

```bash
git -C node_modules/ketcher-core             apply -p1 < patches/'ketcher-core@3.15.0.patch'
git -C node_modules/ketcher-react            apply -p1 < patches/'ketcher-react@3.15.0.patch'
git -C node_modules/tiptap-markdown          apply -p1 < patches/'tiptap-markdown@0.8.10.patch'
git -C node_modules/codemirror-live-markdown apply -p1 < patches/codemirror-live-markdown.patch
```

不应用补丁也能构建和运行，仅 Sketcher 的原子别名 / 伪原子标签对齐细节存在差异。The app builds and runs without the patches; only the Sketcher's atom alias / pseudo-atom label alignment differs.

### 打安装包 Packaging

在对应平台的本机上执行（产物位于 `release/`）：Run on the target platform's own machine (output in `release/`):

```bash
npm run dist:mac      # macOS .dmg（arm64 + x64）
npm run dist:win      # Windows .exe（NSIS 安装器）
npm run dist:linux    # Linux .AppImage + .deb
```

如原生模块与 Electron ABI 不匹配，先执行 `npm run rebuild:native` 重编 better-sqlite3。If the native module's ABI does not match Electron, run `npm run rebuild:native` first to rebuild better-sqlite3.

## 项目状态 Status

- 源码已在本仓库以 Apache-2.0 公开，欢迎 Issue / PR。The full source is now published in this repository under Apache-2.0 — issues and PRs are welcome.
- 当前版本 v0.1.7（2026-12）。Current release: v0.1.7 (Dec 2026).
- 当前构建未签名，签名 / 公证在计划中。Builds are currently unsigned; signing / notarization is planned.
- 桌面端（macOS / Windows / Linux）为唯一维护目标，可从源码构建。The desktop app (macOS / Windows / Linux) is the sole maintained target and can be built from source.

## 反馈 Feedback

遇到问题或有建议，欢迎在 Issues 页面反馈。Found a bug or have a suggestion? Please open an issue on the [Issues](https://github.com/thisThisYoung/ChemThisTry/issues) page.

## 许可证 License

采用 Apache License 2.0 许可。Released under the [Apache License 2.0](LICENSE).
