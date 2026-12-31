// ============ WorldBox Replica — Rendering pipeline ============
import type { Army, Building, DecorBuilding, Effect, Unit } from './types';
import { T, R, RACES } from './types';
import { drawArtUnit, drawArtShadow, isArtUnit, drawArtPersonMiniFast, drawGridUnitMiniFast, collectArtShadowRects } from './art/draw';
import { drawArtBuilding } from './art/structures';
import { drawApolloDecor } from './art/apollo-draw';
import { drawArtTree, drawArtTreeLayerB, drawFarTreesArt, treeAt, type ForestCtx } from './art/vegetation';
import { drawDragon, drawFire, drawPerson, drawSheep, drawTornado, drawWolf, drawBear, drawDeer, drawPenguin, drawCamel, drawScorpion, drawSnake, drawSnowWolf, drawBoat, drawSkeleton, drawDemon, drawAngel, drawPhoenix, drawEnt, drawLich, drawHydra, drawMage, drawItem, drawTroll, drawOgre, drawWhiteWalker, drawVampire, drawKraken, drawSandworm, drawBasilisk, drawCaravan, drawEmergentCreature, drawEmergentMonster, drawPersonFine, drawQuadFine, drawChicken, drawPig, drawRabbit, drawFox, drawFish, drawCrab, drawTurtle, drawShark, drawHorse, drawEagle, drawPlane } from './sprites';
import { visCacheFor } from './emergence';
import { BUILDING_DEFS, BUILD_KINDS } from './types';
import { GameEngine } from './engine';
import { AW, AH, CELL } from './nature';
import { W, H } from './constants';
import { UX as USTORE_X, UY as USTORE_Y, UCIV as USTORE_CIV, URACE as USTORE_RACE, UHURT as USTORE_HURT, UAGE as USTORE_UAGE, UBOATR as USTORE_BOATR, UCVN2 as USTORE_CVN2 } from '@/lib/wasm/unit-store';

const DEEP_BG = '#0d1b2e';

/** —— 性能优化（Task 42-a）：帧级缓存，避免每单位/每建筑重复计算与字符串分配 —— */
/** 太阳状态帧级缓存：drawUnitSprite 每单位都调 sunState()（对象分配+三角函数）→ 全帧共享一次计算 */
const sunScratch = { level: 1, sx: 1, sy: 0.45, len: 0.6 };
let sunCacheFrame = -1;
/** 单位软阴影色（仅随 sun.level 变化 → 帧级常量字符串，预生成免逐单位拼接） */
let sunUnitShadowStyle = 'rgba(12,9,6,0.24)';
/** 建筑投影色（同上，系数不同） */
let sunBldShadowStyle = 'rgba(12,9,6,0.23)';
function sunCached(engine: GameEngine) {
  if (sunCacheFrame !== engine.frameCount) {
    const s = engine.sunState();
    sunScratch.level = s.level;
    sunScratch.sx = s.sx;
    sunScratch.sy = s.sy;
    sunScratch.len = s.len;
    sunUnitShadowStyle = `rgba(12,9,6,${(0.15 + 0.09 * (1 - s.level)).toFixed(3)})`;
    sunBldShadowStyle = `rgba(12,9,6,${(0.15 + 0.08 * (1 - s.level)).toFixed(3)})`;
    sunCacheFrame = engine.frameCount;
  }
  return sunScratch;
}

// ============ 渲染稳定性底座（根除三症状：贴图回退 / 大小抖动 / 只剩阴影） ============
// 病灶：①RACES 动态种在重置/读档窗口期查不到 → def.aquatic 抛异常；②任何 painter 抛异常
// 会击穿整帧渲染（GameCanvas 的 catch 吞掉）→ 异常单位之后的全部单位当帧消失、
// 异常单位本身只剩脚下阴影；③异常随状态时有时无 → 肉眼所见即「闪烁/消失」。
// 根治：def 缺失时合成兜底定义（单位永不因数据缺失而崩帧）+ 逐单位绘制隔离
// （最坏降级为色块，绝不牵连他人）+ 帧内错误去重上报（同一单位只报一次）。

/** 兜底种族定义：RACES[u.race] 查不到（动态种窗口期/脏档）时合成一个可绘制的定义 */
const FALLBACK_RACE_DEF: (typeof RACES)[number] = {
  key: 'unknown', name: '未知生物', isCiv: false, hostile: false, flying: false, predator: false,
  undead: false, lavaImmune: false, hp: 40, dmg: 4, speed: 0.07, maxAge: 60, repro: 0, sprite: 'person',
};
/** 帧内安全取 def：缺失时回退（调用方不再判空） */
function raceDefOf(race: number): (typeof RACES)[number] {
  return RACES[race] ?? FALLBACK_RACE_DEF;
}

/** 绘制异常去重（单位 id → 已报次数；上限 3 次/单位，防止错误刷屏） */
const drawErrSeen = new Map<number, number>();
/** 熔断表：连续抛异常 ≥3 次的单位永久降级为安全色块（会话级；数据修复前不再尝试完整精灵） */
const drawErrQuarantine = new Set<number>();
function noteDrawError(engine: GameEngine, u: Unit, err: unknown) {
  const n = (drawErrSeen.get(u.id) ?? 0) + 1;
  drawErrSeen.set(u.id, n);
  if (n >= 3) drawErrQuarantine.add(u.id);
  if (n <= 2) console.error('[WB-SPRITE]', `unit#${u.id} race=${u.race}`, err);
}
/** 会话重置时清空隔离表（新世界重新给完整精灵机会） —— render 首部 tick 回退探测自动触发 */
let _lastTickForQ = -1;
export function resetSpriteQuarantine() {
  drawErrSeen.clear();
  drawErrQuarantine.clear();
}

/** 【线上黑屏自愈】丢弃全部懒创建的离屏合成层（glow/blur/ground/sky/static）。
 * 渲染层画布在部分设备上会进入坏态（GPU 上下文丢失 / 内存回收后静默失效）——
 * 下一帧 render() 会按 null 重新创建。主循环连续渲染失败的自愈通道调用。 */
export function resetRenderLayers(): void {
  glowCanvas = null; glowCtx = null;
  blurCanvas = null; blurCtx = null;
  groundCanvas = null; groundCtx = null;
  skyCanvas = null; skyCtx = null;
  staticCanvas = null; staticCtx = null;
  staticTerrainSrc = null; staticPropsSrc = null;
  lastWcClear = null;
  sunCacheFrame = -1;
}

/** 应急色块（隔离/熔断时的保底绘制：剪影可读，颜色取国色/受击色 —— 单位绝不隐形） */
function drawEmergencyBlock(engine: GameEngine, u: Unit, wc: CanvasRenderingContext2D, def: (typeof RACES)[number]) {
  const px = u.dpx ?? (u.rx ?? u.x) * 2;
  const py = u.dpy ?? (u.ry ?? u.y) * 2;
  const civ = u.civ >= 0 ? engine.civs[u.civ] : null;
  const lod = ANIMAL_LOD[def.sprite];
  const w = lod ? lod[2] : 2;
  const h = lod ? lod[3] : 7; // 人形应急块与新七行栅格同高（跨档零跳变）
  wc.fillStyle = u.hurt > 0 ? '#ff6b5e' : civ && civ.alive ? civ.colorHex : lod ? lod[0] : '#9a8460';
  wc.fillRect(px - (w >> 1), py - h, w, h);
  wc.fillStyle = 'rgba(20,16,12,0.35)';
  wc.fillRect(px - (w >> 1), py + 1, w, 1);
}

// ============ LOD 阶梯统一（根除「大小莫名变大变小」） ============
// 病灶：四档 LOD（色点 <2.5 / 迷你 2.5–5.6 / 全精灵 5.6–8 / 精绘 ≥8）阈值无迟滞 ——
// 缩放在临界值附近徘徊时单位在两档间每帧来回切（贴图/大小闪烁）；且各档身高基准不一
// （迷你 5px / 全精灵 6px / 精绘 14 精细px）——跨档时尺寸跳变 17%~20%。
// 根治：帧级档位判定 + 双向迟滞（升档阈值高于降档阈值 0.5，杜绝边界抖动）+ 各档身高对齐。
export const LOD_TIER = { DOT: 0, MINI: 1, FULL: 2, FINE: 3 } as const;
let _lodTier: number = LOD_TIER.FULL;
/** 测试钩子：读当前 LOD 档位（迟滞状态） */
export function currentLodTier(): number { return _lodTier; }
/** 帧首调用一次：按当前 zoom + 上一帧档位做迟滞判定（升 8.25/5.85/2.65，降 7.75/5.35/2.35） */
function lodTierOf(zoom: number): number {
  // 升档用高阈值、降档用低阈值：zoom 在窗口内时维持上一帧档位（抖动免疫）
  if (_lodTier < LOD_TIER.FINE && zoom >= 8.25) _lodTier = LOD_TIER.FINE;
  else if (_lodTier === LOD_TIER.FINE && zoom < 7.75) _lodTier = LOD_TIER.FULL;
  if (_lodTier < LOD_TIER.FULL && zoom >= 5.85) _lodTier = LOD_TIER.FULL;
  else if (_lodTier === LOD_TIER.FULL && zoom < 5.35) _lodTier = LOD_TIER.MINI;
  if (_lodTier < LOD_TIER.MINI && zoom >= 2.65) _lodTier = LOD_TIER.MINI;
  else if (_lodTier === LOD_TIER.MINI && zoom < 2.35) _lodTier = LOD_TIER.DOT;
  return _lodTier;
}

// ============ 特效速度门 → 迟滞开关（根除「图层闪烁」） ============
// 病灶：氛围/河流/云影/夜辉光全部硬门控 speed < 8 —— 速度在 8 附近徘徊或拖动速度滑杆时
// 整层同帧蒸发/重现（用户所见「图层闪烁」）。
// 根治：双向迟滞（<7.6 全开 / ≥8.4 全关，窗口内维持上一帧状态）—— 拖动滑杆不再闪，
// 高速性能档保留（≥8.4 后这些层整体让路给模拟）。
let _fxOn = true;
function fxOnOf(engine: GameEngine): boolean {
  const s = engine.speed;
  if (_fxOn && s >= 8.4) _fxOn = false;
  else if (!_fxOn && s < 7.6) _fxOn = true;
  return _fxOn;
}

/** 昼夜色调帧级复用对象（applyLighting 与夜幕暗角两处串行调用，无并发重叠 → 免每次对象字面量） */
const dayTintScratch = { r: 255, g: 255, b: 255, a: 0, n: 0 };

/** —— Task 48-A3：屏幕空间渐变缓存 ——
 *  原实现每帧 createRadialGradient ×3（战火暗角/晨昏天光/夜幕暗角）—— 渐变对象创建是
 *  Canvas 最重的分配之一。改为「固定色标 + globalAlpha 调制」：色标只随画布尺寸变化，
 *  呼吸/夜色强度走 globalAlpha，每帧零分配 */
const screenGradCache: {
  key: string;
  war: CanvasGradient | null;
  dawn: CanvasGradient | null;
  night: CanvasGradient | null;
} = { key: '', war: null, dawn: null, night: null };

function ensureScreenGradients(ctx: CanvasRenderingContext2D, cw: number, ch: number) {
  const key = `${cw}x${ch}`;
  if (screenGradCache.key === key) return;
  // 战火暗角：外缘饱和红（强度走 globalAlpha）
  const war = ctx.createRadialGradient(cw / 2, ch / 2, Math.min(cw, ch) * 0.36, cw / 2, ch / 2, Math.max(cw, ch) * 0.72);
  war.addColorStop(0, 'rgba(180,20,20,0)');
  war.addColorStop(1, 'rgba(160,18,18,1)');
  // 晨昏天光：暖橙渐晕（同色系三段，w 走 globalAlpha）
  const gx = cw * 0.15; // 黄昏侧（破晓侧绘制时水平翻转，渐变本体以左为准）
  const gy = ch * 0.42;
  const dawn = ctx.createRadialGradient(gx, gy, 0, gx, gy, Math.max(cw, ch) * 0.8);
  dawn.addColorStop(0, 'rgba(255,148,66,0.22)');
  dawn.addColorStop(0.55, 'rgba(255,170,90,0.09)');
  dawn.addColorStop(1, 'rgba(255,150,70,0)');
  // 夜幕暗角：深蓝晕影（n 走 globalAlpha）
  const night = ctx.createRadialGradient(cw / 2, ch / 2, Math.min(cw, ch) * 0.30, cw / 2, ch / 2, Math.max(cw, ch) * 0.66);
  night.addColorStop(0, 'rgba(8,12,26,0)');
  night.addColorStop(1, 'rgba(8,12,26,0.38)');
  screenGradCache.key = key;
  screenGradCache.war = war;
  screenGradCache.dawn = dawn;
  screenGradCache.night = night;
}

/** 晨昏渐晕的水平翻转版本（破晓在东侧）：与 dawn 同尺寸缓存，仅变换矩阵不同 */
function drawDawnGlow(ctx: CanvasRenderingContext2D, cw: number, ch: number, alpha: number, flip: boolean) {
  if (alpha <= 0.15) return;
  ensureScreenGradients(ctx, cw, ch);
  ctx.save();
  if (flip) {
    ctx.translate(cw, 0);
    ctx.scale(-1, 1);
  }
  ctx.globalAlpha = alpha;
  ctx.fillStyle = screenGradCache.dawn!;
  ctx.fillRect(0, 0, cw, ch);
  ctx.restore();
}

/** —— Task 48-A3：伤害数字字体串缓存（字号随 zoom 连续变化，命中率高） —— */
const dmgFontCache = { size: -1, str: '' };
function dmgFontOf(fs: number): string {
  if (dmgFontCache.size !== fs) {
    dmgFontCache.size = fs;
    dmgFontCache.str = `bold ${fs}px ui-monospace, "SF Mono", Menlo, Consolas, monospace`;
  }
  return dmgFontCache.str;
}

/** —— P0-B：像素粒子池（世界坐标 · 对象复用 · 零热路径分配）——
 *  爆炸火花 / 血溅 / 沙尘 / 命中白闪共用一个数组对象池：死亡粒子回收到 free 表，
 *  上限硬裁（fxDensity 缩放），逐帧 update+draw 各 1-2px fillRect。字段即全部状态。 */
interface FxParticle { x: number; y: number; vx: number; vy: number; life: number; ttl: number; size: number; grav: number; col: string }
const FX_POOL: FxParticle[] = []; // 活跃粒子（swap-pop 删除）
const FX_FREE: FxParticle[] = []; // 死亡粒子回收池
const FX_CAPS_P = [120, 210, 300]; // 粒子硬上限（fxDensity 低/标准/华丽）
const FX_MUL = [0.5, 0.75, 1]; // 生成量缩放（同上三档）
/** 预置颜色常量（热路径零字符串拼接） */
const FX_SPARK_COLS = ['#ffd93d', '#ff9b2d', '#ff7b2d', '#cf3f2e', '#8d8d8d'];
const FX_BLOOD_COLS = ['#c81e16', '#8c140f', '#a01a12'];
const FX_DUST_COLS = ['#decb8d', '#cbb478', '#e8dcaa'];
const FX_HIT_COLS = ['#fff3c4', '#ffd93d'];

/** 生成粒子（池满/关闭时静默丢弃；count 已按密度档缩放） */
function fxSpawn(x: number, y: number, vx: number, vy: number, ttl: number, size: number, grav: number, col: string) {
  if (FX_POOL.length >= FX_CAPS_P[engineFxTier]) return;
  const p = FX_FREE.pop() ?? ({} as FxParticle);
  p.x = x; p.y = y; p.vx = vx; p.vy = vy;
  p.life = ttl; p.ttl = ttl; p.size = size; p.grav = grav; p.col = col;
  FX_POOL.push(p);
}
/** 引擎特效密度档位（render 开头同步一次，热路径只读数字） */
let engineFxTier = 1;

/** 粒子步进 + 绘制（动态层 B 每帧一次；swap-pop 删除零分配） */
function stepFxParticles(wc: CanvasRenderingContext2D) {
  for (let i = FX_POOL.length - 1; i >= 0; i--) {
    const p = FX_POOL[i];
    p.life--;
    if (p.life <= 0) {
      const last = FX_POOL.pop()!;
      if (i < FX_POOL.length) FX_POOL[i] = last;
      FX_FREE.push(p);
      continue;
    }
    p.x += p.vx;
    p.y += p.vy;
    p.vy += p.grav;
    wc.globalAlpha = p.life < p.ttl * 0.5 ? p.life / (p.ttl * 0.5) : 1;
    wc.fillStyle = p.col;
    wc.fillRect(Math.round(p.x), Math.round(p.y), p.size, p.size);
  }
  wc.globalAlpha = 1;
}

/** 爆炸火花（12-24 颗，橙红灰三系，带重力；n 已按密度档缩放） */
function fxSparks(px: number, py: number, n: number, seed: number) {
  for (let k = 0; k < n; k++) {
    const h = ((seed * 2654435761 + k * 2246822519) >>> 0);
    const ang = (h % 628) / 100;
    const spd = 0.18 + ((h >> 9) % 30) / 100;
    fxSpawn(
      px, py,
      Math.cos(ang) * spd, Math.sin(ang) * spd - 0.12,
      16 + (h % 18), (h & 3) === 0 ? 2 : 1, 0.014,
      FX_SPARK_COLS[h % 5],
    );
  }
}

/** —— P0-B：3×5 点阵数字字模（0-9 与负号；每行 3 位，高位在左）—— */
const DIGIT_FONT: number[][] = [
  [7, 5, 5, 5, 7], // 0
  [2, 6, 2, 2, 7], // 1
  [7, 1, 7, 4, 7], // 2
  [7, 1, 3, 1, 7], // 3
  [5, 5, 7, 1, 1], // 4
  [7, 4, 7, 1, 7], // 5
  [7, 4, 7, 5, 7], // 6
  [7, 1, 2, 2, 2], // 7
  [7, 5, 7, 5, 7], // 8
  [7, 5, 7, 1, 7], // 9
];

/** 点阵数字绘制（cx 水平居中，cy 为字模顶；只绘 0-9 与 '-'，其他字符跳过占零宽） */
function drawPixelDigits(ctx: CanvasRenderingContext2D, cx: number, cy: number, text: string, s: number, fill: string) {
  let n = 0;
  for (let k = 0; k < text.length; k++) {
    const c = text.charCodeAt(k);
    if ((c >= 48 && c <= 57) || c === 45) n++;
  }
  if (n === 0) return;
  ctx.fillStyle = fill;
  let x0 = Math.round(cx - (n * 4 * s - s) / 2);
  for (let k = 0; k < text.length; k++) {
    const c = text.charCodeAt(k);
    if (c === 45) { ctx.fillRect(x0, cy + 2 * s, s, s); x0 += 4 * s; continue; } // '-'
    const d = c - 48;
    if (d < 0 || d > 9) continue;
    const g = DIGIT_FONT[d];
    for (let row = 0; row < 5; row++) {
      const bits = g[row];
      const yy = cy + row * s;
      if (bits & 4) ctx.fillRect(x0, yy, s, s);
      if (bits & 2) ctx.fillRect(x0 + s, yy, s, s);
      if (bits & 1) ctx.fillRect(x0 + 2 * s, yy, s, s);
    }
    x0 += 4 * s;
  }
}

/** —— P0-A：国王金冠（3px 宽：#e6ba6c 主 + 亮芯；各 LOD 档位头顶通用，层 B 坐标）—— */
function drawCrown(wc: CanvasRenderingContext2D, cx: number, baseY: number) {
  wc.fillStyle = '#e6ba6c';
  wc.fillRect(cx - 1, baseY, 3, 1); // 冠带
  wc.fillRect(cx - 1, baseY - 1, 1, 1); // 左齿
  wc.fillRect(cx + 1, baseY - 1, 1, 1); // 右齿
  wc.fillStyle = '#ffe9a8';
  wc.fillRect(cx, baseY - 1, 1, 1); // 亮芯
}

/** 河道八方向（与 engine RIVER_DIRS 同序） */
const RIVER_DIRS: [number, number][] = [
  [0, 1], [1, 1], [1, 0], [1, -1], [0, -1], [-1, -1], [-1, 0], [-1, 1],
];

/** 河面波光：沿流向平移的波纹 + 偶发粼点（在 world 层逐帧绘制，代价低） */
function drawRiverFlow(engine: GameEngine, wc: CanvasRenderingContext2D, x0: number, x1: number, y0: number, y1: number) {
  const fc = engine.frameCount;
  const shimmer = fc % 2 === 0; // 波光只在偶帧绘制 → 像素风的呼吸感，也省一半开销
  for (const i of engine.riverTiles) {
    const x = i % W;
    const y = (i / W) | 0;
    if (x < x0 - 1 || x > x1 + 1 || y < y0 - 1 || y > y1 + 1) continue;
    const dir = RIVER_DIRS[engine.riverDir[i] - 1];
    if (!dir) continue;
    const px = x * 2;
    const py = y * 2;
    // 沿流向的投影相位 → 波峰向下游平移（约 0.22 帧/格 → 慢速流动感）
    // 注意：JS 取模保留符号，frameCount 大后为负 → 必须归一化到 [0,6)
    const s = x * dir[0] + y * dir[1];
    const w = (((s * 0.9 - fc * 0.22) % 6) + 6) % 6;
    if (w < 2) {
      wc.fillStyle = '#a5d8ff';
      if (dir[0] !== 0 && dir[1] !== 0) {
        // 斜向流：波纹垂直于流向，跨 tile 画两段
        wc.fillRect(px + (dir[0] > 0 ? 0 : 1), py + (dir[1] > 0 ? 0 : 1), 2, 1);
      } else if (dir[1] !== 0) {
        wc.fillRect(px, py + (dir[1] > 0 ? 1 : 0), 2, 1);
      } else {
        wc.fillRect(px + (dir[0] > 0 ? 1 : 0), py, 1, 2);
      }
    }
    // 粼点：按 tile 哈希偶发的高光白点（每 ~48 帧一闪，各 tile 错开）
    if (shimmer) {
      const h = (i * 2654435761) >>> 0;
      if ((h + (fc >> 1)) % 97 < 3) {
        wc.fillStyle = '#e4f4ff';
        wc.fillRect(px + (h & 1), py + ((h >> 3) & 1), 1, 1);
      }
    }
  }
}

/** 环境氛围粒子：海岸浪花 · 极地飘雪 · 沙漠扬尘 · 岩浆气泡 · 深海微澜
 *  逐帧只处理可见窗口；哈希门控稀疏采样，奇偶帧各画一半 → 像素风呼吸感 + 半数绘制开销 */
function drawAmbience(engine: GameEngine, wc: CanvasRenderingContext2D, x0: number, x1: number, y0: number, y1: number) {
  const fc = engine.frameCount;
  const terrain = engine.terrain;
  const tx0 = Math.max(0, Math.floor(x0));
  const tx1 = Math.min(W - 1, Math.ceil(x1));
  const ty0 = Math.max(0, Math.floor(y0));
  const ty1 = Math.min(H - 1, Math.ceil(y1));
  // —— Task 48-A2：稀疏候选遍历（原全窗逐格扫描在默认视野即 ~4 万格/帧）——
  // 候选表由引擎 setTerrain 增量维护；绘制端仅做可见窗剔除 + 哈希相位门控

  // v1.16.2：低倍率（全图视野）氛围候选减半 —— 512×320 世界全图可见时氛围层 ~6.5ms/帧（软件光栅实测），
  // 粒子在 1-2px 尺度下肉眼无法分辨密度差异
  const thin = engine.cam.zoom < 1.6 || LOW_POWER ? 1 : 0;
  // 贴岸浅水：浪花（相位沿海岸滚动闪烁）+ 浅水波光（Task 48-B3：近岸微澜，与深海微澜同族但更亮）
  for (const i of engine.ambShore) {
    const x = i % W;
    const y = (i / W) | 0;
    if (x < tx0 || x > tx1 || y < ty0 || y > ty1) continue;
    const h = (i * 2654435761) >>> 0;
    if (thin && (h & 1)) continue; // v1.16.2 低倍率稀释：全图视野下氛围粒子减半（亚像素级，肉眼无感）
    const px = x * 2;
    const py = y * 2;
    // 【闪烁根除 v1.17】拍岸浪改为连续脉动包络：旧版 (h+fc>>1)%44<9 硬开关 = 浪线 2 帧一跳的硬闪（VLM 判读为「频闪阈值效应」）；
    // 新法：44 帧周期内 0-8 渐起 / 8-14 全亮 / 14-22 渐落 / 其余静默 —— 浪头有呼吸感，不再爆闪。
    const wph = (h + fc * 0.55) % 44;
    if (wph < 22) {
      const wenv = wph < 8 ? wph / 8 : wph < 14 ? 1 : Math.max(0, 1 - (wph - 14) / 8);
      if (wenv > 0.04) {
        const up = y > 0 && terrain[i - W] >= T.SAND && terrain[i - W] !== T.LAVA;
        const dn = y < H - 1 && terrain[i + W] >= T.SAND && terrain[i + W] !== T.LAVA;
        const lf = x > 0 && terrain[i - 1] >= T.SAND && terrain[i - 1] !== T.LAVA;
        const rt = x < 255 && terrain[i + 1] >= T.SAND && terrain[i + 1] !== T.LAVA;
        if (up || dn || lf || rt) {
          // 浪头亮线（贴陆边）：连续脉动 —— 拍岸节奏更绵长
          wc.fillStyle = `rgba(234,246,255,${(0.55 + 0.45 * wenv).toFixed(3)})`;
          if (up) wc.fillRect(px, py, 2, 1);
          else if (dn) wc.fillRect(px, py + 1, 2, 1);
          if (lf) wc.fillRect(px, py, 1, 2);
          else if (rt) wc.fillRect(px + 1, py, 1, 2);
          // 漫溢漫延：脉冲中段整格淡白漫溢（浪头铺开的体积感；与静态烘焙泡沫叠出层次）
          if (wph >= 2 && wph < 6) {
            wc.fillStyle = 'rgba(224,240,252,0.30)';
            wc.fillRect(px, py, 2, 2);
          }
        }
      }
    } else if ((h + (fc >> 2)) % 137 < 4) {
      // 近岸波光：稀疏的浅青色短横线（阳光在涟漪上的碎金）
      wc.fillStyle = 'rgba(168,208,232,0.42)';
      wc.fillRect(px + (h & 1), py + ((h >> 4) & 1), 2, 1);
    }
  }
  // 极地飘雪：每 3 格一片下落雪点（列固定、行随帧下移并回绕 6px 带）
  for (const i of engine.ambSnow) {
    const x = i % W;
    const y = (i / W) | 0;
    if (x < tx0 || x > tx1 || y < ty0 || y > ty1) continue;
    if (thin && ((i * 2654435761) >>> 0 & 1)) continue;
    const h = (i * 2654435761) >>> 0;
    if (h % 3 !== 0) continue;
    const px = x * 2;
    const py = y * 2;
    const speed = 0.1 + (h % 5) * 0.04;
    const fy = py + Math.floor(((h >> 5) + fc * speed) % 6);
    // 【闪烁根除 v1.17】横摆改连续正弦（旧版 (h>>9 + fc>>3)&1 两帧一跳 = 雪点横向抖闪）
    const sway = Math.sin(fc * 0.06 + (h >> 9)) * 1.2;
    wc.fillStyle = 'rgba(248,251,255,0.85)';
    wc.fillRect(px + Math.round(sway), fy, 1, 1);
  }
  // 沙漠扬尘：偶发横向漂移的沙尘短线（顺真实风向漂移——西风带向东/信风向西）
  // 【闪烁根除 v1.17】硬开关改连续包络（旧 (h+fc>>2)%74<3 = 2 帧一跳硬闪）
  for (const i of engine.ambSand) {
    const x = i % W;
    const y = (i / W) | 0;
    if (x < tx0 || x > tx1 || y < ty0 || y > ty1) continue;
    if (thin && ((i * 2654435761) >>> 0 & 1)) continue;
    const h = (i * 2654435761) >>> 0;
    const sph = (h + fc * 0.35) % 74;
    if (sph >= 12) continue;
    const env = Math.sin((sph / 12) * Math.PI);
    if (env <= 0.05) continue;
    const px = x * 2;
    const py = y * 2;
    const [wu] = engine.nature.windAt(x >> 3, y >> 3);
    const dir = wu >= 0 ? 1 : -1;
    const dx = Math.floor(((h >> 6) + fc * 0.12) % 8) * dir;
    wc.fillStyle = `rgba(228,208,150,${(0.5 * env).toFixed(3)})`;
    wc.fillRect(px + dx, py + (h & 1), 3, 1);
  }
  // 岩浆气泡：亮橙亮黄点闪现后破灭（相位两段）
  // 【闪烁根除 v1.17】两段硬色改连续包络（旧 6/56 帧硬开关 = 气泡爆闪）
  for (const i of engine.ambLava) {
    const x = i % W;
    const y = (i / W) | 0;
    if (x < tx0 || x > tx1 || y < ty0 || y > ty1) continue;
    if (thin && ((i * 2654435761) >>> 0 & 1)) continue;
    const h = (i * 2654435761) >>> 0;
    const ph = (h + fc * 0.5) % 56;
    if (ph >= 12) continue;
    const env = Math.sin((ph / 12) * Math.PI);
    if (env <= 0.05) continue;
    const px = x * 2;
    const py = y * 2;
    wc.fillStyle = ph < 6 ? `rgba(255,179,71,${env.toFixed(3)})` : `rgba(255,217,61,${env.toFixed(3)})`;
    wc.fillRect(px + (h & 1), py + ((h >> 3) & 1), ph < 6 ? 1 : 2, 1);
  }
  // 冰面闪熠：稀疏的白色冰晶高光（相位交错闪烁）
  // 【闪烁根除 v1.17】硬闪烁改正弦脉动包络：旧版 3/91 帧硬开关 × 2 帧步进 = 冰盖上万点同步爆闪（用户主诉「雪盖一闪一闪」的视觉层主源）；
  // 新法：14 帧窗内正弦渐起渐落 —— 冰晶「呼吸式」闪烁，密度与频率不变，柔和度大幅提升。
  for (const i of engine.ambIce) {
    const x = i % W;
    const y = (i / W) | 0;
    if (x < tx0 || x > tx1 || y < ty0 || y > ty1) continue;
    if (thin && ((i * 2654435761) >>> 0 & 1)) continue;
    const h = (i * 2654435761) >>> 0;
    const ph = (h + fc * 0.45) % 91;
    if (ph >= 14) continue;
    const env = Math.sin((ph / 14) * Math.PI);
    if (env <= 0.05) continue;
    const px = x * 2;
    const py = y * 2;
    wc.fillStyle = `rgba(244,251,255,${env.toFixed(3)})`;
    wc.fillRect(px + (h & 1), py + ((h >> 3) & 1), 1, 1);
    if (((h >> 2) + fc) % 97 < 2 && env > 0.5) {
      wc.fillStyle = `rgba(191,227,242,${env.toFixed(3)})`;
      wc.fillRect(px + 1 - (h & 1), py + 1 - ((h >> 3) & 1), 1, 1);
    }
  }
  // 深海微澜：DEEP 无稀疏表（大洋巨量且哈希相位随时段轮转无法预筛）——
  // 可见窗步进采样：窗口越大采样步长越长，密度以步长倍率补偿（视觉密度守恒）
  // 【闪烁根除 v1.17】删奇偶交替门：旧版 (h>>3 & 1) !== (fc&1) 让每条微澜线逐帧亮/灭交替 = 洋面竖条扫描噪（VLM 判读）。
  // 新法：连续相位窗 + 正弦包络 —— 微澜以 ~1.2s 周期渐起渐落，密度以窗口收紧补偿（视觉密度守恒）。
  const area = (tx1 - tx0 + 1) * (ty1 - ty0 + 1);
  const stride = area > 24000 ? 3 : area > 8000 ? 2 : 1;
  const gate = Math.max(6, 2 * stride); // 接受窗随步长放大（补偿抽样密度；包络渐隐后密度感知略降，窗放宽一档）
  for (let y = ty0; y <= ty1; y += stride) {
    const row = y * W;
    for (let x = tx0 + (y & 1); x <= tx1; x += stride) {
      const i = row + x;
      if (terrain[i] !== T.DEEP) continue;
      const h = (i * 2654435761) >>> 0;
      const ph = (h + fc * 0.3) % 103;
      if (ph >= gate) continue;
      const env = Math.sin((ph / gate) * Math.PI);
      if (env <= 0.06) continue;
      const px = x * 2;
      const py = y * 2;
      // 深海微澜：稀疏的暗青色短横线（风掠过洋面）—— 正弦呼吸
      wc.fillStyle = `rgba(90,130,175,${(0.4 * env).toFixed(3)})`;
      wc.fillRect(px + (h & 1), py + ((h >> 4) & 1), 2, 1);
    }
  }
  // —— P1：深海滚动波带（沿风向推进的斜向微光，与上方微澜融合）——
  drawDeepWaves(engine, wc, tx0, tx1, ty0, ty1);
}

/** 滚动波带亮度查表（6 档加性淡白 —— 热路径零字符串拼接；上限压低避免「棋盘感」） */
const DEEP_WAVE_ALPHA = Array.from({ length: 6 }, (_, k) => `rgba(224,244,255,${(0.03 + k * 0.018).toFixed(3)})`);

/** P1 深海滚动波带：沿风向移动的斜向微光（周期 ~6s；stride 7 步进采样；只画深海格）
 *  实现：每带一条固定斜率的斜线（错开基线），只画行进波波峰尖（sin>0.8）——稀疏点缀而非连续亮带 */
function drawDeepWaves(engine: GameEngine, wc: CanvasRenderingContext2D, tx0: number, tx1: number, ty0: number, ty1: number) {
  const fc = engine.frameCount;
  const terrain = engine.terrain;
  // 风向：视口中心自然网格单元（整带同向 —— 波带是大尺度洋面特征）
  const [wu] = engine.nature.windAt((((tx0 + tx1) / 2) / CELL) | 0, ((((ty0 + ty1) / 2) / CELL) | 0));
  const dir = wu >= 0 ? 1 : -1;
  for (let band = 0; band < 2; band++) {
    // 带基线：视口纵向均布 + 慢速正弦漂移（洋面缓摆）
    const yBase = ty0 + ((band + 1) * (ty1 - ty0 + 1)) / 3 + Math.sin(fc * 0.003 + band * 2.1) * 6;
    const phaseDrift = fc * 0.045 * dir + band * 2.4; // 行进波相位（~360 帧 = 6s 一循环）
    for (let x = tx0 + band * 3; x <= tx1; x += 7) { // stride 7 步进（性能红线）
      const yy = yBase + (x - tx0) * 0.42; // 斜向坡度（与微澜短横线取向区分）
      const ty = yy | 0;
      if (ty < ty0 || ty > ty1) continue;
      if (terrain[ty * W + x] !== T.DEEP) continue; // 只画深海
      // 行进波：沿 x 的正弦，只取波峰尖（>0.8）画短促微光（加性淡白）
      const wave = Math.sin(x * 0.24 - phaseDrift);
      if (wave <= 0.8) continue;
      wc.fillStyle = DEEP_WAVE_ALPHA[Math.min(5, ((wave - 0.8) * 22) | 0)];
      wc.fillRect(x * 2, ty * 2, 5, 1);
    }
  }
}

/** 自然引擎天气层：大气网格湿度 → 漂移云团 / 雨幕 / 冬雪 + 气旋螺旋云带（world 层绘制）
 *  云随风场缓漂（正弦摆动模拟平流）；雨在湿气饱和格落下；冬季高云改降雪 */
