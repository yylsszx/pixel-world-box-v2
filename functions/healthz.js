// GET /healthz —— 部署链探活（如实上报能力，不泄漏密钥）
import { VERSION, hasDefaultProvider, hasWorkersAI, hasSaveKV, jsonBody } from './_lib.js';

export async function onRequestGet(context) {
  const { env } = context;
  return jsonBody(200, {
    ok: true,
    service: 'pwb-oracle-worker',
    version: VERSION,
    default_provider: hasDefaultProvider(env),
    ai: hasWorkersAI(env),
    kv: hasSaveKV(env),
    endpoints: [
      'GET /healthz',
      'GET /api/capabilities',
      'POST /api/oracle/agent',
      'POST /api/civ-brain',
      'POST /api/agent/decide',
      'POST /api/chronicle',
      'POST /api/save/backup',
      'GET /api/save/list',
      'GET /api/save/get',
      'POST /api/save/delete',
    ],
  });
}
