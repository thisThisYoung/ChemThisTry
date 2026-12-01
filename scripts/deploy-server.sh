#!/usr/bin/env bash
# ChemThisTry —— 服务器端部署脚本
# 在服务器上、解压后的部署包目录内运行（需 root 或 sudo）：
#   sudo ./deploy.sh app.example.com you@example.com
#   sudo ./deploy.sh app.example.com you@example.com www.example.com   # 显式指定官网域名
#
# 前置（一次性）：服务器已装 docker(+compose)、nginx、certbot、rsync；
#                域名 A 记录指向本机；80/443 端口开放。
# 本目录应包含 server/、dist-web/、website/dist/ 三个子目录。
#
# 脚本做的事：
#   1) 把 dist-web/       同步到 /var/www/chemthistry/dist-web
#   2) 把 website/dist/   同步到 /var/www/chemthistry/website/dist
#   3) 用 docker compose 起后端容器（仅绑 127.0.0.1:8000）
#   4) 写 nginx 同源反代（官网 www + 网页版 app + /api）并用 certbot 签 HTTPS 证书
#   5) 验证后端健康
#
# 网页版走同源，上线后「设置 -> 后端服务地址」保持留空即可。

set -euo pipefail

DOMAIN="${1:?用法: sudo ./deploy.sh 网页版域名 你的邮箱 [官网域名]}"
EMAIL="${2:?用法: sudo ./deploy.sh 网页版域名 你的邮箱 [官网域名]}"
# 官网域名：默认 www.<去掉首个子域>；例如 app.example.com -> www.example.com
DOMAIN_BASE="${DOMAIN#*.}"
WWW_DOMAIN="${3:-www.$DOMAIN_BASE}"

WEB_ROOT="/var/www/chemthistry/dist-web"
WWW_ROOT="/var/www/chemthistry/website/dist"

echo "==> 域名规划：网页版=$DOMAIN  官网=$WWW_DOMAIN"

echo "==> [1/5] 部署网页版静态文件 -> $WEB_ROOT"
mkdir -p "$WEB_ROOT"
rsync -a --delete dist-web/ "$WEB_ROOT"/

echo "==> [2/5] 部署官网静态文件 -> $WWW_ROOT"
mkdir -p "$WWW_ROOT"
rsync -a --delete website/dist/ "$WWW_ROOT"/

echo "==> [3/5] 启动后端容器"
cd server
sed -i "s#app.your-domain.com#$DOMAIN#g" docker-compose.yml
docker compose up -d --build
cd ..

echo "==> [4/5] 配置 nginx 同源反代（官网+网页版）+ 证书"
cp server/nginx-ctt.conf.example /etc/nginx/sites-available/ctt.conf
sed -i "s#app.your-domain.com#$DOMAIN#g" /etc/nginx/sites-available/ctt.conf
sed -i "s#www.your-domain.com#$WWW_DOMAIN#g" /etc/nginx/sites-available/ctt.conf
ln -sf /etc/nginx/sites-available/ctt.conf /etc/nginx/sites-enabled/ctt.conf

if certbot --nginx -d "$DOMAIN" -d "$WWW_DOMAIN" --non-interactive --agree-tos --redirect -m "$EMAIL"; then
  echo "certbot OK（$DOMAIN + $WWW_DOMAIN）"
else
  echo "⚠️ certbot 失败：检查 DNS 是否已指向本机、80 端口是否开放。后端仍在 127.0.0.1:8000 运行。"
fi
nginx -t && systemctl reload nginx

echo "==> [5/5] 验证后端健康"
curl -fsS http://127.0.0.1:8000/api/health || echo "health check failed"

echo ""
echo "✅ 部署完成"
echo "   网页版： https://$DOMAIN   （设置 -> 后端服务地址 留空即可）"
echo "   官网：   https://$WWW_DOMAIN"
