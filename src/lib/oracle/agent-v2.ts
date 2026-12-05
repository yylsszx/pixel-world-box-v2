// ============ 神谕 Agent 引擎 v2（AI SDK 7 原生工具调用内核） ============
// 深度改造：用 Vercel AI SDK v7（ai@7 + @ai-sdk/openai-compatible + @ai-sdk/anthropic）
// 替换 v9 的「JSON-in-markdown 文本协议」工具循环——根除其三大痛点：
//   ① 工具调用不再靠模型手写 json 代码块（v9 解析器 v3 + 参数修复层 + 纠错回传 ~400 行
//     全部废弃）——原生 function calling，schema 进请求、调用协议由 SDK 保证；
//   ② 「夸了一顿没干活」幻觉链根除——SDK 驱动多步循环（stopWhen），模型无法伪造 tool_results；
//   ③ 多步执行协议级并行（toolCallConcurrency）+ 指数退避重试（maxRetries）+ 全链路 abort。
// 通道：
//   · direct：浏览器直连（CORS 友好端点：OpenAI/OpenRouter/Ollama 本地/多数聚合网关）；
//   · relay：中继后端 passthrough 透传模式（oracle-server ≥ v1.3.0——SSE 字节级转发，
//     协议无关，openai/anthropic 通吃；旧版中继自动回退 v9 兼容内核）。
// 不走 V2 的厂商（保持 v9 路径零回归）：builtin（z-ai-web-dev-sdk 服务端专属）/ local（transformers.js）。
// 消息约定：history 不含系统提示（V2 自行组装 system：buildSystemPrompt(native 变体)）。
import type { AgentChatMessage, OracleProviderConfig } from './types';
import type { AgentTurnResult, AgentTurnCallbacks, OracleToolEvent } from './agent';
import { AGENT_TOOLS, renderToolCatalog, type ToolArgDef, type ToolDef } from './tools';
import { WRITE_TOOLS } from './agent';
import { DANGEROUS_TOOLS, checkGrounding, groundingWarning, sanitizeAnswer, wantsReadOnly, withWorldDigest } from './guard';
import { stripToolBlocks } from './agent';
import { buildSystemPrompt } from './prompt';
import { executeOracleTool } from './bridge';
import { getEngine } from '@/store/gameStore';
import { normalizeRelayUrl } from './direct-client';

// ============ 一 · 工具目录 → SDK ToolSet（66 工具，零手写 schema） ============

/** ToolArgDef.type → JSON Schema 类型映射（object/string[] 走宽松形态 + desc 说明） */
function argToJsonSchema(ad: ToolArgDef): Record<string, unknown> {
  if (ad.enum) return { type: 'string', enum: ad.enum, description: ad.desc };
  switch (ad.type) {
    case 'number':
      return { type: 'number', description: ad.desc };
    case 'boolean':
      return { type: 'boolean', description: ad.desc };
    case 'string[]':
      return { type: 'array', items: { type: 'string' }, description: ad.desc };
    case 'object':
      // 引擎工具里 object 参数多为可嵌套条件/动作表达式——放宽为任意 JSON
      return { type: 'object', additionalProperties: true, description: ad.desc };
    default:
      return { type: 'string', description: ad.desc };
  }
}

/** ToolDef → JSON Schema（properties + required；additionalProperties 放行——引擎侧本就防御式解析） */
export function toolDefToJsonSchema(def: ToolDef): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [name, ad] of Object.entries(def.args)) {
    properties[name] = argToJsonSchema(ad);
    if (ad.required) required.push(name);
  }
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: true,
  };
}

export interface ToolSetHooks {
  /** 工具开始执行（受理即上报——UI 挂起芯片；执行体内同步触发，保证先于结果） */
  onCall?: (call: { id: string; name: string; args: Record<string, unknown> }) => void;
  /** 单工具执行完毕（成败都上报） */
  onResult?: (call: { id: string; name: string; args: Record<string, unknown> }, ok: boolean, summary: string) => void;
  /** 工具事件流（AgentTurnResult.toolEvents 同形状） */
  onEvent?: (ev: OracleToolEvent) => void;
  /** 成功回执的完整数据（落地校验的事实来源） */
  onFact?: (data: unknown) => void;
}

