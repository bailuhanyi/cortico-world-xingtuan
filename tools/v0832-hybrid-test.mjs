import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import { setTimeout as delay, setImmediate as nextTurn } from 'node:timers/promises';
import { XINGTUAN_DEFAULTS } from '../src/config.ts';
import { XingTuanWorld } from '../src/world.ts';
import { rrfFuse, hybridRecall, semanticHitOf, SEMANTIC_AUTO_DEFAULT } from '../src/memory/semantic.ts';
import { coverageRank } from '../src/memory/rerank.ts';
import { ensureEmbedder, ensureReranker, embedTexts, rerankPairs, localInferenceBusy,
  appendVectors, loadVectors, EMBED_MODEL, __resetEmbedderForTest } from '../src/memory/embed.ts';

const query = '地图增加夜市地点';
const entry = (id, text, extra = {}) => ({
  id, text, t: new Date(Date.now() - 86400000).toISOString(), region: 'fact', level: 'normal',
  weight: 4, hits: 0, lastHitAt: '', tags: [], valence: 0, state: 'active',
  src: { file: 'source.md', line: 1, speaker: '主人', speakerId: '100000001', chat: '私聊（100000001）' },
  ...extra,
});
const hit = (id, score = 0.8) => semanticHitOf(entry(id, `记忆正文 ${id}`), score);
const lexical = () => [
  { ...hit('lex-one', 0.9), semantic: false, lex: 0.9 },
  { ...hit('lex-two', 0.7), semantic: false, lex: 0.7 },
];
const options = (extra = {}) => ({ memoryDir: '', semanticAuto: true, deadlineMs: Date.now() + 300, ...extra });
const backend = (semHits, extra = {}) => ({ ready: () => 'ok',
  semantic: async () => ({ hits: semHits, cos: semHits[0]?.seed ?? 0, pool: semHits.length }),
  rerank: async (_query, texts) => texts.map(() => 0.95), ...extra });

test('RRF 按 id 合并、标注双路排名，保留相关性分数且不修改输入', () => {
  const lex = lexical();
  const sem = [hit('sem-only'), hit('lex-two')];
  const before = structuredClone([lex, sem]);
  const result = rrfFuse(lex, sem);
  assert.deepEqual(result.map((item) => item.id), ['lex-two', 'lex-one', 'sem-only']);
  assert.deepEqual(result.map(({ lexRank, semRank, channel }) => [lexRank, semRank, channel]),
    [[2, 2, 'hybrid'], [1, undefined, 'lex'], [undefined, 1, 'sem']]);
  assert.equal(result[0].rrfScore, 2 / 62);
  assert.equal(result[1].rrfScore, 1 / 61);
  assert.equal(result[0].final, lex[1].final);
  assert.equal(result[0].semantic, false);
  assert.deepEqual([lex, sem], before);
});

test('RRF 支持权重、空通道与重复 id，同一通道不重复计分', () => {
  const lex = lexical();
  const result = rrfFuse([lex[0], lex[0], lex[1]], [hit('lex-one'), hit('lex-one')], { k: 10, lexWeight: 2, semWeight: 3 });
  assert.equal(result.length, 2);
  assert.equal(result[0].rrfScore, 5 / 11);
  assert.equal(result[1].lexRank, 3);
  assert.deepEqual(rrfFuse([], []), []);
  assert.equal(rrfFuse([], [hit('only')])[0].channel, 'sem');
  assert.equal(rrfFuse(lex, [hit('other')], { semWeight: 0 })[0].id, 'lex-one');
});

test('semanticAuto 与 rerankEnabled 默认关闭，关闭时不触碰模型', async () => {
  assert.equal(SEMANTIC_AUTO_DEFAULT, false);
  assert.equal(XINGTUAN_DEFAULTS.memory.recall.semanticAuto, false);
  assert.equal(XINGTUAN_DEFAULTS.memory.recall.rerankEnabled, false);
  const lex = lexical();
  const result = await hybridRecall([], query, lex, options({ semanticAuto: undefined }), backend([], {
    ready: () => { throw Error('disabled path must not load models'); },
  }));
  assert.equal(result.hits, lex);
  assert.equal(result.degradeReason, 'disabled');
});

