#!/usr/bin/env node
/**
 * measure-spread.mjs —— 量「图扩散」这条通道到底有没有在工作（只读，不改任何文件）。
 *
 *   node tools\measure-spread.mjs --memory "<companion>\workspace\memory"
 *   node tools\measure-spread.mjs --coo "D:\Apps\Coopanion"
 *
 * 背景（2026-10-30）：PPR 的底分一直写成均匀的 (1-d)/N，种子自己的分几轮就漏光，
 * 返回的其实是「图的中心性」而不是「种子附近」。于是 `search.ts` 给召回条目加的扩散分
 * 恒为 0 —— 库里看是「一切正常」，实际这条通道整条是死的：
 * 真实库实测 top1 有加成 0/48、87 个命中里只有 1 个吃到加成。
 *
 * 这个脚本就是防它再次悄悄失效：**top1 有加成的比例**低于 90% 就说明又断了。
 * 判据只看「有没有加成」，不看加成大小 —— 系数会调，通道通没通不能调。
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describePaths, cooRootFromArgs } from './paths.mjs';

const argv = process.argv.slice(2);
const argOf = (name, dflt = '') => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const p = describePaths({ cooRoot: cooRootFromArgs(argv) });
const memoryDir = argOf('--memory', p.memoryDir);

const entriesFile = join(memoryDir, 'entries.jsonl');
if (!existsSync(entriesFile)) {
  console.error(`❌ 找不到记忆库：${entriesFile}`);
  process.exit(1);
}

const SRC = new URL('../src/memory/', import.meta.url).href;
const { loadEntries } = await import(SRC + 'store.ts');
const { indexFor, search, spreadTopKFor } = await import(SRC + 'search.ts');
const { readEdges } = await import(SRC + 'edges.ts');

const entries = loadEntries(entriesFile).filter((e) => !e.invalid && !e.hidden);
const edgesFile = join(memoryDir, 'edges.jsonl');
const { edges } = existsSync(edgesFile) ? readEdges(edgesFile) : { edges: [] };
const index = indexFor(entries, edges);
const byType = {};
for (const e of edges) byType[e.type] = (byType[e.type] || 0) + 1;
console.log(`库：${entries.length} 条有效记忆 · 图节点 ${index.nodes} · 外部边 ${edges.length} ${JSON.stringify(byType)}`);
console.log(`扩散 topK = ${spreadTopKFor(index.nodes)}（clamp(节点数×0.2, 32, 128)）\n`);

// 问句来源：回归集（若有）+ retrieve.jsonl 里真实发生过的自动回想问句
const queries = [];
const seen = new Set();
const setFile = new URL('./eval-set.jsonl', import.meta.url);
if (existsSync(setFile)) {
  for (const l of readFileSync(setFile, 'utf8').split('\n').filter(Boolean)) {
    try {
      const q = JSON.parse(l).query;
      if (q && !seen.has(q)) { seen.add(q); queries.push({ q, kind: 'set' }); }
    } catch { /* 坏行跳过 */ }
  }
}
const rl = join(memoryDir, 'retrieve.jsonl');
if (existsSync(rl)) {
  const real = [];
  for (const l of readFileSync(rl, 'utf8').split('\n').filter(Boolean).slice(-200)) {
    try {
      const r = JSON.parse(l);
      if (r.trigger === 'auto' && r.query && !seen.has(r.query)) {
        seen.add(r.query);
        real.push({ q: r.query, kind: 'real' });
      }
    } catch { /* 坏行跳过 */ }
  }
  queries.push(...real.slice(-25));
}
if (!queries.length) {
  console.error('❌ 没有可用的问句（缺 eval-set.jsonl 且 retrieve.jsonl 为空）');
  process.exit(1);
}

const ownerId = argOf('--owner', '');
let withSpread = 0;
let hitsTotal = 0;
let top1With = 0;
let top1Bonus = 0;
const top1Rows = [];
const t0 = Date.now();
for (const { q, kind } of queries) {
  const hits = search(entries, q, { index, topK: 8, ownerId });
  if (!hits.length) continue;
  withSpread += hits.filter((h) => h.spread > 0).length;
  hitsTotal += hits.length;
  if (hits[0].spread > 0) { top1With += 1; top1Bonus += hits[0].spread; }
  top1Rows.push({ q, kind, final: +hits[0].final.toFixed(4), spread: +hits[0].spread.toFixed(4) });
}
const ms = Date.now() - t0;
const n = top1Rows.length;
const pct = n ? Math.round((top1With / n) * 100) : 0;

console.log(`问句 ${n} 条（回归集 ${top1Rows.filter((x) => x.kind === 'set').length} + 真实 ${top1Rows.filter((x) => x.kind === 'real').length}） · ${ms}ms`);
console.log(`吃到扩散加成的命中：${withSpread}/${hitsTotal}`);
console.log(`top1 有扩散加成：${top1With}/${n} = ${pct}%，平均加成 ${(top1Bonus / Math.max(1, n)).toFixed(4)}`);

if (pct < 90) {
  console.log('\n❌ 扩散通道又断了（top1 有加成 < 90%）。先查 graph.ts 的底分是不是又退回均匀 (1-d)/N，');
  console.log('   再查 search.ts 是不是又把种子排除在加成之外 / topK 写死成 32。');
  process.exit(1);
}
console.log('\n✅ 扩散通道在工作（top1 基本都吃到了加成）。');
