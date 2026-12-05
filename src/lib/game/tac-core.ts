// ============ 战术演化核（TACW）——种族级在线强化学习（涌现式决策体系 L1） ============
// 「The Human Box 式涌现学习」的单位层落点：每个种族在实战中习得自己的战斗文化——
//   · 常年打胜仗的种族越战越勇（wPursue ↑：高估己力、追击更笃定、风筝更敢）
//   · 屡战屡败的种族学会谨慎（wCaution ↑：低估己方血量、脱离更早、伤重即退）
//   · 长期无战事的种族战斗文化生疏（权重向 0 衰减——回到本能基线）
//   · 生态位也参与：被猎杀的掠食者种群学会避人，狼群学会不再硬闯枪阵
//
// 权重是【连续的、有界的（±1）、从 0 起步的】——世界初开时一切行为与旧版逐位一致；
// 学习每 480 tick（12 年）一轮，从确定性 K/D 差分推进（见 tacLearnTick）。
//
// 双路径位等：权重存 TACW 段（wasm 激活 = arena 视图直写；JS 回退 = 独立缓冲同布局）。
// 消费面两处（flight/stance 神经头输入调制）：内核 units.rs 调用点 + engine.ts TS 孪生
// 调用点——同式同值（f64 纯算术，js clamp 语义），parity 由构造成立。
import { WBB } from '@/lib/wasm/wbspatial';
import type { GameEngine } from './engine';
import { RACES } from './types';

/** 每种族 8 槽：[0]wPursue [1]wCaution [2]exp [3]lastK [4]lastD [5]vigor [6..7]备用 */
export const TAC_STRIDE = 8;
export const TAC_RACES = 512;

let W: Float64Array | null = null; // 权重真相（arena 视图或 JS 缓冲）
let CTL: Uint32Array | null = null;

/** 视图绑定（wasm 激活时——engine 世界就绪后调用；幂等；JS 缓冲数据上载 + 开关位保留） */
export function bindTacArena(): void {
  const v = WBB.tacwViews();
  if (!v) return;
  if (W === null) {
    W = v.w;
    CTL = v.ctl;
  } else {
    // 已有 JS 缓冲数据（wasm 延迟激活/读档先行）→ 上载（权重 + 开关位）
    const en = CTL![0] & 1;
    v.w.set(W);
    v.ctl[0] = en;
    W = v.w;
    CTL = v.ctl;
  }
}

/** 回退绑定：独立 JS 缓冲（与 arena 同布局） */
export function ensureTacJs(): void {
  if (W !== null) return;
  W = new Float64Array(TAC_RACES * TAC_STRIDE);
  CTL = new Uint32Array(1);
}

function w(): Float64Array {
  if (W === null) ensureTacJs();
  return W!;
}

function ctl(): Uint32Array {
  if (CTL === null) ensureTacJs();
  return CTL!;
}

/** 战术演化开关（世界法则 tacticalEvo；关 = 回到本能基线——调制恒等式） */
export function setTacEnabled(v: boolean): void {
  ctl()[0] = v ? 1 : 0;
}
export function tacEnabled(): boolean {
  return (ctl()[0] & 1) !== 0;
}

// —— 消费面（与 rust-core emerge.rs tac_mod_flight/tac_mod_stance 逐式对齐） ——

/** flight 头输入调制（TS 孪生——engine.ts JS 回退路径调用；wasm 路径由内核调制） */
export function tacModFlight(race: number, f: number[]): void {
  if (!tacEnabled()) return;
  const base = race * TAC_STRIDE;
  const pu = w()[base];
  const ca = w()[base + 1];
  f[0] = Math.max(0, Math.min(1, f[0] - ca * 0.18));
  f[2] = Math.max(0, Math.min(1, f[2] + pu * 0.10 - ca * 0.10));
}

/** stance 头输入调制（TS 孪生——engine.ts JS 回退路径调用；wasm 路径由内核调制） */
export function tacModStance(race: number, fs: number[]): void {
  if (!tacEnabled()) return;
  const base = race * TAC_STRIDE;
  const pu = w()[base];
  const ca = w()[base + 1];
  fs[1] = Math.max(0, Math.min(1, fs[1] - ca * 0.15));
  fs[7] = Math.max(0, Math.min(1, fs[7] + pu * 0.12 - ca * 0.08));
}

// —— 学习面（引擎级通道：确定性 K/D 差分 → 权重推进 + 生疏衰减） ——

/** 引擎侧瞬时账本（unitsReap 累计；读档重置——半拍损失可容忍） */
export const tacDeathAcc = new Map<number, number>();
/** 死者带走的历史击杀（防 sumK 误负：杀手阵亡时其既有击杀入账） */
export const tacKillGrave = new Map<number, number>();

export function tacResetLedger(): void {
  tacDeathAcc.clear();
  tacKillGrave.clear();
}