test('精排缺模型、忙碌、超时、异常及坏分数保留合格 RRF 并记录降级', async () => {
  const lex = lexical();
  const original = structuredClone(lex);
  for (const reason of ['model_missing', 'busy', 'timeout', 'error']) {
    const result = await hybridRecall([], query, lex, options({ rerankEnabled: true, minRerankScore: 0.8 }), backend([hit('semantic'), hit('low', 0.55)], {
      rerank: async (_query, _texts, opts) => { opts.onDegrade(reason); return null; },
    }));
    assert.deepEqual(result.hits.map((item) => item.id), ['lex-one', 'semantic', 'lex-two'], reason);
    assert.deepEqual(lex, original, reason);
    assert.equal(result.degradeReason, 'ok');
    assert.equal(result.rerankDegraded, reason);
  }
  for (const rerank of [async () => { throw Error('inference failed'); }, async () => [NaN], async () => []]) {
    const result = await hybridRecall([], query, lex, options({ rerankEnabled: true }), backend([hit('semantic')], { rerank }));
    assert.ok(result.hits.some((item) => item.id === 'semantic'));
    assert.equal(result.degradeReason, 'ok');
    assert.equal(result.rerankDegraded, 'error');
  }
});

test('tool 默认启用语义，显式 false 禁用；stripEcho 默认 true 可独立关闭', async () => {
  for (const setting of [{}, { mode: 'tool' }, { mode: 'tool', stripEcho: false }, { mode: 'tool', semanticAuto: false }]) {
    let observed;
    const result = await hybridRecall([], query, [], options({ semanticAuto: undefined, ...setting }), backend([], {
      semantic: async (_entries, _query, opts) => { observed = opts.stripEcho; return { hits: [hit('sem')], cos: 0.8, pool: 1 }; },
    }));
    const enabled = setting.mode === 'tool' && setting.semanticAuto !== false;
    assert.equal(result.degradeReason, enabled ? 'ok' : 'disabled');
    assert.equal(observed, enabled ? setting.stripEcho !== false : undefined);
  }
});

test('精排独立阶段超时保留 RRF，缺模型不调用精排，总预算仍不超过 300ms', async () => {
  const lex = lexical();
  const sem = [hit('high'), hit('low', 0.55)];
  const expired = await hybridRecall([], query, lex, options({ rerankEnabled: true, rerankTimeoutMs: 15 }), backend(sem, {
    rerank: () => new Promise(() => {}),
  }));
  assert.equal(expired.degradeReason, 'ok');
  assert.equal(expired.rerankDegraded, 'timeout');
  assert.ok(expired.hits.some((item) => item.id === 'high'));
  assert.ok(!expired.hits.some((item) => item.id === 'low'));
  const absent = await hybridRecall([], query, lex, options({ rerankEnabled: true }), backend(sem, {
    rerankAvailable: () => false, rerank: () => { throw Error('must not run'); },
  }));
  assert.equal(absent.rerankDegraded, 'model_missing');
  assert.deepEqual(absent.hits, expired.hits);
  let observed;
  const start = Date.now();
  await hybridRecall([], query, [], options({ deadlineMs: start + 1000 }), backend([], {
    semantic: async (_entries, _query, opts) => { observed = opts.deadlineMs; return { hits: [], cos: 0, pool: 0 }; },
  }));
  assert.ok(observed <= start + 300);
});

test('低余弦仅完成精排且通过校准阈值才能进入自动候选', async () => {
  const sem = [hit('low', 0.55), hit('high', 0.8)];
  const lex = lexical();
  for (const setting of [
    { rerankEnabled: false, minRerankScore: 0.8 },
    { rerankEnabled: true, minRerankScore: null },
    { rerankEnabled: true, minRerankScore: 0.99 },
  ]) {
    const result = await hybridRecall([], query, lex, options(setting), backend(sem));
    assert.equal(result.degradeReason, 'ok');
    assert.ok(result.hits.some((item) => item.id === 'high'));
    assert.ok(!result.hits.some((item) => item.id === 'low'));
    assert.ok(lex.every((item) => result.hits.some((candidate) => candidate.id === item.id)));
  }
  const admitted = await hybridRecall([], query, lex, options({ rerankEnabled: true, minRerankScore: 0.8 }), backend(sem));
  assert.equal(admitted.hits.find((item) => item.id === 'low').rerankScore, 0.95);
});

