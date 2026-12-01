#!/usr/bin/env bash
# ChemThisTry —— 一键部署脚本（本地执行）
# 同时上线：官网（www）+ 网页版（app）+ 可选后端 /api，全部同源 HTTPS。
#
# 用法（在项目根目录运行）：
#   SERVER=user@1.2.3.4 DOMAIN=app.example.com EMAIL=you@example.com ./scripts/deploy-web.sh
#
# 可选环境变量：
#   WWW_DOMAIN   官网域名，默认 www.<DOMAIN 去掉首个子域>  （如 DOMAIN=app.example.com -> www.example.com）
#   REMOTE_SERVER_DIR  后端代码目录，默认 /opt/ctt/server
#   REMOTE_WEB_ROOT    网页版目录，  默认 /var/www/chemthistry/dist-web
#   REMOTE_WWW_ROOT    官网目录，    默认 /var/www/chemthistry/website/dist
#
# 前置条件（只需准备一次）：
#   本地：  node 22 已装、已 npm install、ssh 公钥已加入服务器、有 rsync
#   服务器：Ubuntu/Debian，已装 docker(+compose)、nginx、certbot、openssh-server、rsync
#           域名 DNS A 记录指向服务器 IP，且 80/443 端口对外开放
#
# 说明：本脚本会
#   1) 本机构建网页版前端  -> 产生 dist-web/
#   2) 本机构建官网前端    -> 产生 website/dist/
#   3) 上传 server/  -> 服务器 /opt/ctt/server
#   4) 上传 dist-web/ -> 服务器 /var/www/chemthistry/dist-web
#   5) 上传 website/dist -> 服务器 /var/www/chemthistry/website/dist
#   6) 服务器端：docker 起后端 + 写 nginx 反代（官网+网页版）+ certbot 签证书
#   7) 验证后端健康
# 网页版上线后「设置→后端服务地址」留空即可（同源自动通）。
set -eo pipefail

SERVER="${SERVER:?请设置 SERVER=user@服务器IP}"
DOMAIN="${DOMAIN:?请设置 DOMAIN=网页版域名，如 app.example.com}"
EMAIL="${EMAIL:?请设置 EMAIL=你的邮箱（certbot 证书用）}"

# 官网域名：默认 www.<去掉首个子域>；例如 app.example.com -> www.example.com
DOMAIN_BASE="${DOMAIN#*.}"
WWW_DOMAIN="${WWW_DOMAIN:-www.$DOMAIN_BASE}"

REMOTE_SERVER_DIR="${REMOTE_SERVER_DIR:-/opt/ctt/server}"
REMOTE_WEB_ROOT="${REMOTE_WEB_ROOT:-/var/www/chemthistry/dist-web}"
REMOTE_WWW_ROOT="${REMOTE_WWW_ROOT:-/var/www/chemthistry/website/dist}"

echo "==> 域名规划：网页版=$DOMAIN  官网=$WWW_DOMAIN"

# SKIP_BUILD=1 可跳过本机构建，直接走上传 + 服务器端步骤（产物已存在时可省时避 OOM）
if [ -z "${SKIP_BUILD:-}" ]; then
  echo "==> [1/7] 本机构建网页版前端"
  NODE_OPTIONS="--max-old-space-size=8192" npm run build:web

  echo "==> [2/7] 本机构建官网前端"
  ( cd website && npm install && npm run build ) || echo "⚠️ 官网构建退出码非 0（多为本机 safe-delete 误报），继续并校验产物"
  test -f website/dist/zh/index.html || { echo "❌ 官网产物 website/dist/zh/index.html 缺失，构建实际失败，中止部署"; exit 1; }
else
  echo "==> 跳过 [1/7][2/7] 本机构建（SKIP_BUILD=1），校验既有产物"
  test -f dist-web/index.html || { echo "❌ 缺少 dist-web/index.html，请移除 SKIP_BUILD 重新构建"; exit 1; }
  test -f website/dist/zh/index.html || { echo "❌ 缺少 website/dist/zh/index.html，请移除 SKIP_BUILD 重新构建"; exit 1; }
fi