/** 战术学习主拍（每 480 tick = 12 年一轮；全引擎级 JS 通道——双路径逐位一致）。
 *  击杀差分 = 存活 UKILLS 列和的增量 + 阵亡者带走的历史击杀（防误负）；
 *  阵亡差分 = 收尸账本累计。更新规则（胜则进、败则退、无事则生疏）：
 *   · ΔK > 0.8·ΔD（胜势）：wPursue += lr·margin，wCaution -= lr·margin·0.5（胜勇）
 *   · ΔK < 0.8·ΔD（败势）：wCaution += lr·margin，wPursue -= lr·margin·0.5（败慎）
 *   · 无战事（ΔK+ΔD < 4）：双权向 0 衰减（×0.94——武艺生疏）
 *   · 学习率随战绩积累递减（lr = 0.06 / (1 + exp/64)——老兵成见深，新种族可塑）
 *  margin = |ΔK − 0.8·ΔD| / max(4, ΔK + ΔD) ∈ [0,1] */
export function tacLearnTick(
  units: { race: number; kills: number }[],
): void {
  if (!tacEnabled()) return;
  const Wt = w();
  // 存活击杀列和（按种族）
  const sumK = new Map<number, number>();
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    sumK.set(u.race, (sumK.get(u.race) ?? 0) + u.kills);
  }
  for (let race = 0; race < TAC_RACES; race++) {
    const base = race * TAC_STRIDE;
    const k0 = Wt[base + 3];
    const d0 = Wt[base + 4];
    const hasHistory = k0 !== 0 || d0 !== 0 || Wt[base] !== 0 || Wt[base + 1] !== 0 || Wt[base + 2] !== 0;
    const dkRaw = (sumK.get(race) ?? 0) - k0 + (tacKillGrave.get(race) ?? 0);
    const dd = tacDeathAcc.get(race) ?? 0;
    if (!hasHistory && dkRaw === 0 && dd === 0) continue; // 未参战种族零成本跳过
    Wt[base + 3] = sumK.get(race) ?? 0; // 快照（死者带走部分下拍经 grave 补偿）
    Wt[base + 4] = d0 + dd; // 累计阵亡（展示口径）
    const active = dkRaw + dd >= 4;
    if (!active) {
      // 生疏：长期无战事 → 战斗文化向本能漂移（势头同步衰减归零）
      if (Wt[base] !== 0 || Wt[base + 1] !== 0) {
        Wt[base] *= 0.94;
        Wt[base + 1] *= 0.94;
        if (Math.abs(Wt[base]) < 0.01) Wt[base] = 0;
        if (Math.abs(Wt[base + 1]) < 0.01) Wt[base + 1] = 0;
      }
      if (Wt[base + 5] !== 0) {
        Wt[base + 5] *= 0.86;
        if (Math.abs(Wt[base + 5]) < 0.01) Wt[base + 5] = 0;
      }
      continue;
    }
    const margin = Math.min(1, Math.abs(dkRaw - 0.8 * dd) / Math.max(4, dkRaw + dd));
    const expAcc = Wt[base + 2] + dkRaw + dd;
    Wt[base + 2] = Math.min(4000, expAcc);
    const lr = 0.06 / (1 + expAcc / 64);
    const won = dkRaw > 0.8 * dd;
    if (won) {
      // 胜势：勇武生长、谨慎消退
      Wt[base] = Math.min(1, Wt[base] + lr * margin);
      Wt[base + 1] = Math.max(-1, Wt[base + 1] - lr * margin * 0.5);
    } else {
      // 败势：谨慎生长、勇武消退
      Wt[base + 1] = Math.min(1, Wt[base + 1] + lr * margin);
      Wt[base] = Math.max(-1, Wt[base] - lr * margin * 0.5);
    }
    // v1.13.1 战斗文化动量（vigor，槽 5）：近期胜负势头的 EMA——胜仗推正、败仗压负，
    // 生疏拍向 0 漂移。种族图鉴「势头」箭头的数据面（有界 ±1，纯确定性算术——parity 无涉）
    Wt[base + 5] = Math.max(-1, Math.min(1, Wt[base + 5] * 0.72 + (won ? 1 : -1) * margin * 0.42));
  }
  tacResetLedger();
}

// —— 面板快照 ——

export interface TacCulture {
  race: number;
  name: string;
  pursue: number;
  caution: number;
  exp: number;
  k: number;
  d: number;
  /** v1.13.1 近期胜负势头（±1 EMA——胜仗推正、败仗压负、生疏归零；旧档缺省 0） */
  vigor: number;
}

/** 战斗文化读数（生态/文明面板）：仅列出有权重或战史的种族 */
export function tacCultures(): TacCulture[] {
  return tacCulturesAll().slice(0, 10);
}

