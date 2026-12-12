# ChemThisTry v0.2.0

下载 `ChemThisTry-0.2.0-all-platforms.zip`（约 1.1 GB，仅存储未压缩），内含全部五个平台的安装包：

| 文件 | 平台 |
|---|---|
| `ChemThisTry-0.2.0-arm64.dmg` | macOS（Apple Silicon） |
| `ChemThisTry-0.2.0.dmg` | macOS（Intel） |
| `ChemThisTry Setup 0.2.0.exe` | Windows x64 |
| `ChemThisTry-0.2.0.AppImage` | Linux x64 |
| `chemthistry_0.2.0_amd64.deb` | Debian / Ubuntu x64 |

> macOS 包已用 Developer ID 签名（未公证，首次打开需右键 → 打开）。Windows / Linux 包支持就地自动更新。

---

## 更新内容

### 新增

* **外部 Agent 接入（MCP）**：在偏好设置开启后，本机的 MCP 智能体（如 WorkBuddy）可直接读写当前打开的工程——建表、绘图、生成结构式、操作画布 / 文章 / 流程图，并可运行应用内置 Python（numpy / scipy / pandas / matplotlib，`graph()` 助手一键成图）。支持「Agent 只读模式」；连接仅限 127.0.0.1 + token 保护，默认关闭。
* **作图导出嵌入 dFIG 2.0**：GraphViewer 导出的 SVG / PNG / PDF 写入精确曲线数据，可被程序无损读回——一份图同时是给人看的图和给程序读的数据。
* **帮助中心**：九组快捷键全量补齐（全局 / 表格 / 绘图 / Sketcher / 画布 / 文章 / 流程图 / 分子 / 工程导航）；新增「文章写作」「流程图编辑器」「外部 Agent 接入」三个章节，7 语种同步。

### 修复

* **未保存提醒覆盖表格编辑**：此前编辑表格数据或重命名文档后直接关闭应用不会有任何提醒，数据会静默丢失。现在所有编辑都会点亮「未保存」标志，关闭时弹出保存确认。

### 变更

* `npm install` 自动应用依赖补丁（Ketcher、tiptap-markdown、codemirror）——源码构建的 Sketcher 与正式包完全一致。
* 文档类型（article / flowviewer）收拢到统一的 `DocType` 定义，插件 API 引用同一份。
* `npm test` 收拢已有检查脚本，一条命令运行全部校验。

---

**SHA256**

```
a7e4cd8bc5d1925554b0ff41487a535605e6a74e4b6b1eb8bd293da13e69480f  ChemThisTry-0.2.0-arm64.dmg
bdddb107c07e9747761ce3b688e02b9a17e9eddcd2f60a6269e4e6b053d095bd  ChemThisTry-0.2.0.dmg
87604293835a39cacb914dfb960919be4d37bcad2aaa10f1b5addd13b626f054  ChemThisTry Setup 0.2.0.exe
a0ea15a5e9778b006626a515309867c902f855a71e398288fd97bf25084f5527  ChemThisTry-0.2.0.AppImage
c09e24768932d18e83ff06a274f70fce17268373f288ef833dea639d38e72767  chemthistry_0.2.0_amd64.deb
```

---

## What's new (English)

- **MCP agent access**: enable in Preferences and let MCP-capable agents on this machine read and edit the open project — sheets, graphs, structures, canvas / articles / flows — plus run the built-in scientific Python. Read-only mode available; loopback-only with token protection, off by default.
- **dFIG 2.0 export embedding**: exported SVG / PNG / PDF figures carry their exact curve data for lossless read-back.
- **Help center**: all nine shortcut groups completed; three new sections in 7 languages.
- **Fixed**: closing the app after sheet edits or renames no longer silently discards changes.
