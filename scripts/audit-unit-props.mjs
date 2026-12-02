#!/usr/bin/env node
// 审计 engine.ts（及相关模块）运行时读写的 u.<prop> / ub.<prop> 属性集合，
// 与 types.ts Unit 接口字段对比，找出：①类型未声明但运行时存在的野字段 ②遗漏清单。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = ['src/lib/game/engine.ts', 'src/lib/game/render.ts', 'src/lib/game/sprites.ts', 'src/lib/game/nature.ts', 'src/lib/game/worldsim.ts', 'src/lib/game/creations.ts', 'src/lib/game/items.ts', 'src/lib/game/emergence.ts', 'src/lib/game/cortex/cortex.ts'];
const props = new Map(); // name -> [file:line]
for (const f of files) {
  const p = path.join(ROOT, f);
  if (!fs.existsSync(p)) continue;
  const src = fs.readFileSync(p, 'utf8');
  const lines = src.split('\n');
  // 匹配 u.xxx / ub.xxx / o.xxx 形式（变量名单字母，常见单位别名）；保守起见只抓 u./ub./su./tgt.
  const re = /\b(?:u|ub|su|tgt|uni|attacker|victim|child|parent|unit)\.([A-Za-z_$][\w$]*)/g;
  lines.forEach((line, i) => {
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(line))) {
      const k = m[1];
      if (!props.has(k)) props.set(k, []);
      const arr = props.get(k);
      if (arr.length < 3) arr.push(`${f}:${i + 1}`);
    }
  });
}
// Unit 接口字段
const tsrc = fs.readFileSync(path.join(ROOT, 'src/lib/game/types.ts'), 'utf8');
const unitIface = tsrc.slice(tsrc.indexOf('export interface Unit'), tsrc.indexOf('export interface Family'));
const fields = new Set();
for (const m of unitIface.matchAll(/^\s{2}([A-Za-z_$][\w$]*)\??:/gm)) fields.add(m[1]);
const extra = [...props.keys()].filter((k) => !fields.has(k) && !['constructor', 'prototype'].includes(k)).sort();
console.log('Unit 接口字段数:', fields.size);
console.log('运行时出现但不在接口中的属性（候选野字段，需人工甄别哪些真是单位属性）:');
for (const k of extra) console.log('  ', k, '→', props.get(k).join(' '));
