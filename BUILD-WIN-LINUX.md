# ChemThisTry 跨平台打包指引（Windows / Linux）

本仓库是「门面仓库」：源码 `src/ electron/ mcp/ scripts/`（以及 `pyodide-dist/`）被
`.gitignore` 排除，只发二进制。**不能靠 `git clone` 拿到源码**，必须整目录搬运。
本包（`ChemThisTry-v0.2.0.zip`）已包含构建所需的全部源码、配置与资源，解压即用。

---

## 0. 包里有什么 / 没有做什么

已打包（随 `ChemThisTry-v0.2.0.zip`）：
- 源码：`src/`、`electron/`、`mcp/`、`scripts/`
- 配置：`package.json`、`package-lock.json`、`pnpm-lock.yaml`、`electron-builder.js`、
  `electron.vite.config.ts`、`vite.web.config.ts`、`tsconfig*.json`、
  `capacitor.config.ts`、`pnpm-workspace.yaml`、`.npmrc`
- 资源：`build/`（图标 + mac entitlements）、`pyodide-dist/`（离线 Python，已随包，构建时 `prebuild` 会跳过已存在文件）
- 构建脚本：`build-win.bat`、`build-linux.sh`
- 文档：`README.md`、`CHANGELOG.md`、`LICENSE`、`BUILD-WIN-LINUX.md`、`docs/`、`github/`

**未打包**（目标机需自行准备 / 桌面构建用不到）：
- `node_modules/`（含原生模块，必须在目标 OS 本机重编）
- `out/ dist-web/ release/ outputs/`（构建 / 导出产物）
- `harmonyos/ ios/ website/ server/`（独立平台应用，桌面构建不需要）
- `resources/`（空目录；electron-builder 只在 Windows 且存在 `resources/python` 时才带上，
  见第 4 节末尾「Windows 内置 Python」）
- 内部资料：`SECURITY_AUDIT.md`、`SECURITY_HARDENING_PLAN.md`、`设计思路/`、`ssr_pos.mjs`
- `.git/ .workbuddy/ .hvigor/`、`_tmp_*/`，以及 `.DS_Store` / `._*` / `.AppleDouble`
  / `.Spotlight-V100` / `.Trashes` / `.fseventsd` 等 macOS 隐藏文件
  （打包时已显式排除，不会带入归档）

---

## 0.5 解压（先做这一步）

归档是**根目录层级**的（解压后直接看到 `package.json`，不会多套一层目录）。

**Windows**
最简单：在资源管理器里右键 `ChemThisTry-v0.2.0.zip` → **全部解压缩**。

或在 **PowerShell** 里执行（Win10 自带，无需 7-Zip）：
```powershell
Expand-Archive -Path .\ChemThisTry-v0.2.0.zip -DestinationPath C:\ctt-build -Force
cd C:\ctt-build
Test-Path package.json
```
> 也可在 `cmd` 里用系统自带的 `libarchive` 版 tar 解 zip：
> `mkdir C:\ctt-build && tar -xf ChemThisTry-v0.2.0.zip -C C:\ctt-build`

**Linux —— 在 `bash` 里执行：**
```bash
sudo apt install -y unzip        # 若尚未安装
mkdir -p ~/ctt-build
unzip -q ChemThisTry-v0.2.0.zip -d ~/ctt-build
cd ~/ctt-build
ls package.json
```

`package.json` 直接出现在根目录即为正确。若发现多套了一层目录，把该层内容整体上移一级再继续。

> 中文文件名（`docs/应用介绍-*.txt`）在归档内是带 UTF-8 标记的，Windows 资源管理器 /
> 7-Zip / PowerShell `Expand-Archive` 均可正常显示；若用某些老旧解压工具出现乱码，
> 换 `Expand-Archive` 或 7-Zip 即可。

---

## 1. 通用前置

| 项 | 要求 |
|---|---|
| Node.js | >= 18（建议 20/22 LTS） |
| 内存 | >= 8 GB（`NODE_OPTIONS=--max-old-space-size=8192` 需要） |
| 网络 | `npm install` 需访问 npm 镜像；electron / electron-builder 二进制走 `.npmrc` 的 npmmirror 镜像 |
| 原生编译 | better-sqlite3 需要在本机编译（见第 4 节） |

> 包管理器：仓库同时有 `package-lock.json` 与 `pnpm-lock.yaml`。默认按 **npm** 走
> （`dist:*` 脚本均为 npm 语义）。若用 pnpm：`pnpm install` 后把脚本里的 `npm run …`
> 换成 `pnpm run …`（包管理器不影响 electron-builder 的 native rebuild）。

---

## 2. Windows 打包