function drawWeather(engine: GameEngine, wc: CanvasRenderingContext2D, x0: number, x1: number, y0: number, y1: number) {
  const nat = engine.nature;
  const fc = engine.frameCount;
  const winter = nat.season === 3;
  const ash = nat.ash;
  const cx0 = Math.max(0, (x0 / CELL) | 0);
  const cx1 = Math.min(AW - 1, (x1 / CELL) | 0);
  const cy0 = Math.max(0, (y0 / CELL) | 0);
  const cy1 = Math.min(AH - 1, (y1 / CELL) | 0);
  for (let cy = cy0; cy <= cy1; cy++) {
    for (let cx = cx0; cx <= cx1; cx++) {
      const i = cy * AW + cx;
      const m = nat.moist[i];
      // —— 云团（湿度 > 0.58 才可见；alpha 随湿度攀升）——
      if (m > 0.58) {
        const a = Math.min(0.5, (m - 0.58) * 1.1);
        // 风切漂移：顺风偏置 + 缓慢正弦摆动（无环绕跳变）
        const [u] = nat.windAt(cx, cy);
        const offX = Math.sin(fc * 0.008 + cx * 0.9) * 3 + Math.sign(u) * Math.min(4, Math.abs(u) * 5);
        const offY = Math.cos(fc * 0.006 + cy * 0.7) * 1.5;
        const px = cx * CELL * 2 + 2 + offX;
        const py = cy * CELL * 2 + 2 + offY;
        // 云色：冬季灰 + 火山灰棕 + 风暴铅黑
        const stormy = m > 0.82;
        let cr = 248, cg = 250, cb = 252, ca = a;
        if (winter) { cr = 224; cg = 228; cb = 234; }
        if (ash > 0.1) { cr = Math.round(cr - 40 * ash); cg = Math.round(cg - 30 * ash); cb = Math.round(cb - 10 * ash); }
        if (stormy) { cr = Math.round(cr * 0.72); cg = Math.round(cg * 0.74); cb = Math.round(cb * 0.8); ca = Math.min(0.62, a + 0.12); }
        wc.fillStyle = `rgba(${cr},${cg},${cb},${ca})`;
        wc.fillRect(px, py, 9, 5);
        wc.fillRect(px + 3, py - 3, 6, 3);
        wc.fillRect(px + 6, py + 4, 7, 3);
      }
      // —— 灰烬霾团（v2 平流场）：棕灰雾团随风漂移（喷发源下风方向的移动霾区） ——
      const ashC = nat.ashF[i];
      if (ashC > 0.1) {
        const [u2, v2] = nat.windAt(cx, cy);
        const offX = Math.sin(fc * 0.005 + cx * 0.7) * 2 + Math.sign(u2) * Math.min(5, Math.abs(u2) * 6);
        const px = cx * CELL * 2 + 1 + offX;
        const py = cy * CELL * 2 + 1 + Math.cos(fc * 0.004 + cy * 0.5) * 1.5 + v2 * 2;
        const alpha = Math.min(0.5, ashC * 0.72);
        wc.fillStyle = `rgba(${Math.round(84 + 34 * ashC)},${Math.round(76 + 28 * ashC)},${Math.round(70 + 22 * ashC)},${alpha.toFixed(3)})`;
        wc.fillRect(px, py, 10, 6);
        wc.fillRect(px + 4, py - 2, 7, 4);
      }
      // —— 雨幕 / 雪片 ——
      const rain = nat.rainCell[i];
      if (rain > 60) {
        const n = rain > 150 ? 5 : 3;
        for (let k = 0; k < n; k++) {
          const hsh = ((i * 2654435761) >>> 0) + k * 97;
          const rx = cx * CELL * 2 + (hsh % 14);
          const ry = cy * CELL * 2 + ((hsh >> 4) % 14);
          // Task 48-B3：雨落水面改画涟漪（扩散的同心环像素；雨丝落在水上不真实）
          const rTile = engine.terrain[(((ry + 8) >> 1) | 0) * W + ((rx + 1) >> 1)];
          const onWater = !winter && (rTile === T.WATER || rTile === T.DEEP);
          if (onWater) {
            const ph = ((hsh >> 3) + fc * 0.8) % 18;
            const ra = ph < 6 ? 0.5 : ph < 12 ? 0.32 : 0.16; // 三段扩散渐隐
            wc.fillStyle = `rgba(196,222,244,${ra})`;
            if (ph < 6) {
              wc.fillRect(rx, ry, 1, 1); // 落点
            } else if (ph < 12) {
              wc.fillRect(rx - 1, ry, 1, 1); // 第一圈
              wc.fillRect(rx + 1, ry, 1, 1);
              wc.fillRect(rx, ry - 1, 1, 1);
              wc.fillRect(rx, ry + 1, 1, 1);
            } else {
              wc.fillRect(rx - 2, ry, 1, 1); // 第二圈（更淡）
              wc.fillRect(rx + 2, ry, 1, 1);
            }
          } else if (winter) {
            // 冬雨化雪：慢速飘落的白点（【闪烁根除 v1.17】摆动改连续正弦 —— 旧版 2 帧一换的 0/1 横跳是「一闪一闪」观感的一部分）
            const fy = ry + Math.floor(((hsh >> 7) + fc * 0.25) % 16);
            const sway = Math.sin(fc * 0.05 + (hsh >> 9)) * 1.1;
            wc.fillStyle = 'rgba(244,250,255,0.8)';
            wc.fillRect(Math.round(rx + sway), fy, 1, 1);
          } else {
            // 雨丝：快速斜落的短线
            const fy = ry + Math.floor(((hsh >> 7) + fc * 0.9) % 16);
            wc.fillStyle = 'rgba(148,188,238,0.55)';
            wc.fillRect(rx, fy, 1, 3);
          }
        }
      } else if (winter && m > 0.5 && ((cy / AH) < 0.18 || (cy / AH) > 0.82)) {
        // 极地冬空：稀疏飘雪（无雨也有落雪的氛围）
        // 【闪烁根除 v1.17】旧版哈希掺 fc → 雪点逐帧随机重掷（无位移连续性 = 噪点式「一闪一闪」）。
        // 新法：哈希只取格身份（成员资格稳定），位置由 fc 连续推进 + 正弦横摆 + 带首尾渐隐包络 ——
        // 每片雪有稳定身份与连续轨迹，肉眼读作「雪在落」而非「在闪」。
        const hsh = ((i * 40503) >>> 0);
        if (hsh % 37 < 3) {
          const rx = cx * CELL * 2 + (hsh % 15);
          const ry = cy * CELL * 2 + ((hsh >> 5) % 15);
          const phase = (((hsh >> 8) + fc * 0.2) % 15) / 15;
          const env = Math.sin(phase * Math.PI);
          if (env > 0.08) {
            const fy = ry + Math.floor(phase * 15);
            const sway = Math.sin(fc * 0.045 + (hsh & 15)) * 1.2;
            wc.fillStyle = `rgba(238,246,255,${(0.5 * env).toFixed(3)})`;
            wc.fillRect(Math.round(rx + sway), fy, 1, 1);
          }
        }
      } else if (winter && m <= 0.62) {
        // 寒风卷雪（季节 × 万物）：温带草地/森林上空随风斜掠的雪沫——与极地飘雪、春瓣秋叶构成四季天幕语言
        const ti = (cy * CELL + 3) * W + (cx * CELL + 3);
        const tt = engine.terrain[ti];
        if (tt === T.GRASS || tt === T.FOREST) {
          // 【闪烁根除 v1.17】同极地飘雪：稳定身份 + 连续轨迹 + 渐隐包络（旧版哈希掺 fc>>1 = 雪沫每 2 帧重掷闪烁）
          const hsh = ((i * 40503) >>> 0);
          if (hsh % 31 < 4) {
            const rx = cx * CELL * 2 + (hsh % 14);
            const ry = cy * CELL * 2 + ((hsh >> 5) % 12);
            const [wu] = nat.windAt(cx, cy); // 风矢量 → 雪沫斜掠（大风卷雪的横漂感）
            const drift = Math.sign(wu) * (1.5 + Math.min(2.5, Math.abs(wu) * 2));
            const phase = (((hsh >> 7) + fc * 0.3) % 16) / 16;
            const env = Math.sin(phase * Math.PI);
            if (env > 0.06) {
              const fy = ry + Math.floor(phase * 15);
              const sway = Math.sin(fc * 0.07 + (hsh & 7)) * 1.5 + drift * env;
              const tone = (hsh >> 11) & 1; // 亮白芯 / 青白影两段雪沫（冬地表漂白后仍可辨）
              wc.fillStyle = tone ? `rgba(238,246,255,${(0.9 * env).toFixed(3)})` : `rgba(206,224,248,${(0.8 * env).toFixed(3)})`;
              wc.fillRect(Math.round(rx + sway), fy, 3, 3);
            }
          }
        }
      } else if (nat.season === 0 && m <= 0.62) {
        // 春日飘瓣（季节 × 万物）：草地/森林上空淡粉樱瓣随风缓舞——万物复苏的仪式感
        const ti = (cy * CELL + 3) * W + (cx * CELL + 3);
        const tt = engine.terrain[ti];
        if (tt === T.GRASS || tt === T.FOREST) {
          // 【闪烁根除 v1.17】稳定身份 + 连续轨迹 + 渐隐包络（旧哈希掺 fc>>1 = 花瓣每 2 帧重掷闪烁）
          const hsh = ((i * 2654435761) >>> 0);
          if (hsh % 43 < 3) {
            const rx = cx * CELL * 2 + (hsh % 15);
            const ry = cy * CELL * 2 + ((hsh >> 5) % 13);
            const phase = (((hsh >> 7) + fc * 0.12) % 14) / 14;
            const env = Math.sin(phase * Math.PI);
            if (env > 0.07) {
              const sway = Math.sin(fc * 0.05 + (hsh & 7)) * 2.2; // 花瓣轻舞
              const fy = ry + Math.floor(phase * 14);
              const pale = (hsh >> 11) & 1; // 深粉/浅粉两色瓣
              wc.fillStyle = pale ? `rgba(244,168,196,${(0.82 * env).toFixed(3)})` : `rgba(250,196,216,${(0.78 * env).toFixed(3)})`;
              // 3×3 px：天幕层小粒子在超采样+视口裁剪 blit 管线中有可见性下限（实测 2×2 会丢），3×3 恰为半格瓣面
              wc.fillRect(Math.round(rx + sway), fy, 3, 3);
            }
          }
        }
      } else if (nat.season === 2 && m <= 0.62) {
        // 秋叶辞树（季节 × 万物）：森林上空橙红金三色落叶打旋而下——金风扫林的落叶雨
        const ti = (cy * CELL + 3) * W + (cx * CELL + 3);
        const tt = engine.terrain[ti];
        if (tt === T.FOREST) {
          // 【闪烁根除 v1.17】稳定身份 + 连续轨迹 + 渐隐包络（旧哈希掺 fc>>1 = 落叶每 2 帧重掷闪烁）
          const hsh = ((i * 2246822519) >>> 0);
          if (hsh % 23 < 4) {
            const rx = cx * CELL * 2 + (hsh % 14);
            const ry = cy * CELL * 2 + ((hsh >> 5) % 12);
            const phase = (((hsh >> 7) + fc * 0.28) % 16) / 16;
            const env = Math.sin(phase * Math.PI);
            if (env > 0.06) {
              const sway = Math.sin(fc * 0.08 + (hsh & 15)) * 3; // 叶片打旋的横向摆
              const fy = ry + Math.floor(phase * 16);
              const cp = (hsh >> 12) % 3; // 橙/红/金三色叶
              wc.fillStyle = cp === 0 ? `rgba(228,118,34,${(0.85 * env).toFixed(3)})` : cp === 1 ? `rgba(202,58,38,${(0.82 * env).toFixed(3)})` : `rgba(226,164,44,${(0.84 * env).toFixed(3)})`;
              wc.fillRect(Math.round(rx + sway), fy, 3, 3); // 3×3：与花瓣同取可见性下限，落叶雨更醒目
            }
          }
        }
      }
    }
  }
  // —— 气旋/冰暴：旋转螺旋云带 + 风暴眼 ——
  for (const st of nat.storms) {
    if (st.x < x0 - 14 || st.x > x1 + 14 || st.y < y0 - 14 || st.y > y1 + 14) continue;
    const px = st.x * 2;
    const py = st.y * 2;
    const R = (3 + st.strength * 7) * 2;
    const spin = fc * 0.02 * (0.6 + st.strength);
    const ice = st.kind === 'blizzard';
    const armN = 3;
    for (let arm = 0; arm < armN; arm++) {
      for (let t = 0.25; t <= 1; t += 0.12) {
        const ang = (arm / armN) * Math.PI * 2 + spin + t * 2.6;
        const rr = t * R;
        const ax = px + Math.cos(ang) * rr;
        const ay = py + Math.sin(ang) * rr;
        const w = 5 - t * 2;
        const alpha = (st.strength * 0.5) * (1 - t * 0.45);
        wc.fillStyle = ice
          ? `rgba(214,232,246,${alpha})`
          : `rgba(${Math.round(232 - t * 40)},${Math.round(236 - t * 30)},${Math.round(242 - t * 10)},${alpha})`;
        wc.fillRect(Math.round(ax - w / 2), Math.round(ay - w / 2), Math.max(2, w), Math.max(2, w));
      }
    }
    // 风暴眼（相对晴洞）+ 中心压暗
    wc.fillStyle = ice ? 'rgba(180,210,232,0.55)' : 'rgba(198,204,214,0.5)';
    wc.fillRect(px - 2, py - 2, 4, 4);
    wc.fillStyle = ice ? 'rgba(240,248,255,0.85)' : 'rgba(252,252,252,0.85)';
    wc.fillRect(px - 1, py - 1, 2, 2);
  }
}

/** 昼夜色调插值：nightness 0(白昼)→1(深夜)
 *  三段式转场：白昼 → 暖色平台（黄金时刻，黎明/黄昏各 ~1.5s 全暖）→ 深夜蓝紫 */
function dayTintOf(p: number): { r: number; g: number; b: number; a: number; n: number } {
  let n: number;
  if (p < 0.40) n = 0;
  else if (p < 0.52) n = (p - 0.40) / 0.12;
  else if (p < 0.88) n = 1;
  else n = 1 - (p - 0.88) / 0.12;
  // 帧级复用对象：填入共享 scratch 并返回（两处调用点串行执行，无交叉持有）
  const t = dayTintScratch;
  if (n <= 0) { t.r = 255; t.g = 255; t.b = 255; t.a = 0; t.n = 0; return t; }
  if (n < 0.35) {
    // 白昼 → 暖色渐入
    const k = n / 0.35;
    t.r = 255; t.g = Math.round(255 - 73 * k); t.b = Math.round(255 - 135 * k); t.a = 0.14 + 0.22 * k; t.n = n;
    return t;
  }
  if (n <= 0.65) {
    // 黄金时刻平台：全画面暖橙笼罩（黎明与黄昏共有的一段辉煌）
    const k = (n - 0.35) / 0.3;
    t.r = 255; t.g = Math.round(182 - 14 * k); t.b = Math.round(120 - 10 * k); t.a = 0.36 + 0.10 * k; t.n = n;
    return t;
  }
  // 暖色 → 深夜（暮尽天黑 / 破晓前的最后一刻蓝）
  const k = (n - 0.65) / 0.35;
  t.r = Math.round(255 - 175 * k);
  t.g = Math.round(168 - 70 * k);
  t.b = Math.round(110 + 58 * k);
  t.a = 0.46 + 0.12 * k;
  t.n = n;
  return t;
}

/** 冬夜极光（Task 104，季节 × 万物）：极地夜空的波动光帘 —— 2px/tile 天幕坐标，加性合成柔光。
 *  夜色 n>0.35 渐入（fade 平滑），只在冬季极地雪原上空铺开；翡翠绿为主、青/紫点缀，
 *  光帘随帧波动、脊线最亮、亮斑沿脊游移。与极地飘雪/寒风卷雪构成冬季天幕三重奏。 */
function drawAurora(engine: GameEngine, sk: CanvasRenderingContext2D, nightN: number): boolean {
  if (engine.nature.season !== 3 || nightN < 0.35) return false;
  const fc = engine.frameCount;
  const fade = Math.min(1, (nightN - 0.35) / 0.4);
  // 北/南光帘锚点：极地带（cy/AH <0.18 / >0.82 → 天幕 y <58 / >262）内
  const bands = [30, 290];
  let drew = false;
  sk.globalCompositeOperation = 'lighter';
  for (let b = 0; b < 2; b++) {
    const baseY = bands[b];
    // 带底弥散光垫：光帘根部的柔光雾（线性渐变，每帧 2 次 createLinearGradient 可忽略）
    const gg = sk.createLinearGradient(0, baseY - 26, 0, baseY + 20);
    gg.addColorStop(0, 'rgba(96,255,168,0)');
    gg.addColorStop(0.5, `rgba(110,232,190,${(0.06 * fade).toFixed(3)})`);
    gg.addColorStop(1, 'rgba(96,255,168,0)');
    sk.fillStyle = gg;
    sk.fillRect(0, baseY - 26, 512, 46);
    for (let px = 0; px < 512; px += 8) {
      const wv = Math.sin(fc * 0.01 + px * 0.045 + b * 2.1);
      const wv2 = Math.sin(fc * 0.017 - px * 0.021 + b * 0.7);
      const h = (18 + 10 * wv) * (0.75 + 0.25 * wv2);
      if (h <= 3) continue;
      const yTop = baseY - h * 0.45 + Math.sin(fc * 0.013 + px * 0.09 + b * 3.1) * 3;
      const inten = 0.5 + 0.5 * Math.sin(fc * 0.023 + px * 0.31 + b * 1.3);
      const ci = (px >> 3) + b * 3;
      const tint = ci % 5 === 2 ? '138,214,255' : ci % 7 === 3 ? '186,140,255' : '96,255,168';
      const a = (0.1 + 0.14 * inten) * fade;
      sk.fillStyle = `rgba(${tint},${a.toFixed(3)})`;
      sk.fillRect(px, yTop, 10, h); // 10px 宽与步距 8 重叠 2px —— 连绵光帘而非栅栏柱
      // 顶部亮脊：光帘最亮的一线
      sk.fillStyle = `rgba(${tint},${(a * 0.85).toFixed(3)})`;
      sk.fillRect(px + 2, yTop, 6, 3);
      // 游移亮斑：沿脊线缓慢漂移的闪烁（ 每 11 根一根，帧推进带来漂移感）
      if (((px >> 3) + (fc >> 4)) % 11 === 0) {
        sk.fillStyle = `rgba(224,255,238,${(0.4 * fade).toFixed(3)})`;
        sk.fillRect(px + 2, yTop - 1, 1, 1);
      }
      drew = true;
    }
  }
  sk.globalCompositeOperation = 'source-over';
  return drew;
}

/** 雨后彩虹/月虹（Task 110/113，天气 × 天幕）：骤歇暴雨上空的虹——
 *  昼虹：七色同心弧，亮度随昼夜门渐隐（黄昏淡出）；月虹（Task 113）：深夜骤停暴雨的罕见变体，
 *  月光太暗人眼只见苍白——去饱和银蓝单色系、alpha 更低，夜色越深越显（门控与昼虹反向）。
 *  与雨丝/雷暴/流星构成完整天幕戏剧。性能 7 次 stroke 弧/帧。 */
function drawRainbow(engine: GameEngine, sk: CanvasRenderingContext2D, nightN: number): boolean {
  const nat = engine.nature;
  if (nat.rainbowTTL <= 0) return false;
  const moon = nat.rainbowMoon;
  if (moon ? nightN < 0.45 : nightN > 0.35) return false; // 昼虹黄昏淡出 / 月虹夜浅不显
  const ttl = nat.rainbowTTL;
  // 渐入 10%（首 240 tick）→ 常亮 → 渐出 40%（尾 960 tick）× 昼夜门（昼虹夜淡 / 月虹昼淡）
  const dayGate = moon ? Math.max(0, Math.min(1, (nightN - 0.45) / 0.25)) : Math.max(0, 1 - nightN / 0.35);
  const fade = (ttl > 2160 ? (2400 - ttl) / 240 : ttl < 960 ? ttl / 960 : 1) * dayGate;
  if (fade <= 0.01) return false;
  const fc = engine.frameCount;
  const cx = nat.rainbowX * 2 + Math.sin(fc * 0.003) * 2;
  const cy = Math.max(84, nat.rainbowY * 2 - 26); // 弧心钳制：保证弧顶不入画外
  // 月虹：低照度下人眼视锥失灵 → 只见苍白（去饱和银蓝系七档，保留微弱色序暗示）
  const COLORS = moon
    ? ['198,214,238', '190,224,234', '212,230,240', '188,214,226', '192,208,238', '202,216,242', '208,212,234']
    : ['255,66,66', '255,152,44', '255,224,66', '96,224,96', '72,192,255', '96,116,255', '176,96,236'];
  const aBase = moon ? 0.055 : 0.09; // 月虹更淡：若隐若现的月光幽灵
  sk.globalCompositeOperation = 'lighter';
  for (let k = 0; k < 7; k++) {
    sk.strokeStyle = `rgba(${COLORS[k]},${(aBase * fade).toFixed(3)})`;
    sk.lineWidth = 2.4;
    sk.beginPath();
    sk.arc(cx, cy, 64 - k * 2 + Math.sin(fc * 0.006 + k * 0.9) * 1.2, Math.PI, 2 * Math.PI);
    sk.stroke();
  }
  sk.globalCompositeOperation = 'source-over';
  return true;
}

/** 晴夜流星（Task 112，天文 × 天幕）：深夜晴空一道白金色亮痕倏然划过——
 *  头部亮核 + 渐隐尾迹，自随机方向斜落；夜色足够深才可见（n>0.45 渐显）。
 *  与极光（冬夜常驻）/神光（夏日白昼）/彩虹（雨后白昼）补全天幕家族的天文象限：
 *  稀有（60-150s 间隔）、短暂（约 1s 划过）、万里无云才显。
 *  运动为 tick 驱动 6 段步进（像素定格动画语感；speed=0 冻结 → QA 可截图）。
 *  性能：寿命期内 1 渐变 stroke + 1 头部亮核/帧，寿命外零开销。 */
function drawMeteor(engine: GameEngine, sk: CanvasRenderingContext2D, nightN: number): boolean {
  const nat = engine.nature;
  if (nat.meteorTTL <= 0 || nightN < 0.45) return false;
  const fade = Math.min(1, (nightN - 0.45) / 0.25);
  const t = 1 - nat.meteorTTL / 60; // 0→1：TTL 越小飞得越远
  const env = (0.55 + 0.45 * t) * (t < 0.7 ? 1 : (1 - t) / 0.3); // 亮起即现、尾段渐熄
  if (env <= 0.02) return false;
  const x = nat.meteorX * 2 + nat.meteorDx * t * 96; // 全程 96 天幕 px（≈48 tile）
  const y = nat.meteorY * 2 + nat.meteorDy * t * 96;
  const tail = 30 + 16 * env;
  const tx = x - nat.meteorDx * tail;
  const ty = y - nat.meteorDy * tail;
  const g = sk.createLinearGradient(tx, ty, x, y);
  g.addColorStop(0, 'rgba(255,244,214,0)');
  g.addColorStop(0.65, `rgba(255,240,198,${(0.42 * env * fade).toFixed(3)})`);
  g.addColorStop(1, `rgba(255,250,232,${(0.72 * env * fade).toFixed(3)})`);
  sk.globalCompositeOperation = 'lighter';
  sk.strokeStyle = g;
  sk.lineWidth = 1.8;
  sk.lineCap = 'round';
  sk.beginPath();
  sk.moveTo(tx, ty);
  sk.lineTo(x, y);
  sk.stroke();
  sk.fillStyle = `rgba(255,252,240,${(0.95 * env * fade).toFixed(3)})`;
  sk.fillRect(x - 1.2, y - 1.2, 2.6, 2.6); // 头部亮核
  sk.lineCap = 'butt';
  sk.globalCompositeOperation = 'source-over';
  return true;
}

/** 夏日神光（Task 105，季节 × 万物）：夏季白昼天幕的烈日光柱 —— 金色加性光带自天顶斜落，
 *  倾角随太阳方位（晨东暮西）、亮度随太阳高度呼吸、位置缓慢游移。
 *  四季天幕的最后一块拼图：春瓣/秋叶/冬雪·极光之后，盛夏烈日有了自己的光。
 *  门控与极光对仗：仅夏季 × 白昼（夜色 n>0.3 渐隐）× 大气 × 昼夜偏好，性能 ~8 fillRect+4 渐变/帧。 */
function drawSunRays(engine: GameEngine, sk: CanvasRenderingContext2D, nightN: number): boolean {
  if (engine.nature.season !== 1 || nightN > 0.3) return false;
  const fc = engine.frameCount;
  const sun = sunCached(engine);
  const fade = Math.max(0, Math.min(1, sun.level * (1 - nightN / 0.3)));
  if (fade < 0.06) return false;
  const tilt = sun.sx * 46; // 影子方位 → 光柱倾角（光自天顶射向影子侧，晨斜东暮斜西、正午近乎垂直）
  sk.globalCompositeOperation = 'lighter';
  let drew = false;
  for (let b = 0; b < 4; b++) {
    // 主光带：基准位 + 缓慢游移 + 倾角（正午聚合垂直，晨昏整组斜列）
    const bx = 48 + b * 132 + Math.sin(fc * 0.0019 + b * 1.7) * 30 + tilt * 0.22;
    const w = 13 + 6 * Math.sin(fc * 0.0027 + b * 2.3); // 7-19px 光带宽度呼吸
    const a = (0.10 + 0.07 * Math.sin(fc * 0.0047 + b * 1.1)) * fade;
    if (a <= 0.004 || w <= 3) continue;
    // 光带本体：云隙亮源最亮 → 落地渐隐（线性渐变，每帧 4 次可忽略）
    const gg = sk.createLinearGradient(0, 0, 0, 320);
    gg.addColorStop(0, `rgba(255,240,190,${(a * 2.0).toFixed(3)})`);
    gg.addColorStop(0.3, `rgba(255,228,150,${(a * 1.35).toFixed(3)})`);
    gg.addColorStop(0.7, `rgba(255,220,140,${(a * 0.75).toFixed(3)})`);
    gg.addColorStop(1, 'rgba(255,220,140,0)');
    sk.fillStyle = gg;
    sk.beginPath();
    sk.moveTo(bx, 0);
    sk.lineTo(bx + w, 0);
    sk.lineTo(bx + w + tilt, 320);
    sk.lineTo(bx + tilt, 320);
    sk.closePath();
    sk.fill();
    // 内亮芯：窄而亮的中心线（云隙光最亮的一缕）
    sk.fillStyle = `rgba(255,244,206,${(a * 1.7).toFixed(3)})`;
    sk.beginPath();
    sk.moveTo(bx + w * 0.3, 0);
    sk.lineTo(bx + w * 0.7, 0);
    sk.lineTo(bx + w * 0.55 + tilt, 320);
    sk.lineTo(bx + w * 0.25 + tilt, 320);
    sk.closePath();
    sk.fill();
    // —— 地表亮斑（Task 106，Task 105 遗留①）：光柱沿线的淡金椭圆光斑 ——
    // 亮地形（沙漠/雪原）上平直光带会被背景亮度吞没；径向渐变的落点光斑保持可辨，
    // 三个纬度站随光带游移 + 倾角平移 + 半径呼吸（12-28px），椭圆压扁自带「贴地」透视感。
    for (let s2 = 0; s2 < 3; s2++) {
      const gy = 96 + s2 * 104; // 96/200/304 —— 世界 y=48/100/152 三个纬度站
      const gx = bx + w * 0.5 + tilt * (gy / 320); // 站点横坐标沿光带倾角平移
      const rr = 20 + 8 * Math.sin(fc * 0.0031 + b * 1.9 + s2 * 2.6);
      if (rr <= 4) continue;
      const rg = sk.createRadialGradient(gx, gy, 1, gx, gy, rr);
      rg.addColorStop(0, `rgba(255,236,180,${(a * 1.2).toFixed(3)})`);
      rg.addColorStop(0.55, `rgba(255,226,150,${(a * 0.55).toFixed(3)})`);
      rg.addColorStop(1, 'rgba(255,226,150,0)');
      sk.fillStyle = rg;
      sk.beginPath();
      sk.ellipse(gx, gy, rr, rr * 0.62, 0, 0, Math.PI * 2);
      sk.fill();
    }
    drew = true;
  }
  sk.globalCompositeOperation = 'source-over';
  return drew;
}

/** —— 质感工程 v3（Task 49）：夜间辉光缓冲（512² 精灵坐标系，与单位层同构） ——
 *  光晕不再以方块矩形直接画进 worldCanvas（放大后呈块状光斑），而是画进低分
 *  辨率 glowCanvas，再经 blurCanvas 降采样后在屏幕侧以 lighter 加性合成 ——
 *  双线性放大的软渐变 = 真·bloom（商业引擎夜光标配）。懒创建保 SSR 安全。 */
let glowCanvas: HTMLCanvasElement | null = null;
let glowCtx: CanvasRenderingContext2D | null = null;
let blurCanvas: HTMLCanvasElement | null = null;
let blurCtx: CanvasRenderingContext2D | null = null;
/** —— 质感工程 v3（Task 49）：低分辨率粒子双缓冲 ——
 *  氛围/云影/湿沙（地幕）与天气/闪电（天幕）全部改画到 512²（2px/格）画布：
 *  粒子是无定形软点，在 2048 超采样画布上光栅浪费 16 倍；低分粒子层是商业
 *  引擎的标配架构。两画布每帧全清 + 屏幕侧按 zoom/2 镜头变换分别合成在
 *  地形之上 / 世界层之上 —— 层级与旧管线严格一致。 */
let groundCanvas: HTMLCanvasElement | null = null;
let groundCtx: CanvasRenderingContext2D | null = null;
let skyCanvas: HTMLCanvasElement | null = null;
let skyCtx: CanvasRenderingContext2D | null = null;
function ensureFx() {
  if (groundCtx && skyCtx) return;
  groundCanvas = document.createElement('canvas');
  groundCanvas.width = 512;
  groundCanvas.height = 320;
  groundCtx = groundCanvas.getContext('2d')!;
  skyCanvas = document.createElement('canvas');
  skyCanvas.width = 512;
  skyCanvas.height = 320;
  skyCtx = skyCanvas.getContext('2d')!;
}

function ensureGlow() {
  if (glowCtx && blurCtx) return;
  glowCanvas = document.createElement('canvas');
  glowCanvas.width = W * 2; // v1.16.2：随世界尺寸（2px/格）
  glowCanvas.height = H * 2;
  glowCtx = glowCanvas.getContext('2d')!;
  blurCanvas = document.createElement('canvas');
  blurCanvas.width = W; // v1.16.2：随世界尺寸（1px/格，世界坐标系整幅铺满）
  blurCanvas.height = H;
  blurCtx = blurCanvas.getContext('2d')!;
}

/** —— Task 71 性能：静态地形/道具合成层 ——
 *  地形与道具两块 2048² 离屏画布每帧各做一次全幅 blit；合并为单张 staticCanvas
 *  后屏幕侧少一次全幅光栅。增量同步靠引擎的 terrainFlushBox/propsFlushBox（设备像素
 *  脏盒，render 消费后清零）；源画布身份变化（新世界/HMR）时全量重合成。 */
let staticCanvas: HTMLCanvasElement | null = null;
let staticCtx: CanvasRenderingContext2D | null = null;
let staticTerrainSrc: HTMLCanvasElement | null = null;
let staticPropsSrc: HTMLCanvasElement | null = null;
function syncStatic(engine: GameEngine) {
  if (!staticCanvas) {
    staticCanvas = document.createElement('canvas');
    staticCanvas.width = engine.terrainCanvas.width;
    staticCanvas.height = engine.terrainCanvas.height;
    staticCtx = staticCanvas.getContext('2d')!;
  }
  const sc = staticCtx!;
  if (staticTerrainSrc !== engine.terrainCanvas || staticPropsSrc !== engine.propsCanvas) {
    staticTerrainSrc = engine.terrainCanvas;
    staticPropsSrc = engine.propsCanvas;
    sc.clearRect(0, 0, staticCanvas.width, staticCanvas.height);
    sc.drawImage(engine.terrainCanvas, 0, 0);
    sc.drawImage(engine.propsCanvas, 0, 0);
    engine.terrainFlushBox = null;
    engine.propsFlushBox = null;
    return;
  }
  const tb = engine.terrainFlushBox;
  engine.terrainFlushBox = null;
  const pb = engine.propsFlushBox;
  engine.propsFlushBox = null;
  if (tb) sc.drawImage(engine.terrainCanvas, tb.x, tb.y, tb.w, tb.h, tb.x, tb.y, tb.w, tb.h);
  if (pb) sc.drawImage(engine.propsCanvas, pb.x, pb.y, pb.w, pb.h, pb.x, pb.y, pb.w, pb.h);
}

/** v1.17.2 低配模式（模块级常量：低内存/少核设备）：远树上限减半、氛围粒子减半——用观感余量换流畅度。
 *  （静态合成层保留：无头软件光栅实测「地形/道具分两次缩放 blit」比单次合成 blit 多 ≈10ms/帧，
 *  软件渲染的低配机反而更慢；42MB 副本的内存压力留给下一代 4px/格烘焙解决） */
export const LOW_POWER: boolean = (() => {
  if (typeof navigator === 'undefined') return false;
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  const cores = navigator.hardwareConcurrency ?? 8;
  return mem <= 4 || cores <= 4;
})();

/** —— Task 71 性能：视口联合清屏状态（用户空间坐标，1024²） ——
 *  worldCanvas 所有绘制均视口剔除（特效最大 ±20 tile）；只需清「当前∪上一帧」视口
 *  （含 22 tile 余量）即可保证视口外永远无残影。默认 zoom 下清屏面积从 100% 降至 ~15%。 */
let lastWcClear: { x0: number; y0: number; x1: number; y1: number } | null = null; // v1.17.2 退役（视口画布整幅清屏），保留重置钩子

// ============ v0.94 深度排序基础设施（建筑/树/单位统一 y 序 —— 根除重叠错序） ============
/** 帧级复用集合/数组（免每帧分配；length=0 / clear() 复位） */
const visBldScratch: Building[] = [];
const visDecorScratch: DecorBuilding[] = [];
const visUnitScratch: Unit[] = [];
const farTreeScratch: number[] = [];
const nearTreeScratch: number[] = [];
/** 远树物种分桶（drawFarTrees MINI/DOT 档；帧级复用免 GC） */
const farBucketScratch = new Map<string, number[]>();
/** 近树 tile 标记：由可见单位/建筑反向盖章（O(主体×16)）—— 正向扫树×扫单位是 O(树×单位)，
 *  密林+大种群时 60 万次距离判定/帧。Uint8Array + 世代号免每帧清零免 Set 哈希。 */
const nearTreeFlag = new Uint8Array(W * H);
let nearTreeGen = 0;
/** 盖章：把 (x,y) 半径 r 内的森林 tile 标记为近树（这些树需全精灵参与 y 排序）。
 *  世代号 0..255 循环；回卷时 40KB 清零一次（每 255 帧一次，均摊可忽略） */
