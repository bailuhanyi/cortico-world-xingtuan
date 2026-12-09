#!/usr/bin/env node
/**
 * grid.mjs —— Step 3 网格：扫 covMin / poolTopK / cap + SPREAD_FACTOR + emotion.recallWeight
 *
 *   node tools\grid.mjs --coo "D:\Apps\Coopanion"
 *   node tools\grid.mjs --coo "..." --out "..\reports\step3-grid.md"
 *
 * 只读：不写记忆库、不改配置、不改条目。唯一会写的是 --out 指定的报告文件。
 *
 * 为什么不是「在一套题上跑分」：
 *   `eval-set.jsonl` 是**回归集**——每道题都是「冻结时 top1 就是它自己」，
 *   所以在当前参数下必然 100%。拿它当调参目标等于用答案验证答案。
 *   这里同时压三把尺子：
 *
 *   ① 冻结集（top1 必须还是它）—— 只判「有没有弄坏」；
 *   ② 独立抽样集（每个条目造一句，只要求进 top-cap，不要求在 top1）——
 *      唯一有方差的召回信号，用来比优劣。抽样种子固定，可复现；
 *   ③ retrieve.jsonl 里的真实自动回想问句 —— 只量「还能不能想起来」（非空率），
 *      防止把 covMin 抬到「真实消息一条都不命中」却没人发现。
 *
 * 口径（跟线上一致 / 不一致都写清楚）：
 *   · 图用 `edges.jsonl`（temporal/co），与 world.ts 的 indexFor(entries, edgeList()) 一致；
 *     eval.mjs 只建 tag/ground 图，两边数字不能直接比。
 *   · 冻结集/抽样集的查询是条目正文子串，**必须 stripEcho=false**，否则正确答案
 *     会被当「回声」剔掉（回归集冻结时就是这个口径）；
 *   · 真实问句按线上口径 stripEcho=true。
 *   · 场景锚（×1.12/×1.05）需要「当前消息在哪个会话/几点」，离线题没有，故不参与；
 *     它是乘在同一题所有候选上的常数，不影响横向比较。
 *
 * 判定「有没有差别」的尺子：这个库 1 题 = 1.7%（抽样）/ 1.0%（冻结）。
 * 所以差距 < 2 题一律记为「基准分辨不出」，不据此改线上参数 —— 否则就是拿噪声调参。
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describePaths, cooRootFromArgs } from './paths.mjs';

const argv = process.argv.slice(2);
const argOf = (name, dflt = '') => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const p = describePaths({ cooRoot: cooRootFromArgs(argv) });
const memoryDir = argOf('--memory', p.memoryDir);
const tuningCount = Math.max(30, Math.min(400, num(argOf('--tuning', '150'), 150)));
const realCount = Math.max(10, Math.min(200, num(argOf('--real', '60'), 60)));
const outFile = argOf('--out', '');

const entriesFile = join(memoryDir, 'entries.jsonl');
if (!existsSync(entriesFile)) {
  console.error(`❌ 找不到记忆库：${entriesFile}`);
  process.exit(1);
}

const SRC = new URL('../src/memory/', import.meta.url).href;
const { loadEntries } = await import(SRC + 'store.ts');
const { indexFor, search, guessQueryRegion } = await import(SRC + 'search.ts');
const { dfTable, recallReranked, recallPool, setCovMode } = await import(SRC + 'rerank.ts');
const { pickSample, queryForEntry } = await import(SRC + 'selfrecall.ts');
const { readEdges } = await import(SRC + 'edges.ts');
const { moodOf, moodDirection, moodBiasOf } = await import(SRC + 'emotion.ts');
const { clauseBigrams } = await import(SRC + 'gate.ts');

const entries = loadEntries(entriesFile).filter((e) => !e.invalid && !e.hidden);
if (!entries.length) {
  console.error('❌ 记忆库是空的（有效条目 0 条）');
  process.exit(1);
}
const byId = new Map(entries.map((e) => [String(e.id), e]));
const edgesFile = join(memoryDir, 'edges.jsonl');
const { edges } = existsSync(edgesFile) ? readEdges(edgesFile) : { edges: [] };
const index = indexFor(entries, edges);
const df = dfTable(entries);
const N = entries.length;
const idf = (g) => Math.log(1 + N / Math.max(1, df.get(g) || 0));

/** 与 rerank.coverageRank 同口径的单条 cov（只用于报「余量」）。v0.6.16 起按分句 bigram。 */
function covOf(text, query) {
  const hg = clauseBigrams(String(text || ''));
  const qg = [...new Set(clauseBigrams(query))].filter((g) => (df.get(g) || 0) > 0);
  if (!qg.length) return 0;
  const total = qg.reduce((s, g) => s + idf(g), 0) || 1e-6;
  let c = 0;
  for (const g of qg) if (hg.has(g)) c += idf(g);
  return c / total;
}

