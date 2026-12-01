// ============ builtin 免费模型工具协议实弹对比（bun scripts/test-builtin-models.ts） ============
// 用真实 wire 系统提示词（buildSystemPrompt(renderToolCatalog())）+ 局势研判指令，
// 打线上 /api/oracle/agent（kind: workers-ai），收全量 SSE，判定：
//   ① 最终 {t} 内容是否含合法 ```json {"tool_calls":[…]} 块（协议遵循）
//   ② 是否在思考流里绕圈（reasoning 长度 / 是否含「模拟」等自指词）
//   ③ 首个工具调用的延迟（总耗时）
import { buildSystemPrompt } from '../src/lib/oracle/prompt';
import { renderToolCatalog } from '../src/lib/oracle/tools';

const ENDPOINT = 'https://pixel-world-box.pages.dev/api/oracle/agent';
const MODELS = (process.argv.slice(2).length ? process.argv.slice(2) : [
  '@cf/zai-org/glm-4.7-flash',
  '@cf/qwen/qwen3.8-27b',
  '@cf/openai/gpt-oss-20b',
]) as string[];

const system = buildSystemPrompt(renderToolCatalog());
console.log(`[T] 系统提示词 ${system.length} 字符；用户指令=局势研判\n`);

for (const model of MODELS) {
  const t0 = Date.now();
  let text = '';
  let reasoning = '';
  let err = '';
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: { kind: 'workers-ai', model, label: model.split('/').pop() },
        messages: [
          { role: 'assistant', content: system },
          { role: 'user', content: '请研判当前局势：调取列国与战争数据，给出国力对比与走向' },
        ],
        deep: false,
      }),
      signal: AbortSignal.timeout(90_000),
    });
    if (!res.ok || !res.body) {
      console.log(`\n===== ${model}\n  ✗ HTTP ${res.status}`);
      continue;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        const t = line.trim();
        if (!t.startsWith('data:')) continue;
        const p = t.slice(5).trim();
        if (!p || p === '[DONE]') continue;
        try {
          const ev = JSON.parse(p) as { t?: string; r?: string; err?: string };
          if (ev.t) text += ev.t;
          if (ev.r) reasoning += ev.r;
          if (ev.err) err = ev.err;
        } catch {
          /* 忽略 */
        }
      }
    }
  } catch (e) {
    console.log(`\n===== ${model}\n  ✗ 网络异常：${e instanceof Error ? e.message : String(e)}`);
    continue;
  }
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  const hasToolBlock = /```json\s*\{[\s\S]*?"tool_calls"[\s\S]*?\}/.test(text) || /^\s*\{\s*"tool_calls"/.test(text.trim());
  const validJsonCall = (() => {
    const m = text.match(/```json\s*([\s\S]*?)```/) ?? (text.trim().startsWith('{') ? [text, text.trim()] : null);
    if (!m) return false;
    try {
      const j = JSON.parse(m[1].trim().replace(/,\s*([}\]])/g, '$1'));
      return Array.isArray(j.tool_calls) && j.tool_calls.length > 0 && typeof j.tool_calls[0]?.name === 'string';
    } catch {
      return false;
    }
  })();
  const metaLoop = /模拟|我是 AI|我是人工智能|无法.*真实|扮演/.test(reasoning);
  console.log(`\n===== ${model}（${secs}s）`);
  console.log(`  协议块: ${hasToolBlock ? '✓ 有' : '✗ 无'} | 可解析工具调用: ${validJsonCall ? '✓' : '✗'} | 思考流 ${reasoning.length} 字 ${metaLoop ? '⚠含自指绕圈' : ''} ${err ? `| err: ${err.slice(0, 80)}` : ''}`);
  console.log(`  正文头 200 字: ${text.trim().slice(0, 200).replace(/\n/g, ' ')}`);
}
