// 微基准：隔离 pack2 热列循环的真实成本构成（1200 shell 单位 × 22 字段）
import { createJiti } from 'jiti';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { alias: { '@': path.join(ROOT, 'src') } });
// 直接复用引擎里的 shell 构造：用最小复刻（与 makeUnitShell 同序同字段）
const { RACES } = await jiti.import(path.join(ROOT, 'src/lib/game/types.ts'));

const N = 1200;
const shell = () => ({
  id: 0, race: 1, civ: -1, x: 0, y: 0, tx: 0, ty: 0, hp: 1, maxHp: 1, dmg: 1, speed: 1,
  age: 0, maxAge: 1, kills: 0, cd: 0, trait: null, infected: false, flip: false, name: '',
  hurt: 0, kbCd: undefined, breath: 0, fleeT: undefined, parity: 0, dead: false,
  lx: undefined, ly: undefined, rx: undefined, ry: undefined, dpx: undefined, dpy: undefined,
  boat: undefined, boatTTL: undefined, caravan: undefined, wps: undefined, job: undefined,
  wep: undefined, mount: undefined, arm: undefined, hlm: undefined, shd: undefined,
  bts: undefined, rng: undefined, amu: undefined, trk: undefined, atk: undefined,
  sleep: undefined, goHome: undefined, goHomeAt: undefined, rebirths: undefined, gen: undefined,
  beachT: undefined, beachTx: undefined, beachTy: undefined, beachTargetId: undefined,
  ammo: undefined, airCd: undefined, homeCarrier: undefined, shellCd: undefined,
  shipState: undefined, shipTargetId: undefined, diveT: undefined, tDmg: undefined, tHp: undefined,
  chill: undefined, army: undefined, _ufl: undefined, bless: undefined, curse: undefined,
  stasis: undefined, haste: undefined, food: undefined, stk: undefined, sxk: undefined,
  syk: undefined, detour: undefined, fert: undefined, gene: undefined, panic: undefined,
  gIds: undefined, gVal: undefined, fam: undefined, fgn: undefined, king: undefined,
  grab: undefined, thrT: undefined, thrVx: undefined, thrVy: undefined, thrX0: undefined, thrY0: undefined,
});
const units = [];
for (let i = 0; i < N; i++) {
  const u = shell();
  u.id = i; u.x = Math.random() * 250; u.y = Math.random() * 150; u.tx = u.x; u.ty = u.y;
  u.hp = 50; u.cd = 3; u.age = 100; u.panic = Math.random() < 0.1 ? 0.5 : undefined;
  u.hurt = 0; u.name = 'Unit' + i; u.maxHp = 50; u.dead = false;
  units.push(u);
}
// 伪 SoA 目标（普通 ArrayBuffer 视图，模拟 wasm 镜像开销）
const buf = new ArrayBuffer(N * 8 * 40);
const F = i => new Float64Array(buf, 0, N * 40);
const vUx = new Float64Array(buf, 0, N), vUy = new Float64Array(buf, N * 8, N);
const vUdead = new Uint8Array(buf, N * 16, N), vUHasPanic = new Uint8Array(buf, N * 17, N), vUPanic = new Float64Array(buf, N * 18 * 8, N);
const R = {
  tx: new Float64Array(buf, N * 19 * 8, N), ty: new Float64Array(buf, N * 20 * 8, N),
  hp: new Float64Array(buf, N * 21 * 8, N), cd: new Float64Array(buf, N * 22 * 8, N),
  age: new Float64Array(buf, N * 23 * 8, N), fd: new Float64Array(buf, N * 24 * 8, N),
  breath: new Float64Array(buf, N * 25 * 8, N), lx: new Float64Array(buf, N * 26 * 8, N),
  ly: new Float64Array(buf, N * 27 * 8, N), hurt: new Float64Array(buf, N * 28 * 8, N),
  detour: new Float64Array(buf, N * 29 * 8, N), inf: new Uint8Array(buf, N * 30 * 8, N),
  flip: new Uint8Array(buf, N * 30 * 8 + N, N), chill: new Float64Array(buf, N * 31 * 8, N),
};
const raceFlyAq = new Uint8Array(512), raceRad = new Float64Array(512).fill(0.31);
const vUsep = new Uint8Array(buf, N * 32 * 8, N), vUrad = new Float64Array(buf, N * 33 * 8, N);

