#!/usr/bin/env node
/**
 * measure-mood.mjs —— 量「心情一致召回」这条通道值不值得开、系数该多大（只读）。
 *
 *   node tools\measure-mood.mjs --coo "D:\Apps\Coopanion"
 *   node tools\measure-mood.mjs --memory "<companion>\workspace\memory" --mood -0.6
 *
 * 背景（2026-10-30 晚）：AFT 的 mood-congruent recall —— 心情有方向时，情绪价同向的记忆
 * 更容易被想起。接进 search.ts 后必须回答两个问题，否则就是拍脑袋：
 *   1. 会不会打坏已经冻结的 30 题回归集（MRR 必须不掉）；
 *   2. 在真实问句上到底改了多少 top1 —— 改太多 = 这条通道盖过了词法相关度；
 *      改太少 = 等于没做。
 *
 * 输出：每个系数一行的对照表（0 = 现在线上的行为），以及「top1 变化里有多少是同向的」。
 * `--check` 模式：默认系数下回归集 MRR 掉超过 0.02 就 exit 1（拿来当回归闸）。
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
const hasFlag = (name) => argv.includes(name);
const p = describePaths({ cooRoot: cooRootFromArgs(argv) });
const memoryDir = argOf('--memory', p.memoryDir);

const entriesFile = join(memoryDir, 'entries.jsonl');
if (!existsSync(entriesFile)) {
  console.error(`❌ 找不到记忆库：${entriesFile}`);
  process.exit(1);
}

const SRC = new URL('../src/memory/', import.meta.url).href;
const { loadEntries } = await import(SRC + 'store.ts');
const { indexFor, search } = await import(SRC + 'search.ts');
const { recallReranked } = await import(SRC + 'rerank.ts');
const { loadEmotions, moodOf, moodDirection, DEFAULT_MOOD_WEIGHT } = await import(SRC + 'emotion.ts');

const entries = loadEntries(entriesFile).filter((e) => !e.invalid && !e.hidden);
const index = indexFor(entries);
const valenceById = new Map(entries.map((e) => [e.id, Number(e.valence) || 0]));

// ── 心情：默认按情绪台账算；--mood <v> 可强行指定（压测用）────────────────
const emotionsFile = join(memoryDir, 'emotions.jsonl');
const emoRecs = existsSync(emotionsFile) ? loadEmotions(emotionsFile, { limit: 400 }) : [];
const realMood = moodOf(emoRecs, Date.now(), { halfLifeHours: 8, windowHours: 48, labelCooldownMin: 40 });
const forced = argOf('--mood', '');
// 真实心情的方向按 world.moodCtxFor 同一口径（净值够大看净值，否则看主导词 ×0.6）
const realDirection = moodDirection(realMood);
const moodValence = forced !== '' ? Number(forced) : realDirection;
const moodIntensity = forced !== '' ? 1 : realMood.intensity;
const mood = { valence: moodValence, intensity: moodIntensity };

console.log(`库：${entries.length} 条有效记忆 · 情绪台账 ${emoRecs.length} 条 · 有情绪价的条目 ${entries.filter((e) => Number(e.valence)).length} 条`);
console.log(`心情：${realMood.tone}${realMood.label ? `（${realMood.label}）` : ''} · 净值 ${realMood.valence} / 主导词 ${realMood.labelValence} → 召回方向 ${realDirection}${forced !== '' ? `（--mood 强制成 ${moodValence}）` : ''}\n`);

// ── 问句：30 题回归集（带期望） + retrieve.jsonl 里真实自动回想 ────────────
const setFile = existsSync(argOf('--set', ''))
  ? argOf('--set', '')
  : fileURLToPath(new URL('./eval-set.jsonl', import.meta.url));
const setRows = existsSync(setFile)
  ? readFileSync(setFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  : [];
const realQueries = [];
const rl = join(memoryDir, 'retrieve.jsonl');
const seen = new Set(setRows.map((r) => r.query));
if (existsSync(rl)) {
  for (const l of readFileSync(rl, 'utf8').split('\n').filter(Boolean).slice(-200)) {
    try {
      const r = JSON.parse(l);
      if (r.trigger === 'auto' && r.query && !seen.has(r.query)) { seen.add(r.query); realQueries.push(r.query); }
    } catch { /* 坏行跳过 */ }
  }
}
if (!setRows.length && !realQueries.length) {
  console.error('❌ 没有可用的问句（缺 eval-set.jsonl 且 retrieve.jsonl 为空）');
  process.exit(1);
}