function stampNearTrees(engine: GameEngine, x: number, y: number, r: number) {
  const terrain = engine.terrain;
  const FOREST = T.FOREST; // 热循环常量局部化（枚举命名空间属性访问不出循环）
  const tx0 = Math.max(0, Math.floor(x - r));
  const tx1 = Math.min(W - 1, Math.ceil(x + r));
  const ty0 = Math.max(0, Math.floor(y - r));
  const ty1 = Math.min(H - 1, Math.ceil(y + r));
  for (let ty = ty0; ty <= ty1; ty++) {
    const row = ty * W;
    for (let tx = tx0; tx <= tx1; tx++) {
      const i = row + tx;
      if (terrain[i] === FOREST) nearTreeFlag[i] = nearTreeGen;
    }
  }
}
type DepthItem = { y: number; u?: Unit; b?: Building; ti?: number; d?: DecorBuilding };
const depthPool: DepthItem[] = [];
const depthList: DepthItem[] = [];
/** 人形系种族精灵名（与 art/draw.ts PERSON_RACE_LOOKUP 同集合——快路分派用） */
const PERSON_RACE_LOOKUP_SET = new Set(['mage', 'skeleton', 'whitewalker', 'vampire']);
/** v1.17.2 视口合成层变换（每帧由 render 设定）：用户空间（4px/格）→ 视口画布设备像素。
 *  layerBS = 2*S（层 B = ×2 精灵坐标系）；layerBT = 平移。供深度 pass / 色点快路等需要「回到层 B」的辅助函数使用。 */
let layerBS = 4;
let layerBTx = 0;
let layerBTy = 0;
function setLayerB(wc: CanvasRenderingContext2D): void {
  wc.setTransform(layerBS, 0, 0, layerBS, layerBTx, layerBTy);
}
/** v1.17.1：全帧阴影矩形批（层 B 坐标，[x,y,w,h]×N） */
const shadowRectScratch: number[] = [];
function depthItem(y: number, u?: Unit, b?: Building, ti?: number, d?: DecorBuilding): DepthItem {
  const it = depthPool[depthList.length] ?? (depthPool[depthList.length] = { y: 0 });
  it.y = y; it.u = u; it.b = b; it.ti = ti; it.d = d;
  depthList.push(it); // ← 池项入列（漏写 push = 整个排序 pass 空转）
  return it;
}

/** 远树绘制：FULL/FINE 档用真精灵（与近树同物种同季节 —— 跨 zoom 无风格跳变）；
 *  MINI/DOT 档 v0.98 重写：接入 treeAt 林相门（与 FULL 档同源）。
 *  旧病：MINI/DOT 分支对每个森林 tile 无脑填 4×4 纯色冠块（+干），不过林相
 *  密度门 —— 林窗/空地也被填成实心色毯，冠色又与树精灵冠层同色（M/D）
 *  → 森林 = 「树下糊在一起、和树同色的一层」，叠在绿地底色上；且 v0.97
 *  林相系统在 zoom < 5.35 档整体失效（缩小即回均匀糊块）。
 *  新法：treeAt 同门过滤（null = 林窗透地）、物种分色（THB 植被色板）、
 *  亚格抖动（±1 用户px）、尺寸梯度三档冠块 —— 跨 zoom 林相连续。
 *  性能：分桶批量 fillStyle（每物种一次）；treeAt ~40 flops/格 ≤4000 格。 */
const FAR_TREE_COL: Record<string, string> = {
  oak: '#4f6838', oak2: '#3d5230', pine: '#324c38', pine2: '#324c38',
  birch: '#8c984e', autRed: '#a84a2c', autGold: '#b88a36',
  bare: '#6e4d30', pineSnow: '#466446', shrub: '#4f6838',
};
function drawFarTrees(wc: CanvasRenderingContext2D, tiles: number[], engine: GameEngine, tier: number) {
  const season = engine.nature.season;
  if (tier >= LOD_TIER.FULL) {
    // 全档真精灵：远树也走 THB 物种（不参与深度排序 —— 距主体 ≥1.6 tile，冠溢出不会错误遮挡）
    // v0.97：林相噪声 + 气候通道 + 亚格抖动（与近树同源 —— 跨 zoom 无风格跳变）
    const fctx: ForestCtx = { seed: engine.seed, temp: engine.tempMap, moist: engine.moistMap };
    drawFarTreesArt(wc, tiles, fctx, season);
    return;
  }
  const dotTier = tier === LOD_TIER.DOT;
  const fctx: ForestCtx = { seed: engine.seed, temp: engine.tempMap, moist: engine.moistMap };
  // —— 物种分桶（i, jx, jy, size 四元组扁平存储；fillStyle 每桶一次） ——
  const bySp = farBucketScratch;
  bySp.clear();
  for (let k = 0; k < tiles.length; k++) {
    const i = tiles[k];
    const tr = treeAt(i % W, (i / W) | 0, season, fctx);
    if (!tr) continue; // 林窗/空地 → 透出林床地面（旧版此处也被填满 = 糊层本体）
    let arr = bySp.get(tr.name);
    if (!arr) bySp.set(tr.name, arr = []);
    arr.push(i, tr.ox >> 1, tr.oy >> 1, tr.size); // ±3 art px → ±1 用户px（4px/格系）
  }
  if (bySp.size === 0) return;
  // —— 主干批量（MINI 档；BARK_MID 统一色；灌木贴地无干）—— v1.17.1：按物种合成单一路径再一次填充
  //     （rect() 只累加子路径；旧版逐树 fillRect 4000×2 次 ≈ 8000 次独立绘制调用） ——
  if (!dotTier) {
    wc.fillStyle = '#6e4d30';
    wc.beginPath();
    for (const [name, arr] of bySp) {
      if (name === 'shrub') continue;
      for (let k = 0; k < arr.length; k += 4) {
        const i = arr[k];
        wc.rect((i % W) * 4 + 1 + arr[k + 1], (((i / W) | 0) * 4) + 1 + arr[k + 2], 1, 2);
      }
    }
    wc.fill();
  }
  // —— 冠块按物种色批量（尺寸梯度 → 冠层参差；DOT 档只画成树 2×2 点） ——
  for (const [name, arr] of bySp) {
    if (dotTier && name === 'shrub') continue; // 色点档灌木不可见，省置桶
    wc.fillStyle = FAR_TREE_COL[name] ?? '#4f6838';
    wc.beginPath();
    for (let k = 0; k < arr.length; k += 4) {
      const i = arr[k];
      const bx = (i % W) * 4 + arr[k + 1];
      const by = (((i / W) | 0) * 4) + arr[k + 2];
      if (dotTier) {
        // v0.98：尺寸梯度撒点（2×2/2×1/1×1）—— 旧统一 2×2 在 2px/格下相邻
        // 冠点相连成实心色带，超远视角森林仍糊；小树退为 1×1 让林床透出
        if (arr[k + 3] >= 1) wc.rect(bx + 1, by + 1, 2, 2);
        else if (arr[k + 3] >= 0.9) wc.rect(bx + 1, by + 1, 2, 1);
        else wc.rect(bx + 1, by + 1, 1, 1);
      } else if (name === 'shrub') {
        wc.rect(bx + 1, by + 1, 2, 2);
      } else if (arr[k + 3] >= 1) {
        wc.rect(bx, by - 2, 3, 3); // 满尺寸：3×3 冠，上溢半格
      } else if (arr[k + 3] >= 0.9) {
        wc.rect(bx, by - 1, 3, 2); // 中树：3×2 冠
      } else {
        wc.rect(bx + 1, by, 2, 2); // 幼树：2×2 冠
      }
    }
    wc.fill();
  }
}

//（近树判定已改为 stampNearTrees 反向盖章 —— 见上；本函数已删）

/** 昼夜光影总成（质感工程 v3 改造）：夜间光源辉光 → glowCanvas（屏幕侧 bloom 合成），
 *  建筑窗灯亮芯仍直画 worldCanvas 保锐利；昼夜色调已移至屏幕空间（render 主流程） */
function applyLighting(engine: GameEngine, wc: CanvasRenderingContext2D, x0: number, x1: number, y0: number, y1: number) {
  const t = dayTintOf(engine.dayPhase());
  if (t.n < 0.18) return; // 天未黑透不点灯
  ensureGlow();
  const g = glowCtx!;
  g.clearRect(0, 0, W * 2, H * 2);
  const glow = Math.min(1, (t.n - 0.15) / 0.5); // 辉光强度随夜色攀升
  const fc = engine.frameCount;
  let budget = 170; // 光源预算：防大火灾/岩浆海拖帧
  // —— 三层光晕色仅随 glow（帧内常量）变化 → 提出循环，免逐建筑拼接字符串 ——
  const haloOuter = `rgba(255,196,110,${(0.16 * glow).toFixed(3)})`;
  const haloMid = `rgba(255,214,140,${(0.22 * glow).toFixed(3)})`;
  const haloInner = `rgba(255,232,170,${(0.26 * glow).toFixed(3)})`;
  // —— 城市灯火：可见建筑亮起暖黄窗 + 微光晕（文明在黑夜里闪耀） ——
  for (const b of engine.buildings) {
    if (budget <= 0) break;
    if (b.x < x0 - 2 || b.x > x1 + 2 || b.y < y0 - 3 || b.y > y1 + 3) continue;
    const civ = engine.civs[b.civ];
    if (!civ || !civ.alive) continue;
    const px = b.x * 2;
    const py = b.y * 2;
    // 光晕（三层矩形软衰减 → glowCanvas，经 bloom 模糊后呈连续渐变）
    g.fillStyle = haloOuter;
    g.fillRect(px - 3, py - 5, 9, 9);
    g.fillStyle = haloMid;
    g.fillRect(px - 2, py - 4, 7, 7);
    g.fillStyle = haloInner;
    g.fillRect(px - 1, py - 3, 5, 5);
    // 窗灯：1-2 格暖黄像素（受击受损的建筑半数熄灯）—— 亮芯直画世界层保锐利
    const bhp = engine.bHp.get(b.i);
    const lit = bhp == null || bhp > (BUILDING_DEFS[b.kind]?.hp ?? 70) * 0.35;
    if (lit) {
      wc.fillStyle = `rgba(255,224,150,${(0.75 + 0.2 * Math.sin((fc + b.i * 7) * 0.05)) * glow})`;
      wc.fillRect(px + 1, py - 3, 1, 1);
      if ((b.i & 1) === 0) wc.fillRect(px, py - 2, 1, 1);
    }
    budget--;
  }
  // —— 火焰光晕：燃烧处橘红摇曳（→ glowCanvas） ——
  for (const i of engine.fireSet) {
    if (budget <= 0) break;
    const x = i % W;
    const y = (i / W) | 0;
    if (x < x0 - 2 || x > x1 + 2 || y < y0 - 2 || y > y1 + 2) continue;
    const px = x * 2;
    const py = y * 2;
    const flick = 0.75 + 0.25 * Math.sin((fc + i * 13) * 0.09);
    g.fillStyle = `rgba(255,130,40,${(0.22 * glow * flick).toFixed(3)})`;
    g.fillRect(px - 3, py - 3, 8, 8);
    g.fillStyle = `rgba(255,170,70,${(0.26 * glow * flick).toFixed(3)})`;
    g.fillRect(px - 2, py - 2, 6, 6);
    g.fillStyle = `rgba(255,200,90,${(0.22 * glow * flick).toFixed(3)})`;
    g.fillRect(px - 1, py - 1, 4, 4);
    budget--;
  }
  // —— 岩浆暖光：大地深处的赤色呼吸（哈希门控 1/3 采样；→ glowCanvas） ——
  const terrain = engine.terrain;
  const tx0 = Math.max(0, Math.floor(x0));
  const tx1 = Math.min(W - 1, Math.ceil(x1));
  const ty0 = Math.max(0, Math.floor(y0));
  const ty1 = Math.min(H - 1, Math.ceil(y1));
  for (let y = ty0; y <= ty1 && budget > 0; y++) {
    const row = y * W;
    for (let x = tx0; x <= tx1; x++) {
      const i = row + x;
      if (terrain[i] !== T.LAVA) continue;
      const h = (i * 2654435761) >>> 0;
      if (h % 3 !== 0) continue;
      const breathe = 0.7 + 0.3 * Math.sin((fc + h % 100) * 0.02);
      const px = x * 2;
      const py = y * 2;
      g.fillStyle = `rgba(255,110,30,${(0.15 * glow * breathe).toFixed(3)})`;
      g.fillRect(px - 3, py - 3, 8, 8);
      g.fillStyle = `rgba(255,160,60,${(0.18 * glow * breathe).toFixed(3)})`;
      g.fillRect(px - 1, py - 1, 4, 4);
      budget--;
    }
  }
  // —— Task 48-B2：夜间萤火虫（草地/森林上空漂浮闪烁的暖绿光点；→ glowCanvas 软光更梦幻） ——
  // 无状态虚拟粒子：8×8 格块哈希门控 + Lissajous 漂移 + 平方正弦锐闪（零内存零维护）
  if (engine.fxPrefs.ambience && t.n > 0.55) {
    const fg = Math.min(1, (t.n - 0.55) / 0.35) * glow; // 夜越深萤越亮
    for (let by = ty0 >> 3; by <= (ty1 >> 3); by++) {
      for (let bx = tx0 >> 3; bx <= (tx1 >> 3); bx++) {
        const bh = ((bx * 73856093) ^ (by * 19349663)) >>> 0;
        if (bh % 100 >= 13) continue; // ~13% 的块有萤
        const cx = bx * 8 + 4;
        const cy = by * 8 + 4;
        // 块中心须为草地/森林（萤火虫栖于植被）
        const tt = terrain[(cy | 0) * W + (cx | 0)];
        if (tt !== T.GRASS && tt !== T.FOREST) continue;
        // Lissajous 慢漂移（双频正交正弦 = 自然游走轨迹）
        const wx = cx + Math.sin(fc * 0.011 + bh % 10) * 2.8;
        const wy = cy + Math.cos(fc * 0.007 + (bh >> 4) % 10) * 2.2;
        // 锐闪：平方正弦（大部分时间暗，偶尔亮起一瞬）
        const blink = Math.max(0, Math.sin(fc * 0.045 + bh % 20));
        const b2 = blink * blink;
        if (b2 < 0.12) continue;
        const px = wx * 2;
        const py = wy * 2;
        const a = (0.55 * b2 * fg).toFixed(3);
        // 微光晕 + 亮芯（暖绿；bloom 后呈真实萤光）
        g.fillStyle = `rgba(150,220,90,${(0.16 * b2 * fg).toFixed(3)})`;
        g.fillRect(px - 1.5, py - 1.5, 3, 3);
        g.fillStyle = `rgba(210,255,140,${a})`;
        g.fillRect(px - 0.5, py - 0.5, 1, 1);
      }
    }
  }
}

/** 云影：云团在地面投下随风漂移的暗斑（太阳方位驱动偏移；与云本体共用漂移相位）
 *  只在白天太阳有一定高度时投影 —— 夜云无影 */
function drawCloudShadows(engine: GameEngine, wc: CanvasRenderingContext2D, x0: number, x1: number, y0: number, y1: number) {
  const sun = sunCached(engine);
  if (sun.level < 0.42) return;
  const nat = engine.nature;
  const fc = engine.frameCount;
  const offX = Math.round(sun.sx * sun.len * 5);
  const offY = Math.round(sun.sy * sun.len * 2.5);
  const a = 0.05 + (1 - sun.level) * 0.10;
  const cx0 = Math.max(0, (x0 / CELL) | 0);
  const cx1 = Math.min(AW - 1, (x1 / CELL) | 0);
  const cy0 = Math.max(0, (y0 / CELL) | 0);
  const cy1 = Math.min(AH - 1, (y1 / CELL) | 0);
  wc.fillStyle = `rgba(18,26,44,${a.toFixed(3)})`;
  for (let cy = cy0; cy <= cy1; cy++) {
    for (let cx = cx0; cx <= cx1; cx++) {
      const i = cy * AW + cx;
      const m = nat.moist[i];
      if (m <= 0.62) continue;
      const [u] = nat.windAt(cx, cy);
      const driftX = Math.sin(fc * 0.008 + cx * 0.9) * 3 + Math.sign(u) * Math.min(4, Math.abs(u) * 5);
      const driftY = Math.cos(fc * 0.006 + cy * 0.7) * 1.5;
      const px = cx * CELL * 2 + 2 + driftX + offX;
      const py = cy * CELL * 2 + 2 + driftY + offY;
      wc.fillRect(px, py, 9, 5);
      wc.fillRect(px + 3, py - 3, 6, 3);
      wc.fillRect(px + 6, py + 4, 7, 3);
    }
  }
}

/** 动态战线（战时虚国界）：占领格画国色斜纹覆盖 —— 强度越高越实，临界闪白。
 *  与政治版图的双重国界：主权色（terrain 层）之上叠占领方虚界，战争地理一目了然 */
function drawFrontline(engine: GameEngine, wc: CanvasRenderingContext2D, x0: number, x1: number, y0: number, y1: number) {
  if (engine.occSet.size === 0) return;
  const fc = engine.frameCount;
  for (const i of engine.occSet) {
    const x = i % W;
    const y = (i / W) | 0;
    if (x < x0 - 1 || x > x1 + 1 || y < y0 - 1 || y > y1 + 1) continue;
    const oc = engine.occCiv[i];
    if (oc < 0) continue;
    const civ = engine.civs[oc];
    if (!civ || !civ.alive) continue;
    const str = engine.occStr[i];
    const px = x * 4;
    const py = y * 4;
    // 国色底：强度映射透明度（0.24 → 0.62 —— 推进中越来越实）
    wc.globalAlpha = 0.24 + str * 0.0038;
    wc.fillStyle = civ.colorHex;
    wc.fillRect(px, py, 4, 4);
    wc.globalAlpha = 1;
    // 斜纹（军事占领的"虚界"语义）：主对角线，高强度补反向对角成交叉纹
    wc.fillStyle = 'rgba(255,255,255,0.34)';
    wc.fillRect(px, py, 1, 1);
    wc.fillRect(px + 1, py + 1, 1, 1);
    wc.fillRect(px + 2, py + 2, 1, 1);
    wc.fillRect(px + 3, py + 3, 1, 1);
    if (str >= 50) {
      wc.fillRect(px + 3, py, 1, 1);
      wc.fillRect(px + 2, py + 1, 1, 1);
      wc.fillRect(px + 1, py + 2, 1, 1);
      wc.fillRect(px, py + 3, 1, 1);
    }
    // 临界闪白（即将易帜的战线前沿）
    if (str >= 80 && fc % 30 < 15) {
      wc.fillStyle = 'rgba(255,255,255,0.55)';
      wc.fillRect(px, py, 4, 1);
    }
    // 深色描边底（与背景分离，虚界清晰可读）
    if (str >= 60) {
      wc.fillStyle = 'rgba(20,16,12,0.4)';
      wc.fillRect(px, py, 4, 1);
    }
  }
}

/** —— Task 48-B2：建筑炊烟（健康住宅的烟囱冒烟，风驱漂移） ——
 *  在动态层 B（×2 坐标）绘制；只画住宅/首都（有烟囱的房子）；预算上限防巨城拖帧
 *  烟色查表：上升相位量化 8 档 —— 免逐烟 rgba 字符串拼接 */
const SMOKE_STYLES = Array.from({ length: 8 }, (_, k) => {
  const ph = k / 8;
  const a = 0.3 * (1 - ph) * (1 - ph * 0.4);
  return a > 0.02 ? `rgba(206,202,196,${a.toFixed(3)})` : '';
});

function drawChimneySmoke(engine: GameEngine, wc: CanvasRenderingContext2D, x0: number, x1: number, y0: number, y1: number) {
  const fc = engine.frameCount;
  let budget = 220;
  for (const b of engine.buildings) {
    if (budget <= 0) break;
    if (b.kind !== 1 && b.kind !== 2) continue; // 住宅 / 首都
    if (b.x < x0 - 3 || b.x > x1 + 3 || b.y < y0 - 6 || b.y > y1 + 3) continue;
    const civ = engine.civs[b.civ];
    if (!civ || !civ.alive) continue;
    // 受损建筑已有专门的损毁冒烟，健康建筑才炊烟
    const bhp = engine.bHp.get(b.i);
    if (bhp != null && bhp < (BUILDING_DEFS[b.kind]?.hp ?? 70) * 0.6) continue;
    const h = (b.i * 2654435761) >>> 0;
    // 烟囱口（屋顶右上角）
    const cx = b.x * 2 + 2.2;
    const cy = b.y * 2 - 4;
    // 当地风场（平流方向）
    const [wu] = engine.nature.windAt((b.x / 8) | 0, (b.y / 8) | 0);
    for (let k = 0; k < 2; k++) {
      const phF = ((fc * 0.42 + h + k * 21) % 42) / 42; // 0..1 上升相位
      const pi = Math.min(7, (phF * 8) | 0); // 量化档位（颜色查表）
      const style = SMOKE_STYLES[pi];
      if (!style) continue;
      const ph = pi / 8 + 0.0625; // 档位中心相位（几何用）
      const rise = ph * 6.5;
      const sway = Math.sin(fc * 0.02 + h * 0.13 + k * 1.7) * (0.6 + ph * 1.8);
      const px = cx + sway + wu * ph * 5.5;
      const py = cy - rise;
      const s = 0.9 + ph * 1.6; // 烟团随高度膨胀
      wc.fillStyle = style;
      wc.fillRect(px - s / 2, py - s / 2, s, s);
    }
    budget--;
  }
}

/** —— Task 48-B1：脚印（雪/沙/湿地面渐消足迹，在 decals 之下、单位之下） —— */
/** 脚印颜色查表：寿命量化 8 档 × 4 种地面 —— 免逐印 rgba 字符串拼接（420 印 × 60fps 的 GC 压力） */
const FP_COLORS: string[][] = [
  // 雪：青灰凹痕
  Array.from({ length: 8 }, (_, k) => `rgba(104,124,148,${(0.52 * (1 - k / 8)).toFixed(3)})`),
  // 沙：深沙
  Array.from({ length: 8 }, (_, k) => `rgba(120,96,58,${(0.46 * (1 - k / 8)).toFixed(3)})`),
  // 湿地：深泥
  Array.from({ length: 8 }, (_, k) => `rgba(74,60,44,${(0.5 * (1 - k / 8)).toFixed(3)})`),
  // 冰（Task 103）：淡青白擦痕——踏冰渡湖的足迹叙事
  Array.from({ length: 8 }, (_, k) => `rgba(214,238,252,${(0.55 * (1 - k / 8)).toFixed(3)})`),
];
const FP_SNOW_EDGE = Array.from({ length: 8 }, (_, k) => `rgba(235,242,250,${(0.35 * (1 - k / 8)).toFixed(3)})`);

function drawFootprints(engine: GameEngine, wc: CanvasRenderingContext2D, x0: number, x1: number, y0: number, y1: number) {
  const fps = engine.footprints;
  for (let k = 0; k < fps.length; k++) {
    const fp = fps[k];
    if (fp.x < x0 - 2 || fp.x > x1 + 2 || fp.y < y0 - 2 || fp.y > y1 + 2) continue;
    const life = 1 - fp.age / GameEngine.FP_TTL;
    if (life <= 0) continue;
    // 质感工程 v3：吸附到整数设备像素（1/4 精灵格）—— 脚印是地面 decal，必须锐利
    const bx = Math.round(fp.x * 8) / 4;
    const by = Math.round(fp.y * 8) / 4;
    // 左右脚交替：位置哈希决定本印偏左还是偏右（±0.5 = 2 设备像素，保持整数对齐）
    const side = (((fp.x * 131 + fp.y * 37) | 0) & 1) === 1 ? 0.5 : -0.5;
    // 颜色查表（寿命 8 档量化）
    const li = Math.min(7, ((1 - life) * 8) | 0);
    const ci = fp.t === T.SNOW ? 0 : fp.t === T.SAND ? 1 : fp.t === T.ICE ? 3 : 2;
    wc.fillStyle = FP_COLORS[ci][li];
    wc.fillRect(bx + side, by, 1, 1);
    if (fp.t === T.SNOW && life > 0.55) {
      // 新鲜雪印：边缘挤起的雪痕
      wc.fillStyle = FP_SNOW_EDGE[li];
      wc.fillRect(bx + side - 1, by - 0.75, 1, 0.75);
    }
  }
}

/** —— Task 48-B2：鸟群（迁徙鸟斜掠天空：V 字队形 + 双帧扇翅 + 前后错位扑翼相位） —— */
function drawBirds(engine: GameEngine, wc: CanvasRenderingContext2D, x0: number, x1: number, y0: number, y1: number) {
  const fc = engine.frameCount;
  for (const f of engine.flocks) {
    if (f.x < x0 - 14 || f.x > x1 + 14 || f.y < y0 - 14 || f.y > y1 + 14) continue;
    const mag = Math.hypot(f.vx, f.vy) || 1;
    const dirX = f.vx / mag;
    const dirY = f.vy / mag;
    for (let i = 0; i < f.n; i++) {
      // V 字队形：第 i 只在飞行方向后 i 步，横向左右交替展开
      const back = i * 1.05;
      const spread = (i & 1 ? 1 : -1) * Math.ceil(i / 2) * 0.85;
      // 质感工程 v3：吸附到 1/4 精灵格（整数设备像素）—— 鸟群剪影锐利
      const px = Math.round((f.x - dirX * back - dirY * spread) * 8) / 4;
      const py = Math.round((f.y - dirY * back + dirX * spread) * 8) / 4;
      // 扑翼：每只鸟相位错开（i*3），两帧一扇
      const flap = ((fc >> 2) + i * 3) & 1;
      wc.fillStyle = 'rgba(44,44,52,0.88)';
      wc.fillRect(px, py - flap * 0.5, 1, 1); // 身体（扇翅时略升）
      // 翅膀：扇起时左右张开两点，收拢时贴身一点
      if (flap) {
        wc.fillStyle = 'rgba(58,58,68,0.8)';
        wc.fillRect(px - 1, py - 0.5, 1, 0.5);
        wc.fillRect(px + 1, py - 0.5, 1, 0.5);
      }
    }
  }
}

/** —— Task 48-B2：闪电（强风暴上空的锯齿电弧；自发光 —— 画在昼夜光影之后照亮夜空） —— */
function drawBolts(engine: GameEngine, wc: CanvasRenderingContext2D, x0: number, x1: number, y0: number, y1: number) {
  if (engine.bolts.length === 0) return;
  const fc = engine.frameCount;
  wc.save();
  wc.globalCompositeOperation = 'lighter';
  for (const b of engine.bolts) {
    if (b.x < x0 - 16 || b.x > x1 + 16 || b.y < y0 - 20 || b.y > y1 + 16) continue;
    const t = b.age / b.ttl;
    // 亮芯三段式：0-12% 全亮 → 12-30% 闪烁衰减 → 余辉
    let a: number;
    if (t < 0.12) a = 1;
    else if (t < 0.3) a = (1 - (t - 0.12) / 0.18) * (Math.sin(fc * 2.6) > 0 ? 1 : 0.45);
    else a = Math.max(0, 0.5 * (1 - (t - 0.3) / 0.7));
    if (a <= 0.02) continue;
    const segs = b.segs;
    // 电弧折线：白青亮芯 + 淡蓝辉光（双层 stroke 模拟 bloom）
    wc.strokeStyle = `rgba(150,190,255,${(0.3 * a).toFixed(3)})`;
    wc.lineWidth = 2.2;
    wc.beginPath();
    let started = false;
    for (let s = 0; s < segs.length; s += 4) {
      // 主干连续段（分叉段独立起笔）
      if (!started || s > 0 && segs[s] === segs[s - 2] && segs[s + 1] === segs[s - 1]) {
        wc.moveTo(segs[s] * 2, segs[s + 1] * 2);
        started = true;
      }
      wc.lineTo(segs[s + 2] * 2, segs[s + 3] * 2);
    }
    wc.stroke();
    wc.strokeStyle = `rgba(245,250,255,${(0.95 * a).toFixed(3)})`;
    wc.lineWidth = 0.9;
    wc.stroke(); // 复用同一路径描细芯（beginPath 未重开 → 零额外几何构造成本）
    // 落点辉光：地面炸开的光斑
    wc.fillStyle = `rgba(200,220,255,${(0.22 * a).toFixed(3)})`;
    wc.fillRect(b.x * 2 - 2.5, b.y * 2 - 1, 5, 2.5);
  }
  wc.restore();
}

