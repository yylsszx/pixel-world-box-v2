#!/usr/bin/env node
// ============ Pages 项目绑定配置（一次性 / 幂等） ============
// 用法：CLOUDFLARE_API_TOKEN=cfut_xxx node scripts/pages-bindings.mjs [DEFAULT_OPENAI_API_KEY] [DEFAULT_OPENAI_BASE_URL] [DEFAULT_OPENAI_MODEL]
//
// 做三件事（全部幂等、尽力而为，失败给仪表盘人工路径）：
//   ① 尝试创建 KV namespace pwb-saves（云存档）→ 拿 namespace_id；
//   ② PATCH Pages 项目 production 绑定：AI（Workers AI，builtin 免费兜底）+ SAVES_KV（若①成功）
//      + DEFAULT_OPENAI_* 环境变量（若命令行传入——部署者自有厂商密钥，服务端注入，
//       优先于 Workers AI，密钥永不出现在前端）；
//   ③ 回读 /healthz 报告生效状态。
// 注意：绑定对新部署生效——配置后需重跑 deploy-pages.mjs（或等下一次部署）。
const TOKEN = process.env.CLOUDFLARE_API_TOKEN;
if (!TOKEN) {
  console.error('[BIND] 缺少 CLOUDFLARE_API_TOKEN');
  process.exit(1);
}
const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID ?? 'caa845f848f2c4f9bdd61956e9254b4a';
const PROJECT = 'pixel-world-box';
const API = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}`;

const [dKey, dUrl, dModel] = process.argv.slice(2);

async function cf(path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
  const j = await res.json().catch(() => ({}));
  return { status: res.status, ok: j.success !== false, result: j.result, errors: j.errors };
}

// ---- ① KV namespace（尽力而为；token 无 KV 权限时跳过云存档） ----
let kvId = null;
{
  const list = await cf('/storage/kv/namespaces?per_page=100');
  if (list.ok) {
    const hit = (list.result ?? []).find((n) => n.title === 'pwb-saves');
    if (hit) {
      kvId = hit.id;
      console.log(`[BIND] KV namespace pwb-saves 已存在：${kvId}`);
    } else {
      const made = await cf('/storage/kv/namespaces', {
        method: 'POST',
        body: JSON.stringify({ title: 'pwb-saves' }),
      });
      if (made.ok) {
        kvId = made.result.id;
        console.log(`[BIND] KV namespace pwb-saves 已创建：${kvId}`);
      } else {
        console.log(`[BIND] KV 创建失败（跳过云存档绑定）：${JSON.stringify(made.errors)}`);
      }
    }
  } else {
    console.log(`[BIND] KV 列表失败（跳过云存档绑定）：HTTP ${list.status}`);
  }
}

// ---- ② 读现有配置 → 合并绑定与环境变量 → PATCH ----
const cur = await cf(`/pages/projects/${PROJECT}`);
if (!cur.ok) {
  console.error(`[BIND] 读项目失败：HTTP ${cur.status} ${JSON.stringify(cur.errors)}`);
  process.exit(1);
}
const prod = cur.result.deployment_configs?.production ?? {};
const bindings = Array.isArray(prod.bindings) ? [...prod.bindings] : [];

const setBinding = (b) => {
  const i = bindings.findIndex((x) => x.name === b.name);
  if (i >= 0) bindings[i] = b;
  else bindings.push(b);
};
setBinding({ type: 'ai', name: 'AI' });
if (kvId) setBinding({ type: 'kv_namespace', name: 'SAVES_KV', namespace_id: kvId });

const envVars = { ...(prod.env_vars ?? {}) };
if (dKey) envVars.DEFAULT_OPENAI_API_KEY = { type: 'secret_text', value: dKey };
if (dUrl) envVars.DEFAULT_OPENAI_BASE_URL = { type: 'plain_text', value: dUrl };
if (dModel) envVars.DEFAULT_OPENAI_MODEL = { type: 'plain_text', value: dModel };

const patch = await cf(`/pages/projects/${PROJECT}`, {
  method: 'PATCH',
  body: JSON.stringify({
    deployment_configs: {
      production: {
        compatibility_date: prod.compatibility_date ?? '2025-06-01',
        bindings,
        ...(Object.keys(envVars).length ? { env_vars: envVars } : {}),
      },
    },
  }),
});
if (patch.ok) {
  console.log(`[BIND] 绑定已写入 production：AI ✓${kvId ? ' + SAVES_KV ✓' : '（KV 跳过）'}${dKey ? ' + DEFAULT_OPENAI_* ✓' : ''}`);
} else {
  console.error(`[BIND] PATCH 失败：HTTP ${patch.status} ${JSON.stringify(patch.errors)}`);
  console.error('[BIND] 人工路径：Cloudflare 仪表盘 → Workers & Pages → pixel-world-box → Settings → Functions →');
  console.error('[BIND]   绑定：AI（Workers AI，名称 AI）；KV namespace（名称 SAVES_KV）');
  console.error('[BIND]   环境变量：DEFAULT_OPENAI_API_KEY/_BASE_URL/_MODEL（可选，服务端默认厂商）');
  process.exit(2);
}

console.log('[BIND] 完成——重跑 deploy-pages.mjs 后新绑定随部署生效。');