test('只精排 RRF Top-12，未精排的低余弦尾项不能借用其他候选分数', async () => {
  let count = 0;
  const sem = Array.from({ length: 15 }, (_, index) => hit(`sem-${index}`, 0.55));
  const result = await hybridRecall([], query, [], options({ rerankEnabled: true, minRerankScore: 0.8 }), backend(sem, {
    rerank: async (_query, texts) => { count = texts.length; return texts.map(() => 0.9); },
  }));
  assert.equal(count, 12);
  assert.equal(result.hits.length, 12);
  assert.ok(result.hits.every((item) => item.rerankScore === 0.9));
});

test('精排阶段 deadline 不超过总 deadline，预算用尽不启动后续精排', async () => {
  const deadlineMs = Date.now() + 150;
  const observed = [];
  await hybridRecall([], query, lexical(), options({ deadlineMs, rerankEnabled: true }), backend([], {
    semantic: async (_entries, _query, opts) => { observed.push(opts.deadlineMs); return { hits: [], cos: 0, pool: 0 }; },
    rerank: async (_query, texts, opts) => { observed.push(opts.deadlineMs); return texts.map(() => 0.9); },
  }));
  assert.equal(observed[0], deadlineMs);
  assert.ok(observed[1] < deadlineMs);
  const lex = lexical();
  const expired = await hybridRecall([], query, lex, options({ deadlineMs: Date.now() - 1 }), backend([], {
    ready: () => { throw Error('expired path started model work'); },
  }));
  assert.equal(expired.degradeReason, 'timeout');
  assert.equal(expired.hits, lex);
});

