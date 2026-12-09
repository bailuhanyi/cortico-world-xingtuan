#!/usr/bin/env node
/**
 * embed.mjs —— 语义兜底通道的工具：看状态 / 补向量 / 跑「换个说法」对照。
 *
 *   node tools\embed.mjs --coo "D:\Apps\Coopanion"            # 状态
 *   node tools\embed.mjs --coo ... --backfill                      # 给缺向量的条目补算
 *   node tools\embed.mjs --coo ... --check                         # 内置 6 条「换个说法」对照
 *   node tools\embed.mjs --coo ... --check --set tools\paraphrase.jsonl
 *
 * `--check` 只读：不会写 entries / 不会动索引。
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describePaths, cooRootFromArgs } from './paths.mjs';

const argv = process.argv.slice(2);
const argOf = (name, dflt = '') => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const has = (name) => argv.includes(name);

const p = describePaths({ cooRoot: cooRootFromArgs(argv) });
const memoryDir = argOf('--memory', p.memoryDir);

const SRC = new URL('../src/memory/', import.meta.url).href;
const { loadEntries } = await import(SRC + 'store.ts');
const { indexFor } = await import(SRC + 'search.ts');
const { recallReranked, coverageOf } = await import(SRC + 'rerank.ts');
const { readEdges } = await import(SRC + 'edges.ts');
const { embedStatus, ensureEmbedder } = await import(SRC + 'embed.ts');
const { backfillVectors, loadVectorCount, semanticRescue, SEMANTIC_MIN_COS, SEMANTIC_WEAK_COV, vectorFile } =
  await import(SRC + 'semantic.ts');

const entries = loadEntries(join(memoryDir, 'entries.jsonl')).filter((e) => !e.invalid && !e.hidden);
const { edges } = existsSync(join(memoryDir, 'edges.jsonl')) ? readEdges(join(memoryDir, 'edges.jsonl')) : { edges: [] };
const index = indexFor(entries, edges);

const st = embedStatus();
console.log(`记忆库：${memoryDir}（${entries.length} 条有效）`);
console.log(`模型目录：${st.dir}`);
console.log(`模型状态：${st.available ? '已加载' : st.error || '未加载'}`);
console.log(`向量文件：${vectorFile(memoryDir)}（${loadVectorCount(memoryDir)} 条）`);

if (has('--backfill')) {
  const ok = await ensureEmbedder();
  if (!ok) {
    console.error(`❌ 模型加载失败：${embedStatus().error}`);
    process.exit(2);
  }
  const r = await backfillVectors(entries, memoryDir, {
    batch: 16,
    onProgress: (done, total) => console.log(`  补向量 ${done}/${total}`),
  });
  console.log(`✓ 向量 ${r.total} 条（本次补 ${r.added}，仍缺 ${r.missing}）${r.failed ? `；${r.failed}` : ''}`);
  process.exit(0);
}

if (has('--check')) {
  const ok = await ensureEmbedder();
  if (!ok) {
    console.error(`❌ 模型加载失败：${embedStatus().error}`);
    process.exit(2);
  }
  const builtin = [
    ['谁送的那根草', '狗尾巴草'],
    ['他们为啥吵架', '吵架'],
    ['她说过想吃啥', '吃'],
    ['那个唱歌的活动', '点歌'],
    ['他被吓到的那次', '害怕'],
    ['她抱怨过被领导盯着的事', '领导'],
  ];
  const setFile = argOf('--set', '');
  let rows = builtin;
  if (setFile && existsSync(setFile)) {
    rows = readFileSync(setFile, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .map((l) => {
        const r = JSON.parse(l);
        return [String(r.query), String(r.expectText || r.hint || '')];
      });
  }
  let lexHit = 0;
  let semHit = 0;
  console.log('\n词面 vs 语义（top1 是否含期望词）');
  for (const [q, hint] of rows) {
    const rr = recallReranked(entries, q, { index, covMin: 0.18, cap: 2, stripEcho: true });
    const sem = await semanticRescue(entries, q, { memoryDir, topK: 3 });
    const lexOk = hint ? rr.hits.some((h) => String(h.text).includes(hint)) : true;
    const semOk = sem ? sem.hits.some((h) => String(h.text).includes(hint)) : false;
    if (lexOk) lexHit += 1;
    if (semOk) semHit += 1;
    const cov = rr.hits[0] ? coverageOf(entries, String(rr.hits[0].text), q).toFixed(2) : '0.00';
    console.log(`\n「${q}」期望含「${hint}」  词面 cov=${cov} ${lexOk ? '✅' : '❌'}`);
    console.log(`  词面：${rr.hits.map((h) => String(h.text).slice(0, 34)).join(' | ') || '(空)'}`);
    console.log(`  语义：${sem ? sem.hits.map((h) => `[cos ${h.final.toFixed(3)}] ${String(h.text).slice(0, 30)}`).join(' | ') || '(不够像)' : '(通道不可用)'} ${semOk ? '✅' : ''}`);
  }
  console.log(`\n词面命中 ${lexHit}/${rows.length} · 语义命中 ${semHit}/${rows.length}（阈值 cos ≥ ${SEMANTIC_MIN_COS}，主路弱线 cov < ${SEMANTIC_WEAK_COV}）`);
  process.exit(0);
}