echo "==> [3/7] 上传后端代码到 $SERVER:$REMOTE_SERVER_DIR"
ssh "$SERVER" "mkdir -p $REMOTE_SERVER_DIR"
rsync -az --delete --exclude=__pycache__ server/ "$SERVER:$REMOTE_SERVER_DIR/"

echo "==> [4/7] 上传网页版静态包到 $SERVER:$REMOTE_WEB_ROOT"
ssh "$SERVER" "mkdir -p $REMOTE_WEB_ROOT"
rsync -az --delete dist-web/ "$SERVER:$REMOTE_WEB_ROOT/"

echo "==> [5/7] 上传官网静态包到 $SERVER:$REMOTE_WWW_ROOT"
ssh "$SERVER" "mkdir -p $REMOTE_WWW_ROOT"
rsync -az --delete website/dist/ "$SERVER:$REMOTE_WWW_ROOT/"

echo "==> [6/7] 服务器端：启动后端 + 配置 nginx + 证书"
ssh "$SERVER" bash -s <<EOF
set -e
cd "$REMOTE_SERVER_DIR"
# 用真实域名替换占位符（docker-compose 的 CORS 与 nginx 示例）
sed -i "s#app.your-domain.com#$DOMAIN#g" docker-compose.yml nginx-ctt.conf.example
sed -i "s#www.your-domain.com#$WWW_DOMAIN#g" nginx-ctt.conf.example

# 启动/更新后端容器（仅绑 127.0.0.1:8000，由 nginx 反代）
docker compose up -d --build

# 先写「仅 HTTP(80)」的临时配置：让 certbot 能先签发证书，避免 443/证书 尚不存在的鸡生蛋问题
sed -e 's/listen 443 ssl;/listen 80;/' \
    -e '/ssl_certificate /d' -e '/ssl_certificate_key/d' -e '/ssl_protocols/d' \
    nginx-ctt.conf.example > /etc/nginx/sites-available/ctt.conf
ln -sf /etc/nginx/sites-available/ctt.conf /etc/nginx/sites-enabled/ctt.conf
nginx -t && systemctl reload nginx

# 启动/更新后端容器（仅绑 127.0.0.1:8000，由 nginx 反代）
docker compose up -d --build

# 仅签发证书（certbot 用 nginx 插件完成 HTTP-01 挑战，但不改配置）；证书落到 /etc/letsencrypt
if certbot certonly --nginx -d "$DOMAIN" -d "$WWW_DOMAIN" --non-interactive --agree-tos -m "$EMAIL"; then
  echo "certbot: 证书已签发（$DOMAIN + $WWW_DOMAIN）"
else
  echo "⚠️ certbot 失败：请检查 DNS 是否指向本机、80 端口是否开放。后端仍在 127.0.0.1:8000 运行。"
fi

# 用完整版（含 /api 反代 + 正式证书路径）覆盖并启用 HTTPS，重载
cp nginx-ctt.conf.example /etc/nginx/sites-available/ctt.conf
sed -i "s#app.your-domain.com#$DOMAIN#g" /etc/nginx/sites-available/ctt.conf
sed -i "s#www.your-domain.com#$WWW_DOMAIN#g" /etc/nginx/sites-available/ctt.conf
# certbot 把两个域名合并成一张 SAN 证书，存到首个域名($DOMAIN)目录下；
# 因此 www 块的证书路径也要指向同一份，否则 nginx -t 报证书缺失。
sed -i "s#live/$WWW_DOMAIN#live/$DOMAIN#g" /etc/nginx/sites-available/ctt.conf
ln -sf /etc/nginx/sites-available/ctt.conf /etc/nginx/sites-enabled/ctt.conf
nginx -t && systemctl reload nginx
EOF

echo "==> [7/7] 验证后端健康"
ssh "$SERVER" "curl -fsS http://127.0.0.1:8000/api/health || echo 'health check failed'"

echo ""
echo "✅ 部署完成"
echo "   网页版：   https://$DOMAIN   （设置→后端服务地址 留空即可）"
echo "   官网：     https://$WWW_DOMAIN"
echo "   健康检查： curl https://$DOMAIN/api/health"
