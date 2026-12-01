// POST /api/agent/decide —— 结构化国策决策 {provider, civ, world, actions} → {decisions, note}
// Worker 不含游戏逻辑：决策候选与值域由前端传入、白名单校验器强制（宁可少决断不可错决断）
import {
  decideMessages,
  extractCivJson,
  hasWorkersAI,
  jsonBody,
  jsonRec,
  resolveProvider,
  runWorkersAIOnce,
  validateDecide,
  collectStreamText,
} from '../../_lib.js';

export async function onRequestGet() {
  return jsonBody(405, { error: 'POST only' });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonBody(400, { error: '请求体不是合法 JSON' });
  }
  const rec = jsonRec(body);
  if (!rec) return jsonBody(400, { error: '请求体须为 JSON 对象' });
  const provider = jsonRec(rec.provider);
  const kind = provider ? String(provider.kind) : 'builtin'; // 缺省 builtin
  if (kind !== 'builtin' && kind !== 'workers-ai' && kind !== 'openai' && kind !== 'anthropic') {
    return jsonBody(400, { error: 'provider.kind 必须是 builtin / workers-ai / openai / anthropic' });
  }
  const resolved = resolveProvider(provider ?? { kind }, env);
  if (resolved.error) return jsonBody(400, { error: resolved.error });
  const civ = jsonRec(rec.civ) ?? {};
  const world = jsonRec(rec.world) ?? {};
  const actions = jsonRec(rec.actions) ?? {};
  const messages = decideMessages(civ, world, actions);
  const DECIDE_TIMEOUT_MS = 15_000;
  try {
    const text =
      resolved.kind === 'workers-ai'
        ? await runWorkersAIOnce(env, resolved.model, messages, DECIDE_TIMEOUT_MS)
        : await collectStreamText(resolved, messages, DECIDE_TIMEOUT_MS);
    const obj = extractCivJson(text);
    if (!obj) return jsonBody(502, { error: '外脑未输出可解析的 JSON 决策' });
    const { decisions, note } = validateDecide(obj, actions);
    return jsonBody(200, { decisions, note });
  } catch (e) {
    return jsonBody(502, { error: e && e.message ? e.message : '上游不可达' });
  }
}