const sign = (v) => (v > 0 ? 1 : v < 0 ? -1 : 0);

/** 一套系数下的全部量测。 */
function run(weight) {
  // ① 回归集：按 eval.mjs 同口径（covMin 0.18 / cap 3 / stripEcho false）
  let hit = 0;
  let rrSum = 0;
  for (const r of setRows) {
    const rr = recallReranked(entries, r.query, {
      index, covMin: 0.18, cap: 3, stripEcho: false,
      mood: weight > 0 ? mood : undefined, moodWeight: weight,
    });
    const ids = new Set(r.expectIds || []);
    const text = String(r.expectText || '');
    let rank = -1;
    for (const [j, h] of rr.hits.entries()) {
      const hitId = ids.size ? ids.has(h.id) : true;
      const hitText = text ? String(h.text || '').includes(text) : true;
      if (hitId && hitText) { rank = j + 1; break; }
    }
    if (rank > 0) { hit += 1; rrSum += 1 / rank; }
  }
  // ② 真实问句：top1 变化 + 加成命中数
  let changed = 0;
  let congruent = 0;
  let biasedHits = 0;
  let hitTotal = 0;
  const rows = [];
  for (const q of realQueries) {
    const base = search(entries, q, { index, topK: 4 });
    const on = search(entries, q, { index, topK: 4, mood: weight > 0 ? mood : undefined, moodWeight: weight });
    if (!base.length || !on.length) continue;
    biasedHits += on.filter((h) => h.moodBias !== 1).length;
    hitTotal += on.length;
    const same = base[0].id === on[0].id;
    if (!same) {
      changed += 1;
      const bv = sign(valenceById.get(on[0].id) ?? 0);
      if (bv !== 0 && bv === sign(moodValence)) congruent += 1;
      rows.push(`    · 「${q.slice(0, 20)}」 ${base[0].text.slice(0, 18)} → ${on[0].text.slice(0, 18)}`);
    }
  }
  return { weight, hit, mrr: setRows.length ? rrSum / setRows.length : 0, changed, congruent, rows, biasedHits, hitTotal };
}

const weights = [...new Set((argOf('--weights', '') || `0,0.05,0.1,${DEFAULT_MOOD_WEIGHT},0.2,0.3`)
  .split(',').map((s) => Number(s)).filter((n) => Number.isFinite(n) && n >= 0))];
const results = weights.map(run);

console.log('系数  回归集            MRR    真实问句 top1 变化   变化里同向   带心情偏置的命中');
for (const r of results) {
  const setStr = setRows.length ? `${r.hit}/${setRows.length}` : '—';
  const changeStr = realQueries.length ? `${r.changed}/${realQueries.length}` : '—';
  const congStr = r.changed ? `${r.congruent}/${r.changed}` : '—';
  console.log(`${String(r.weight).padEnd(5)} ${setStr.padEnd(16)} ${r.mrr.toFixed(3).padEnd(7)} ${changeStr.padEnd(20)} ${congStr.padEnd(13)} ${r.biasedHits}/${r.hitTotal}`);
}

const base = results.find((r) => r.weight === 0);
const def = results.find((r) => r.weight === DEFAULT_MOOD_WEIGHT) ?? results[results.length - 1];
if (def && def.rows.length) {
  console.log(`\n默认系数 ${def.weight} 下改掉的 top1（${def.rows.length} 条）：`);
  for (const line of def.rows.slice(0, 12)) console.log(line);
}
if (base && def) {
  const drop = base.mrr - def.mrr;
  console.log(`\n回归集 MRR：系数 0 → ${base.mrr.toFixed(3)} · 默认 ${def.weight} → ${def.mrr.toFixed(3)}（变化 ${(drop >= 0 ? '-' : '+') + Math.abs(drop).toFixed(3)}）`);
  if (hasFlag('--check') && drop > 0.02) {
    console.log('\n❌ 心情一致召回把冻结的回归集打坏了（MRR 掉超过 0.02）。把 emotion.recallWeight 调小或设 0。');
    process.exit(1);
  }
  if (def.changed === 0 && realQueries.length > 0 && Math.abs(moodValence) >= 0.15) {
    console.log('ℹ️ 真实问句 top1 一条没变：要么这个系数确实只是近分差先验，要么库里的情绪价太少（老条目不回填）。');
  }
}
if (!hasFlag('--check')) {
  console.log('\n提示：想看最坏情况用 `--mood -0.8` / `--mood 0.8`；这条通道的验收标准是 MRR 不掉、且变化只发生在近分差。');
}
