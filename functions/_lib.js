// ============ PWB 神谕后端 · Pages Functions 共享库 ============
// 由 cloudflare/worker.js v3.0（Workers 全功能形态）移植到 Pages Functions 目录模式：
//   · 仅 /api/* 与 /healthz 走函数——静态游戏资源零函数开销（大陆可流畅访问的硬约束）
//   · 域名保持 pixel-world-box.pages.dev（workers.dev 大陆被墙，绝不使用）
// 设计铁律与 worker.js 一致：
//   ① 零 npm 依赖——纯 Web 标准 API
//   ② 与 oracle-server / Next 路由多端同一线协议（{"r"|"t"|"err"} + [DONE]）
//   ③ apiKey 只经内存转发，绝不写日志；错误信息不回显密钥
//   ④ CORS 全放行（跨站中继用法：GitHub Pages 前端可把本站填进「中继后端」）
//   ⑤ 服务端默认厂商注入：DEFAULT_OPENAI_API_KEY/_BASE_URL/_MODEL 任一配置即优先于
//     Workers AI（部署者显式配的更好模型 > 免费兜底）
//   ⑥ Workers AI 接活：binding AI 可用时 builtin 厂商零配置获得真 AI（免费 10k neurons/日）

export const VERSION = 'pages-1.0.0';
export const TIMEOUT_MS = 120_000;
export const MAX_MESSAGES = 64;
export const MAX_CONTENT_CHARS = 24_000;
export const CIV_BRAIN_DIMS = ['war', 'build', 'farm', 'trade', 'sea', 'faith'];
// 默认模型：glm-4.7-flash（智谱 GLM 閃存档）——中文最强档免费可用，且仅 ~5.5 neurons/M tokens
// （llama-3.1-8b 已于 2026-05-30 弃用；glm-5.3/llama-3.3-70b 等免费计划不可用，实测见 worklog v1.0.0）
export const AI_MODEL_DEFAULT = '@cf/zai-org/glm-4.7-flash';
export const AI_TIMEOUT_MS = 45_000;
export const SAVE_PAYLOAD_MAX = 2_000_000;
export const SAVE_SLOTS_MAX = 100;
export const DEVICE_RE = /^pwb-[a-z0-9]{16,32}$/;
export const CHRON_EVENTS_MAX = 48;

// ============ 应答工具 ============

export const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Authorization, x-api-key, anthropic-version, anthropic-dangerous-direct-browser-access',
  'Access-Control-Max-Age': '86400',
};

export const SSE_HEADERS = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  'X-Accel-Buffering': 'no',
  ...CORS_HEADERS,
};

export function jsonBody(code, obj) {
  return new Response(JSON.stringify(obj), {
    status: code,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS },
  });
}

export const sse = (obj) => `data: ${JSON.stringify(obj)}\n\n`;

/** 把 async run(send) 包成 SSE 应答：错误 → err 事件，末尾恒发 [DONE]（与 oracle-server 同行为） */
export function sseResponse(request, run) {
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  const send = (obj) => writer.write(enc.encode(sse(obj)));
  (async () => {
    try {
      await run(send);
    } catch (e) {
      try {
        await send({ err: e && e.message ? e.message : String(e) });
      } catch {
        /* 客户端已断开 */
      }
    }
    try {
      await writer.write(enc.encode('data: [DONE]\n\n'));
      await writer.close();
    } catch {
      /* 已断开 */
    }
  })();
  return new Response(readable, { headers: SSE_HEADERS });
}

// ============ 通用工具 ============

export function jsonRec(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null;
}

/** 非 2xx → 含状态码与响应体摘要（截断 300 字）的错误 */
export async function describeBadResponse(label, res) {
  let text = '';
  try {
    text = await res.text();
  } catch {
    /* ignore */
  }
  if (text.length > 300) text = `${text.slice(0, 300)}…`;
  return `[${label}] HTTP ${res.status}${text ? `：${text}` : '（空响应体）'}`;
}

