#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "未找到 Node.js。请先安装 Node.js 22.19 或更新版本：https://nodejs.org/"
  exit 1
fi

if [ ! -f node_modules/wrangler/bin/wrangler.js ]; then
  if command -v npm >/dev/null 2>&1; then
    npm install --no-audit --no-fund
  elif command -v pnpm >/dev/null 2>&1; then
    pnpm install
  else
    echo "未找到 npm/pnpm。请重新安装 Node.js 22.19+，然后重试。"
    exit 1
  fi
fi

exec node scripts/deploy.mjs