/** v1.13.1 全量战斗文化读数（种族图鉴「战斗文化」页）：不限条目——文化深度页的数据面 */
export function tacCulturesAll(): TacCulture[] {
  const Wt = w();
  const out: TacCulture[] = [];
  for (let race = 0; race < TAC_RACES; race++) {
    const base = race * TAC_STRIDE;
    if (Wt[base + 3] === 0 && Wt[base + 4] === 0 && Wt[base] === 0 && Wt[base + 1] === 0) continue;
    const def = RACES[race];
    if (!def) continue;
    out.push({ race, name: def.name, pursue: Wt[base], caution: Wt[base + 1], exp: Wt[base + 2], k: Wt[base + 3], d: Wt[base + 4], vigor: Wt[base + 5] }); // k=在册击杀和 d=累计阵亡
  }
  out.sort((a, b) => (b.k + b.d) - (a.k + a.d));
  return out;
}

/** v1.13.1 战斗文化原型分类（种族图鉴）：从权重组合读出文化形态学标签 */
export function tacArchetype(c: { pursue: number; caution: number }): { label: string; hint: string } {
  const pu = c.pursue;
  const ca = c.caution;
  if (pu > 0.12 && ca > 0.12) return { label: '百战老兵', hint: '又敢打又惜命——胜势中保持清醒，硬仗与撤退的时机都拿捏得准' };
  if (pu > 0.12) return { label: '勇武文化', hint: '常胜放大了胆气：追击更笃定、低估己方伤势、敢在劣势中死战' };
  if (ca > 0.12) return { label: '谨慎文化', hint: '败仗教会了保命：高估敌方威胁、脱离更早、伤重即退不再硬撑' };
  if (pu < -0.08 || ca < -0.08) return { label: '轻敌冒进', hint: '胜仗冲昏了头或代价教育不足：低估危险、恋战不退——骄兵之势' };
  if (Math.abs(pu) < 0.01 && Math.abs(ca) < 0.01) return { label: '本能基线', hint: '尚未从战事中习得明显倾向——或久疏战阵文化已生疏归零' };
  return { label: '文化成形中', hint: '战例尚少，倾向初露——再打几仗图谱会给出定论' };
}

/** v1.13.1 存档魔数（首元素）：出现即 7 步长新格式（含 vigor），否则旧 6 步长（vigor 归 0） */
const TAC_SAVE_MAGIC = 8727;

/** 存档序列化（稀疏行：仅非零种族；v1.13.1 起首带魔数 + 7 步长含 vigor） */
export function tacSerialize(): number[] {
  const Wt = w();
  const rows: number[] = [TAC_SAVE_MAGIC];
  for (let race = 0; race < TAC_RACES; race++) {
    const base = race * TAC_STRIDE;
    let any = false;
    for (let k = 0; k < 6; k++) if (Wt[base + k] !== 0) { any = true; break; }
    if (!any && Wt[base + 5] === 0) continue;
    rows.push(race, Wt[base], Wt[base + 1], Wt[base + 2], Wt[base + 3], Wt[base + 4], Wt[base + 5]);
  }
  return rows.length === 1 ? [] : rows;
}

/** 读档回灌（applySave；新格式 = [魔数, [race, pu, ca, exp, k, d, vigor] × N]；
 *  旧格式 = [race, pu, ca, exp, k, d] × N（vigor 归 0——旧档势头自然从零再学）） */
export function tacApply(rows: unknown): void {
  ensureTacJs();
  const Wt = w();
  Wt.fill(0);
  if (!Array.isArray(rows) || rows.length === 0) return;
  if (rows[0] === TAC_SAVE_MAGIC) {
    for (let i = 1; i + 6 < rows.length; i += 7) {
      const race = rows[i] as number;
      if (!(race >= 0 && race < TAC_RACES)) continue;
      const base = race * TAC_STRIDE;
      Wt[base] = rows[i + 1] as number;
      Wt[base + 1] = rows[i + 2] as number;
      Wt[base + 2] = rows[i + 3] as number;
      Wt[base + 3] = rows[i + 4] as number;
      Wt[base + 4] = rows[i + 5] as number;
      Wt[base + 5] = rows[i + 6] as number;
    }
    return;
  }
  for (let i = 0; i + 5 < rows.length; i += 6) {
    const race = rows[i] as number;
    if (!(race >= 0 && race < TAC_RACES)) continue;
    const base = race * TAC_STRIDE;
    Wt[base] = rows[i + 1] as number;
    Wt[base + 1] = rows[i + 2] as number;
    Wt[base + 2] = rows[i + 3] as number;
    Wt[base + 3] = rows[i + 4] as number;
    Wt[base + 4] = rows[i + 5] as number;
  }
}

/** 世界重置：权重全清（新世界新文化） */
export function tacReset(): void {
  ensureTacJs();
  w().fill(0);
}

export type { GameEngine };