**前置（一次性）：**
1. 安装 Node.js >= 18（加入 PATH）
2. 安装 **Visual Studio 生成工具**：工作负载「使用 C++ 的桌面开发」+ 单独勾选
   「Windows 10/11 SDK」（better-sqlite3 原生编译必需）
3. 安装 **Python 3**（`python` 在 PATH，node-gyp 需要）

**运行（在项目根目录，即含 `package.json` 的那层）：**
```
双击 build-win.bat
```
> 用 **cmd 原生的 `.bat`**（非 PowerShell，避免执行策略限制导致跑不了）。脚本内部
> 直接调用 `npx electron-vite build` + `npx electron-builder --config electron-builder.js --win`，
> 绕开 `package.json` 里 `NODE_OPTIONS="..."` 的 POSIX 写法（`cmd.exe` 解析不了）。
> 脚本会先自检 `package.json` 与 `node` 是否就位，缺失时给出明确提示而不是一路报错到底。

产物：`release\ChemThisTry Setup 0.2.0.exe`（NSIS 安装包）。

---

## 3. Linux 打包

**前置（Debian/Ubuntu，一次性）：**
```bash
sudo apt update
sudo apt install -y build-essential python3 nodejs npm unzip
# 构建 AppImage 若提示缺 fuse：sudo apt install -y fuse
```

**运行（在项目根目录）：**
```bash
chmod +x build-linux.sh
./build-linux.sh
```
产物：`release/ChemThisTry-0.2.0.AppImage`、`release/chemthistry_0.2.0_amd64.deb`。

---

## 4. 原生模块（better-sqlite3）说明

桌面应用必须把原生模块编译到 **Electron 自带的 Node ABI**，而非系统 Node。
`electron-builder` 在打包时默认 `npmRebuild: true`，会自动用 electron-rebuild 把
`better-sqlite3` 重编为对应 Electron 版本，因此直接 `npm install` + 打包即可，
无需手动 `npm run rebuild:native`（该脚本仅用于 `npm run dev` 本地调试）。

若打包后运行报 `The module was compiled against a different Node.js version`，
说明 native rebuild 没生效，可在 `npm install` 后手动：
```
npm run rebuild:native
```
再重新打包。

### Windows 内置 Python（可选，非必需）

想让最终用户**不必自行安装 Python** 时，在 **Windows 构建机**上先准备一份便携 Python 运行时：

```
node scripts/bundle-python-win.mjs
```

它会生成 `resources/python/`。`electron-builder.js` 检测到该目录（且 `process.platform === 'win32'`）
时会自动把它打进 `resources/python`；**目录不存在则跳过**，所以不做这一步也能正常出包
（只是运行时需要用户机器上有 Python）。Linux / macOS 构建不受影响。

---

## 5. 输出与发布

- 产物均在 `release/` 目录。
- 发布约定：所有平台安装包合并为单个 `ChemThisTry-<版本>-all-platforms.zip`
  上传 GitHub Release（`zip -0` 仅存储）。
- **更新元数据必须回传官网镜像**：桌面端在 GitHub 不可达（中国大陆常见）时，
  自动更新回退到 `https://www.chemthistry.com/updates/`（generic provider）。
  本平台 `dist:*` 产生的 `latest*.yml` + 安装包 + blockmap 打完包后必须同步：
  ```bash
  # 在 macOS 构建机（放行 ssh 的机器）上执行：
  SERVER=root@49.232.42.235 ./scripts/upload-updates.sh
  ```
  缺少对应平台的 `latest.yml`（Windows）或 `latest-linux.yml`（Linux）时，
  镜像模式的自动更新对该平台不可用（用户仍可从官网/GitHub 手动下载）。
- 自动更新：`electron-builder.js` 的 `publish` 指向 GitHub Releases
  （owner `thisThisYoung` / repo `ChemThisTry`），Windows NSIS 与 Linux AppImage
  支持就地自动更新。

---

## 6. 排错

- **electron 下载超时**：确认 `.npmrc` 的 `electron_mirror` 可达（npmmirror）。
- **better-sqlite3 编译失败**：确认装了 C++ 工具链 + Python 3，且版本匹配 Node。
- **`NODE_OPTIONS` 内存不足**：构建机内存 < 8GB 时调小该值（如 4096）。
- **pyodide 相关**：包内已含 `pyodide-dist/`，离线可用；如需刷新删掉该目录后
  联网重跑 `npm run build` 的 `prebuild`（fetch-pyodide）即可。
- **`electron-builder` 报 "is not a valid win32 application" / 目标平台不符**：
  electron-builder 只能在目标 OS 上产出该 OS 的安装包，请在 Windows 与 Linux 上**各自**构建。
