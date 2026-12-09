#!/usr/bin/env node
/**
 * make-eval-set.mjs —— 从真实记忆库生成 30 题回归集（一次性 / 库大变时可重跑）
 *
 *   node tools\make-eval-set.mjs                 # 写 tools\eval-set.jsonl
 *   node tools\make-eval-set.mjs --count 40      # 多来几题
 *   node tools\make-eval-set.mjs --dry           # 只打印，不写文件
 *
 * 为什么这么生成（而不是手写 30 句）：
 *   v4 作者自己的结论是「真正缺的是回归测试，不是系数数量」。回归集的职责是**冻结行为**：
 *   今天能召回的，明天改完代码还得能召回；而不是拿它当召回质量的绝对分数。
 *   所以这里从两处取材，全部用当前真实结果做「基准」：
 *     ① `retrieve.jsonl` 里真实出现过的问句（她真问过的说法）；
 *     ② 库里每条记忆自己造一句（取它最稀有的 2-gram 前后窗口）——只收「现在的 top1 就是它自己」的，
 *        避免把已经召不回来的题当成正确答案冻进去。
 *
 * 产出的是**基准**：第一次跑完命中率必然接近 100%，以后掉了才是信号。
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describePaths, cooRootFromArgs } from './paths.mjs';

const argv = process.argv.slice(2);
const argOf = (name, dflt = '') => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const count = Math.max(10, Math.min(80, Number(argOf('--count', '30')) || 30));
const dry = argv.includes('--dry');
const p = describePaths({ cooRoot: cooRootFromArgs(argv) });
const memoryDir = argOf('--memory', p.memoryDir);
const outFile = argOf('--out', join(dirname(fileURLToPath(import.meta.url)), 'eval-set.jsonl'));
const entriesFile = join(memoryDir, 'entries.jsonl');
if (!existsSync(entriesFile)) {
  console.error(`❌ 找不到记忆库：${entriesFile}`);
  process.exit(1);
}

const SRC = new URL('../src/memory/', import.meta.url).href;
const { loadEntries } = await import(SRC + 'store.ts');
const { indexFor } = await import(SRC + 'search.ts');
const { recallReranked, dfTable } = await import(SRC + 'rerank.ts');
const { queryForEntry, pickSample } = await import(SRC + 'selfrecall.ts');

const entries = loadEntries(entriesFile).filter((e) => !e.invalid && !e.hidden);
if (!entries.length) {
  console.error('❌ 记忆库是空的');
  process.exit(1);
}
const index = indexFor(entries);
const df = dfTable(entries);
const top1Of = (q) => {
  const rr = recallReranked(entries, q, { index, covMin: 0.18, cap: 2, stripEcho: false, poolTopK: 20 });
  return rr.hits[0] ? String(rr.hits[0].id) : '';
};

const rows = [];
const seen = new Set();
const push = (query, id, kind) => {
  const q = String(query || '').replace(/\s+/g, ' ').trim();
  if (!q || q.length < 4 || seen.has(q) || !id) return false;
  seen.add(q);
  rows.push({ query: q, expectIds: [String(id)], kind, note: 'frozen' });
  return true;
};

// ① 真实问句（她真问过的说法）
const retFile = join(memoryDir, 'retrieve.jsonl');
if (existsSync(retFile)) {
  const real = readFileSync(retFile, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter((r) => r && r.query && String(r.query).length >= 6 && String(r.query).length <= 48)
    .slice(-120)
    .reverse();
  for (const r of real) {
    if (rows.filter((x) => x.kind === 'real').length >= Math.round(count * 0.4)) break;
    const q = String(r.query).trim();
    if (/(https?:|\[[^\]]*\]|#\d{5,})/.test(q)) continue;
    if (!/[\p{Script=Han}]/u.test(q)) continue;
    const id = top1Of(q);
    if (id) push(q, id, 'real');
  }
}

// ② 记忆自己造题：只收「现在 top1 就是它自己」的，避免把已失效的检索冻成答案
const pool = pickSample(entries, Math.max(count * 6, 120), `eval-${new Date().toISOString().slice(0, 10)}`);
for (const e of pool) {
  if (rows.length >= count) break;
  const q = queryForEntry(e, df);
  if (!q || q.length < 4) continue;
  const id = top1Of(q);
  if (String(id) !== String(e.id)) continue;
  push(q, id, 'entry');
}

// ③ 还不够就放宽：用记忆正文前 10 个字当查询（仍然只收 top1 是自己的）
for (const e of entries) {
  if (rows.length >= count) break;
  const q = String(e.text || '').replace(/\s+/g, ' ').slice(0, 12);
  if (q.length < 4) continue;
  const id = top1Of(q);
  if (String(id) !== String(e.id)) continue;
  push(q, id, 'entry');
}

const body = rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
console.log(`库：${entries.length} 条  生成：${rows.length} 题（real ${rows.filter((r) => r.kind === 'real').length} / entry ${rows.filter((r) => r.kind === 'entry').length}）`);
console.log(rows.slice(0, 6).map((r) => `  ${r.query}`).join('\n'));
if (dry) {
  console.log('（--dry：不写文件）');
  process.exit(0);
}
if (rows.length < 10) {
  console.error(`❌ 只生成了 ${rows.length} 题（<10），库可能太小或检索全挂，先别覆盖`);
  process.exit(1);
}
writeFileSync(outFile, body, 'utf8');
console.log(`✓ 已写 ${outFile}（${rows.length} 题）`);