export function render(engine: GameEngine, ctx: CanvasRenderingContext2D, cw: number, ch: number) {
  engine.flushDirty();
  engine.flushProps();

  // P0-B：特效密度档位帧首同步（粒子池上限/生成量缩放读数字，免热路径取对象）
  engineFxTier = engine.fxPrefs.fxDensity ?? 1;

  // Task 48-B2：视口尺寸回写（闪电屏闪/鸟群生成的可见性判定；一帧延迟可忽略）
  engine.viewW = cw;
  engine.viewH = ch;

  const { worldCtx: wc, cam, frameCount } = engine;
  const zoom = cam.zoom;
  // —— v1.17.2 视口合成层：世界动态层不再使用全图 4096×2560 超采样画布（10.5M 像素 / 42MB），
  //    改为「仅视口大小」的画布：用户空间（4px/格）→ 视口设备像素的变换由 zoom/dpr/镜头偏移决定，
  //    光栅量 = 屏幕实际像素（旧版在默认 zoom 4.5 下多光栅 3.2×，全图视角多光栅 50×）；每帧整画布清屏
  //    （屏幕级面积）替代旧版「视口 ∪ 上帧视口」的大矩形清除；写屏 1:1 blit 无缩放采样 ——
  //    用户主诉「仅渲染视窗内的部分（动态的）」的落点。
  const dpr = ctx.canvas.width / cw;
  const shakeAmp0 = engine.shake;
  const shX = shakeAmp0 > 0.3 ? Math.sin(frameCount * 2.1) * shakeAmp0 : 0;
  const shY = shakeAmp0 > 0.3 ? Math.cos(frameCount * 2.7) * shakeAmp0 : 0;
  const ox = cw / 2 - cam.x * zoom + shX;
  const oy = ch / 2 - cam.y * zoom + shY;
  const S = (zoom * dpr) / 4; // 用户空间（4px/格）→ 视口画布设备像素
  layerBS = 2 * S;
  layerBTx = dpr * ox;
  layerBTy = dpr * oy;
  // —— 帧首全局状态：LOD 迟滞档位 + 特效速度门迟滞（两处跨帧状态，根除边界抖闪） ——
  const tierZoom = lodTierOf(zoom);
  const fxOn = fxOnOf(engine);
  // tick 回退 = 新世界/读档 → 清空精灵隔离表（旧世界的熔断记录不作数新世界的单位）
  if (engine.tickCount < _lastTickForQ) resetSpriteQuarantine();
  _lastTickForQ = engine.tickCount;

  // visible tile window (for culling) —— Task 71 提前到清屏之前（清屏范围依赖视口）
  const halfW = cw / zoom / 2 + 3;
  const halfH = ch / zoom / 2 + 3;
  const x0 = cam.x - halfW;
  const x1 = cam.x + halfW;
  const y0 = cam.y - halfH;
  const y1 = cam.y + halfH;

  // ---- 1. compose the dynamic world canvas（质感工程 v3：×2 超采样，用户空间仍 1024²） ----
  // 地形/道具层移出合成 → 直绘屏幕；合成画布只承载动态内容。
  // 视口画布尺寸随屏幕（设备像素）；尺寸变化时重分配（重分配即清屏），否则整画布清屏
  {
    const wcw = Math.max(1, Math.round(cw * dpr));
    const wch = Math.max(1, Math.round(ch * dpr));
    const wcv = wc.canvas;
    if (wcv.width !== wcw || wcv.height !== wch) { wcv.width = wcw; wcv.height = wch; }
    else { wc.setTransform(1, 0, 0, 1, 0, 0); wc.clearRect(0, 0, wcw, wch); }
  }
  wc.setTransform(S, 0, 0, S, dpr * ox, dpr * oy); // 基变换：用户空间（4px/格）→ 视口设备像素
  // 缩放动画 / FULL 档 <8 与旧版写屏口径一致：临时双线性（精灵 drawImage 采样），静止 MINI 维持最近邻
  wc.imageSmoothingEnabled = engine.zoomAnim != null || (tierZoom >= LOD_TIER.FULL && zoom < 8);

  // —— Task 71 性能：静态地形/道具合成层增量同步（消费引擎脏盒） ——
  syncStatic(engine);

  // 地图覆盖层（政治版图/温度/湿度）：脏时重绘离屏层，半透明合成在地形之上
  // （地形已移屏幕侧：此层随 worldCanvas 整体叠在地形之上，层级不变）
  if (engine.overlayMode !== 'none') {
    if (engine.overlayDirty) engine.redrawOverlay();
    wc.globalAlpha = 0.62;
    wc.drawImage(engine.overlayCanvas, 0, 0); // 自然尺寸 1024×640 = 用户空间满幅
    wc.globalAlpha = 1;
  }

  // visible tile window 已在函数开头计算（Task 71 清屏依赖）

  // —— 动态战线（战时虚国界：×4 坐标，主权之上的第二国界）——
  if (engine.occSet.size > 0) {
    drawFrontline(engine, wc, x0, x1, y0, y1);
  }

  // —— 地幕粒子层（质感工程 v3：512² 低分辨率 —— 浪花/飘雪/扬尘/河 flow/云影/湿沙）
  // 旧管线画在 2048 超采样层上（16 倍光栅浪费）；粒子是无定形软点，低分即可 ——
  // 屏幕侧紧随地形 blit 之后合成，居建筑/单位之下，层级与旧管线一致。
  ensureFx();
  const g = groundCtx!;
  // Task 71 性能：groundUsed 门控 —— 所有粒子源都关闭时连清屏带 blit 一起跳过
  // 【v0.94：≥8.4× 停绘改为迟滞开关（<7.6 恢复）—— 拖动速度滑杆不再整层闪烁】
  const fxTier = fxOn;
  const groundUsed =
    (engine.fxPrefs.ambience && fxTier) ||
    (engine.fxPrefs.riverFlow && engine.riverTiles.size > 0 && fxTier) ||
    (engine.fxPrefs.dayNight && engine.laws.atmosphere && fxTier) ||
    engine.wet.size > 0;
  if (groundUsed) g.clearRect(0, 0, 512, 320);
  // 环境氛围粒子（浪花/飘雪/扬尘/岩浆气泡/深海微澜）【v0.94：迟滞门（高速停、低速回，不闪）】
  if (engine.fxPrefs.ambience && fxOn) {
    drawAmbience(engine, g, x0, x1, y0, y1);
  }

  // 河道水流动画（在 props 之上、建筑之下）【v0.94：迟滞门】
  if (engine.fxPrefs.riverFlow && engine.riverTiles.size > 0 && fxOn) {
    drawRiverFlow(engine, g, x0, x1, y0, y1);
  }

  // 云影（太阳方位驱动的地面暗斑：画在内容之下 —— 阴影落在地上而非物上）【v0.94：迟滞门】
  if (engine.fxPrefs.dayNight && engine.laws.atmosphere && fxOn) {
    drawCloudShadows(engine, g, x0, x1, y0, y1);
  }

  // 共享太阳状态（建筑/单位阴影同源 —— 全场一根光轴；帧级缓存免重复计算）
  const sun = engine.fxPrefs.dayNight ? sunCached(engine) : null;

  // 湿沙印记：海啸退潮后短暂留存的深色沙滩（原子级时间反馈）
  if (engine.wet.size > 0) {
    for (const i of engine.wet.keys()) {
      const bx = i % W;
      const by = (i / W) | 0;
      if (bx < x0 - 1 || bx > x1 + 1 || by < y0 - 1 || by > y1 + 1) continue;
      g.fillStyle = 'rgba(122,100,58,0.4)';
      g.fillRect(bx * 2, by * 2, 2, 2);
      // 水洼反光点
      if (((i * 2654435761) >>> 0) % 5 === 0 && frameCount % 40 < 20) {
        g.fillStyle = 'rgba(190,220,240,0.5)';
        g.fillRect(bx * 2, by * 2, 1, 1);
      }
    }
  }

  // —— 建筑可见集 + 投影预 pass（v0.94 深度排序重构）：
  //    ①投影是地面 decal，先于一切主体绘制；②建筑本体移入与单位/树的统一 y 排序 pass ——
  //    旧版「建筑永远垫底」导致站在房后的单位盖在房顶上（重叠错序的根源） ——
  const nightNow = engine.dayPhase() > 0.545 && engine.dayPhase() < 0.865; // 与睡眠系统同一夜窗（归家灯火/卧床联动）
  const visB = visBldScratch;
  visB.length = 0;
  for (const b of engine.buildings) {
    if (b.x < x0 - 2 || b.x > x1 + 2 || b.y < y0 - 3 || b.y > y1 + 3) continue;
    const civ = engine.civs[b.civ];
    if (!civ || !civ.alive) continue;
    visB.push(b);
    // —— 建筑投影：太阳方位驱动（晨昏长影/正午短影 —— 村落有了体积感） ——
    if (sun) {
      const sox = Math.round(sun.sx * sun.len * 3);
      const soy = Math.round(sun.sy * sun.len * 2);
      wc.fillStyle = sunBldShadowStyle; // 帧级常量字符串（仅随太阳高度变化）
      wc.fillRect(b.x * 4 + 4 + sox, b.y * 4 - 4 + soy, 6, 4);
    }
  }

  // —— 动态层 B（×2 精灵坐标系）：单位/特效/天气/光影 ——
  wc.save();
  wc.scale(2, 2);
  // Task 48-B2：炊烟（住宅烟囱，风驱漂移；在火焰/单位之下）
  if (engine.fxPrefs.ambience && engine.buildings.length > 0) {
    drawChimneySmoke(engine, wc, x0, x1, y0, y1);
  }
  // fire
  for (const i of engine.fireSet) {
    const x = i % W;
    const y = (i / W) | 0;
    if (x < x0 || x > x1 || y < y0 || y > y1) continue;
    drawFire(wc, x, y, i, frameCount);
  }

  // ground items（宝物：在单位之下、建筑之上）
  // v1.10.0 渲染台账收官（v0.97 遗留②）：地面物品接入档位 LOD —— MINI 档简化为稀有色微光点
  //   （旧版全档画满细节艺术，远距 4-8px 细节在下采样带摩尔纹/不可读）；DOT 档 1px 稀有色点
  for (const it of engine.items) {
    if (it.x < x0 - 1 || it.x > x1 + 1 || it.y < y0 - 1 || it.y > y1 + 1) continue;
    drawItem(wc, it, frameCount, tierZoom);
  }

  // —— Task 48-B1：脚印（雪/沙/湿地渐消足迹；最底层的地面 decals） ——
  if (engine.footprints.length > 0 && engine.fxPrefs.ambience) {
    drawFootprints(engine, wc, x0, x1, y0, y1);
  }

  // —— 原子级 decals：血迹残留 + 尸骸/石像（在地面之上、单位之下）——
  if (engine.blood.length > 0) {
    for (const bd of engine.blood) {
      if (bd.x < x0 - 2 || bd.x > x1 + 2 || bd.y < y0 - 2 || bd.y > y1 + 2) continue;
      const fade = Math.max(0.25, 1 - bd.age / (GameEngine.BLOOD_TTL * (bd.big ? 1.4 : 1)));
      const bx = Math.round(bd.x * 2);
      const by = Math.round(bd.y * 2);
      // 种子哈希：每处血迹形状固定（3~5 滴，飞溅方向随机）；颜色仅随 decal 变化 → 提出滴循环免重复拼接
      const s = bd.seed;
      const n = bd.big ? 5 : 3;
      wc.fillStyle = bd.big ? `rgba(122,16,16,${0.55 * fade})` : `rgba(158,28,22,${0.5 * fade})`;
      for (let k = 0; k < n; k++) {
        const ox = (((s >> (k * 3)) & 7) - 3) * (bd.big ? 1 : 1);
        const oy = (((s >> (k * 3 + 2)) & 3) - 1);
        const sz = bd.big && k === 0 ? 2 : 1;
        wc.fillRect(bx + ox, by + oy, sz, sz);
      }
    }
  }
  // —— 凤凰灰烬堆：灰堆 + 余烬闪烁 + 烟丝；重生临近时火光渐盛（涅槃倒数可视化的仪式感）——
  if (engine.phoenixAshes.length > 0) {
    for (const a of engine.phoenixAshes) {
      if (a.x < x0 - 2 || a.x > x1 + 2 || a.y < y0 - 2 || a.y > y1 + 2) continue;
      const bx = Math.round(a.x * 2);
      const by = Math.round(a.y * 2);
      const prog = 1 - a.t / GameEngine.PHOENIX_ASH_TTL; // 0→1 涅槃进度
      // 灰堆（三层：宽底 + 中堆 + 顶尖）
      wc.fillStyle = 'rgba(90,87,83,0.9)';
      wc.fillRect(bx - 2, by, 5, 1);
      wc.fillRect(bx - 1, by - 1, 3, 1);
      wc.fillStyle = 'rgba(120,116,110,0.85)';
      wc.fillRect(bx, by - 2, 1, 1);
      // 余烬（随重生临近越来越亮、闪烁越来越急）
      const emberOn = frameCount % Math.max(3, Math.round(10 - prog * 7)) < 2;
      if (emberOn) {
        wc.fillStyle = prog > 0.75 ? '#ffd93d' : '#ff9b2d';
        wc.fillRect(bx - 1 + ((a.x * 91) | 0) % 2, by - 1, 1, 1);
        wc.fillRect(bx + ((a.y * 37) | 0) % 2, by, 1, 1);
      }
      // 顶部火苗渐起（后程；临近重生时白热）
      if (prog > 0.5 && frameCount % 8 < 4) {
        wc.fillStyle = prog > 0.8 ? '#fff3c4' : '#cf3f2e';
        wc.fillRect(bx, by - 3, 1, 1);
      }
      // 烟丝（上升的灰烟，偶现）
      if (frameCount % 20 < 6) {
        wc.fillStyle = 'rgba(140,136,130,0.5)';
        wc.fillRect(bx + ((frameCount >> 3) & 1), by - 4 - ((frameCount >> 4) & 1), 1, 1);
      }
    }
  }
  // —— 兴衰起伏（v1.12）：废墟残迹——无主建筑的地面 decal（倾颓聚落的记忆；生命最后 5 年淡出归土） ——
  if (engine.ruinUntil.size > 0) {
    for (const b of engine.buildings) {
      if (b.kind !== BUILD_KINDS.RUIN) continue;
      if (b.x < x0 - 2 || b.x > x1 + 2 || b.y < y0 - 2 || b.y > y1 + 3) continue;
      const bx = b.x * 2;
      const by = b.y * 2;
      const until = engine.ruinUntil.get(b.i);
      const remain = until != null ? until - engine.tickCount : 1000;
      const alpha = remain < 200 ? Math.max(0.25, remain / 200) : 1; // 风蚀渐隐
      const h = (b.i * 2654435761) >>> 0;
      // 残垣：两段断墙 + 碎石带（哈希变体：1/8 带歪斜残柱，1/4 带焦黑梁木）
      wc.fillStyle = `rgba(86,80,72,${0.92 * alpha})`;
      wc.fillRect(bx - 2, by, 2, 2);
      wc.fillRect(bx + 1, by - 1, 2, 1);
      wc.fillStyle = `rgba(114,108,98,${0.85 * alpha})`;
      wc.fillRect(bx - 1, by + 1, 3, 1);
      if ((h & 7) === 0) {
        wc.fillStyle = `rgba(96,90,82,${0.9 * alpha})`;
        wc.fillRect(bx, by - 2, 1, 2);
      }
      if ((h & 3) === 1) {
        wc.fillStyle = `rgba(52,44,38,${0.8 * alpha})`;
        wc.fillRect(bx + 2, by - 2, 1, 1);
      }
      // 荒草从瓦砾间探出（岁月的绿色注脚；闪烁的飘摇感）
      if ((h & 3) !== 2 && remain > 100) {
        const sway = (frameCount >> 4) & 1;
        wc.fillStyle = `rgba(118,142,84,${0.7 * alpha})`;
        wc.fillRect(bx - 2 + sway, by - 1, 1, 1);
      }
    }
  }
  if (engine.corpses.length > 0) {
    for (const c of engine.corpses) {
      if (c.x < x0 - 2 || c.x > x1 + 2 || c.y < y0 - 2 || c.y > y1 + 2) continue;
      const bx = Math.round(c.x * 2);
      const by = Math.round(c.y * 2);
      const fade = Math.max(0.2, 1 - c.age / (GameEngine.CORPSE_TTL * (c.stone ? 2.2 : 1)));
      if (c.stone) {
        // 蛇怪的石像：灰白人形剪影（头+身+双腿）+ 底座
        wc.fillStyle = `rgba(150,150,150,${0.85 * fade})`;
        wc.fillRect(bx - 1, by - 5, 2, 2); // 头
        wc.fillRect(bx - 1, by - 3, 2, 3); // 身
        wc.fillStyle = `rgba(110,110,110,${0.9 * fade})`;
        wc.fillRect(bx - 2, by, 4, 1); // 底座
        // 石化高光
        wc.fillStyle = `rgba(200,205,210,${0.7 * fade})`;
        wc.fillRect(bx - 1, by - 5, 1, 1);
        if (frameCount % 90 < 45) { wc.fillRect(bx, by - 2, 1, 1); }
      } else {
        // 骸骨堆：白色/暗色骨点组合（头骨+散乱骨片）；亡者为暗色骨尘
        const bone = c.undead ? `rgba(70,64,58,${0.7 * fade})` : `rgba(226,222,212,${0.85 * fade})`;
        wc.fillStyle = bone;
        wc.fillRect(bx - 1, by, 2, 2); // 主骨堆
        wc.fillRect(bx, by - 1, 1, 1); // 头骨点
        const s2 = (c.x * 91 + c.y * 37) | 0;
        wc.fillRect(bx - 2 + (s2 & 1), by + 1, 1, 1);
        wc.fillRect(bx + 1 - (s2 & 1), by - 1, 1, 1);
      }
    }
  }

  // ============ v0.94 统一深度排序（根除「重叠」） ============
  // 旧病：①单位按数组序绘制 —— 两个重叠单位谁在上取决于谁后入数组，单位生死进出时
  //  上下关系逐帧翻转（重叠闪烁）；②建筑/树永远垫底 —— 站在房后/树后的单位盖在房顶树冠上。
  // 根治：可见单位收集 + 阴影先行 + 建筑本体/近旁全精灵树/单位按脚线 y 稳定排序合绘。

  // —— 1) 单位可见集 + 脚下阴影（阴影 = 地面 decal，永远在所有主体之下） ——
  const visU = visUnitScratch;
  visU.length = 0;
  for (const u of engine.units) {
    if (u.x < x0 || u.x > x1 || u.y < y0 || u.y > y1) continue;
    visU.push(u);
  }
  // —— v1.16.2 万单位自适应 LOD：可见单位过多时精灵成本压倒一切（MINI 档 10k 单位实测 drawMs 239ms）
  //    → 可见 >1500 强制色点档；>700 时精绘/全精灵降为迷你档（软件光栅实测：迷你精灵 ~24µs/只、色点 ~0.6µs/只）。拉近镜头可见数自然回落，精灵自动恢复。
  //    （迟滞只管 zoom；人口规模是硬约束——同一画面 10k 个精灵没有任何档位画得动）
  let tierAdapted = tierZoom;
  if (visU.length > 1500) tierAdapted = LOD_TIER.DOT;
  else if (visU.length > 700 && tierAdapted > LOD_TIER.MINI) tierAdapted = LOD_TIER.MINI;
  if (tierAdapted !== _lodTier) _lodTier = tierAdapted;
  const tier = tierAdapted;
  const dotFast = tier === LOD_TIER.DOT && visU.length > 600;
  if (!dotFast) {
    // v1.17.1 性能：阴影批处理——艺术单位（全部人形/动物）的脚下阴影矩形收集到扁平数组，
    // 全帧一次 fillStyle + 一次路径填充（旧版逐单位 save/scale/restore + 逐单位 rgba 字符串：
    // 600 可见单位 ≈ 1800 次状态变更 + 600 次字符串拼接，是渲染帧最贵的一组画布调用）
    const sun0 = engine.fxPrefs.dayNight ? sunCached(engine) : null;
    shadowRectScratch.length = 0;
    for (let k = 0; k < visU.length; k++) {
      const u = visU[k];
      const def = raceDefOf(u.race);
      if (isArtUnit(def, u)) { collectArtShadowRects(u, def, sun0, shadowRectScratch); continue; }
      drawUnitGroundShadow(engine, u, wc, def);
    }
    const sr = shadowRectScratch;
    if (sr.length > 0) {
      wc.fillStyle = sun0 && sun0.len > 0
        ? `rgba(12,9,6,${(0.15 + 0.09 * (1 - Math.min(1, sun0.len / 2))).toFixed(3)})`
        : 'rgba(12,9,6,0.22)';
      wc.beginPath();
      for (let k = 0; k < sr.length; k += 4) wc.rect(sr[k], sr[k + 1], sr[k + 2], sr[k + 3]);
      wc.fill();
    }
  }

  // —— 2) 视口内森林 tile 扫描：近旁（主体 1.6~2.2 tile 内）全精灵入排序，远树简绘垫底 ——
  //    近树判定 = 可见单位/建筑反向盖章（O(主体×16)，免 O(树×单位) 的 60 万次距离判定）
  farTreeScratch.length = 0;
  nearTreeScratch.length = 0;
  nearTreeGen = (nearTreeGen + 1) & 255;
  if (nearTreeGen === 0) { nearTreeFlag.fill(0); nearTreeGen = 1; } // 世代回卷：一次性清旗
  const gen = nearTreeGen;
  const wantNearTrees = tier !== LOD_TIER.DOT; // 色点档单位只有 2px 点，遮挡关系不可见 → 全部走远树
  const nearR = tier === LOD_TIER.MINI ? 1.45 : 1.7; // 迷你档树冠只溢出 1 tile → 盖章半径收紧
  if (wantNearTrees) {
    for (let k = 0; k < visU.length; k++) {
      const u = visU[k];
      stampNearTrees(engine, u.rx ?? u.x, u.ry ?? u.y, nearR);
    }
    for (let k = 0; k < visB.length; k++) {
      stampNearTrees(engine, visB[k].x + 0.5, visB[k].y + 0.5, 2.2);
    }
  }
  {
    const terrain = engine.terrain; // 热循环局部化（每帧 ≤41k 次读）
    const FOREST = T.FOREST;
    const tx0 = Math.max(0, Math.floor(x0));
    const tx1 = Math.min(W - 1, Math.ceil(x1));
    const ty0 = Math.max(0, Math.floor(y0));
    const ty1 = Math.min(H - 1, Math.ceil(y1));
    for (let ty = ty0; ty <= ty1; ty++) {
      const row = ty * W;
      for (let tx = tx0; tx <= tx1; tx++) {
        const i = row + tx;
        if (terrain[i] !== FOREST) continue;
        if (wantNearTrees && nearTreeFlag[i] === gen && nearTreeScratch.length < 700) {
          nearTreeScratch.push(i);
        } else if (farTreeScratch.length < (LOW_POWER ? 2000 : 4000)) {
          farTreeScratch.push(i);
        }
      }
    }
  }
  // 远树（FULL+ 真精灵 / MINI 冠+干简绘 / DOT 色块）：主体之下、地面 decals 之上
  //（距离主体 ≥1.6 tile，不可能错误遮挡）
  if (farTreeScratch.length > 0) {
    if (tier >= LOD_TIER.FULL) {
      setLayerB(wc); // 层 B（art 树内部包 0.25）
    } else {
      wc.setTransform(S, 0, 0, S, dpr * ox, dpr * oy); // 基变换坐标（4px/格）
    }
    drawFarTrees(wc, farTreeScratch, engine, tier);
    setLayerB(wc); // 回层 B
  }

  // —— 3) 深度合绘：建筑本体（含受损冒烟）/ 近树全精灵 / 单位 —— 按 y 稳定排序 ——
  // v0.97：森林上下文一次构建（seed + 气候场 → 林相噪声/物种/抖动全部确定性）
  const forestCtx: ForestCtx = { seed: engine.seed, temp: engine.tempMap, moist: engine.moistMap };
  depthList.length = 0;
  const visD = visDecorScratch;
  visD.length = 0;
  for (const d of engine.decors) {
    if (d.x < x0 - 3 || d.x > x1 + 3 || d.y < y0 - 3 || d.y > y1 + 4) continue;
    visD.push(d);
  }
  for (let k = 0; k < visD.length; k++) depthItem(visD[k].y + 0.9, undefined, undefined, undefined, visD[k]);
  for (let k = 0; k < visB.length; k++) depthItem(visB[k].y + 0.9, undefined, visB[k], undefined);
  if (!dotFast) for (let k = 0; k < visU.length; k++) depthItem(visU[k].ry ?? visU[k].y, visU[k], undefined, undefined);
  for (let k = 0; k < nearTreeScratch.length; k++) depthItem(((nearTreeScratch[k] / W) | 0) + 0.85, undefined, undefined, nearTreeScratch[k]);
  depthList.sort((a, b) => a.y - b.y); // Array#sort 稳定 → 同 y 保插入序（建筑→单位→树），逐帧确定性
  // v1.17.1 性能：层 B 基变换只设一次——排序 pass 内各绘制器以 save/restore 自管变换，
  // 旧版逐项重设 setTransform（Chrome 实测 ≈2µs/次，900 项/帧 ≈ 1.9ms）；异常路径在 catch 内复位
  setLayerB(wc); // 层 B（×2 精灵坐标系）
  for (let k = 0; k < depthList.length; k++) {
    const it = depthList[k];
    try {
      if (it.u !== undefined) {
        drawUnitSprite(engine, it.u, wc);
      } else if (it.d !== undefined) {
        drawApolloDecor(wc, engine, it.d);
      } else if (it.b !== undefined) {
        const b = it.b;
        const civ = engine.civs[b.civ];
        if (!civ || !civ.alive) continue;
        const bhp = engine.bHp.get(b.i);
        const bMax = BUILDING_DEFS[b.kind]?.hp ?? 70;
        const bRatio = bhp != null ? bhp / bMax : 1;
        drawArtBuilding(wc, b, civ.color, {
          tier: engine.buildTierOf(b.kind, civ),
          hpRatio: bRatio,
          fc: frameCount,
          night: nightNow,
          bedN: b.kind === BUILD_KINDS.HOUSE ? engine.bedCountAt(b.i) : 0,
          tent: b.kind === BUILD_KINDS.HOUSE && engine.stageOf(civ) < 2, // v1.13 营地帐篷（低阶段聚落形态）
        });
      } else if (it.ti !== undefined) {
        const ti = it.ti;
        const tx = ti % W, ty = (ti / W) | 0;
        // v1.17.2：MINI 档近树走零变换 blit（层 B 坐标），FULL/FINE 保持全精灵 art 变换路径
        if (tier < LOD_TIER.FULL) drawArtTreeLayerB(wc, tx, ty, forestCtx, engine.nature.season);
        else drawArtTree(wc, tx, ty, forestCtx, engine.nature.season); // THB 全精灵树（林相 + 抖动）
      }
    } catch (err) {
      // 深度 pass 隔离：单个建筑/树绘制异常只损失该项，不击穿整帧（与单位隔离同口径）；变换复位防漂移
      setLayerB(wc);
      if (drawErrSeen.size < 64) console.error('[WB-DEPTH]', err);
    }
  }
  setLayerB(wc); // 排序 pass 结束回层 B
  // v1.16.2 万单位色点快路：船/商队/抓取单位仍走完整精灵（数量稀少），其余按颜色分组一次 fillStyle 批量打点
  // （旧版逐单位 drawUnitSprite：10k 单位 ≈ 8 次 SoA 访问器 + 隔离表/艺术单元判定 + 逐单位 fillStyle ≈ 47ms/帧）
  if (dotFast) drawUnitsDotFast(engine, wc, visU);

  // —— 4) 单位头顶信息层（血条/恐慌/选中框）：永远在所有主体之上，不再被后绘单位遮挡 ——
  for (let k = 0; k < visU.length; k++) {
    const u = visU[k];
    // —— 原子级：受损单位头顶血条（受损时才显示；可关闭）——
    // 质感工程 v3：血条/恐慌标记门限 zoom≥4 → zoom≥6（746 单位规模下逐单位标记
    // 是最重的屏幕元素；低倍率时 ~9px 宽的小标记信息密度过低，不值得其成本）
    if (engine.fxPrefs.hpBars && zoom >= 6 && u.hp < u.maxHp && !u.boat) {
      const px = u.dpx ?? (u.rx ?? u.x) * 2;
      const py = u.dpy ?? (u.ry ?? u.y) * 2;
      const w = 4;
      const ratio = Math.max(0, u.hp / u.maxHp);
      wc.fillStyle = 'rgba(20,16,12,0.75)';
      wc.fillRect(px - 1, py - 6, w, 1);
      wc.fillStyle = ratio > 0.5 ? '#5fc65b' : ratio > 0.25 ? '#ffd93d' : '#cf3f2e';
      wc.fillRect(px - 1, py - 6, Math.max(1, Math.round(w * ratio)), 1);
    }
    // —— 涌现社会内核：恐慌头顶标记（≥0.55 示警；≥0.72 溃逃红「!」高频闪烁）——
    // 缩放阈值跟随血条（zoom ≥ 4 才画，小标记不喧宾夺主）；与血条同列时自动上移一行避让
    const pk = u.panic ?? 0;
    if (pk >= 0.55 && zoom >= 6 && !u.boat) {
      const px = u.dpx ?? (u.rx ?? u.x) * 2;
      const py = u.dpy ?? (u.ry ?? u.y) * 2;
      const by = (engine.fxPrefs.hpBars && u.hp < u.maxHp) ? py - 7 : py - 5; // 标记基准底行
      if (pk >= 0.72) {
        if (frameCount % 36 < 26) { // 2/3 占空比闪烁 —— 夺路狂逃的紧迫感
          wc.fillStyle = '#ef4444';
          wc.fillRect(px, by - 3, 1, 2); // 「!」竖条
          wc.fillRect(px, by, 1, 1); // 「!」点（隔一像素，恰避血条行）
        }
      } else {
        wc.fillStyle = '#f59e0b';
        wc.fillRect(px, by - 1, 2, 2); // amber 警示点（不安蔓延中）
      }
    }
    if (u.id === engine.selectedId) {
      // 选中框跟随插值坐标（与精灵本体同步滑动）
      const px = u.dpx ?? (u.rx ?? u.x) * 2;
      const py = u.dpy ?? (u.ry ?? u.y) * 2;
      wc.strokeStyle = 'rgba(255,255,255,0.9)';
      wc.lineWidth = 1;
      if (u.boat) {
        // 选中的殖民船：大一号的选中框
        wc.strokeRect(px - 3, py - 5, 7, 8);
      } else {
        wc.strokeRect(px - 2, py - 3, 5, 6);
      }
    }
  }

  // 战争前线红闪：活跃战斗 tile 画红色脉冲描边（可在画面设置中关闭）
  if (engine.fxPrefs.battleFlash && engine.activeBattles.size > 0) {
    const pulse = Math.sin(frameCount * 0.35) * 0.5 + 0.5; // 0..1 脉冲
    const alpha = 0.35 + pulse * 0.45;
    for (const bi of engine.activeBattles.keys()) {
      const bx = bi % W;
      const by = (bi / W) | 0;
      if (bx < x0 - 1 || bx > x1 + 1 || by < y0 - 1 || by > y1 + 1) continue;
      const px = bx * 2 - 1;
      const py = by * 2 - 1;
      wc.fillStyle = `rgba(255,40,30,${alpha * 0.35})`;
      wc.fillRect(px, py, 4, 4);
      wc.strokeStyle = `rgba(255,60,45,${alpha})`;
      wc.lineWidth = 1;
      wc.strokeRect(px + 0.5, py + 0.5, 3, 3);
    }
  }

  // —— 军团方阵：军旗（旗杆 + 飘动三角旗 + 状态标记 + 士气条）——
  // v1.13.1 远征军补给车队：先画车队（军旗之下——车队拖在纵队尾，旗在前辐在后）
  if (engine.armies.length > 0) {
    const nightNowArmy = engine.dayPhase() > 0.545 && engine.dayPhase() < 0.865; // 与归家灯火同一夜窗
    for (const a of engine.armies) {
      if (a.x < x0 - 2 || a.x > x1 + 2 || a.y < y0 - 3 || a.y > y1 + 2) continue;
      if (a.expedition && tier !== LOD_TIER.DOT) drawSupplyTrain(engine, a, wc, nightNowArmy);
      drawArmyBanner(engine, a, wc, zoom);
    }
  }

  // —— Task 48-B2：鸟群（迁徙鸟斜掠天空：V 字队形 + 扇翅；在单位之上、天气之下） ——
  if (engine.flocks.length > 0 && engine.fxPrefs.ambience) {
    drawBirds(engine, wc, x0, x1, y0, y1);
  }

  // world-space effects (small pixel ones)
  // 质感工程 v3：绘制上限 160（繁衍潮/大战时特效可达数百 —— 全绘只会拖帧，
  // 取前 160 个即视觉饱满；effects 本身短寿命，不损失信息量）
  let eDrawn = 0;
  for (const e of engine.effects) {
    if (e.x < x0 - 20 || e.x > x1 + 20 || e.y < y0 - 20 || e.y > y1 + 20) continue;
    drawWorldEffect(engine, e, wc);
    if (++eDrawn >= 160) break;
  }

  // —— P0-B：像素粒子池步进+绘制（爆炸火花/血溅/沙尘；上限随 fxDensity 分档）——
  stepFxParticles(wc);

  // —— 天幕粒子层（质感工程 v3：512² 低分辨率 —— 云/雨/雪/气旋/闪电）
  // 画在世界层之上、昼夜光影之下（屏幕侧紧随 worldCanvas 合成；闪电在雨幕之上）
  ensureFx();
  const sk = skyCtx!;
  sk.clearRect(0, 0, 512, 320);
  let skyUsed = false;
  if (engine.fxPrefs.ambience && engine.laws.atmosphere) {
    drawWeather(engine, sk, x0, x1, y0, y1);
    skyUsed = true;
  }
  if (engine.bolts.length > 0) {
    drawBolts(engine, sk, x0, x1, y0, y1);
    skyUsed = true;
  }
  // —— 冬夜极光（Task 104）：极地夜空的波动光帘——夜色越深越盛，昼间/无大气不显 ——
  if (engine.fxPrefs.ambience && engine.laws.atmosphere && engine.fxPrefs.dayNight
    && drawAurora(engine, sk, dayTintOf(engine.dayPhase()).n)) {
    skyUsed = true;
  }
  // —— 夏日神光（Task 105）：盛夏白昼的烈日光柱——太阳越盛越亮，暮色渐隐；与极光构成冷夜/烈昼对仗 ——
  if (engine.fxPrefs.ambience && engine.laws.atmosphere && engine.fxPrefs.dayNight
    && drawSunRays(engine, sk, dayTintOf(engine.dayPhase()).n)) {
    skyUsed = true;
  }
  // —— 雨后彩虹（Task 110）：骤歇暴雨上空的七色弧——黄昏渐隐、夜空不显；与雨丝/雷暴构成天气戏剧闭环 ——
  if (engine.fxPrefs.ambience && engine.laws.atmosphere
    && drawRainbow(engine, sk, dayTintOf(engine.dayPhase()).n)) {
    skyUsed = true;
  }
  // —— 晴夜流星（Task 112）：深夜晴空的倏然亮痕——夜色越深越亮，白昼/云雨/昼夜偏好关不显 ——
  if (engine.fxPrefs.ambience && engine.laws.atmosphere && engine.fxPrefs.dayNight
    && drawMeteor(engine, sk, dayTintOf(engine.dayPhase()).n)) {
    skyUsed = true;
  }

  // —— 昼夜光影总成（质感工程 v3：夜间辉光 → glowCanvas，屏幕侧 bloom 合成）
  if (engine.fxPrefs.dayNight) {
    applyLighting(engine, wc, x0, x1, y0, y1);
  }

  // （闪电已移至天幕层 sk —— 画在雨幕之上、昼夜色调之下）

  wc.restore(); // —— 动态层 B 结束 ——

  // ---- 2. blit to the screen ----
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = DEEP_BG;
  ctx.fillRect(0, 0, cw, ch);
  ctx.imageSmoothingEnabled = false;

  const scale = zoom / 8; // 静态地形层（8 设备像素/格 超采样烘焙）→ 屏幕的 blit 缩放
  // —— P1 性能：staticCanvas blit 视口裁剪（世界动态层已改为视口画布 1:1 写屏，见下）——
  // 旧版每帧全幅 drawImage 两次（2048×1280 ≈ 2.6M 像素 ×2）；改为 9 参形式，
  // 源矩形 = 当前视口 ∩ 画布。默认 zoom 4.5 视口仅占画布 ~15% → 光栅量降 ~85%。
  // k = 8/zoom：画布设备像素 / CSS px（画布 8 设备像素每 tile，zoom CSS px 每 tile）
  const kInv = 8 / zoom;
  const blitX0 = Math.max(0, Math.floor(-ox * kInv));
  const blitY0 = Math.max(0, Math.floor(-oy * kInv));
  const blitX1 = Math.min(W2 * 2, Math.ceil((cw - ox) * kInv));
  const blitY1 = Math.min(H2 * 2, Math.ceil((ch - oy) * kInv));
  const blitClipped = blitX1 > blitX0 && blitY1 > blitY0;
  // 缩放动画期间临时双线性：推拉镜头平滑无摩尔纹；静止回最近邻保持像素锐利
  // v1.10.0 渲染台账收官（v0.97 遗留①）：FULL 档 5.85-8 区间（blit scale 0.73-1.0× 降采样带）
  //   静止也用双线性 —— 最近邻在该带随机丢行/列（1px 描边与高频细节的摩尔纹 shimmer）；
  //   ≥8 整数倍放大保持最近邻锐利；MINI 档（<5.85）大块面艺术维持最近邻（现感零变化）
  const zoomSmoothing = engine.zoomAnim != null || (tier >= LOD_TIER.FULL && zoom < 8);
  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * ox, dpr * oy);
  ctx.imageSmoothingEnabled = zoomSmoothing;
  // Task 71 性能：地形+道具预合成 staticCanvas（syncStatic 增量维护）→ 单次裁剪 blit
  if (blitClipped) {
    ctx.drawImage(staticCanvas!, blitX0, blitY0, blitX1 - blitX0, blitY1 - blitY0, blitX0, blitY0, blitX1 - blitX0, blitY1 - blitY0);
  }
  // 地幕粒子层（浪花/飘雪/云影/湿沙：地形之上、建筑单位之下；全关时跳过）
  if (groundUsed) {
    ctx.setTransform(dpr * zoom / 2, 0, 0, dpr * zoom / 2, dpr * ox, dpr * oy);
    ctx.drawImage(groundCanvas!, 0, 0);
  }
  // 世界层（建筑/单位/特效）：v1.17.2 视口画布 1:1 写屏（像素即屏幕像素，零缩放采样）
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(engine.worldCanvas, 0, 0, cw, ch);
  // 天幕粒子层（云/雨/雪/闪电：世界层之上、昼夜色调之下；空幕跳过省一次全屏 blit）
  if (skyUsed) {
    ctx.setTransform(dpr * zoom / 2, 0, 0, dpr * zoom / 2, dpr * ox, dpr * oy);
    ctx.drawImage(skyCanvas!, 0, 0);
  }
  ctx.imageSmoothingEnabled = false;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // —— 昼夜色调（质感工程 v3：移至屏幕空间 multiply —— 覆盖直绘屏幕的地形/道具/世界层全体；
  //    只填世界矩形投影，画布黑边不再被染色） ——
  let nightOn = false;
  if (engine.fxPrefs.dayNight) {
    const tint = dayTintOf(engine.dayPhase());
    if (tint.a > 0.01) {
      const rx0 = Math.max(0, ox);
      const ry0 = Math.max(0, oy);
      const rx1 = Math.min(cw, ox + (W2 / 4) * zoom);
      const ry1 = Math.min(ch, oy + (H2 / 4) * zoom);
      if (rx1 > rx0 && ry1 > ry0) {
        ctx.globalCompositeOperation = 'multiply';
        ctx.fillStyle = `rgba(${tint.r},${tint.g},${tint.b},${tint.a})`;
        ctx.fillRect(rx0, ry0, rx1 - rx0, ry1 - ry0);
        ctx.globalCompositeOperation = 'source-over';
      }
    }
    // —— 夜间辉光 bloom：glowCanvas(W×2 × H×2) → blurCanvas(W×H) 降采样，
    //    屏幕 lighter 加性合成 = 真·软渐变光晕（灯火/火焰/岩浆/萤火在黑夜里流淌）
    //    【性能 v75：≥8× 停绘 —— 降采样+lighter 全屏合成是夜间最贵单项，高速下辉光不可追】
    if (tint.n >= 0.18 && fxOn) { // 【v0.94：迟滞门 —— 夜辉光不再随速度滑杆整层闪烁】
      nightOn = true;
    }
  }
  if (nightOn) {
    ensureGlow();
    const bc = blurCanvas!;
    const bctx = blurCtx!;
    bctx.clearRect(0, 0, W, H);
    bctx.imageSmoothingEnabled = true;
    bctx.drawImage(glowCanvas!, 0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';
    ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * ox, dpr * oy);
    ctx.imageSmoothingEnabled = true;
    ctx.globalAlpha = 0.92;
    ctx.drawImage(bc, 0, 0);
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = false;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
  }

  // —— 火山灰幕墙（屏幕空间：无夏之年的苍茫滤色）——
  if (engine.nature.ash > 0.08) {
    ctx.fillStyle = `rgba(96, 88, 78, ${Math.min(0.34, engine.nature.ash * 0.32)})`;
    ctx.fillRect(0, 0, cw, ch);
  }

  // 世界坐标 → 屏幕坐标（Task 42-a：原 wts 闭包每次调用返回新对象 —— 陨石尾迹/伤害数字/触发器高频
  // 路径改为帧内常量基（wox/woy 已含镜头与震屏偏移）直接线性映射，零闭包零对象分配）
  const wox = cw / 2 + shX - cam.x * zoom;
  const woy = ch / 2 + shY - cam.y * zoom;

  // ---- 3. screen-space effects ----
  for (const e of engine.effects) {
    if (e.kind === 'meteor') {
      const t = Math.min(1, e.age / e.ttl);
      const ex0 = e.x0 ?? e.x;
      const ey0 = e.y0 ?? e.y;
      const wx = ex0 + (e.x - ex0) * t;
      const wy = ey0 + (e.y - ey0) * t;
      const pxx = wx * zoom + wox;
      const pyy = wy * zoom + woy;
      const s = Math.max(3, zoom * 1.4);
      // trail
      for (let k = 1; k <= 5; k++) {
        const tt = Math.max(0, t - k * 0.05);
        const tx = ex0 + (e.x - ex0) * tt;
        const ty = ey0 + (e.y - ey0) * tt;
        const tpx = tx * zoom + wox;
        const tpy = ty * zoom + woy;
        ctx.fillStyle = k % 2 ? '#ff9b2d' : '#ffd93d';
        ctx.globalAlpha = 1 - k * 0.17;
        ctx.fillRect(Math.round(tpx), Math.round(tpy), Math.max(2, s - k), Math.max(2, s - k));
      }
      ctx.globalAlpha = 1;
      // fireball
      ctx.fillStyle = '#ffd93d';
      ctx.fillRect(Math.round(pxx), Math.round(pyy), Math.round(s), Math.round(s));
      ctx.fillStyle = '#ff9b2d';
      ctx.fillRect(Math.round(pxx - s * 0.3), Math.round(pyy - s * 0.3), Math.round(s * 1.3), Math.round(s * 0.6));
    } else if (e.kind === 'flash') {
      ctx.fillStyle = `rgba(255,255,245,${Math.max(0, 1 - e.age / e.ttl)})`;
      ctx.fillRect(0, 0, cw, ch);
    } else if (e.kind === 'dmg' && e.text && engine.fxPrefs.dmgNumbers && fxOn) {
      // 伤害数字：向上漂浮 + 淡出，前 1/3 悬停、后 2/3 上升
      const t = e.age / e.ttl;
      const rise = t < 0.3 ? 0 : (t - 0.3) / 0.7 * 26;
      const alpha = t < 0.75 ? 1 : Math.max(0, 1 - (t - 0.75) / 0.25);
      const dpx = e.x * zoom + wox;
      const dpy = e.y * zoom + woy - 10 - rise;
      const crit = e.text.indexOf('暴') >= 0;
      const poison = e.text.indexOf('毒') >= 0;
      // —— P0-B：像素点阵数字（3×5 字模 fillRect；暴击 ×1.5 放大 + 金色）——
      // 纯中文文本（吞噬/石化/装备名等点阵无法表达）回退系统字体
      const s0 = Math.max(1, Math.min(3, Math.round(zoom / 4)));
      const s = crit ? Math.round(s0 * 1.5) : s0;
      const col = poison ? `rgba(120,220,80,${alpha})` : crit ? `rgba(255,217,61,${alpha})` : `rgba(255,170,60,${alpha})`;
      let hasDigit = false;
      for (let k = 0; k < e.text.length; k++) {
        const c = e.text.charCodeAt(k);
        if ((c >= 48 && c <= 57) || c === 45) { hasDigit = true; break; }
      }
      if (hasDigit) {
        // 像素风可读性底衬：1 块深色底板替代逐字描边（点阵数字 ×5 向描边成本过高）
        ctx.globalAlpha = alpha * 0.42;
        ctx.fillStyle = '#14100c';
        let n = 0;
        for (let k = 0; k < e.text.length; k++) {
          const c = e.text.charCodeAt(k);
          if ((c >= 48 && c <= 57) || c === 45) n++;
        }
        ctx.fillRect(dpx - (n * 4 * s - s) / 2 - 2, dpy - 2, n * 4 * s + 2, 5 * s + 3);
        ctx.globalAlpha = alpha;
        drawPixelDigits(ctx, dpx, dpy, e.text, s, col);
        // 暴击标记：数字左侧 2×2 金色闪块（『暴』字点阵无法表达 → 像素记号）
        if (crit && engine.frameCount % 14 < 9) {
          ctx.fillStyle = `rgba(255,238,170,${alpha})`;
          ctx.fillRect(dpx - (n * 4 * s - s) / 2 - 6, dpy, 2, 2);
        }
        ctx.globalAlpha = 1;
      } else {
        const fs = Math.max(9, Math.min(15, Math.round(zoom * 1.6)));
        ctx.font = dmgFontOf(fs);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        // 黑色描边保证浅色地形上可读
        ctx.lineWidth = 3;
        ctx.strokeStyle = `rgba(20,16,12,${alpha})`;
        ctx.strokeText(e.text, dpx, dpy);
        ctx.fillStyle = poison ? `rgba(120,220,80,${alpha})` : `rgba(255,170,60,${alpha})`;
        ctx.fillText(e.text, dpx, dpy);
      }
    }
  }

  // —— Task 48-B2：闪电屏闪（年轻电弧在视野内时的瞬时天光 —— 雷暴的临场感） ——
  if (engine.bolts.length > 0) {
    let flash = 0;
    for (const b of engine.bolts) {
      if (b.age > 130) continue;
      // 落点距视野中心的屏幕距离（粗剔除：出屏很远的闪电不闪屏）
      const dx = (b.x - cam.x) * zoom;
      const dy = (b.y - cam.y) * zoom;
      if (Math.abs(dx) > cw * 0.75 || Math.abs(dy) > ch * 0.75) continue;
      flash = Math.max(flash, (1 - b.age / 130) * 0.16);
    }
    if (flash > 0.01) {
      ctx.fillStyle = `rgba(214,228,255,${flash.toFixed(3)})`;
      ctx.fillRect(0, 0, cw, ch);
    }
  }

  // ---- 终极世界大战：战场红色暗角（战火年代的呼吸脉冲；摄影模式下隐藏保持画面纯净） ----
  if (engine.worldWar.phase === 'running' && !engine.cinemaMode) {
    const pulse = 0.5 + 0.5 * Math.sin(engine.frameCount / 90);
    ensureScreenGradients(ctx, cw, ch);
    ctx.globalAlpha = 0.12 + pulse * 0.09;
    ctx.fillStyle = screenGradCache.war!;
    ctx.fillRect(0, 0, cw, ch);
    ctx.globalAlpha = 1;
  }

  // ---- 夜幕暗角：入夜后屏幕四周的深蓝晕影（夜色纵深；摄影模式同样生效 —— 夜本身就是画面） ----
  if (engine.fxPrefs.dayNight) {
    const t = dayTintOf(engine.dayPhase());
    // ---- 晨昏天光：太阳方位侧的暖色渐晕（东方既白 / 西天流霞 —— 转场的天空叙事） ----
    const w = t.n > 0.1 ? 1 - Math.abs(2 * t.n - 1) : 0; // 半明半暗时最强
    if (w > 0.15) {
      const isDusk = engine.dayPhase() < 0.7; // 黄昏太阳沉西 / 破晓太阳升东
      drawDawnGlow(ctx, cw, ch, w, !isDusk); // 渐变锚定西侧，破晓水平翻转
    }
    const n = t.n;
    if (n > 0.25) {
      ensureScreenGradients(ctx, cw, ch);
      ctx.globalAlpha = n;
      ctx.fillStyle = screenGradCache.night!;
      ctx.fillRect(0, 0, cw, ch);
      ctx.globalAlpha = 1;
    }
  }

  // ---- 3.5 事件触发器标记（像素级精细化事件控制；摄影模式下隐藏编辑器标记）----
  if (engine.triggers.length > 0 && !engine.cinemaMode) {
    for (const t of engine.triggers) {
      const tpx = t.x * zoom + wox;
      const tpy = t.y * zoom + woy;
      const rr = t.r * zoom;
      // 可视范围虚线圆（enter 条件区域；最小可视半径 6px 保证缩小时仍可见）
      const rv = Math.max(6, rr);
      ctx.beginPath();
      ctx.arc(tpx, tpy, rv, 0, Math.PI * 2);
      ctx.strokeStyle = t.enabled ? 'rgba(255,213,61,0.75)' : 'rgba(120,120,120,0.5)';
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.setLineDash([]);
      // 中心闪电像素图标（5x7 像素画，enabled 金色 / disabled 灰色；呼吸动画提示活跃）
      const pulse = t.enabled ? 0.75 + 0.25 * Math.sin(engine.frameCount / 24) : 0.55;
      const z = Math.max(1.2, Math.min(3.2, zoom / 6.4));
      const px = Math.round(tpx);
      const py = Math.round(tpy);
      ctx.globalAlpha = pulse;
      ctx.fillStyle = t.enabled ? '#ffd93d' : '#8a8a8a';
      // ⚡ 形状的像素块（列偏移, 行偏移, 宽, 高）
      ctx.fillRect(px + Math.round(2 * z), py - Math.round(6 * z), Math.round(1.4 * z), Math.round(3 * z));
      ctx.fillRect(px + Math.round(1 * z), py - Math.round(3 * z), Math.round(1.4 * z), Math.round(2 * z));
      ctx.fillRect(px, py - Math.round(1 * z), Math.round(1.4 * z), Math.round(2 * z));
      ctx.fillRect(px + Math.round(1 * z), py + Math.round(1 * z), Math.round(1.4 * z), Math.round(2 * z));
      ctx.fillRect(px + Math.round(2 * z), py + Math.round(3 * z), Math.round(1.4 * z), Math.round(3 * z));
      // 描边底色提升浅色地形上的对比度
      ctx.globalAlpha = pulse * 0.5;
      ctx.fillStyle = '#14100c';
      ctx.fillRect(px + Math.round(2 * z), py - Math.round(6.8 * z), Math.round(1.8 * z), Math.round(0.8 * z));
      ctx.globalAlpha = 1;
    }
  }

  // ---- 3.6 地图选点模式十字准星（新建/编辑触发器时从地图拾取坐标）----
  if (engine.cursor.on && engine.pickMode) {
    const cpx = engine.cursor.wx * zoom + wox;
    const cpy = engine.cursor.wy * zoom + woy;
    ctx.strokeStyle = 'rgba(255,213,61,0.9)';
    ctx.lineWidth = 1;
    const arm = 14;
    const gap = 4;
    ctx.beginPath();
    ctx.moveTo(cpx - arm, cpy); ctx.lineTo(cpx - gap, cpy);
    ctx.moveTo(cpx + gap, cpy); ctx.lineTo(cpx + arm, cpy);
    ctx.moveTo(cpx, cpy - arm); ctx.lineTo(cpx, cpy - gap);
    ctx.moveTo(cpx, cpy + gap); ctx.lineTo(cpx, cpy + arm);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cpx, cpy, 3, 0, Math.PI * 2);
    ctx.stroke();
  }

  // ---- 4. brush cursor preview ----
  // P3：像素风短弧段圆环 —— 黑色描边打底（对比）+ 主题色/白 60% 虚线感短弧段（两遍同相位叠画）
  // previewTint：超级武器神力的危险域提示（青绿电浆/警戒红），null 时保持默认白虚线
  if (engine.cursor.on && engine.brushPreview) {
    const bpx = engine.cursor.wx * zoom + wox;
    const bpy = engine.cursor.wy * zoom + woy;
    const r = (engine.previewR ?? engine.brush) * zoom;
    const tint = engine.previewTint;
    const tintFill = tint ? tint.replace(/,[\d.]+\)$/, ',0.08)') : 'rgba(255,255,255,0.07)'; // 尾参 alpha 压到 8% 作底色
    ctx.beginPath();
    ctx.arc(bpx, bpy, r, 0, Math.PI * 2);
    ctx.fillStyle = tintFill;
    ctx.fill();
    const SEG = 8; // 短弧段数：虚线感（占空比 0.55）
    const span = (Math.PI * 2) / SEG;
    // 第一遍：深色描边（线宽加倍 → 勾边效果，浅色地形上不消失）
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(20,16,12,0.5)';
    for (let k = 0; k < SEG; k++) {
      const a0 = k * span;
      ctx.beginPath();
      ctx.arc(bpx, bpy, r, a0, a0 + span * 0.55);
      ctx.stroke();
    }
    // 第二遍：主题色/白 60% 短弧段（同相位 —— 骑在黑描边上）
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = tint ?? 'rgba(255,255,255,0.6)';
    for (let k = 0; k < SEG; k++) {
      const a0 = k * span;
      ctx.beginPath();
      ctx.arc(bpx, bpy, r, a0, a0 + span * 0.55);
      ctx.stroke();
    }
  }
}

