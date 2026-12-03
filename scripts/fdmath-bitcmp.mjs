// v1.5 parity：TS fdmath.ts vs wasm fd_* 位级对拍（双侧 fdlibm 同源验证）
import { createJiti } from 'jiti';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { alias: { '@': path.join(ROOT, 'src') } });
const { fdHypot, fdSin, fdCos } = await jiti.import(path.join(ROOT, 'src/lib/game/fdmath.ts'));

const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')));
const { instance } = await WebAssembly.instantiate(bytes, {});
const ex = instance.exports;
const buf = new ArrayBuffer(8);
const f64 = new Float64Array(buf);
const u64 = new BigUint64Array(buf);
const f2b = (v) => { f64[0] = v; return u64[0]; };
const b2f = (b) => { u64[0] = b; return f64[0]; };

let s = 987654321;
const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };

const N = 2000000;
let hDiff = 0, sDiff = 0, cDiff = 0;
let hFirst = null, sFirst = null;
for (let i = 0; i < N; i++) {
  const x = -40 + rnd() * 80;
  const y = -40 + rnd() * 80;
  const ts = fdHypot(x, y);
  const ws = b2f(ex.wb_math_test(f2b(x), f2b(y), 5));
  if (f2b(ts) !== f2b(ws)) { hDiff++; if (!hFirst) hFirst = [x, y, ts, ws]; }
  const ang = -Math.PI + rnd() * 2 * Math.PI;
  const tSin = fdSin(ang);
  const wSin = b2f(ex.wb_math_test(f2b(ang), 0n, 0));
  if (f2b(tSin) !== f2b(wSin)) { sDiff++; if (!sFirst) sFirst = [ang, tSin, wSin]; }
  const tCos = fdCos(ang);
  const wCos = b2f(ex.wb_math_test(f2b(ang), 0n, 1));
  if (f2b(tCos) !== f2b(wCos)) { cDiff++; }
}
console.log(`hypot: ${hDiff}/${N} ${hFirst ? '首例 ' + JSON.stringify(hFirst) : '位等 ✓'}`);
console.log(`sin  : ${sDiff}/${N} ${sFirst ? '首例 ' + JSON.stringify(sFirst) : '位等 ✓'}`);
console.log(`cos  : ${cDiff}/${N} ${cDiff ? '' : '位等 ✓'}`);
// 极值补充：巨大/微小增量
let eDiff = 0;
for (let i = 0; i < 200000; i++) {
  const x = rnd() < 0.5 ? rnd() * 1e-8 : rnd() * 1e6;
  const y = rnd() < 0.5 ? rnd() * 1e-8 : rnd() * 1e6;
  const ts = fdHypot(x, y);
  const ws = b2f(ex.wb_math_test(f2b(x), f2b(y), 5));
  if (f2b(ts) !== f2b(ws)) eDiff++;
}
console.log(`hypot 极值域: ${eDiff}/200000 ${eDiff ? '' : '位等 ✓'}`);
