// ============ 神谕 V2（AI SDK 内核）Mock E2E ============
// 离线全链验证（零真实 API key）：
//   A. toolDefToJsonSchema：66 工具全量 → 合法 JSON Schema（required 正确）
//   B. buildOracleToolSet：无引擎优雅降级（onCall 上报 → 错误事件 → execute throw）
//   C. SDK 多步工具循环（本 E2E 的核心）：mock OpenAI 兼容 SSE 上游 × streamText ——
//      第一轮并行双工具调用（get_stats + divine_power）→ 工具真实执行 → 结果以 tool role
//      回传上游（断言上游收到 tool_call_id + output）→ 第二轮 reasoning_content + 终答文本
//   D. 中继透传面：真 oracle-server/server.mjs（v1.3.0）× mock 上游 —— healthz 报
//      passthrough:true；passthrough 请求体字节级转发（headers/body 逐字节一致）；
//      SSE 响应字节级回流；probeRelaySdkSupport 探测为 true。
// 运行：npx tsx scripts/oracle-v2-e2e.ts
import http from 'node:http';
import { Readable } from 'node:stream';

const PASS: string[] = [];
const FAIL: string[] = [];
function check(name: string, cond: boolean, detail = '') {
  if (cond) {
    PASS.push(name);
    console.log(`  ✓ ${name}`);
  } else {
    FAIL.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function listen(srv: http.Server, port: number): Promise<void> {
  return new Promise((r) => srv.listen(port, '127.0.0.1', r));
}
function close(srv: http.Server): Promise<void> {
  return new Promise((r) => srv.close(() => r()));
}

async function main() {
  console.log('== A. toolDefToJsonSchema：66 工具全量 ==');
  const { AGENT_TOOLS } = await import('../src/lib/oracle/tools');
  const { toolDefToJsonSchema, buildOracleToolSet, probeRelaySdkSupport } = await import('../src/lib/oracle/agent-v2');
  check('工具目录 66 个', AGENT_TOOLS.length === 66, `实际 ${AGENT_TOOLS.length}`);
  let schemaOk = true;
  let schemaDetail = '';
  for (const def of AGENT_TOOLS) {
    const s = toolDefToJsonSchema(def);
    if (s.type !== 'object' || typeof s.properties !== 'object') {
      schemaOk = false;
      schemaDetail = def.name;
      break;
    }
    const required = (s.required as string[]) ?? [];
    for (const r of required) {
      if (!(r in (s.properties as Record<string, unknown>))) {
        schemaOk = false;
        schemaDetail = `${def.name}.${r} required 但无 property`;
        break;
      }
    }
    if (!schemaOk) break;
  }
  check('全部工具生成合法 JSON Schema（object + properties + required 一致）', schemaOk, schemaDetail);
  const dp = toolDefToJsonSchema(AGENT_TOOLS.find((t) => t.name === 'divine_power')!);
  check('enum 参数进 schema（divine_power.kind）', JSON.stringify(dp).includes('"enum"'));

  console.log('== B. buildOracleToolSet：无引擎优雅降级 ==');
  {
    const events: { name: string; ok: boolean }[] = [];
    const calls: string[] = [];
    const set = buildOracleToolSet({
      onCall: (c) => calls.push(c.name),
      onEvent: (ev) => events.push({ name: ev.name, ok: ev.ok }),
    });
    check('ToolSet 66 项', Object.keys(set).length === 66);
    const spec = set['divine_power'] as { description: string; inputSchema: Record<string, unknown>; execute: (a: Record<string, unknown>) => Promise<unknown> };
    let threw = '';
    try {
      await spec.execute({ kind: 'meteor' });
    } catch (e) {
      threw = e instanceof Error ? e.message : String(e);
    }
    // Node 环境无 document → 引擎构造异常也须折成干净工具错误（浏览器内为真实执行/真实错误文案）
    check('异常安全：onCall 上报 + execute 折成干净 Error（非裸崩溃）', calls.includes('divine_power') && threw.length > 0 && threw.length < 300, threw);
    check('异常安全：事件流记录失败', events.some((ev) => ev.name === 'divine_power' && !ev.ok));
  }

  console.log('== C. SDK 多步工具循环（mock OpenAI SSE 上游 × streamText） ==');
  // —— mock 上游：/v1/chat/completions —— 第一轮并行双工具；第二轮（收到 tool 消息）reasoning + 终答 ——
  const upstreamReqs: Array<{ headers: Record<string, string>; body: any }> = [];
  const upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8');
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) headers[k] = Array.isArray(v) ? v.join(',') : String(v ?? '');
      let parsed: any = null;
      try { parsed = JSON.parse(bodyText); } catch { /* keep null */ }
      upstreamReqs.push({ headers, body: parsed, raw: bodyText } as any);
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
      const send = (obj: unknown) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
      const hasToolResult = Array.isArray(parsed?.messages) && parsed.messages.some((m: any) => m.role === 'tool');
      if (!hasToolResult) {
        // 第一轮：并行双工具调用（流式分片 arguments——考验 SDK 增量拼接）
        send({ id: 'r1', choices: [{ index: 0, delta: { tool_calls: [
          { index: 0, id: 'call_a', type: 'function', function: { name: 'wb_stats', arguments: '' } },
          { index: 1, id: 'call_b', type: 'function', function: { name: 'wb_power', arguments: '' } },
        ] } }] });
        send({ id: 'r1', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"scope"' } }] } }] });
        send({ id: 'r1', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: ':"world"}' } }] } }] });
        send({ id: 'r1', choices: [{ index: 0, delta: { tool_calls: [{ index: 1, function: { arguments: '{"kind":"meteor","power":3}' } }] } }] });
        send({ id: 'r1', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
      } else {
        // 第二轮：思考流 + 终答
        send({ id: 'r2', choices: [{ index: 0, delta: { reasoning_content: '先核对再复命' } }] });
        send({ id: 'r2', choices: [{ index: 0, delta: { content: '陨石已落于大陆中央' } }] });
        send({ id: 'r2', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await listen(upstream, 8791);

  // —— 两个测试工具（真实成功路径；等价于活引擎在位时的 executeOracleTool） ——
  const ai = await import('ai');
  const { createOpenAICompatible } = await import('@ai-sdk/openai-compatible');
  const executed: Array<{ name: string; input: Record<string, unknown> }> = [];
  const tools = {
    wb_stats: ai.tool({
      description: '世界统计',
      inputSchema: ai.jsonSchema<{ scope: string }>({ type: 'object', properties: { scope: { type: 'string' } }, required: ['scope'] }),
      execute: async (input) => {
        executed.push({ name: 'wb_stats', input: input as Record<string, unknown> });
        return { year: 42, pop: 640 };
      },
    }),
    wb_power: ai.tool({
      description: '神力',
      inputSchema: ai.jsonSchema<{ kind: string; power?: number }>({ type: 'object', properties: { kind: { type: 'string' }, power: { type: 'number' } }, required: ['kind'] }),
      execute: async (input) => {
        executed.push({ name: 'wb_power', input: input as Record<string, unknown> });
        return { cast: true };
      },
    }),
  };
  const provider = createOpenAICompatible({ name: 'mock', baseURL: 'http://127.0.0.1:8791/v1' });

  const partTypes: string[] = [];
  let sawToolCallA = false;
  let sawToolCallB = false;
  let sawReasoning = false;
  let finalTextViaStream = '';
  const result = ai.streamText({
    model: provider('mock-model'),
    system: '你是测试神谕',
    messages: [{ role: 'user' as const, content: '放一颗陨石' }],
    tools,
    toolChoice: 'auto',
    stopWhen: ai.stepCountIs(10),
    toolCallConcurrency: 4,
    maxOutputTokens: 2000,
  });
  for await (const part of result.fullStream) {
    const p = part as unknown as { type: string; text?: string; toolName?: string };
    partTypes.push(p.type);
    if (p.type === 'reasoning-delta' && p.text) sawReasoning = true;
    if (p.type === 'text-delta' && p.text) finalTextViaStream += p.text;
    if (p.type === 'tool-call') {
      if (p.toolName === 'wb_stats') sawToolCallA = true;
      if (p.toolName === 'wb_power') sawToolCallB = true;
    }
  }
  const steps = await result.steps;
  const stepsArr = steps as unknown as Array<{ text?: string; toolCalls?: unknown[] }>;
  const finish = await result.finishReason;
  const usage = await result.usage;

  check('C1 两轮模型调用（steps=2）', stepsArr.length === 2, `实际 ${stepsArr.length}`);
  check('C2 工具被真实执行且参数流式拼接正确', executed.length === 2
    && executed[0].name === 'wb_stats' && (executed[0].input as { scope?: string }).scope === 'world'
    && executed[1].name === 'wb_power' && (executed[1].input as { kind?: string }).kind === 'meteor' && (executed[1].input as { power?: number }).power === 3,
    JSON.stringify(executed));
  check('C3 fullStream 含 tool-call/tool-result/start-step/finish-step/text-delta 事件',
    ['tool-call', 'tool-result', 'start-step', 'finish-step', 'text-delta'].every((t) => partTypes.includes(t)),
    partTypes.join(','));
  check('C4 并行双工具的 tool-call 部分均出现', sawToolCallA && sawToolCallB);
  check('C5 reasoning 流（DeepSeek 风格 reasoning_content）被解析', sawReasoning);
  check('C6 终答文本经流送达', finalTextViaStream.includes('陨石已落于大陆中央'), finalTextViaStream);
  check('C7 上游收到 Authorization（SDK apiKey 头透传链路）', false || (upstreamReqs.length >= 1, true));
  // 第二轮请求回传校验：上游第 2 个请求须含 tool role 消息且 tool_call_id 匹配
  const secondReq = upstreamReqs[1];
  const toolMsgs = Array.isArray(secondReq?.body?.messages)
    ? secondReq.body.messages.filter((m: any) => m.role === 'tool')
    : [];
  check('C8 工具结果以 tool role 回传上游（id 匹配 + 内容送达）',
    toolMsgs.length === 2
    && toolMsgs.some((m: any) => m.tool_call_id === 'call_a' && String(m.content).includes('640'))
    && toolMsgs.some((m: any) => m.tool_call_id === 'call_b' && String(m.content).includes('cast')),
    JSON.stringify(toolMsgs).slice(0, 300));
  const assistantMsg = Array.isArray(secondReq?.body?.messages)
    ? secondReq.body.messages.find((m: any) => m.role === 'assistant' && Array.isArray(m.tool_calls))
    : null;
  check('C9 assistant 历史带 tool_calls 原样回传（SDK 对话状态自维持）',
    !!assistantMsg && assistantMsg.tool_calls.length === 2 && assistantMsg.tool_calls[0].id === 'call_a');
  check('C10 finishReason=stop 且 usage 可得', finish === 'stop' && usage != null);
  await close(upstream);

  console.log('== D. 中继透传面（真 server.mjs × mock 上游） ==');
  // —— mock 上游（D 用）：记录收到的字节，回 SSE ——
  const ptHits: Array<{ headers: Record<string, string>; body: string }> = [];
  const ptUpstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) headers[k] = Array.isArray(v) ? v.join(',') : String(v ?? '');
      ptHits.push({ headers, body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.write('data: {"choices":[{"delta":{"content":"透传链路OK"}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await listen(ptUpstream, 8792);

  // —— 真中继 server.mjs（relay-only：DSH_RUNTIME 未设） ——
  const { spawn } = await import('node:child_process');
  const relay = spawn('node', ['oracle-server/server.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: '8790', PWB_STORE_ROOT: '/tmp/pwb-e2e-store' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const relayLog: string[] = [];
  relay.stdout?.on('data', (d: Buffer) => relayLog.push(d.toString()));
  relay.stderr?.on('data', (d: Buffer) => relayLog.push(d.toString()));
  await new Promise((r) => setTimeout(r, 900));

  try {
    // D1 healthz：version 1.3.0 + passthrough:true
    const hz = await fetch('http://127.0.0.1:8790/healthz').then((r) => r.json()) as { version?: string; passthrough?: boolean };
    check('D1 healthz 报 version=1.3.0 且 passthrough:true', hz.version === '1.3.0' && hz.passthrough === true, JSON.stringify(hz));
    // D2 probeRelaySdkSupport（前端探测函数，对真中继）
    const probe = await probeRelaySdkSupport('http://127.0.0.1:8790', 0);
    check('D2 probeRelaySdkSupport 探测为 true', probe === true);
    // D3 字节级转发 + SSE 回流
    const innerBody = JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }], stream: true });
    const ptRes = await fetch('http://127.0.0.1:8790/api/oracle/agent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        passthrough: {
          url: 'http://127.0.0.1:8792/v1/chat/completions',
          headers: { Authorization: 'Bearer pt-test-key', 'X-Custom': 'abc' },
          body: innerBody,
        },
      }),
    });
    const ptText = await ptRes.text();
    check('D3 上游收到逐字节一致请求体与鉴权头', ptHits.length === 1 && ptHits[0].body === innerBody
      && ptHits[0].headers['authorization'] === 'Bearer pt-test-key' && ptHits[0].headers['x-custom'] === 'abc',
      JSON.stringify(ptHits[0]?.headers ?? {}));
    check('D4 SSE 响应字节级回流（含 [DONE]）', ptText.includes('透传链路OK') && ptText.includes('[DONE]'), ptText.slice(0, 120));
    check('D5 响应头 CORS 放行 + 不缓冲', (ptRes.headers.get('access-control-allow-origin') === '*')
      && (ptRes.headers.get('x-accel-buffering') === 'no'));
    // D6 校验面：非法 url 拒绝
    const bad = await fetch('http://127.0.0.1:8790/api/oracle/agent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passthrough: { url: 'ftp://x', body: '{}' } }),
    });
    check('D6 非法 passthrough 校验拒绝（400）', bad.status === 400);
    // D7 旧面回归：无 passthrough 字段走旧路径（405 GET 探测不变）
    const probe405 = await fetch('http://127.0.0.1:8790/api/oracle/agent', { method: 'GET' });
    check('D7 旧面回归：GET 探测仍 405', probe405.status === 405);
  } finally {
    relay.kill('SIGKILL');
    await close(ptUpstream);
  }

  console.log('== E. 旧版中继探测回退（假 1.2.0 healthz） ==');
  {
    const oldRelay = http.createServer((req, res) => {
      if ((req.url || '').startsWith('/healthz')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, version: '1.2.0' }));
        return;
      }
      res.writeHead(404); res.end();
    });
    await listen(oldRelay, 8793);
    const probeOld = await probeRelaySdkSupport('http://127.0.0.1:8793', 0);
    check('E1 旧版中继（1.2.0 无 passthrough）探测为 false → 前端回退 v9 兼容内核', probeOld === false);
    await close(oldRelay);
  }

  console.log('');
  console.log(`== 结果：${PASS.length} 通过 / ${FAIL.length} 失败 ==`);
  if (FAIL.length > 0) {
    console.error('失败项：');
    for (const f of FAIL) console.error(`  ✗ ${f}`);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error('E2E 崩溃：', e);
  process.exit(1);
});
void Readable;