/** 世界合成画布的用户空间尺寸（×2 基变换下 4px/格）。v1.17.1：随世界尺寸（旧 1024×640 字面量 = 256×160 世界 →
 *  扩容后 blit 源矩形被钳在 2048×1280 设备像素，右/下半图永不写屏——玩家所见「外框把地图截断」） */
const W2 = W * 4;
const H2 = H * 4;

/** 军团军旗：旗杆 + 飘动三角旗（国色）+ 状态光环 + 士气条（zoom≥3 时附指挥圈） */
function drawArmyBanner(engine: GameEngine, a: Army, wc: CanvasRenderingContext2D, zoom: number) {
  const civ = engine.civs[a.civ];
  if (!civ || !civ.alive) return;
  const fc = engine.frameCount;
  // Task 48-B3：军旗用帧间插值坐标（行军每 5 tick 一次，直读坐标会 3 次/秒跳变）
  // 质感工程 v3：吸附到 1/4 精灵格（a.ax 已在 frame() 吸附到 1/8 格；此处兜底取整）
  const px = Math.round((a.ax ?? a.x) * 8) / 4;
  const py = Math.round((a.ay ?? a.y) * 8) / 4;

  // 舰队模式：旗下小船体（渡海远征）
  if (a.naval) {
    wc.fillStyle = '#4a3626';
    wc.fillRect(px - 2, py, 5, 2);
    wc.fillStyle = '#7a5c3e';
    wc.fillRect(px - 1, py - 1, 3, 1);
    // 航行尾波
    if (fc % 12 < 6) {
      wc.fillStyle = 'rgba(200,230,255,0.5)';
      wc.fillRect(px - 4, py + 1, 1, 1);
      wc.fillRect(px + 4, py + 1, 1, 1);
    }
  }

  // 状态光环：会战=红脉冲圈 / 围城=橙点环 / 溃退=灰
  if (a.state === 'battle') {
    const pulse = Math.sin(fc * 0.3) * 0.5 + 0.5;
    wc.strokeStyle = `rgba(255,50,35,${0.35 + pulse * 0.4})`;
    wc.lineWidth = 1;
    wc.beginPath();
    wc.arc(px, py, 6 + pulse * 2, 0, Math.PI * 2);
    wc.stroke();
  } else if (a.state === 'siege') {
    for (let k = 0; k < 4; k++) {
      const ang = (k / 4) * Math.PI * 2 + fc * 0.02;
      wc.fillStyle = 'rgba(255,150,50,0.8)';
      wc.fillRect(Math.round(px + Math.cos(ang) * 5), Math.round(py + Math.sin(ang) * 5), 1, 1);
    }
  }

  // 机械化军团标识：金色描边框（机器人学科技 → 军团全面机械化）
  if (engine.techModsOf(a.civ).mech > 0) {
    const mglow = Math.sin(engine.frameCount * 0.15) * 0.15 + 0.6;
    wc.strokeStyle = `rgba(232,193,74,${mglow})`;
    wc.lineWidth = 1;
    wc.strokeRect(px - 3.5, py - 10.5, 8, 13);
  }

  // v1.13 远征军徽记：旗侧交叉双剑纹章（授旗远征——活动范围不受限的劲旅）
  if (a.expedition) {
    const eg = Math.sin(engine.frameCount * 0.12) * 0.2 + 0.75;
    wc.fillStyle = `rgba(255,120,60,${eg})`;
    wc.fillRect(px - 3, py - 6, 1, 4); // 左剑
    wc.fillRect(px - 1, py - 6, 1, 4); // 右剑
    wc.fillRect(px - 3, py - 7, 3, 1); // 护手
    wc.fillStyle = `rgba(255,220,150,${eg})`;
    wc.fillRect(px - 3, py - 8, 1, 1); // 左剑尖
    wc.fillRect(px - 1, py - 8, 1, 1); // 右剑尖
  }

  // v1.16.2 战区指挥：中军将星（统帅部所在——金色星徽，其余军团向其靠拢）+ 整队等待标记（军旗原地等殿后）
  if (a.command) {
    const sg = Math.sin(engine.frameCount * 0.1) * 0.15 + 0.85;
    wc.fillStyle = `rgba(255,236,140,${sg})`;
    wc.fillRect(px - 6, py - 12, 1, 1);
    wc.fillRect(px + 6, py - 12, 1, 1);
    wc.fillRect(px - 5, py - 11, 1, 1);
    wc.fillRect(px + 5, py - 11, 1, 1);
    wc.fillRect(px - 4, py - 10, 9, 2);
    wc.fillStyle = `rgba(120,90,20,${sg})`;
    wc.fillRect(px - 1, py - 10, 3, 1); // 星心
  }
  if (a.halting && engine.frameCount % 30 < 15) {
    wc.fillStyle = 'rgba(255,255,255,0.75)';
    wc.fillRect(px - 3, py + 2, 1, 1);
    wc.fillRect(px, py + 2, 1, 1);
    wc.fillRect(px + 3, py + 2, 1, 1);
  }

  // 旗杆（深色 1px）
  wc.fillStyle = '#241c12';
  wc.fillRect(px, py - 8, 1, 8);
  // 杆顶金珠
  wc.fillStyle = '#e8c14a';
  wc.fillRect(px, py - 9, 1, 1);

  // 三角旗面：4 帧波形飘动（国色 2 列 + 旗尖列）
  const wave = Math.floor(fc / 7) % 4;
  const flagCol = a.state === 'retreat' ? '#70707a' : civ.colorHex;
  const tipCol = a.state === 'retreat' ? '#4a4a52' : 'rgba(255,255,255,0.75)';
  const wob1 = wave === 1 ? 1 : 0;
  const wob2 = wave === 2 ? 1 : wave === 3 ? 1 : 0;
  wc.fillStyle = flagCol;
  wc.fillRect(px + 1, py - 8, 2, 3); // 旗面根部
  wc.fillRect(px + 3, py - 8 + wob1, 1, 2); // 中段
  wc.fillStyle = tipCol;
  wc.fillRect(px + 4, py - 8 + wob1 + wob2, 1, 1); // 旗尖
  // 集结态：白旗尖闪烁（集结信号）
  if (a.state === 'rally' && fc % 16 < 8) {
    wc.fillStyle = '#ffffff';
    wc.fillRect(px + 4, py - 9, 1, 1);
  }

  // 士气条：旗下 3px 宽微型条（绿→黄→红）
  const m = Math.max(0, Math.min(1, a.morale / 100));
  wc.fillStyle = 'rgba(12,10,8,0.8)';
  wc.fillRect(px - 1, py + 2, 5, 1);
  wc.fillStyle = m > 0.5 ? '#5fc65b' : m > 0.3 ? '#ffd93d' : '#cf3f2e';
  wc.fillRect(px - 1, py + 2, Math.max(1, Math.round(5 * m)), 1);

  // 指挥圈（高倍率下显示编队范围感）
  if (zoom >= 8) {
    wc.strokeStyle = `${civ.colorHex}55`;
    wc.lineWidth = 1;
    wc.setLineDash([2, 2]);
    wc.beginPath();
    wc.arc(px, py, 10, 0, Math.PI * 2);
    wc.stroke();
    wc.setLineDash([]);
  }
}

/** 十六进制国色明暗变换（-1 全黑 → +1 全白；带小缓存——车队篷布等每帧派生色免重复解析） */
const _shadeCache = new Map<string, string>();
function shadeColor(hex: string, f: number): string {
  const key = `${hex}|${f}`;
  const hit = _shadeCache.get(key);
  if (hit) return hit;
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const mix = (v: number): number => Math.round(f < 0 ? v * (1 + f) : v + (255 - v) * f);
  const out = `#${((mix(r) << 16) | (mix(g) << 8) | mix(b)).toString(16).padStart(6, '0')}`;
  if (_shadeCache.size > 256) _shadeCache.clear();
  _shadeCache.set(key, out);
  return out;
}

/** v1.13.1 远征军补给车队（#113 遗留池①）：授旗远征的劲旅身后拖着一条辎重纵队——
 *  役牛拖车 ×1-2 + 押运兵 + 车辙扬尘 + 夜行挂灯。纯渲染层派生实体（零引擎逻辑变更——
 *  不入 tick/不入档/parity 无涉），位置从军旗插值坐标沿行进反方向拖曳：
 *    · 行军/集结（距目标 >2 格）：车队拖在行军纵队尾（旗在前、辐在后）
 *    · 会战/围城驻定：车队靠本国一侧列队（补给线来自家的方向感）
 *    · 无都可用：确定性哈希角（车队朝向稳定不闪变）
 *  确定性变体（a.id 哈希）：车数 / 篷色深浅 / 货物形制（桶/箱/草捆）——同旗同形。
 *  夜窗与归家灯火同一口径（dayPhase 0.545-0.865）：车队挂暖黄防风灯。 */
function drawSupplyTrain(engine: GameEngine, a: Army, wc: CanvasRenderingContext2D, nightNow: boolean) {
  if (a.naval) return; // 舰队渡海：辎重装载舱内（船体已绘），甲板上不摆车
  const civ = engine.civs[a.civ];
  if (!civ || !civ.alive) return;
  const fc = engine.frameCount;
  const tier = _lodTier;
  const px = Math.round((a.ax ?? a.x) * 8) / 4;
  const py = Math.round((a.ay ?? a.y) * 8) / 4;

  // —— 车队朝向（拖曳方向 = 行进反方向）——
  let dx = a.tx - a.x;
  let dy = a.ty - a.y;
  const dLen = Math.hypot(dx, dy);
  if (dLen > 2) {
    dx /= dLen;
    dy /= dLen;
  } else if (civ.capital >= 0) {
    // 驻定（会战/围城）：车队靠本国一侧（从王都指向军旗 = 补给线来向）
    const cx0 = (civ.capital % W) + 0.5;
    const cy0 = ((civ.capital / W) | 0) + 0.5;
    dx = a.x - cx0;
    dy = a.y - cy0;
    const l2 = Math.hypot(dx, dy);
    if (l2 > 3) {
      dx /= l2;
      dy /= l2;
    } else {
      const hAng = (((a.id * 2654435761) >>> 0) % 360) * (Math.PI / 180);
      dx = Math.cos(hAng);
      dy = Math.sin(hAng);
    }
  } else {
    const hAng = (((a.id * 2654435761) >>> 0) % 360) * (Math.PI / 180);
    dx = Math.cos(hAng);
    dy = Math.sin(hAng);
  }
  // 垂直分量（车队左右交错用的侧偏）
  const ox = -dy;
  const oy = dx;

  // —— 确定性变体（同旗同形：车数/篷色/货物）——
  const h = (a.id * 2654435761) >>> 0;
  const nCarts = tier === LOD_TIER.MINI ? 1 : 1 + (h & 1); // MINI 档单辆简化
  const tarpDark = ((h >> 3) & 1) === 1; // 篷布深浅两档
  const cargo = (h >> 5) & 3; // 0 木桶 1 货箱 2 草捆 3 混载
  const moving = a.state === 'march' || a.state === 'rally';
  const retreating = a.state === 'retreat';

  for (let c = 0; c < nCarts; c++) {
    const dist = 4.5 + c * 5.5; // 与军旗的拖曳距离（半格像素单位）
    const side = c % 2 === 0 ? 0.7 : -0.7; // 交错列队（蛇形纵队感）
    const qx = px - dx * dist + ox * side;
    const qy = py - dy * dist + oy * side;
    const cx = Math.round(qx);
    const cy = Math.round(qy);

    if (tier === LOD_TIER.MINI) {
      // MINI 档（超距）：2×1 辎重块 + 国色篷点 + 轮点（远看是一队拖着货的牛车）
      wc.fillStyle = '#4a3626';
      wc.fillRect(cx - 1, cy, 2, 1);
      wc.fillStyle = tarpDark ? '#5a4433' : civ.colorHex;
      wc.fillRect(cx, cy - 1, 1, 1);
      wc.fillStyle = '#241c12';
      wc.fillRect(cx - 1, cy + 1, 1, 1);
      continue;
    }

    // —— FULL/FINE 档：完整辎重车（役牛 + 轭 + 车斗 + 双轮 + 货物）——
    // 车轮辐条：8 帧相位转动的 1px 亮点（行军时才转）
    const spoke = moving ? (fc >> 3) & 1 : 0;
    // 役牛（在车前，朝行进方向）：躯体 2×1 + 头 1×1 + 行走摆腿
    const bx = Math.round(cx + dx * 3);
    const by = Math.round(cy + dy * 3);
    wc.fillStyle = '#3d2c1c';
    wc.fillRect(bx, by, 2, 1); // 牛身
    wc.fillStyle = '#2c1f13';
    wc.fillRect(Math.round(bx + dx), Math.round(by + dy - 1), 1, 1); // 牛头（略抬）
    if (moving) {
      const step = (fc >> 3) & 1;
      wc.fillRect(bx - step, by + 1, 1, 1); // 前后腿交替
      wc.fillRect(bx + 1 + (1 - step), by + 1, 1, 1);
    } else {
      wc.fillRect(bx, by + 1, 1, 1);
      wc.fillRect(bx + 1, by + 1, 1, 1);
    }
    // 轭杆（牛 → 车斗的 1px 牵引线）
    wc.fillStyle = '#6b5236';
    wc.fillRect(Math.round((bx + cx) / 2), Math.round((by + cy) / 2), 1, 1);
    // 车斗：3×2 木色 + 深描边
    wc.fillStyle = '#241c12';
    wc.fillRect(cx - 2, cy - 1, 4, 3);
    wc.fillStyle = '#7a5c3e';
    wc.fillRect(cx - 1, cy - 1, 3, 2);
    // 篷布（国色，罩后半斗——远征军的家当随军）：深浅两档确定性变体
    wc.fillStyle = tarpDark ? shadeColor(civ.colorHex, -0.35) : civ.colorHex;
    wc.fillRect(cx - 1, cy - 1, 2, 1);
    // 货物（斗前半：按 cargo 形制——桶/箱/草捆/混载）
    if (cargo === 0 || cargo === 3) {
      wc.fillStyle = '#8a6a42';
      wc.fillRect(cx + 1, cy, 1, 1); // 木桶
      if (cargo === 3) {
        wc.fillStyle = '#c9b458';
        wc.fillRect(cx + 1, cy - 1, 1, 1); // 草捆叠上
      }
    } else if (cargo === 1) {
      wc.fillStyle = '#9c7c4e';
      wc.fillRect(cx + 1, cy - 1, 1, 2); // 立箱
    } else {
      wc.fillStyle = '#c9b458';
      wc.fillRect(cx + 1, cy - 1, 1, 1); // 草捆
    }
    // 双轮（车斗下方两侧；行军时辐条亮点转动）
    wc.fillStyle = '#241c12';
    wc.fillRect(cx - 2, cy + 2, 1, 1);
    wc.fillRect(cx + 1, cy + 2, 1, 1);
    if (spoke) {
      wc.fillStyle = '#8f7a55';
      wc.fillRect(cx - 2, cy + 2, 1, 1);
    } else {
      wc.fillStyle = '#8f7a55';
      wc.fillRect(cx + 1, cy + 2, 1, 1);
    }
    // 车辙扬尘（行军中每 24 帧一撮；溃退时尘色更淡——仓皇撤离）
    if (moving && fc % 24 < 5) {
      wc.fillStyle = retreating ? 'rgba(160,150,135,0.28)' : 'rgba(180,160,130,0.4)';
      wc.fillRect(Math.round(cx - dx * 3 + ox * 1.5), Math.round(cy - dy * 3 + oy * 1.5), 1, 1);
      wc.fillRect(Math.round(cx - dx * 4 - ox * 1), Math.round(cy - dy * 4 - oy * 1), 1, 1);
    }
    // 押运兵（车间隙：2px 深影 + 国色矛缨——辎重有人护）
    if (c + 1 < nCarts) {
      const ex = Math.round(px - dx * (dist + 2.75) + ox * -side);
      const ey = Math.round(py - dy * (dist + 2.75) + oy * -side);
      wc.fillStyle = '#1d1710';
      wc.fillRect(ex, ey - 1, 1, 3);
      wc.fillStyle = civ.colorHex;
      wc.fillRect(ex, ey - 2, 1, 1); // 矛缨
    }
    // 夜行挂灯（与归家灯火同一夜窗）：车斗前沿暖黄防风灯 + 2×2 微光晕
    if (nightNow) {
      const lx = Math.round(cx + dx * 1.5 + ox * 1.5);
      const ly = Math.round(cy + dy * 1.5 + oy * 1.5);
      wc.fillStyle = 'rgba(255,190,90,0.14)';
      wc.fillRect(lx - 1, ly - 1, 3, 3);
      wc.fillStyle = (fc >> 4) & 1 ? '#ffd27a' : '#ffc160'; // 灯焰微闪
      wc.fillRect(lx, ly, 1, 1);
    }
  }
}

/** 单位脚下软阴影（独立地面层：阴影像素永远在所有主体之下 —— 深度排序前的独立 pass 消费）
 *  昼夜开启时升级为方向阴影：随太阳方位偏移拉伸（晨昏长影/正午短影/夜晚月影淡） */
function drawUnitGroundShadow(engine: GameEngine, u: Unit, wc: CanvasRenderingContext2D, def: (typeof RACES)[number]) {
  if (def.aquatic || def.flying || u.trait === 'giant' || u.boat || (u.caravan ?? 0) > 0) return;
  // 新管线：art 空间阴影（art 单位 sprite 大一号，阴影同步放大）
  if (isArtUnit(def, u)) {
    if (_lodTier === LOD_TIER.DOT) return;
    const sun = engine.fxPrefs.dayNight ? sunCached(engine) : null;
    drawArtShadow(engine, u, def, wc, sun ? { sx: sun.sx, sy: sun.sy, len: sun.len } : null);
    return;
  }
  const px = u.dpx ?? (u.rx ?? u.x) * 2;
  const py = u.dpy ?? (u.ry ?? u.y) * 2;
  if (engine.fxPrefs.dayNight) {
    // 帧级缓存：太阳状态与阴影色字符串全帧共享（免每单位对象分配 + 三角函数 + 字符串拼接）
    const s = sunCached(engine);
    const sox = Math.round(s.sx * s.len * 2);
    const soy = Math.round(s.sy * s.len);
    wc.fillStyle = sunUnitShadowStyle;
    wc.fillRect(px - 1 + sox, py + 2 + soy, 3, 1);
    // 晨昏长影：向影子方向再延一像素（拉出影长的层次）
    if (s.len > 1.7) wc.fillRect(px - 1 + sox * 2, py + 2 + soy, 2, 1);
  } else {
    wc.fillStyle = 'rgba(12,9,6,0.22)';
    wc.fillRect(px - 1, py + 2, 3, 1);
  }
}

/** v1.16.2 万单位色点快路（DOT 档 · 可见 >600）：按颜色分组批量打点。
 *  与 drawUnitBody 的 DOT 分支同色同尺寸（成人 2×2 / 幼体 1×1）；船/商队/抓取单位走完整精灵。
 *  列直读写法（UX/UY/UCIV/URACE/UHURT/UAGE）替代逐单位 SoA 访问器；国王金冠/受伤红点保留（受伤整点变红）。 */
let dotRaceVer = -1;
const dotRaceColor: string[] = [];
const dotRaceW: number[] = [];
const dotRaceH: number[] = [];
function drawUnitsDotFast(engine: GameEngine, wc: CanvasRenderingContext2D, visU: Unit[]): void {
  const raceVer = Object.keys(RACES).length;
  if (dotRaceVer !== raceVer) {
    dotRaceVer = raceVer;
    for (const k of Object.keys(RACES)) {
      const id = +k;
      const def = RACES[id];
      if (!def) continue;
      if (def.sprite === 'person') { dotRaceColor[id] = ''; dotRaceW[id] = 2; dotRaceH[id] = 2; continue; }
      const lod = ANIMAL_LOD[def.sprite];
      if (lod && !def.vis) { dotRaceColor[id] = lod[0]; dotRaceW[id] = lod[2]; dotRaceH[id] = lod[3]; }
      else { dotRaceColor[id] = ''; dotRaceW[id] = 0; dotRaceH[id] = 0; } // 无表条目 → 完整精灵
    }
  }
  const groups = new Map<string, number[]>();
  const civs = engine.civs;
  for (let k = 0; k < visU.length; k++) {
    const u = visU[k];
    const s = u.slot;
    if (s === undefined) continue;
    if (USTORE_BOATR[s] === 1 || USTORE_CVN2[s] > 0 || (u.grab ?? 0) > 0) { drawUnitSprite(engine, u, wc); continue; }
    const race = USTORE_RACE[s];
    const w0 = dotRaceW[race];
    if (w0 === 0 || w0 === undefined) { drawUnitSprite(engine, u, wc); continue; } // 稀有物种：完整精灵
    const px = u.dpx ?? (u.rx ?? USTORE_X[s]) * 2;
    const py = u.dpy ?? (u.ry ?? USTORE_Y[s]) * 2;
    const hurt = USTORE_HURT[s] > 0;
    let color: string;
    let w = w0;
    let h = dotRaceH[race];
    if (w0 === 2 && dotRaceColor[race] === '') {
      // 人形：国色；幼年（<4 岁）半格点
      const civ = USTORE_CIV[s] >= 0 ? civs[USTORE_CIV[s]] : null;
      color = hurt ? '#ff6b5e' : civ && civ.alive ? civ.colorHex : '#9a8460';
      if (USTORE_UAGE[s] < 4) { w = 1; h = 1; }
    } else {
      color = hurt ? '#ff6b5e' : dotRaceColor[race];
    }
    let arr = groups.get(color);
    if (!arr) { arr = []; groups.set(color, arr); }
    arr.push(px - (w >> 1), py - h, w, h);
  }
  setLayerB(wc);
  for (const [color, arr] of groups) {
    wc.fillStyle = color;
    for (let i = 0; i < arr.length; i += 4) wc.fillRect(arr[i], arr[i + 1], arr[i + 2], arr[i + 3]);
  }
}

