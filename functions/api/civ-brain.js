// POST /api/civ-brain —— 中枢人格决策 {provider, civ, persona} → {personaPatch, note}（非流式收全量后提取 JSON）
import {
  CIV_BRAIN_DIMS,
  civBrainMessages,
  collectStreamText,
  extractCivJson,
  hasWorkersAI,
  jsonBody,
  jsonRec,
  resolveProvider,
  runWorkersAIOnce,
} from '../_lib.js';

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
  const provider = jsonRec(rec?.provider) ?? null;
  const kind = provider ? String(provider.kind) : 'builtin'; // 缺省 builtin（零配置直连内置模型）
  if (kind !== 'builtin' && kind !== 'workers-ai' && kind !== 'openai' && kind !== 'anthropic') {
    return jsonBody(400, { error: 'provider.kind 必须是 builtin / workers-ai / openai / anthropic' });
  }
  const resolved = resolveProvider(provider ?? { kind }, env);
  if (resolved.error) return jsonBody(400, { error: resolved.error });
  const messages = civBrainMessages(jsonRec(rec?.civ), jsonRec(rec?.persona));
  const CIV_TIMEOUT_MS = 15_000;
  try {
    const text =
      resolved.kind === 'workers-ai'
        ? await runWorkersAIOnce(env, resolved.model, messages, CIV_TIMEOUT_MS)
        : await collectStreamText(resolved, messages, CIV_TIMEOUT_MS);
    const obj = extractCivJson(text);
    if (!obj) return jsonBody(502, { error: '外脑未输出可解析的 JSON 决策' });
    const personaPatch = {};
    const raw = jsonRec(obj.personaPatch) ?? {};
    for (const dim of CIV_BRAIN_DIMS) {
      const dv = raw[dim];
      if (typeof dv === 'number' && Number.isFinite(dv)) personaPatch[dim] = Math.max(0.05, Math.min(0.95, dv));
    }
    const note = typeof obj.note === 'string' ? obj.note.slice(0, 80) : '';
    return jsonBody(200, { personaPatch, note });
  } catch (e) {
    return jsonBody(502, { error: e && e.message ? e.message : '上游不可达' });
  }
}