test('真实本地适配层：配对输入、共享锁、截止降级与 world 注入链路', async (suite) => {
  const root = mkdtempSync(join(tmpdir(), 'xingtuan-v0832-hybrid-'));
  const envKeys = ['XINGTUAN_EMBED_DIR', 'XINGTUAN_RERANK_DIR', 'XINGTUAN_RERANK_MIN_SCORE'];
  const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  process.env.XINGTUAN_EMBED_DIR = join(root, 'embedding');
  process.env.XINGTUAN_RERANK_DIR = join(root, 'reranker');
  process.env.XINGTUAN_RERANK_MIN_SCORE = '0.8';
  __resetEmbedderForTest();
  let embedWork = async (texts) => ({ data: Float32Array.from(texts.flatMap(() => [1, 0])), dims: [texts.length, 2] });
  let rankWork = async (inputs) => ({ logits: { dims: [inputs.texts.length, 1], data: inputs.texts.map(() => 3) } });
  let rankCalls = 0;
  let paired;
  globalThis.__v0832Inference = {
    embed: (texts) => embedWork(texts),
    tokenize: (queries, opts) => { paired = { queries, ...opts }; return { texts: opts.text_pair }; },
    rank: (inputs) => { rankCalls++; return rankWork(inputs); },
  };
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === '@xenova/transformers') return { url: 'test:v0832-transformers', shortCircuit: true };
      return next(specifier, context);
    },
    load(url, context, next) {
      if (url !== 'test:v0832-transformers') return next(url, context);
      return { format: 'module', shortCircuit: true, source: `
        export const env = {};
        export async function pipeline() { return (texts) => globalThis.__v0832Inference.embed(texts); }
        export const AutoTokenizer = { from_pretrained: async () => (queries, opts) => globalThis.__v0832Inference.tokenize(queries, opts) };
        export const AutoModelForSequenceClassification = { from_pretrained: async () => (inputs) => globalThis.__v0832Inference.rank(inputs) };
      ` };
    },
  });
  const rows = [entry('map', '我把地图增加了夜市地点，还写了小吃摊和灯光。')];
  const memoryDir = join(root, 'memory');
  mkdirSync(memoryDir);
  writeFileSync(join(memoryDir, 'embeddings.meta.json'), JSON.stringify({ model: EMBED_MODEL }));
  appendVectors(join(memoryDir, 'embeddings.jsonl'), [{ id: 'map', v: Float32Array.from([0.55, Math.sqrt(1 - 0.55 ** 2)]) }]);
  const lex = [semanticHitOf(rows[0], 0.8)].map((item) => ({ ...item, semantic: false }));
  const opts = (extra = {}) => options({ memoryDir, rerankEnabled: true, ...extra });
  const makeModel = (dir) => { mkdirSync(join(dir, 'onnx'), { recursive: true }); writeFileSync(join(dir, 'config.json'), '{}'); };
  let world;
  try {
    await suite.test('无模型与冷启动立即返回 lexHits，rerankPairs 返回 null', async () => {
      assert.equal(await rerankPairs(query, ['正文'], { timeoutMs: 20 }), null);
      const result = await hybridRecall(rows, query, lex, opts());
      assert.equal(result.hits, lex);
      assert.equal(result.degradeReason, 'model_missing');
      makeModel(process.env.XINGTUAN_EMBED_DIR);
      assert.equal(await ensureEmbedder(), true);
      const missingReranker = await hybridRecall(rows, query, lex, opts());
      assert.equal(missingReranker.hits[0].channel, 'hybrid');
      assert.equal(missingReranker.degradeReason, 'ok');
      assert.equal(missingReranker.rerankDegraded, 'model_missing');
      makeModel(process.env.XINGTUAN_RERANK_DIR);
      assert.equal(await ensureReranker(), true);
    });

    await suite.test('Cross-Encoder 使用 query/text_pair 与单 logit sigmoid', async () => {
      const scores = await rerankPairs('查询', ['正文一', '正文二'], { timeoutMs: 100 });
      assert.deepEqual(paired.queries, ['查询', '查询']);
      assert.deepEqual(paired.text_pair, ['正文一', '正文二']);
      assert.equal(paired.truncation, true);
      assert.equal(scores.length, 2);
      assert.ok(scores.every((score) => Math.abs(score - 1 / (1 + Math.exp(-3))) < 1e-10));
    });

    await suite.test('精排超时后保持占锁，连续回想不堆积后台任务', async () => {
      const normal = rankWork;
      let release;
      rankWork = () => new Promise((resolveWork) => { release = resolveWork; });
      const before = rankCalls;
      try {
        const result = await hybridRecall(rows, query, lex, opts({ deadlineMs: Date.now() + 35 }));
        assert.equal(result.degradeReason, 'timeout');
        assert.equal(result.hits, lex);
        assert.equal(localInferenceBusy(), true);
        for (let attempt = 0; attempt < 20; attempt++) {
          const busy = await hybridRecall(rows, query, lex, opts());
          assert.equal(busy.degradeReason, 'busy');
          assert.equal(busy.hits, lex);
        }
        let reason;
        assert.equal(await embedTexts(['另一个查询'], 'query', { onDegrade: (value) => { reason = value; } }), null);
        assert.equal(reason, 'busy');
        assert.equal(rankCalls - before, 1);
      } finally {
        release?.({ logits: { dims: [1, 1], data: [3] } });
        rankWork = normal;
        await nextTurn();
      }
      assert.equal(localInferenceBusy(), false);
    });

    await suite.test('向量超时同样占锁，禁止精排与后台补向量并发', async () => {
      const normal = embedWork;
      let release;
      embedWork = () => new Promise((resolveWork) => { release = resolveWork; });
      try {
        let reason;
        assert.equal(await embedTexts(['query'], 'query', { timeoutMs: 20, onDegrade: (value) => { reason = value; } }), null);
        assert.equal(reason, 'timeout');
        assert.equal(await rerankPairs(query, ['text'], { onDegrade: (value) => { reason = value; } }), null);
        assert.equal(reason, 'busy');
        assert.equal(await embedTexts(['backfill'], 'passage'), null);
      } finally {
        release?.({ data: Float32Array.from([1, 0]), dims: [1, 2] });
        embedWork = normal;
        await nextTurn();
      }
      assert.equal(localInferenceBusy(), false);
    });

    await suite.test('向量消耗的时间不会在精排阶段重新获得预算', async () => {
      const normalEmbed = embedWork;
      const normalRank = rankWork;
      embedWork = async (texts) => { await delay(35); return normalEmbed(texts); };
      rankWork = async (inputs) => { await delay(45); return normalRank(inputs); };
      try {
        const result = await hybridRecall(rows, query, lex, opts({ deadlineMs: Date.now() + 60 }));
        assert.equal(result.degradeReason, 'timeout');
        assert.equal(result.hits, lex);
      } finally {
        await delay(60);
        embedWork = normalEmbed;
        rankWork = normalRank;
      }
    });

    await suite.test('推理异常平滑返回 null，混合召回仍保留 RRF', async () => {
      const normal = rankWork;
      rankWork = async () => { throw Error('local inference failed'); };
      try {
        assert.equal(await rerankPairs(query, ['text']), null);
        const result = await hybridRecall(rows, query, lex, opts());
        assert.equal(result.degradeReason, 'ok');
        assert.equal(result.rerankDegraded, 'error');
        assert.equal(result.hits[0].channel, 'hybrid');
      } finally { rankWork = normal; }
    });

    await suite.test('recallSimulate 与实际自动回想超时后仍交付词面，并记录诊断', async () => {
      writeFileSync(join(memoryDir, 'entries.jsonl'), rows.map(JSON.stringify).join('\n') + '\n');
      const cfg = structuredClone(XINGTUAN_DEFAULTS);
      cfg.memory.dir = memoryDir;
      cfg.memory.ownerId = '100000001';
      cfg.memory.filter.enabled = false;
      cfg.memory.rules.enabled = false;
      cfg.memory.recall.touch.enabled = false;
      cfg.memory.recall.covMin = 0.1;
      cfg.memory.recall.maxMs = 60;
      const pushed = [];
      const event = { cursor: 1, type: 'desktop-pet.message', source: 'desktop-pet', origin: 'external',
        ts: new Date().toISOString(), text: query, meta: { text: query } };
      world = new XingTuanWorld({ cfg, secret: () => '' });
      world.host = { log: { info() {}, warn() {}, debug() {} }, store: { latestCursor: () => 1, range: () => [event] }, pushEvent: async (item) => { pushed.push(item); } };
      const simulate = () => world.invoke('brain', 'recallSimulate', [{ query, conv: 'private:100000001' }]);
      const baseline = await simulate();
      assert.equal(baseline.degradeReason, 'disabled');
      assert.deepEqual(baseline.hits.map((item) => item.id), ['map']);
      cfg.memory.recall.semanticAuto = true;
      cfg.memory.recall.rerankEnabled = true;
      const normal = rankWork;
      let release;
      rankWork = () => new Promise((resolveWork) => { release = resolveWork; });
      try {
        const simulated = await simulate();
        assert.equal(simulated.degradeReason, 'timeout');
        assert.deepEqual(simulated.hits.map(({ score, ...item }) => item), baseline.hits.map(({ score, ...item }) => item));
        assert.ok(Math.abs(simulated.hits[0].score - baseline.hits[0].score) < 1e-6);
        release({ logits: { dims: [1, 1], data: [3] } });
        await nextTurn();
        await world.autoRecallTick();
        assert.equal(pushed.length, 1);
        assert.match(pushed[0].text, /夜市地点/);
        assert.equal(world.lastMemoryReceipt.reasonCounts['hybrid:timeout'], 1);
        const log = readFileSync(join(memoryDir, 'retrieve.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
        assert.equal(log.at(-1).degradeReason, 'timeout');
        assert.deepEqual(log.at(-1).hits.map((item) => item.id), ['map']);
      } finally {
        release?.({ logits: { dims: [1, 1], data: [3] } });
        rankWork = normal;
        await nextTurn();
      }
    });

    await suite.test('语义自动候选继续经过会话、有效期与回声过滤', async () => {
      const semanticQuery = '冬天适合吃什么';
      const candidates = [
        entry('low', '团队晚宴预订了羊肉火锅。'),
        entry('high', '周末聚餐安排在川菜馆。'),
        entry('foreign', '另一个群的私密安排。', { src: { ...rows[0].src, chat: '群（200000002）' } }),
        entry('expired', '已经取消的餐厅约定。', { validity: { validTo: new Date(Date.now() - 86400000).toISOString() } }),
        entry('echo', semanticQuery),
      ];
      const directory = join(root, 'semantic-safety');
      mkdirSync(directory);
      writeFileSync(join(directory, 'entries.jsonl'), candidates.map(JSON.stringify).join('\n') + '\n');
      writeFileSync(join(directory, 'embeddings.meta.json'), JSON.stringify({ model: EMBED_MODEL }));
      appendVectors(join(directory, 'embeddings.jsonl'), candidates.map((item) => {
        const cos = item.id === 'low' ? 0.55 : 0.8;
        return { id: item.id, v: Float32Array.from([cos, Math.sqrt(1 - cos ** 2)]) };
      }));
      const cfg = structuredClone(XINGTUAN_DEFAULTS);
      cfg.memory.dir = directory;
      cfg.memory.ownerId = '100000001';
      cfg.memory.filter.enabled = false;
      cfg.memory.rules.enabled = false;
      cfg.memory.recall.semanticAuto = true;
      cfg.memory.recall.cap = 5;
      const safetyWorld = new XingTuanWorld({ cfg, secret: () => '' });
      try {
        const simulate = () => safetyWorld.invoke('brain', 'recallSimulate', [{ query: semanticQuery, conv: 'private:100000001' }]);
        const unranked = await simulate();
        assert.equal(unranked.degradeReason, 'ok');
        assert.deepEqual(unranked.hits.map((item) => item.id), ['high']);
        assert.equal(unranked.hits[0].channel, 'sem');
        cfg.memory.recall.rerankEnabled = true;
        const ranked = await simulate();
        assert.deepEqual(ranked.hits.map((item) => item.id).sort(), ['high', 'low']);
        assert.ok(ranked.hits.every((item) => item.rerankScore > 0.8));
        assert.ok(ranked.excluded.some((item) => item.id === 'foreign'));
        assert.ok(ranked.excluded.some((item) => item.id === 'expired'));
      } finally { await safetyWorld.stop(); }
    });

    await suite.test('主动 recall 接 RRF、保留 topK 和原句；纯语义豁免自述覆盖度但保留时间与可读范围', async () => {
      const directory = join(root, 'tool-recall');
      mkdirSync(directory);
      const semanticQuery = '冬天适合吃什么';
      const narrative = '我在周末去了川菜馆，和朋友们聚餐后还沿着河边散步，后来我们聊起了旅行计划，约好下次再一起去看看郊外的风景和附近的小店。';
      const candidates = [
        entry('self-high', narrative, { src: { file: '她自己.md', line: 1, speaker: '她', chat: '她自己' } }),
        entry('second', '晚餐安排了热气腾腾的砂锅粥。'),
        entry('third', '寒冷季节可以品尝热汤面。'),
        entry('echo', semanticQuery),
        entry('low', narrative + '还有甜品。'),
        entry('foreign', '另一个群的私密安排。', { src: { ...rows[0].src, chat: '群（200000002）' } }),
        entry('expired', '取消的饭局。', { validity: { validTo: new Date(Date.now() - 86400000).toISOString() } }),
        entry('old', '去年的餐馆计划。', { t: new Date(Date.now() - 100 * 86400000).toISOString() }),
      ];
      writeFileSync(join(directory, 'entries.jsonl'), candidates.map(JSON.stringify).join('\n'));
      writeFileSync(join(directory, 'embeddings.meta.json'), JSON.stringify({ model: EMBED_MODEL }));
      appendVectors(join(directory, 'embeddings.jsonl'), candidates.map((item) => {
        const cos = item.id === 'low' ? 0.55 : 0.8;
        return { id: item.id, v: Float32Array.from([cos, Math.sqrt(1 - cos ** 2)]) };
      }));
      const cfg = structuredClone(XINGTUAN_DEFAULTS);
      cfg.memory.dir = directory;
      cfg.memory.ownerId = '100000001';
      cfg.memory.recall.rerankEnabled = true;
      cfg.memory.recall.cap = 2;
      cfg.memory.recall.topK = 4;
      cfg.memory.recall.touch.enabled = false;
      const toolWorld = new XingTuanWorld({ cfg, secret: () => '' });
      const event = { cursor: 1, type: 'desktop-pet.message', source: 'desktop-pet', origin: 'external', ts: new Date().toISOString(), text: semanticQuery, meta: { text: semanticQuery } };
      toolWorld.host = { log: { info() {}, warn() {} }, store: { latestCursor: () => 1, range: () => [event] } };
      const normal = rankWork;
      rankWork = async () => { throw Error('rank unavailable'); };
      try {
        assert.equal(coverageRank(candidates, [semanticHitOf(candidates[0], 0.8)], semanticQuery, 0, [], { selfNarrativeCovMin: 0.42 }).length, 0);
        const result = await toolWorld.recall(semanticQuery);
        assert.equal(result.hits.length, 4);
        assert.ok(result.hits.some((item) => item.id === 'self-high' && item.semantic));
        assert.ok(result.hits.some((item) => item.id === 'echo' && item.semantic === false && item.channel === 'hybrid'));
        assert.ok(!result.hits.some((item) => ['low', 'foreign', 'expired'].includes(item.id)));
        assert.equal(result.trace.receipt.reasonCounts['rerank:error'], 1);
        const timed = await toolWorld.hybridRecallFor(candidates.slice(0, 5).concat(candidates[7]), '昨天冬天适合吃什么', [], [], Date.now() + 300,
          { mode: 'tool', cap: 8, stripEcho: false, semanticAuto: true });
        assert.ok(timed.hits.some((item) => item.id === 'self-high'));
        assert.ok(!timed.hits.some((item) => item.id === 'old'));
        assert.equal(timed.rerankDegraded, 'error');
        cfg.memory.recall.semantic = false;
        const disabled = await toolWorld.recall(semanticQuery);
        assert.equal(disabled.trace.receipt.reasonCounts['hybrid:disabled'], 1);
        assert.ok(!disabled.hits.some((item) => item.semantic));
      } finally { rankWork = normal; await toolWorld.stop(); }
    });

    await suite.test('公共写入口异步小批量补向量、防重入且不丢运行期间的新写入；失败最多三次', async () => {
      const directory = join(root, 'backfill');
      mkdirSync(directory);
      const cfg = structuredClone(XINGTUAN_DEFAULTS);
      cfg.memory.dir = directory;
      const fillWorld = new XingTuanWorld({ cfg, secret: () => '' });
      fillWorld.host = { log: { info() {}, warn() {} } };
      const normal = embedWork;
      let release;
      const batches = [];
      embedWork = async (texts) => {
        batches.push(texts.length);
        if (batches.length === 1) await new Promise((done) => { release = done; });
        return normal(texts);
      };
      const waitFor = async (check) => {
        const deadline = Date.now() + 3000;
        while (!check() && Date.now() < deadline) await delay(20);
        assert.ok(check());
      };
      try {
        const incoming = Array.from({ length: 18 }, (_, index) => entry(`fill-${index}`, `第 ${index + 1} 号项目记录了自己的配置参数。`));
        assert.equal(fillWorld.writeMemoryEntries(incoming).added, 18);
        assert.deepEqual(batches, []);
        await waitFor(() => Boolean(release));
        fillWorld.writeMemoryEntries([entry('later', '第 12345 号新项目在补向量期间写入。')]);
        fillWorld.scheduleBackfillVectors();
        assert.equal(batches.length, 1);
        release();
        await waitFor(() => loadVectors(join(directory, 'embeddings.jsonl')).size === 19);
        assert.deepEqual(batches, [8, 8, 3]);
        let failures = 0;
        embedWork = async () => { failures++; throw Error('embedding failed'); };
        fillWorld.writeMemoryEntries([entry('failure', '第 98765 号项目新增一项任务。')]);
        await waitFor(() => fillWorld.vectorBackfillFailures === 3 && !fillWorld.vectorBackfillScheduled);
        fillWorld.scheduleBackfillVectors();
        assert.equal(fillWorld.vectorBackfillScheduled, false);
        assert.equal(failures, 3);
      } finally { release?.(); embedWork = normal; await fillWorld.stop(); }
    });
  } finally {
    if (world) await world.stop();
    hook.deregister();
    delete globalThis.__v0832Inference;
    for (const key of envKeys) {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
    const child = relative(tmpdir(), root);
    assert.ok(child && !child.startsWith('..') && !isAbsolute(child));
    rmSync(root, { recursive: true, force: true });
  }
});