function drawUnitSprite(engine: GameEngine, u: Unit, wc: CanvasRenderingContext2D) {
  // —— v0.95 美术新管线：THB 密度（8px/格）统一绘制 ——
  //   人形/动物/怪物/载具全部走 art 空间（含幼年/巨躯/侏儒/受击形变，内嵌处理）
  const def = raceDefOf(u.race);
  if (drawErrQuarantine.has(u.id)) { drawEmergencyBlock(engine, u, wc, def); return; }
  // v1.17.1 性能：MINI 档常态人形走零变换快路（单次按目标尺寸 blit；常态判定不含睡/骑/船/商队/国王/受击挤压/巨躯侏儒）
  if (_lodTier === LOD_TIER.MINI && !u.boat && (u.caravan ?? 0) <= 0 && !u.grab) {
    try {
      if (def.sprite === 'person' && !u.sleep && u.mount == null && !u.king && u.hurt <= 14 && u.trait !== 'giant' && u.trait !== 'tiny') {
        if (drawArtPersonMiniFast(engine, u, def, wc, engine.frameCount)) return;
      } else if (def.sprite !== 'person' && def.sprite !== 'plane' && def.sprite !== 'warship' && def.sprite !== 'carrier' && def.sprite !== 'bomber' && !PERSON_RACE_LOOKUP_SET.has(def.sprite)) {
        if (drawGridUnitMiniFast(engine, u, def, wc, engine.frameCount)) return;
      }
    } catch (err) { noteDrawError(engine, u, err); }
  }
  if (_lodTier !== LOD_TIER.DOT && isArtUnit(def, u)) {
    try {
      drawArtUnit(engine, u, def, wc, _lodTier, armLvOf(engine, u.civ));
    } catch (err) {
      noteDrawError(engine, u, err);
      try { drawEmergencyBlock(engine, u, wc, def); } catch { /* 应急块仅 fillRect，不可再抛 */ }
    }
    return;
  }
  // 殖民船优先：航海中的单位画船而非本体（旧管线；art 管线的船在 drawArtUnit 内处理）
  if (u.boat) {
    const civ = u.civ >= 0 ? engine.civs[u.civ] : null;
    drawBoat(wc, u, civ && civ.alive ? civ.color : null, engine.frameCount, civ && civ.alive ? engine.navalTierOf(civ) : 0);
    return;
  }
  // 深度打磨：贸易商队 — 满载行商画驮马货车（王国尖旗 + 货物堆）
  if ((u.caravan ?? 0) > 0) {
    const civ = u.civ >= 0 ? engine.civs[u.civ] : null;
    drawCaravan(wc, u, civ && civ.alive ? civ.color : null, engine.frameCount);
    return;
  }
  // —— 逐单位绘制隔离：任何 painter 异常只损失该单位的完整精灵（降级为应急色块），
  //    绝不击穿整帧（旧版异常会静默吞掉整帧剩余全部单位 —— 「只剩阴影/成片消失」的根源） ——
  try {
    // —— Task 48-B3：幼年体型 —— 新生儿/幼兽个头小，随年龄渐长到成体（锚定脚底）
    // 人形以绝对年龄 4 年为成体；野生动物以 14% 寿限为成体（小鹿/狼崽肉眼可辨）
    if (!def.aquatic && !def.flying) {
      let jk = 1;
      if (def.sprite === 'person') {
        if (u.age < 4) jk = 0.76 + (u.age / 4) * 0.24;
      } else if (u.age < def.maxAge * 0.14) {
        jk = 0.78 + (u.age / (def.maxAge * 0.14)) * 0.22;
      }
      if (jk < 0.995) {
        const px = u.dpx ?? (u.rx ?? u.x) * 2;
        const py = u.dpy ?? (u.ry ?? u.y) * 2;
        wc.save();
        wc.translate(px, py + 3);
        wc.scale(jk, jk);
        wc.translate(-px, -(py + 3));
        drawUnitBody(engine, u, def, wc);
        wc.restore();
        return;
      }
    }
    // —— 深度打磨：侏儒特质 — 身形整体缩小 28%（锚定脚底，步伐频率不变） ——
    if (u.trait === 'tiny' && !def.aquatic) {
      const px = u.dpx ?? (u.rx ?? u.x) * 2;
      const py = u.dpy ?? (u.ry ?? u.y) * 2;
      wc.save();
      wc.translate(px, py + 3);
      wc.scale(0.72, 0.72);
      wc.translate(-px, -(py + 3));
      drawUnitBody(engine, u, def, wc);
      wc.restore();
      return;
    }
    // —— 原子级：受击挤压动画（squash & stretch）——刚受击的一瞬间被压扁再回弹
    const hu = u.hurt;
    if (hu > 14 && !def.aquatic) {
      const k = (hu - 14) / 10; // 0..1 衰减曲线
      const px = u.dpx ?? (u.rx ?? u.x) * 2;
      const py = u.dpy ?? (u.ry ?? u.y) * 2;
      wc.save();
      wc.translate(px, py + 3); // 锚定脚底
      wc.scale(1 + 0.22 * k, 1 - 0.26 * k);
      wc.translate(-px, -(py + 3));
      drawUnitBody(engine, u, def, wc);
      wc.restore();
      return;
    }
    drawUnitBody(engine, u, def, wc);
  } catch (err) {
    noteDrawError(engine, u, err);
    try { drawEmergencyBlock(engine, u, wc, def); } catch { /* 应急块仅 fillRect，不可再抛 */ }
  }
}

/** 质感工程 v3（Task 49）：动物远距 LOD 色表 —— MINI 档简绘
 *  （全图视图 600+ 单位的完整精灵 ~30 rect/只 → 简绘 ~1/10 成本；远距肉眼等价）
 *  [body, dark, w, h]：主体系列色取自各族精灵本体，尺寸近似真实占地（512 空间）
 *  高度对齐（v0.94）：h 上调至与全精灵档目测一致（狼/熊/鹿等四足全精灵 3-4px 高）——
 *  跨 5.6 档时体型不再缩水一圈 */
const ANIMAL_LOD: Record<string, [string, string, number, number]> = {
  // —— v1.3 空海军载具（DOT 档色块：钢灰舰影/橄榄轰炸机）——
  warship: ['#9aa8b0', '#4a5a63', 5, 3],
  carrier: ['#7c8a92', '#46565f', 6, 3],
  bomber: ['#7d8a6e', '#5a6650', 5, 3],
  sheep: ['#d4dde4', '#575757', 3, 3],
  wolf: ['#7a746b', '#3a342c', 4, 3],
  snowwolf: ['#d4dde4', '#9aa8b4', 4, 3],
  bear: ['#5e452c', '#3a342c', 5, 4],
  deer: ['#b08054', '#6e4a2b', 4, 4],
  penguin: ['#e8eef2', '#2a3440', 2, 3],
  camel: ['#d8b878', '#b09050', 4, 4],
  scorpion: ['#8a4a22', '#5a2f14', 3, 2],
  snake: ['#5f7a3e', '#3f5528', 3, 1],
  dragon: ['#9c2f26', '#5f1b15', 6, 5],
  skeleton: ['#e2ded2', '#a8a294', 2, 4],
  demon: ['#8a2f28', '#4a1815', 3, 4],
  mage: ['#e8d5c0', '#9b59d0', 2, 4],
  troll: ['#7a8a5a', '#55613c', 4, 5],
  ogre: ['#a08552', '#6e5a36', 4, 5],
  whitewalker: ['#bcd4de', '#7d97a4', 2, 4],
  vampire: ['#4a3a50', '#2c2230', 2, 4],
  kraken: ['#6a4a8a', '#46305e', 4, 4],
  sandworm: ['#c8ad6e', '#a08a52', 4, 3],
  basilisk: ['#6a8848', '#46602e', 4, 4],
  // —— P2：八新动物（中档 LOD 同样吃这套表：头/身/四肢步态）——
  chicken: ['#f6f1e4', '#b07a3a', 2, 2],
  pig: ['#e8a8a0', '#a86058', 3, 3],
  rabbit: ['#b8b0a4', '#6e685e', 2, 2],
  fox: ['#d97b3c', '#8a4a1c', 4, 3],
  fish: ['#9fd4d8', '#5a9aa8', 2, 1],
  crab: ['#d94a3a', '#8a2418', 3, 2],
  turtle: ['#4a7a3a', '#2e5424', 3, 2],
  shark: ['#5a6a78', '#2e3a46', 4, 3],
};

/** P0-A：精绘四足档位表（zoom≥8 走 ×4 精细像素精灵 drawQuadFine） */
const QUAD_FINE: Record<string, 'wolf' | 'snowwolf' | 'sheep' | 'bear' | 'deer'> = {
  wolf: 'wolf', snowwolf: 'snowwolf', sheep: 'sheep', bear: 'bear', deer: 'deer',
};

/** P2：水生精灵水面门控（离水不画；crab 凭 beach 特质可上滩） */
function onWaterTile(engine: GameEngine, u: Unit, beachOk: boolean): boolean {
  const t = engine.terrain[(u.y | 0) * W + (u.x | 0)];
  if (t === T.WATER || t === T.DEEP) return true;
  return beachOk && t === T.SAND;
}

/** P0-A：精绘档分发（zoom≥8）：人形 → drawPersonFine / 四足 → drawQuadFine。
 *  ×4 精细像素 = 0.25 tile = 1 用户像素：层 B(2px/tile) 内 scale(0.5) 回到 4px/tile
 *  精细网格，脚底 (fx,fy) 锚定到插值位置（吸附 1 用户像素 → 设备像素恒整，零 AA 糊边） */
// —— 时代深化（v0.76）：军备等级帧缓存 —— 每帧每文明至多算一次（制式武备视觉的渲染层底座）——
let _armFrame = -1;
const _armCache = new Map<number, number>();
function armLvOf(engine: GameEngine, civId: number): number {
  // v1.16.2：|civId| 钳制（-0 与越界/已亡国的陈旧文明号一律视为无国——渲染层不得因文明表变化击穿精灵绘制）
  if (!(civId >= 0)) return 0;
  if (_armFrame !== engine.frameCount) { _armFrame = engine.frameCount; _armCache.clear(); }
  let lv = _armCache.get(civId);
  if (lv === undefined) { const c = engine.civs[civId]; lv = c ? engine.armamentOf(c) : 0; _armCache.set(civId, lv); }
  return lv;
}

function tryDrawFine(engine: GameEngine, u: Unit, def: (typeof RACES)[number], wc: CanvasRenderingContext2D, px: number, py: number, king: boolean): boolean {
  // v0.95：art 单位全档同源（新管线在 drawUnitSprite 已分流），精绘档只服务旧管线精灵
  if (isArtUnit(def, u)) return true;
  const fx = Math.round(u.rx ?? u.x);
  const fy = Math.round(u.ry ?? u.y) + 1;
  const tx = Math.round(px * 2) - fx;
  const ty = Math.round(py * 2) - fy;
  if (def.sprite === 'person') {
    if (u.trait === 'giant') return false; // 巨人走 ×2 专属巨躯
    const civ = u.civ >= 0 ? engine.civs[u.civ] : null;
    wc.save();
    wc.scale(0.5, 0.5);
    wc.translate(tx, ty);
    drawPersonFine(wc, u, civ && civ.alive ? civ.color : null, engine.frameCount, king, armLvOf(engine, u.civ));
    wc.restore();
    return true;
  }
  const quad = QUAD_FINE[def.sprite];
  if (quad && !def.vis) {
    wc.save();
    wc.scale(0.5, 0.5);
    wc.translate(tx, ty);
    drawQuadFine(wc, u, quad, engine.frameCount, king);
    wc.restore();
    return true;
  }
  return false;
}

/** 单位本体分发（LOD 四档带迟滞：色点 / 迷你 / 全精灵 / 精绘 —— 档位由帧首 lodTierOf 判定，
 *  各档身高基准已对齐：迷你档与全精灵档同用「发顶…脚底」七行栅格，跨档不再跳变尺寸） */
function drawUnitBody(engine: GameEngine, u: Unit, def: (typeof RACES)[number], wc: CanvasRenderingContext2D) {
  const fc = engine.frameCount;
  const px = u.dpx ?? (u.rx ?? u.x) * 2;
  const py = u.dpy ?? (u.ry ?? u.y) * 2;
  const king = !!u.king;
  const tier = _lodTier;

  // —— P2：水生精灵水面门控（离水不画 —— 防御性：正常情况下引擎保证栖息地） ——
  if (def.sprite === 'fish' || def.sprite === 'turtle' || def.sprite === 'shark' || def.sprite === 'whale' || def.sprite === 'crocodile') {
    if (!onWaterTile(engine, u, false)) return;
  } else if (def.sprite === 'crab' && !onWaterTile(engine, u, true)) {
    return;
  }

  // —— P0-A 精绘档（FINE）：×4 精细像素精灵 ——
  if (tier === LOD_TIER.FINE && tryDrawFine(engine, u, def, wc, px, py, king)) return;

  // —— P0-A 色点档（DOT）：单 rect 国色/族色（超大视野性能保底） ——
  if (tier === LOD_TIER.DOT) {
    if (def.sprite === 'person') {
      const civ = u.civ >= 0 ? engine.civs[u.civ] : null;
      wc.fillStyle = civ && civ.alive ? civ.colorHex : u.hurt > 0 ? '#ff6b5e' : '#9a8460';
      wc.fillRect(px - 1, py - 2, 2, 2);
      if (king) { wc.fillStyle = '#e6ba6c'; wc.fillRect(px - 1, py - 3, 2, 1); }
      return;
    }
    if (!def.vis) {
      const lod = ANIMAL_LOD[def.sprite];
      if (lod) {
        wc.fillStyle = u.hurt > 0 ? '#ff6b5e' : lod[0];
        wc.fillRect(px - (lod[2] >> 1), py - lod[3], lod[2], lod[3]);
        return;
      }
    }
    // 无表条目（涌现物种等）→ 落入下方全绘（数量稀少，成本可接受）
  } else if (tier === LOD_TIER.MINI) {
    // —— P0-A 中档 LOD（MINI）：可读迷你形态 ——
    // 几何对齐：与全精灵档同栅格（发顶 py-4 … 脚底 py+2，七行）——
    // 旧版五行 + 脚底基准编移 1px，跨 5.6 档时尺寸跳变 17% 且脚下「跳一下」
    if (def.sprite === 'person') {
      const f = u.flip ? -1 : 1;
      const hurt = u.hurt > 0;
      const civ = u.civ >= 0 ? engine.civs[u.civ] : null;
      const bx0 = f > 0 ? px : px - 1; // 身体左缘（朝向对齐）
      const moving = u.lx !== undefined && (u.lx !== u.x || u.ly !== u.y);
      const g = moving ? (fc >> 3) & 1 : -1;
      // 双腿（两相步态；暗色裤装 —— 与全精灵档同基准：腿占 py+1..py+2）
      wc.fillStyle = '#3a342c';
      if (g === 0) {
        wc.fillRect(bx0, py + 1, 1, 2);
        wc.fillRect(bx0 + 1, py + 2, 1, 1);
      } else if (g === 1) {
        wc.fillRect(bx0, py + 2, 1, 1);
        wc.fillRect(bx0 + 1, py + 1, 1, 2);
      } else {
        wc.fillRect(bx0, py + 1, 1, 2);
        wc.fillRect(bx0 + 1, py + 1, 1, 2);
      }
      // 躯干（国色 2 宽；占 py-1..py，同全精灵档）
      wc.fillStyle = hurt ? '#ff6b5e' : civ && civ.alive ? civ.colorHex : '#9a8460';
      wc.fillRect(bx0, py - 1, 2, 2);
      // 头（肤色 1×2，朝向前缘；占 py-3..py-2）
      wc.fillStyle = hurt ? '#ff6b5e' : '#d9a066';
      wc.fillRect(bx0 + (f > 0 ? 1 : 0), py - 3, 1, 2);
      // 发顶行（占 py-4：身高基准与全精灵/精绘档对齐 —— 跨档零跳变）
      wc.fillStyle = hurt ? '#ff6b5e' : '#5b3a1e';
      wc.fillRect(bx0 + (f > 0 ? 1 : 0), py - 4, 1, 1);
      // 武器像素（攻击时高举；火器深色近战钢色）
      if (u.wep) {
        wc.fillStyle = u.wep === 'musket' || u.wep === 'rifle' || u.wep === 'laser_rifle' ? '#4a4038' : '#d9d9d9';
        wc.fillRect(bx0 + (f > 0 ? 2 : -1), (u.atk ?? 0) > 0 ? py - 5 : py - 2, 1, 1);
      }
      // P4 脚底暗描边（森林/湿地背景可读性）
      wc.fillStyle = 'rgba(20,16,12,0.4)';
      wc.fillRect(bx0, py + 2, 2, 1);
      // 国王金冠（头顶 3px；新栅格发顶在 py-4 → 冠顶 py-5）
      if (king) drawCrown(wc, bx0 + (f > 0 ? 1 : 0), py - 5);
      return;
    }
    if (!def.vis) {
      const lod = ANIMAL_LOD[def.sprite];
      if (lod) {
        const hurt = u.hurt > 0;
        const w = lod[2], h = lod[3];
        const hw = w >> 1;
        const bx = px - hw;
        const by = py - h;
        const f = u.flip ? -1 : 1;
        const moving = u.lx !== undefined && (u.lx !== u.x || u.ly !== u.y);
        const g = moving ? (fc >> 3) & 1 : -1;
        // 四肢步态：前后腿常驻；中腿按对角相位起落（提起的腿藏进躯干不画）
        wc.fillStyle = hurt ? '#cf3f2e' : lod[1];
        wc.fillRect(bx, py, 1, 1);
        wc.fillRect(bx + w - 1, py, 1, 1);
        if (g !== 1) wc.fillRect(bx + 1, py, 1, 1);
        if (w >= 4 && g !== 0) wc.fillRect(bx + w - 2, py, 1, 1);
        // 躯干
        wc.fillStyle = hurt ? '#ff6b5e' : lod[0];
        wc.fillRect(bx, by, w, h);
        // P4 背部 1px 受光高光
        if (w >= 3) {
          wc.fillStyle = 'rgba(255,255,240,0.3)';
          wc.fillRect(bx + 1, by, 1, 1);
        }
        // 头部暗点（朝向感知：跟随 flip）
        const headX = px + (u.flip ? -hw - 1 : hw);
        wc.fillStyle = hurt ? '#cf3f2e' : lod[1];
        wc.fillRect(headX, by + (h > 2 ? 1 : 0), 1, 1);
        // P4 脚底暗描边
        wc.fillStyle = 'rgba(20,16,12,0.35)';
        wc.fillRect(bx, py + 1, w, 1);
        // 国王金冠（头顶）
        if (king) drawCrown(wc, headX, by - 1);
        return;
      }
    }
  }

  // v3 涌现物种（视觉基因组）：动态种化的非人形物种走程序化生物绘制 —— 外观随进化真实变化
  // Task 33：水生/沙泳/蛇形族系走专属巨怪形态（不再退化为四足兽形）
  if (def.vis && def.sprite !== 'person') {
    const mShape = def.aquatic ? 'aquatic' : def.sandswim ? 'worm' : def.sprite === 'basilisk' || def.sprite === 'snake' || def.sprite === 'dragon' ? 'serpent' : null;
    const vc = visCacheFor(u.race, def.vis, def.sprite);
    if (mShape && vc) {
      drawEmergentMonster(wc, u, vc, mShape, fc);
      return;
    }
    if (vc) {
      drawEmergentCreature(wc, u, vc, fc);
      return;
    }
  }
  switch (def.sprite) {
    case 'person': {
      const civ = u.civ >= 0 ? engine.civs[u.civ] : null;
      drawPerson(wc, u, civ && civ.alive ? civ.color : null, fc, armLvOf(engine, u.civ));
      break;
    }
    case 'sheep': drawSheep(wc, u); break;
    case 'wolf': drawWolf(wc, u); break;
    case 'snowwolf': drawSnowWolf(wc, u); break;
    case 'bear': drawBear(wc, u); break;
    case 'deer': drawDeer(wc, u); break;
    case 'penguin': drawPenguin(wc, u, fc); break;
    case 'camel': drawCamel(wc, u, fc); break;
    case 'scorpion': drawScorpion(wc, u, fc); break;
    case 'snake': drawSnake(wc, u, fc); break;
    case 'dragon': drawDragon(wc, u, fc); break;
    case 'skeleton': drawSkeleton(wc, u, fc); break;
    case 'demon': drawDemon(wc, u, fc); break;
    // —— 神话种族（仓库线：光明/浴火/守护/死灵/九头）——
    case 'angel': drawAngel(wc, u, fc); break;
    case 'phoenix': drawPhoenix(wc, u, fc); break;
    case 'ent': drawEnt(wc, u, fc); break;
    case 'lich': drawLich(wc, u, fc); break;
    case 'hydra': drawHydra(wc, u, fc); break;
    case 'mage': drawMage(wc, u, fc); break;
    case 'troll': drawTroll(wc, u, fc); break;
    case 'ogre': drawOgre(wc, u, fc); break;
    case 'whitewalker': drawWhiteWalker(wc, u, fc); break;
    case 'vampire': drawVampire(wc, u, fc); break;
    case 'kraken': drawKraken(wc, u, fc); break;
    case 'sandworm': drawSandworm(wc, u, fc); break;
    case 'basilisk': drawBasilisk(wc, u, fc); break;
    // —— P2：八新动物（完整档；水生已在函数头顶门控） ——
    case 'chicken': drawChicken(wc, u, fc); break;
    case 'pig': drawPig(wc, u, fc); break;
    case 'rabbit': drawRabbit(wc, u, fc); break;
    case 'fox': drawFox(wc, u, fc); break;
    case 'fish': drawFish(wc, u, fc); break;
    case 'crab': drawCrab(wc, u, fc); break;
    case 'turtle': drawTurtle(wc, u, fc); break;
    case 'shark': drawShark(wc, u, fc); break;
    // —— 时代深化（v0.76）：马/鹰/巡逻机（草原骏足 / 高空猛禽 / 绕都巡航）——
    case 'horse': drawHorse(wc, u, fc); break;
    case 'eagle': drawEagle(wc, u, fc); break;
    case 'plane': {
      const civ = u.civ >= 0 ? engine.civs[u.civ] : null;
      drawPlane(wc, u, fc, civ && civ.alive ? civ.color : null);
      break;
    }
    // —— P2：未知精灵安全回退 —— 走 ANIMAL_LOD 色块（新种族接线遗漏时单位不消失、不崩溃） ——
    default: {
      const lod = ANIMAL_LOD[def.sprite];
      const lw = lod ? lod[2] : 2;
      const lh = lod ? lod[3] : 2;
      wc.fillStyle = u.hurt > 0 ? '#ff6b5e' : lod ? lod[0] : '#9a8460';
      wc.fillRect(px - (lw >> 1), py - lh, lw, lh);
      break;
    }
  }
  // P0-A：全绘档国王金冠（人形头顶；×2 精灵头顶 = 发际线上一行）
  if (king && def.sprite === 'person') drawCrown(wc, px, py - 4);
  // 涌现物种标记：动态种化诞生的新物种头顶 1px 突变色点（一眼辨识演化后裔）
  if (def.dynTint) {
    wc.fillStyle = u.hurt > 0 ? '#ff6b5e' : def.dynTint;
    wc.fillRect(px, py - 4, 1, 1);
  }
}

/** P0-B：特效粒子「首帧一次性」发射标记（fx() 每次 new 对象 → WeakSet 随特效 GC，零泄漏） */
const fxSparked = new WeakSet<Effect>();

