// ============ 神谕守卫（Oracle Guard · v3） ============
// 针对实测暴露的三类问题（v1.9.0 线上实弹：内置模型一轮回答编造出 4 个不存在的王国）：
//   ① 无锚作答：模型不查工具、凭印象写「世界实况」——每轮把引擎真实实况注入系统提示作事实锚
//   ② 协议泄漏：文本协议内核下，模型把自己想象的 tool_calls / tool_results 当正文输出，
//      还夹带思考过程——最终回答统一清洗
//   ③ 数据编造：回答里的国名 / 大数字与工具回执对不上——落地校验，不符则带着回执要求重答，
//      仍不符则给用户明确警示（绝不静默放过）
// 以及两项权柄约束：
//   ④ 只读守卫：用户说「只查询 / 不要改动」时，写工具一律拦截并把原因回传模型
//   ⑤ 破坏性操作确认：清空区域 / 杀伤单位 / 世界大战等执行前必须取得用户确认
// 本文件全部是纯函数（无引擎 / 无 React 依赖），可被两个内核（v9 文本协议 / V2 原生工具调用）共用。
import type { GameEngine } from '@/lib/game/engine';
import { buildOracleContext } from '@/lib/game/oracle';

/** 破坏性工具：执行前需用户确认（其余写工具保持「先执行后汇报」的激进风格） */
export const DANGEROUS_TOOLS = new Set([
  'kill_units',
  'clear_area',
  'world_war_control',
  'divine_power',
  'delete_creation',
  'merge_kingdoms',
  'edit_race',
]);

/** 只读意图识别（用户显式声明「只查询 / 不要改动」等） */
export function wantsReadOnly(userText: string): boolean {
  return /只(查询|查看|看看|读|回答|告诉我|了解|统计|列出|汇报)|仅(查询|查看|读取)|不要(改动|修改|改变|操作|执行|动|碰|删)|别(改动|修改|动|碰|删)|严禁(改动|修改|操作)|只读|不作任何(改动|修改|操作)/.test(
    userText,
  );
}

/** 世界实况注入的上限（字符）：足够锚定列国 / 战火 / 生态，又不挤占上下文 */
const DIGEST_CAP = 1600;

/**
 * 系统提示 + 本轮世界实况（引擎未就绪时原样返回）。
 * 实况与 buildOracleContext 同源——神谕拿到的锚点与「史官纪事」等模式看到的是同一份真实数据。
 */
export function withWorldDigest(sysPrompt: string, eng: GameEngine | null): string {
  if (!eng) return sysPrompt;
  let digest = '';
  try {
    digest = buildOracleContext(eng);
  } catch {
    return sysPrompt;
  }
  if (digest.length > DIGEST_CAP) {
    const cut = digest.lastIndexOf('\n', DIGEST_CAP);
    digest = digest.slice(0, cut > DIGEST_CAP * 0.5 ? cut : DIGEST_CAP) + '\n…（实况节选）';
  }
  return `${sysPrompt}\n\n【世界实况 · 本轮真实数据】以下由引擎实时生成，国名 / 人口 / 年份等事实必须以此与工具回执为准，不得凭印象编造：\n${digest}`;
}

