// POST /api/oracle/agent —— AgentRequestBody → 统一 SSE（{"r"|"t"|"err"} + [DONE]）
// GET → 405（前端 probeSiteBackend 以 405 识别「后端在」——线协议契约，不可省略）
import { jsonBody, parseAndValidateAgent, resolveProvider, runAgentSse } from '../../_lib.js';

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
  const v = parseAndValidateAgent(body);
  if (v.error) return jsonBody(400, { error: v.error });
  const resolved = resolveProvider(v.provider, env);
  if (resolved.error) return jsonBody(400, { error: resolved.error });
  return runAgentSse(env, request, resolved, v.messages);
}