/** 结果摘要（面板工具卡同款；与 v9 summarizeResult 对齐） */
function briefOf(ok: boolean, data: unknown, error?: string): string {
  if (!ok) return `✗ ${error ?? '执行失败'}`;
  const s = JSON.stringify(data);
  return s.length > 220 ? s.slice(0, 220) + '…' : s;
}

/**
 * 把 66 个游戏工具包成 SDK ToolSet。execute 内部：
 *   受理上报 → executeOracleTool（活引擎零延迟）→ 事件上报 → 失败 throw（SDK 转成
 *   tool-error 回传模型自纠——v9 的「失败附参数回传」由协议层原生保证）。
 */
/** 权柄约束（v3 守卫）：只读轮拦截写工具；破坏性工具执行前取得用户确认 */
export interface ToolSetGuards {
  readOnly?: boolean;
  confirm?: (name: string, args: Record<string, unknown>) => Promise<boolean>;
}

export function buildOracleToolSet(hooks: ToolSetHooks = {}, guards: ToolSetGuards = {}): Record<string, unknown> {
  const set: Record<string, unknown> = {};
  for (const def of AGENT_TOOLS) {
    const inputSchema = toolDefToJsonSchema(def);
    set[def.name] = {
      description: def.desc,
      inputSchema,
      async execute(input: Record<string, unknown>) {
        const call = {
          id: `v2-${def.name}-${Math.random().toString(36).slice(2, 8)}`,
          name: def.name,
          args: (input ?? {}) as Record<string, unknown>,
        };
        hooks.onCall?.(call);
        let ok = false;
        let summary = '';
        let data: unknown = null;
        let error: string | undefined;
        try {
          if (guards.readOnly && WRITE_TOOLS.has(def.name)) {
            throw new Error(`【只读守卫】用户本轮要求只查询、不改动世界——写工具「${def.name}」已被拦截。请只用查询类工具回答。`);
          }
          if (DANGEROUS_TOOLS.has(def.name) && guards.confirm && !(await guards.confirm(def.name, call.args))) {
            throw new Error(`【用户拒绝】破坏性操作「${def.name}」未获造物主确认，已取消。`);
          }
          const eng = getEngine();
          const r = executeOracleTool(eng, def.name, call.args);
          ok = r.ok;
          data = r.data;
          error = r.error;
          summary = briefOf(r.ok, r.data, r.error);
        } catch (e) {
          // 引擎构造/桥层任何异常都折成干净的工具错误（SDK 转回模型自纠；绝不裸抛崩溃信息以外的栈）
          ok = false;
          error = e instanceof Error ? e.message : String(e);
          summary = briefOf(false, null, error);
        }
        if (ok) hooks.onFact?.(data);
        hooks.onEvent?.({ name: def.name, args: call.args, ok, summary });
        hooks.onResult?.(call, ok, summary);
        if (!ok) throw new Error(error || '工具执行失败');
        return data;
      },
    };
  }
  return set;
}

// ============ 二 · 模型工厂（openai-compatible / anthropic × direct / relay 透传） ============