/** 模型想象的工具回执块（围栏或裸 JSON）：正文里出现即判为协议泄漏 */
const LEAK_MARK = /```[A-Za-z0-9#+._-]*[^\S\n]*\r?\n?\s*\{[\s\S]*?"tool_(calls|results)"[\s\S]*?\}\s*```|^\s*\{"tool_(calls|results)"/m;

/** 思考过程特征（泄漏块之后的「让我分析 / 工具结果分析」类独白） */
const REASONING_MARK = /让我|我来|我需要|我应该|用户(再次)?要求|工具结果|tool_results|分析[:：]|执行[。.]|思考/;

/**
 * 最终回答清洗：剥离工具协议块之后，若原文确有协议泄漏，则再切掉答案前的思考独白
 * （以首个 Markdown 小节 / 加粗段落为正文起点）。无泄漏时原样返回。
 */
export function sanitizeAnswer(raw: string, stripped: string): string {
  if (!LEAK_MARK.test(raw)) return stripped;
  const m = stripped.search(/\n(?=#{2,3}\s|\*\*)/);
  if (m < 0) return stripped;
  const head = stripped.slice(0, m);
  const body = stripped.slice(m + 1);
  // 只有前段确实像独白时才切——防止误删正常开头
  return head.length > 30 && REASONING_MARK.test(head) ? body : stripped;
}

// ---------------- 落地校验 ----------------
export interface GroundingVerdict {
  /** 未发现与回执不符的数据 */
  ok: boolean;
  /** 可疑项的人话清单（警示 / 重答指令用） */
  suspects: string[];
}

/** 递归收集回执里的名字类字段值（name / king / raceName / label …） */
function collectNames(v: unknown, depth: number, out: Set<string>): void {
  if (depth > 5 || v === null || typeof v !== 'object') return;
  if (Array.isArray(v)) {
    for (const item of v) collectNames(item, depth + 1, out);
    return;
  }
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val === 'string' && /name|king|race|label|title/i.test(k) && val.length >= 2 && val.length <= 24) out.add(val);
    else collectNames(val, depth + 1, out);
  }
}

const numRe = /\d{3,}(?:,\d{3})+/g;
const plainIntRe = /\d+/g;
/** 答案里像「国名」的加粗词：中文以 国/帝国/王国/联盟/城/堡 收尾，或首字母大写的拉丁词 */
const nameLikeRe = /\*\*([^*\n]{2,16})\*\*/g;

/**
 * 回答落地校验：回答中的大数字（≥3 位）与国名是否都能在本轮工具回执里找到。
 * 只有回执非空时才校验（没有任何工具回执的纯闲聊 / 预言不作数据核对）。
 */
export function checkGrounding(answer: string, results: Array<{ ok: boolean; data: unknown }>): GroundingVerdict {
  const factNums = new Set<string>();
  const factNames = new Set<string>();
  let facts = 0;
  for (const r of results) {
    if (!r.ok || r.data === null || r.data === undefined) continue;
    facts++;
    collectNames(r.data, 0, factNames);
    const s = JSON.stringify(r.data);
    for (const m of s.matchAll(plainIntRe)) factNums.add(m[0]);
    // 千分位写法在回执里也可能出现（"1,892"）
    for (const m of s.matchAll(numRe)) factNums.add(m[0].replace(/,/g, ''));
  }
  if (facts === 0) return { ok: true, suspects: [] };
  const suspects: string[] = [];
  for (const m of answer.matchAll(numRe)) {
    const digits = m[0].replace(/,/g, '');
    if (!factNums.has(digits) && !suspects.includes(m[0])) suspects.push(`数字 ${m[0]}`);
  }
  // 纯数字（不带千分位）的大数：逐个核对；小数字（人口个位、名次、百分比）不核
  for (const m of answer.replace(numRe, '').matchAll(/(?<![\d,.])\d{3,}(?![\d,])/g)) {
    if (!factNums.has(m[0]) && !suspects.includes(`数字 ${m[0]}`)) suspects.push(`数字 ${m[0]}`);
  }
  if (factNames.size > 0) {
    const names = [...factNames];
    for (const m of answer.matchAll(nameLikeRe)) {
      const token = m[1].trim();
      const nameLike = /[\u4e00-\u9fff]{1,8}(国|帝国|王国|联盟|公国|城|堡|王朝)$/.test(token) || /^[A-Z][A-Za-z]{4,14}$/.test(token);
      if (nameLike && !names.some((n) => n === token || n.includes(token) || token.includes(n))) suspects.push(`名称「${token}」`);
    }
  }
  return { ok: suspects.length === 0, suspects };
}

/** 重答指令（带着回执事实，杜绝二次编造） */
export function repairInstruction(suspects: string[], results: Array<{ ok: boolean; data: unknown }>): string {
  let facts = '';
  try {
    facts = JSON.stringify(results.filter((r) => r.ok).map((r) => r.data)).slice(0, 2400);
  } catch {
    facts = '（回执过大，略）';
  }
  return `【系统校验】你上一条回答里的 ${suspects.slice(0, 6).join('、')} 与本轮工具回执不一致。请只依据下面的回执事实重新作答，回执里没有的数据不要写；不要再输出任何工具调用块或分析过程，直接给出最终回答。\n回执事实：${facts}`;
}

/** 仍不符时附在回答后的警示 */
export function groundingWarning(suspects: string[]): string {
  return `\n\n> ⚠ 校验提示：以上回答中的 ${suspects.slice(0, 6).join('、')} 与本轮工具查询结果不一致，请以工具回执为准。`;
}