/** 120s 超时 + 客户端断开联动 */
export function upstreamSignal(request) {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  if (typeof AbortSignal.any === 'function' && request.signal) return AbortSignal.any([request.signal, timeout]);
  return request.signal || timeout;
}

// ============ 服务端默认厂商注入（专业后端核心：密钥不进前端） ============

export function hasDefaultProvider(env) {
  return typeof env.DEFAULT_OPENAI_API_KEY === 'string' && env.DEFAULT_OPENAI_API_KEY.trim().length > 0;
}

export function hasWorkersAI(env) {
  return !!(env && env.AI && typeof env.AI.run === 'function');
}

export function hasSaveKV(env) {
  return !!(env && env.SAVES_KV && typeof env.SAVES_KV.put === 'function');
}

/**
 * 请求侧 provider → 有效上游 provider。
 * - builtin：优先服务端默认厂商组（部署者显式配置的更好模型）> Workers AI 免费兜底；都无 → error。
 * - workers-ai：显式选择 Workers AI，无 binding → error。
 * - openai：apiKey/baseUrl/model 任一空 → 用 env 默认三元组补全。
 * - anthropic：透传。
 */
export function resolveProvider(p, env) {
  const kind = String(p.kind ?? '');
  const base = {
    kind,
    label: typeof p.label === 'string' ? p.label : '',
    baseUrl: typeof p.baseUrl === 'string' ? p.baseUrl : '',
    apiKey: typeof p.apiKey === 'string' ? p.apiKey : '',
    model: typeof p.model === 'string' ? p.model : '',
    temperature: typeof p.temperature === 'number' ? p.temperature : undefined,
  };
  const dKey = typeof env.DEFAULT_OPENAI_API_KEY === 'string' ? env.DEFAULT_OPENAI_API_KEY.trim() : '';
  const dUrl = typeof env.DEFAULT_OPENAI_BASE_URL === 'string' ? env.DEFAULT_OPENAI_BASE_URL.trim() : '';
  const dModel = typeof env.DEFAULT_OPENAI_MODEL === 'string' ? env.DEFAULT_OPENAI_MODEL.trim() : '';
  if (kind === 'builtin') {
    if (dKey) {
      return {
        kind: 'openai',
        label: base.label || '服务端默认厂商',
        baseUrl: base.baseUrl || dUrl,
        apiKey: dKey,
        model: base.model || dModel,
        temperature: base.temperature,
      };
    }
    if (hasWorkersAI(env)) {
      return { kind: 'workers-ai', label: 'Cloudflare Workers AI', model: base.model || AI_MODEL_DEFAULT };
    }
    return {
      error:
        '本部署未启用内置模型（Workers AI 绑定与服务端默认厂商密钥均未配置）——' +
        '可在「厂商接入」改选 DeepSeek / Kimi / 通义千问（大陆浏览器直连，填 Key 即用）或本地模型；' +
        '部署者可在 Cloudflare Pages 项目设置中配置 AI 绑定或 DEFAULT_OPENAI_* 环境变量',
    };
  }
  if (kind === 'workers-ai') {
    if (!hasWorkersAI(env)) return { error: '本部署未绑定 Workers AI（binding AI 未配置）' };
    return { kind: 'workers-ai', label: base.label || 'Cloudflare Workers AI', model: base.model || AI_MODEL_DEFAULT };
  }
  if (kind === 'openai') {
    return {
      ...base,
      baseUrl: base.baseUrl || dUrl,
      apiKey: base.apiKey || dKey,
      model: base.model || dModel,
    };
  }
  return base; // anthropic 透传
}

// ============ SSE 上游泵 ============

