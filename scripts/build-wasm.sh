#!/usr/bin/env bash
# wbcore.wasm 重建管线（v2 仓库；rust-core → public/wasm/wbcore.wasm）
# 用法：bash scripts/build-wasm.sh
set -uo pipefail
export PATH="$HOME/.cargo/bin:$PATH"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT/rust-core" || exit 1

echo "[1/4] cargo build --release --target wasm32-unknown-unknown"
cargo build --release --target wasm32-unknown-unknown 2>&1 | tail -15
BUILD=${PIPESTATUS[0]}
if [ "$BUILD" != "0" ]; then
  echo "[FAIL] cargo build exit=$BUILD"
  exit 1
fi

SRC="target/wasm32-unknown-unknown/release/wbcore.wasm"
if [ ! -f "$SRC" ]; then
  echo "[FAIL] 产物缺失：$SRC"
  exit 1
fi

echo "[2/4] 产物尺寸对比"
ls -la "$SRC"
ls -la "$ROOT/public/wasm/wbcore.wasm" 2>/dev/null

echo "[3/4] 部署 → public/wasm/wbcore.wasm"
cp "$SRC" "$ROOT/public/wasm/wbcore.wasm"

echo "[4/4] 版本导出自检（抽查 magic + 版本号）"
head -c 8 "$SRC" | od -A x -t x1 | head -1
echo "[OK] wbcore.wasm 重建并部署完成"
