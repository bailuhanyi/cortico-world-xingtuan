#!/usr/bin/env node
/**
 * eval.mjs —— 用「人工标注的问句集合」量一下回想质量：命中率 / MRR / 精度。
 *
 *   node tools\eval.mjs --set tools\eval-set.sample.jsonl --memory "D:\Apps\Coopanion\data\home\companion\workspace\memory"
 *
 * 为什么有这个：作者那份「9/10」是 30 条真实消息 + 人工共识跑出来的，但脚本没随包发。
 * 这里给一个通用跑分器，标注文件自己换 —— 别人才能复现、才能回归。
 *
 * 标注格式（JSONL，一行一条）：
 *   {"query":"昨天谁问的附伤机制","expectText":"附伤机制"}
 *   {"query":"来首忘情牛肉面","expectText":"忘情牛肉面","chat":"示例群（200000001）"}
 *   {"query":"上次那个插件叫什么","expectIds":["e_20261026_私聊_231847_ab12cd"]}
 * 判定：topK 里任意一条文本包含 expectText，或 id 命中 expectIds，就算这一题想起来。
 *
 * 参数：
 *   --set <file>      标注文件（默认 tools/eval-set.sample.jsonl）
 *   --memory <dir>    记忆库目录（默认按 XINGTUAN_* / 自动推导）
 *   --cov <n>         覆盖度门槛（默认 0.18，同 xingtuan_memory）
 *   --topk <n>        取前几条算命中（默认 3）
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describePaths, cooRootFromArgs } from './paths.mjs';

const argv = process.argv.slice(2);
const argOf = (name, dflt = '') => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
// 默认标注文件：优先 `eval-set.jsonl`（30 题回归集，由 make-eval-set.mjs 生成），
// 没有就退回随包发的 3 题 sample。以前用 `new URL(...).pathname`，路径里有空格
// （如 `D:\my work`）就会变成 `D:/my%20work/...` 打不开（2026-10-30 实测）。
const defaultSet = (() => {
  const full = fileURLToPath(new URL('./eval-set.jsonl', import.meta.url));
  return existsSync(full) ? full : fileURLToPath(new URL('./eval-set.sample.jsonl', import.meta.url));
})();
const setFile = argOf('--set', defaultSet);
const cov = Number(argOf('--cov', '0.18')) || 0.18;
const topK = Math.max(1, Math.min(10, Number(argOf('--topk', '3')) || 3));
const p = describePaths({ cooRoot: cooRootFromArgs(argv) });
const memoryDir = argOf('--memory', p.memoryDir);

const entriesFile = join(memoryDir, 'entries.jsonl');
if (!existsSync(entriesFile)) {
  console.error(`❌ 找不到记忆库：${entriesFile}`);
  console.error('   先让 Coo 跑一会儿（或 --memory 指到有 entries.jsonl 的目录）。');
  process.exit(1);
}
if (!existsSync(setFile)) {
  console.error(`❌ 找不到标注文件：${setFile}`);
  process.exit(1);
}

const SRC = new URL('../src/memory/', import.meta.url).href;
const { loadEntries } = await import(SRC + 'store.ts');
const { indexFor } = await import(SRC + 'search.ts');
const { recallReranked } = await import(SRC + 'rerank.ts');
const { readEdges } = await import(SRC + 'edges.ts');

const entries = loadEntries(entriesFile).filter((e) => !e.invalid && !e.hidden);
if (!entries.length) {
  console.error('❌ 记忆库是空的（有效条目 0 条）');
  process.exit(1);
}
// 图要用线上的那份（edges.jsonl 的 temporal/co）。以前只建 tag/ground 图，跟 world.ts 的
// indexFor(entries, edgeList()) 不是同一张图 —— 扩散那条通道等于没被测到。`--edges off` 可退回旧口径。
const edgesOn = argOf('--edges', 'on') !== 'off';
const edgesFile = join(memoryDir, 'edges.jsonl');
const { edges } = edgesOn && existsSync(edgesFile) ? readEdges(edgesFile) : { edges: [] };
const index = indexFor(entries, edges);

const rows = readFileSync(setFile, 'utf8')
  .split('\n')
  .map((l) => l.trim())
  .filter(Boolean)
  .map((l) => JSON.parse(l));

let hit = 0;
let rrSum = 0;
let precSum = 0;
let idRows = 0;
const t0 = Date.now();

console.log(`库：${entries.length} 条有效记忆   标注：${rows.length} 题   topK=${topK} covMin=${cov}   外部边=${edges.length}\n`);
for (const [i, r] of rows.entries()) {
  const rr = recallReranked(entries, r.query, { index, covMin: cov, cap: topK, stripEcho: false });
  const ids = new Set(r.expectIds || []);
  const text = String(r.expectText || '');
  let rank = -1;
  for (const [j, h] of rr.hits.entries()) {
    const hitId = ids.size ? ids.has(h.id) : true;
    const hitText = text ? String(h.text || '').includes(text) : true;
    if (hitId && hitText) { rank = j + 1; break; }
  }
  const got = rank > 0;
  if (got) { hit += 1; rrSum += 1 / rank; }
  if (ids.size) {
    idRows += 1;
    const matched = rr.hits.filter((h) => ids.has(h.id)).length;
    precSum += matched / Math.max(1, rr.hits.length);
  }
  const mark = got ? `✅ #${rank}` : '❌   ';
  const first = rr.hits[0] ? String(rr.hits[0].text).replace(/\s+/g, ' ').slice(0, 42) : '(无命中)';
  console.log(`${String(i + 1).padStart(2)}. ${mark}  「${r.query}」→ ${first}`);
}

const ms = Date.now() - t0;
console.log('\n──── 汇总 ────');
console.log(`命中率   ${hit}/${rows.length} = ${((hit / rows.length) * 100).toFixed(1)}%`);
console.log(`MRR      ${(rrSum / rows.length).toFixed(3)}`);
if (idRows) console.log(`精度     ${((precSum / idRows) * 100).toFixed(1)}%（仅对带 expectIds 的 ${idRows} 题）`);
console.log(`总耗时   ${ms} ms（平均 ${(ms / rows.length).toFixed(1)} ms/题）`);
console.log('\n提示：换 --cov 扫一遍（0.15 / 0.2 / 0.25 / 0.3）能看到命中率与误报的平衡点。');