export async function pumpOpenAILines(upstream, send) {
  const reader = upstream.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let gotAny = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const rec = jsonRec(JSON.parse(payload));
        const choices = rec && Array.isArray(rec.choices) ? rec.choices : [];
        const first = jsonRec(choices[0]);
        const delta = jsonRec(first?.delta) ?? jsonRec(first?.message) ?? {};
        const reasoning =
          typeof delta.reasoning_content === 'string'
            ? delta.reasoning_content
            : typeof delta.reasoning === 'string'
              ? delta.reasoning
              : '';
        if (reasoning) {
          gotAny = true;
          send({ r: reasoning });
        }
        if (typeof delta.content === 'string' && delta.content) {
          gotAny = true;
          send({ t: delta.content });
        }
      } catch {
        /* 心跳/注释行 */
      }
    }
  }
  return gotAny;
}

export async function pumpAnthropicLines(upstream, label, send) {
  const reader = upstream.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let gotAny = false;
  outer: for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let rec;
      try {
        rec = jsonRec(JSON.parse(payload));
      } catch {
        continue;
      }
      if (!rec) continue;
      const type = typeof rec.type === 'string' ? rec.type : '';
      if (type === 'content_block_delta') {
        const d = jsonRec(rec.delta) ?? {};
        const thinking = typeof d.thinking === 'string' ? d.thinking : '';
        const text = typeof d.text === 'string' ? d.text : '';
        if (thinking) {
          gotAny = true;
          send({ r: thinking });
        }
        if (text) {
          gotAny = true;
          send({ t: text });
        }
      } else if (type === 'error') {
        const errRec = jsonRec(rec.error);
        const msg = errRec && typeof errRec.message === 'string' ? errRec.message : '上游错误';
        throw new Error(`[${label}] ${msg}`);
      } else if (type === 'message_stop') {
        break outer;
      }
    }
  }
  if (!gotAny) send({ err: `[${label}] 流式响应为空` });
}

// ============ Workers AI 通道 ============

export function toWorkersAIMessages(messages) {
  const sys = messages[0]?.role === 'assistant' ? messages[0].content : '';
  const rest = messages[0]?.role === 'assistant' ? messages.slice(1) : messages.slice();
  return { sys, messages: rest };
}

/** 单条 SSE/完成记录 → 双格式提取（legacy {"response"} 与 OpenAI chunk delta.content/reasoning_content）→ send */
function pumpWorkersAIRecord(rec, send) {
  if (!rec) return false;
  let gotAny = false;
  // 形态一（legacy）：{"response":"…"}
  if (typeof rec.response === 'string' && rec.response) {
    gotAny = true;
    send({ t: rec.response });
  }
  // 形态二（OpenAI 风格，glm-4.7-flash / qwen3.8 / gpt-oss 等 2026 新目录）：choices[0].delta/message
  const choices = Array.isArray(rec.choices) ? rec.choices : [];
  const first = jsonRec(choices[0]);
  const delta = jsonRec(first?.delta) ?? jsonRec(first?.message) ?? {};
  const reasoning =
    typeof delta.reasoning_content === 'string'
      ? delta.reasoning_content
      : typeof delta.reasoning === 'string'
        ? delta.reasoning
        : '';
  if (reasoning) {
    gotAny = true;
    send({ r: reasoning });
  }
  if (typeof delta.content === 'string' && delta.content) {
    gotAny = true;
    send({ t: delta.content });
  }
  return gotAny;
}

