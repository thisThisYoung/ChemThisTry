#!/usr/bin/env bash
# ChemThisTry Linux 打包脚本（在 Linux 本机运行）
# 用法：
#   chmod +x build-linux.sh
#   ./build-linux.sh
#
# 前置（Debian/Ubuntu，一次性安装）：
#   sudo apt update
#   sudo apt install -y build-essential python3 nodejs npm
#   # 构建 AppImage 若提示缺 fuse，可加：sudo apt install -y fuse
#   # Node 建议 >= 18（可用 nvm 安装 20/22 LTS）
# 内存建议 >= 8GB（脚本设 NODE_OPTIONS=--max-old-space-size=8192）
#
# electron / electron-builder 二进制走 .npmrc 里的 npmmirror 镜像。

set -euo pipefail

echo "==> [1/3] npm install（重编 better-sqlite3 等原生模块）..."
npm install

export NODE_OPTIONS="--max-old-space-size=8192"

echo "==> [2/3] npm run build（electron-vite build，产出 out/）..."
npm run build

echo "==> [3/3] npm run dist:linux（产出 release/ 安装包）..."
npm run dist:linux

echo "==> 完成。安装包在 release/ 目录：ChemThisTry-*.AppImage、ChemThisTry-*.deb"
