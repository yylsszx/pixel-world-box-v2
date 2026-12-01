// GET /api/capabilities —— 能力协商（前端探测后端可服务面：内置模型是否接活、KV、默认厂商）
import {
  VERSION,
  AI_MODEL_DEFAULT,
  hasDefaultProvider,
  hasWorkersAI,
  hasSaveKV,
  jsonBody,
} from '../_lib.js';

export async function onRequestGet(context) {
  const { env } = context;
  return jsonBody(200, {
    service: 'pwb-oracle-worker',
    version: VERSION,
    ai: hasWorkersAI(env),
    ai_model: hasWorkersAI(env) ? AI_MODEL_DEFAULT : null,
    builtin_alive: hasWorkersAI(env) || hasDefaultProvider(env),
    kv: hasSaveKV(env),
    default_provider: hasDefaultProvider(env),
    endpoints: [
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