/** 流式：AI.run(model, {messages, stream:true}) → SSE（双格式）或完成对象（绑定不走 SSE 的形态） */
export async function streamWorkersAI(env, provider, messages, send) {
  const label = provider.label || 'Workers AI';
  const { sys, messages: rest } = toWorkersAIMessages(messages);
  const full = sys ? [{ role: 'system', content: sys }, ...rest] : rest;
  const runPromise = env.AI.run(provider.model || AI_MODEL_DEFAULT, {
    messages: full,
    stream: true,
  });
  const aiRes = await Promise.race([
    runPromise,
    new Promise((_, rej) => setTimeout(() => rej(new Error(`[${label}] 生成超时（45s）`)), AI_TIMEOUT_MS)),
  ]);
  if (!aiRes) throw new Error(`[${label}] Workers AI 无响应（可能超出每日免费配额）`);
  // 流体识别：①绑定直接返回 ReadableStream 本体（2026 新目录模型如 glm-4.7-flash）
  //          ②Response 形态（.body 为流，旧目录模型）③完成对象（无流）
  let stream = null;
  if (typeof ReadableStream !== 'undefined' && aiRes instanceof ReadableStream) stream = aiRes;
  else if (aiRes.body instanceof ReadableStream) stream = aiRes.body;
  // 形态 A：直接是完成对象（无流体）——一次性全量发
  if (!stream) {
    const ok = pumpWorkersAIRecord(jsonRec(aiRes) ?? null, send);
    if (!ok) {
      let shape = '';
      try {
        shape = JSON.stringify(aiRes).slice(0, 400);
      } catch {
        shape = `keys=${Object.keys(aiRes ?? {}).join(',')}`;
      }
      throw new Error(`[${label}] Workers AI 无输出（DEBUG shape: ${shape}）`);
    }
    return;
  }
  // 形态 B：SSE 行流
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let gotAny = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        if (pumpWorkersAIRecord(jsonRec(JSON.parse(payload)), send)) gotAny = true;
      } catch {
        /* 心跳行 */
      }
    }
  }
  if (!gotAny) send({ err: `[${label}] 流式响应为空（可能超出每日免费配额，明日恢复）` });
}

/** 非流式：AI.run(model, {messages, stream:false}) → 文本（双格式：{response} | {choices[0].message.content}）
 *  （civ-brain / decide / chronicle 共用） */
export async function runWorkersAIOnce(env, model, messages, timeoutMs) {
  const { sys, messages: rest } = toWorkersAIMessages(messages);
  const full = sys ? [{ role: 'system', content: sys }, ...rest] : rest;
  const out = await Promise.race([
    env.AI.run(model || AI_MODEL_DEFAULT, { messages: full }),
    new Promise((_, rej) => setTimeout(() => rej(new Error('Workers AI 生成超时')), timeoutMs || AI_TIMEOUT_MS)),
  ]);
  if (!out) throw new Error('Workers AI 无输出（可能超出每日免费配额）');
  if (typeof out.response === 'string' && out.response) return out.response; // legacy 形态
  const msg = jsonRec(Array.isArray(out.choices) ? out.choices[0] : null)?.message;
  const content = typeof msg?.content === 'string' ? msg.content : '';
  if (!content) throw new Error('Workers AI 无输出（可能超出每日免费配额，或模型已弃用）');
  return content;
}

// ============ 厂商通道（与 oracle-server streamOpenAI/streamAnthropic 同参） ============

export function normalizeOpenAIUrl(baseUrl) {
  const base = baseUrl.trim().replace(/\/+$/, '');
  if (base.endsWith('/chat/completions')) return base;
  return `${base}/chat/completions`;
}

export function normalizeAnthropicUrl(baseUrl) {
  const base = baseUrl.trim().replace(/\/+$/, '');
  if (base.endsWith('/v1/messages')) return base;
  if (base.endsWith('/v1')) return `${base}/messages`;
  return `${base}/v1/messages`;
}

/** messages[0]（assistant 系统提示）→ system 顶层 + user/assistant 交替 */
export function toAnthropicPayload(messages) {
  const system = messages[0]?.role === 'assistant' ? messages[0].content : '';
  const rest = messages[0]?.role === 'assistant' ? messages.slice(1) : messages.slice();
  const merged = [];
  for (const m of rest) {
    const last = merged[merged.length - 1];
    if (last && last.role === m.role) last.content = `${last.content}\n\n${m.content}`;
    else merged.push({ role: m.role, content: m.content });
  }
  if (merged.length === 0) throw new Error('[anthropic] 除系统提示词外至少需要一条消息');
  if (merged[0].role === 'assistant') merged.unshift({ role: 'user', content: '（开始）' });
  return { system, messages: merged };
}