function drawWorldEffect(engine: GameEngine, e: Effect, wc: CanvasRenderingContext2D) {
  // 质感工程 v3：吸附到 1/4 精灵格 —— hit/心/髅/出生等 1px 级图元保持锐利
  // （爆炸/烟雾等柔性图元本身就是软的，弧线 AA 无损其观感）
  const px = Math.round(e.x * 8) / 4;
  const py = Math.round(e.y * 8) / 4;
  const t = e.age / e.ttl;
  switch (e.kind) {
    case 'explosion': {
      // —— P0-B 像素爆炸：扫描线块状圆（白心→橙→红→灰四段，半径扩张）+ 火花粒子 + 块状冲击波环 ——
      const ex = Math.round(px);
      const ey = Math.round(py);
      const r = e.r * 2 * (0.3 + t * 1.1);
      const R = Math.max(1, Math.round(r));
      const hw2 = R * R;
      // 外圈（橙→红→灰冷却）
      wc.fillStyle = t < 0.25 ? '#ff9b2d' : t < 0.55 ? '#cf3f2e' : '#575757';
      for (let dy = -R; dy <= R; dy += 2) {
        const hw = Math.floor(Math.sqrt(hw2 - dy * dy));
        if (hw <= 0) continue;
        wc.fillRect(ex - hw, ey + dy, hw * 2, 2);
      }
      // 内芯（白心→橙黄余温）
      const R2 = Math.max(1, (R * 0.52) | 0);
      wc.fillStyle = t < 0.3 ? '#fff3c4' : t < 0.6 ? '#ffd93d' : '#8d8d8d';
      const hw3 = R2 * R2;
      for (let dy = -R2; dy <= R2; dy += 2) {
        const hw = Math.floor(Math.sqrt(hw3 - dy * dy));
        if (hw <= 0) continue;
        wc.fillRect(ex - hw, ey + dy, hw * 2, 2);
      }
      // 首帧：12-24 颗火花粒子（橙红灰三系，重力下坠）——WeakSet 防重复发射
      if (!fxSparked.has(e)) {
        fxSparked.add(e);
        const n = Math.ceil((12 + (e.seed % 13)) * FX_MUL[engineFxTier]);
        fxSparks(ex, ey, n, e.seed);
      }
      // 块状冲击波环：1px 快速扩张淡出（t<0.45；4 段矩形拼环 —— 比逐扫描线便宜一个量级）
      if (t < 0.45) {
        const rr = Math.round(r * 0.9 + t * 30);
        const wq = Math.max(1, Math.round(rr * 0.62));
        wc.globalAlpha = Math.max(0, 1 - t / 0.45) * 0.7;
        wc.fillStyle = '#fff3c4';
        wc.fillRect(ex - wq, ey - rr, wq * 2, 1);
        wc.fillRect(ex - wq, ey + rr, wq * 2, 1);
        wc.fillRect(ex - rr, ey - wq + 1, 1, wq * 2 - 1);
        wc.fillRect(ex + rr, ey - wq + 1, 1, wq * 2 - 1);
        wc.globalAlpha = 1;
      }
      break;
    }
    case 'smoke': {
      const rise = e.age / 4;
      wc.fillStyle = `rgba(90,88,84,${Math.max(0, 1 - t)})`;
      wc.fillRect(px - 1, py - rise - 2, 3, 3);
      wc.fillStyle = `rgba(60,58,54,${Math.max(0, 0.8 - t)})`;
      wc.fillRect(px, py - rise, 2, 2);
      break;
    }
    case 'skull': {
      const a = 1 - t;
      wc.fillStyle = `rgba(242,234,216,${a})`;
      wc.fillRect(px - 1, py - t * 4 - 1, 3, 3);
      wc.fillStyle = `rgba(20,16,12,${a})`;
      wc.fillRect(px - 1, py - t * 4, 1, 1);
      wc.fillRect(px + 1, py - t * 4, 1, 1);
      break;
    }
    case 'heart': {
      const a = 1 - t;
      const yy = py - t * 5;
      wc.fillStyle = `rgba(207,63,46,${a})`;
      wc.fillRect(px - 1, yy - 1, 2, 1);
      wc.fillRect(px - 1, yy, 3, 1);
      wc.fillRect(px, yy + 1, 1, 1);
      break;
    }
    case 'hit': {
      // P0-B：命中白闪接入粒子（量少 —— 2-3 颗溅射 + 原十字闪光）
      if (!fxSparked.has(e)) {
        fxSparked.add(e);
        const n = Math.ceil(3 * FX_MUL[engineFxTier]);
        for (let k = 0; k < n; k++) {
          const h = ((e.seed * 2654435761 + k * 97) >>> 0);
          fxSpawn(px, py, ((h % 9) - 4) * 0.05, -0.06 - (h % 5) * 0.02, 10 + (h % 8), 1, 0.012, FX_HIT_COLS[h & 1]);
        }
      }
      wc.fillStyle = t < 0.5 ? '#ffffff' : '#ffd93d';
      wc.fillRect(px - 1, py, 3, 1);
      wc.fillRect(px, py - 1, 1, 3);
      break;
    }
    case 'blood': {
      // P0-B：血雾接入粒子池（首帧 5 颗，红系，重力坠落；保留原 7 点放射爆裂）
      if (!fxSparked.has(e)) {
        fxSparked.add(e);
        const n = Math.ceil(5 * FX_MUL[engineFxTier]);
        for (let k = 0; k < n; k++) {
          const h = ((e.seed * 2654435761 + k * 2246822519) >>> 0);
          const ang = ((h % 628) / 100);
          fxSpawn(px, py, Math.cos(ang) * 0.14, Math.sin(ang) * 0.1 - 0.1, 14 + (h % 10), 1, 0.02, FX_BLOOD_COLS[h % 3]);
        }
      }
      // 血雾飞溅（吞噬/重击瞬间的红色粒子爆裂）
      const s = e.seed;
      for (let k = 0; k < 7; k++) {
        const ang = ((s >> (k * 2)) & 7) * (Math.PI / 4);
        const dist = t * (2 + ((s >> k) & 3));
        const bx = px + Math.cos(ang) * dist;
        const by = py + Math.sin(ang) * dist - t * 2;
        wc.fillStyle = t < 0.4 ? 'rgba(200,30,22,0.9)' : `rgba(140,20,15,${Math.max(0, 0.8 - t)})`;
        wc.fillRect(Math.round(bx), Math.round(by), 1, 1);
      }
      break;
    }
    case 'dust': {
      // P0-B：沙尘接入粒子池（首帧 4 颗，沙色，弱重力；保留原 4 点扬尘）
      if (!fxSparked.has(e)) {
        fxSparked.add(e);
        const n = Math.ceil(4 * FX_MUL[engineFxTier]);
        for (let k = 0; k < n; k++) {
          const h = ((e.seed * 2654435761 + k * 131) >>> 0);
          fxSpawn(px, py, ((h % 7) - 3) * 0.045, -0.05 - (h % 4) * 0.015, 12 + (h % 9), 1, 0.008, FX_DUST_COLS[h % 3]);
        }
      }
      // 沙尘扬起（沙虫潜行/重物落地的粒子）
      const s = e.seed;
      for (let k = 0; k < 4; k++) {
        const dx = (((s >> (k * 3)) & 7) - 3) * 0.5;
        const dy = -t * (1.5 + ((s >> k) & 1));
        wc.fillStyle = `rgba(222,203,141,${Math.max(0, 0.7 - t * 0.7)})`;
        wc.fillRect(Math.round(px + dx * t * 3), Math.round(py + dy), 1, 1);
      }
      break;
    }
    case 'spawn': {
      wc.fillStyle = `rgba(100,201,93,${1 - t})`;
      wc.fillRect(px, py - t * 6, 2, 2);
      break;
    }
    case 'bolt': {
      const a = 1 - t;
      // jagged bolt from the sky
      let bx = px + (e.seed % 7) - 3;
      const top = py - 56;
      wc.strokeStyle = `rgba(255,243,196,${a})`;
      wc.lineWidth = 2;
      wc.beginPath();
      wc.moveTo(bx, top);
      let cy = top;
      while (cy < py - 4) {
        cy += 7;
        bx += ((e.seed + cy) % 9) - 4;
        wc.lineTo(bx, cy);
      }
      wc.lineTo(px, py);
      wc.stroke();
      wc.fillStyle = `rgba(255,217,61,${a})`;
      wc.fillRect(px - 2, py - 2, 5, 5);
      break;
    }
    case 'tornado':
      drawTornado(wc, e, engine.frameCount);
      break;
    case 'acid': {
      // 酸雨云：半透明暗绿云盖 + 持续下落的绿色雨丝（哈希门控稀疏采样）
      const R = e.r * 2;
      const t = e.age / e.ttl;
      const fade = t > 0.8 ? Math.max(0, 1 - (t - 0.8) / 0.2) : 1; // 尾段渐散
      const fc = engine.frameCount;
      wc.globalAlpha = 0.22 * fade;
      wc.fillStyle = '#3f6b2f';
      wc.beginPath();
      wc.arc(px, py, R, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = 0.14 * fade;
      wc.fillStyle = '#64c95d';
      wc.beginPath();
      wc.arc(px, py - R * 0.25, R * 0.75, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = 1;
      // 雨丝：24 条按 seed 错相下落的 1x2 竖线（6px 下落带回绕）
      const n = 24;
      for (let k = 0; k < n; k++) {
        const h = ((e.seed * 2654435761 + k * 97) >>> 0) % 997;
        const ang = (h / 997) * Math.PI * 2;
        const rr = Math.sqrt(h % 100) / 10 * R * 0.92;
        const dx = px + Math.cos(ang) * rr;
        const dy = py + Math.sin(ang) * rr;
        const speed = 0.6 + ((h >> 4) % 5) * 0.15;
        const fall = Math.floor(((h >> 7) + fc * speed) % 6);
        wc.fillStyle = (h & 1) ? `rgba(140,220,90,${0.85 * fade})` : `rgba(100,201,93,${0.7 * fade})`;
        wc.fillRect(Math.round(dx), Math.round(dy - 3 + fall), 1, 2);
      }
      break;
    }
    case 'fireball': {
      // 法师火球：从施法者飞向目标（沿直线插值），尾迹渐隐
      const t = Math.min(1, e.age / e.ttl);
      const fx = (e.x0 ?? e.x) + (e.x - (e.x0 ?? e.x)) * t;
      const fy = (e.y0 ?? e.y) + (e.y - (e.y0 ?? e.y)) * t;
      const px = fx * 2;
      const py = fy * 2;
      // 尾迹（最近 4 个相位点的暗橙渐隐）
      for (let k = 1; k <= 4; k++) {
        const tt = Math.max(0, t - k * 0.06);
        const txp = ((e.x0 ?? e.x) + (e.x - (e.x0 ?? e.x)) * tt) * 2;
        const typ = ((e.y0 ?? e.y) + (e.y - (e.y0 ?? e.y)) * tt) * 2;
        wc.fillStyle = k % 2 ? `rgba(255,155,45,${0.55 - k * 0.12})` : `rgba(255,217,61,${0.5 - k * 0.1})`;
        wc.fillRect(Math.round(txp), Math.round(typ), 2, 2);
      }
      // 球体：外橙内黄 + 白心（2x2 像素火球）
      wc.fillStyle = '#ff9b2d';
      wc.fillRect(Math.round(px) - 1, Math.round(py) - 1, 3, 3);
      wc.fillStyle = '#ffd93d';
      wc.fillRect(Math.round(px) - 1, Math.round(py) - 1, 2, 2);
      wc.fillStyle = '#fff3c4';
      wc.fillRect(Math.round(px), Math.round(py), 1, 1);
      break;
    }
    case 'bullet': {
      // 步枪曳光弹：高速直线弹道（暖黄曳光尾 + 白亮弹头）
      const bt = Math.min(1, e.age / e.ttl);
      const bsx = e.x0 ?? e.x;
      const bsy = e.y0 ?? e.y;
      const bfx = bsx + (e.x - bsx) * bt;
      const bfy = bsy + (e.y - bsy) * bt;
      const bdx = e.x - bsx;
      const bdy = e.y - bsy;
      const blen = Math.hypot(bdx, bdy) || 1;
      const bux = bdx / blen;
      const buy = bdy / blen;
      const bpx = Math.round(bfx * 2);
      const bpy = Math.round(bfy * 2);
      // 曳光尾（两段渐隐）
      wc.fillStyle = 'rgba(255,205,80,0.75)';
      wc.fillRect(bpx - Math.round(bux * 2), bpy - Math.round(buy * 2), 2, 1);
      wc.fillStyle = 'rgba(255,160,50,0.45)';
      wc.fillRect(bpx - Math.round(bux * 4), bpy - Math.round(buy * 4), 2, 1);
      // 弹头（白亮）
      wc.fillStyle = '#fff3c4';
      wc.fillRect(bpx, bpy, 1, 1);
      break;
    }
    case 'shell': {
      // 炮弹：抛物线弹道（升弧-降弧），深灰弹体 + 尾烟
      const st = Math.min(1, e.age / e.ttl);
      const ssx = e.x0 ?? e.x;
      const ssy = e.y0 ?? e.y;
      const sfx = ssx + (e.x - ssx) * st;
      const sfy = ssy + (e.y - ssy) * st;
      const sdist = Math.hypot(e.x - ssx, e.y - ssy);
      const sarc = Math.sin(st * Math.PI) * Math.min(14, sdist * 0.35 + 3);
      const spx = Math.round(sfx * 2);
      const spy = Math.round((sfy - sarc) * 2);
      // 尾烟（弹道后方灰烟）
      const st2 = Math.max(0, st - 0.08);
      const sfx2 = ssx + (e.x - ssx) * st2;
      const sfy2 = ssy + (e.y - ssy) * st2;
      const sarc2 = Math.sin(st2 * Math.PI) * Math.min(14, sdist * 0.35 + 3);
      wc.fillStyle = 'rgba(120,116,110,0.5)';
      wc.fillRect(Math.round(sfx2 * 2), Math.round((sfy2 - sarc2) * 2), 2, 2);
      // 弹体（深灰 2x2 + 装药色弹头 —— v3 每种弹头有专属视觉签名）
      wc.fillStyle = '#575757';
      wc.fillRect(spx - 1, spy - 1, 2, 2);
      wc.fillStyle = e.col ?? '#14100c';
      wc.fillRect(spx, spy, 1, 1);
      break;
    }
    case 'missile': {
      // 导弹：弧线巡航（先爬升后俯冲），白弹体 + 尾焰 + 烟迹（核弹头带红点）
      const mt = Math.min(1, e.age / e.ttl);
      const msx = e.x0 ?? e.x;
      const msy = e.y0 ?? e.y;
      const mfx = msx + (e.x - msx) * mt;
      const mfy = msy + (e.y - msy) * mt;
      const mdist = Math.hypot(e.x - msx, e.y - msy);
      const marc = Math.sin(mt * Math.PI) * Math.min(20, mdist * 0.45 + 4) * (e.nuke ? 1.3 : 1);
      const mpx = Math.round(mfx * 2);
      const mpy = Math.round((mfy - marc) * 2);
      // 烟迹（尾向后 3 粒渐隐）
      for (let k = 1; k <= 3; k++) {
        const tk = Math.max(0, mt - k * 0.05);
        const cx = msx + (e.x - msx) * tk;
        const cy = msy + (e.y - msy) * tk;
        const ca = Math.sin(tk * Math.PI) * Math.min(20, mdist * 0.45 + 4) * (e.nuke ? 1.3 : 1);
        wc.fillStyle = `rgba(150,146,140,${0.6 - k * 0.16})`;
        wc.fillRect(Math.round(cx * 2), Math.round((cy - ca) * 2), 2, 2);
      }
      // 尾焰（橙黄闪动）
      const mfc = engine.frameCount;
      wc.fillStyle = (mfc >> 2) & 1 ? '#ff9b2d' : '#ffd93d';
      wc.fillRect(mpx - 2, mpy, 2, 2);
      // 弹体（白）+ 核弹头红点
      wc.fillStyle = '#f2ead8';
      wc.fillRect(mpx, mpy, 2, 1);
      if (e.nuke) {
        wc.fillStyle = '#cf3f2e';
        wc.fillRect(mpx, mpy, 1, 1);
      }
      break;
    }
    case 'airstrike': {
      // 轰炸机：沿航线平飞（机身 + 双翼 + 螺旋桨闪烁 + 地面投影 + 尾迹）
      const at = Math.min(1, e.age / e.ttl);
      const asx = e.x0 ?? e.x;
      const asy = e.y0 ?? e.y;
      const afx = asx + (e.x - asx) * at;
      const afy = asy + (e.y - asy) * at + Math.sin(at * Math.PI * 2) * 1.2; // 轻微颠簸
      const apx = Math.round(afx * 2);
      const apy = Math.round(afy * 2);
      const adx = e.x - asx;
      const ady = e.y - asy;
      const aux = adx / (Math.hypot(adx, ady) || 1);
      const afc = engine.frameCount;
      // 地面投影（高空机影）
      wc.fillStyle = 'rgba(0,0,0,0.22)';
      wc.fillRect(apx - 3, Math.round(afy * 2) + 6, 7, 1);
      // 机身（暗绿灰 7x2）
      wc.fillStyle = '#5a6b4a';
      wc.fillRect(apx - 3, apy - 1, 7, 2);
      // 双翼（上下浅色条）
      wc.fillStyle = '#d9d4c5';
      wc.fillRect(apx - 2, apy - 2, 5, 1);
      wc.fillRect(apx - 2, apy + 1, 5, 1);
      // 机头方向标 + 螺旋桨闪烁
      wc.fillStyle = (afc >> 2) & 1 ? '#f2ead8' : '#9a9483';
      wc.fillRect(apx + Math.round(aux * 4), apy, 1, 1);
      // 尾迹
      wc.fillStyle = 'rgba(200,196,186,0.35)';
      wc.fillRect(apx - Math.round(aux * 8) - 2, apy, 3, 1);
      break;
    }
    case 'laser': {
      // 激光炮台：瞬时相干光束（青白主线 + 外晕 + 命中点爆闪）
      const lt2 = e.age / e.ttl;
      const lsx = (e.x0 ?? e.x) * 2;
      const lsy = (e.y0 ?? e.y) * 2;
      const flick = ((engine.frameCount >> 1) & 1) ? 1 : 0.7; // 高频闪烁
      // 外晕（青色宽线）
      wc.strokeStyle = `rgba(90,220,255,${0.35 * flick * (1 - lt2 * 0.4)})`;
      wc.lineWidth = 4;
      wc.beginPath();
      wc.moveTo(lsx, lsy);
      wc.lineTo(px, py);
      wc.stroke();
      // 主线（白亮 2px）
      wc.strokeStyle = `rgba(240,252,255,${0.95 * flick})`;
      wc.lineWidth = 2;
      wc.beginPath();
      wc.moveTo(lsx, lsy);
      wc.lineTo(px, py);
      wc.stroke();
      // 命中点爆闪（白核 + 青晕）
      wc.fillStyle = `rgba(240,252,255,${flick})`;
      wc.fillRect(px - 2, py - 2, 4, 4);
      wc.fillStyle = `rgba(90,220,255,${0.5 * flick})`;
      wc.fillRect(px - 3, py - 3, 6, 6);
      break;
    }
    case 'drone': {
      // 无人机蜂群：5 架小型攻击无人机沿航线散布飞行（机身 + 红色传感器 + 旋翼闪烁 + 投影）
      const dt = Math.min(1, e.age / e.ttl);
      const dsx = (e.x0 ?? e.x) * 2;
      const dsy = (e.y0 ?? e.y) * 2;
      const dfc = engine.frameCount;
      for (let k = 0; k < 5; k++) {
        // 每架错相推进（seed 派生相位 + 前后错开）
        const phase = ((e.seed + k * 37) % 100) / 100;
        const kt = Math.max(0, Math.min(1, dt - k * 0.045 - phase * 0.05));
        const kx = dsx + (px - dsx) * kt;
        const ky = dsy + (py - dsy) * kt;
        // 蜂群横向散布（正弦游走）
        const wob = Math.sin((e.age + k * 11) * 0.35) * 4;
        const fxp = Math.round(kx + wob);
        const fyp = Math.round(ky - 8 + Math.sin((e.age + k * 7) * 0.28) * 2); // 低空悬停高度
        // 地面投影（游荡黑影）
        wc.fillStyle = 'rgba(0,0,0,0.2)';
        wc.fillRect(fxp - 1, Math.round(ky) + 2, 3, 1);
        // 机身（深灰 3x1）
        wc.fillStyle = '#3a3f42';
        wc.fillRect(fxp - 1, fyp, 3, 1);
        // 装药色传感器眼（v3）
        wc.fillStyle = e.col ?? '#ff4d4d';
        wc.fillRect(fxp + 1, fyp, 1, 1);
        // 双旋翼闪烁（上下白色交替）
        wc.fillStyle = (dfc + k * 3) % 6 < 3 ? 'rgba(220,235,245,0.8)' : 'rgba(160,175,185,0.5)';
        wc.fillRect(fxp - 2, fyp - 1, 1, 1);
        wc.fillRect(fxp + 2, fyp - 1, 1, 1);
      }
      break;
    }
    case 'orbital': {
      // 轨道天罚：落点预警红圈 + 天顶坠落的钨棒（白色长光柱 + 摩擦红光 + 加速坠落）
      const ot = e.age / e.ttl;
      const ofc = engine.frameCount;
      // —— 落点预警圈（前 60% 时间：脉动红环 + 十字准星）——
      if (ot < 0.6) {
        const pulse = 0.5 + Math.sin(ofc * 0.4) * 0.5;
        wc.strokeStyle = `rgba(255,60,40,${0.3 + pulse * 0.5})`;
        wc.lineWidth = 1;
        wc.beginPath();
        wc.arc(px, py, 8 + pulse * 3, 0, Math.PI * 2);
        wc.stroke();
        wc.fillStyle = `rgba(255,60,40,${0.5 + pulse * 0.3})`;
        wc.fillRect(px - 4, py, 2, 1);
        wc.fillRect(px + 3, py, 2, 1);
        wc.fillRect(px, py - 4, 1, 2);
        wc.fillRect(px, py + 3, 1, 2);
      }
      // —— 钨棒：t² 加速坠落（从天顶 88px 高度砸向落点）——
      const dropT = Math.min(1, Math.pow(ot, 1.8)); // 加速插值
      const rodTop = py - 88 * (1 - dropT) - 14;
      const rodBot = py - 88 * (1 - dropT);
      if (rodBot > py - 90 && rodBot <= py) {
        // 尾迹光柱（白青渐隐）
        const grad = wc.createLinearGradient(px, rodTop - 10, px, rodBot);
        grad.addColorStop(0, 'rgba(120,230,255,0)');
        grad.addColorStop(1, 'rgba(220,250,255,0.9)');
        wc.fillStyle = grad;
        wc.fillRect(px - 1, rodTop - 10, 2, rodBot - rodTop + 10);
        // 棒体（白亮 2x6）
        wc.fillStyle = '#f0fcff';
        wc.fillRect(px - 1, rodBot - 6, 2, 6);
        // 摩擦红光（棒头）
        wc.fillStyle = 'rgba(255,120,60,0.7)';
        wc.fillRect(px - 1, rodBot - 2, 2, 2);
      }
      break;
    }
    case 'mech': {
      // 机甲突击：大型双足机甲地面推进（机身 + 金色驾驶舱 + 交替双腿 + 机炮闪光 + 阴影）
      const mt2 = Math.min(1, e.age / e.ttl);
      const msx = (e.x0 ?? e.x) * 2;
      const msy = (e.y0 ?? e.y) * 2;
      const mxp = Math.round(msx + (px - msx) * mt2);
      const myp = Math.round(msy + (py - msy) * mt2);
      const mfc = engine.frameCount;
      const mdir = Math.atan2(py - msy, px - msx);
      const mdx = Math.cos(mdir);
      // 地面阴影
      wc.fillStyle = 'rgba(0,0,0,0.25)';
      wc.fillRect(mxp - 5, myp + 3, 11, 2);
      // 双腿交替步态（两帧交换前后）
      const stride = (mfc >> 3) & 1;
      wc.fillStyle = '#2e3236';
      wc.fillRect(mxp - 3 + (stride ? 1 : -1), myp, 2, 4); // 左腿
      wc.fillRect(mxp + 1 - (stride ? 1 : -1), myp, 2, 4); // 右腿
      // 机身（深灰装甲块 9x5 + 肩部斜面）
      wc.fillStyle = '#3a3f42';
      wc.fillRect(mxp - 4, myp - 7, 9, 5);
      wc.fillStyle = '#4a5054';
      wc.fillRect(mxp - 3, myp - 8, 7, 1);
      // 金色驾驶舱（传感器）
      wc.fillStyle = '#e8c14a';
      wc.fillRect(mxp + Math.round(mdx * 3), myp - 6, 2, 2);
      // 机炮（前向炮管 + 周期枪口闪光）
      wc.fillStyle = '#24282b';
      wc.fillRect(mxp + Math.round(mdx * 5), myp - 4, Math.round(mdx * 4) || 2, 1);
      if (mfc % 12 < 3) {
        wc.fillStyle = '#ffd93d';
        wc.fillRect(mxp + Math.round(mdx * 8), myp - 5, 2, 2);
      }
      // 排热口（背部橙色微光）
      wc.fillStyle = mfc % 10 < 5 ? 'rgba(255,120,50,0.6)' : 'rgba(200,90,40,0.35)';
      wc.fillRect(mxp - 4, myp - 5, 1, 2);
      break;
    }
    case 'plasma': {
      // 等离子炮：慢速电浆光球（白心青绿晕 + 电弧尾迹 + 电离闪烁）
      const pt2 = e.age / e.ttl;
      const psx = (e.x0 ?? e.x) * 2;
      const psy = (e.y0 ?? e.y) * 2;
      const pfx = psx + (px - psx) * pt2;
      const pfy = psy + (py - psy) * pt2;
      const pfc = engine.frameCount;
      // 电离光晕（径向脉动）
      const glow = 5 + Math.sin(pfc * 0.5) * 1.5;
      const pgrad = wc.createRadialGradient(pfx, pfy, 1, pfx, pfy, glow);
      pgrad.addColorStop(0, 'rgba(120,255,210,0.85)');
      pgrad.addColorStop(0.6, 'rgba(60,220,180,0.35)');
      pgrad.addColorStop(1, 'rgba(40,180,150,0)');
      wc.fillStyle = pgrad;
      wc.beginPath();
      wc.arc(pfx, pfy, glow, 0, Math.PI * 2);
      wc.fill();
      // 球体（白心 + 青绿核）
      wc.fillStyle = '#eafff7';
      wc.fillRect(pfx - 1, pfy - 1, 3, 3);
      wc.fillStyle = '#6ff5cf';
      wc.fillRect(pfx, pfy, 1, 1);
      // 电弧尾迹（3 段随机锯齿）
      for (let k = 1; k <= 3; k++) {
        const tk = Math.max(0, pt2 - k * 0.06);
        const txp = psx + (px - psx) * tk;
        const typ = psy + (py - psy) * tk;
        const jitter = ((e.seed * 2654435761 + k * 997 + pfc * 31) >>> 0) % 5 - 2;
        wc.strokeStyle = `rgba(140,255,220,${0.55 - k * 0.13})`;
        wc.lineWidth = 1;
        wc.beginPath();
        wc.moveTo(txp, typ);
        wc.lineTo(txp + jitter, typ + jitter - 1);
        wc.lineTo(txp + jitter * 2 - 2, typ - 2);
        wc.stroke();
      }
      break;
    }
    case 'antimatter': {
      // 反物质弹：白青弹体 + 前端紫色湮灭辉光 + 螺旋粒子尾
      const at2 = Math.min(1, e.age / e.ttl);
      const asx = (e.x0 ?? e.x) * 2;
      const asy = (e.y0 ?? e.y) * 2;
      const afx = asx + (px - asx) * at2;
      const afy = asy + (py - asy) * at2;
      const afc = engine.frameCount;
      // 螺旋粒子尾（4 粒绕弹道旋转）
      for (let k = 0; k < 4; k++) {
        const tk = Math.max(0, at2 - 0.05 - k * 0.04);
        const txp = asx + (px - asx) * tk;
        const typ = asy + (py - asy) * tk;
        const ang = (e.age + k * 9) * 0.5;
        const rr = 2.5;
        wc.fillStyle = k % 2 ? 'rgba(216,160,255,0.8)' : 'rgba(240,250,255,0.7)';
        wc.fillRect(Math.round(txp + Math.cos(ang) * rr), Math.round(typ + Math.sin(ang) * rr), 1, 1);
      }
      // 前端湮灭辉光（紫色脉动）
      const aglow = 3 + Math.sin(afc * 0.7) * 1.2;
      wc.fillStyle = 'rgba(190,120,255,0.45)';
      wc.beginPath();
      wc.arc(afx, afy, aglow + 2, 0, Math.PI * 2);
      wc.fill();
      // 弹体（白青 2x3）
      wc.fillStyle = '#eafcff';
      wc.fillRect(afx - 1, afy - 1, 2, 3);
      wc.fillStyle = '#9feaff';
      wc.fillRect(afx, afy, 1, 1);
      break;
    }
    case 'volcano': {
      // 火山喷发柱：山体上方周期性涌出的岩浆喷泉 + 火山灰烟柱 + 火星四溅
      const fc = engine.frameCount;
      const active = e.age < e.ttl - 10;
      // 喷发柱（黄心橙柱，随帧脉动高度）
      if (active) {
        const pulse = 6 + ((fc >> 2) % 4) * 3;
        wc.fillStyle = '#cf3f2e';
        wc.fillRect(px - 2, py - pulse - 6, 4, pulse);
        wc.fillStyle = '#ff9b2d';
        wc.fillRect(px - 1, py - pulse - 4, 2, pulse - 1);
        wc.fillStyle = '#ffd93d';
        wc.fillRect(px - 1, py - pulse - 7 + ((fc >> 3) % 2), 2, 4);
        // 火星四溅（哈希门控 6 点放射）
        for (let k = 0; k < 6; k++) {
          const h = ((e.seed * 2654435761 + k * 997 + fc * 13) >>> 0) % 360;
          const ang = (h / 360) * Math.PI * 2;
          const rr = 3 + ((h >> 5) % 9);
          wc.fillStyle = (h & 1) ? '#ffd93d' : '#ff9b2d';
          wc.fillRect(Math.round(px + Math.cos(ang) * rr), Math.round(py - 6 + Math.sin(ang) * rr * 0.7 - (fc % 7) * 0.5), 1, 1);
        }
      }
      // 火山灰烟柱（暗灰渐大渐隐，持续到效果末期）
      const smokeT = e.age / e.ttl;
      const rise = smokeT * 26;
      wc.fillStyle = `rgba(60,58,54,${Math.max(0.15, 0.55 - smokeT * 0.4)})`;
      wc.beginPath();
      wc.arc(px, py - 10 - rise, 4 + smokeT * 12, 0, Math.PI * 2);
      wc.fill();
      wc.fillStyle = `rgba(90,88,84,${Math.max(0.1, 0.4 - smokeT * 0.3)})`;
      wc.beginPath();
      wc.arc(px - 2, py - 6 - rise * 0.7, 3 + smokeT * 9, 0, Math.PI * 2);
      wc.fill();
      // 底部岩浆辉光
      wc.fillStyle = `rgba(255,155,45,${active ? 0.4 : 0.15})`;
      wc.beginPath();
      wc.arc(px, py, 6, 0, Math.PI * 2);
      wc.fill();
      break;
    }
    case 'tsunami': {
      // 海啸：从震中向外扩张的巨浪环（白沫前沿 + 深水色浪体 + 飞沫点）
      const t = e.age / e.ttl;
      // 波前半径随时间扩张（e.r = 最大浪级）
      const waveR = 2 + t * e.r * 2;
      const thickness = 3 + (1 - t) * 4;
      wc.strokeStyle = `rgba(247,249,251,${Math.max(0.2, 0.95 - t * 0.75)})`;
      wc.lineWidth = thickness;
      wc.beginPath();
      wc.arc(px, py, waveR, 0, Math.PI * 2);
      wc.stroke();
      // 深水浪体（第二道环）
      wc.strokeStyle = `rgba(43,111,174,${Math.max(0.15, 0.7 - t * 0.6)})`;
      wc.lineWidth = thickness + 2;
      wc.beginPath();
      wc.arc(px, py, Math.max(1, waveR - thickness), 0, Math.PI * 2);
      wc.stroke();
      // 白色飞沫（哈希门控 10 点沿波前散布）
      const fc = engine.frameCount;
      for (let k = 0; k < 10; k++) {
        const h = ((e.seed * 2654435761 + k * 769 + fc * 17) >>> 0) % 997;
        const ang = (h / 997) * Math.PI * 2;
        const rr = waveR + ((h % 5) - 2);
        wc.fillStyle = `rgba(247,249,251,${0.9 - t * 0.6})`;
        wc.fillRect(Math.round(px + Math.cos(ang) * rr), Math.round(py + Math.sin(ang) * rr - ((h >> 4) % 3)), 1, 1);
      }
      break;
    }
    case 'blizzard': {
      // 暴风雪云：翻滚的灰白云团 + 密集飘雪
      const BR = e.r * 2;
      const t = e.age / e.ttl;
      const fade = t > 0.85 ? Math.max(0, 1 - (t - 0.85) / 0.15) : 1;
      const fc = engine.frameCount;
      wc.globalAlpha = 0.3 * fade;
      wc.fillStyle = '#c9d6e2';
      wc.beginPath();
      wc.arc(px, py, BR, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = 0.22 * fade;
      wc.fillStyle = '#f7f9fb';
      wc.beginPath();
      wc.arc(px + ((fc >> 4) % 2 ? 2 : -2), py - BR * 0.2, BR * 0.7, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = 1;
      // 密集飘雪（28 条哈希门控下落雪点，带横向风偏）
      for (let k = 0; k < 28; k++) {
        const h = ((e.seed * 2654435761 + k * 97) >>> 0) % 997;
        const ang = (h / 997) * Math.PI * 2;
        const rr = Math.sqrt(h % 100) / 10 * BR * 0.92;
        const dx = px + Math.cos(ang) * rr + ((fc >> 3) % 2 ? 1 : 0);
        const dy = py + Math.sin(ang) * rr;
        const fall = Math.floor(((h >> 7) + fc * 0.7) % 8);
        wc.fillStyle = (h & 1) ? `rgba(247,249,251,${0.95 * fade})` : `rgba(201,214,226,${0.8 * fade})`;
        wc.fillRect(Math.round(dx), Math.round(dy - 4 + fall), 1, 1);
      }
      break;
    }
    case 'locust': {
      // 蝗群：密集的黄褐色虫群（双层虫云 + 虫点乱舞）
      const LR = e.r * 2 * 0.8;
      const t = e.age / e.ttl;
      const fade = t > 0.85 ? Math.max(0, 1 - (t - 0.85) / 0.15) : 1;
      const fc = engine.frameCount;
      wc.globalAlpha = 0.28 * fade;
      wc.fillStyle = '#a8862a';
      wc.beginPath();
      wc.arc(px, py, LR, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = 1;
      // 虫点乱舞（32 只：黄褐双色，高频抖动）
      for (let k = 0; k < 32; k++) {
        const h = ((e.seed * 2654435761 + k * 131) >>> 0) % 997;
        const ang = (h / 997) * Math.PI * 2;
        const rr = Math.sqrt(h % 100) / 10 * LR * 0.9;
        const jitter = ((h + fc * (1 + (h % 3))) % 7) - 3;
        const dx = px + Math.cos(ang) * rr + (jitter % 3);
        const dy = py + Math.sin(ang) * rr + ((jitter >> 1) % 3);
        wc.fillStyle = (h & 1) ? `rgba(201,160,42,${0.9 * fade})` : `rgba(138,111,32,${0.85 * fade})`;
        wc.fillRect(Math.round(dx), Math.round(dy), 1, 1);
      }
      break;
    }
    case 'drought': {
      // 干旱：灼热旱魃穹顶（橙金热雾 + 热浪扭曲条纹上升）
      const DR = e.r * 2;
      const t = e.age / e.ttl;
      const fade = t > 0.8 ? Math.max(0, 1 - (t - 0.8) / 0.2) : 1;
      const fc = engine.frameCount;
      wc.globalAlpha = 0.16 * fade;
      wc.fillStyle = '#ff9b2d';
      wc.beginPath();
      wc.arc(px, py - DR * 0.15, DR, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = 0.12 * fade;
      wc.fillStyle = '#ffd93d';
      wc.beginPath();
      wc.arc(px, py - DR * 0.25, DR * 0.6, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = 1;
      // 热浪扭曲条纹（水平细线随帧错位上升）
      for (let k = 0; k < 5; k++) {
        const yy = py - DR + ((fc * 0.4 + k * (DR * 2 / 5)) % (DR * 2));
        const off = (((e.seed * 2654435761 + k * 997) >>> 0) % 5 + fc) % 5 - 2;
        wc.fillStyle = `rgba(255,217,61,${0.28 * fade})`;
        wc.fillRect(Math.round(px - DR * 0.8 + off), Math.round(yy), Math.round(DR * 1.6), 1);
      }
      break;
    }
    case 'mushroom': {
      const grow = Math.min(1, t * 2.2);
      const stemH = 10 + t * 8;
      wc.fillStyle = '#8a8073';
      wc.fillRect(px - 2, py - stemH, 4, stemH);
      wc.fillStyle = t < 0.4 ? '#ff9b2d' : '#b1a08c';
      wc.beginPath();
      wc.arc(px, py - stemH, 5 + grow * 9, 0, Math.PI * 2);
      wc.fill();
      wc.fillStyle = t < 0.4 ? '#ffd93d' : '#cbb99f';
      wc.beginPath();
      wc.arc(px, py - stemH + 2, 3 + grow * 6, 0, Math.PI * 2);
      wc.fill();
      break;
    }
    case 'arrow': {
      // 弓手箭矢：从施放者飞向目标（细长深色箭体 + 白羽尾）
      const t = Math.min(1, e.age / e.ttl);
      const fx = (e.x0 ?? e.x) + (e.x - (e.x0 ?? e.x)) * t;
      const fy = (e.y0 ?? e.y) + (e.y - (e.y0 ?? e.y)) * t;
      const px2 = Math.round(fx * 2);
      const py2 = Math.round(fy * 2);
      const dx = e.x - (e.x0 ?? e.x);
      const dy = e.y - (e.y0 ?? e.y);
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len;
      const uy = dy / len;
      // 箭体（2px 深木色）沿飞行方向
      wc.fillStyle = '#8a5a2c';
      wc.fillRect(px2 - Math.round(ux), py2 - Math.round(uy), 2, 1);
      wc.fillRect(px2, py2, 2, 1);
      // 箭头（钢白）
      wc.fillStyle = '#e8e8e8';
      wc.fillRect(px2 + Math.round(ux), py2 + Math.round(uy), 1, 1);
      // 尾羽（白）
      wc.fillStyle = 'rgba(240,240,240,0.9)';
      wc.fillRect(px2 - Math.round(ux * 2) - 1, py2 - Math.round(uy * 2), 1, 1);
      break;
    }
    case 'coin': {
      // 金币（商人贸易入账）：上浮渐隐的金色小圆
      const a = 1 - t;
      wc.fillStyle = `rgba(255,217,61,${a})`;
      wc.fillRect(px - 1, py - Math.round(t * 5), 2, 2);
      wc.fillStyle = `rgba(201,160,42,${a})`;
      wc.fillRect(px, py - Math.round(t * 5), 1, 1);
      break;
    }
    case 'water': {
      // 灭火水花（国民消防）：蓝色水滴四溅 + 上升水雾
      const a = 1 - t;
      const seed = e.seed || 0;
      for (let k = 0; k < 5; k++) {
        const ang = (seed * 0.7 + k * 1.256) % 6.283;
        const dist = t * 4 + 0.5;
        const dx = Math.round(Math.cos(ang) * dist);
        const dy = Math.round(Math.sin(ang) * dist * 0.6 - t * 2);
        wc.fillStyle = k % 2 ? `rgba(96,190,255,${a})` : `rgba(56,140,235,${a})`;
        wc.fillRect(px + dx, py + dy, 1, 2 - Math.round(t));
      }
      // 中心水柱闪光
      if (t < 0.5) {
        wc.fillStyle = `rgba(180,225,255,${1 - t * 2})`;
        wc.fillRect(px - 1, py - 2 - Math.round(t * 3), 2, 3);
      }
      break;
    }
    case 'frost': {
      // 封冻闪晶（Task 102）：湖泽结冰瞬间的冰晶星芒——青白四芒外扩 + 斜位细闪，读作「水面凝霜」
      const a = 1 - t;
      const seed = e.seed || 0;
      const ext = 0.8 + t * 1.8;
      wc.fillStyle = `rgba(223,242,255,${0.9 * a})`;
      wc.fillRect(px - 0.5, py - 0.5, 1, 1); // 晶核
      wc.fillRect(px - 0.5, py - 0.5 - ext, 1, 1); // 四向主芒（随 t 外扩）
      wc.fillRect(px - 0.5, py - 0.5 + ext, 1, 1);
      wc.fillRect(px - 0.5 - ext, py - 0.5, 1, 1);
      wc.fillRect(px - 0.5 + ext, py - 0.5, 1, 1);
      // 斜位短芒（seed 奇偶决定对角方向，错开整齐感）+ 两粒飘闪
      wc.fillStyle = `rgba(168,216,240,${0.65 * a})`;
      const d = ext * 0.62;
      if (seed & 1) {
        wc.fillRect(px - 0.5 + d, py - 0.5 + d, 1, 1);
        wc.fillRect(px - 0.5 - d, py - 0.5 - d, 1, 1);
      } else {
        wc.fillRect(px - 0.5 + d, py - 0.5 - d, 1, 1);
        wc.fillRect(px - 0.5 - d, py - 0.5 + d, 1, 1);
      }
      wc.fillStyle = `rgba(240,250,255,${0.5 * a})`;
      wc.fillRect(px + ((seed % 3) - 1), py - 0.5 - ext * 1.5, 1, 1);
      wc.fillRect(px - ((seed % 3) - 1), py - 0.5 + ext * 1.5, 1, 1);
      break;
    }
    case 'hammer': {
      // 维修火花（建筑师修复）：金橙十字敲击星
      const a = 1 - t;
      const flick = (engine.frameCount >> 2) & 1;
      wc.fillStyle = `rgba(255,187,61,${a})`;
      const cx = px + (flick ? 1 : -1);
      const cy = py - 2 + (flick ? 0 : 1);
      wc.fillRect(cx - 2, cy, 5, 1);
      wc.fillRect(cx, cy - 2, 1, 5);
      wc.fillStyle = `rgba(255,238,170,${a})`;
      wc.fillRect(cx, cy, 1, 1);
      break;
    }
    case 'rainstorm': {
      // 唤雨云：蓝灰云盖 + 落雨丝（与酸雨对称的治愈蓝）
      const R = e.r * 2;
      const fade = t > 0.85 ? Math.max(0, 1 - (t - 0.85) / 0.15) : 1;
      const fc = engine.frameCount;
      wc.globalAlpha = 0.24 * fade;
      wc.fillStyle = '#4a6a8a';
      wc.beginPath();
      wc.arc(px, py, R, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = 0.16 * fade;
      wc.fillStyle = '#9cc4e8';
      wc.beginPath();
      wc.arc(px, py - R * 0.22, R * 0.72, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = 1;
      const n = 26;
      for (let k = 0; k < n; k++) {
        const h = ((e.seed * 2654435761 + k * 89) >>> 0) % 991;
        const ang = (h / 991) * Math.PI * 2;
        const rr = Math.sqrt(h % 100) / 10 * R * 0.9;
        const dx = px + Math.cos(ang) * rr;
        const dy = py + Math.sin(ang) * rr;
        const speed = 0.7 + ((h >> 4) % 4) * 0.2;
        const fall = Math.floor(((h >> 7) + fc * speed) % 7);
        wc.fillStyle = (h & 1) ? `rgba(130,180,235,${0.8 * fade})` : `rgba(96,150,220,${0.65 * fade})`;
        wc.fillRect(Math.round(dx), Math.round(dy - 4 + fall), 1, 2);
      }
      break;
    }
    case 'bless': {
      // 神恩祝福：金色升腾光点 + 十字辉光
      const a = 1 - t;
      const fc = engine.frameCount;
      for (let k = 0; k < 4; k++) {
        const h = ((e.seed + k * 131) >>> 0) % 97;
        const rise = t * 5 + ((h % 3));
        wc.fillStyle = k % 2 ? `rgba(255,217,61,${a})` : `rgba(255,240,170,${a})`;
        wc.fillRect(px + (k % 2 ? 1 : -1), py - rise, 1, 1);
      }
      if ((fc >> 3) & 1) {
        wc.fillStyle = `rgba(255,230,120,${a * 0.9})`;
        wc.fillRect(px - 2, py - 3, 5, 1);
        wc.fillRect(px, py - 5, 1, 5);
      }
      break;
    }
    case 'curse': {
      // 神罚诅咒：紫霾沉降滴 + 阴影圈
      const a = 1 - t;
      const fc = engine.frameCount;
      wc.fillStyle = `rgba(120,60,160,${a * 0.25})`;
      wc.beginPath();
      wc.arc(px, py, 3.2, 0, Math.PI * 2);
      wc.fill();
      for (let k = 0; k < 4; k++) {
        const h = ((e.seed + k * 97) >>> 0) % 83;
        const fall = t * 4 + (h % 3);
        wc.fillStyle = (h & 1) ? `rgba(160,90,210,${a})` : `rgba(110,50,170,${a})`;
        wc.fillRect(px + ((k % 3) - 1), py - 3 + fall, 1, 2);
      }
      if ((fc >> 3) & 1) {
        wc.fillStyle = `rgba(190,120,240,${a})`;
        wc.fillRect(px - 1, py - 4, 1, 1);
      }
      break;
    }
    case 'mutate': {
      // 基因突变：绿色双螺旋粒子环绕
      const a = 1 - t;
      const fc = engine.frameCount;
      for (let k = 0; k < 6; k++) {
        const ang = (k / 6) * Math.PI * 2 + t * 4;
        const rr = 2.4 * (1 - t * 0.4);
        const dx = Math.round(px + Math.cos(ang) * rr);
        const dy = Math.round(py + Math.sin(ang) * rr * 0.7 - t * 3);
        wc.fillStyle = k % 2 ? `rgba(111,214,111,${a})` : `rgba(52,150,60,${a})`;
        wc.fillRect(dx, dy, 1, 1);
      }
      wc.fillStyle = `rgba(220,255,200,${a})`;
      wc.fillRect(px, py - Math.round(t * 4), 1, 1);
      break;
    }
    case 'spark': {
      // 空间传送：青白四芒星闪
      const a = 1 - t;
      const s = Math.round(2 + (1 - t) * 2);
      wc.fillStyle = `rgba(120,230,230,${a})`;
      wc.fillRect(px - s, py, s * 2 + 1, 1);
      wc.fillRect(px, py - s, 1, s * 2 + 1);
      wc.fillStyle = `rgba(255,255,255,${a})`;
      wc.fillRect(px, py, 1, 1);
      break;
    }
    case 'wrath': {
      // 天罚风暴：压城怒云（暗紫黑 + 内部电光闪烁）
      const R = e.r * 2;
      const fc = engine.frameCount;
      wc.globalAlpha = 0.32;
      wc.fillStyle = '#241a2e';
      wc.beginPath();
      wc.arc(px, py, R, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = 0.22;
      wc.fillStyle = '#3a2a4e';
      wc.beginPath();
      wc.arc(px, py - R * 0.2, R * 0.7, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = 1;
      // 云内电光（帧级闪烁）
      if ((fc >> 2) % 3 === 0) {
        const h = ((e.seed + fc * 31) >>> 0) % 360;
        const ang = (h / 360) * Math.PI * 2;
        wc.strokeStyle = 'rgba(255,240,160,0.85)';
        wc.lineWidth = 1;
        wc.beginPath();
        wc.moveTo(px + Math.cos(ang) * R * 0.5, py - R * 0.3);
        wc.lineTo(px + Math.cos(ang) * R * 0.2, py);
        wc.lineTo(px + Math.cos(ang + 1) * R * 0.4, py + R * 0.2);
        wc.stroke();
      }
      break;
    }
    case 'holystorm': {
      // 圣光风暴：金色圣云（暖金双层云体 + 旋转光羽 + 落金辉 + 地面光柱光斑）
      const R = e.r * 2;
      const fade = t > 0.85 ? Math.max(0, 1 - (t - 0.85) / 0.15) : 1;
      const fc = engine.frameCount;
      // 双层云体（外层暖金 + 内层亮白金，呼吸明灭）
      const breathe = 0.24 + 0.06 * Math.sin(fc * 0.06);
      wc.globalAlpha = breathe * fade;
      wc.fillStyle = '#c9a02a';
      wc.beginPath();
      wc.arc(px, py, R, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = (breathe + 0.1) * fade;
      wc.fillStyle = '#f7e9b8';
      wc.beginPath();
      wc.arc(px, py - R * 0.18, R * 0.72, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = 1;
      // 旋转光羽（四道弧形光带，慢速公转 —— 圣云的庄严旋转感）
      for (let arm = 0; arm < 4; arm++) {
        const a0 = fc * 0.008 + (arm / 4) * Math.PI * 2;
        wc.strokeStyle = `rgba(255,233,138,${0.4 * fade})`;
        wc.lineWidth = 1.5;
        wc.beginPath();
        wc.arc(px, py, R * (0.55 + 0.08 * (arm & 1)), a0, a0 + 1.1);
        wc.stroke();
      }
      // 落金辉（确定性散布的金色光点，缓缓下坠 —— 圣光洒落）
      for (let k = 0; k < 14; k++) {
        const h = ((e.seed * 2654435761 + k * 197) >>> 0) % 991;
        const ang = (h / 991) * Math.PI * 2;
        const rr = Math.sqrt(h % 97) / 9.85 * R * 0.9;
        const fall = (fc * 0.4 + (h & 7)) % 12;
        wc.fillStyle = (h & 1) ? `rgba(255,217,61,${0.75 * fade})` : `rgba(255,243,196,${0.55 * fade})`;
        wc.fillRect(Math.round(px + Math.cos(ang) * rr), Math.round(py + Math.sin(ang) * rr * 0.7 + fall), 1, 1);
      }
      // 中心圣光柱（后程临近消散时收束为一线 —— 圣云归天的告别）
      if (t > 0.7) {
        wc.fillStyle = `rgba(255,247,194,${0.3 * fade})`;
        wc.fillRect(Math.round(px) - 1, Math.round(py - R), 2, Math.round(R * 1.2));
      }
      break;
    }
    case 'chrono': {
      // 时之凝滞：时间琥珀穹顶（青珀双层穹体 + 逆行钟摆弧 + 悬停不落的冻结光尘 + 中心时之柱）
      const R = e.r * 2;
      const fade = t > 0.85 ? Math.max(0, 1 - (t - 0.85) / 0.15) : 1;
      const fc = engine.frameCount;
      // 双层琥珀穹体（外层青珀 + 内层冰晶白，缓慢呼吸 —— 时间变得粘稠的视觉隐喻）
      const breathe = 0.2 + 0.05 * Math.sin(fc * 0.03);
      wc.globalAlpha = breathe * fade;
      wc.fillStyle = '#2e8f86';
      wc.beginPath();
      wc.arc(px, py, R, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = (breathe + 0.08) * fade;
      wc.fillStyle = '#bfeee8';
      wc.beginPath();
      wc.arc(px, py - R * 0.15, R * 0.68, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = 1;
      // 穹顶描边（细青线勾勒穹界 —— 玩家可读的领域边界）
      wc.strokeStyle = `rgba(94,214,197,${0.5 * fade})`;
      wc.lineWidth = 1;
      wc.beginPath();
      wc.arc(px, py, R, 0, Math.PI * 2);
      wc.stroke();
      // 逆行钟摆弧（三道反向缓旋的表盘刻度弧 —— 时钟倒转的凝滞感）
      for (let arm = 0; arm < 3; arm++) {
        const a0 = -fc * 0.006 + (arm / 3) * Math.PI * 2;
        wc.strokeStyle = `rgba(63,181,163,${0.45 * fade})`;
        wc.lineWidth = 1.5;
        wc.beginPath();
        wc.arc(px, py, R * (0.45 + 0.12 * (arm & 1)), a0, a0 + 0.9);
        wc.stroke();
      }
      // 悬停光尘（确定性散布的冻结光点 —— 不下落，只微幅颤动：被冻在时间里的尘埃）
      for (let k = 0; k < 12; k++) {
        const h = ((e.seed * 40503 + k * 331) >>> 0) % 997;
        const ang = (h / 997) * Math.PI * 2;
        const rr = Math.sqrt(h % 89) / 9.43 * R * 0.88;
        const quiver = Math.sin(fc * 0.05 + k) * 0.5;
        wc.fillStyle = (h & 1) ? `rgba(160,240,225,${0.8 * fade})` : `rgba(220,250,245,${0.6 * fade})`;
        wc.fillRect(Math.round(px + Math.cos(ang) * rr + quiver), Math.round(py + Math.sin(ang) * rr * 0.75), 1, 1);
      }
      // 中心时之柱（半透青立柱 —— 与圣光柱同构的领域图腾；消散前收束）
      if (t > 0.7) {
        wc.fillStyle = `rgba(127,222,205,${0.28 * fade})`;
        wc.fillRect(Math.round(px) - 1, Math.round(py - R), 2, Math.round(R * 1.2));
      }
      break;
    }
    case 'bloom': {
      // 生命绽放：春神穹顶（翠绿双层穹体 + 正向生长弧 + 袅袅上升的光尘花絮 + 中心生命之柱）
      const R = e.r * 2;
      const fade = t > 0.85 ? Math.max(0, 1 - (t - 0.85) / 0.15) : 1;
      const fc = engine.frameCount;
      // 双层春穹（外层深绿 + 内层嫩芽绿，缓慢呼吸 —— 大地脉动的生机隐喻）
      const breathe = 0.2 + 0.05 * Math.sin(fc * 0.03);
      wc.globalAlpha = breathe * fade;
      wc.fillStyle = '#2c5e24';
      wc.beginPath();
      wc.arc(px, py, R, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = (breathe + 0.08) * fade;
      wc.fillStyle = '#9ad06a';
      wc.beginPath();
      wc.arc(px, py - R * 0.15, R * 0.68, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = 1;
      // 穹顶描边（细金绿线勾勒穹界 —— 与琥珀穹顶同构的领域可读性）
      wc.strokeStyle = `rgba(154,208,106,${0.5 * fade})`;
      wc.lineWidth = 1;
      wc.beginPath();
      wc.arc(px, py, R, 0, Math.PI * 2);
      wc.stroke();
      // 正向生长弧（三道正向缓旋的藤蔓弧 —— 与时之凝滞的逆行钟摆相反：生命永远向前生长）
      for (let arm = 0; arm < 3; arm++) {
        const a0 = fc * 0.007 + (arm / 3) * Math.PI * 2;
        wc.strokeStyle = `rgba(122,190,80,${0.45 * fade})`;
        wc.lineWidth = 1.5;
        wc.beginPath();
        wc.arc(px, py, R * (0.45 + 0.12 * (arm & 1)), a0, a0 + 0.9);
        wc.stroke();
      }
      // 上升花絮（确定性散布的光点缓缓升起 —— 与圣光下坠/凝滞悬停相反：春意向上）
      for (let k = 0; k < 14; k++) {
        const h = ((e.seed * 2654435761 + k * 197) >>> 0) % 991;
        const ang = (h / 991) * Math.PI * 2;
        const rr = Math.sqrt(h % 97) / 9.85 * R * 0.9;
        const rise = 12 - ((fc * 0.4 + (h & 7)) % 12);
        wc.fillStyle = (h & 1) ? `rgba(154,208,106,${0.8 * fade})` : `rgba(240,250,220,${0.6 * fade})`;
        wc.fillRect(Math.round(px + Math.cos(ang) * rr), Math.round(py + Math.sin(ang) * rr * 0.7 - rise), 1, 1);
      }
      // 点缀花黄（零星暖黄花粉 —— 春穹内的第二色温，稀疏不喧宾）
      for (let k = 0; k < 5; k++) {
        const h = ((e.seed * 40503 + k * 331) >>> 0) % 997;
        const ang = (h / 997) * Math.PI * 2;
        const rr = Math.sqrt(h % 89) / 9.43 * R * 0.8;
        const rise = 10 - ((fc * 0.3 + (h & 11)) % 10);
        wc.fillStyle = `rgba(255,217,61,${0.7 * fade})`;
        wc.fillRect(Math.round(px + Math.cos(ang) * rr), Math.round(py + Math.sin(ang) * rr * 0.7 - rise), 1, 1);
      }
      // 中心生命之柱（半透翠柱 —— 与时之柱/圣光柱同构的领域图腾；消散前收束）
      if (t > 0.7) {
        wc.fillStyle = `rgba(154,208,106,${0.28 * fade})`;
        wc.fillRect(Math.round(px) - 1, Math.round(py - R), 2, Math.round(R * 1.2));
      }
      break;
    }
    case 'haste': {
      // 时之奔流：时间金流穹顶（琥珀金双层穹体 + 顺行疾旋弧 + 坠落飞速的时尘流光 + 中心奔流之柱）
      const R = e.r * 2;
      const fade = t > 0.85 ? Math.max(0, 1 - (t - 0.85) / 0.15) : 1;
      const fc = engine.frameCount;
      // 双层金穹（外层琥珀金 + 内层暖白，急促呼吸 —— 时间被压缩的视觉隐喻，与时之凝滞的粘稠缓息相反）
      const breathe = 0.2 + 0.06 * Math.sin(fc * 0.09);
      wc.globalAlpha = breathe * fade;
      wc.fillStyle = '#8f6e14';
      wc.beginPath();
      wc.arc(px, py, R, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = (breathe + 0.08) * fade;
      wc.fillStyle = '#f5e6b0';
      wc.beginPath();
      wc.arc(px, py - R * 0.15, R * 0.68, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = 1;
      // 穹顶描边（细金线勾勒穹界 —— 与琥珀/翠绿穹顶同构的领域可读性）
      wc.strokeStyle = `rgba(240,196,60,${0.55 * fade})`;
      wc.lineWidth = 1;
      wc.beginPath();
      wc.arc(px, py, R, 0, Math.PI * 2);
      wc.stroke();
      // 顺行疾旋弧（三道正向快旋的表盘刻度弧 —— 时钟顺转且加速：与凝滞的逆行缓旋互为镜像，转速 ×3）
      for (let arm = 0; arm < 3; arm++) {
        const a0 = fc * 0.02 + (arm / 3) * Math.PI * 2;
        wc.strokeStyle = `rgba(230,180,60,${0.5 * fade})`;
        wc.lineWidth = 1.5;
        wc.beginPath();
        wc.arc(px, py, R * (0.45 + 0.12 * (arm & 1)), a0, a0 + 1.2);
        wc.stroke();
      }
      // 坠落时尘（确定性散布的金色光点高速下坠 —— 与凝滞「悬停不落」互为镜像：时间在流动，而且很快）
      for (let k = 0; k < 14; k++) {
        const h = ((e.seed * 40503 + k * 331) >>> 0) % 997;
        const ang = (h / 997) * Math.PI * 2;
        const rr = Math.sqrt(h % 89) / 9.43 * R * 0.88;
        const fall = (fc * 1.6 + (h & 15)) % 14;
        wc.fillStyle = (h & 1) ? `rgba(255,196,40,${0.85 * fade})` : `rgba(255,240,180,${0.6 * fade})`;
        wc.fillRect(Math.round(px + Math.cos(ang) * rr), Math.round(py + Math.sin(ang) * rr * 0.7 + fall - 7), 1, 2); // 1×2 竖条：坠落的运动残影
      }
      // 中心奔流之柱（半透金柱 —— 与时之柱/生命之柱同构的领域图腾；消散前收束）
      if (t > 0.7) {
        wc.fillStyle = `rgba(255,208,74,${0.28 * fade})`;
        wc.fillRect(Math.round(px) - 1, Math.round(py - R), 2, Math.round(R * 1.2));
      }
      break;
    }
    case 'timedust': {
      // 时尘流烁：时之奔流穹内生灵的时序残影（金色短拖尾 —— 被时间推着走的光屑，与凝滞冻尘互为镜像）
      const a = 1 - t;
      const drift = t * 4;
      wc.fillStyle = `rgba(255,206,66,${a})`;
      wc.fillRect(Math.round(px), Math.round(py - 3 + drift), 1, 2);
      wc.fillStyle = `rgba(255,240,180,${a * 0.7})`;
      wc.fillRect(Math.round(px + 1), Math.round(py - 1 + drift * 0.7), 1, 1);
      break;
    }
    case 'sandstorm': {
      // 沙尘暴：土黄云体 + 旋转沙粒
      const R = e.r * 2;
      const fade = t > 0.85 ? Math.max(0, 1 - (t - 0.85) / 0.15) : 1;
      const fc = engine.frameCount;
      wc.globalAlpha = 0.26 * fade;
      wc.fillStyle = '#b08d55';
      wc.beginPath();
      wc.arc(px, py, R, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = 0.18 * fade;
      wc.fillStyle = '#d4b077';
      wc.beginPath();
      wc.arc(px, py - R * 0.2, R * 0.7, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = 1;
      const n = 22;
      for (let k = 0; k < n; k++) {
        const h = ((e.seed * 2654435761 + k * 113) >>> 0) % 983;
        const ang = (h / 983) * Math.PI * 2 + (fc * 0.05);
        const rr = Math.sqrt(h % 100) / 10 * R * 0.9;
        wc.fillStyle = (h & 1) ? `rgba(196,173,116,${0.8 * fade})` : `rgba(227,207,150,${0.6 * fade})`;
        wc.fillRect(Math.round(px + Math.cos(ang) * rr), Math.round(py + Math.sin(ang) * rr * 0.75 - ((fc + k) % 4)), 1, 1);
      }
      break;
    }
    case 'typhoon': {
      // 台风：蓝白气旋螺旋 + 环雨丝
      const R = e.r * 2;
      const fade = t > 0.85 ? Math.max(0, 1 - (t - 0.85) / 0.15) : 1;
      const fc = engine.frameCount;
      wc.globalAlpha = 0.2 * fade;
      wc.fillStyle = '#3a6a9a';
      wc.beginPath();
      wc.arc(px, py, R, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = 1;
      // 旋转雨带（三条弧线，帧驱动旋转）
      for (let arm = 0; arm < 3; arm++) {
        wc.strokeStyle = `rgba(150,200,240,${0.5 * fade})`;
        wc.lineWidth = 2;
        wc.beginPath();
        const base = arm * 2.094 + (fc * 0.02);
        wc.arc(px, py, R * 0.75, base, base + 1.4);
        wc.stroke();
      }
      // 风眼
      wc.fillStyle = `rgba(255,255,255,${0.5 * fade})`;
      wc.fillRect(px - 1, py - 1, 2, 2);
      break;
    }
    case 'sinkhole': {
      // 深渊天坑：塌陷环 + 坠落碎石 + 中心黑洞加深
      const R = e.r * 2 * t;
      const a = 1 - t * 0.3;
      wc.strokeStyle = `rgba(70,60,50,${a})`;
      wc.lineWidth = 2;
      wc.beginPath();
      wc.arc(px, py, Math.max(1, R), 0, Math.PI * 2);
      wc.stroke();
      // 内部深渊（越晚越黑越大）
      wc.fillStyle = `rgba(10,8,6,${Math.min(0.9, t * 1.1)})`;
      wc.beginPath();
      wc.arc(px, py, Math.max(1, R * 0.8), 0, Math.PI * 2);
      wc.fill();
      // 环上坠落碎屑
      const fc = engine.frameCount;
      for (let k = 0; k < 8; k++) {
        const h = ((e.seed + k * 71) >>> 0) % 89;
        const ang = (h / 89) * Math.PI * 2;
        const rr = R * (0.9 + (h % 5) * 0.06);
        wc.fillStyle = `rgba(90,80,70,${a})`;
        wc.fillRect(Math.round(px + Math.cos(ang) * rr), Math.round(py + Math.sin(ang) * rr - ((fc + k * 3) % 6) * 0.4), 1, 1);
      }
      break;
    }
    case 'iceage': {
      // 冰河寒潮：青白穹顶 + 飘雪
      const R = e.r * 2;
      const fade = t > 0.9 ? Math.max(0, 1 - (t - 0.9) / 0.1) : 1;
      const fc = engine.frameCount;
      wc.globalAlpha = 0.16 * fade;
      wc.fillStyle = '#a8d8f0';
      wc.beginPath();
      wc.arc(px, py, R, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = 0.1 * fade;
      wc.fillStyle = '#d8f0ff';
      wc.beginPath();
      wc.arc(px, py - R * 0.15, R * 0.7, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = 1;
      // 穹顶边缘冰晶闪
      for (let k = 0; k < 14; k++) {
        const h = ((e.seed * 2654435761 + k * 173) >>> 0) % 977;
        const ang = (h / 977) * Math.PI * 2;
        const rr = R * 0.96;
        const tw = ((h >> 5) + (fc >> 3)) % 4;
        if (tw === 0) {
          wc.fillStyle = `rgba(255,255,255,${0.85 * fade})`;
          wc.fillRect(Math.round(px + Math.cos(ang) * rr), Math.round(py + Math.sin(ang) * rr), 1, 1);
        }
      }
      // 内部飘雪
      for (let k = 0; k < 12; k++) {
        const h = ((e.seed + k * 311) >>> 0) % 89;
        const ang = (h / 89) * Math.PI * 2;
        const rr = Math.sqrt(h % 100) / 10 * R * 0.85;
        const fall = ((h >> 3) + fc * 0.3) % 6;
        wc.fillStyle = `rgba(240,250,255,${0.7 * fade})`;
        wc.fillRect(Math.round(px + Math.cos(ang) * rr), Math.round(py + Math.sin(ang) * rr + fall), 1, 1);
      }
      break;
    }
    case 'famine': {
      // 饥荒：灰紫贫瘠之云 + 枯萎灰烬下落
      const R = e.r * 2;
      const fade = t > 0.85 ? Math.max(0, 1 - (t - 0.85) / 0.15) : 1;
      const fc = engine.frameCount;
      wc.globalAlpha = 0.22 * fade;
      wc.fillStyle = '#565060';
      wc.beginPath();
      wc.arc(px, py, R, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = 0.14 * fade;
      wc.fillStyle = '#7a7488';
      wc.beginPath();
      wc.arc(px, py - R * 0.2, R * 0.7, 0, Math.PI * 2);
      wc.fill();
      wc.globalAlpha = 1;
      for (let k = 0; k < 16; k++) {
        const h = ((e.seed * 2654435761 + k * 107) >>> 0) % 977;
        const ang = (h / 977) * Math.PI * 2;
        const rr = Math.sqrt(h % 100) / 10 * R * 0.9;
        const fall = ((h >> 6) + fc * 0.25) % 8;
        wc.fillStyle = (h & 1) ? `rgba(110,104,96,${0.6 * fade})` : `rgba(150,140,130,${0.45 * fade})`;
        wc.fillRect(Math.round(px + Math.cos(ang) * rr), Math.round(py + Math.sin(ang) * rr - 5 + fall * 0.7), 1, 1);
      }
      break;
    }
    case 'blackhole': {
      // 黑洞：纯黑奇点 + 紫色吸积环（吞噬中的时空陷阱）
      const grow = Math.min(1, e.age / 50 + 0.25);
      const core = Math.max(1, e.r * 0.5 * grow);
      const disc = Math.max(2, e.r * 1.1 * grow);
      const fc = engine.frameCount;
      // 吸积盘（旋转紫焰弧）
      for (let arm = 0; arm < 3; arm++) {
        wc.strokeStyle = `rgba(181,108,240,${0.55})`;
        wc.lineWidth = 2;
        wc.beginPath();
        const base = arm * 2.094 - (fc * 0.04);
        wc.arc(px, py, disc, base, base + 1.2);
        wc.stroke();
      }
      // 被吸入的粒子流
      for (let k = 0; k < 10; k++) {
        const h = ((e.seed + k * 97 + fc * 13) >>> 0) % 360;
        const ang = (h / 360) * Math.PI * 2;
        const rr = disc * (1.1 - ((fc + k * 7) % 10) * 0.05);
        wc.fillStyle = k % 2 ? 'rgba(181,108,240,0.8)' : 'rgba(230,200,255,0.6)';
        wc.fillRect(Math.round(px + Math.cos(ang) * rr), Math.round(py + Math.sin(ang) * rr * 0.85), 1, 1);
      }
      // 奇点（纯黑圆 + 细白描边）
      wc.fillStyle = '#050308';
      wc.beginPath();
      wc.arc(px, py, core, 0, Math.PI * 2);
      wc.fill();
      wc.strokeStyle = 'rgba(255,255,255,0.5)';
      wc.lineWidth = 1;
      wc.beginPath();
      wc.arc(px, py, core + 0.5, 0, Math.PI * 2);
      wc.stroke();
      break;
    }
    case 'wreck': {
      // —— 海战残骸：三阶段沉没叙事（倾斜冒烟 → 半没漂木气泡 → 渐隐消散）——
      const fc = engine.frameCount;
      const ex = Math.round(px);
      const ey = Math.round(py);
      const dir = e.seed & 1 ? 1 : -1; // 朝向镜像（seed 决定）
      const sink = Math.min(1, t * 1.6); // 沉没进度（前 60% 生命完成主体下沉）
      const fade = t > 0.8 ? Math.max(0, 1 - (t - 0.8) / 0.2) : 1; // 末段渐隐
      const wciv = e.src != null && e.src >= 0 ? engine.civs[e.src] : null;
      // 1. 残余船体（阶梯错位像素模拟倾斜；随 sink 下移变短）
      if (t < 0.7) {
        const drop = Math.round(sink * 3);
        const hull = Math.max(1, 4 - Math.round(sink * 3));
        wc.fillStyle = `rgba(78,52,30,${0.9 * fade})`;
        for (let k = 0; k < hull; k++) {
          wc.fillRect(ex - 2 + k * dir + drop * dir, ey + 1 + drop + (k === 0 ? 0 : 1), 2, 1);
        }
        // 折断桅杆（斜插，随沉没变矮）
        const mastH = Math.max(2, 6 - Math.round(sink * 4));
        wc.fillStyle = `rgba(58,52,44,${0.85 * fade})`;
        for (let k = 0; k < mastH; k++) wc.fillRect(ex + 1 + dir * Math.round(k / 2), ey - k - 1 + drop, 1, 1);
        // 刚沉还在冒烟（t<0.4：残骸余火与蒸汽）
        if (t < 0.4) {
          const sm = (fc >> 2) & 3;
          wc.fillStyle = `rgba(90,88,84,${(1 - t / 0.4) * 0.7})`;
          wc.fillRect(ex - 1 + sm, ey - 6 - sm, 2, 2);
          wc.fillStyle = `rgba(60,58,54,${(1 - t / 0.4) * 0.5})`;
          wc.fillRect(ex + (sm & 1), ey - 9 - sm, 2, 1);
        }
        // 残旗（王国色挂在桅杆折断处——大国荣耀的最后余晖）
        if (wciv && wciv.alive) {
          wc.fillStyle = `rgba(${wciv.color[0]},${wciv.color[1]},${wciv.color[2]},${0.8 * fade})`;
          wc.fillRect(ex + 1 + dir * 2, ey - mastH + drop, 2, 1);
        }
      }
      // 2. 漂浮碎木（3 片：随 t 向外扩散 + 随浪轻晃）
      for (let k = 0; k < 3; k++) {
        const h = ((e.seed + k * 37) % 7) - 3;
        const dist = 3 + t * (5 + k * 2);
        const wob = ((fc + k * 5) >> 3) & 1;
        wc.fillStyle = `rgba(122,79,42,${0.85 * fade})`;
        wc.fillRect(Math.round(ex + h * dir + dist * ((k & 1) ? 1 : -1) * dir), ey + 1 + wob, 2, 1);
      }
      // 3. 气泡（下沉引发的气泡上浮——残骸在呼最后一口气）
      if (t > 0.25 && t < 0.95) {
        const nBub = t < 0.6 ? 3 : 2;
        for (let k = 0; k < nBub; k++) {
          const bp = ((fc + k * 7) % 14) / 14;
          wc.fillStyle = `rgba(220,238,252,${(1 - bp) * 0.6 * fade})`;
          wc.fillRect(ex + ((k & 1) ? 2 : -2) * dir, Math.round(ey + 1 - bp * 5), 1, 1);
        }
      }
      break;
    }
    case 'site': {
      // —— 施工场地：木质脚手架（立柱+横梁+交叉桁架+平台）+ 间歇扬尘 + 工程旗 ——
      const fc = engine.frameCount;
      const ex = Math.round(px);
      const ey = Math.round(py);
      const appear = Math.min(1, e.age / 8); // 搭建进场动画（先柱后梁——真实施工顺序）
      const fade = t > 0.85 ? Math.max(0, 1 - (t - 0.85) / 0.15) : 1;
      const A = fade * appear;
      // 立柱×2（appear>0.3 立柱先起）
      wc.fillStyle = `rgba(122,79,42,${A})`;
      if (appear > 0.3) { wc.fillRect(ex - 4, ey - 8, 1, 10); wc.fillRect(ex + 3, ey - 8, 1, 10); }
      // 顶横梁（appear>0.6 架梁）
      if (appear > 0.6) wc.fillRect(ex - 4, ey - 8, 8, 1);
      // 交叉桁架（X 形斜撑——结构强度感）
      wc.fillStyle = `rgba(92,58,28,${A})`;
      for (let k = 0; k < 7; k++) {
        wc.fillRect(ex - 4 + k, ey - 7 + k, 1, 1);
        wc.fillRect(ex + 3 - k, ey - 7 + k, 1, 1);
      }
      // 中层作业平台
      wc.fillStyle = `rgba(158,113,72,${A})`;
      wc.fillRect(ex - 4, ey - 3, 8, 1);
      // 间歇扬尘（每 20 帧喷一阵土——工地上尘土飞扬）
      if (fc % 20 < 8) {
        const ph = (fc % 20) / 20;
        wc.fillStyle = `rgba(140,124,100,${0.5 * (1 - ph) * A})`;
        wc.fillRect(ex - 2 + ((e.seed % 3) - 1), ey - 2 - Math.round(ph * 3), 3, 2);
        wc.fillRect(ex + 1, ey - 1 - Math.round(ph * 4), 2, 1);
      }
      // 工程旗（王国色 + 随相位摆——这場工程属于谁）
      const sciv = e.src != null && e.src >= 0 ? engine.civs[e.src] : null;
      const flap = (fc >> 3) & 1;
      wc.fillStyle = `rgba(58,52,44,${A})`;
      wc.fillRect(ex + 3, ey - 11, 1, 3);
      if (sciv && sciv.alive) {
        wc.fillStyle = `rgba(${sciv.color[0]},${sciv.color[1]},${sciv.color[2]},${A})`;
        wc.fillRect(ex + 4, ey - 11 + flap, 2, 2);
      }
      break;
    }
    case 'boulder': {
      // —— 时代深化（v0.76）：投石机弹道——从营械飞向敌建（灰岩巨石 + 抛物线弧顶 + 落点爆尘）——
      const t = Math.min(1, e.age / e.ttl);
      const shX = e.x0 ?? e.x, shY = e.y0 ?? e.y;
      const bx = shX + (e.x - shX) * t;
      const by = shY + (e.y - shY) * t;
      const arc = Math.sin(t * Math.PI) * (3 + Math.hypot(e.x - shX, e.y - shY) * 0.35); // 抛物线弧顶
      const px2 = Math.round(bx * 2);
      const py2 = Math.round((by - arc) * 2);
      // 巨石（3×3 灰岩 + 暗面）
      wc.fillStyle = '#8d8d8d';
      wc.fillRect(px2 - 1, py2 - 1, 3, 3);
      wc.fillStyle = '#5e5e62';
      wc.fillRect(px2, py2 + 1, 2, 1);
      wc.fillStyle = '#a5a5a9';
      wc.fillRect(px2 - 1, py2 - 1, 1, 1);
      // 飞行尘迹（石后淡尘）
      if (t < 0.9) {
        wc.fillStyle = 'rgba(160,150,130,0.4)';
        wc.fillRect(px2 - 3, py2 + 1, 2, 1);
      }
      // 落点：爆尘（前 15% 时序）
      if (t > 0.85) {
        const boom = (t - 0.85) / 0.15;
        wc.fillStyle = `rgba(180,160,130,${0.7 * (1 - boom)})`;
        wc.fillRect(px2 - 4, py2 - 1, 3, 2);
        wc.fillRect(px2 + 2, py2 - 1, 3, 2);
        wc.fillRect(px2 - 1, py2 - 3, 2, 2);
      }
      break;
    }
    case 'rowboat': {
      // —— 时代深化（v0.76）：渔船出海——渔场↔渔场往返的小舟（船体+双桨+收获闪光）——
      const t = Math.min(1, e.age / e.ttl);
      // 往返：前半程出港（渔场→远海）、后半程归港（远海→渔场）
      const half = t < 0.5 ? t * 2 : (1 - t) * 2;
      const shX = e.x0 ?? e.x, shY = e.y0 ?? e.y;
      const bx = shX + (e.x - shX) * half;
      const by = shY + (e.y - shY) * half;
      const px2 = Math.round(bx * 2);
      const bob = ((engine.frameCount >> 3) & 1);
      const py2 = Math.round(by * 2) - bob;
      // 尾迹
      const back = t < 0.5 ? 1 : -1;
      wc.fillStyle = 'rgba(240,248,255,0.5)';
      wc.fillRect(px2 - 3 * back, Math.round(by * 2) + 1, 2, 1);
      // 船体（小舟 3×1 + 艏）
      wc.fillStyle = '#9c6a3c';
      wc.fillRect(px2 - 1, py2, 3, 1);
      wc.fillRect(px2 + 1 * back, py2 - 1, 1, 1);
      // 渔夫剪影 + 双桨（fc 交替划水）
      wc.fillStyle = '#2e2a24';
      wc.fillRect(px2, py2 - 1, 1, 1);
      const row = (engine.frameCount >> 2) & 1;
      wc.fillStyle = '#5c3a1c';
      wc.fillRect(px2 + (row ? 1 : -1), py2, 1, 1);
      // 归港满舱（后半程：船尾鱼获银光）
      if (t >= 0.5 && ((engine.frameCount >> 4) & 1)) {
        wc.fillStyle = '#d8e6f2';
        wc.fillRect(px2 - 2 * back, py2, 1, 1);
      }
      break;
    }
    case 'wonderdone': {
      // —— 时代深化（v0.76）：奇观竣工庆典——金光柱冲天 + 双环光波扩散 + 缤纷纸屑 ——
      const t = Math.min(1, e.age / e.ttl);
      const ex = Math.round(px);
      const ey = Math.round(py);
      const fade = 1 - t;
      // 金光柱（前 40%：冲天而起）
      if (t < 0.4) {
        const hgt = Math.min(1, t / 0.4);
        wc.fillStyle = `rgba(255,217,61,${0.75 * fade})`;
        wc.fillRect(ex - 1, ey - Math.round(hgt * 18), 2, Math.round(hgt * 18));
        wc.fillStyle = `rgba(255,243,196,${0.9 * fade})`;
        wc.fillRect(ex, ey - Math.round(hgt * 18), 1, Math.round(hgt * 18));
      }
      // 双环光波（扩散）
      const r1 = t * 14;
      const r2 = t * 22;
      wc.strokeStyle = `rgba(255,217,61,${0.5 * fade})`;
      wc.lineWidth = 1;
      wc.strokeRect(ex - r1, ey - r1 * 0.6, r1 * 2, r1 * 1.2);
      wc.strokeStyle = `rgba(255,243,196,${0.3 * fade})`;
      wc.strokeRect(ex - r2, ey - r2 * 0.6, r2 * 2, r2 * 1.2);
      // 缤纷纸屑（随机散落——seed 驱动）
      for (let k = 0; k < 12; k++) {
        const ph = ((e.seed + k * 37) % 100) / 100;
        const ct = Math.min(1, Math.max(0, (t - ph * 0.3) / 0.7));
        if (ct <= 0 || ct >= 1) continue;
        const ang = ((e.seed * 7 + k * 53) % 360) * Math.PI / 180;
        const dist = 3 + ct * 10;
        const cx2 = ex + Math.round(Math.cos(ang) * dist);
        const cy2 = ey + Math.round(Math.sin(ang) * dist - ct * ct * 6);
        const cols = ['#ffd93d', '#ff9e5f', '#5fe8ff', '#c9ff5f', '#b45fff'];
        wc.fillStyle = cols[(e.seed + k) % 5];
        wc.fillRect(cx2, cy2, 1, 1);
      }
      break;
    }
    default:
      break;
  }
}

// minimap
/** 小地图单位层像素缓冲（v1.16.2：按尺寸缓存；国色 ABGR 预打包） */
let mmCanvas: HTMLCanvasElement | null = null;
let mmCtx: CanvasRenderingContext2D | null = null;
let mmImg: ImageData | null = null;
let mmPx: Uint32Array = new Uint32Array(0);
const mmCivAbgr: number[] = [];
export function renderMinimap(engine: GameEngine, ctx: CanvasRenderingContext2D, mw: number, mh: number, view: { w: number; h: number }) {
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = DEEP_BG;
  ctx.fillRect(0, 0, mw, mh);
  ctx.drawImage(engine.terrainCanvas, 0, 0, mw, mh);
  // 小地图同步显示覆盖层（政治/温度/湿度模式下的全局视角）
  if (engine.overlayMode !== 'none') {
    if (engine.overlayDirty) engine.redrawOverlay();
    ctx.globalAlpha = 0.62;
    ctx.drawImage(engine.overlayCanvas, 0, 0, mw, mh);
    ctx.globalAlpha = 1;
  }
  // units as dots —— v1.16.2 万单位：像素缓冲直写 + 一次 drawImage（旧版逐单位 fillStyle/fillRect：
  // 10000 单位 ≈ 15ms，每 400ms 一次的周期性卡顿）
  {
    if (!mmCanvas || mmCanvas.width !== mw || mmCanvas.height !== mh) {
      mmCanvas = document.createElement('canvas');
      mmCanvas.width = Math.max(1, mw);
      mmCanvas.height = Math.max(1, mh);
      mmCtx = mmCanvas.getContext('2d');
      mmImg = mmCtx!.createImageData(Math.max(1, mw), Math.max(1, mh));
      mmPx = new Uint32Array(mmImg.data.buffer);
    }
    mmPx.fill(0);
    const civAbgr: number[] = mmCivAbgr;
    const pack = (r: number, g: number, b: number) => (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
    for (const u of engine.units) {
      if (u.dead) continue;
      const c = RACES[u.race];
      let abgr: number;
      if (c?.isCiv && u.civ >= 0) {
        const cv = engine.civs[u.civ];
        if (!cv?.alive) continue;
        abgr = civAbgr[u.civ] ?? (civAbgr[u.civ] = cv.color ? pack(cv.color[0], cv.color[1], cv.color[2]) : pack(242, 234, 216));
      } else {
        abgr = u.race === R.ZOMBIE ? pack(100, 201, 93) : u.race === R.DRAGON ? pack(207, 63, 46) : pack(242, 234, 216);
      }
      const px = (u.x / W) * mw | 0;
      const py = (u.y / H) * mh | 0;
      if (px < 0 || py < 0 || px >= mw || py >= mh) continue;
      mmPx[py * mw + px] = abgr;
      // 殖民船在小地图上画稍大的 2x2 点，更易追踪
      if (u.boat) {
        if (px + 1 < mw) mmPx[py * mw + px + 1] = abgr;
        if (py + 1 < mh) mmPx[(py + 1) * mw + px] = abgr;
        if (px + 1 < mw && py + 1 < mh) mmPx[(py + 1) * mw + px + 1] = abgr;
      }
    }
    mmCtx!.putImageData(mmImg!, 0, 0);
    ctx.drawImage(mmCanvas, 0, 0);
  }
  // —— P1：小地图战略层 —— 建筑（金点）/ 燃烧格（橙点）/ 活跃战线（红点）
  ctx.fillStyle = '#ffd93d';
  for (const b of engine.buildings) {
    ctx.fillRect((b.x / W) * mw, (b.y / H) * mh, 1, 1);
  }
  ctx.fillStyle = '#ff9b2d';
  for (const fi of engine.fireSet) {
    ctx.fillRect(((fi % W) / W) * mw, (((fi / W) | 0) / H) * mh, 1, 1);
  }
  ctx.fillStyle = '#ff4030';
  for (const bi of engine.activeBattles.keys()) {
    ctx.fillRect(((bi % W) / W) * mw, (((bi / W) | 0) / H) * mh, 1, 1);
  }
  // viewport rect
  const zx = (engine.cam.x / W) * mw;
  const zy = (engine.cam.y / H) * mh;
  const zw = (view.w / engine.cam.zoom / W) * mw;
  const zh = (view.h / engine.cam.zoom / H) * mh;
  ctx.strokeStyle = 'rgba(255,255,255,0.8)';
  ctx.lineWidth = 1;
  ctx.strokeRect(zx - zw / 2, zy - zh / 2, zw, zh);
}