function fullLoop(n) {
  for (let i = 0; i < n; i++) {
    const u = units[i];
    vUx[i] = u.x; vUy[i] = u.y;
    vUdead[i] = u.dead ? 1 : 0;
    const p = u.panic;
    if (p != null) { vUHasPanic[i] = 1; vUPanic[i] = p; } else { vUHasPanic[i] = 0; vUPanic[i] = 0; }
    R.tx[i] = u.tx; R.ty[i] = u.ty; R.hp[i] = u.hp; R.cd[i] = u.cd; R.age[i] = u.age;
    R.fd[i] = u.food ?? NaN; R.breath[i] = u.breath;
    R.lx[i] = u.lx ?? NaN; R.ly[i] = u.ly ?? NaN;
    R.hurt[i] = u.hurt ?? 0; R.detour[i] = u.detour ?? NaN;
    R.inf[i] = u.infected ? 1 : 0; R.flip[i] = u.flip ? 1 : 0;
    R.chill[i] = u.chill ?? NaN;
    const rRace = u.race;
    vUsep[i] = (raceFlyAq[rRace] === 0 && !u.dead && !u.boat && (u.caravan ?? 0) <= 0
      && (u.grab ?? 0) <= 0 && (u.thrT ?? 0) <= 0 && !u.sleep && u.army == null) ? 1 : 0;
    const mh = u.maxHp;
    vUrad[i] = u.trait === 'giant' ? 0.62 : mh !== undefined && mh >= 300 ? 0.62 : raceRad[rRace];
  }
}
function posOnly(n) { // 只搬 5 个扫描列
  for (let i = 0; i < n; i++) {
    const u = units[i];
    vUx[i] = u.x; vUy[i] = u.y; vUdead[i] = u.dead ? 1 : 0;
    const p = u.panic;
    if (p != null) { vUHasPanic[i] = 1; vUPanic[i] = p; } else { vUHasPanic[i] = 0; vUPanic[i] = 0; }
  }
}
function rowOnly(n) { // 只搬行列（不含扫描列）
  for (let i = 0; i < n; i++) {
    const u = units[i];
    R.tx[i] = u.tx; R.ty[i] = u.ty; R.hp[i] = u.hp; R.cd[i] = u.cd; R.age[i] = u.age;
    R.fd[i] = u.food ?? NaN; R.breath[i] = u.breath;
    R.lx[i] = u.lx ?? NaN; R.ly[i] = u.ly ?? NaN;
    R.hurt[i] = u.hurt ?? 0; R.detour[i] = u.detour ?? NaN;
    R.inf[i] = u.infected ? 1 : 0; R.flip[i] = u.flip ? 1 : 0;
    R.chill[i] = u.chill ?? NaN;
  }
}
function sepOnly(n) { // 只算 vUsep/vUrad
  for (let i = 0; i < n; i++) {
    const u = units[i];
    const rRace = u.race;
    vUsep[i] = (raceFlyAq[rRace] === 0 && !u.dead && !u.boat && (u.caravan ?? 0) <= 0
      && (u.grab ?? 0) <= 0 && (u.thrT ?? 0) <= 0 && !u.sleep && u.army == null) ? 1 : 0;
    const mh = u.maxHp;
    vUrad[i] = u.trait === 'giant' ? 0.62 : mh !== undefined && mh >= 300 ? 0.62 : raceRad[rRace];
  }
}
function bench(name, fn) {
  for (let w = 0; w < 200; w++) fn(N); // 预热
  const t0 = performance.now();
  const IT = 2000;
  for (let k = 0; k < IT; k++) fn(N);
  const dt = (performance.now() - t0) / IT;
  console.log(`${name}: ${(dt * 1000).toFixed(1)}µs/loop → ${dt.toFixed(4)}ms/tick 等效`);
}
bench('全热循环(22字段+sep/rad)', fullLoop);
bench('仅扫描列(5字段)', posOnly);
bench('仅行列(14字段)', rowOnly);
bench('仅sep/rad计算', sepOnly);
