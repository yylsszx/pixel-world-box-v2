#!/usr/bin/env bash
# wbcortex.wasm 重建管线（rust-cortex/ → public/wasm/wbcore_cx.wasm）
# 文明皮层决策网络内核：批量前向 + 逐参数自适应变异。与游戏引擎的 wbcore.wasm 相互独立。
# 用法：bash scripts/build-cortex-wasm.sh
set -uo pipefail
export PATH="$HOME/.cargo/bin:$PATH"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT/rust-cortex" || exit 1

echo "[1/4] cargo build --release --target wasm32-unknown-unknown"
cargo build --release --target wasm32-unknown-unknown 2>&1 | tail -15
BUILD=${PIPESTATUS[0]}
if [ "$BUILD" != "0" ]; then
  echo "[FAIL] cargo build exit=$BUILD"
  exit 1
fi

SRC="target/wasm32-unknown-unknown/release/wbcortex.wasm"
if [ ! -f "$SRC" ]; then
  echo "[FAIL] 产物缺失：$SRC"
  exit 1
fi

mkdir -p "$ROOT/public/wasm"
echo "[2/4] 产物尺寸对比"
ls -la "$SRC"
ls -la "$ROOT/public/wasm/wbcore_cx.wasm" 2>/dev/null

echo "[3/4] 部署 → public/wasm/wbcore_cx.wasm"
cp "$SRC" "$ROOT/public/wasm/wbcore_cx.wasm"

echo "[4/4] magic 自检"
head -c 4 "$SRC" | od -a -t x1 | head -1
echo "[OK] wbcore_cx.wasm 重建并部署完成"
