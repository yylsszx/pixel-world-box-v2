#!/usr/bin/env node
// ============ Cloudflare Pages 部署链（大陆可流畅访问形态） ============
// 用法：CLOUDFLARE_API_TOKEN=cfut_xxx node scripts/deploy-pages.mjs
//
// 链路：根路径静态导出（export-static.sh，无 basePath）→ wrangler pages deploy
//   （产物 out/ + 仓库根 functions/ —— Pages Functions 目录模式：仅 /api/* 与 /healthz
//    走函数，静态游戏资源零函数开销；域名保持 pixel-world-box.pages.dev，
//    绝不经 workers.dev——大陆被墙）
// 之后：可选 bun run pages:bindings 配置 AI / KV 绑定（builtin 内置模型 + 云存档）
// 验证：/healthz 返回 pwb-oracle-worker JSON + / 返回游戏页 + /api/oracle/agent GET 405。
import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const ROOT = new URL('..', import.meta.url).pathname;
const TOKEN = process.env.CLOUDFLARE_API_TOKEN;
if (!TOKEN) {
  console.error('[PAGES] 缺少 CLOUDFLARE_API_TOKEN 环境变量');
  process.exit(1);
}
const PROJECT = 'pixel-world-box';
const BRANCH = 'main';
const DOMAIN = 'https://pixel-world-box.pages.dev';

function run(cmd, opts = {}) {
  console.log(`[PAGES] $ ${cmd}`);
  return execSync(cmd, { stdio: 'inherit', cwd: ROOT, env: { ...process.env }, ...opts });
}

// ---- 1) 根路径静态导出（无 basePath） ----
if (!process.env.SKIP_BUILD) {
  run('bash .zscripts/export-static.sh');
}
if (!existsSync(`${ROOT}out/index.html`)) {
  console.error('[PAGES] FATAL: out/index.html 不存在（构建异常）');
  process.exit(1);
}
if (!existsSync(`${ROOT}functions/_lib.js`)) {
  console.error('[PAGES] FATAL: functions/_lib.js 不存在（后端函数缺失）');
  process.exit(1);
}

// ---- 2) 部署（cwd=仓库根：wrangler.toml（pages_build_output_dir=out）声明 AI/KV 绑定，
//    functions/ 目录自动拾取为 Pages Functions） ----
//    wrangler 经 bunx 按需拉取（registry.npmmirror.com 可达）。
run(`bunx wrangler@4 pages deploy --project-name=${PROJECT} --branch=${BRANCH} --commit-dirty=true`);

// ---- 3) 探活（最多 12 × 15s；Pages 生产部署全球生效通常 <1 分钟） ----
const { probes } = { probes: ['/healthz', '/api/oracle/agent', '/'] };
const expect = { '/healthz': 200, '/api/oracle/agent': 405, '/': 200 };
let allOk = false;
for (let i = 1; i <= 12 && !allOk; i++) {
  await new Promise((r) => setTimeout(r, i === 1 ? 4000 : 15000));
  allOk = true;
  for (const p of probes) {
    const code = await fetch(`${DOMAIN}${p}`, { method: p === '/api/oracle/agent' ? 'GET' : 'GET' })
      .then((r) => r.status)
      .catch(() => 0);
    const ok = code === expect[p];
    console.log(`[PAGES] 探活 ${p} → HTTP ${code}${ok ? ' ✓' : '（生效中…）'}`);
    if (!ok) allOk = false;
  }
}
if (!allOk) {
  console.error('[PAGES] ⚠ 3 分钟内未全部生效——稍后手动复查（Pages 构建可能排队）');
  process.exit(2);
}
console.log('[PAGES] 部署完成且全部探活通过：' + DOMAIN);
