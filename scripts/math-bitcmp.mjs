// v1.5 parity：V8 Math.* vs wasm fd_* 位级对拍（wb_math_test ABI）
// op: 0=sin 1=cos 2=exp 3=tanh 4=atan2(y,x) 5=hypot(y,x) 6=expm1
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'public/wasm/wbcore.wasm')));
const { instance } = await WebAssembly.instantiate(bytes, {});
const ex = instance.exports;

const buf = new ArrayBuffer(8);
const f64 = new Float64Array(buf);
const u64 = new BigUint64Array(buf);
const f2b = (v) => { f64[0] = v; return u64[0]; };
const b2f = (b) => { u64[0] = b; return f64[0]; };

// 确定性随机（mulberry32）
let s = 123456789;
const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
const rndRange = (lo, hi) => lo + rnd() * (hi - lo);

const OPS = [
  { id: 0, name: 'sin', js: (y) => Math.sin(y), two: false },
  { id: 1, name: 'cos', js: (y) => Math.cos(y), two: false },
  { id: 2, name: 'exp', js: (y) => Math.exp(y), two: false },
  { id: 3, name: 'tanh', js: (y) => Math.tanh(y), two: false },
  { id: 4, name: 'atan2', js: (y, x) => Math.atan2(y, x), two: true },
  { id: 5, name: 'hypot', js: (y, x) => Math.hypot(y, x), two: true },
  { id: 6, name: 'expm1', js: (y) => Math.expm1(y), two: false },
];

const N = 300000;
for (const op of OPS) {
  let diff = 0;
  let firstSample = null;
  // 值域 1：引擎实际范围（位移增量 ±40 / 角度 ±π / 网络激活 ±30）
  for (let i = 0; i < N; i++) {
    const y = op.name === 'sin' || op.name === 'cos' ? rndRange(-Math.PI, Math.PI)
      : op.name === 'exp' ? rndRange(-12, 12)
      : op.name === 'tanh' ? rndRange(-30, 30)
      : op.name === 'expm1' ? rndRange(-1e-9, 1e-9)
      : rndRange(-40, 40);
    const x = op.two ? rndRange(-40, 40) : 0;
    const jsR = op.js(y, x);
    const waR = b2f(ex.wb_math_test(f2b(y), f2b(x), op.id));
    if (!Number.isNaN(jsR) || !Number.isNaN(waR)) {
      if (f2b(jsR) !== f2b(waR)) {
        diff++;
        if (!firstSample) firstSample = [y, x, jsR, waR];
      }
    }
  }
  // 值域 2：全域随机位模式（有限值）
  let diff2 = 0;
  let firstSample2 = null;
  for (let i = 0; i < N; i++) {
    let yb, y;
    do { yb = BigInt(Math.floor(rnd() * 0x100000000)) << 32n | BigInt(Math.floor(rnd() * 0x100000000)); y = b2f(yb); } while (!Number.isFinite(y));
    let xb = 0n, x = 0;
    if (op.two) { do { xb = BigInt(Math.floor(rnd() * 0x100000000)) << 32n | BigInt(Math.floor(rnd() * 0x100000000)); x = b2f(xb); } while (!Number.isFinite(x)); }
    const jsR = op.js(y, x);
    const waR = b2f(ex.wb_math_test(yb, xb, op.id));
    if (!Number.isNaN(jsR) || !Number.isNaN(waR)) {
      if (f2b(jsR) !== f2b(waR)) {
        diff2++;
        if (!firstSample2) firstSample2 = [y, x, jsR, waR];
      }
    }
  }
  console.log(`${op.name.padEnd(6)} 引擎值域: ${diff}/${N} 位差${diff ? ' 首例 y=' + firstSample[0] + ' x=' + firstSample[1] + ' js=' + firstSample[2] + ' wa=' + firstSample[3] : ''} | 全域随机: ${diff2}/${N}${diff2 && !diff ? ' 首例 y=' + firstSample2[0] + ' js=' + firstSample2[2] + ' wa=' + firstSample2[3] : ''}`);
}
