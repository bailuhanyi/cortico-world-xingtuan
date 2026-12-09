/**
 * dryrun-adopt.mjs —— 在真实记忆库上「只读预演」这次采纳的六个模块。
 * 不写任何文件；只打印分布，用来看参数合不合理。
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const SRC = new URL('../src/memory/', import.meta.url).href;
const { loadEntries } = await import(SRC + 'store.ts');
const { applyImportance, scoreImportance } = await import(SRC + 'imp.ts');
const { decayOf } = await import(SRC + 'decay.ts');
const { touchMemories } = await import(SRC + 'touch.ts');
const { mineRules } = await import(SRC + 'rulemine.ts');
const { checkCapacity, formatCapacityHint } = await import(SRC + 'capacity.ts');
const { expandQuery } = await import(SRC + 'expand.ts');
const { scrubSensitive } = await import(SRC + 'sanitize.ts');

import { describePaths, cooRootFromArgs } from './paths.mjs';

const p = describePaths({ cooRoot: cooRootFromArgs(process.argv.slice(2)) });
const mem = p.memoryDir;
const entries = loadEntries(join(mem, 'entries.jsonl'));
const valid = entries.filter((e) => !e.invalid && !e.hidden);
console.log(`库：${entries.length} 行 / ${valid.length} 条有效`);
const today = new Date();
const DAY = 86400000;

// 1) 容量
console.log('\n[容量闸]', formatCapacityHint(checkCapacity(entries)));

// 2) imp 分布（shadow：不改等级）
const before = new Map(entries.map((e) => [e.id, e.level]));
const stats = applyImportance(entries, { now: Date.now(), ownerIds: ['100000001'], shadow: true });
const buckets = { '0-19': 0, '20-44': 0, '45-69': 0, '70-100': 0 };
let withImp = 0;
for (const e of entries) {
  if (e.invalid) continue;
  const v = Number(e.imp);
  if (!Number.isFinite(v)) continue;
  withImp += 1;
  if (v >= 70) buckets['70-100'] += 1;
  else if (v >= 45) buckets['45-69'] += 1;
  else if (v >= 20) buckets['20-44'] += 1;
  else buckets['0-19'] += 1;
}
console.log('\n[重要度五因子] 打分条数', withImp, '· 待升(第一夜)', stats.pendingUp, '· 分布', JSON.stringify(buckets));
const top = entries.filter((e) => !e.invalid && Number.isFinite(e.imp)).sort((a, b) => b.imp - a.imp).slice(0, 5);
for (const e of top) console.log(`  imp=${e.imp} [${e.level}] ${String(e.text).slice(0, 42)}`);

// 3) 衰减：老口径 vs 新口径，对 normal 条目在「30 天前」的权重
let oldSum = 0, newSum = 0, n = 0;
for (const e of valid) {
  const ts = Date.parse(e.lastHitAt || e.t) || Date.now();
  const age = Math.max(0, (Date.now() - ts) / DAY);
  if (age < 1) continue;
  n += 1;
  oldSum += Math.exp(-age / 7);
  newSum += decayOf(e, Date.now());
}
console.log('\n[衰减] 有年纪的条目', n, '· 平均剩余新鲜度 旧τ=7天', (oldSum / n).toFixed(3), '→ 新口径', (newSum / n).toFixed(3));

// 4) 说法扩展：拿今天归档里的真实句子试
const days = readdirSync(mem).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
const lastDay = days[days.length - 1];
let lines = [];
for (const f of readdirSync(join(mem, lastDay)).filter((x) => x.endsWith('.md'))) {
  lines.push(...readFileSync(join(mem, lastDay, f), 'utf8').split('\n'));
}
lines = lines.filter((l) => l.startsWith('- ')).map((l) => l.replace(/^- [\d:]+ \*\*[^*]*\*\*(\(QQ:\d+\))?：/, '').trim()).filter((t) => t.length >= 8);
console.log(`\n[今天 ${lastDay}] 抓 ${lines.length} 句真实消息做验证`);

let touchedTotal = 0, hitLines = 0, expanded = 0, ruleCands = 0, scrubHits = 0;
for (const line of lines.slice(-40)) {
  const t = touchMemories(valid, line, Date.now(), { dryRun: true });
  if (t.touched.length) { hitLines += 1; touchedTotal += t.touched.length; }
  const v = expandQuery(line);
  if (v.length > 1) expanded += 1;
  if (mineRules(line)) ruleCands += 1;
  if (scrubSensitive(line).hits) scrubHits += 1;
}
console.log(`  复习回路：${hitLines}/${Math.min(40, lines.length)} 句碰到了记忆，共 ${touchedTotal} 条次`);
console.log(`  说法扩展：${expanded} 句能展开出多路`);
console.log(`  规矩候选：${ruleCands} 句像规矩`);
console.log(`  脱敏命中：${scrubHits} 句有敏感信息`);
console.log('\n（全程只读，没有写任何文件）');