/** openai 兼容 baseUrl 归一化：SDK 自拼 /chat/completions——剥用户误贴的完整端点与尾斜杠 */
function sdkOpenAIBaseUrl(baseUrl: string): string {
  let b = baseUrl.trim().replace(/\/*$/, '');
  if (b.endsWith('/chat/completions')) b = b.slice(0, -'/chat/completions'.length);
  return b;
}

/** anthropic baseUrl 归一化：SDK 自拼 /messages——归一到含 /v1 的根 */
function sdkAnthropicBaseUrl(baseUrl: string): string {
  let b = baseUrl.trim().replace(/\/*$/, '');
  if (b.endsWith('/v1/messages')) b = b.slice(0, -'/messages'.length);
  else if (!b.endsWith('/v1')) b = `${b}/v1`;
  return b;
}

/** 中继透传 fetch：SDK 的请求（url+headers+body）打包进 passthrough 信封 → 中继字节级转发 */
function makeRelayPassthroughFetch(relayEndpoint: string): typeof globalThis.fetch {
  return async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const headers: Record<string, string> = {};
    if (init?.headers) {
      const h = init.headers as Record<string, string> | Headers;
      if (h instanceof Headers) h.forEach((v, k) => { headers[k] = v; });
      else for (const [k, v] of Object.entries(h)) headers[k] = String(v);
    }
    return fetch(relayEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        passthrough: {
          url: String(url),
          headers,
          body: typeof init?.body === 'string' ? init.body : String(init?.body ?? ''),
        },
      }),
      signal: init?.signal,
    });
  };
}

export type V2Route =
  | { kind: 'direct' }
  | { kind: 'relay'; endpoint: string };

// ---- 中继能力探测（60s TTL：healthz 报 passthrough 即 v1.3+） ----

let relayProbeCache: { url: string; at: number; ok: boolean } | null = null;
const RELAY_PROBE_TTL = 60_000;