export async function streamOpenAI(provider, messages, send, signal) {
  const label = provider.label || provider.model || 'openai';
  if (!provider.baseUrl) throw new Error(`[${label}] 缺少 baseUrl（且服务端未配置默认厂商）`);
  if (!provider.model) throw new Error(`[${label}] 缺少 model（且服务端未配置默认厂商）`);
  const payload = { model: provider.model, messages, stream: true, max_tokens: 6000 };
  if (typeof provider.temperature === 'number') payload.temperature = provider.temperature;
  const headers = { 'Content-Type': 'application/json' };
  if (provider.apiKey) headers.Authorization = `Bearer ${provider.apiKey}`; // Ollama 等本地端点可无密钥
  const res = await fetch(normalizeOpenAIUrl(provider.baseUrl), {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) throw new Error(await describeBadResponse(label, res));
  if (!res.body) throw new Error(`[${label}] 响应无流式体`);
  const gotAny = await pumpOpenAILines(res.body, send);
  if (!gotAny) send({ err: `[${label}] 流式响应为空` });
}

export async function streamAnthropic(provider, messages, send, signal) {
  const label = provider.label || provider.model || 'anthropic';
  if (!provider.baseUrl) throw new Error(`[${label}] 缺少 baseUrl`);
  if (!provider.model) throw new Error(`[${label}] 缺少 model`);
  if (!provider.apiKey) throw new Error(`[${label}] 缺少 apiKey`);
  const { system, messages: merged } = toAnthropicPayload(messages);
  const payload = { model: provider.model, max_tokens: 8192, stream: true, system, messages: merged };
  if (typeof provider.temperature === 'number') payload.temperature = provider.temperature;
  const res = await fetch(normalizeAnthropicUrl(provider.baseUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': provider.apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) throw new Error(await describeBadResponse(label, res));
  if (!res.body) throw new Error(`[${label}] 响应无流式体`);
  await pumpAnthropicLines(res.body, label, send);
}

/** 统一非流式收全量文本（civ-brain/decide/chronicle 的 openai/anthropic 通道共用） */
export async function collectStreamText(resolved, messages, timeoutMs) {
  let text = '';
  let streamErr = '';
  const send = (ev) => {
    if (ev && typeof ev.t === 'string') text += ev.t;
    if (ev && typeof ev.err === 'string' && !text) streamErr = ev.err;
  };
  const sig = AbortSignal.timeout(timeoutMs);
  await Promise.race([
    (async () => {
      if (resolved.kind === 'anthropic') await streamAnthropic(resolved, messages, send, sig);
      else await streamOpenAI(resolved, messages, send, sig);
    })(),
    new Promise((_, rej) => setTimeout(() => rej(new Error('外脑超时')), timeoutMs)),
  ]);
  if (!text) throw new Error(streamErr || '外脑无输出');
  return text;
}

// ============ /api/oracle/agent 校验面（与 Next 路由 / oracle-server 同规则） ============

export function parseAndValidateAgent(body) {
  const v = jsonRec(body);
  if (!v) return { error: '请求体须为 JSON 对象' };
  const provider = jsonRec(v.provider);
  if (!provider) return { error: 'provider.kind 必须是 builtin / workers-ai / openai / anthropic' };
  const kind = String(provider.kind ?? '');
  if (kind !== 'builtin' && kind !== 'workers-ai' && kind !== 'openai' && kind !== 'anthropic') {
    return { error: 'provider.kind 必须是 builtin / workers-ai / openai / anthropic' };
  }
  const rawMsgs = Array.isArray(v.messages) ? v.messages : [];
  if (rawMsgs.length === 0) return { error: 'messages 不能为空' };
  const first = jsonRec(rawMsgs[0]);
  if (!first || first.role !== 'assistant' || typeof first.content !== 'string' || !first.content.trim()) {
    return { error: 'messages[0] 必须是承载系统提示词的 assistant 消息（buildSystemPrompt 产物）' };
  }
  for (const m of rawMsgs) {
    const rec = jsonRec(m);
    if (!rec || (rec.role !== 'user' && rec.role !== 'assistant') || typeof rec.content !== 'string' || !rec.content.trim()) {
      return { error: 'messages 每条须为 {role:"user"|"assistant", content:非空字符串}' };
    }
  }
  const messages =
    rawMsgs.length <= MAX_MESSAGES
      ? rawMsgs.map((m) => ({ role: m.role, content: m.content.slice(0, MAX_CONTENT_CHARS) }))
      : [
          { role: rawMsgs[0].role, content: rawMsgs[0].content.slice(0, MAX_CONTENT_CHARS) },
          ...rawMsgs.slice(-(MAX_MESSAGES - 1)).map((m) => ({ role: m.role, content: m.content.slice(0, MAX_CONTENT_CHARS) })),
        ];
  return { provider, messages };
}

/** 神谕 agent 主端点的统一 SSE 执行体（agent.js 路由共用） */
export async function runAgentSse(env, request, resolved, messages) {
  const signal = upstreamSignal(request);
  return sseResponse(request, async (send) => {
    if (resolved.kind === 'workers-ai') await streamWorkersAI(env, resolved, messages, send);
    else if (resolved.kind === 'anthropic') await streamAnthropic(resolved, messages, send, signal);
    else await streamOpenAI(resolved, messages, send, signal);
  });
}

// ============ /api/civ-brain 非流式决策 ============

export function civBrainMessages(civ, persona) {
  const sys = [
    '你是像素沙盒世界中一个文明的「中枢核心」——这个文明唯一的超级决策智能体。',
    '你以王国的整体存续与繁荣为唯一目标，基于国情与禀性做出本年度国策决断。',
    '你只输出一个 JSON 对象，禁止任何其它文本、markdown 代码块或解释。格式：',
    '{"personaPatch":{"war":0.55,"farm":0.7},"note":"一句话决策纪要"}',
    '规则：',
    '1. personaPatch 每维都是 0-1 数字（war 好战 / build 筑城 / farm 重农 / trade 通商 / sea 向海 / faith 虔信），只需给出想调整的维度，每维相对当前值变动幅度 ≤0.2。',
    '2. note：不超过 40 字的中文决策纪要（以该王国的口吻，如「粮仓将罄，举国恳田，暂休刀兵」）。',
    `3. 当前人格六维：${JSON.stringify(persona ?? {})}`,
    `4. 本年度国情速报：${JSON.stringify(civ ?? {})}`,
  ].join('\n');
  return [
    { role: 'assistant', content: sys },
    { role: 'user', content: '请做出本年度的中枢决策（只输出 JSON）。' },
  ];
}

export function extractCivJson(text) {
  const s = text.indexOf('{');
  if (s < 0) return null;
  let depth = 0;
  for (let i = s; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(s, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

// ============ /api/agent/decide 结构化决策 ============

export const DECIDE_FIELDS = {
  stance: ['expand', 'defend', 'turtle'],
  build_focus: ['farm', 'house', 'tower', 'harbor', 'market', 'wall', 'none'],
};

export function decideMessages(civ, world, actions) {
  const sys = [
    '你是像素沙盒世界中一个文明的「中枢核心」，基于国情与列出的可行动清单，做出本年度的宏观数字国策。',
    '你只输出一个 JSON 对象，禁止任何其它文本、markdown 代码块或解释。格式：',
    '{"decisions":{...},"note":"一句话决策纪要"}',
    'decisions 中每个字段都是可选的，只输出你决定调整的：',
    '- stance：外交姿态，"expand"扩张 | "defend"防御 | "turtle"闭守',
    '- build_focus：建设优先，"farm"|"house"|"tower"|"harbor"|"market"|"wall"|"none"',
    '- war_target：宣战目标的王国编号（数字）或 null（须是敌对清单中列出的编号）',
    '- peace_offer：求和目标的王国编号或 null（须是交战清单中列出的编号）',
    '- alliance_target：结盟目标的王国编号或 null',
    '- migration：迁徙方向 0-7（0=北，2=东，4=南，6=西，余对角）或 null',
    '规则：note 不超过 40 字中文（以该王国的口吻）；只依据国情做出最有利于存续与繁荣的选择。',
    `可行动清单（敌对/交战/可结盟王国编号，均为数字数组）：${JSON.stringify(actions ?? {})}`,
    `本年度国情速报：${JSON.stringify(civ ?? {})}`,
    `世界形势：${JSON.stringify(world ?? {})}`,
  ].join('\n');
  return [
    { role: 'assistant', content: sys },
    { role: 'user', content: '请做出本年度的结构化国策（只输出 JSON）。' },
  ];
}

export function validateDecide(raw, actions) {
  const src = jsonRec(raw) ?? {};
  const d = jsonRec(src.decisions) ?? {};
  const out = {};
  for (const [field, allowed] of Object.entries(DECIDE_FIELDS)) {
    if (d[field] !== undefined && d[field] !== null && allowed.includes(d[field])) out[field] = d[field];
  }
  const idFields = ['war_target', 'peace_offer', 'alliance_target'];
  for (const f of idFields) {
    const v = d[f];
    if (v === null) {
      if (f in d) out[f] = null;
      continue;
    }
    if (typeof v === 'number' && Number.isInteger(v) && v >= 0) {
      const listName = f === 'war_target' ? 'enemies' : f === 'peace_offer' ? 'atWar' : 'canAlly';
      const list = Array.isArray(actions?.[listName]) ? actions[listName] : null;
      if (Array.isArray(list) && list.includes(v)) out[f] = v;
    }
  }
  if (typeof d.migration === 'number' && Number.isInteger(d.migration) && d.migration >= 0 && d.migration <= 7) {
    out.migration = d.migration;
  }
  const note = typeof src.note === 'string' ? src.note.slice(0, 80) : '';
  return { decisions: out, note };
}

// ============ /api/chronicle 编年史 ============

export function chronicleMessages(civName, events) {
  const sys = [
    '你是像素沙盒世界的编年史官，把一段王国的结构化大事记写成简练的编年史叙事。',
    '风格：如《史记》纪传体般凝练的中文，事件间用分号或句号衔接，不虚构大事记之外的内容。',
    `王国名：${civName || '无名王国'}`,
    `大事记（按时间序）：${JSON.stringify(events)}`,
    '输出 120-240 字的编年史正文，只输出正文，禁止解释与 markdown。',
  ].join('\n');
  return [
    { role: 'assistant', content: sys },
    { role: 'user', content: '请撰写这段编年史。' },
  ];
}

export function validateChronicleInput(rec) {
  const events = Array.isArray(rec?.events) ? rec.events : [];
  if (events.length === 0) return { error: 'events 不能为空' };
  if (events.length > CHRON_EVENTS_MAX) return { error: `events 超过上限 ${CHRON_EVENTS_MAX} 条` };
  const clean = [];
  for (const ev of events.slice(0, CHRON_EVENTS_MAX)) {
    const e = jsonRec(ev);
    if (!e) continue;
    clean.push({
      year: typeof e.year === 'number' ? e.year : 0,
      type: typeof e.type === 'string' ? e.type.slice(0, 40) : '',
      text: typeof e.text === 'string' ? e.text.slice(0, 160) : '',
    });
  }
  if (clean.length === 0) return { error: 'events 中没有合法条目' };
  return { events: clean, civName: typeof rec.civName === 'string' ? rec.civName.slice(0, 60) : '' };
}

// ============ /api/save/* 云存档（KV） ============

export const saveKey = (device, slot) => `save:${device}:${slot}`;
export const validateDevice = (device) => typeof device === 'string' && DEVICE_RE.test(device);
export const validateSlot = (slot) => Number.isInteger(slot) && slot >= 0 && slot < SAVE_SLOTS_MAX;