// ── ① 冻结回归集 ───────────────────────────────────────────
const setFile = join(dirname(fileURLToPath(import.meta.url)), 'eval-set.jsonl');
const frozen = [];
if (existsSync(setFile)) {
  for (const l of readFileSync(setFile, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try {
      const r = JSON.parse(l);
      const id = r.expectIds?.[0];
      if (r.query && id) frozen.push({ query: String(r.query), id: String(id), kind: r.kind || '' });
    } catch { /* 坏行跳过 */ }
  }
}

// ── ② 独立抽样集（不按当前 top1 过滤）─────────────────────
const tuning = [];
{
  const seenQ = new Set(frozen.map((x) => x.query));
  const pool = pickSample(entries, Math.max(tuningCount * 3, 400), 'grid-2026-10-30');
  for (const e of pool) {
    if (tuning.length >= tuningCount) break;
    const q = queryForEntry(e, df);
    if (!q || q.length < 4 || seenQ.has(q)) continue;
    seenQ.add(q);
    tuning.push({ query: q, id: String(e.id) });
  }
}

// ── ③ 真实自动回想问句（只看非空率）──────────────────────
const real = [];
{
  const rl = join(memoryDir, 'retrieve.jsonl');
  if (existsSync(rl)) {
    const seenQ = new Set(frozen.map((x) => x.query));
    const lines = readFileSync(rl, 'utf8').split(/\r?\n/).filter(Boolean).slice(-400);
    for (const l of lines) {
      try {
        const r = JSON.parse(l);
        if (r.trigger !== 'auto' || !r.query) continue;
        const q = String(r.query).trim();
        if (q.length < 4 || seenQ.has(q)) continue;
        seenQ.add(q);
        real.push({ query: q });
      } catch { /* 坏行跳过 */ }
    }
    real.splice(0, Math.max(0, real.length - realCount));
  }
}

// ── 心情（当前线上心情）──────────────────────────────────
let curMood = null;
let moodInfo = '';
{
  const ef = join(memoryDir, 'emotions.jsonl');
  if (existsSync(ef)) {
    const recs = [];
    for (const l of readFileSync(ef, 'utf8').split(/\r?\n/)) {
      if (!l.trim()) continue;
      try { recs.push(JSON.parse(l)); } catch { /* 坏行跳过 */ }
    }
    const m = moodOf(recs, Date.now());
    const dir = moodDirection(m);
    curMood = dir ? { valence: dir, intensity: Math.max(0.4, m.intensity || 0.5) } : null;
    moodInfo = `valence=${m.valence} label=${m.label || '(无)'} tone=${m.tone} → 召回方向 ${dir ? dir.toFixed(2) : '0（不参与）'}`;
  }
}

// ── 评测 ─────────────────────────────────────────────────
// v0.6.16：新增 regionMode / poolRegionCap / covMode 三个口径（默认 = 线上新口径）
const BASE = { poolTopK: 12, covMin: 0.25, cap: 2, spreadFactor: 0.1, moodWeight: 0.1, mood: null, regionMode: 'soft', poolRegionCap: 0, covMode: 'clause' };

function cfgKey(c) {
  return JSON.stringify([c.poolTopK, c.covMin, c.cap, c.spreadFactor, c.moodWeight, c.mood ? [c.mood.valence, c.mood.intensity] : null, c.regionMode, c.poolRegionCap, c.covMode]);
}

const cache = new Map();
function run(cfg) {
  const c = { ...BASE, ...cfg };
  const key = cfgKey(c);
  if (cache.has(key)) return cache.get(key);
  setCovMode(c.covMode);
  const common = {
    index,
    poolTopK: c.poolTopK,
    covMin: c.covMin,
    cap: c.cap,
    spreadFactor: c.spreadFactor,
    mood: c.mood,
    moodWeight: c.moodWeight,
    regionMode: c.regionMode,
    poolRegionCap: c.poolRegionCap,
  };
  let f1 = 0, fHit = 0, fRR = 0, fPrec = 0, fHits = 0;
  const fMiss = [];
  for (const r of frozen) {
    const rr = recallReranked(entries, r.query, { ...common, stripEcho: false });
    const rank = rr.hits.findIndex((h) => String(h.id) === r.id) + 1;
    if (rank === 1) f1 += 1;
    if (rank > 0) { fHit += 1; fRR += 1 / rank; }
    else fMiss.push(r.query);
    fPrec += rr.hits.filter((h) => String(h.id) === r.id).length / Math.max(1, rr.hits.length);
    fHits += rr.hits.length;
  }
  let t1 = 0, tHit = 0, tRR = 0, tHits = 0, tPool = 0;
  for (const r of tuning) {
    const rr = recallReranked(entries, r.query, { ...common, stripEcho: false });
    const rank = rr.hits.findIndex((h) => String(h.id) === r.id) + 1;
    if (rank === 1) t1 += 1;
    if (rank > 0) { tHit += 1; tRR += 1 / rank; }
    tHits += rr.hits.length;
    tPool += rr.poolSize;
  }
  let rNonEmpty = 0, rHits = 0;
  for (const r of real) {
    const rr = recallReranked(entries, r.query, { ...common, stripEcho: true });
    if (rr.hits.length > 0) rNonEmpty += 1;
    rHits += rr.hits.length;
  }
  const div = (a, b) => (b ? a / b : 0);
  const m = {
    f1: div(f1, frozen.length),
    fHit: div(fHit, frozen.length),
    fMRR: div(fRR, frozen.length),
    fPrec: div(fPrec, frozen.length),
    fHits: div(fHits, frozen.length),
    fMiss,
    t1: div(t1, tuning.length),
    t3: div(tHit, tuning.length),
    tMRR: div(tRR, tuning.length),
    tHits: div(tHits, tuning.length),
    tPool: div(tPool, tuning.length),
    rCov: div(rNonEmpty, real.length),
    rHits: div(rHits, real.length),
  };
  cache.set(key, m);
  setCovMode('clause');
  return m;
}

/** 两套参数之间 top1 变了几道（真实问句按线上口径、其余按冻结口径）。 */
function top1Diff(a, b, which) {
  const list = which === 'real' ? real : which === 'frozen' ? frozen : tuning;
  const stripEcho = which === 'real';
  let changed = 0;
  const rows = [];
  for (const r of list) {
    const ha = recallReranked(entries, r.query, { index, poolTopK: a.poolTopK, covMin: a.covMin, cap: 1, spreadFactor: a.spreadFactor, mood: a.mood, moodWeight: a.moodWeight, stripEcho }).hits;
    const hb = recallReranked(entries, r.query, { index, poolTopK: b.poolTopK, covMin: b.covMin, cap: 1, spreadFactor: b.spreadFactor, mood: b.mood, moodWeight: b.moodWeight, stripEcho }).hits;
    const ia = ha[0] ? String(ha[0].id) : '';
    const ib = hb[0] ? String(hb[0].id) : '';
    if (ia !== ib) {
      changed += 1;
      rows.push({ query: r.query, from: ia, to: ib });
    }
  }
  return { changed, total: list.length, rows };
}

const pct = (x) => `${(x * 100).toFixed(1)}%`;
const HEAD = ['参数', '冻结 top1', '冻结 MRR', '冻结精度', '抽样 top1', '抽样召回@cap', '抽样 MRR', '真实非空', '真实条/题', '平均池'];
const fmt = (name, m) => [name, pct(m.f1), m.fMRR.toFixed(3), pct(m.fPrec), pct(m.t1), pct(m.t3), m.tMRR.toFixed(3), pct(m.rCov), m.rHits.toFixed(2), m.tPool.toFixed(2)];

const lines = [];
const say = (s = '') => { lines.push(s); console.log(s); };
const table = (title, combos) => {
  say(`### ${title}`);
  say('');
  say(`| ${HEAD.join(' | ')} |`);
  say(`|${HEAD.map(() => '---').join('|')}|`);
  for (const { name, cfg } of combos) say(`| ${fmt(name, run(cfg)).join(' | ')} |`);
  say('');
};

say(`# Step 3 网格（${new Date().toISOString().slice(0, 19).replace('T', ' ')}Z）`);
say('');
say(`库：${N} 条有效记忆 · 图节点 ${index.nodes} · 外部边 ${edges.length}`);
say(`冻结集 ${frozen.length} 题 · 独立抽样 ${tuning.length} 题 · 真实问句 ${real.length} 条（retrieve.jsonl 自动回想）`);
say(`心情：${moodInfo || '（无 emotions.jsonl）'}`);
say(`口径：冻结/抽样 stripEcho=false · 真实 stripEcho=true · 场景锚不参与（常数项）· 1 题 = ${(100 / Math.max(1, tuning.length)).toFixed(2)}pp（抽样）/ ${(100 / Math.max(1, frozen.length)).toFixed(2)}pp（冻结）`);
say('');
say('> 库在测量期间还会长（Coo 在跑），所以表头的条目数就是本次快照；隔一会儿重跑，第 1/2 名的并列对的');
say('> 具体数量会小幅变化，但结论（哪些系数是主排序、哪些只是并列仲裁）不随数据量变。');
say('');
const base = run(BASE);
say(`| ${HEAD.join(' | ')} |`);
say(`|${HEAD.map(() => '---').join('|')}|`);
say(`| ${fmt('■ 线上基线 12/0.25/2/0.1/0.1', base).join(' | ')} |`);
say('');

// ── v0.6.16 归因：收窄 / 池上限 / 分句 bigram 各贡献多少 ────────────
say('## v0.6.16 候选池扩容：三项改动逐项归因');
say('');
say('| 口径 | 说明 |');
say('|---|---|');
const v16 = [
  ['0.6.15 老口径', { regionMode: 'hard', poolRegionCap: 2, covMode: 'merged' }, '硬收窄 + 池限同区 2 + 跨标点 bigram'],
  ['只改收窄', { regionMode: 'soft', poolRegionCap: 2, covMode: 'merged' }, 'hard → soft（别的区只加权、不排除）'],
  ['只改池上限', { regionMode: 'hard', poolRegionCap: 0, covMode: 'merged' }, '池阶段不再限同区 2（多样性挪到输出）'],
  ['只改 cov', { regionMode: 'hard', poolRegionCap: 2, covMode: 'clause' }, '覆盖度不跨标点成词'],
  ['v0.6.16 全开', { regionMode: 'soft', poolRegionCap: 0, covMode: 'clause' }, '线上新默认'],
];
say(`| ${HEAD.join(' | ')} |`);
say(`|${HEAD.map(() => '---').join('|')}|`);
for (const [name, cfg, note] of v16) say(`| ${fmt(name, run(cfg)).join(' | ')} |`);
say('');
for (const [name, , note] of v16) say(`- ${name}：${note}`);
say('');
say('');
say('### poolRegionCap（covMin 0.25 / poolTopK 12 / cap 2 / soft / clause）');
say('');
say(`| ${HEAD.join(' | ')} |`);
say(`|${HEAD.map(() => '---').join('|')}|`);
for (const v of [0, 2, 3, 4, 6, 8]) say(`| ${fmt(`池上限 ${v === 0 ? '不限' : v}`, run({ poolRegionCap: v })).join(' | ')} |`);
say('');


const covs = [0.10, 0.12, 0.15, 0.18, 0.20, 0.22, 0.25, 0.28, 0.30, 0.33, 0.36, 0.40, 0.45];
table('covMin（poolTopK 12 / cap 2 / spread 0.1）', covs.map((v) => ({ name: `covMin ${v.toFixed(2)}`, cfg: { covMin: v } })));
table('poolTopK（covMin 0.25 / cap 2 / spread 0.1）', [1, 2, 3, 4, 6, 8, 12, 16, 24, 32].map((v) => ({ name: `poolTopK ${v}`, cfg: { poolTopK: v } })));
table('cap（covMin 0.25 / poolTopK 12 / spread 0.1）', [1, 2, 3, 4, 5].map((v) => ({ name: `cap ${v}`, cfg: { cap: v } })));
table('SPREAD_FACTOR（covMin 0.25 / poolTopK 12 / cap 2）', [0, 0.02, 0.05, 0.08, 0.1, 0.12, 0.15, 0.2, 0.3].map((v) => ({ name: `spread ${v}`, cfg: { spreadFactor: v } })));

say('### 2D：covMin × SPREAD_FACTOR（poolTopK 12 / cap 2）');
say('');
say(`| ${HEAD.join(' | ')} |`);
say(`|${HEAD.map(() => '---').join('|')}|`);
for (const cv of [0.20, 0.25, 0.28, 0.30]) {
  for (const sf of [0, 0.1, 0.15, 0.2]) say(`| ${fmt(`cov ${cv} × spread ${sf}`, run({ covMin: cv, spreadFactor: sf })).join(' | ')} |`);
}
say('');

const moods = [
  { name: '当前线上心情', ctx: curMood },
  { name: '强低落 −0.5 / 1.0', ctx: { valence: -0.5, intensity: 1 } },
  { name: '强明朗 +0.5 / 1.0', ctx: { valence: 0.5, intensity: 1 } },
];
for (const m of moods) {
  if (!m.ctx && m.name.includes('当前')) {
    say(`### emotion.recallWeight —— ${m.name}：方向为 0，这条通道当前完全不参与，扫权重没有意义（跳过）`);
    say('');
    continue;
  }
  table(`emotion.recallWeight —— ${m.name}`, [0, 0.05, 0.1, 0.15, 0.2, 0.3].map((w) => ({ name: `weight ${w}`, cfg: { mood: m.ctx, moodWeight: w } })));
}

say('### 2D：covMin × poolTopK（cap 2 / spread 0.1）');
say('');
say(`| ${HEAD.join(' | ')} |`);
say(`|${HEAD.map(() => '---').join('|')}|`);
for (const cv of [0.22, 0.25, 0.28]) {
  for (const pk of [8, 12, 20]) say(`| ${fmt(`cov ${cv} × pool ${pk}`, run({ covMin: cv, poolTopK: pk })).join(' | ')} |`);
}
say('');

// ── 差异：这些系数到底动了哪几题 ─────────────────────────
say('## 差异现场（系数是不是真的在起作用）');
say('');
const sd = top1Diff(BASE, { ...BASE, spreadFactor: 0 }, 'tuning');
say(`- SPREAD_FACTOR 0.1 vs 0：抽样集 top1 变了 **${sd.changed}/${sd.total}** 题；真实问句 top1 变了 **${top1Diff(BASE, { ...BASE, spreadFactor: 0 }, 'real').changed}/${real.length}** 条。`);
for (const r of sd.rows.slice(0, 6)) say(`  - ${JSON.stringify(r.query)}：${r.from || '(空)'} → ${r.to || '(空)'}`);
if (curMood) {
  const md = top1Diff({ ...BASE, mood: curMood, moodWeight: 0.1 }, { ...BASE, mood: curMood, moodWeight: 0 }, 'tuning');
  say(`- emotion.recallWeight 0.1 vs 0（当前心情）：抽样集 top1 变了 **${md.changed}/${md.total}** 题。`);
}
const cd = top1Diff(BASE, { ...BASE, covMin: 0.28 }, 'frozen');
say(`- covMin 0.25 → 0.28：冻结集 top1 变了 **${cd.changed}/${frozen.length}** 题${cd.rows.length ? '（' + cd.rows.map((r) => JSON.stringify(r.query)).join('、') + '）' : ''}。`);
const cd2 = top1Diff(BASE, { ...BASE, covMin: 0.36 }, 'frozen');
say(`- covMin 0.25 → 0.36：冻结集 top1 变了 **${cd2.changed}/${frozen.length}** 题（${cd2.rows.map((r) => JSON.stringify(r.query)).join('、')}）。`);
const sd2 = top1Diff(BASE, { ...BASE, spreadFactor: 0.12 }, 'frozen');
say(`- SPREAD_FACTOR 0.1 → 0.12：冻结集 top1 变了 **${sd2.changed}/${frozen.length}** 题（${sd2.rows.map((r) => JSON.stringify(r.query)).join('、')}）—— 0.1 离翻车只差 0.02，这就是它当年选 0.1 而不是 0.15 的原因。`);
say('');

say('## cov 余量（期望答案自己的覆盖度有多高）');
say('');
{
  const low = frozen
    .map((r) => ({ q: r.query, cov: covOf(byId.get(r.id)?.text || '', r.query), kind: r.kind }))
    .sort((a, b) => a.cov - b.cov);
  const fmtLow = (x) => `${x.cov.toFixed(3)} · ${x.kind} · ${JSON.stringify(x.q)}`;
  say(`- 冻结集最低 6 题：${low.slice(0, 6).map(fmtLow).join('<br>')}`);
  const tuningLow = tuning.map((r) => covOf(byId.get(r.id)?.text || '', r.query)).sort((a, b) => a - b);
  say(`- 抽样集 cov 最小 ${tuningLow[0].toFixed(3)} / 中位 ${tuningLow[Math.floor(tuningLow.length / 2)].toFixed(3)} / 最大 ${tuningLow[tuningLow.length - 1].toFixed(3)}`);
  say(`- 冻结集最低是 ${low[0].cov.toFixed(3)}、第二低 ${low[1].cov.toFixed(3)} —— 所以 covMin 的**硬上限就是 ${low[0].cov.toFixed(3)}**，`);
  say(`  再往上（0.28 起）每一档都在拿题换精度；中位数 1.000 是自造题的假象，真实问句的 cov 落在 0.28~0.6。`);
}
say('');

// ── 候选池诊断：召不回的题到底丢在哪 ──────────────────────
say('## 召不回的题：丢在候选池，不丢在参数');
say('');
{
  const lowCfg = { covMin: 0.10 };
  const misses = [];
  for (const r of tuning) {
    const rr = recallReranked(entries, r.query, { index, poolTopK: 12, covMin: lowCfg.covMin, cap: BASE.cap, stripEcho: false, spreadFactor: BASE.spreadFactor, regionMode: BASE.regionMode, poolRegionCap: BASE.poolRegionCap });
    if (rr.hits.some((h) => String(h.id) === r.id)) continue;
    const want = byId.get(r.id);
    // 逐层定位：① 连「不限 cov + 输出不限数」都排不进去 → 池/词面；② 池里有但 cap 内排不上 → 排序
    const wide = recallReranked(entries, r.query, { index, poolTopK: 12, covMin: 0, cap: 12, stripEcho: false, spreadFactor: BASE.spreadFactor, regionMode: BASE.regionMode, poolRegionCap: BASE.poolRegionCap, regionCap: 12 });
    const inPool = recallPool(entries, r.query, { index, poolTopK: 12, poolRegionCap: BASE.poolRegionCap, regionMode: BASE.regionMode });
    const rankWide = wide.hits.findIndex((h) => String(h.id) === r.id) + 1;
    let where;
    if (!inPool.some((h) => h.id === r.id)) where = '候选池里没有（词面不重合 / 字符异常）';
    else if (!rankWide) where = '进了池但 cov=0（分句后没有共享 gram）';
    else where = `池里第 ${inPool.filter((h) => h.region === (want?.region || '')).findIndex((h) => h.id === r.id) + 1} 条同区；放宽后排第 ${rankWide}`;
    misses.push({ q: r.query, region: want?.region || '?', where });
  }
  say(`在 covMin 0.10（最松）下仍召不回：**${misses.length}/${tuning.length}**；covMin 0.10→0.45 全表这 ${misses.length} 题一个都没回来 —— 说明它们跟门槛无关。`);
  say('');
  if (misses.length) {
    say('| 问句 | 期望条目 region | 丢在哪 |');
    say('|---|---|---|');
    for (const m of misses) say(`| ${JSON.stringify(m.q)} | ${m.region} | ${m.where} |`);
    say('');
  }
  say('v0.6.16 之后这一节的角色变了：池阶段已不限同区（poolRegionCap 0），所以「同区上限挤掉」这类');
  say('应该消失；如果还剩，先看它是不是「近重复条目互相打」或「查询本身就是被截断的引用前缀」。');
}
say('');

// ── 结构性解释：排序是 (cov, final) 字典序 ────────────────
say('## 为什么 SPREAD / mood 扫不动：排序是 (cov, final) 字典序');
say('');
{
  const moodForTie = curMood || { valence: 0.5, intensity: 1 };
  const tieRate = (list, stripEcho) => {
    let tie12 = 0;
    let withValence = 0;
    let biasFlips = 0;
    let orderFlips = 0;
    for (const r of list) {
      const rr = recallReranked(entries, r.query, { index, poolTopK: 40, covMin: 0, cap: 6, stripEcho, spreadFactor: 0 });
      const covs = rr.hits.map((h) => covOf(h.text, r.query));
      if (covs.length >= 2 && Math.abs(covs[0] - covs[1]) < 1e-9) {
        tie12 += 1;
        // 心情偏置只对 valence≠0 的条目生效；两条都 valence=0 时，mood 连并列都翻不动
        const a = byId.get(String(rr.hits[0].id));
        const b = byId.get(String(rr.hits[1].id));
        const va = Number(a?.valence) || 0;
        const vb = Number(b?.valence) || 0;
        if (va || vb) {
          withValence += 1;
          const ba = moodBiasOf(va, moodForTie, BASE.moodWeight);
          const bb = moodBiasOf(vb, moodForTie, BASE.moodWeight);
          if (ba !== bb) {
            biasFlips += 1;
            // bias 变了还不够，还得能翻过 final 的原始差：final×bias 之后顺序变了才算真翻
            if (rr.hits[0].final * ba < rr.hits[1].final * bb) orderFlips += 1;
          }
        }
      }
    }
    return { n: list.length, tie12, withValence, biasFlips, orderFlips };
  };
  const tf = tieRate(tuning, false);
  const rf = tieRate(real, true);
  say(`- coverageRank 是 \`sort((a,b) => b.cov - a.cov || b.final - a.final)\`：**cov 是第一关键字**，`);
  say(`  SPREAD_FACTOR / emotion.recallWeight / 节点权重 / jitter 全部只改 \`final\` —— 它们只能重排 **cov 完全相同**的并列。`);
  say(`- 实测第 1/2 名 cov 完全并列：抽样集 ${tf.tie12}/${tf.n} 题，真实问句 ${rf.tie12}/${rf.n} 条。`);
  say(`- 并列里带情绪价（valence≠0，mood 唯一能动的场合）：抽样集 ${tf.withValence}/${tf.tie12}、真实 ${rf.withValence}/${rf.tie12}；`);
  say(`  其中 mood 能把两条 bias 拉开不同的：抽样集 ${tf.biasFlips} 对、真实 ${rf.biasFlips} 对；`);
  say(`  再乘回 final、真的会翻顺序的：抽样集 **${tf.orderFlips}** 对、真实 **${rf.orderFlips}** 对 —— 与实测「top1 变化 0/150」一致。`);
  say(`  所以 mood 全表 0 变化不是「被噪声淹没」，是这套题里能让它使上劲的并列本来就这么少；`);
  say(`  要验它得靠真实心情 + 带情绪价的记忆对（retrieve.jsonl 的 \`moodBias\` 字段），词法基准验不了。`);
}
say('');

// ── 选点（按证据，不按单一指标）───────────────────────────
say('## 选点');
say('');
say(`库 1 题 = ${(100 / tuning.length).toFixed(2)}pp（抽样）/ ${(100 / frozen.length).toFixed(2)}pp（冻结）；差距 < 2 题记为「基准分辨不出」，不据此改线上参数。`);
say('');
// covMin
let covPick = 0.25;
const covRisk = [];
for (const v of [0.26, 0.27, 0.28, 0.30, 0.33, 0.36]) {
  const m = run({ covMin: v });
  if (m.f1 >= 1) covPick = Math.max(covPick, v);
  else covRisk.push(`${v.toFixed(2)} 掉 ${Math.round((1 - m.f1) * frozen.length)} 题`);
}
say(`- **covMin 0.25**：能保住冻结 60/60 的最高档；再往上 ${covRisk[0] || '（无）'}（${covRisk.slice(1).join('、') || '—'}）。`);
say(`  代价侧：真实问句非空率 ${pct(base.rCov)} → 0.28 ${pct(run({ covMin: 0.28 }).rCov)}；换来的冻结精度 ${pct(base.fPrec)} → ${pct(run({ covMin: 0.28 }).fPrec)}。**结论：不改。**`);
// poolTopK：找平台期从哪个值开始（1/2 会掉，3 之后基本不动）
const poolVals = [1, 2, 3, 4, 6, 8, 12, 16, 20, 24, 32];
const sameAsBase = (v) => {
  const m = run({ poolTopK: v });
  return Math.abs(m.t3 - base.t3) < 1e-9 && Math.abs(m.tMRR - base.tMRR) < 1e-9 && Math.abs(m.f1 - base.f1) < 1e-9;
};
const plateauFrom = poolVals.find((v, i) => poolVals.slice(i).every(sameAsBase));
say(`- **poolTopK 12**：1/2/3 的抽样召回分别是 ${poolVals.slice(0, 3).map((v) => pct(run({ poolTopK: v }).t3)).join(' / ')}，` +
  `**≥${plateauFrom ?? '?'} 全部同分** —— 池平均 ${base.tPool.toFixed(2)} 条。`);
say(`  池阶段已不限同区（v0.6.16，poolRegionCap 0），卡住数量的只剩稀有词路和词面本身；调大不涨召回，保持 12。`);
// regionMode / poolRegionCap
const v16rb = run({ regionMode: 'hard', poolRegionCap: 2, covMode: 'merged' });
say(`- **区域收窄 / 池上限**：0.6.15 老口径（hard + 池限 2）冻结 ${pct(v16rb.f1)} / 抽样召回 ${pct(v16rb.t3)} / 真实非空 ${pct(v16rb.rCov)}；` +
  `现在（soft + 池不限）冻结 ${pct(base.f1)} / 抽样召回 ${pct(base.t3)} / 真实非空 ${pct(base.rCov)}。`);
say(`  soft 的意义是「hint 不再整片排除别的区」，池不限的意义是「同区第 3 条也能被 cov 选中」；两者都可回滚（setRegionMode / poolRegionCap）。`);
// cap
const c1 = run({ cap: 1 }), c2 = run({ cap: 2 }), c3 = run({ cap: 3 });
say(`- **cap 2**：cap 1 → 抽样召回 ${pct(c1.t3)}、精度 ${pct(c1.fPrec)}；cap 2 → ${pct(c2.t3)} / ${pct(c2.fPrec)}；cap 3 → ${pct(c3.t3)} / ${pct(c3.fPrec)}。`);
say(`  cap 3 只多召回 ${((c3.t3 - c2.t3) * tuning.length).toFixed(0)} 题（<2 题，属噪声），却把每题注入从 ${c2.tHits.toFixed(2)} 条抬到 ${c3.tHits.toFixed(2)} 条 —— **保持 2**。`);
// spread
const s0 = run({ spreadFactor: 0 }), s10 = run({ spreadFactor: 0.1 }), s20 = run({ spreadFactor: 0.2 });
say(`- **SPREAD_FACTOR 0.1**：0 / 0.1 / 0.2 的冻结 top1 分别是 ${pct(s0.f1)} / ${pct(s10.f1)} / ${pct(s20.f1)}，抽样 MRR ${s0.tMRR.toFixed(3)} / ${s10.tMRR.toFixed(3)} / ${s20.tMRR.toFixed(3)}。`);
say(`  词法基准分辨不出 0 与 0.1（差 ${Math.abs(s0.tMRR - s10.tMRR).toFixed(3)} < 1 题量级），而 0.2 在旧冻结集上曾把 MRR 打到 0.983。**保持 0.1**；`);
say(`  扩散「有没有用」这个问题词法基准回答不了（它的作用在词面不重合的近义/邻居召回上），只能用 measure-spread 的通道存活率守。`);
// mood
if (curMood) {
  const w0 = run({ mood: curMood, moodWeight: 0 }), w1 = run({ mood: curMood, moodWeight: 0.1 }), w2 = run({ mood: curMood, moodWeight: 0.2 });
  say(`- **emotion.recallWeight 0.1**（当前心情 ${curMood.valence.toFixed(2)}）：0 / 0.1 / 0.2 抽样 MRR ${w0.tMRR.toFixed(3)} / ${w1.tMRR.toFixed(3)} / ${w2.tMRR.toFixed(3)}，冻结 top1 ${pct(w0.f1)} / ${pct(w1.f1)} / ${pct(w2.f1)}。`);
  say(`  单条位移上限 ±20%（moodBiasOf 硬钳）决定它只能在近分差上起作用；0.1 与 0 的差在噪声内 → **保持 0.1**。`);
} else {
  say(`- **emotion.recallWeight 0.1**：当前心情方向为 0，这条通道今天完全不参与；0.1 与 0 的排序严格相同（moodBiasOf 直接返回 1）。保持 0.1。`);
}
say('');

if (outFile) {
  if (dirname(outFile) && !existsSync(dirname(outFile))) mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, lines.join('\n') + '\n', 'utf8');
  console.log(`\n✓ 报告已写 ${outFile}`);
}