/** 探测中继是否支持 SDK 透传（oracle-server ≥ v1.3.0；旧版/不可达 → false，走 v9 兼容路径） */
export async function probeRelaySdkSupport(relayUrl: string, now = Date.now()): Promise<boolean> {
  const cached = relayProbeCache;
  if (cached && cached.url === relayUrl && now - cached.at < RELAY_PROBE_TTL) return cached.ok;
  let ok = false;
  try {
    const root = relayUrl.trim().replace(/\/*$/, '').replace(/\/api\/oracle\/agent$/, '');
    const res = await fetch(`${root}/healthz`, { cache: 'no-store' });
    if (res.ok) {
      const j = (await res.json()) as { passthrough?: boolean; version?: string };
      ok = j?.passthrough === true || (typeof j?.version === 'string' && /^([1-9]\d*|[1-9]\d\d|[2-9])\./.test(j.version) && versionAtLeast(j.version, '1.3.0'));
    }
  } catch {
    ok = false;
  }
  relayProbeCache = { url: relayUrl, at: now, ok };
  return ok;
}

function versionAtLeast(v: string, min: string): boolean {
  const a = v.split('.').map((x) => Number.parseInt(x, 10) || 0);
  const b = min.split('.').map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return true;
}

/** V2 可用性判定：厂商面（openai/anthropic）× 通道面（direct 或 中继透传） */
export async function resolveV2Route(provider: OracleProviderConfig): Promise<V2Route | null> {
  if (provider.kind !== 'openai' && provider.kind !== 'anthropic') return null;
  const relay = provider.relayUrl?.trim();
  if (relay) {
    if (await probeRelaySdkSupport(relay)) return { kind: 'relay', endpoint: normalizeRelayUrl(relay) };
    return null; // 旧版中继：v9 兼容路径（线协议不变，零回归）
  }
  return { kind: 'direct' };
}

/** 解析 LanguageModel（通道定制 fetch；永不 throw——错误折进返回的启动失败信息） */
async function resolveModel(
  provider: OracleProviderConfig,
  route: V2Route,
): Promise<{ model: unknown; err: string }> {
  try {
    if (provider.kind === 'anthropic') {
      const { createAnthropic } = await import('@ai-sdk/anthropic');
      const anthropic = createAnthropic({
        baseURL: sdkAnthropicBaseUrl(provider.baseUrl ?? ''),
        apiKey: provider.apiKey ?? '',
        headers: {
          // 浏览器直连官方端点必需（v9 同款头）；经中继透传时由上游侧消费
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        ...(route.kind === 'relay' ? { fetch: makeRelayPassthroughFetch(route.endpoint) } : {}),
      });
      return { model: anthropic(provider.model ?? ''), err: '' };
    }
    const { createOpenAICompatible } = await import('@ai-sdk/openai-compatible');
    const oc = createOpenAICompatible({
      name: provider.label || 'openai-compatible',
      baseURL: sdkOpenAIBaseUrl(provider.baseUrl ?? ''),
      ...(provider.apiKey?.trim() ? { apiKey: provider.apiKey } : {}),
      ...(route.kind === 'relay' ? { fetch: makeRelayPassthroughFetch(route.endpoint) } : {}),
    });
    return { model: oc(provider.model ?? ''), err: '' };
  } catch (e) {
    return { model: null, err: e instanceof Error ? e.message : String(e) };
  }
}

// ============ 三 · 主回合（streamText 多步循环 + fullStream 消费） ============

export type AgentTurnResultV2 = AgentTurnResult & { engine: 'v2'; route: V2Route['kind'] };

/** history → SDK ModelMessage（系统提示由 V2 自组；user/assistant 交替原样直传） */
function toModelMessages(history: AgentChatMessage[]): Array<{ role: 'user' | 'assistant'; content: string }> {
  return history
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({ role: m.role, content: m.content }));
}

/**
 * V2 主回合：一次 streamText 调用 = 完整多步工具循环（SDK 驱动，stopWhen 上限 40 步）。
 * 永不 throw——错误折进 result.error。UI 契约与 v9 对齐（onDelta/onToolCalls/onToolResult）。
 */
export async function runOracleAgentTurnV2(
  provider: OracleProviderConfig,
  history: AgentChatMessage[],
  cb: AgentTurnCallbacks = {},
): Promise<AgentTurnResultV2> {
  const route = await resolveV2Route(provider);
  if (!route) {
    return {
      content: '', toolEvents: [], turns: 0,
      error: 'V2 内核不可用（厂商或通道不支持）——应回退 v9 兼容内核',
      engine: 'v2', route: 'direct',
    };
  }
  const { model, err: modelErr } = await resolveModel(provider, route);
  if (!model) {
    return { content: '', toolEvents: [], turns: 0, error: modelErr, engine: 'v2', route: route.kind };
  }

  const ai = await import('ai');

  // —— 工具集（事件钩子直连面板回调；受理先于结果，UI 挂起芯片不会错序） ——
  const toolEvents: OracleToolEvent[] = [];
  const factResults: Array<{ ok: boolean; data: unknown }> = [];
  const tools: Record<string, unknown> = {};
  const rawSet = buildOracleToolSet({
    onCall: (call) => cb.onToolCalls?.([{ id: call.id, name: call.name, args: call.args }]),
    onResult: (call, ok, summary) => {
      cb.onToolResult?.(
        { id: call.id, name: call.name, args: call.args },
        { id: call.id, ok, data: null, error: ok ? undefined : summary },
      );
    },
    onEvent: (ev) => toolEvents.push(ev),
    onFact: (data) => factResults.push({ ok: true, data }),
  }, {
    readOnly: wantsReadOnly([...history].reverse().find((m) => m.role === 'user')?.content ?? ''),
    confirm: cb.confirmTool,
  });
  // jsonSchema() 包装：ToolDef 目录 → SDK Schema（与 FlexibleSchema 契约对齐）
  for (const [name, t] of Object.entries(rawSet)) {
    const spec = t as { description: string; inputSchema: Record<string, unknown>; execute: (input: Record<string, unknown>) => Promise<unknown> };
    tools[name] = ai.tool({
      description: spec.description,
      inputSchema: ai.jsonSchema<Record<string, unknown>>(spec.inputSchema as import('ai').JSONSchema7),
      execute: spec.execute,
    });
  }

  // —— 步骤分割：中间步文本进过程流，末步文本 = 最终回答（v9 同语义） ——
  let stepText = '';
  let stepReason = '';
  const stepTexts: string[] = [];
  let reasoning = '';
  let turns = 0;
  let streamError = '';
  let finishReason = '';
  let stoppedByCondition = false;

  try {
    const result = ai.streamText({
      model: model as Parameters<typeof ai.streamText>[0]['model'],
      // v3 守卫：本轮世界实况注入系统提示（事实锚）
      system: withWorldDigest(buildSystemPrompt(renderToolCatalog(), { nativeTools: true }), getEngine()),
      messages: toModelMessages(history),
      tools: tools as Parameters<typeof ai.streamText>[0]['tools'],
      toolChoice: 'auto' as Parameters<typeof ai.streamText>[0]['toolChoice'],
      stopWhen: ai.stepCountIs(40),
      toolCallConcurrency: 4,
      maxOutputTokens: 6000,
      ...(typeof provider.temperature === 'number' ? { temperature: provider.temperature } : {}),
      abortSignal: cb.signal,
      maxRetries: 2,
    });

    for await (const part of result.fullStream) {
      const p = part as { type: string; text?: string; error?: unknown; finishReason?: string; stoppedBy?: string };
      switch (p.type) {
        case 'text-delta':
          if (p.text) {
            stepText += p.text;
            cb.onDelta?.({ text: p.text });
          }
          break;
        case 'reasoning-delta':
          if (p.text) {
            stepReason += p.text;
            cb.onDelta?.({ reason: p.text });
          }
          break;
        case 'start-step':
          if (stepText.trim()) stepTexts.push(stepText);
          if (stepReason) reasoning += (reasoning ? '\n' : '') + stepReason;
          stepText = '';
          stepReason = '';
          turns++;
          break;
        case 'finish-step':
          break;
        case 'finish':
          finishReason = String(p.finishReason ?? '');
          stoppedByCondition = p.stoppedBy === 'stop-condition';
          break;
        case 'error':
          streamError = p.error instanceof Error ? p.error.message : String(p.error);
          break;
        default:
          break; // tool-call/tool-result 已由执行体钩子上报（并发下顺序更稳）
      }
    }
    if (stepText.trim()) stepTexts.push(stepText);
    if (stepReason) reasoning += (reasoning ? '\n' : '') + stepReason;

    // —— 最终回答：末个非空步；步数封顶被截断时标注 ——
    let content = '';
    for (let i = stepTexts.length - 1; i >= 0; i--) {
      if (stepTexts[i].trim()) { content = stepTexts[i].trim(); break; }
    }
    if (stoppedByCondition && content) {
      content += '\n\n> ⚠ 工具循环已达 40 步安全上限，以上为当前进度的总结——可继续下达指令接续。';
    }
    // v3 守卫：清洗协议泄漏 + 落地校验（回答里的国名 / 大数字须对得上本轮工具回执）
    if (content) {
      content = sanitizeAnswer(content, stripToolBlocks(content));
      const verdict = checkGrounding(content, factResults);
      if (!verdict.ok) content += groundingWarning(verdict.suspects);
    }
    if (!content && streamError) {
      return { content: '', toolEvents, turns, error: streamError, reasoning, engine: 'v2', route: route.kind };
    }
    if (!content && !streamError && toolEvents.length === 0) {
      return { content: '', toolEvents, turns, error: '模型未返回任何内容', reasoning, engine: 'v2', route: route.kind };
    }
    return {
      content,
      toolEvents,
      turns,
      error: streamError || undefined,
      reasoning: reasoning || undefined,
      engine: 'v2',
      route: route.kind,
    };
  } catch (e) {
    if (cb.signal?.aborted || (e instanceof DOMException && e.name === 'AbortError') || (e instanceof Error && e.name === 'AbortError')) {
      let partial = '';
      for (let i = stepTexts.length - 1; i >= 0; i--) {
        if (stepTexts[i].trim()) { partial = stepTexts[i].trim(); break; }
      }
      if (!partial && stepText.trim()) partial = stepText.trim();
      return { content: partial, toolEvents, turns, error: '已中止', reasoning, engine: 'v2', route: route.kind };
    }
    return {
      content: '',
      toolEvents,
      turns,
      error: e instanceof Error ? e.message : String(e),
      reasoning,
      engine: 'v2',
      route: route.kind,
    };
  }
}
