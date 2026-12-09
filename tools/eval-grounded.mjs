#!/usr/bin/env node
/** 固定中文合成题集；只评测检索候选与排序，不对未运行的模型归因。 */
import { pathToFileURL } from 'node:url';
import { recallPool, recallReranked } from '../src/memory/rerank.ts';

function entry(id, text, extra = {}) {
  return {
    id, text, t: extra.t ?? '2026-11-20T10:00:00Z', region: extra.region ?? 'fact',
    tags: extra.tags ?? [], level: 'important', weight: 4, valence: 0, hits: 0,
    lastHitAt: '', state: 'active',
    src: { file: 'eval-fixture.md', line: 1, speaker: '主人', chat: '私聊（100000001）', ...extra.src },
    ...extra,
  };
}

export const corpus = [
  entry('cat-food', '煤球一直吃皇家成猫粮，换粮时要慢慢过渡。', { src: { file: 'eval-fixture.md', line: 1, speaker: '主人', chat: '私聊（100000001）' } }),
  entry('map-market', '我在手绘地图里增加了夜市地点，还补了小吃摊和灯光位置。', { src: { file: 'eval-fixture.md', line: 2, speaker: '主人', chat: '私聊（100000001）' } }),
  entry('meeting-plan', '计划把周五会议改到晚上八点，等大家确认。', { region: 'episode', src: { file: 'eval-fixture.md', line: 3, speaker: '主人', chat: '私聊（100000001）' } }),
  entry('meeting-final', '最后确认周五会议晚上九点开始，不是八点。', { region: 'episode', src: { file: 'eval-fixture.md', line: 4, speaker: '主人', chat: '私聊（100000001）' } }),
  entry('game-night', '昨晚和朋友打狼人杀，玩到凌晨三点才散。', { region: 'game', src: { file: 'eval-fixture.md', line: 5, speaker: '主人', chat: '私聊（100000001）' } }),
  entry('archive-path', '项目备份放在 E 盘的资料归档目录。', { region: 'fact', src: { file: 'eval-fixture.md', line: 6, speaker: '主人', chat: '私聊（100000001）' } }),
  entry('tea', '下午泡了乌龙茶，觉得香气很清爽。', { region: 'episode', src: { file: 'eval-fixture.md', line: 7, speaker: '主人', chat: '私聊（100000001）' } }),
  entry('group-weather', '群友说周末可能下雨，出门可以带伞。', { region: 'episode', src: { file: 'group.md', line: 1, speaker: '群友', chat: '群（200000002）' } }),
];

export const cases = [
  { id: 'literal', query: '煤球吃的是什么猫粮', relevant: ['cat-food'] },
  { id: 'paraphrase', query: '夜市地图里面新增了哪些位置', relevant: ['map-market'] },
  { id: 'competing-plan', query: '周五会议最后定在几点开始', relevant: ['meeting-final'] },
  { id: 'time-context', query: '昨晚狼人杀玩到几点', relevant: ['game-night'] },
  { id: 'negative', query: '我上次去火星旅游住在哪家旅馆', relevant: [] },
  { id: 'near-negative', query: '茶叶备份放进哪个行星目录', relevant: [] },
];

export function runEvaluation(entries = corpus, queries = cases) {
  const details = queries.map((test) => {
    const candidates = recallPool(entries, test.query, { poolTopK: 12, rareTopK: 5 });
    const ranked = recallReranked(entries, test.query, { poolTopK: 12, rareTopK: 5, cap: 3, covMin: 0.18, stripEcho: false });
    const candidateIds = candidates.map((hit) => hit.id);
    const rankedIds = ranked.hits.map((hit) => hit.id);
    const candidateHit = test.relevant.some((id) => candidateIds.includes(id));
    const relevantRank = rankedIds.findIndex((id) => test.relevant.includes(id));
    const top1Hit = relevantRank === 0;
    return { id: test.id, relevant: test.relevant, candidateIds, rankedIds, candidateHit, relevantRank, top1Hit };
  });
  const positive = details.filter((row) => row.relevant.length > 0);
  const negative = details.filter((row) => row.relevant.length === 0);
  const retrievalMiss = positive.filter((row) => !row.candidateHit).length;
  const rankingMiss = positive.filter((row) => row.candidateHit && !row.top1Hit).length;
  const falseRecall = negative.filter((row) => row.rankedIds.length > 0).length;
  const correctAbstain = negative.length - falseRecall;
  const returned = details.flatMap((row) => row.rankedIds);
  const relevantReturned = details.reduce((count, row) => count + row.rankedIds.filter((id) => row.relevant.includes(id)).length, 0);
  return {
    scope: 'synthetic-retrieval-only',
    counts: { total: details.length, positive: positive.length, negative: negative.length },
    metrics: {
      candidateRecall: positive.length ? (positive.length - retrievalMiss) / positive.length : null,
      top1Accuracy: positive.length ? positive.filter((row) => row.top1Hit).length / positive.length : null,
      mrr: positive.length ? positive.reduce((sum, row) => sum + (row.relevantRank < 0 ? 0 : 1 / (row.relevantRank + 1)), 0) / positive.length : null,
      precisionAtReturned: returned.length ? relevantReturned / returned.length : null,
      retrievalMiss, rankingMiss, falseRecall, correctAbstain,
      abstentionAccuracy: negative.length ? correctAbstain / negative.length : null,
      agentFault: null,
    },
    details,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(runEvaluation(), null, 2));
}
