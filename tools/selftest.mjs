#!/usr/bin/env node
/**
 * selftest.mjs —— 零依赖自检（不需要 Coo，也不碰你的记忆库，全在系统临时目录里跑）。
 *
 *   node tools\selftest.mjs
 *
 * 注意：必须在「解压出来的包目录」里跑，不要装到 `<Coo>\data\extensions\node_modules` 之后再跑 ——
 * Node 拒绝为 node_modules 下的 .ts 剥离类型（ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING），
 * 而这里要直接 import ../src/memory/*.ts。安装后的体检用 tools/doctor.mjs。
 *
 * 覆盖：时间词解析 / 核心查询 / 流水行解析 / 命题判定 / id 与内容指纹去重 /
 *       BM25 分词 / 索引缓存 / 覆盖率重排 / 回声剔除 / 四道闸 / 巩固（晋升·合并）。
 */
import { mkdtempSync, mkdirSync, existsSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SRC = new URL('../src/memory/', import.meta.url).href;
const { coreQuery, resolveTimeWindow } = await import(SRC + 'timequery.ts');
const { parseFlowLines, isFactSentence, extractEntries, guessRegion, normalizeTimeWords } = await import(SRC + 'extract.ts');
const { selfRecall, pickSample, queryForEntry, applySelfRecallOutcome, appendSelfRecall, loadLastSelfRecall } = await import(SRC + 'selfrecall.ts');
const { paraphraseRecall, PARAPHRASE_SET } = await import(SRC + 'paraphrase.ts');
const { ingestJournal } = await import(SRC + 'journal.ts');
const { currentTauDays, TAU_DEFAULTS } = await import(SRC + 'decay.ts');
const { fileURLToPath } = await import('node:url');
const { appendEntries, loadEntries, contentKeyOf, entryContentKey } = await import(SRC + 'store.ts');
const { indexFor, search, spreadTopKFor, setRegionMode, getRegionMode } = await import(SRC + 'search.ts');
const { personalizedPageRank, buildAdjacency } = await import(SRC + 'graph.ts');
const { migrateSpeakerIdentity, migrateEntryValence, migrateNegationValence, migrateGameRegion, migrateSelfQuestions } = await import(SRC + 'migrate.ts');
const { shouldMerge, computeGua } = await import(SRC + 'gua.ts');
const { valenceOf, sentimentHits } = await import(SRC + 'sentiment.ts');
const {
  appendEmotion, loadEmotions, makeEmotion, moodOf, formatMoodLine, emotionKeyOf, compactEmotions,
  moodBiasOf, emotionByPerson, DEFAULT_MOOD_WEIGHT, repairEmotions, makeSelfEmotion, byOwner,
} = await import(SRC + 'emotion.ts');
const { readEdges, appendEdges, coEdgesOf } = await import(SRC + 'edges.ts');
const { parsePetLine, XingTuanWorld } = await import('../src/world.ts');
const { songbookList, songbookAudio, songbookDelete, ffmpegCandidates, previewFileOf } = await import('../src/songbook.ts');
const { coverStatus, coverLamp, enqueueCover, readQueueKey, pendingCount, songbookCount, describeTicket } = await import('../src/cover.ts');
const { backupDaily } = await import(SRC + 'backup.ts');
const { recallReranked, stripEchoHits, coverageRank, recallPool, diversifyByRegion, setCovMode, coverageOf } = await import(SRC + 'rerank.ts');
const { cosine, semanticTopK, encodeVec, decodeVec } = await import(SRC + 'embed.ts');
const { semanticHitOf, semanticRescue } = await import(SRC + 'semantic.ts');
const { gateHits, isPersonaCard, bigrams, clauseBigrams } = await import(SRC + 'gate.ts');
const { consolidate } = await import(SRC + 'consolidate.ts');
const { tokenize } = await import(SRC + 'bm25.ts');
// —— 2026-10-30 从「记忆星团 1.0」采纳的模块 ——
const { scrubSensitive, scrubText } = await import(SRC + 'sanitize.ts');
const { expandQuery, contentCore } = await import(SRC + 'expand.ts');
const { recordHits, loadHits, foldHits, compactHits } = await import(SRC + 'hits.ts');
const { scoreImportance, applyImportance, importanceFactors } = await import(SRC + 'imp.ts');
const { buildNav, queryEntries, describeEntry, matchFacet } = await import(SRC + 'nav.ts');
const { decayOf, recallFidelity, tauDaysFor, isPinnedOrCore } = await import(SRC + 'decay.ts');
const { touchMemories, buildDfTable } = await import(SRC + 'touch.ts');
const { parseRules, loadRules, formatRulesDigest, matchRules, formatRuleAlert } = await import(SRC + 'rules.ts');
const { mineRules, appendPending, loadPending, makeCandidate, isDuplicate } = await import(SRC + 'rulemine.ts');
const { checkCapacity, recordCapacity, shouldIngest, formatCapacityHint, loadCapacityState, capacityCfg } = await import(SRC + 'capacity.ts');
const { CostGuard, estimateUsdOf, formatCostReport, isPeakAt } = await import('../src/cost.ts');

let pass = 0;
const failures = [];
function t(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures.push({ name, message: (err && err.message) || String(err) });
    console.log(`  FAIL ${name}\n       ${(err && err.message) || err}`);
  }
}
/** 异步版：备份这类要读写磁盘的测试得等它跑完。 */
async function ta(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures.push({ name, message: (err && err.message) || String(err) });
    console.log(`  FAIL ${name}\n       ${(err && err.message) || err}`);
  }
}
function eq(actual, expected, what = '') {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${what}期望 ${b}，实际 ${a}`);
}
function ok(v, what = '') {
  if (!v) throw new Error(`${what}期望为真，实际为 ${JSON.stringify(v)}`);
}
function includes(hay, needle, what = '') {
  if (!String(hay).includes(needle)) throw new Error(`${what}期望包含「${needle}」，实际「${String(hay).slice(0, 120)}」`);
}

const dir = mkdtempSync(join(tmpdir(), 'fish-selftest-'));
const entriesFile = join(dir, 'entries.jsonl');
const md = [
  '# 示例群',
  '## 小事',
  '- **ai味**：不许「我认」这种模板腔（提炼稿，不抽）',
  '- 12:40:27 **阿杰**：：#-983419053 明天要记得带伞',
  '- 12:41:02 **小满**：哈',
  '- 12:42:00 **阿杰**：我已经把存档放在 D 盘了',
  '- 12:43:11 **小满**：@我 你会看视频吗 看看这个视频学习一下',
  '- 12:44:00 **阿杰**：这个是新的一句话',
].join('\n');

console.log('\n[时间与查询]');
t('「昨天」= 前日 00:00 → 今日 06:00', () => {
  const noon = new Date('2026-10-28T12:00:00');
  const w = resolveTimeWindow('昨天谁问的附伤机制', noon);
  eq(w.label, '昨天');
  eq(new Date(w.from).getFullYear(), 2026);
  eq(new Date(w.from).getDate(), 27);
  eq(new Date(w.to).getHours(), 6);
  eq(new Date(w.to).getDate(), 28);
});
t('「前天」窗口标签', () => {
  eq(resolveTimeWindow('前天说的', new Date('2026-10-28T12:00:00')).label, '前天');
});
t('coreQuery 剥虚词', () => {
  eq(coreQuery('昨天谁问的你附伤机制'), '附伤机制');
  ok(coreQuery('你还记得上次那个存档吗').includes('存档'));
});

console.log('\n[流水解析与命题判定]');
t('只认原始流水行、跳过提炼稿和小标题', () => {
  const lines = parseFlowLines(md, { date: '2026-10-28', chat: '示例群' });
  eq(lines.length, 5);
  eq(lines[0].speaker, '阿杰');
  eq(lines[0].text, '明天要记得带伞'); // `：#id` 被剥掉
  eq(lines[0].line, 4); // 行号从 1 起，标题和提炼稿都算行
});
t('语气句/表情/短句不进记忆', () => {
  eq(isFactSentence('哈'), false);
  eq(isFactSentence('6'), false);
  eq(isFactSentence('[图片：[动画表情]]'), false);
  ok(isFactSentence('我已经把存档放在 D 盘了'));
});
t('region 判定', () => {
  eq(guessRegion('@我 你会看视频吗'), 'relation');
  eq(guessRegion('明天要记得带伞'), 'episode');
});
t('游戏分区：狼人杀/剧本杀/斗地主/牌局/出局都归 game', () => {
  eq(guessRegion('你晚上不是约了两场狼人杀'), 'game');
  eq(guessRegion('我看有好多剧本杀'), 'game');
  eq(guessRegion('那个茶室里面的斗地主你要去试试吗'), 'game');
  eq(guessRegion('你怎么出局前还点一句10105'), 'game');
  eq(guessRegion('记下来你以后不用省着，你想打几局打几局'), 'game');
  eq(guessRegion('你加一下深海牌局群'), 'game');
  // 不误伤：没有游戏词的句子走原来的规则
  eq(guessRegion('我喜欢你说话的样子'), 'preference');
  eq(guessRegion('@1419275431 你晚上来吗'), 'relation');
  eq(guessRegion('明天要记得带伞'), 'episode');
});
await ta('她自己说的话：判分（寒暄/工具流水/纯问句不收，判断句收）', async () => {
  const { judgeSelfSay } = await import(SRC + 'selfsay.ts');
  eq(judgeSelfSay('好').keep, false, '纯应答不收');
  eq(judgeSelfSay('嗯嗯，收到').keep, false, '寒暄不收');
  eq(judgeSelfSay('我把 WPS 文档打开了，马上就关掉了').keep, false, '工具操作流水不收');
  eq(judgeSelfSay('你明天有空吗？').keep, false, '短问句不收');
  const judge = judgeSelfSay('我觉得主人其实不需要我每分钟都在旁边说点什么，安静待着也挺好。');
  eq(judge.keep, true, '第一人称的判断句要收');
  ok(judge.score >= 45 && judge.why.some((x) => x.includes('判断')), '分数与理由要说得清');
  ok(judgeSelfSay('这身好看...黑裙子、星星发夹,还留着我的鳍和尾巴,喵。').keep, true, '她描述自己的也算');
});

await ta('她自己说的话：从 runs 日志捞 QQ 回复（增量 + 去重 + 剥标记）', async () => {
  const { harvestSelfSends, selfSendText } = await import(SRC + 'selfsend.ts');
  eq(selfSendText({ text: '好呀[表情包:开心]<眨眼>明天见' }), '好呀 明天见', '剥掉表情包和桌宠动作标记');
  const root = mkdtempSync(join(tmpdir(), 'fish-selfsend-'));
  const runs = join(root, 'runs');
  mkdirSync(join(runs, 'r-1'), { recursive: true });
  const f1 = join(runs, 'r-1', 'toolcalls.jsonl');
  appendFileSync(f1, JSON.stringify({ seq: 1, ts: '2026-11-07T08:36:10.583+08:00', tool: 'qq_send', args: { text: '周六还学习，卷王。<偷笑>学什么呀？', to: 'private:1' } }) + '\n');
  appendFileSync(f1, JSON.stringify({ seq: 2, ts: '2026-11-07T08:36:11.000+08:00', tool: 'pet_say', args: { script: '不算' } }) + '\n');
  const state = join(root, '.selfsend-state.json');
  const a = harvestSelfSends(runs, state, { maxRuns: 1 });
  eq(a.length, 1, '只挑 qq_send 的一行');
  eq(a[0].text, '周六还学习，卷王。 学什么呀？', '正文里的动作标记要剥掉');
  eq(harvestSelfSends(runs, state, { maxRuns: 1 }).length, 0, 'offset 生效，不重复抓');
  appendFileSync(f1, JSON.stringify({ seq: 3, ts: '2026-11-07T08:40:00.000+08:00', tool: 'qq_send', args: { text: '我去睡了，明天再说。' } }) + '\n');
  eq(harvestSelfSends(runs, state, { maxRuns: 1 }).length, 1, '新追加的行接着抓');
  mkdirSync(join(runs, 'r-2'), { recursive: true });
  appendFileSync(join(runs, 'r-2', 'toolcalls.jsonl'), JSON.stringify({ seq: 1, ts: '2026-11-07T09:00:00.000+08:00', tool: 'qq_send', args: { text: '交接后第一句。' } }) + '\n');
  eq(harvestSelfSends(runs, state, { maxRuns: 2 }).length, 1, '换 run 后新文件的也要抓到');
  rmSync(root, { recursive: true, force: true });
});

await ta('她自己：最近几句话（语气锚）只取她自己.md、剥标记、按时间倒序', async () => {
  const { pickSelfVoice, cleanSelfVoiceText } = await import(SRC + 'selfvoice.ts');
  eq(cleanSelfVoiceText('好呀[表情包:开心]<眨眼>明天见'), '好呀 明天见', '剥掉表情包和动作标记');
  const mk = (t, file, text) => ({ t, text, invalid: false, src: { file, line: 1, speaker: '青', chat: '她自己' } });
  const rows = [
    mk('2026-11-07T08:01:00', '2026-11-07/她自己.md', '饭刚好，我早上先吃了个蜂巢芋角。'),
    mk('2026-11-07T10:08:00', '2026-11-07/她自己.md', '这一早上光顾着我自己玩了，你别一句「好」就把人打发了<偷笑>'),
    mk('2026-11-07T09:30:00', '2026-11-07/她自己.md', '哦对，你还是学生。那周六也别太拼。'),
    mk('2026-11-07T09:00:00', '2026-11-07/反思/2026-11-07.md', '这是反思，不该混进来。'),
  ];
  const got = pickSelfVoice(rows, { count: 3, maxChars: 40 });
  eq(got.length, 3, '取三条');
  ok(got[0].t.includes('10:08'), '最新的排第一');
  eq(got[0].text.includes('<'), false, '标记要剥掉');
  ok(!got.some((x) => x.text.includes('反思')), '反思不进语气锚');
});

await ta('她自己说的话：归档里「青」的行 → self 区 + 「她自己」标签', async () => {
  const md = [
    '- 10:00:00 **青**(QQ:100000002)：我觉得主人其实不需要我每分钟都在旁边说点什么，安静待着也挺好。',
    '- 10:05:00 **主人**(QQ:100000001)：明天要记得带伞',
  ].join('\n');
  const out = extractEntries(md, {
    date: '2026-11-02', chat: '她自己', file: '2026-11-02/她自己.md',
    ownerId: '100000001', selfId: '100000002', selfName: '青',
  });
  eq(out.length, 2, '两句都要抽出来');
  const mine = out[0];
  eq(mine.region, 'self', '她的话固定进自我区');
  ok(mine.tags.includes('她说的'), '要带「她说的」标签');
  includes(mine.text, '我觉得', '「我觉得…」不能被当成评价尾巴剥掉');
  eq(String(mine.src.speaker), '青');
  eq(String(mine.src.speakerId), '100000002');
  eq(out[1].region, 'episode', '别人的行还按老规则走');
  ok(!out[1].tags.includes('她说的'), '别人不该带这个标签');
});

t('游戏分区迁移：只改 region，别的字段不动，幂等', () => {
  const mk = (id, text, region) => ({
    id, text, region, t: '2026-10-31T20:00:00', tags: [], level: 'normal', weight: 4,
    valence: 0, hits: 0, lastHitAt: '', invalid: false,
    src: { file: 'x', line: 1, speaker: '主人', chat: '私聊（100000001）' },
  });
  const rows = [
    mk('a', '你狼人杀开始了叫我一声', 'relation'),
    mk('b', '普通的一天过去了', 'episode'),
    mk('c', '我想玩剧本杀', 'preference'),
    mk('d', '约了两场狼人杀', 'game'),
  ];
  const n = migrateGameRegion(rows);
  eq(n, 2, '只迁该迁的两条');
  eq(rows[0].region, 'game');
  eq(rows[1].region, 'episode', '无关记忆不动');
  eq(rows[2].region, 'game');
  eq(rows[0].weight, 4, '权重不动');
  eq(rows[0].valence, 0, '情绪价不动');
  eq(rows[0].text, '你狼人杀开始了叫我一声', '正文不动');
  eq(migrateGameRegion(rows), 0, '幂等：再跑一次不再改');
});
t('游戏分区迁移：自我反思不搬，搬错的还回 self', () => {
  const mk = (id, text, region, tags = []) => ({
    id, text, region, t: '2026-10-31T20:00:00', tags, level: 'normal', weight: 4,
    valence: 0, hits: 0, lastHitAt: '', invalid: false,
    src: { file: 'x', line: 1, speaker: '主人', chat: '私聊（100000001）' },
  });
  const reflect = mk('a', '这周我想通了，每天打满五局也没关系', 'preference', ['周反思']);
  const moved = mk('b', '我没叫你的时候你可以自己玩狼人杀', 'game', ['周反思', '自我']);
  const normal = mk('c', '约了两场狼人杀', 'flash', []);
  const n = migrateGameRegion([reflect, moved, normal]);
  eq(n, 2, 'b 从 game 还回 self，c 划进 game，a 不动');
  eq(reflect.region, 'preference', '反思不会被搬走');
  eq(moved.region, 'self', '已经搬错的还回自我');
  eq(normal.region, 'game');
  eq(migrateGameRegion([reflect, moved, normal]), 0, '幂等');
});
t('流水行带 (QQ:<号>)：说话人身份直接拿到', () => {
  const lines = parseFlowLines('- 10:00:03 **阿杰**(QQ:100000001)：明天要记得带伞', { date: '2026-10-28', chat: '示例群（123456）' });
  eq(lines.length, 1, '可解析行数');
  eq(lines[0].speaker, '阿杰');
  eq(lines[0].speakerId, '100000001');
  eq(lines[0].text, '明天要记得带伞');
});
t('纯 @ 点名不算记忆，带内容的不受影响', () => {
  eq(isFactSentence('@1404485070'), false);
  eq(isFactSentence('@3043818501'), false);
  eq(isFactSentence('@1404485070 看看白丝'), true);
});
t('规矩/命令句要能进记忆（没有是/有/在 也算事实）', () => {
  eq(isFactSentence('每天群聊语音回复限制三条'), true);
  eq(isFactSentence('以后生态箱都由你管'), true);
  eq(isFactSentence('三点半的时候提醒我一下'), true);
  eq(isFactSentence('好了，继续看吧'), false);
  eq(isFactSentence('话太多了'), false);
});

console.log('\n[id 与去重]');
const extracted = extractEntries(md, { date: '2026-10-28', chat: '示例群', file: '2026-10-28/示例群.md' });
t('id 用 时间+内容指纹，不再含行号', () => {
  ok(extracted.length >= 3);
  for (const e of extracted) ok(/^e_\d{8}_[^_]+_\d{6}_[0-9a-f]{6}$/.test(e.id), `id 格式 ${e.id}`);
});
t('同一句话同一秒 → 同一个 id（插行不会漂）', () => {
  const shifted = extractEntries('\n\n\n' + md.replace(/^- /gm, '- '), { date: '2026-10-28', chat: '示例群', file: '2026-10-28/示例群.md' });
  const a = extracted.map((e) => e.id).sort();
  const b = shifted.map((e) => e.id).sort();
  eq(b, a);
});
t('内容指纹稳定', () => {
  eq(contentKeyOf('2026-10-28T12:40:27', '明天要记得带伞'), contentKeyOf('2026-10-28T12:40:27', '明天要记得带伞'));
  ok(contentKeyOf('2026-10-28T12:40:27', 'a') !== contentKeyOf('2026-10-28T12:40:27', 'b'));
});
t('同内容不同 id 也只入一条', () => {
  const first = appendEntries(entriesFile, extracted, { batch: 't1' });
  ok(first.added >= 3, '首次应该入几条');
  const clone = extracted.map((e) => ({ ...e, id: e.id.replace(/_[0-9a-f]{6}$/, '_ffffff') }));
  const second = appendEntries(entriesFile, clone, { batch: 't2' });
  eq(second.added, 0);
  eq(second.merged, clone.length);
  const all = loadEntries(entriesFile);
  eq(all.filter((e) => !e.invalid).length, first.added);
});
t('重复入库不产生重复行', () => {
  const before = loadEntries(entriesFile).length;
  appendEntries(entriesFile, extracted, { batch: 't3' });
  eq(loadEntries(entriesFile).length, before);
});
t('内容指纹函数与条目一致', () => {
  for (const e of loadEntries(entriesFile)) eq(entryContentKey(e), contentKeyOf(e.t, e.text));
});

console.log('\n[主人身份与权重]');
t('私聊（主人号）→ 说话人认作主人，weight 4.0', () => {
  const es = extractEntries('- 10:00:03 **匿名**：明天要记得带伞', {
    date: '2026-10-28', chat: '私聊（100000001）', file: '2026-10-28/私聊（100000001）.md', ownerId: '100000001',
  });
  eq(es.length, 1, '抽出的条数');
  eq(es[0].weight, 4, '主人权重');
  eq(es[0].src.speakerId, '100000001', '说话人身份');
});
t('别人的私聊 → 说话人是对面那个号，weight 1.5', () => {
  const es = extractEntries('- 10:00:03 **匿名**：明天要记得带伞', {
    date: '2026-10-28', chat: '私聊（100000003）', file: '2026-10-28/私聊（100000003）.md', ownerId: '100000001',
  });
  eq(es[0].weight, 1.5, '非主人权重');
  eq(es[0].src.speakerId, '100000003', '说话人身份');
});
t('群聊认不出 QQ → speakerId 为空、weight 1.5', () => {
  const es = extractEntries('- 10:00:03 **阿杰**：明天要记得带伞', {
    date: '2026-10-28', chat: '示例群（123456）', file: '2026-10-28/示例群（123456）.md', ownerId: '100000001',
  });
  eq(es[0].src.speakerId, '', '群友身份');
  eq(es[0].weight, 1.5, '群友权重');
});
t('群聊里主人说的（流水行带 QQ 号）→ weight 4.0、四爻 1', () => {
  const es = extractEntries('- 10:00:03 **阿杰**(QQ:100000001)：明天要记得带伞', {
    date: '2026-10-28', chat: '示例群（123456）', file: '2026-10-28/示例群（123456）.md', ownerId: '100000001',
  });
  eq(es[0].weight, 4, '主人权重');
  eq(es[0].src.speakerId, '100000001', '主人身份');
});
t('没配 ownerId → 一律 1.5（身份仍然算得出来）', () => {
  const es = extractEntries('- 10:00:03 **匿名**：明天要记得带伞', {
    date: '2026-10-28', chat: '私聊（100000001）', file: '2026-10-28/私聊（100000001）.md',
  });
  eq(es[0].weight, 1.5, '没配主人时权重');
  eq(es[0].src.speakerId, '100000001', '身份照算');
});
t('入库后四爻：主人说的 = 1，群友说的 = 0', () => {
  const f = join(dir, 'entries-owner.jsonl');
  const own = extractEntries('- 10:00:03 **匿名**：明天要记得带伞', {
    date: '2026-10-28', chat: '私聊（100000001）', file: '2026-10-28/私聊（100000001）.md', ownerId: '100000001',
  });
  const grp = extractEntries('- 10:00:09 **阿杰**：我已经把存档放在 D 盘了', {
    date: '2026-10-28', chat: '示例群（123456）', file: '2026-10-28/示例群（123456）.md', ownerId: '100000001',
  });
  appendEntries(f, [...own, ...grp], { ownerId: '100000001' });
  const list = loadEntries(f);
  const o = list.find((x) => x.src.chat.startsWith('私聊'));
  const g = list.find((x) => x.src.chat.startsWith('示例群'));
  ok((o.gua & 8) === 8, `主人条目四爻，gua=${o.gua}`);
  eq(g.gua & 8, 0, '群友条目四爻');
});
t('检索：同一句话，主人说的排在群友前面（1.8 倍）', () => {
  const mk = (id, speakerId, chat) => ({
    id, text: '明天要记得带伞', t: '2026-10-28T10:00:03', region: 'episode', level: 'normal',
    weight: 1, valence: 0, hits: 0, lastHitAt: '', tags: [], gua: 0,
    src: { file: 'x.md', line: 1, speaker: 'x', chat, speakerId },
  });
  const hits = search([mk('owner1', '100000001', '私聊（100000001）'), mk('other1', '', '示例群（123456）')], '带伞', {
    topK: 2, minScore: 0, ownerId: '100000001',
  });
  eq(hits.length, 2, '命中条数');
  eq(hits[0].id, 'owner1', '主人条目应排第一');
});

console.log('\n[旧库迁移]');
t('旧条目补身份：主人 4.0 / 群友 1.5，第二次跑不再改', () => {
  const mk = (id, chat, speaker) => ({
    id, text: '明天要记得带伞', t: '2026-10-28T10:00:03', region: 'episode', level: 'normal',
    weight: 1, valence: 0, hits: 0, lastHitAt: '', tags: [], gua: 0, ownerId: '100000001',
    src: { file: id + '.md', line: 1, speaker, chat },
  });
  const legacy = [mk('old1', '私聊（100000001）', '匿名'), mk('old2', '示例群（123456）', '阿杰')];
  eq(migrateSpeakerIdentity(legacy, '100000001'), 2, '迁移条数');
  eq(legacy[0].weight, 4, '主人权重');
  eq(legacy[0].src.speakerId, '100000001', '主人身份');
  ok((legacy[0].gua & 8) === 8, `主人四爻，gua=${legacy[0].gua}`);
  eq(legacy[1].weight, 1.5, '群友权重');
  eq(legacy[1].src.speakerId, '', '群友身份');
  eq(legacy[1].gua & 8, 0, '群友四爻');
  eq(migrateSpeakerIdentity(legacy, '100000001'), 0, '幂等');
});
t('迁移不覆盖巩固过的权重（只补身份）', () => {
  const e = {
    id: 'promoted', text: '我已经把存档放在 D 盘了', t: '2026-10-28T10:00:09', region: 'episode',
    level: 'important', weight: 1.2, valence: 0, hits: 5, lastHitAt: '', tags: [], gua: 0, ownerId: '100000001',
    src: { file: 'p.md', line: 1, speaker: '匿名', chat: '私聊（100000001）' },
  };
  migrateSpeakerIdentity([e], '100000001');
  eq(e.weight, 1.2, '晋升过的权重不该被重置');
  eq(e.src.speakerId, '100000001', '身份照补');
});
t('旧条目补情绪价：按同一本词典算，只动 valence/gua，幂等', () => {
  const mk = (id, text, valence) => ({
    id, text, t: '2026-10-28T10:00:03', region: 'episode', level: 'normal',
    weight: 1.5, valence, hits: 0, lastHitAt: '', tags: [], gua: 0, ownerId: '100000001',
    src: { file: id + '.md', line: 3, speaker: '阿杰', chat: '示例群（123456）', speakerId: '' },
  });
  const legacy = [
    mk('neg', '今天好烦，事情太多了', 0),
    mk('pos', '今天特别开心', 0),
    mk('neutral', '今天下午三点开会', 0),
    mk('kept', '别烦我', -1), // 已有情绪价 → 不覆盖
  ];
  eq(migrateEntryValence(legacy, '100000001'), 2, '只有两条能算出情绪价');
  eq(legacy[0].valence, -1, '负面句补成 -1');
  eq(legacy[1].valence, 1, '正面句补成 1');
  eq(legacy[2].valence, 0, '中性句仍是 0');
  eq(legacy[3].valence, -1, '已有情绪价不覆盖');
  eq(legacy[0].gua & 1, 0, '初爻跟着 valence 变成阴');
  eq(legacy[1].gua & 1, 1, '正面 → 初爻阳');
  eq(legacy[0].text, '今天好烦，事情太多了', '正文不能动（证据链/内容指纹）');
  eq(legacy[0].id, 'neg', 'id 不能动');
  eq(migrateEntryValence(legacy, '100000001'), 0, '第二次跑不再改（幂等）');
});
t('迁移：把判反的历史情绪价改回来（只改反号的/该归零的，同向不覆盖）', () => {
  const mk = (id, text, valence) => ({
    id, text, t: '2026-10-30T16:36:00', region: 'preference', level: 'normal',
    weight: 4, valence, hits: 1, lastHitAt: '', tags: [], gua: 0, ownerId: '100000001',
    src: { file: id + '.md', line: 41, speaker: '匿名', chat: '私聊（100000001）', speakerId: '' },
  });
  const list = [
    mk('wrong', '没事，看你喜不喜欢玩狼人杀，你喜欢玩的话你可以每天把三局玩满，不喜欢就不玩', -0.33), // 判反 → 归零
    mk('decayed', '今天好烦', -0.18),                          // 同向（×0.98 衰减后的值）→ 不覆盖
    mk('double', '我不是不开心', -1),                          // 双否判反 → +1
  ];
  eq(migrateNegationValence(list, '100000001'), 2, '两条要改（归零 + 反号），衰减那条不动');
  eq(list[0].valence, 0, '判反的改成中性');
  eq(list[1].valence, -0.18, '同向不覆盖 —— 保住每晚 ×0.98 的衰减');
  eq(list[2].valence, 1, '双否改成正面');
  eq(list[0].text, '没事，看你喜不喜欢玩狼人杀，你喜欢玩的话你可以每天把三局玩满，不喜欢就不玩', '正文不能动');
  eq(migrateNegationValence(list, '100000001'), 0, '幂等：再跑一次 0 改动');
});

console.log('\n[Coo 窗口对话]');
t('desktop-pet.message 能解析成归档行（主人 / 与 QQ 私聊同一会话）', () => {
  const p = parsePetLine(
    { type: 'desktop-pet.message', text: '[11:16] [typed] 主人:你能回复QQ空间的评论吗', meta: { via: 'chat', text: '你能回复QQ空间的评论吗' } },
    '100000001',
  );
  eq(p.chatName, '私聊');
  eq(p.chatAddr, 'private:100000001');
  eq(p.personName, '主人');
  eq(p.personId, '100000001');
  eq(p.body, '你能回复QQ空间的评论吗');
});
t('没有 meta.text 时从「[时间] [typed] 主人:」里剥出正文', () => {
  const p = parsePetLine({ type: 'desktop-pet.message', text: '[10-26 周一 23:07] [typed] 主人:在网上搜索一个大肥鱼的头像', meta: {} }, '100000001');
  eq(p.body, '在网上搜索一个大肥鱼的头像');
});
t('空正文返回 null，不会有空记忆', () => {
  eq(parsePetLine({ type: 'desktop-pet.message', text: '[11:16] [typed] 主人:', meta: {} }, '100000001'), null);
});

await ta('世界层：归档一条带情绪的消息 → emotions.jsonl 立刻多一条（带出处）', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'emotion-archive');
  mkdirSync(mem, { recursive: true });
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  w.host = {
    log: { info() {}, warn() {}, debug() {} },
    store: {
      latestCursor: () => 1,
      range: () => [{
        cursor: 1,
        type: 'desktop-pet.message',
        ts: '2026-10-30T15:40:00',
        text: '[15:40] [typed] 主人:今天真的好烦，昨晚又睡不着',
        meta: { via: 'chat', text: '今天真的好烦，昨晚又睡不着' },
      }],
    },
  };
  w.archiveCursor = 0;
  await w.archiveTick();
  const rows = loadEmotions(join(mem, 'emotions.jsonl'));
  eq(rows.length, 1, '应当记下 1 条情绪');
  ok(rows[0].valence < 0, `负面情绪价，实际 ${rows[0].valence}`);
  ok(['烦', '睡不着'].includes(rows[0].label), `标签应当是命中的情绪词，实际 ${rows[0].label}`);
  includes(rows[0].src.file, '私聊', '出处要指到归档文件');
  ok(rows[0].src.line >= 1, `行号要 ≥1，实际 ${rows[0].src.line}`);
  // 幂等：同一批事件重扫一遍不会重复记（按消息 id 去重；没有 id 就按时间+正文）
  w.archiveCursor = 0;
  await w.archiveTick();
  eq(loadEmotions(join(mem, 'emotions.jsonl')).length, 1, '重扫同一批事件不应重复记');
  await w.stop();
});
await ta('归档：她自己的 pet_say 记成「她的情绪」，别人的仍算气氛', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'self-emotion-archive');
  mkdirSync(mem, { recursive: true });
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  w.host = {
    log: { info() {}, warn() {}, debug() {} },
    store: {
      latestCursor: () => 2,
      range: () => [
        {
          cursor: 1, type: 'desktop-pet.message', ts: '2026-10-30T15:40:00',
          text: '[15:40] [typed] 主人:今天真的好烦，昨晚又睡不着',
          meta: { via: 'chat', text: '今天真的好烦，昨晚又睡不着' },
        },
        {
          // 实测形状：Coo 把 pet_say 存成 desktop-pet.self + kind:'say'（archive-only，世界读得到）
          cursor: 2, type: 'desktop-pet.self', ts: '2026-10-30T15:41:00',
          text: '好啦好啦，我陪着你。',
          meta: { kind: 'say', beats: [{ text: '好啦好啦，我陪着你。', mood: { id: 'happy' } }] },
        },
      ],
    },
  };
  w.archiveCursor = 0;
  await w.archiveTick();
  const rows = loadEmotions(join(mem, 'emotions.jsonl'));
  eq(rows.length, 2, '两条都要进台账');
  const self = rows.filter((r) => r.owner === 'self');
  const other = rows.filter((r) => r.owner === 'other');
  eq(self.length, 1, '她的那条标成 self');
  eq(other.length, 1, '主人的那条标成 other（气氛）');
  eq(self[0].label, '开心', '按她的表情（happy）');
  ok(self[0].valence > 0, `表情 happy 应当偏正面，实际 ${self[0].valence}`);
  ok(['烦', '睡不着'].includes(other[0].label), `别人那条仍按词典，实际 ${other[0].label}`);
  // 幂等：重扫不重复记
  w.archiveCursor = 0;
  await w.archiveTick();
  eq(loadEmotions(join(mem, 'emotions.jsonl')).length, 2, '重扫同一批事件不应重复记');
  await w.stop();
});
await ta('「情绪」页签的数据：她自己 / 气氛 / 按天分组 / 按人', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'mood-panel');
  mkdirSync(mem, { recursive: true });
  // 0.7.0 修：这里原来写死 2026-10-30 的时刻，隔天再跑就掉出 48 小时窗口 → 假失败。
  // 改成相对现在：别人两条（1 小时前 / 26 小时前，都在窗口内、跨两天），她自己一条（10 分钟前）。
  const nowMs = Date.now();
  const iso = (minAgo) => new Date(nowMs - minAgo * 60000).toISOString();
  const dayOf = (ms) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const rec = (o) => JSON.stringify({
    id: '', at: iso(0), pos: 0, neg: 1, intensity: 0.5,
    chat: '私聊（100000001）', speaker: '主人', speakerId: '100000001', src: { file: 'a.md', line: 7 }, ...o,
  });
  writeFileSync(join(mem, 'emotions.jsonl'), [
    rec({ t: iso(60), valence: -0.33, label: '烦', text: '今天有点烦' }),
    rec({ t: iso(26 * 60), valence: 0.8, label: '开心', text: '今天很开心' }),
    rec({ t: iso(10), valence: -0.3, label: '慌张', text: '哎——被拎起来了', owner: 'self', speaker: '青', speakerId: '' }),
  ].join('\n') + '\n', 'utf8');
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  const d = await w.invoke('emotion', 'mood', []);
  eq(d.ok, true);
  eq(d.totals.records, 3, '三条都在台账里');
  eq(d.totals.self, 1, '她自己 1 条');
  eq(d.totals.other, 2, '别人 2 条');
  ok(d.days.length >= 2, `按天分成至少两组，实际 ${d.days.length}`);
  eq(d.days[0].day, dayOf(nowMs - 10 * 60000), '最近一组是她那条所在的日期');
  const selfCard = d.self, amb = d.ambient;
  ok(selfCard.count >= 1, `她自己的心情应当有数，实际 ${selfCard.count}`);
  eq(amb.count, 2, '气氛应当有别人的两条');
  eq(d.people.length >= 1, true, '按人统计至少有一行');
  ok(d.people[0].who, `按人统计要有人名，实际 ${JSON.stringify(d.people[0])}`);
});

console.log('\n[合并规则]');
t('长度门槛：纯点名不会吞掉带内容的那句', () => {
  eq(shouldMerge({ text: '@1404485070', region: 'relation' }, { text: '@1404485070 看看白丝', region: 'relation' }), false);
  eq(shouldMerge({ text: '在群里放一首«邦友的酒»', region: 'episode' }, { text: '在群里放一首«邦有的酒»', region: 'episode' }), true);
});
t('极性护栏：否定句不会被肯定句吞掉（青说的「不喜欢被记成喜欢」）', () => {
  // 实测旧规则：jaccard 0.625 / containment 0.833 → 会合并，并保留 weight 高的那条
  eq(shouldMerge({ text: '她喜欢喝冰美式', region: 'preference' }, { text: '她不喜欢喝冰美式', region: 'preference' }), false);
  eq(shouldMerge({ text: '我讨厌你', region: 'relation' }, { text: '我不讨厌你', region: 'relation' }), false, '去掉「不」几乎同一句 → 不合并');
  eq(shouldMerge({ text: '以后可以发图', region: 'habit' }, { text: '以后不可以发图', region: 'habit' }), false, '「别/不」的有无不同就不合并');
  eq(shouldMerge({ text: '今天好烦', region: 'episode' }, { text: '今天好烦啊', region: 'episode' }), true, '同向的近重复照常合并');
});

console.log('\n[翻唱点歌]');
t('下单：写票进队列，带 sig；缺 .queue.key 就明确拒单', () => {
  const q = mkdtempSync(join(tmpdir(), 'ft-cover-'));
  // 没有密钥 → 不能下单（runner 会拒，我们不能假装成功）
  const noKey = enqueueCover({ sing: '小星星' }, { queueDir: q });
  eq(noKey.ok, false);
  includes(noKey.error, 'queue.key');

  writeFileSync(join(q, '.queue.key'), 'k-test\n', 'utf8');
  eq(readQueueKey([q]).key, 'k-test');
  const r = enqueueCover({ sing: '小星星', dur: 30, qq: '100000001' }, { queueDir: q, now: 1793000000000 });
  ok(r.ok, `应当下单成功，实际 ${r.ok ? '' : r.error}`);
  includes(r.file, 'ticket-1793000000000.json');
  const job = JSON.parse(readFileSync(r.file, 'utf8'));
  eq(job.sig, 'k-test', 'sig 必须带上（runner 靠它认单）');
  eq(job.sing, '小星星');
  eq(job.dur, 30);
  eq(job.qq, '100000001');
  eq(pendingCount(q), 1, '队列里应能看到这 1 单');
  // 第二单：ahead = 前面已有 1 单
  const r2 = enqueueCover({ sing: '雨爱' }, { queueDir: q, now: 1793000000001 });
  eq(r2.ok && r2.ahead, 1);
});
t('空字段不写进票里（否则 runner 会当成给了空值）', () => {
  const q = mkdtempSync(join(tmpdir(), 'ft-cover2-'));
  writeFileSync(join(q, '.queue.key'), 'k\n', 'utf8');
  const r = enqueueCover({ sing: '雨爱', dur: Number.NaN, group: '', title: undefined }, { queueDir: q, now: 1793000000002 });
  ok(r.ok);
  const job = JSON.parse(readFileSync(r.file, 'utf8'));
  ok(!('dur' in job) && !('group' in job) && !('title' in job), `不该留空字段：${JSON.stringify(job)}`);
});
t('灯：关着→offline，缺密钥/缺 runner→error，齐了→online', () => {
  const q = mkdtempSync(join(tmpdir(), 'ft-cover3-'));
  const base = { enabled: true, queueDir: q };
  eq(coverLamp({ ...coverStatus(base), enabled: false }).state, 'offline');
  const noKey = coverLamp(coverStatus(base));
  eq(noKey.state, 'error');
  includes(noKey.hint, 'queue.key');

  writeFileSync(join(q, '.queue.key'), 'k\n', 'utf8');
  const noRunner = coverLamp(coverStatus(base));
  eq(noRunner.state, 'error', '没有 runner.lock = runner 没在跑');
  includes(noRunner.hint, 'runner');

  // 用一个真的活着的进程当「runner」：就是当前 node 自己
  writeFileSync(join(q, 'runner.lock'), JSON.stringify({ pid: process.pid, started: new Date().toISOString() }), 'utf8');
  const online = coverLamp(coverStatus(base));
  eq(online.state, 'online', `应当 online，实际 ${online.state} / ${online.hint}`);
  includes(online.hint, 'runner 在跑');
});
t('歌单计数与票面描述', () => {
  const sb = mkdtempSync(join(tmpdir(), 'ft-sb-'));
  eq(songbookCount(sb), 0, '没有 index.json 就是 0，不编数');
  writeFileSync(join(sb, 'index.json'), JSON.stringify({ songs: [{ t: 'a' }, { t: 'b' }] }), 'utf8');
  eq(songbookCount(sb), 2);
  eq(describeTicket({ sing: '小星星', dur: 45 }), '《小星星》45 秒');
  includes(describeTicket({ sing: '雨爱', full: true }), '整首');
  includes(describeTicket({ sing: '雨爱', acapella: true, force: true }), '干声/强制重做');
});

console.log('\n[歌曲库]');
t('歌曲库清单：倒序、保留原始下标、认得出干声和缺文件', () => {
  const sb = join(dir, 'songbook');
  mkdirSync(sb, { recursive: true });
  const a = join(sb, 'a.wav');
  const av = join(sb, 'a_纯人声.wav');
  writeFileSync(a, Buffer.alloc(2048, 65));
  writeFileSync(av, Buffer.alloc(1024, 66));
  writeFileSync(join(sb, 'index.json'), JSON.stringify({
    songs: [
      { title: '旧歌', file: a, vocalFile: av, duration: 12, addedAt: '2026-10-27T10:00:00Z', source: 'https://x' },
      { title: '新歌', file: join(sb, 'gone.wav'), duration: 3, addedAt: '2026-10-28T10:00:00Z' },
      // runner 自动登记的「干声影子条目」：标题带 _纯人声、时长 0，应该被列表过滤掉
      { title: '旧歌_纯人声', file: av, duration: 0, addedAt: '2026-10-27T11:00:00Z' },
    ],
  }), 'utf8');
  const list = songbookList(sb);
  eq(list.songs.length, 2);
  eq(list.songs[0].title, '新歌', '按加入时间倒序');
  eq(list.songs[0].i, 1, '原始下标');
  eq(list.songs[0].missing, true, '缺文件');
  eq(list.songs[1].title, '旧歌');
  eq(list.songs[1].i, 0);
  eq(list.songs[1].hasVocal, true, '干声');
  ok(list.songs[1].sizeKB > 0, '体积');
});
await ta('试听按原始下标取文件；文件丢了要报错', async () => {
  const sb = join(dir, 'songbook');
  const full = await songbookAudio(sb, 0, false);
  ok(full.$binary && full.$binary.mime === 'audio/wav', '二进制信封');
  eq(Buffer.from(full.$binary.base64, 'base64').length, 2048, '取到的字节数');
  ok((await songbookAudio(sb, 0, true)).$binary.base64.length > 0, '干声也能取');
  let threw = false;
  try { await songbookAudio(sb, 1, false); } catch { threw = true; }
  ok(threw, '缺文件应该抛错');
});
t('大文件（>24MB）标记试听压缩；压缩路径与 ffmpeg 候选有固定优先级', () => {
  // 25MB 的假 wav：只验证「标记」这一层，不真转码（转码在真机上由 ffmpeg 做）
  const sb2 = join(dir, 'songbook-big');
  mkdirSync(sb2, { recursive: true });
  const big = join(sb2, 'big.wav');
  writeFileSync(big, Buffer.alloc(25 * 1024 * 1024, 0));
  writeFileSync(join(sb2, 'index.json'), JSON.stringify({
    songs: [{ title: '大歌', file: big, duration: 245, addedAt: '2026-10-29T10:30:45Z' }],
  }), 'utf8');
  const list = songbookList(sb2);
  eq(list.limitMB, 24, '面板直传上限');
  eq(list.songs[0].needsPreview, true, '超过 24MB 要标记「试听压缩」');
  eq(previewFileOf(sb2, big), join(sb2, '.preview', 'big.m4a'), '压缩缓存落在 .preview/<原名>.m4a');
  const cands = ffmpegCandidates('D:\\tools\\ffmpeg.exe');
  eq(cands[0], 'D:\\tools\\ffmpeg.exe', '配置的路径排第一');
  ok(cands.includes('ffmpeg'), 'PATH 里的 ffmpeg 也在候选里');
});
t('没有索引时不崩，给人话错误', () => {
  const empty = join(dir, 'no-songbook');
  const list = songbookList(empty);
  eq(list.songs.length, 0);
  includes(list.error, 'index.json');
});

t('删歌：条目和文件一起删，影子条目跟着走，别的歌不动', () => {
  const sb = join(dir, 'songbook-del');
  mkdirSync(sb, { recursive: true });
  const a = join(sb, 'a.wav');
  const av = join(sb, 'a_纯人声.wav');
  const b = join(sb, 'b.wav');
  writeFileSync(a, Buffer.alloc(4096, 1));
  writeFileSync(av, Buffer.alloc(2048, 2));
  writeFileSync(b, Buffer.alloc(1024, 3));
  mkdirSync(join(sb, '.preview'), { recursive: true });
  writeFileSync(join(sb, '.preview', 'a.m4a'), Buffer.alloc(512, 4));
  writeFileSync(join(sb, 'index.json'), JSON.stringify({
    songs: [
      { title: 'A', file: a, vocalFile: av, duration: 10, addedAt: '2026-10-27T10:00:00Z' },
      // runner 自动登记的「干声影子条目」：删正主时要跟着删
      { title: 'A_纯人声', file: av, duration: 0, addedAt: '2026-10-27T11:00:00Z' },
      { title: 'B', file: b, duration: 10, addedAt: '2026-10-28T10:00:00Z' },
    ],
  }), 'utf8');
  const r = songbookDelete(sb, 0);
  eq(r.ok, true, r.error || '');
  eq(r.title, 'A');
  eq(r.removedEntries, 2, '正主 + 影子条目');
  eq(existsSync(a), false, '成品文件删了');
  eq(existsSync(av), false, '干声文件删了');
  eq(existsSync(join(sb, '.preview', 'a.m4a')), false, '试听缓存也清掉');
  eq(existsSync(b), true, '别的歌不动');
  ok(r.freedKB >= 6, '释放体积有数');
  includes(r.message, '已删除');
  const list = songbookList(sb);
  eq(list.songs.length, 1);
  eq(list.songs[0].title, 'B');
});

t('删歌：库外文件绝不删；共享干声保留', () => {
  const sb = join(dir, 'songbook-guard');
  mkdirSync(sb, { recursive: true });
  const outside = join(dir, 'outside.wav');
  const shared = join(sb, 'shared_纯人声.wav');
  const a = join(sb, 'a.wav');
  writeFileSync(outside, Buffer.alloc(1024, 9));
  writeFileSync(shared, Buffer.alloc(1024, 8));
  writeFileSync(a, Buffer.alloc(1024, 7));
  writeFileSync(join(sb, 'index.json'), JSON.stringify({
    songs: [
      { title: '越界', file: outside, duration: 10, addedAt: '2026-10-27T10:00:00Z' },
      { title: 'A', file: a, vocalFile: shared, duration: 10, addedAt: '2026-10-28T10:00:00Z' },
      { title: 'C', file: join(sb, 'c.wav'), vocalFile: shared, duration: 10, addedAt: '2026-10-29T10:00:00Z' },
    ],
  }), 'utf8');
  const r1 = songbookDelete(sb, 0);
  eq(r1.ok, true, r1.error || '');
  eq(existsSync(outside), true, '索引指到库外的文件不删');
  ok(r1.keptFiles.length >= 1, '报出保留了哪个');
  const r2 = songbookDelete(sb, 0);
  eq(r2.ok, true, r2.error || '');
  eq(existsSync(shared), true, '还被别的条目引用的干声保留');
  ok(r2.keptFiles.includes('shared_纯人声.wav'), '保留清单里写明');
});

t('删歌：没有那首就给一句人话，不改索引', () => {
  const sb = join(dir, 'songbook-del');
  const before = readFileSync(join(sb, 'index.json'), 'utf8');
  const r = songbookDelete(sb, 99);
  eq(r.ok, false);
  includes(String(r.error), '99');
  eq(readFileSync(join(sb, 'index.json'), 'utf8'), before, '索引没动');
});

console.log('\n[记忆导航 · 记忆检视]');
const mkNavEntry = (id, over = {}) => ({
  id,
  text: `记忆 ${id}`,
  t: '2026-10-30T10:00:00',
  region: 'fact',
  level: 'normal',
  weight: 1.5,
  valence: 0,
  hits: 0,
  lastHitAt: '',
  lastSeenAt: '',
  recallCount: 0,
  tags: [],
  imp: 0,
  src: { file: '2026-10-30/群1（111111111）.md', line: 1, speaker: '阿杰', chat: '群1（111111111）', speakerId: '' },
  ...over,
});
t('导航分面：类型/会话/人/情绪/等级/重要度/日期/清晰度/想起/状态都能数对', () => {
  const entries = [
    mkNavEntry('a', { text: '今天晚上打游戏', tags: ['游戏', '晚上', '群1（111111111）', '阿杰'], imp: 10 }),
    mkNavEntry('b', {
      text: '主人说喜欢我', region: 'relation', level: 'important', valence: 1, imp: 55, pin: true, weight: 4,
      t: '2026-10-29T09:00:00', tags: ['游戏'], recallCount: 1,
      src: { file: 'x.md', line: 2, speaker: '匿名', chat: '私聊（100000001）', speakerId: '100000001' },
    }),
    mkNavEntry('c', { text: '今天好烦', region: 'flash', valence: -1, imp: 80, weight: 7, t: '2026-10-28T20:00:00', recallCount: 5 }),
    mkNavEntry('d', { text: '被合并的旧话', invalid: true }),
    mkNavEntry('e', { text: '被隐藏的话', hidden: true }),
  ];
  const nav = buildNav(entries, { ownerId: '100000001', now: Date.parse('2026-10-30T12:00:00') });
  eq(nav.total, 5); eq(nav.alive, 3); eq(nav.merged, 1); eq(nav.hidden, 1);
  const facet = (k) => nav.facets.find((f) => f.key === k)?.items || [];
  const countOf = (k, key) => facet(k).find((x) => x.key === key)?.count ?? 0;
  eq(countOf('region', 'fact'), 1, '已合并/隐藏的不进类型计数');
  eq(countOf('region', 'relation'), 1);
  eq(countOf('person', '阿杰'), 2);
  eq(countOf('person', '主人'), 1, '有 ownerId 时主人归一成「主人」');
  eq(countOf('level', 'normal'), 2); eq(countOf('level', 'important'), 1);
  eq(countOf('imp', 'low'), 1); eq(countOf('imp', 'important'), 1); eq(countOf('imp', 'core'), 1);
  eq(countOf('day', '2026-10-30'), 1);
  // 清晰度分档要用「未来某个时间」看，否则刚发生的三条都在 high。
  // 期望值不写死天数：按**当前 τ** 反算（改默认 τ 不该挂测试）。
  const laterNow = Date.parse('2027-01-17T00:00:00');
  const later = buildNav(entries, { ownerId: '100000001', now: laterNow });
  const laterOf = (k, key) => (later.facets.find((f) => f.key === k)?.items || []).find((x) => x.key === key)?.count ?? 0;
  const bucketOf = (e) => {
    const d = decayOf(e, laterNow);
    return d >= 0.7 ? 'high' : d >= 0.35 ? 'mid' : 'low';
  };
  const want = { high: 0, mid: 0, low: 0 };
  for (const e of entries.filter((x) => !x.invalid && !x.hidden)) want[bucketOf(e)] += 1;
  ok(want.low + want.mid + want.high === 3, '三条有效记忆都要落进某一档');
  eq(laterOf('fresh', 'high'), want.high, '清楚档计数与 decayOf 一致');
  eq(laterOf('fresh', 'mid'), want.mid, '模糊档计数与 decayOf 一致');
  eq(laterOf('fresh', 'low'), want.low, '只剩印象档计数与 decayOf 一致');
  eq(countOf('recall', 'never'), 1); eq(countOf('recall', 'some'), 1); eq(countOf('recall', 'often'), 1);
  eq(countOf('state', 'pin'), 1); eq(countOf('state', 'merged'), 1); eq(countOf('state', 'hidden'), 1);
  eq(facet('region').find((x) => x.key === 'flash')?.name, '情绪闪回', '类型显示中文名');
  // 2026-10-30 晚：情绪价分面撤了（328/357 都是 0，没区分度）；要看情绪去「情绪」页签，
  // 单条的情绪价在「检视」里仍然能看。matchFacet 还认 emotion（老链接/接口不炸），只是不再出分面。
  eq(nav.facets.some((f) => f.key === 'emotion'), false, '情绪价分面已撤');
  ok(matchFacet(entries[1], 'emotion', 'pos'), 'matchFacet 仍然认 emotion（兼容旧调用）');
  // 只有一个桶装下全部的分面不占页签（此刻三条都是「清楚」）
  eq(nav.facets.some((f) => f.key === 'fresh'), false, '没区分度的分面收起');
  ok(later.facets.some((f) => f.key === 'fresh'), '库变老以后清晰度分面自己回来');
});

t('她自己：导航把人分成 她说的 / 周反思 / 别人说她', () => {
  const mk = (id, text, region, tags) => ({
    id, text, region, tags, t: '2026-11-02T09:00:00', level: 'normal', weight: 1.5,
    valence: 0, hits: 0, lastHitAt: '', invalid: false,
    src: { file: 'x', line: 1, speaker: '青', chat: '她自己' },
  });
  const rows = [
    mk('say1', '我觉得安静待着也挺好', 'self', ['她说的', '她自己']),
    mk('refl', '这一周我发现自己的一个惯性', 'self', ['周反思', '自我']),
    mk('about', '你是独一无二的青', 'self', ['私聊']),
    mk('fact', '明天要带伞', 'episode', ['私聊']),
  ];
  const nav = buildNav(rows);
  const mine = nav.facets.find((f) => f.key === 'mine');
  ok(mine, '「她自己」分面必须存在（哪怕只有一个桶也留）');
  const c = (k) => (mine.items.find((x) => x.key === k)?.count ?? 0);
  eq(c('say'), 1); eq(c('reflect'), 1); eq(c('about'), 1);
  eq(rows.filter((r) => matchFacet(r, 'mine', 'say')).map((r) => r.id).join(','), 'say1');
  eq(rows.filter((r) => matchFacet(r, 'mine', 'reflect')).map((r) => r.id).join(','), 'refl');
  eq(rows.filter((r) => matchFacet(r, 'mine', 'about')).map((r) => r.id).join(','), 'about');
});

t('她自己：问句从「自我」搬到「情景」，幂等', () => {
  const mk = (id, text, region, tags) => ({
    id, text, region, tags, t: '2026-11-01T09:00:00', level: 'normal', weight: 1.5,
    valence: 0, hits: 0, lastHitAt: '', invalid: false, src: { file: 'x', line: 1, speaker: '匿名', chat: '私聊（1）' },
  });
  const rows = [
    mk('q1', '你11月1日有什么安排', 'self', ['私聊']),
    mk('q2', '你今天额度是不是花超了', 'self', ['私聊']),
    mk('id1', '你是独一无二的青', 'self', ['私聊']),
    mk('refl', '这一周我发现自己的一个惯性', 'self', ['周反思', '自我']),
    mk('say', '我觉得安静待着也挺好', 'self', ['她说的', '她自己']),
  ];
  eq(migrateSelfQuestions(rows), 2, '只搬两个问句');
  eq(rows.map((r) => r.region).join(','), 'episode,episode,self,self,self');
  eq(migrateSelfQuestions(rows), 0, '幂等：再跑一次不动');
});

t('导航列表：分面/搜索/排序/分页/节点过滤', () => {
  const entries = [
    mkNavEntry('a', { text: '今天晚上打游戏', tags: ['游戏'], weight: 1.5, imp: 10 }),
    mkNavEntry('b', {
      text: '主人说喜欢我', region: 'relation', valence: 1, weight: 4, imp: 55,
      src: { file: 'x.md', line: 2, speaker: '匿名', chat: '私聊（100000001）', speakerId: '100000001' },
    }),
    mkNavEntry('c', { text: '今天好烦', region: 'flash', valence: -1, weight: 7, imp: 80 }),
    mkNavEntry('d', { text: '被合并的旧话', invalid: true }),
  ];
  eq(queryEntries(entries, { facet: 'region', value: 'fact' }).total, 1);
  eq(queryEntries(entries, { facet: 'person', value: '主人' }, { ownerId: '100000001' }).total, 1);
  eq(queryEntries(entries, { q: '游戏' }).total, 1, '搜索正文');
  eq(queryEntries(entries, { q: '阿杰' }).total, 2, '搜索说话人（已合并的不算）');
  eq(queryEntries(entries, { sort: 'weight' }).rows[0].id, 'c', '按权重降序');
  eq(queryEntries(entries, { sort: 'imp' }).rows[0].id, 'c');
  const page = queryEntries(entries, { sort: 'weight', limit: 1, offset: 1 });
  eq(page.total, 3); eq(page.rows.length, 1); eq(page.rows[0].id, 'b', '第二页');
  eq(queryEntries(entries, { nodeKind: 'person', nodeLabel: '阿杰' }).total, 2, '节点过滤：人');
  eq(queryEntries(entries, { nodeKind: 'person', nodeUid: '100000001' }, { ownerId: '100000001' }).total, 1, '节点过滤：按 QQ');
  eq(queryEntries(entries, { nodeKind: 'chat', nodeLabel: '群1（111111111）' }).total, 2, '节点过滤：会话名');
  eq(queryEntries(entries, { nodeKind: 'chat', nodeUid: 'chat:111111111' }).total, 2, '节点过滤：会话号');
  eq(queryEntries(entries, { facet: 'state', value: 'merged' }).rows[0].id, 'd', '状态里能看见已合并');
  eq(queryEntries(entries, {}).total, 3, '默认不列已合并/隐藏');
});

t('检视参数：τ 按 imp 分档、卦六爻、五因子与 scoreImportance 同口径', () => {
  const now = Date.parse('2026-10-30T12:00:00');
  const base = mkNavEntry('x', {
    text: '主人说 12 点开会', weight: 7.2, imp: 55, valence: 1, hits: 3, lastHitAt: '2026-10-29T10:00:00',
    src: { file: 'x.md', line: 9, speaker: '匿名', chat: '私聊（100000001）', speakerId: '100000001' },
  });
  const b = describeEntry(base, { now, ownerId: '100000001' });
  eq(b.derived.tauDays, 90, 'imp 55 → important 档 τ=90');
  ok(b.derived.decay > 0 && b.derived.decay <= 1);
  eq(b.derived.baseWeight, 4, '主人基线 4.0');
  eq(b.derived.ownerBonus, 1.8, '主人检索加成 1.8');
  eq(b.derived.gua.bits.length, 6, '六爻都要列出来');
  eq(b.derived.gua.bits.filter((x) => x.on).length, b.derived.gua.bits.filter((x) => x.on).length);
  const code = b.derived.gua.bits.reduce((s, x) => s + (x.on ? x.bit : 0), 0);
  eq(code, b.derived.gua.code, '各爻位相加应等于卦码');
  eq(b.derived.impFactors.score, scoreImportance(base, { now, ownerIds: ['100000001'] }), '检视里的 imp 必须和巩固同口径');
  ok(b.raw && b.raw.vecDim === 0, '原始条目里向量用维度表示');
  ok(!('vec' in b.raw), '原始 JSON 不带大数组');
  eq(describeEntry(mkNavEntry('y', { imp: 80 }), { now }).derived.tauDays, 365, 'core 档 τ=365');
  eq(describeEntry(mkNavEntry('z', { imp: 10 }), { now }).derived.tauDays, currentTauDays().normal, 'normal 档 τ');
});

await ta('世界层：nav / entries / entry 三个只读方法（含出处原文与错误）', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'nav-mem');
  mkdirSync(join(mem, '2026-10-30'), { recursive: true });
  const archive = join(mem, '2026-10-30', '群1（111111111）.md');
  writeFileSync(archive, [
    '# 群1',
    '',
    '- 10:00:00 **阿杰**(QQ:222222222)：今天下午三点开会',
    '- 10:05:00 **阿杰**(QQ:222222222)：晚上一起打游戏',
    '',
  ].join('\n'), 'utf8');
  const rows = [
    { id: 'n1', text: '今天下午三点开会', t: '2026-10-30T10:00:00', region: 'fact', level: 'normal', weight: 1.5, valence: 0, hits: 0, lastHitAt: '', tags: ['开会'], imp: 30, src: { file: '2026-10-30/群1（111111111）.md', line: 3, speaker: '阿杰', chat: '群1（111111111）', speakerId: '222222222' } },
    { id: 'n2', text: '晚上一起打游戏', t: '2026-10-30T10:05:00', region: 'habit', level: 'important', weight: 4, valence: 1, hits: 2, lastHitAt: '2026-10-30T11:00:00', tags: ['游戏'], imp: 60, src: { file: '2026-10-30/群1（111111111）.md', line: 4, speaker: '阿杰', chat: '群1（111111111）', speakerId: '222222222' } },
    { id: 'n3', text: '被合并掉的旧话', t: '2026-10-29T10:00:00', region: 'fact', level: 'normal', weight: 1.5, valence: 0, hits: 0, lastHitAt: '', tags: [], imp: 0, invalid: true, dupOf: 'n1', src: { file: '2026-10-29/x.md', line: 1, speaker: '阿杰', chat: '群1（111111111）', speakerId: '222222222' } },
  ];
  writeFileSync(join(mem, 'entries.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  cfg.memory.ownerId = '100000001';
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  const nav = await w.invoke('brain', 'nav', []);
  eq(nav.total, 3); eq(nav.alive, 2); eq(nav.merged, 1);
  const list = await w.invoke('brain', 'entries', [{ facet: 'region', value: 'habit', limit: 5 }]);
  eq(list.total, 1); eq(list.rows[0].id, 'n2'); eq(list.rows[0].regionName, '习惯');
  const onlyGame = await w.invoke('brain', 'entries', [{ q: '游戏' }]);
  eq(onlyGame.total, 1);
  const detail = await w.invoke('brain', 'entry', ['n1']);
  eq(detail.row.id, 'n1');
  eq(detail.source.ok, true, '能读到出处原文');
  includes(detail.source.raw, '今天下午三点开会');
  eq(detail.derived.tauDays, currentTauDays().normal);
  ok(detail.nodes.includes('person:222222222'), '知道它挂在谁身上');
  let threw = false;
  try { await w.invoke('brain', 'entry', ['不存在']); } catch { threw = true; }
  ok(threw, '查不到要给明确错误');
});

console.log('\n[检索与闸门]');
const entries = loadEntries(entriesFile);
t('分词：中文 2-gram + 去停用词', () => {
  const toks = tokenize('明天要带伞');
  ok(toks.includes('明天') && toks.includes('带伞'));
  ok(!tokenize('我的').includes('我'));
});
t('索引按数组缓存（同一个数组只建一次）', () => {
  const i1 = indexFor(entries);
  const i2 = indexFor(entries);
  ok(i1 === i2);
});
t('覆盖率重排能把相关的那条排前面', () => {
  // stripEcho:false：这句话本身就在库里，默认会被当「回声」剔掉（那是另一条测试的事）
  const rr = recallReranked(entries, '明天要记得带伞', { index: indexFor(entries), covMin: 0.3, cap: 3, stripEcho: false });
  ok(rr.hits.length >= 1);
  includes(rr.hits[0].text, '带伞');
});
t('新话题不因库里没有主题词而高估通用表达的覆盖率', () => {
  const list = [
    { id: 'play', text: '你去星邮玩玩吧，以后我没叫你，你都可以自己玩' },
    { id: 'limit', text: '星邮，做梦，生态箱，你都可以自己玩，别超过警告上限就行' },
  ];
  const query = '加地点，改描写画风，素材库你都可以改';
  const hits = list.map((entry) => ({ ...entry, final: 1 }));
  ok(coverageOf(list, list[0].text, query) < 0.25);
  eq(coverageRank(list, hits, query, 0.25), []);
  eq(coverageRank(list, hits, query, 0.25, expandQuery(query).slice(1).map((variant) => variant.q)), []);
  eq(gateHits(hits, { query, entries: list }).kept, []);
});

t('通用句式不得靠低频过闸，有星邮话题的正例仍可召回', () => {
  const list = [{
    id: 'play', text: '你去星邮玩玩吧，以后我没叫你，你都可以自己玩',
    t: '2026-10-30T16:35:18', region: 'habit', level: 'normal', weight: 4,
    hits: 0, tags: [], gua: 0, src: { file: 'x.md', line: 1, chat: 'private:1' },
  }];
  for (const query of ['地图你都可以修改', '画风你也可以调整', '素材库都可以改']) {
    eq(gateHits([{ ...list[0], final: 1 }], { query, entries: list }).kept, []);
    eq(touchMemories(list.map((entry) => ({ ...entry })), query, Date.now(), { dryRun: true }).touched, []);
  }
  const query = '星邮能不能自己玩';
  const result = recallReranked(list, query, { covMin: 0.25, cap: 2 });
  eq(result.hits.map((hit) => hit.id), ['play']);
  eq(gateHits(result.hits, { query, entries: list }).kept.map((hit) => hit.id), ['play']);
});

t('回声剔除：命中就是这句话本身 → 去掉', () => {
  // 用库里真实存的那句当查询（时间归一化之后正文已不是「明天…」，不能再写死原话）
  const self = entries.find((e) => String(e.text).includes('带伞'));
  ok(self, '库里应当有带伞那条');
  const q = String(self.text);
  const rr = recallReranked(entries, q, { index: indexFor(entries), covMin: 0, cap: 5, stripEcho: false });
  const stripped = stripEchoHits(rr.hits, q);
  ok(stripped.length < rr.hits.length);
  ok(!stripped.some((h) => h.text === q));
});
t('区域收窄改成加权：hint 是 relation，episode 的真答案照样进候选（hard 才整片排除）', () => {
  const mk = (id, text, region) => ({
    id, text, t: '2026-10-30T10:00:00', region, level: 'normal', weight: 1, valence: 0,
    hits: 0, lastHitAt: '', tags: [], gua: 0, src: { file: 'x.md', line: 1, speaker: 'x', chat: '示例群（123456）' },
  });
  const list = [
    mk('r1', '她说过的明天开会安排', 'relation'),
    mk('r2', '她喜欢喝冰美式', 'relation'),
    mk('r3', '她讨厌下雨天', 'relation'),
    mk('truth', '明天下午三点开会讨论附伤机制', 'episode'),
  ];
  eq(getRegionMode(), 'soft', '默认就是 soft（加权）');
  const soft = search(list, '她说明天几点开会', { topK: 5, minScore: 0 });
  ok(soft.some((h) => h.id === 'truth'), `soft 下真答案要在候选里，实际 ${soft.map((h) => h.id).join(',')}`);
  ok(soft.some((h) => h.region === 'relation' && h.regionBoost === 1.15), 'hint 命中的区仍有 1.15 加成');
  setRegionMode('hard');
  try {
    const hard = search(list, '她说明天几点开会', { topK: 5, minScore: 0 });
    ok(!hard.some((h) => h.id === 'truth'), 'hard 是老口径：整片排除 episode（回滚用）');
  } finally {
    setRegionMode('soft');
  }
});
t('多样性挪到输出：池阶段不再挤掉同区第 3 条，输出阶段才限 2 条', () => {
  const mk = (id, text, region) => ({
    id, text, t: '2026-10-30T10:00:00', region, level: 'normal', weight: 1, valence: 0,
    hits: 0, lastHitAt: '', tags: [], gua: 0, src: { file: 'x.md', line: 1, speaker: 'x', chat: '示例群（123456）' },
  });
  const list = [
    mk('a1', '明天三点开会', 'relation'),
    mk('a2', '明天四点开会', 'relation'),
    mk('a3', '明天五点开会', 'relation'),
    mk('a4', '明天六点开会', 'relation'),
    mk('f1', '开会要点：附伤机制', 'fact'),
  ];
  const oldPool = search(list, '明天开会', { topK: 10, minScore: 0, regionCap: 2 });
  const newPool = search(list, '明天开会', { topK: 10, minScore: 0, regionCap: 0 });
  eq(oldPool.filter((h) => h.region === 'relation').length, 2, '老口径池里 relation 只剩 2 条');
  eq(newPool.filter((h) => h.region === 'relation').length, 4, '池阶段不限（regionCap 0）');
  const rr = recallReranked(list, '明天开会', { covMin: 0, cap: 4, stripEcho: false });
  eq(rr.hits.filter((h) => h.region === 'relation').length, 2, '输出阶段同区最多 2 条');
  const hits = [1, 2, 3, 4].map((i) => ({ id: 's' + i, region: 'relation', final: 1 }));
  eq(diversifyByRegion(hits, 3, 2).length, 2, 'diversifyByRegion：cap 3 也只会给 2 条同区');
  eq(diversifyByRegion(hits, 3, 0).length, 3, 'perRegion 0 = 不限（老调用兼容）');
});
t('覆盖度按分句算：跨标点粘出来的「了你」不算信息', () => {
  ok(bigrams('关掉了，你自己玩').has('了你'), '老口径（先删标点再切）会粘出「了你」');
  ok(!clauseBigrams('关掉了，你自己玩').has('了你'), '分句口径不跨标点');
  ok(clauseBigrams('关掉了，你自己玩').has('自己'), '分句里的 gram 照常保留');
  const mk = (id, text, region, final) => ({
    id, text, t: '2026-10-30T10:00:00', region, level: 'normal', weight: 1, valence: 0,
    hits: 0, lastHitAt: '', tags: [], gua: 0, final, src: { file: 'x.md', line: 1, speaker: 'x', chat: '示例群（123456）' },
  });
  const q = '青少年模式我关掉了，你自己玩';
  const list = [
    mk('truth', '没事，以后在到达警告额度钱你可以自己玩', 'habit', 2),
    mk('rival', '我记得你可以联网了，你自己去网上逛一逛吧', 'self', 1),
  ];
  const hit = (id, text, final) => ({ id, text, region: 'x', level: 'normal', weight: 1, hits: 0, t: '2026-10-30T10:00:00', gua: 0, lex: 1, seed: 1, nodeW: 1, guaPenalty: 1, suppress: 1, regionBoost: 1, grounding: 1, spread: 0, moodBias: 1, final });
  const hits = [hit('rival', list[1].text, 1), hit('truth', list[0].text, 2)];
  eq(coverageRank(list, hits, q, 0)[0].id, 'truth', '分句口径：真答案（自己/己玩）压过只粘「了你」的旧话');
  setCovMode('merged');
  try {
    eq(coverageRank(list, hits, q, 0)[0].id, 'rival', '老口径会把「了你」算成覆盖，rival 反而第一 —— 这就是回滚开关');
  } finally {
    setCovMode('clause');
  }
});
t('闸门：回声 / 噪音 / 隐私', () => {
  const CHAT = 'group:123456';
  const ENTRY_CHAT = '示例群（123456）';
  const hit = (id, text, chat = ENTRY_CHAT, region = 'episode') => ({ id, text, region, final: 1, src: { chat } });
  const self = hit('e1', '明天要记得带伞');
  const noise = hit('e2', '据说现在可以在电脑上240帧玩');
  const priv = hit('e3', '私聊里说过的话在这里', '私聊（999999）');
  const g = gateHits([self, noise, priv], { query: '明天要记得带伞', chat: CHAT, entries });
  ok(!g.kept.some((h) => h.id === 'e1'), '回声该丢');
  ok(g.droppedEcho >= 1, `回声计数 ${g.droppedEcho}`);
  ok(!g.kept.some((h) => h.id === 'e2'), '噪音该丢');
  ok(!g.kept.some((h) => h.id === 'e3'), '跨聊私聊该丢');
  ok(g.droppedCrossChat >= 1, `跨聊计数 ${g.droppedCrossChat}`);
});
t('人物卡闸只挡真正的人物画像卡（带 @ 的普通记忆不算）', () => {
  const CHAT = 'group:123456';
  const ENTRY_CHAT = '示例群（123456）';
  const card = {
    id: 'q_card_示例群_1',
    text: '群名片常显示：阿杰；说话风格：爱用省略号；性格：闷骚；常聊：博德之门',
    region: 'relation', final: 1, src: { chat: ENTRY_CHAT },
  };
  const normalAt = {
    id: 'e_at_1',
    text: '@我 你会看视频吗 看看这个视频学习一下附伤机制',
    region: 'relation', final: 1, src: { chat: ENTRY_CHAT },
  };
  eq(isPersonaCard(card), true);
  eq(isPersonaCard(normalAt), false, '带 @ 的普通记忆');
  const g1 = gateHits([card], { query: '今天吃啥', chat: CHAT, entries });
  eq(g1.droppedPersona, 1);
  eq(g1.kept.length, 0);
  const g2 = gateHits([card], { query: '@1419275431 你认识吗', chat: CHAT, entries });
  eq(g2.droppedPersona, 0, '被点名时不该按人物卡丢');
});

console.log('\n[语义兜底]');
t('余弦 / topK：按相似度排序，零向量不算分', () => {
  const q = Float32Array.from([1, 0, 0]);
  eq(Math.round(cosine(q, Float32Array.from([1, 0, 0])) * 1000), 1000);
  eq(Math.round(cosine(q, Float32Array.from([0, 1, 0])) * 1000), 0);
  eq(cosine(q, Float32Array.from([0, 0, 0])), 0, '零向量 → 0，不参与排序');
  const top = semanticTopK(q, [
    { id: 'orth', v: Float32Array.from([0, 1, 0]) },
    { id: 'same', v: Float32Array.from([1, 0, 0]) },
    { id: 'close', v: Float32Array.from([0.9, 0.1, 0]) },
  ], 2);
  eq(top.map((x) => x.id), ['same', 'close']);
});
t('向量落盘：base64 往返不丢精度', () => {
  const v = Float32Array.from([0.1, -0.25, 0.333333, 1, -0.0001]);
  const back = decodeVec(encodeVec(v));
  ok(back, '解回来不能是 null');
  eq([...back].map((x) => Number(x.toFixed(6))), [...v].map((x) => Number(x.toFixed(6))));
  eq(decodeVec('不是 base64'), null, '坏数据 → null（不抛）');
});
t('语义命中过闸：跳过噪音闸（共享 bigram=0 也放行），回声照丢', () => {
  const sem = semanticHitOf({ id: 's1', text: '今天下午在阳台晒被子', region: 'episode' }, 0.9);
  eq(sem.semantic, true);
  eq(sem.final, 0.9);
  const g = gateHits([sem], { query: '他们吵架那件事后来怎么样了', chat: 'group:123456' });
  eq(g.kept.length, 1, '换个说法（零共享 bigram）不该被 G2 当噪音丢掉');
  eq(g.droppedNoise, 0);
  const echo = semanticHitOf({ id: 's2', text: '他们吵架那件事后来怎么样了', region: 'episode' }, 0.95);
  const g2 = gateHits([echo], { query: '他们吵架那件事后来怎么样了', chat: 'group:123456' });
  eq(g2.kept.length, 0, '回声照丢（语义通道不豁免 G1）');
  eq(g2.droppedEcho, 1);
});
t('coverageOf 与 coverageRank 同一口径：原句 = 1，不相干 = 0', () => {
  const has = entries.find((e) => String(e.text).includes('带伞'));
  ok(has, '库里应当有带伞那条');
  eq(Math.round(coverageOf(entries, String(has.text), String(has.text)) * 100), 100);
  eq(coverageOf(entries, '完全无关的一句话在这', '明天要记得带伞'), 0);
});
await ta('没装模型时语义通道静默退回：rescue 返回 null，不抛', async () => {
  const old = process.env.XINGTUAN_EMBED_DIR;
  process.env.XINGTUAN_EMBED_DIR = join(dir, 'no-such-model');
  try {
    eq(await semanticRescue(entries, '随便问一句', { memoryDir: dir }), null);
  } finally {
    if (old === undefined) delete process.env.XINGTUAN_EMBED_DIR;
    else process.env.XINGTUAN_EMBED_DIR = old;
  }
});

console.log('\n[巩固]');
t('老阈值口径（useImp=false）hits 到阈值就晋升，重复的合并，行数不变', () => {
  const list = loadEntries(entriesFile);
  const rows = list.length;
  const target = list.find((e) => e.text.includes('带伞'));
  target.hits = 5;
  const dup = { ...list.find((e) => e.text.includes('存档')), id: 'e_dup_test' };
  dup.text = list.find((e) => e.text.includes('存档')).text;
  list.push(dup);
  const { stats } = consolidate(list, Date.now(), { maxSelfReview: 0, useImp: false });
  const promoted = list.find((e) => e.id === target.id);
  eq(promoted.level, 'important');
  eq(list.length, rows + 1, '不删行');
  ok(stats.merged >= 1, '相似重复应该被合并');
});
t('imp 口径：光有 hits 不升档（第一夜只记 streak），imp 分数写上', () => {
  const list = loadEntries(entriesFile);
  const target = list.find((e) => e.text.includes('带伞'));
  target.hits = 5;
  target.lastHitAt = new Date().toISOString(); // 真命中过（不是假 hits）
  const before = target.level;
  const { stats } = consolidate(list, Date.now(), { maxSelfReview: 0 });
  eq(list.find((e) => e.id === target.id).level, before, '第一夜不该升档');
  ok(stats.impPendingUp >= 1, '应记成「待升」');
  ok(Number(list.find((e) => e.id === target.id).imp) > 0, 'imp 要算出来并写回');
});

console.log('\n[脱敏]');
t('手机号/身份证/token 打码，QQ 号和群号留明文', () => {
  const r = scrubSensitive('我手机 13812345678，QQ 100000001，群号 200000001，token 是 abcd1234efgh5678');
  ok(r.hits >= 2, `手机号 + token 应命中 2 处，实际 ${r.hits}（${r.kinds.join(',')}）`);
  ok(r.text.includes('138****5678'), '手机号应打码成 138****5678');
  ok(r.text.includes('100000001'), 'QQ 号必须保留明文（认人靠它）');
  ok(r.text.includes('200000001'), '群号必须保留明文（认场子靠它）');
  ok(!r.text.includes('abcd1234efgh5678'), 'token 值不该留下');
});
t('正常聊天一个字都不改（宁可漏，不可误伤）', () => {
  const s = '今天下午三点在群里聊博德之门3，她说想看攻略';
  eq(scrubText(s), s);
  eq(scrubSensitive('').hits, 0);
  eq(scrubText(''), '');
});
t('空格隔开的密码也能认出来（8 8 6 6 2 0）', () => {
  const r = scrubSensitive('支付密码是 8 8 6 6 2 0');
  ok(r.hits >= 1);
  ok(!r.text.includes('8 8 6 6 2 0'));
});

console.log('\n[说法扩展]');
t('换个说法也查得到，变体不重复、有上限', () => {
  const v = expandQuery('狗尾巴草');
  ok(v.length > 1, `应展开出多路，实际 ${v.map((x) => x.q).join('/')}`);
  // 真正的取证场景：「那根草」→ 能摸到「狗尾巴草」那一路（原件里这是 0 命中的那句）
  const back = expandQuery('那根草').map((x) => x.q);
  ok(back.includes('狗尾巴草'), `「那根草」应能展开回「狗尾巴草」，实际 ${back.join('/')}`);
  eq(new Set(v.map((x) => x.q)).size, v.length, '变体不重复');
  eq(expandQuery('').length, 0, '空查询给空');
  ok(expandQuery('狗尾巴草 人设 规矩 图片 表情包 点歌 记忆 生气 开心 原神 饥荒').length <= 8, '最多 8 路');
  // 注意：`contentCore` 只剥「你(还)记得」这种带主语的形式，裸「还记得 X 吗」不动
  // （1.0 自己的 probe 里这条断言是失败的，我按真实行为写）。
  eq(contentCore('上次说的那个存档'), '存档', '剥掉「上次/说的/那个」只剩内容骨架');
});
t('高频弱词不当桥梁（不把截图/表情包塞进新查询）', () => {
  const v = expandQuery('截图').map((x) => x.q);
  ok(!v.includes('表情包') && !v.includes('图'), `弱词不该当展开目标，实际 ${v.join('/')}`);
  ok(v.length >= 1 && v[0] === '截图', '原话永远在第一路');
});
t('高频桥不带偏：「记忆」不再展开成「想起来 / 记得」', () => {
  const v = expandQuery('记忆星团 更新 影响').map((x) => x.q);
  ok(!v.includes('想起来') && !v.includes('记得'), `高频桥不该当展开目标，实际 ${v.join('/')}`);
  eq(v[0], '记忆星团 更新 影响', '原话永远在第一路');
});
t('变体只补召回、不定序（原话命中必须排在变体命中前面）', () => {
  const mk = (id, text) => ({
    id, text, t: '2026-10-30T10:00:00', region: 'fact', level: 'normal', weight: 4,
    valence: 0, hits: 5, lastHitAt: new Date().toISOString(), tags: [], gua: 0,
    src: { file: 'a.md', line: 1, speaker: '', chat: 'group:1' },
  });
  const list = [
    mk('primary', '记忆星团更新了，影响不小'),
    mk('variant', '你会不会想起那个会说杂鱼的小蛋糕'),
  ];
  const r = recallReranked(list, '记忆星团 更新', { index: indexFor(list), covMin: 0.5, cap: 3, stripEcho: false, queries: ['想起'], poolTopK: 12 });
  const ids = r.hits.map((h) => String(h.id));
  ok(ids.includes('variant'), `变体命中仍要召回来（补召回不能丢），实际 ${ids.join(',')}`);
  eq(ids[0], 'primary', '排序上原话命中必须在变体命中之前（变体 cov ×0.75）');
});

t('查询变体的未命中字串也计入覆盖率分母', () => {
  const list = [{ id: 'variant', text: '你会不会想起那个会说杂鱼的小蛋糕' }];
  ok(coverageOf(list, list[0].text, '记忆星团更新', ['想起来']) < 0.5);
  eq(coverageRank(list, [{ ...list[0], final: 1 }], '记忆星团更新', 0.5, ['想起来']), []);
});

t('情绪台账修复：判反的记录改成中性，正常记录不动、幂等', () => {
  const d = mkdtempSync(join(tmpdir(), 'ft-emofix-'));
  const f = join(d, 'emotions.jsonl');
  const rec = (o) => JSON.stringify({
    id: '', t: '2026-10-30T16:36:37', at: '2026-10-30T08:38:01.987Z', intensity: 0.28,
    chat: '私聊（100000001）', speaker: '匿名', speakerId: '100000001', src: { file: 'a.md', line: 41 }, ...o,
  });
  writeFileSync(f, [
    rec({ valence: -0.33, label: '喜欢', pos: 1, neg: 2, text: '没事，看你喜不喜欢玩狼人杀，你喜欢玩的话你可以每天把三局玩满，不喜欢就不玩' }),
    rec({ valence: -1, label: '烦', pos: 0, neg: 1, text: '今天有点烦，被领导一直盯着看' }),
    // 2026-11-02：偏好陈述被判成 -1.0（面板「喜欢 · 主人 · -1.0」），修复后应归零
    rec({ valence: -1, label: '喜欢', pos: 0, neg: 2, t: '2026-11-01T19:43:00', text: '没事，我在想安装这么多插件会不会有你不喜欢的，你不喜欢我就给删了' }),
  ].join('\n') + '\n', 'utf8');
  eq(repairEmotions(f), 2, '判反那条 + 偏好那条要改');
  const rows = loadEmotions(f);
  eq(rows[0].valence, 0, '判反的改成中性（moodOf 就不再计它）');
  eq(rows[0].label, '', '中性没有主导词');
  eq(rows[1].valence, -1, '正常负面记录不动');
  eq(rows[1].label, '烦', '正常记录的主导词也不动');
  eq(rows[2].valence, 0, '偏好陈述那条从 -1.0 归零（面板不再显示「喜欢 · -1.0」）');
  eq(rows[2].label, '', '归零后不挂「喜欢」这个标签');
  eq(repairEmotions(f), 0, '幂等：再跑一次 0 改动');
});

t('青自己的情绪：从她的 pet_say 表情/台词算，别人的不混进来', () => {
  // 实测事件：desktop-pet.self / kind:'say' / beats 里带她使用的表情 id
  const rec = makeSelfEmotion(
    [{ text: '哎、哎——拎起来啦，放这么边上我尾巴要掉出去了。', mood: { id: 'flustered' } }],
    { t: '2026-10-30T20:20:51', id: 'self_23055', at: '2026-10-30T20:20:51+08:00' },
  );
  ok(rec, '有表情就该记一条');
  eq(rec.owner, 'self', '归属是她自己');
  eq(rec.label, '慌张', '表情 id 翻成中文标签');
  ok(rec.valence < 0, `慌张应当偏负面，实际 ${rec.valence}`);
  eq(rec.speakerId, '', '不是按 QQ 号认人，靠 owner 字段');

  // 没有表情时退回词典
  const rec2 = makeSelfEmotion([{ text: '今天有点累，不想动了' }], { t: '2026-10-30T20:30:00', id: 'self_1' });
  ok(rec2 && rec2.valence < 0, '台词里的「累」应当算负面');
  eq(rec2.label, '累');

  // 表情是 neutral、台词也没情绪 → 不记
  eq(makeSelfEmotion([{ text: '嗯。', mood: { id: 'neutral' } }], { t: 'x' }), null, '没方向就不硬记');

  // 归属拆分：她的记录不该影响「气氛」
  const self = [rec];
  eq(byOwner(self, 'self').length, 1);
  eq(byOwner(self, 'other').length, 0, '她的记录不进别人的气氛');
  const now = Date.parse('2026-10-30T20:25:00');
  eq(moodOf(byOwner(self, 'other'), now).count, 0, '气氛为空时不该有数');
  eq(moodOf(byOwner(self, 'self'), now).count, 1, '她自己的心情算得出来');
});

t('心情行能带标签：她自己的 / 周围的气氛 分开写', () => {
  const now = Date.parse('2026-10-30T20:10:00');
  const m = moodOf([{
    id: 'x', t: '2026-10-30T20:00:00', at: '', valence: 0.8, label: '开心', pos: 1, neg: 0,
    intensity: 0.6, text: '开心', chat: '', speaker: '青', speakerId: '', src: { file: '', line: 0 }, owner: 'self',
  }], now);
  ok(formatMoodLine(m, { label: '我的心情' }).includes('【我的心情】'), '标签要能改');
  ok(formatMoodLine(m).includes('【现在的心情】'), '不传标签时保持老文案');
});

console.log('\n[命中台账]');
t('只追加、折叠幂等（同一份台账折两次不翻倍）', () => {
  const d = mkdtempSync(join(tmpdir(), 'ft-hits-'));
  recordHits(d, ['a'], '2026-10-30T00:00:00.000Z');
  recordHits(d, ['a'], '2026-10-30T01:00:00.000Z');
  const led = loadHits(d);
  eq(led.get('a').hits, 2, '两次命中记 2');
  const arr = [{ id: 'a', hits: 0, lastHitAt: '' }];
  foldHits(arr, led);
  eq(arr[0].hits, 2);
  foldHits(arr, led);
  eq(arr[0].hits, 2, '再折一次还是 2（max 语义，不会双计）');
  eq(arr[0].lastHitAt, '2026-10-30T01:00:00.000Z');
  const arr2 = [{ id: 'a', hits: 9, lastHitAt: '2026-10-31T00:00:00.000Z' }];
  foldHits(arr2, led);
  eq(arr2[0].hits, 9, '主库更大时以主库为准，不降级');
  const c = compactHits(d, new Set(['a']), 1);
  ok(c && c.before >= 2 && c.after === 1, `压缩应把 2 行并成 1 行，实际 ${JSON.stringify(c)}`);
});

console.log('\n[重要度]');
t('主人说的分更高；两夜迟滞；pin 免疫降档', () => {
  const now = Date.now();
  const base = {
    id: 'x', text: '随便一句', t: new Date(now).toISOString(), region: 'fact', tags: [],
    level: 'normal', weight: 4, valence: 0, hits: 5, lastHitAt: new Date(now).toISOString(),
    src: { file: 'a.md', line: 1, speaker: '', chat: 'group:1' },
  };
  const owner = scoreImportance({ ...base, src: { ...base.src, speaker: '100000001' } }, { ownerIds: ['100000001'] });
  const other = scoreImportance({ ...base, src: { ...base.src, speaker: '随便一个群友' } }, { ownerIds: ['100000001'] });
  ok(owner > other, `主人 ${owner} 应高于群友 ${other}`);

  const list = [{ ...base, src: { ...base.src, speaker: '100000001' } }];
  const s1 = applyImportance(list, { now, ownerIds: ['100000001'] });
  eq(list[0].level, 'normal', '第一夜只记 streak，不升档');
  ok(s1.pendingUp >= 1, '应记成待升');
  ok(Number(list[0].imp) > 0, 'imp 要算出来');
  applyImportance(list, { now: now + 1000, ownerIds: ['100000001'] });
  ok(list[0].level === 'important' || list[0].level === 'core', `第二夜应升档，实际 ${list[0].level}`);

  const pinned = [{ ...base, level: 'core', pin: true, hits: 0 }];
  applyImportance(pinned, { ownerIds: [] });
  eq(pinned[0].level, 'core', 'pin 永不降档');
});
t('她自己：昵称「青 / 记忆星团」按 0.70 档，单字昵称只认完全相同', () => {
  const now = Date.now();
  const base = {
    id: 'x', text: '随便一句', t: new Date(now).toISOString(), region: 'fact', tags: [],
    level: 'normal', weight: 4, valence: 0, hits: 5, lastHitAt: new Date(now).toISOString(),
    src: { file: 'a.md', line: 1, speaker: '', chat: 'group:1' },
  };
  const factorsOf = (speaker) => importanceFactors({ ...base, src: { ...base.src, speaker } }, { now });
  eq(factorsOf('青').src, 0.7, '「青」应是她自己（0.70 档）');
  eq(factorsOf('记忆星团').src, 0.7, '「记忆星团」也应认');
  eq(factorsOf('青涩').src, 0.45, '「青涩」不能被单字「青」误伤');
  eq(factorsOf('小青').src, 0.45, '「小青」也不算她');
  eq(factorsOf('随便一个群友').src, 0.45, '普通群友仍是 0.45');
  eq(factorsOf('主人').src, 1.0, '主人仍是 1.00');
  ok(scoreImportance({ ...base, src: { ...base.src, speaker: '青' } }, { now }) > scoreImportance({ ...base, src: { ...base.src, speaker: '青涩' } }, { now }), '总分也要高');
});

console.log('\n[衰减与复习回路]');
t('τ 按 imp 分档：imp 高的忘得慢，复习过的更抗衰减', () => {
  const old = new Date(Date.now() - 30 * 86400000).toISOString();
  const low = { t: old, level: 'normal', imp: 30, hits: 0, lastHitAt: '' };
  const high = { ...low, imp: 80 };
  eq(tauDaysFor(low), currentTauDays().normal);
  eq(tauDaysFor(high), 365);
  ok(decayOf(high) > decayOf(low), 'imp 高应更抗衰减');
  const reviewed = { ...low, recallCount: 4 };
  ok(decayOf(reviewed) > decayOf(low), '复习过应更抗衰减');
});
t('保真度三档：core/置顶永远 fresh，很久的更只剩印象', () => {
  eq(recallFidelity({ t: new Date().toISOString(), level: 'normal', imp: 80 }), 'fresh', 'core 级永远 fresh');
  const long = new Date(Date.now() - 120 * 86400000).toISOString();
  eq(recallFidelity({ t: long, level: 'normal', imp: 0 }), 'trace');
  ok(isPinnedOrCore({ pin: true, level: 'normal' }), 'pin 也算 core');
});
t('复习回路：判别性 bigram 才算碰到，碰到就刷 lastSeenAt/recallCount', () => {
  const es = [
    { id: 'm1', text: '他送我这根狗尾巴草，还说是路边摘的', hits: 0, lastHitAt: '' },
    { id: 'm2', text: '今天下午在聊配装', hits: 0, lastHitAt: '' },
  ];
  const r = touchMemories(es, '那根狗尾巴草你还记得吗', Date.now(), { maxTouch: 5 });
  ok(r.touched.length >= 1 && r.touched[0].id === 'm1', `应只碰到狗尾巴草那条，实际 ${r.touched.map((x) => x.id).join(',')}`);
  eq(es[0].recallCount, 1);
  ok(Boolean(es[0].lastSeenAt));
  eq(es[1].recallCount, undefined, '没碰到的条目不写');
  const r2 = touchMemories([{ id: 'z', text: '今天天气不错', hits: 0 }], '你好呀', Date.now());
  eq(r2.touched.length, 0, '泛泛的寒暄不该碰到东西');
});

console.log('\n[铁律]');
t('解析 / 常驻摘要逐字节稳定 / 关键词触发', () => {
  const rules = parseRules('# 铁律\n- 不主动发语音条。 @triggers: 语音,发语音\n- 改代码前先备份。 @scope: private\n');
  eq(rules.length, 2);
  eq(rules[0].triggers.length, 2);
  eq(rules[1].scope, 'private');
  const digest = formatRulesDigest(rules);
  ok(digest.includes('不主动发语音条'));
  eq(formatRulesDigest(rules), digest, '同一份文件输出必须逐字节一致（前缀缓存）');
  eq(matchRules(rules, '发个语音条呗').length, 1);
  eq(matchRules(rules, '今天吃啥').length, 0);
  ok(formatRuleAlert(matchRules(rules, '发个语音条呗')).includes('不主动发语音条'));
  eq(loadRules(join(dir, '不存在-rules.md')).rules.length, 0, '没有规矩文件也能跑');
});
t('规矩候选：捕获原句，提问不记，重复不记', () => {
  const cand = mineRules('以后别在群里发长段了');
  ok(cand && cand.text && cand.why, '应捕获成候选');
  eq(mineRules('你要不要发语音？'), null, '提问不是规矩');
  eq(mineRules('他说以后别发'), null, '转述别人的话不算');
  const d = mkdtempSync(join(tmpdir(), 'ft-rules-'));
  const f = join(d, 'rules.pending.jsonl');
  ok(appendPending(f, makeCandidate('以后别在群里发长段了')), '第一次应记下');
  ok(!appendPending(f, makeCandidate('以后别在群里发长段了')), '同样的不该记两次');
  eq(loadPending(f).length, 1);
  ok(isDuplicate('以后别在群里发长段', ['以后别在群里发长段了']), '近似句算重复');
});

console.log('\n[容量闸]');
t('软上限告警 / 硬上限停止摄入 / 同一档只喊一次', () => {
  const mk = (n) => Array.from({ length: n }, (_, i) => ({ id: 'e' + i, invalid: false }));
  eq(checkCapacity(mk(6), { softLimit: 5, hardLimit: 8 }).level, 'soft', '6 ≥ 软 5 → soft');
  eq(checkCapacity(mk(10), { softLimit: 5, hardLimit: 8 }).level, 'hard', '10 ≥ 硬 8 → hard');
  eq(checkCapacity(mk(2), { softLimit: 5, hardLimit: 8 }).level, 'ok');
  eq(shouldIngest(checkCapacity(mk(9), { softLimit: 5, hardLimit: 8 })), false, '硬上限不摄入');
  eq(shouldIngest(checkCapacity(mk(3), { softLimit: 5, hardLimit: 8 })), true, '没到软上限照常摄入');
  const d = mkdtempSync(join(tmpdir(), 'ft-cap-'));
  const c1 = checkCapacity(mk(9), { softLimit: 5, hardLimit: 8 });
  eq(recordCapacity(d, c1).shout, true, '第一次越线要喊');
  eq(recordCapacity(d, c1).shout, false, '同一档不重复喊');
  ok(formatCapacityHint(c1).includes('硬上限'));
  eq(loadCapacityState(d).level, 'hard', '状态要落盘给面板读');
  eq(capacityCfg({ softLimit: 900, hardLimit: 100 }).hardLimit, 900, '硬上限配得比软上限低时自动纠正');
});

console.log('\n[惊讶度 · 情绪价 · 边接线]');
t('惊讶度：新事写重、复述写轻，上限 2× 基线', () => {
  const file = join(dir, 'surprise.jsonl');
  const mk = (id, text) => ({
    id,
    text,
    t: '2026-10-30T10:00:00',
    region: 'fact',
    tags: ['群1'],
    src: { file: 'x.md', line: 1, speaker: '主人', chat: '群1', speakerId: '100000001' },
    level: 1,
    weight: 4.0,
    valence: 0,
    hits: 0,
    lastHitAt: '',
    invalid: false,
    vec: [],
  });
  appendEntries(file, [mk('a', '今天下午三点开会讨论新项目排期')], { ownerId: '100000001' });
  appendEntries(file, [mk('b', '今天下午三点开会讨论新项目排期的安排')], { ownerId: '100000001' });
  appendEntries(file, [mk('c', '冰箱里最后一块蛋糕被猫打翻了')], { ownerId: '100000001' });
  const rows = loadEntries(file);
  const b = rows.find((e) => e.id === 'b');
  const c = rows.find((e) => e.id === 'c');
  ok(b && c, '三条都应当入库');
  ok(c.weight > b.weight, `全新事应比复述重：c=${c.weight} b=${b.weight}`);
  ok(c.weight > 4, `全新事应高于基线 4.0，实际 ${c.weight}`);
  ok(c.weight <= 8, `上限 2× 基线（≤8），实际 ${c.weight}`);
});
t('情绪价词典：正 / 负 / 否定翻转 / 中性', () => {
  eq(valenceOf('今天特别开心'), 1);
  eq(valenceOf('别烦我'), -1);
  eq(valenceOf('不开心'), -1);
  eq(valenceOf('今天下午三点开会'), 0);
  const es = extractEntries('- 12:00:00 **阿杰**：今天好烦，事情太多了，别管我\n', {
    date: '2026-10-30',
    chat: '群1（111111111）',
    file: '2026-10-30/群1（111111111）.md',
  });
  eq(es.length, 1);
  ok(es[0].valence < 0, `负面句 valence 应 <0，实际 ${es[0].valence}`);
});
t('情绪价：A不A / 双否 / 反问不判反（2026-10-30 青当场撞见的那条）', () => {
  // 主人 16:36 原话：旧词典数成 pos=1 / neg=2 → -0.33，面板上显示「喜欢 · 偏负面」
  const line = '没事，看你喜不喜欢玩狼人杀，你喜欢玩的话你可以每天把三局玩满，不喜欢就不玩，聊聊天看看视频都行';
  const h = sentimentHits(line);
  eq(h.pos, 1, '「喜不喜欢」不算负面；「你喜欢玩的话」算一次正面');
  eq(h.neg, 1, '只算真正的「不喜欢」');
  eq(valenceOf(line), 0, '正负各一 → 中性，不再记「偏负面」');
  eq(valenceOf('你喜不喜欢玩狼人杀'), 0, 'A不A 整句中性');
  eq(valenceOf('喜欢不喜欢'), 0, '「喜欢不喜欢」也不判反');
  eq(valenceOf('开不开心'), 0, '单字 A不A 同理');
  eq(valenceOf('我不是不开心'), 1, '双重否定 = 正面（旧逻辑只看前一个字，会判负）');
  eq(valenceOf('难道不开心吗'), 1, '反问 = 肯定：难道不开心吗 = 开心');
  eq(valenceOf('不是放心吃吗'), 1, '「不是…吗」也是反问，不能判负');
  eq(valenceOf('已经很不错了不错'), 1, '否定不跨过另一个情绪词（第二个「不错」不借第一个的「不」）');
  eq(valenceOf('不开心'), -1, '普通否定照旧');
});
t('情绪价：否定隔着副词也算（没有那么开心 = 负），但实词隔着就不算（我不饿今天开心 = 正）', () => {
  eq(valenceOf('没有那么开心'), -1, '「没」离情绪词隔了「有那么」—— 旧窗口 3 字，判成 +1');
  eq(valenceOf('没有那么喜欢'), 0, '隔着副词的「不喜欢」是偏好陈述 → 中性（见下一条）');
  eq(valenceOf('并没有很开心'), -1);
  eq(valenceOf('我不饿今天开心'), 1, '「饿」是实词 → 已经换分句，不能把「不」借给「开心」');
  eq(valenceOf('虽然不累但是开心'), 1, '「但是」是实词 → 停');
  eq(valenceOf('别烦我'), -1, '「别」仍不当否定词（别烦我不是正面）');
});
t('情绪价：被否定的偏好不是情绪（2026-11-02 主人「不喜欢就删」那条）', () => {
  // 原话：旧词典只看见两个「不 + 喜欢」→ pos=0/neg=2 → -1.00，面板上是「喜欢 · 主人 · -1.0」
  const line = '没事，我在想安装这么多插件会不会有你不喜欢的，你不喜欢我就给删了';
  const h = sentimentHits(line);
  eq(h.pos, 0, '整句没有正面命中');
  eq(h.neg, 2, '两条「不喜欢」仍如实计入明细');
  eq(h.prefNeg, 2, '两条都来自偏好词，能认出来');
  eq(valenceOf(line), 0, '偏好陈述不是情绪 → 中性，不记台账');
  eq(makeEmotion(line, {
    t: '2026-11-01T19:43:00', chat: '私聊（100000001）', speaker: '匿名', speakerId: '100000001',
    file: '2026-11-01/私聊（100000001）.md', line: 3,
  }), null, '这句话不该再落进情绪台账');
  eq(valenceOf('我不喜欢下雨天'), 0, '偏好句 = 中性（偏好归 extract 的 preference 区）');
  eq(valenceOf('我一点都不喜欢这个安排'), 0, '否定隔着「一点都」也认');
  eq(valenceOf('不期待'), 0, '「期待」同属偏好/意愿词');
  eq(valenceOf('担心你不喜欢'), -1, '句子里有真情绪（担心）时照旧负面');
  eq(valenceOf('我不喜欢这样，很难受'), -1, '「难受」是真情绪');
  eq(valenceOf('我不爱你了'), -1, '「爱你」不算偏好词 —— 关系情绪不能中立化');
});
t('情绪台账：抽词 / 标签 / 强度，正负抵消的句子不记', () => {
  const mk = (text, extra) => makeEmotion(text, {
    t: '2026-10-30T15:00:00', chat: '私聊（100000001）', speaker: '匿名', speakerId: '100000001',
    file: '2026-10-30/私聊（100000001）.md', line: 7, ...extra,
  });
  const bad = mk('今天有点烦，被领导一直盯着看');
  ok(bad, '带情绪的句子应当记下来');
  eq(bad.label, '烦', 'label 取命中的情绪词');
  eq(bad.valence, -1, '负面情绪价');
  ok(bad.intensity >= 0.4 && bad.intensity <= 1, `强度应在 0.4~1，实际 ${bad.intensity}`);
  eq(bad.src.line, 7, '出处行号要带上');
  eq(mk('今天下午三点开会'), null, '没有情绪词 → 不记');
  eq(mk('累不累'), null, '正负各一（被否定抵消）→ 算不出方向，不记');
  // 「睡不着」比「困」具体：次数相同时取更长的词
  eq(mk('睡不着，太难受了').label, '睡不着', '同分取更长的词');
  ok(mk('今天好开心啊').valence > 0, '正面 → 正价');
});

t('情绪台账：append-only、按消息 id 去重、坏行跳过', () => {
  const file = join(dir, 'emotions.jsonl');
  const seen = new Set();
  const rec = { id: 'm_123', t: '2026-10-30T15:00:00', at: new Date().toISOString(), valence: -1, label: '烦', pos: 0, neg: 1, intensity: 0.6, text: '好烦', chat: '群1（111111111）', speaker: '阿杰', speakerId: '', src: { file: 'x.md', line: 3 } };
  eq(appendEmotion(file, rec, seen), true, '第一条应当写进去');
  eq(appendEmotion(file, { ...rec }, seen), false, '同一条消息不应重复记');
  eq(appendEmotion(file, { ...rec, id: 'm_124', text: '太好了' }, seen), true, '不同消息各记一条');
  appendFileSync(file, '{坏行\n', 'utf8');
  const rows = loadEmotions(file);
  eq(rows.length, 2, '坏行跳过，仍读到 2 条');
  eq(loadEmotions(file, { limit: 1 }).length, 1, 'limit 只取最近 1 条');
  // 台账太长才裁：写满 12 条、max=5 → 保留最新 5 条（不到两倍不动手，免得每写一条都重写整份）
  for (let i = 0; i < 10; i += 1) appendEmotion(file, { ...rec, id: 'm_x' + i }, new Set());
  const before = loadEmotions(file).length;
  ok(before > 10, `裁之前应当有 >10 条，实际 ${before}`);
  eq(compactEmotions(file, 5), 5, '裁完剩 5 条');
  eq(loadEmotions(file).length, 5, '文件里也只留 5 条');
});

t('心情：按时间半衰加权，旧的会变轻，主导情绪带冷却', () => {
  const now = Date.parse('2026-10-30T20:00:00');
  const rec = (label, valence, hoursAgo) => ({
    id: 'x', t: new Date(now - hoursAgo * 3600000).toISOString(), at: '', valence, label,
    pos: valence > 0 ? 1 : 0, neg: valence < 0 ? 1 : 0, intensity: 0.6, text: label,
    chat: '', speaker: '', speakerId: '', src: { file: '', line: 0 },
  });
  eq(moodOf([], now).tone, '平静', '没有记录 = 平静');
  const fresh = moodOf([rec('烦', -1, 1)], now);
  const old = moodOf([rec('烦', -1, 30)], now);
  ok(fresh.intensity > old.intensity, `新的情绪强度应更大（${fresh.intensity} vs ${old.intensity}）`);
  eq(fresh.label, '烦');
  eq(fresh.tone, '偏低落');
  const mixed = moodOf([rec('烦', -1, 10), rec('开心', 1, 1)], now);
  ok(mixed.valence > -0.5, '刚发生的正面情绪应当把整体拉回来');
  // 冷却：最新一条在冷却期内且权重不弱 → 沿用它的词（哪怕另一个词总量更高）
  const cool = moodOf([rec('烦', -1, 5), rec('烦', -1, 6), rec('累', -1, 0.1)], now, { labelCooldownMin: 40 });
  eq(cool.label, '累', '冷却期内应沿用最新那条的情绪词');
  eq(moodOf([rec('烦', -1, 5)], now, { labelCooldownMin: 0 }).count, 1);
});

t('心情注入：没有记录时一点不花，有记录时一行', () => {
  eq(formatMoodLine(moodOf([], Date.now())), '', '没有情绪记录 → 空串（零 token）');
  const now = Date.now();
  const line = formatMoodLine(moodOf([{ id: 'x', t: new Date(now - 3600000).toISOString(), at: '', valence: -1, label: '烦', pos: 0, neg: 1, intensity: 0.6, text: '好烦', chat: '', speaker: '', speakerId: '', src: { file: '', line: 0 } }], now));
  includes(line, '【现在的心情】');
  includes(line, '烦');
  ok(line.length <= 90, `一行不该太长，实际 ${line.length} 字`);
});

t('心情一致召回：同向加成 / 异向轻压 / 平静完全不参与', () => {
  // 心情低落（-0.8），负面记忆更容易被想起、正面记忆被轻压
  ok(moodBiasOf(-1, { valence: -0.8, intensity: 0.8 }) > 1, '同向应当加成');
  ok(moodBiasOf(1, { valence: -0.8, intensity: 0.8 }) < 1, '异向应当轻压');
  ok(moodBiasOf(1, { valence: 0.8, intensity: 0.8 }) > 1, '心情明朗时正面记忆加成');
  // 平静（|valence|<0.15）时无论系数多大都返回 1 —— 没有情绪的日子排序必须与 0.5.7 一致
  eq(moodBiasOf(-1, { valence: 0.1, intensity: 1 }), 1, '心情中性不参与');
  eq(moodBiasOf(-1, { valence: 0 }), 1, '没有心情不参与');
  eq(moodBiasOf(0, { valence: -1, intensity: 1 }), 1, '条目没有情绪价不参与');
  eq(moodBiasOf(-1, { valence: -1, intensity: 1 }, 0), 1, '系数 0 = 整条通道关掉');
  eq(moodBiasOf(-1, undefined), 1, '没传心情不参与');
  // 上限：即使把系数调到 0.5，单条影响也不超过 ±20%
  ok(moodBiasOf(-1, { valence: -1, intensity: 1 }, 0.5) <= 1.2 + 1e-9, '加成有硬上限 1.2');
  ok(moodBiasOf(1, { valence: -1, intensity: 1 }, 0.5) >= 0.8 - 1e-9, '压制有硬下限 0.8');
  ok(DEFAULT_MOOD_WEIGHT > 0 && DEFAULT_MOOD_WEIGHT <= 0.2, '默认系数是弱先验');
});

t('心情一致召回接进检索：只重排近分差，不扩召回，平静时结果一模一样', () => {
  const mk = (id, text, valence, t) => ({
    id, text, t, region: 'fact', tags: [],
    src: { file: 'x.md', line: 1, speaker: '主人', chat: '群1（111111111）', speakerId: '100000001' },
    level: 1, weight: 1.5, valence, hits: 0, lastHitAt: '', invalid: false, vec: [],
  });
  // 两条同构的句子，词面分数极其接近 —— 心情就是在这种近分差上决定顺序
  const entries = [
    mk('neg', '今天心情很糟', -1, '2026-10-30T10:00:00'),
    mk('pos', '今天心情很好', 1, '2026-10-30T10:00:00'),
  ];
  const index = indexFor(entries, []);
  const now = Date.parse('2026-10-30T12:00:00');
  const plain = search(entries, '今天心情', { now, index, topK: 2, moodWeight: 0.12 });
  const down = search(entries, '今天心情', { now, index, topK: 2, moodWeight: 0.12, mood: { valence: -0.8, intensity: 0.8 } });
  const up = search(entries, '今天心情', { now, index, topK: 2, moodWeight: 0.12, mood: { valence: 0.8, intensity: 0.8 } });
  eq(plain.length, down.length, '心情不该改变召回条数（不扩召回）');
  eq(plain.map((h) => h.id).sort().join(','), down.map((h) => h.id).sort().join(','), '候选集合不变');
  eq(down[0].id, 'neg', '低落时先想起难过的');
  eq(up[0].id, 'pos', '明朗时先想起开心的');
  ok(down.some((h) => h.moodBias > 1), '应当有同向加成落进 Hits');
  // 平静：心情上下文给了也不参与 → 与完全不传心情逐条一致
  const calm = search(entries, '今天心情', { now, index, topK: 2, moodWeight: 0.12, mood: { valence: 0.05, intensity: 1 } });
  eq(calm.map((h) => h.id + ':' + h.final.toFixed(6)).join(','), plain.map((h) => h.id + ':' + h.final.toFixed(6)).join(','), '平静时排序与不传心情完全一致');
  eq(plain.every((h) => h.moodBias === 1), true, '不传心情时 moodBias 恒为 1');
});

t('按人统计情绪：按 QQ 号合并、主人认号、按起伏分量排序', () => {
  const rec = (speaker, speakerId, label, valence, intensity, t) => ({
    id: 'x', t, at: t, valence, label, pos: valence > 0 ? 1 : 0, neg: valence < 0 ? 1 : 0,
    intensity, text: label, chat: '群1（111111111）', speaker, speakerId, src: { file: '', line: 0 },
  });
  const recs = [
    rec('匿名', '100000001', '烦', -1, 0.9, '2026-10-29T10:00:00'),
    rec('主人', '100000001', '开心', 1, 0.6, '2026-10-30T10:00:00'),
    rec('主人', '', '温柔', 1, 0.5, '2026-10-30T10:10:00'), // 老窗口对话：叫主人但没号
    rec('阿杰', '', '累', -1, 1, '2026-10-30T11:00:00'),
    rec('阿杰', '', '委屈', -1, 1, '2026-10-30T12:00:00'),
    rec('小满', '10001', '开心', 1, 0.5, '2026-10-30T09:00:00'),
    rec('小满', '10001', '好吃', 1, 0.5, '2026-10-30T09:30:00'),
  ];
  const rows = emotionByPerson(recs, { ownerId: '100000001' });
  // 主人：匿名 + 主人(QQ) + 主人(无号) 三条 → 合并成一行，展示成「主人」
  const owner = rows.find((r) => r.speakerId === '100000001');
  ok(owner, '主人应当出现');
  eq(owner.count, 3, '同 QQ 号 + 只有昵称「主人」的记录都要合并');
  eq(owner.who, '主人', '展示名应当叫主人');
  eq(owner.pos, 2); eq(owner.neg, 1);
  eq(rows.filter((r) => r.who === '主人').length, 1, '主人不该拆成两行');
  // 排序按 swing（起伏）而不是条数：主人的三条加起来分量最重 → 第一；阿杰两条满强度负面紧随
  eq(rows[0].who, '主人', `起伏最大的应当排第一，实际 ${rows[0].who}`);
  for (let i = 1; i < rows.length; i += 1) ok(rows[i - 1].swing >= rows[i].swing, '行必须按 swing 降序');
  const ajie = rows.find((r) => r.who === '阿杰');
  eq(ajie.neg, 2);
  ok(ajie.avg < 0, '平均价为负');
  eq(ajie.topLabel, '累', '同分取先出现的标签');
  // 没 QQ 号的老记录按昵称分（有号的人 key 是号，展示名仍是昵称）
  eq(rows.filter((r) => r.who === '小满').length, 1, '没号按昵称');
  eq(emotionByPerson(recs, { sinceMs: Date.parse('2026-10-30T10:30:00') }).length, 1, 'sinceMs 只留时间之后的');
  eq(emotionByPerson(recs, { limit: 1 }).length, 1, 'limit 截断');
  eq(emotionByPerson([]).length, 0, '空台账不崩');
});

await ta('世界层：情绪灯 / 面板 / 提示词变量都换成情绪（表情包已删）', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'emotion-mem');
  mkdirSync(mem, { recursive: true });
  const nowIso = new Date().toISOString();
  writeFileSync(join(mem, 'emotions.jsonl'), JSON.stringify({
    id: 'm_1', t: nowIso.slice(0, 19), at: nowIso, valence: -1, label: '烦', pos: 0, neg: 1,
    intensity: 0.6, text: '今天有点烦', chat: '私聊（100000001）', speaker: '匿名', speakerId: '100000001',
    src: { file: '2026-10-30/私聊（100000001）.md', line: 3 },
  }) + '\n', 'utf8');
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  cfg.memory.ownerId = '100000001';
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  const event = { cursor: 1, type: 'desktop-pet.message', source: 'desktop-pet', origin: 'external', ts: nowIso, text: '查看情绪', meta: { text: '查看情绪' } };
  w.host = { log: { info() {}, warn() {} }, store: { latestCursor: () => 1, range: () => [event] } };
  const ui = w.webUi();
  eq(ui.panels.map((p) => p.id).join(','), 'brain,nav,emotion,review', '星图 + 记忆导航 + 情绪 + 记忆审核（v0.7.2）四个页签');
  const lamps = ui.lamps.map((l) => l.label).join(',');
  ok(lamps.includes('心情'), `应当有「心情」灯，实际 ${lamps}`);
  ok(!lamps.includes('表情包'), '不该再有表情包灯');
  const tools = w.tools().map((t) => t.name).join(',');
  ok(!tools.includes('xingtuan_sticker'), `表情包工具应当删干净，实际 ${tools}`);
  ok(tools.includes('xingtuan_emotion'), '应当有情绪检索工具');
  const mood = w.moodNow();
  eq(mood.label, '烦');
  const vars = w.envPromptVars();
  ok('xingtuan.mood' in vars, '提示词变量应当是 xingtuan.mood');
  ok(!('xingtuan.sticker' in vars), 'xingtuan.sticker 应当删掉');
  includes(vars['xingtuan.mood'], '烦');
  // 按人统计（2026-10-30 晚）：灯上带「最起伏」，工具 by=person 能出表
  const moodLamp = ui.lamps.find((l) => l.label === '心情');
  includes(moodLamp.hint, '最起伏', '心情灯应当带一句「最起伏是谁」');
  const emoTool = w.tools().find((t) => t.name === 'xingtuan_emotion');
  const byPerson = await emoTool.handler({ by: 'person', days: 7 });
  includes(byPerson, '主人', 'by=person 应当能认出主人（同 QQ 号合并）');
  includes(byPerson, '条', 'by=person 应当给出条数');
});

t('卦：初爻看 valence，二爻按基线 ×1.5', () => {
  const base = {
    valence: 0,
    weight: 6,
    lastHitAt: null,
    t: new Date().toISOString(),
    region: 'fact',
    speakerId: '1',
    text: '12 号的会议',
    ownerId: '1',
  };
  ok(computeGua({ ...base, baseWeight: 4 }) & 2, '6 ≥ 4×1.5=6 应为阳爻');
  eq(computeGua({ ...base, weight: 5.9, baseWeight: 4 }) & 2, 0, '5.9 < 6 应为阴爻');
  eq(computeGua(base) & 2, 2, '没给基线时退回老口径 weight≥5');
  eq(computeGua({ ...base, valence: -1 }) & 1, 0, '负面 → 初爻阴');
  eq(computeGua({ ...base, valence: 1 }) & 1, 1, '正面 → 初爻阳');
});
t('边表：co 成对不连自己，落盘去重', () => {
  const file = join(dir, 'edges.jsonl');
  const co = coEdgesOf(['c', 'a', 'b', 'a']);
  eq(co.length, 3, '3 个不同 id → 3 对');
  ok(co.every((e) => e.a !== e.b && e.type === 'co'), '不自连、类型为 co');
  const seen = new Set();
  eq(appendEdges(file, co, seen), 3);
  eq(appendEdges(file, co, seen), 0, '重复边不重复写');
  const r = readEdges(file);
  eq(r.edges.length, 3);
  eq(r.edges[0].type, 'co');
});
t('检索索引吃外部边：边变了要重建，引用不变走缓存', () => {
  const mk = (id, text) => ({
    id,
    text,
    t: '2026-10-30T10:00:00',
    region: 'fact',
    tags: [],
    src: { file: 'x.md', line: 1, speaker: '阿杰', chat: '群1' },
    level: 1,
    weight: 1.5,
    valence: 0,
    hits: 0,
    lastHitAt: '',
    invalid: false,
    vec: [],
  });
  const entries = [mk('x', '阿杰说明天带伞'), mk('y', '小满说想吃蛋糕')];
  const empty = [];
  const one = [{ a: 'x', b: 'y', type: 'co' }];
  const i1 = indexFor(entries, empty);
  const i2 = indexFor(entries, one);
  ok(i1 !== i2, '边表变了必须重建索引');
  eq(indexFor(entries, one) === i2, true, '同一份边表应命中缓存');
  ok(i2.adj.get('x')?.some((e) => e.to === 'y'), 'co 边应进邻接表');
});
t('图扩散：底分必须是个性化的（种子不能被「人气节点」挤掉）', () => {
  // 星形图：hub 连 5 个叶互连，种子是其中一个叶子。
  // 老写法底分是均匀的 (1-d)/N，而迭代只累加「从入边收到的分」——种子自己的分几轮就漏光，
  // 结果退化成入度中心性：实测种子排到第 7 名、分数 0.021（2026-10-30 的真实库里是第 191 名）。
  const edges = [];
  for (let i = 0; i < 5; i++) {
    edges.push({ a: 'hub', b: 'n' + i, type: 'tag' });
    edges.push({ a: 'n' + i, b: 'hub', type: 'tag' });
  }
  edges.push({ a: 'leaf', b: 'hub', type: 'co' });
  const pr = personalizedPageRank(buildAdjacency(edges), ['leaf'], { topK: 99 });
  const leaf = pr.find((p) => p.id === 'leaf');
  ok(leaf && leaf.score > 0.3, `种子分数应 >0.3（老的均匀底分会掉到 0.02），实际 ${leaf && leaf.score}`);
  ok(pr.findIndex((p) => p.id === 'leaf') + 1 <= 2, '种子应在最前两名（老写法是第 7 名）');
  eq(pr[0].score, 1, '最高分仍然归一化成 1');
});

t('图扩散：链式时间线里种子仍是最高分之一', () => {
  const edges = [];
  for (let i = 1; i < 8; i++) {
    edges.push({ a: 'c' + i, b: 'c' + (i + 1), type: 'temporal' });
    edges.push({ a: 'c' + (i + 1), b: 'c' + i, type: 'temporal' });
  }
  const pr = personalizedPageRank(buildAdjacency(edges), ['c1'], { topK: 99 });
  const c1 = pr.find((p) => p.id === 'c1');
  ok(c1 && c1.score > 0.8, `种子分数应 >0.8，实际 ${c1 && c1.score}`);
  ok(pr.findIndex((p) => p.id === 'c1') + 1 <= 2, '种子应在最前两名');
});

t('图扩散：没有种子时退化成均匀分布（普通 PageRank 口径）', () => {
  const adj = buildAdjacency([
    { a: 'a', b: 'b', type: 'tag' },
    { a: 'b', b: 'a', type: 'tag' },
  ]);
  const pr = personalizedPageRank(adj, [], { topK: 10 });
  eq(pr.length, 2);
  ok(Math.abs(pr[0].score - pr[1].score) < 1e-9, '两个对称节点分数应当相同');
  eq(pr[0].score, 1, '归一化后最高分是 1');
});

t('图扩散：种子顺序不影响结果（可复现）', () => {
  const edges = [];
  for (let i = 0; i < 8; i++) edges.push({ a: 's' + (i % 3), b: 't' + i, type: 'temporal' });
  const adj = buildAdjacency(edges);
  eq(JSON.stringify(personalizedPageRank(adj, ['s0', 's1'], { topK: 6 })), JSON.stringify(personalizedPageRank(adj, ['s1', 's0'], { topK: 6 })));
});

t('扩散 topK 随图规模伸缩：小图仍 32，大图放大、封顶 128', () => {
  eq(spreadTopKFor(40), 32, '40 节点沿用老口径');
  eq(spreadTopKFor(339), 68, '339 节点 → 68');
  eq(spreadTopKFor(2000), 128, '封顶 128');
  eq(spreadTopKFor(0), 32, '空图给下限');
  eq(spreadTopKFor(NaN), 32, '非法值给下限');
});

t('扩散加成真的写进 Hit（不是恒 0，也不只写在 spread 字段上）', () => {
  const mk = (id, text) => ({
    id,
    text,
    t: '2026-10-30T10:00:00',
    region: 'fact',
    tags: [],
    src: { file: 'x.md', line: 1, speaker: '阿杰', chat: '群1' },
    level: 1,
    weight: 1.5,
    valence: 0,
    hits: 0,
    lastHitAt: '',
    invalid: false,
    vec: [],
  });
  const entries = [mk('a', '明天要记得带伞，外面要下雨了'), mk('b', '明天要记得带伞，降温')];
  // minScore 显式给 0：这条验的是「spread 有没有落进 Hit」，不是召回门限本身。
  // 默认 minScore=0.25 时第二条 final≈0.26 正好压线，而 final 里乘了按分钟变的 jitter，
  // 跨分钟就会掉到线下 → 这条用例会「看时间随机红」（2026-11-05 查清）。
  const hits = search(entries, '明天要记得带伞', { topK: 4, minScore: 0, index: indexFor(entries, [{ a: 'a', b: 'b', type: 'co' }]) });
  ok(hits.length >= 2, '两条都该被检索到');
  ok(hits.every((h) => h.spread > 0), `每条都该吃到扩散加成，实际 ${JSON.stringify(hits.map((h) => h.spread))}`);
  ok(hits.every((h) => h.final > 0), '加成之后的 final 必须是正的');
});

await ta('复习回路：碰到的条目进 touchPending，不再依赖 memoryCache', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'touch-mem');
  mkdirSync(mem, { recursive: true });
  const row = {
    id: 't1',
    text: '附伤机制的倍率是 1.5 倍',
    t: '2026-10-30T10:00:00',
    region: 'fact',
    tags: ['群1'],
    src: { file: 'x.md', line: 1, speaker: '阿杰', chat: '群1（111111111）' },
    level: 1,
    weight: 1.5,
    valence: 0,
    hits: 0,
    lastHitAt: '',
    invalid: false,
    vec: [],
  };
  writeFileSync(join(mem, 'entries.jsonl'), JSON.stringify(row) + '\n', 'utf8');
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  w.touchFor('附伤机制的倍率怎么算');
  eq(w.touchPending.size, 1, '应当攒下 1 条待落盘 touch');
  ok(w.touchPending.get('t1').n >= 1, '次数应当 ≥1');
});

await ta('世界层：co 边攒够后落盘 edges.jsonl，读回缓存稳定', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'edge-mem');
  mkdirSync(mem, { recursive: true });
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  w.queueCoEdges(['a', 'b', 'c']);
  w.flushEdges();
  const list = w.edgeList();
  eq(list.length, 3, '3 个 id 应落 3 条 co 边');
  eq(w.edgeList() === list, true, '文件没变时应复用同一个数组（索引缓存靠它判等）');
  eq(readFileSync(join(mem, 'edges.jsonl'), 'utf8').trim().split('\n').length, 3);
});

console.log('\n[场景锚 · 时间归一化 · 自测]');
await ta('读预算 10000/50000：核对保底不突破上下文总额度', async () => {
  const { MEMORY_LIMITS, MemoryDeliveryBudget } = await import(SRC + 'budget.ts');
  eq(MEMORY_LIMITS.perRead, 10000);
  eq(MEMORY_LIMITS.readsPerContext, 50000);
  const budget = new MemoryDeliveryBudget();
  budget.read('字'.repeat(MEMORY_LIMITS.perRead));
  eq(budget.availableRead(), 0);
  eq(budget.availableRead(true), 600);
  eq(budget.read('原'.repeat(800), true).length, 600);
  eq(budget.stats().readUsed, 10600);
  eq(budget.availableRead(), 0);
  budget.restore({ version: 1, autoUsed: 0, readUsed: MEMORY_LIMITS.readsPerContext - 100, seen: [] });
  eq(budget.availableRead(true), 100);
  eq(budget.read('原'.repeat(800), true).length, 100);
  eq(budget.availableRead(true), 0);
  eq(budget.stats().readUsed, MEMORY_LIMITS.readsPerContext);
  budget.resetContext();
  budget.read('字'.repeat(MEMORY_LIMITS.perRead - 80));
  eq(budget.availableRead(true), 80);
  budget.read('字');
  eq(budget.availableRead(), 79);
  eq(budget.availableRead(true), 600);
});
await ta('xingtuan_evidence 在单轮读取用尽后仍能核对，累计耗尽后拒绝', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const { MEMORY_LIMITS } = await import(SRC + 'budget.ts');
  const mem = join(dir, 'evidence-reserve');
  mkdirSync(mem, { recursive: true });
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem; cfg.memory.ownerId = '100000001';
  const raw = '被凶了先想对方是不是今天不顺';
  const content = `- 10:00:00 **主人**(QQ:100000001)：${raw}\n`;
  const entries = extractEntries(content, { date: '2026-12-09', chat: '私聊（100000001）', file: '2026-12-09/私聊.md', ownerId: '100000001' });
  writeFileSync(join(mem, 'entries.jsonl'), entries.map(JSON.stringify).join('\n') + '\n', 'utf8');
  const world = new XingTuanWorld({ cfg, secret: () => '' });
  const event = { cursor: 1, type: 'desktop-pet.message', source: 'desktop-pet', origin: 'external', ts: new Date().toISOString(), text: raw, meta: { text: raw } };
  world.host = { log: { info() {}, warn() {}, debug() {} }, store: { latestCursor: () => 1, range: () => [event] } };
  try {
    world.governance().indexArchive({ chat: entries[0].src.chat, day: '2026-12-09', file: entries[0].src.file, content, entries });
    world.deliveryBudget.read('字'.repeat(MEMORY_LIMITS.perRead));
    const tool = world.tools().find((item) => item.name === 'xingtuan_evidence');
    const result = await tool.handler({ id: entries[0].id });
    includes(result, '存档原话 [raw:'); includes(result, raw);
    ok(result.length <= 600, '保底输出总长最多 600 字符');
    eq(world.deliveryBudget.stats().readUsed, MEMORY_LIMITS.perRead + result.length);
    world.deliveryBudget.restore({ version: 1, autoUsed: 0, readUsed: MEMORY_LIMITS.readsPerContext, seen: [] });
    includes(await tool.handler({ id: entries[0].id }), '原因：预算不足');
  } finally { await world.stop(); }
});
t('时间归一化：今天/昨天/后天 → 绝对日期（长词优先、跨月进位）', () => {
  eq(normalizeTimeWords('昨天下午三点开会', '2026-10-30'), '10月29日下午三点开会');
  eq(normalizeTimeWords('今天晚上吃火锅', '2026-10-30'), '10月30日晚上吃火锅');
  eq(normalizeTimeWords('后天见', '2026-10-31'), '11月2日见');
  eq(normalizeTimeWords('昨天和前天都说了', '2026-10-01'), '9月30日和9月29日都说了');
  eq(normalizeTimeWords('昨晚没睡好', '2026-10-30'), '10月29日晚上没睡好');
  eq(normalizeTimeWords('没有时间词的一句', '2026-10-30'), '没有时间词的一句');
  eq(normalizeTimeWords('今天', 'bad-date'), '今天', '日期不合法就原样返回');
});
t('泛指、条件与心法保留孤立今天，具体时点及独立事实照常归一化', () => {
  const text = '被凶了先想对方是不是今天不顺';
  eq(normalizeTimeWords(text, '2026-12-09'), text);
  for (const cue of ['是不是', '先想', '如果', '要是', '万一', '假设', '每当', '通常', '一般', '往往', '总是', '凡是']) {
    eq(normalizeTimeWords(`${cue}今天不顺就先冷静`, '2026-12-09'), `${cue}今天不顺就先冷静`);
  }
  for (const time of ['早上', '上午', '中午', '下午', '晚上', '凌晨', '三点']) {
    eq(normalizeTimeWords(`如果今天${time}有空就见面`, '2026-12-09'), `如果12月9日${time}有空就见面`);
  }
  eq(normalizeTimeWords('如果今晚有空，今早先准备', '2026-12-09'), '如果12月9日晚上有空，12月9日早上先准备');
  eq(normalizeTimeWords('今天不顺', '2026-12-09'), '12月9日不顺');
  eq(normalizeTimeWords(`${text}。今天吃了火锅`, '2026-12-09'), `${text}。12月9日吃了火锅`);
  const entries = extractEntries(`- 10:00:00 **主人**(QQ:100000001)：${text}\n`,
    { date: '2026-12-09', chat: '私聊（100000001）', file: '2026-12-09/私聊.md', ownerId: '100000001' });
  eq(entries.length, 1);
  includes(entries[0].text, '今天不顺');
  ok(!entries[0].text.includes('12月9日'), '心法抽取不能绑定归档日期');
});
t('时间归一化不改 id：同一行重抽还是同一条', () => {
  const mdText = '- 12:00:00 **阿杰**：昨天下午三点开会讨论新项目排期\n';
  const opts = { date: '2026-10-30', chat: '群1（111111111）', file: '2026-10-30/群1（111111111）.md' };
  const a = extractEntries(mdText, opts);
  const b = extractEntries(mdText, opts);
  eq(a.length, 1);
  eq(a[0].id, b[0].id, 'id 必须稳定');
  includes(a[0].text, '10月29日');
  ok(!a[0].text.includes('昨天'), '正文里不该再留「昨天」');
});
t('场景锚：同会话 ×1.12 抬到第一，时段 ×1.05 也生效', () => {
  const mk = (id, chat, hour, gua) => ({
    id,
    text: '说好了晚上一起打狼人杀',
    t: `2026-10-30T${String(hour).padStart(2, '0')}:00:00`,
    region: 'fact',
    tags: [],
    gua,
    level: 'normal',
    weight: 1.5,
    valence: 0,
    hits: 0,
    lastHitAt: '',
    src: { file: 'x.md', line: 1, speaker: '阿杰', chat },
    invalid: false,
    vec: [],
  });
  const b = mk('b', '沐眠花（2002002）', 21, 42);
  const a = mk('a', '私聊（1001001）', 21, 41);
  const now = Date.parse('2026-10-30T21:05:00');
  const plain = search([b, a], '一起打狼人杀', { minScore: 0, topK: 2, now });
  eq(plain[0].id, 'b', '没有场景时保持原顺序');
  const scene = search([b, a], '一起打狼人杀', { minScore: 0, topK: 2, now, scene: { chat: 'private:1001001', hour: 21 } });
  eq(scene[0].id, 'a', '同会话条目应被抬到第一');
  const night = mk('n', '群1（3003003）', 21, 41);
  const day = mk('d', '群2（4004004）', 9, 42);
  const byHour = search([night, day], '一起打狼人杀', { minScore: 0, topK: 2, now: Date.parse('2026-10-30T09:05:00'), scene: { hour: 9 } });
  eq(byHour[0].id, 'd', '同时段的条目应排前');
});
t('主动回忆自测：抽样确定、查询是正文子串、失败 3 次回炉', () => {
  const mk = (id, text) => ({
    id,
    text,
    t: '2026-10-30T10:00:00',
    region: 'fact',
    tags: ['群1'],
    src: { file: 'x.md', line: 1, speaker: '阿杰', chat: '群1（111）' },
    level: 'normal',
    weight: 1.5,
    valence: 0,
    hits: 0,
    lastHitAt: '',
    invalid: false,
    vec: [],
  });
  const entries = [
    mk('s1', '冰箱里最后一块蛋糕被猫打翻了'),
    mk('s2', '他说下个月要去云南看雪山'),
    mk('s3', '每天群聊语音回复限制三条'),
    mk('s4', '小满说她不太会玩狼人杀'),
    mk('s5', '那把吉他是去年生日买的'),
  ];
  const a = pickSample(entries, 2, '2026-10-30');
  const b = pickSample(entries, 2, '2026-10-30');
  eq(a.map((e) => e.id), b.map((e) => e.id), '同种子抽样应一致');
  eq(a.length, 2);
  const q = queryForEntry(entries[0], new Map());
  ok(q.length >= 4 && entries[0].text.includes(q), `查询应是正文子串，实际 ${q}`);
  const r = selfRecall(entries, { count: 3, seed: 'test' });
  eq(r.checked, 3);
  eq(r.misses.length + r.hit, 3);
  const target = entries[0];
  const w0 = target.weight;
  const miss = { at: '', checked: 1, hit: 0, misses: [target.id], items: [{ id: target.id, text: '', query: '', rank: 0 }] };
  applySelfRecallOutcome(entries, miss);
  applySelfRecallOutcome(entries, miss);
  applySelfRecallOutcome(entries, miss);
  ok(target.weight < w0, `连续 3 次失败应降权：${w0} → ${target.weight}`);
  eq(Number(target.selfMiss || 0), 0, '降权后计数清零');
  const okRes = { at: '', checked: 1, hit: 1, misses: [], items: [{ id: entries[1].id, text: '', query: '', rank: 1 }] };
  entries[1].selfMiss = 2;
  applySelfRecallOutcome(entries, okRes);
  eq(Number(entries[1].selfMiss || 0), 0, '想起来一次就清零');
  const f = join(dir, 'selfrecall.jsonl');
  appendSelfRecall(f, r);
  appendSelfRecall(f, { ...r, hit: 1 });
  const last = loadLastSelfRecall(f);
  eq(last.hit, 1, '读最后一行');
});
t('回归集：eval-set.jsonl ≥30 题且每题都有期望', () => {
  const f = fileURLToPath(new URL('./eval-set.jsonl', import.meta.url));
  if (!existsSync(f)) return; // 新环境没生成过就跳过（不算失败）
  const rows = readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  ok(rows.length >= 30, `实际 ${rows.length} 题`);
  for (const r of rows) {
    ok(r.query && String(r.query).length >= 4, `题目不对：${JSON.stringify(r)}`);
    ok((r.expectIds && r.expectIds.length) || r.expectText, `缺少期望：${r.query}`);
  }
});

console.log('\n[记忆大脑]');
await ta('衰减走真口径：τ 按 imp 分档，旧参数 halfLifeDays 被忽略', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'brain-mem');
  mkdirSync(join(mem, '2026-10-30'), { recursive: true });
  writeFileSync(join(mem, '2026-10-30', '群1（111111111）.md'), '- 12:00:00 **某人**(QQ:222222222)：今天聊了点东西\n');
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  cfg.memory.ownerId = '';
  // 歌曲库默认值是按模块所在位置推导的：从 xingtuan 跑指向不存在的目录（0 首），
  // 从**已装目录**（vendor）跑会指向真实的 songbook（有歌）—— 断言就不稳定了。
  // 显式指到一个不存在的临时目录，测试才与环境无关（2026-10-30 实测从 vendor 跑会挂）。
  cfg.song.songbookDir = join(dir, 'no-songbook');
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  // 90 天后看：没有 entries 可参考时按 normal 的 τ → exp(-90/τ)
  const r = await w.invoke('brain', 'brain', [{ asOf: '2027-01-28' }]);
  eq(r.params.decayModel, 'imp', '应当报新口径');
  const node = (r.nodes || []).find((n) => n.kind === 'chat');
  ok(node, '应当有会话节点');
  ok(Math.abs(node.ageDays - 90) <= 1, `ageDays 应约 90，实际 ${node.ageDays}`);
  ok(Math.abs(node.decay - Math.exp(-90 / currentTauDays().normal)) < 0.02,
    `decay 应按 exp(-90/τ_normal)=${Math.exp(-90 / currentTauDays().normal).toFixed(3)}，实际 ${node.decay}`);
  // 老客户端还会传 halfLifeDays：必须被忽略（否则缓存里的旧 bundle 会又把它拉回固定半衰）
  const r2 = await w.invoke('brain', 'brain', [{ asOf: '2027-01-28', halfLifeDays: 3650 }]);
  const node2 = (r2.nodes || []).find((n) => n.kind === 'chat');
  eq(Number(node2.decay.toFixed(6)), Number(node.decay.toFixed(6)), 'halfLifeDays 传了也不该改变衰减');
  ok(!('halfLifeDays' in r2.params), `params 里不该再有 halfLifeDays，实际 ${JSON.stringify(Object.keys(r2.params))}`);
  eq(r2.params.tauDays.core, 365, 'params 应报出新口径的三档 τ');
  // 歌曲星球（2026-10-30）：brain 返回值要带 songs.count，哪怕库不存在也得是数字 0
  ok(r.songs && Number.isFinite(Number(r.songs.count)), 'brain 应返回歌曲星球条数');
  eq(Number(r.songs.count), 0, '临时目录没有歌曲库 → 0 首');
});
await ta('语义星系：事实/习惯/偏好条目会变成星图节点（以前恒 0）', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'semantic-mem');
  mkdirSync(join(mem, '2026-10-30'), { recursive: true });
  writeFileSync(join(mem, '2026-10-30', '群1（111111111）.md'),
    '- 12:00:00 **阿杰**(QQ:222222222)：今天聊了点东西\n- 12:01:00 **阿杰**(QQ:222222222)：明天下午三点开会\n', 'utf8');
  const base = {
    t: '2026-10-30T12:00:00', level: 'normal', weight: 1.5, valence: 0, hits: 0, lastHitAt: '', tags: [], imp: 20,
    src: { file: '2026-10-30/群1（111111111）.md', line: 1, speaker: '阿杰', chat: '群1（111111111）', speakerId: '222222222' },
  };
  const rows = [
    { ...base, id: 's1', text: '明天下午三点开会', region: 'fact' },
    { ...base, id: 's2', text: '以后周末都打游戏', region: 'habit' },
    { ...base, id: 's3', text: '他喜欢喝冰美式', region: 'relation' },
    { ...base, id: 's4', text: '被合并的旧事实', region: 'fact', invalid: true },
  ];
  writeFileSync(join(mem, 'entries.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  cfg.song.songbookDir = join(dir, 'no-songbook');
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  const r = await w.invoke('brain', 'brain', [{ asOf: '2026-10-30' }]);
  const facts = (r.nodes || []).filter((n) => n.kind === 'fact');
  eq(facts.length, 2, '两条语义记忆 → 两颗事实星（关系类 / 已合并的不算）');
  eq(r.stats.facts, 2, 'stats 里也要报出来');
  ok(facts.some((n) => n.label.includes('开会')), '事实星标签取正文');
  const factEdges = (r.edges || []).filter((e) => String(e.source).startsWith('fact:') || String(e.target).startsWith('fact:'));
  ok(factEdges.length >= 2, `事实星应当连到会话/人，实际 ${factEdges.length} 条边`);
  // 导航：点这颗事实星 → 只看这一条
  const nav = await w.invoke('brain', 'entries', [{ nodeKind: 'fact', nodeUid: 'fact:s1' }]);
  eq(nav.total, 1, '按事实星过滤只留那条记忆');
  eq(nav.rows[0].id, 's1');
});
await ta('语义星系：事实星按自己的 imp / 时间衰减（以前恒 100%）', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'semantic-decay-mem');
  mkdirSync(mem, { recursive: true });
  const base = {
    t: '2026-08-01T09:00:00', level: 'normal', weight: 1.5, valence: 0, hits: 0, lastHitAt: '', tags: [], imp: 20,
    src: { file: '2026-10-30/群1（111111111）.md', line: 1, speaker: '阿杰', chat: '群1（111111111）', speakerId: '222222222' },
  };
  const rows = [
    // 90 天前、普通档（τ = currentTauDays().normal）→ 清晰度应约 exp(-90/τ)
    { ...base, id: 'd1', text: '三个月前定下的规矩', region: 'fact', imp: 20 },
    // 同样 90 天前、核心档（τ=365）→ 只该淡一点
    { ...base, id: 'd2', text: '永远记住这件事', region: 'fact', imp: 100 },
  ];
  writeFileSync(join(mem, 'entries.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  cfg.song.songbookDir = join(dir, 'no-songbook');
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  const r = await w.invoke('brain', 'brain', [{ asOf: '2026-10-30' }]);
  const old = (r.nodes || []).find((n) => n.id === 'fact:d1');
  ok(old, '90 天前的事实星仍应出现（没超 displayDays）');
  ok(old.ageDays >= 89, `事实星要按自己的时间算年龄，实际 ${old && old.ageDays}`);
  ok(Math.abs(old.decay - Math.exp(-90 / currentTauDays().normal)) < 0.02,
    `普通档事实应 exp(-90/τ)=${Math.exp(-90 / currentTauDays().normal).toFixed(3)}，实际 ${old && old.decay}`);
  ok(old.decay < 0.4, '普通档 90 天后必须已经明显变淡，不能是 1');
  const core = (r.nodes || []).find((n) => n.id === 'fact:d2');
  ok(core && Math.abs(core.decay - Math.exp(-90 / 365)) < 0.02, `核心档事实应 exp(-90/365)，实际 ${core && core.decay}`);
});
await ta('语义星系：同话题的记忆聚成一颗星（不再一句话一颗星）', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'semantic-topic-mem');
  mkdirSync(mem, { recursive: true });
  const base = {
    t: '2026-10-30T12:00:00', level: 'normal', weight: 1.5, valence: 0, hits: 0, lastHitAt: '', tags: [], imp: 20,
    src: { file: '2026-10-30/群1（111111111）.md', line: 1, speaker: '阿杰', chat: '群1（111111111）', speakerId: '222222222' },
  };
  const rows = [
    { ...base, id: 't1', text: '周末一起玩狼人杀吧', region: 'fact' },
    { ...base, id: 't2', text: '狼人杀的教学视频我看了', region: 'fact' },
    { ...base, id: 't3', text: '群里有人约狼人杀', region: 'habit' },
    { ...base, id: 't4', text: '生态箱要每天换水', region: 'fact' },
    { ...base, id: 't5', text: '我不喜欢下雨天', region: 'preference' },
  ];
  writeFileSync(join(mem, 'entries.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  cfg.song.songbookDir = join(dir, 'no-songbook');
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  const r = await w.invoke('brain', 'brain', [{ asOf: '2026-10-30' }]);
  const facts = (r.nodes || []).filter((n) => n.kind === 'fact');
  eq(facts.length, 1, '3 条同话题 → 1 颗话题星；另外 2 条零散语义不上星（仍在库里）');
  eq(facts[0].label, '狼人杀', '话题星标签取反复出现的那个词');
  eq(facts[0].mentions, 3, '话题星的次数 = 组大小（越常说越大）');
  eq(r.stats.semanticTopics, 1, 'stats 报话题数');
  eq(r.stats.semanticCovered, 3, 'stats 报被话题覆盖的条数');
  eq(r.stats.semanticEntries, 5, 'stats 报语义条目总数');
  // 点话题星 → 记忆导航按「正文包含话题词」列出组里的原话
  const nav = await w.invoke('brain', 'entries', [{ nodeKind: 'fact', nodeLabel: '狼人杀' }]);
  eq(nav.total, 3, '点话题星只列这个组的记忆');
  ok(nav.rows.every((row) => String(row.text).includes('狼人杀')), '列出来的每条都真的含这个话题词');
});

console.log('\n[证据链与时间]');
t('归档行里的消息 id 被保留（行号会漂，id 不会）', () => {
  const mdText = '- 12:00:00 **某人**(QQ:222222222)：#1700405392 今天聊了点东西\n';
  const rows = parseFlowLines(mdText, { date: '2026-10-30', chat: '群1（111111111）' });
  eq(rows.length, 1);
  eq(rows[0].msgId, '1700405392');
  ok(!rows[0].text.includes('1700405392'), '正文里不该留 id');
  const old = parseFlowLines('- 12:00:00 **某人**：没有 id 的老行\n', { date: '2026-10-30', chat: 'x' });
  eq(old[0].msgId, undefined, '老归档没有 id 也不该报错');
});
t('时间置信度：模糊说法 0.5，明确说法 1', () => {
  const mdText = [
    '- 12:00:00 **某人**：上周我们去看了海',
    '- 12:01:00 **某人**：今天下午三点开会',
  ].join('\n');
  const es = extractEntries(mdText, { date: '2026-10-30', chat: '群1（111111111）', file: '2026-10-30/群1（111111111）.md' });
  const vague = es.find((e) => String(e.text).includes('上周'));
  ok(vague, '模糊句应当入库');
  ok(vague.tConf < 0.7, `模糊时间应 <0.7，实际 ${vague && vague.tConf}`);
  const clear = es.find((e) => String(e.text).includes('开会'));
  ok(clear, '明确句应当入库');
  eq(clear.tConf, 1);
});

console.log('\n[表达校准]');
await ta('有 expression.md 就拼进环境变量；没有就一点不花', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'style-mem');
  mkdirSync(mem, { recursive: true });
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  const before = new XingTuanWorld({ cfg, secret: () => '' }).envPromptVars()['xingtuan.memory'] || '';
  ok(!before.includes('本轮表达校准'), '没有文件时不该注入');
  writeFileSync(join(mem, 'expression.md'), '少用感叹号，一句说完。\n', 'utf8');
  const after = new XingTuanWorld({ cfg, secret: () => '' }).envPromptVars()['xingtuan.memory'] || '';
  includes(after, '本轮表达校准');
  includes(after, '少用感叹号');
  includes(after, '不要回复本提醒本身');
});

console.log('\n[检索话术]');
await ta('查不到只说「这次没找到」，不说「没发生过」', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'empty-mem');
  mkdirSync(mem, { recursive: true });
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  const tool = w.tools().find((x) => x.name === 'xingtuan_memory');
  ok(tool, '应当有 xingtuan_memory 工具');
  const out = String(await tool.handler({ query: '昨天说的存档' }));
  includes(out, '不代表那件事没发生过');
  ok(!out.includes('记忆里没有相关的'), '不该再用旧话术');
});

console.log('\n[每日备份]');
await ta('备份：整份复制 + manifest，同一天只备一次', async () => {
  const src = join(dir, 'bak-src');
  mkdirSync(join(src, '2026-10-27'), { recursive: true });
  mkdirSync(join(src, 'exports'), { recursive: true });
  writeFileSync(join(src, 'entries.jsonl'), '{"id":"a","text":"x"}\n{"id":"b","text":"y"}\n');
  writeFileSync(join(src, '2026-10-27', '私聊（1）.md'), '- 10:00:00 **匿名**：hi\n');
  writeFileSync(join(src, 'governance.db'), 'x');
  writeFileSync(join(src, 'exports', '记忆-1.sqlite'), 'x');
  const to = join(dir, 'bak-out');
  const r1 = await backupDaily({ sourceDir: src, backupDir: to, keepDays: 30, now: new Date('2026-10-28T12:00:00') });
  ok(r1.ok && !r1.skipped, '首次应当真备份');
  eq(r1.date, '2026-10-28');
  eq(r1.entries, 2, '条目数');
  ok(existsSync(join(to, '2026-10-28', 'entries.jsonl')), 'entries 应复制');
  ok(existsSync(join(to, '2026-10-28', '2026-10-27', '私聊（1）.md')), '归档 md 应复制');
  ok(existsSync(join(to, '2026-10-28', 'governance.db')), 'governance.db 应复制');
  ok(!existsSync(join(to, '2026-10-28', 'exports')), 'exports 是可再生的导出，不该进快照（v0.7.3）');
  const man = JSON.parse(readFileSync(join(to, '2026-10-28', 'manifest.json'), 'utf8'));
  eq(man.entries, 2, 'manifest 条目数');
  const r2 = await backupDaily({ sourceDir: src, backupDir: to, keepDays: 30, now: new Date('2026-10-28T18:00:00') });
  ok(r2.ok && r2.skipped, '同一天第二次应跳过');
});
await ta('备份：超过保留期的旧快照会被清掉，别的文件不动', async () => {
  const src = join(dir, 'bak-src');
  const to = join(dir, 'bak-out');
  mkdirSync(join(to, '2026-01-01'), { recursive: true });
  writeFileSync(join(to, 'README.txt'), 'x');
  const r = await backupDaily({ sourceDir: src, backupDir: to, keepDays: 7, now: new Date('2026-10-28T12:00:00') });
  ok(r.ok, '备份应成功');
  ok(!existsSync(join(to, '2026-01-01')), '过期快照应被删');
  ok(existsSync(join(to, '2026-10-28')), '今天的应保留');
  ok(existsSync(join(to, 'README.txt')), '非日期文件不该动');
});
await ta('备份：源目录不存在时报错而不是崩', async () => {
  const r = await backupDaily({ sourceDir: join(dir, 'no-such-mem'), backupDir: join(dir, 'bak-out'), keepDays: 7 });
  ok(r.ok === false, '应返回失败');
  includes(r.error, '不存在');
});

// —— v0.7.0 出处存档（governance.ts）：原文另存 + 命题钉原文 + 体检 ——
const { openGovernance, governanceSupported, auditEntries } = await import(SRC + 'governance.ts');
t('出处存档：这个 Node 支持 node:sqlite（Coo 内置 Node 24）', () => {
  ok(governanceSupported(), `应支持，实际 ${governanceSupported()}`);
});
const govContent = [
  '# 私聊（100000001）',
  '- 12:40:27 **示例昵称**(QQ:100000001)：#1700405392 我养了一只叫煤球的猫',
  '- 12:41:00 **示例昵称**(QQ:100000001)：#1700405393 以后每天只喝一杯咖啡',
].join('\n');
const govChat = '私聊（100000001）';
const govRel = '2026-10-27/私聊.md';
const govEntries = extractEntries(govContent, { date: '2026-10-27', chat: govChat, file: govRel, ownerId: '100000001' });
const gov = openGovernance(join(dir, 'gov', 'governance.db'));
t('出处存档：能打开（目录不存在时自己建）', () => {
  ok(gov, '应能打开');
});
if (gov) {
  try {
  const g1 = gov.indexArchive({ chat: govChat, day: '2026-10-27', file: govRel, content: govContent, entries: govEntries });
  t('出处存档：把归档流水另存一份', () => {
    eq(g1.inserted, 2, '两行流水');
    ok(g1.linked >= 1, `至少钉住一条，实际 ${g1.linked}`);
  });
  const g2 = gov.indexArchive({ chat: govChat, day: '2026-10-27', file: govRel, content: govContent, entries: govEntries });
  t('出处存档：整份重抽不重复写（hash 去重）', () => {
    eq(g2.inserted, 0, '第二次不该再写');
  });
  const first = govEntries.find((e) => String(e.src?.msgId) === '1700405392');
  t('出处存档：按 msgId 查到原话（带前后各一句）', () => {
    ok(first, '抽出的命题应带 msgId');
    const ev = gov.evidenceFor(first);
    ok(ev.ok && ev.durable, '应查到存档原文');
    includes(ev.items[0].text, '煤球');
    ok(ev.items.length >= 2, `应带上下文，实际 ${ev.items.length} 行`);
  });
  t('出处存档：0.7.0 之前的老记忆如实说没有原文', () => {
    const legacy = { id: 'e_legacy', text: 'x', t: '2026-01-01', src: { file: '2026-01-01/旧.md', line: 9, speaker: 'x', chat: govChat } };
    const ev = gov.evidenceFor(legacy);
    ok(ev.ok === false, '应返回没有');
    includes(ev.note, '0.7.0 之前');
  });
  t('出处存档：同一句话换个会话不会串（chat 隔离）', () => {
    const other = { ...first, id: 'e_other', src: { ...first.src, chat: '群（200000002）' } };
    const ev = gov.evidenceFor(other);
    ok(ev.ok === false, '别的会话不该拿到这条原文');
  });
  } finally {
    gov.close();
  }
}
const auditFixture = [
  { id: 'a1', text: '用户喜欢喝热的红茶', t: '2026-10-27T12:00:00', src: { file: 'f.md', line: 1, speaker: 's', chat: 'c' } },
  { id: 'a2', text: '用户喜欢喝热的红茶', t: '2026-10-27T12:00:00', src: { file: 'f.md', line: 2, speaker: 's', chat: 'c' } },
  { id: 'a3', text: '用户喜欢喝 热的红茶。', t: '2026-10-27T13:00:00', src: { file: 'f.md', line: 3, speaker: 's', chat: 'c' } },
  { id: 'a4', text: '没有出处的说法', t: '2026-10-27T14:00:00', src: { speaker: 's', chat: 'c' } },
];
t('体检：完全相同 / 只差标点 / 没出处 各报各的', () => {
  const rep = auditEntries(auditFixture);
  eq(rep.exact.length, 1, '完全相同一组');
  eq(rep.exact[0].ids.sort(), ['a1', 'a2']);
  ok(rep.near.length >= 1, '近似重复应报');
  eq(rep.noSource.map((x) => x.id), ['a4'], '没出处一条');
});
t('体检：干净的库不报假警', () => {
  const rep = auditEntries([{ id: 'x', text: '只有一条', t: '2026-10-27T12:00:00', src: { file: 'f.md', line: 1, speaker: 's', chat: 'c' } }]);
  eq([rep.exact.length, rep.near.length, rep.noSource.length], [0, 0, 0]);
});

await ta('世界层：xingtuan_cost 工具挂得上，没账本时如实说查不到', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  const tool = w.tools().find((x) => x.name === 'xingtuan_cost');
  ok(tool, '应当有 xingtuan_cost 工具（2026-10-31 主人要她看得见每天花费）');
  const out = await tool.handler({ days: 7 });
  includes(out, '读不到', '没账本时必须说查不到，不能编 0 元');
});

t('花费：未计价的模型按官方价估算（以前账本 ¥0、守门一整天不响）', () => {
  const dir2 = mkdtempSync(join(tmpdir(), 'ft-cost-'));
  const usage = join(dir2, 'usage.jsonl');
  const settings = join(dir2, 'settings.json');
  const state = join(dir2, 'state.json');
  writeFileSync(settings, JSON.stringify({ budgetCny: 5, stepCny: 2 }), 'utf8');
  // 2026-10-31 是周六，11:00 不是高峰；两行各 100 万未缓存输入 = $0.15 → 共 ¥2.31
  const row = (ts) => JSON.stringify({
    ts, model: 'deepseek-v4.1-flash', promptTokens: 1_000_000, cacheHitTokens: 0, completionTokens: 0,
  });
  writeFileSync(usage, `${row('2026-10-31T10:30:00+08:00')}\n${row('2026-10-31T10:40:00+08:00')}\n`, 'utf8');
  const now = Date.parse('2026-10-31T11:00:00+08:00');
  const g = new CostGuard({ usageFile: usage, stateFile: state, settingsFile: settings, rateCny: 7.69, budgetCny: 5, stepCny: 2, now: () => now });
  const peek = g.peek(now);
  eq(peek.calls, 2, '应当数到 2 次调用');
  ok(Math.abs(peek.cny - 2.307) < 0.001, `¥2.31 上下，实际 ${peek.cny}`);
  ok(Math.abs(peek.estimatedCny - peek.cny) < 1e-9, '这两行全是估算');
  eq(peek.level, 1, '¥2.31 应当跨过第 1 档（¥2）');
  const hit = g.check(now);
  ok(hit, '跨档应当推一条提醒（以前这里恒为 null）');
  includes(hit.text, '¥2.31', '提醒里的数应当是估算后的实数');
  // 账本自己计价了就以账本为准，不再叠加估算
  const usage2 = join(dir2, 'usage2.jsonl');
  writeFileSync(usage2, JSON.stringify({
    ts: '2026-10-31T10:30:00+08:00', model: 'deepseek-v4.1-flash', promptTokens: 1_000_000, cacheHitTokens: 0, completionTokens: 0,
    attempt: { charges: [{ knownAmount: 1 }] },
  }) + '\n', 'utf8');
  const g2 = new CostGuard({ usageFile: usage2, stateFile: join(dir2, 'state2.json'), rateCny: 7.69, budgetCny: 5, stepCny: 2, now: () => now });
  ok(Math.abs(g2.todayCny(now) - 7.69) < 1e-9, '有 charges 就只认 charges（$1 × 7.69）');
  // 高峰判定：周五 10:00 是高峰；周五 12:00、周六 10:00 不是
  ok(isPeakAt(Date.parse('2026-10-30T10:00:00+08:00')), '周五上午应当是高峰');
  ok(!isPeakAt(Date.parse('2026-10-30T12:00:00+08:00')), '午休不是高峰');
  ok(!isPeakAt(Date.parse('2026-10-31T10:00:00+08:00')), '周末不是高峰');
});

t('花费：给青看的日报把「估算」说清楚、不冒充账单', () => {
  const days = [
    { day: '2026-10-30', cny: 8.4, estimatedCny: 0, calls: 100 },
    { day: '2026-10-31', cny: 1.54, estimatedCny: 1.54, calls: 230 },
  ];
  const text = formatCostReport({ days, budget: 5, step: 2, over: false });
  includes(text, '¥1.54');
  includes(text, '还剩 ¥3.46');
  includes(text, '估算', '必须说明哪部分是估的');
  includes(text, '10-30', '多天时要列每天的账');
  includes(text, '不是账单');
  const over = formatCostReport({ days: [{ day: '2026-10-31', cny: 6.2, estimatedCny: 0, calls: 9 }], budget: 5, step: 2, over: true });
  includes(over, '超过每天上限');
});

await ta('世界层：归档抽成命题时，原文同时进存档（接线没断）', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'gov-world');
  mkdirSync(join(mem, '2026-10-27'), { recursive: true });
  writeFileSync(
    join(mem, '2026-10-27', '私聊.md'),
    ['# 私聊（100000001）', '- 12:40:27 **阿杰**(QQ:100000001)：#1700000001 我养了一只叫煤球的猫'].join('\n'),
    'utf8',
  );
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  cfg.memory.ownerId = '100000001';
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  await w.ingestNewArchive();
  const rows = loadEntries(join(mem, 'entries.jsonl'));
  eq(rows.length, 1, '应抽出一条命题');
  ok(existsSync(join(mem, 'governance.db')), '归档入库时应顺手写 governance.db');
  const g = openGovernance(join(mem, 'governance.db'));
  try {
    ok(g, '存档应能打开');
    const ev = g.evidenceFor(rows[0]);
    ok(ev.ok && ev.durable, '刚入库的命题应能查到存档原文');
    includes(ev.items[0].text, '煤球');
  } finally {
    g?.close();
  }
  const names = w.tools().map((x) => x.name);
  ok(names.includes('xingtuan_evidence'), '应挂 xingtuan_evidence');
  ok(names.includes('xingtuan_audit'), '应挂 xingtuan_audit');
  cfg.memory.evidence = { enabled: false, keepDays: 365, maxRows: 200000 };
  const w2 = new XingTuanWorld({ cfg, secret: () => '' });
  ok(!w2.tools().map((x) => x.name).includes('xingtuan_evidence'), '关掉出处存档就不该挂这个工具');
  await w.stop();  // 关句柄：Windows 下不关会锁住 governance.db-wal，删临时目录会 EPERM
});

// —— v0.7.1 治理：状态机 / 纠正 / 回滚 / 导出 ——
const { isActiveEntry } = await import(SRC + 'store.ts');
await ta('治理：纠正 = 生成新版 + 旧版 superseded（历史留在存档里）', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'gov-review');
  mkdirSync(mem, { recursive: true });
  const base = {
    t: '2026-10-30T12:00:00', region: 'fact', level: 'normal', weight: 2, valence: 0, hits: 0, lastHitAt: '',
    src: { file: '2026-10-30/私聊.md', line: 2, speaker: '主人', chat: '私聊', msgId: '1' },
  };
  writeFileSync(join(mem, 'entries.jsonl'), [
    JSON.stringify({ id: 'e_a', text: '她喜欢喝冰美式', ...base }),
    JSON.stringify({ id: 'e_b', text: '今天天气不错', ...base, t: '2026-10-30T13:00:00' }),
  ].join('\n') + '\n', 'utf8');
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  const r = await w.invoke('brain', 'correct', [{ id: 'e_a', text: '她不喜欢喝冰美式', reason: '用户纠正' }]);
  ok(r.ok && r.newId, '应生成新版');
  const rows = loadEntries(join(mem, 'entries.jsonl'));
  const old = rows.find((e) => e.id === 'e_a');
  const neu = rows.find((e) => e.id === r.newId);
  eq(old.state, 'superseded', '旧版应标 superseded');
  eq(old.replacedBy, r.newId, '旧版应指向新版');
  eq(neu.text, '她不喜欢喝冰美式');
  eq(neu.correctedFrom, 'e_a');
  ok(Number(neu.rev) >= 2, 'rev 应 ≥2');
  const govForReview = openGovernance(join(mem, 'governance.db'));
  try {
    const hist = govForReview.versions('e_a');
    ok(hist.length >= 1, '纠正前应存一版历史');
    includes(hist[0].text, '喜欢喝冰美式');
  } finally {
    govForReview?.close();
  }
  await w.stop();
});
await ta('治理：回滚恢复上一版正文，被回滚的那版标 rolled_back', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'gov-review');
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  const row = loadEntries(join(mem, 'entries.jsonl')).find((e) => e.correctedFrom === 'e_a');
  ok(row, '应找到纠正出来的新版');
  const r = await w.invoke('brain', 'rollback', [{ id: row.id, reason: '改回来' }]);
  ok(r.ok && r.newId, '回滚应生成又一条新版');
  const rows = loadEntries(join(mem, 'entries.jsonl'));
  const back = rows.find((e) => e.id === r.newId);
  eq(back.text, '她喜欢喝冰美式', '正文应恢复成上一版');
  eq(rows.find((e) => e.id === row.id).state, 'rolled_back', '被回滚的那版标 rolled_back');
  await w.stop();
});
await ta('治理：回滚不会无限循环（沿链往回走，走到最早就停）', async () => {
  // 2026-11-01 真机上踩过：历史挂在「新版 id」上，而回滚去读「链根 id」，两边对不上，
  // 于是每次点「回滚上一版」都还原成同一版，可以一直点下去，一次纠正长出 10 个重复条目。
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'gov-rollback-loop');
  mkdirSync(mem, { recursive: true });
  const base = {
    t: '2026-10-30T12:00:00', region: 'fact', level: 'normal', weight: 2, valence: 0, hits: 0, lastHitAt: '',
    src: { file: '2026-10-30/私聊.md', line: 2, speaker: '主人', chat: '私聊', msgId: '1' },
  };
  writeFileSync(join(mem, 'entries.jsonl'), JSON.stringify({ id: 'r1', text: '第一版', ...base }) + '\n', 'utf8');
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  const w = new XingTuanWorld({ cfg, secret: () => '' });

  const c1 = await w.invoke('brain', 'correct', [{ id: 'r1', text: '第二版', reason: '改一' }]);
  const c2 = await w.invoke('brain', 'correct', [{ id: c1.newId, text: '第三版', reason: '改二' }]);
  // 历史必须按链根存：一次纠正之后再去纠正新版，历史不能断在一个新 id 上
  const gov = openGovernance(join(mem, 'governance.db'));
  try {
    const hist = gov.versions('r1');
    eq(hist.length, 2, `链根上应有两版历史，实际 ${hist.length}`);
    ok(hist.some((v) => v.text === '第一版') && hist.some((v) => v.text === '第二版'), '两版正文都挂在链根上');
  } finally {
    gov?.close();
  }

  const d0 = await w.invoke('brain', 'entry', [c2.newId]);
  eq(d0.canRollback, true, '第三版还能往回退');

  const count0 = loadEntries(join(mem, 'entries.jsonl')).length;
  const b1 = await w.invoke('brain', 'rollback', [{ id: c2.newId, reason: '退回第二版' }]);
  eq(loadEntries(join(mem, 'entries.jsonl')).find((e) => e.id === b1.newId).text, '第二版');
  const b2 = await w.invoke('brain', 'rollback', [{ id: b1.newId, reason: '退回第一版' }]);
  eq(loadEntries(join(mem, 'entries.jsonl')).find((e) => e.id === b2.newId).text, '第一版', '再点一次要退到更早那一版');

  const d1 = await w.invoke('brain', 'entry', [b2.newId]);
  eq(d1.canRollback, false, '到最早那版就该置灰');

  let threw = false;
  const countBefore = loadEntries(join(mem, 'entries.jsonl')).length;
  try { await w.invoke('brain', 'rollback', [{ id: b2.newId, reason: '再退一次' }]); } catch { threw = true; }
  ok(threw, '走到头再点要给明确错误，而不是又生成一条');
  eq(loadEntries(join(mem, 'entries.jsonl')).length, countBefore, '被拒绝的回滚不能长出新条目');
  eq(countBefore - count0, 2, '两次回滚只该长出两条，而不是每次点击都长');
  await w.stop();
});
await ta('治理：拒绝的条目不进检索（但仍在库里）', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'gov-review');
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  await w.invoke('brain', 'review', [{ id: 'e_b', state: 'rejected', reason: '不想要' }]);
  const rows = loadEntries(join(mem, 'entries.jsonl'));
  const rej = rows.find((e) => e.id === 'e_b');
  eq(rej.state, 'rejected');
  ok(isActiveEntry(rej) === false, '拒绝的条目不算 active');
  ok(!indexFor(rows, []).byId.has('e_b'), '拒绝的条目不应进检索索引');
  await w.stop();
});
await ta('治理：strict 模式新记忆先 pending，不参与检索', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'gov-strict');
  mkdirSync(join(mem, '2026-10-27'), { recursive: true });
  writeFileSync(join(mem, '2026-10-27', '私聊.md'), '- 12:40:27 **阿杰**(QQ:100000001)：#1700000009 我养了一只叫团子的狗\n', 'utf8');
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  cfg.memory.ownerId = '100000001';
  cfg.memory.review = { enabled: true, mode: 'strict' };
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  await w.ingestNewArchive();
  const rows = loadEntries(join(mem, 'entries.jsonl'));
  eq(rows.length, 1, '应抽出一条');
  eq(rows[0].state, 'pending', 'strict 下应标 pending');
  ok(!indexFor(rows, []).byId.has(rows[0].id), 'pending 不进检索');
  await w.stop();
});
await ta('治理：导出 SQLite 能被独立打开，条数对得上', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'gov-review');
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  const res = await w.invoke('brain', 'export', [{ format: 'sqlite', approvedOnly: true }]);
  ok(res.ok, '导出应成功');
  ok(existsSync(res.path), `导出文件应在：${res.path}`);
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(res.path, { readOnly: true });
  const n = db.prepare('SELECT COUNT(*) AS n FROM entries').get().n;
  ok(Number(n) === Number(res.count), `行数应一致（${n} vs ${res.count}）`);
  const any = db.prepare("SELECT COUNT(*) AS n FROM entries WHERE state <> 'active'").get().n;
  eq(Number(any), 0, 'approvedOnly 时不该有非 active 的');
  db.close();
  await w.stop();
});

// —— v0.7.2：备份前 WAL checkpoint / 导入（sqlite + md）/ 审核队列 ——
const { readImportFile, parseMarkdownExport, latestExportFile, rowsToEntries } = await import(SRC + 'porting.ts');
const portMeta = { sqlite: '', md: '', srcMem: '' };

await ta('出处存档：checkpoint 把 WAL 截断（备份前的第一步）', async () => {
  const g = openGovernance(join(dir, 'gov-wal', 'governance.db'));
  try {
  ok(g, '应能打开');
  g.indexArchive({ chat: govChat, day: '2026-10-27', file: govRel, content: govContent, entries: govEntries });
  const wal = g.file + '-wal';
  ok(existsSync(wal), '写入后应有 -wal 文件');
  ok(readFileSync(wal).length > 0, '写入后 -wal 应该非空（还没截断）');
  const r = g.checkpoint();
  ok(r.ok, `checkpoint 应成功，实际 busy=${r.busy}`);
  ok(!existsSync(wal) || readFileSync(wal).length === 0, `截断后 -wal 应为 0 字节，实际 ${existsSync(wal) ? readFileSync(wal).length : '不存在'}`);
  eq(g.stats().rows, 2, '截断不该丢数据');
  } finally {
    g?.close();
  }
});

await ta('导入：sqlite 导出读回来全部进「待审」，通过后才进检索', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const srcMem = join(dir, 'port-src');
  mkdirSync(srcMem, { recursive: true });
  const base = { region: 'fact', level: 'normal', valence: 0, hits: 0, lastHitAt: '', tags: [] };
  writeFileSync(join(srcMem, 'entries.jsonl'), [
    JSON.stringify({ id: 'p1', text: '主人养了一只叫煤球的猫', t: '2026-10-30T12:00:00', ...base, weight: 2.4, tags: ['猫'], src: { file: '2026-10-30/私聊.md', line: 2, speaker: '主人', chat: '私聊（100000001）', msgId: '11' } }),
    JSON.stringify({ id: 'p2', text: '她每天早上只喝一杯咖啡', t: '2026-10-30T13:00:00', ...base, region: 'habit', level: 'important', weight: 3.1, src: { file: '2026-10-30/私聊.md', line: 5, speaker: '主人', chat: '私聊（100000001）', msgId: '12' } }),
  ].join('\n') + '\n', 'utf8');
  const cfgA = structuredClone(XINGTUAN_DEFAULTS);
  cfgA.memory.dir = srcMem;
  const wa = new XingTuanWorld({ cfg: cfgA, secret: () => '' });
  const exp = await wa.invoke('brain', 'export', [{ format: 'sqlite', approvedOnly: true }]);
  ok(exp.ok && exp.count === 2, `导出应 2 条，实际 ${exp.count}`);
  await wa.stop();
  portMeta.sqlite = exp.path;
  portMeta.srcMem = srcMem;

  const dstMem = join(dir, 'port-dst');
  mkdirSync(dstMem, { recursive: true });
  const cfgB = structuredClone(XINGTUAN_DEFAULTS);
  cfgB.memory.dir = dstMem;
  const wb = new XingTuanWorld({ cfg: cfgB, secret: () => '' });
  // 面板页签 id 是 review：invoke 会把它归一成 brain，方法名不变（免得两套实现漂移）
  const pre = await wb.invoke('review', 'queue', [{ state: 'pending' }]);
  eq(pre.counts.pending, 0, '导入前没有待审');
  const r = await wb.invoke('review', 'import', [{ path: exp.path }]);
  ok(r.ok, `导入应成功：${r.message}`);
  eq(r.added, 2, '应新增 2 条');
  const rows = loadEntries(join(dstMem, 'entries.jsonl'));
  eq(rows.length, 2);
  ok(rows.every((e) => e.state === 'pending'), '导入条目应全部待审');
  eq(rows.find((e) => e.src.msgId === '11').src.chat, '私聊（100000001）', '出处应原样保留');
  eq(rows.find((e) => e.src.msgId === '11').tags.join(','), '猫', '标签应保留');
  eq(rows.find((e) => e.src.msgId === '11').weight, 2.4, '权重应原样保留（不被惊讶度重算）');
  ok(!indexFor(rows, []).byId.has(rows[0].id), '待审不进检索索引');
  const q = await wb.invoke('review', 'queue', [{ state: 'pending' }]);
  eq(q.counts.pending, 2, '审核队列应看到 2 条待审');
  eq(q.items.length, 2, '列表应给出 2 条');
  const ap = await wb.invoke('review', 'approveAll', [{ reason: '测试批量通过' }]);
  eq(ap.count, 2, '批量通过 2 条');
  const after = loadEntries(join(dstMem, 'entries.jsonl'));
  ok(after.every((e) => e.state === 'active'), '通过后应全部生效');
  ok(indexFor(after, []).byId.size >= 2, '生效后应进检索索引');
  const g2 = openGovernance(join(dstMem, 'governance.db'));
  try {
    ok(g2 && g2.ops(undefined, 50).some((o) => o.op === 'import'), '导入应写进审计日志');
  } finally {
    g2?.close();
  }
  await wb.stop();
});

await ta('导入：md 导出能读回来（多段正文 / 出处 / 状态都认）', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const cfgA = structuredClone(XINGTUAN_DEFAULTS);
  cfgA.memory.dir = portMeta.srcMem;
  const wa = new XingTuanWorld({ cfg: cfgA, secret: () => '' });
  const exp = await wa.invoke('brain', 'export', [{ format: 'md', approvedOnly: true }]);
  ok(exp.ok && exp.count === 2, 'md 导出 2 条');
  await wa.stop();
  portMeta.md = exp.path;
  const parsed = readImportFile(exp.path);
  ok(parsed.ok && parsed.format === 'md', `应认成 md：${parsed.note || ''}`);
  eq(parsed.rows.length, 2, '应解析出 2 条');
  const cat = parsed.rows.find((x) => x.text.includes('煤球'));
  eq(cat.t, '2026-10-30T12:00:00', '0.7.2 导出的时间应到秒');
  eq(cat.src.chat, '私聊（100000001）');
  eq(cat.src.speaker, '主人');
  eq(cat.src.msgId, '11');
  eq(cat.state, 'active');
  // 多段正文 + 空行：不能吃掉段落
  const mdText = [
    '# 记忆导出 · x', '',
    '共 1 条（仅生效中）。', '',
    '## 2026-10-31T09:00 · 群（200000002） · 阿杰', '',
    '第一段', '',
    '第二段', '',
    '- 状态：active · rev 1 · 权重 2.40 · 等级 normal',
    '- 出处：2026-10-31/群.md:7 · msg 99', '',
  ].join('\n');
  const p2 = parseMarkdownExport(mdText);
  eq(p2.rows.length, 1);
  eq(p2.rows[0].text, '第一段\n\n第二段');
  eq(p2.rows[0].src.line, 7);

  // 真导一遍：md 也要能进库
  const mdMem = join(dir, 'port-md');
  mkdirSync(mdMem, { recursive: true });
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mdMem;
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  const r = await w.invoke('brain', 'import', [{ path: exp.path }]);
  ok(r.ok, `md 导入应成功：${r.message}`);
  eq(r.added, 2, 'md 应导入 2 条');
  ok(loadEntries(join(mdMem, 'entries.jsonl')).every((e) => e.state === 'pending'), 'md 导入也应待审');
  await w.stop();
});

await ta('导入：0.7.1 的 md（时间只到分）不会把库里同一条再导一遍', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = portMeta.srcMem; // 已有「主人养了一只叫煤球的猫」@ 2026-10-30T12:00:00
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  const oldMd = join(dir, 'old-format.md');
  writeFileSync(oldMd, [
    '# 记忆导出 · 0.7.1', '',
    '## 2026-10-30T12:00 · 私聊（100000001） · 主人', '',
    '主人养了一只叫煤球的猫', '',
    '- 状态：active · rev 1 · 权重 2.40 · 等级 normal',
    '- 出处：2026-10-30/私聊.md:2 · msg 11', '',
  ].join('\n'), 'utf8');
  const before = loadEntries(join(portMeta.srcMem, 'entries.jsonl')).length;
  const r = await w.invoke('brain', 'import', [{ path: oldMd }]);
  ok(r.ok, `应成功：${r.message}`);
  eq(r.added, 0, '同文 + 同一天 + 同会话应跳过');
  includes(r.message, '已有');
  eq(loadEntries(join(portMeta.srcMem, 'entries.jsonl')).length, before, '库不该变长');
  await w.stop();
});

await ta('导入：重复导入不翻倍；preview 不写库；缺路径吃 exports 最新一份', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const dstMem = join(dir, 'port-dst');
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = dstMem;
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  const before = loadEntries(join(dstMem, 'entries.jsonl')).length;
  const again = await w.invoke('brain', 'import', [{ path: portMeta.sqlite }]);
  ok(again.ok, '再导入应成功');
  eq(again.added, 0, '同文应全部跳过');
  eq(loadEntries(join(dstMem, 'entries.jsonl')).length, before, '库不该变长');
  await w.stop();

  const freshMem = join(dir, 'port-preview');
  mkdirSync(freshMem, { recursive: true });
  const cfg2 = structuredClone(XINGTUAN_DEFAULTS);
  cfg2.memory.dir = freshMem;
  const w2 = new XingTuanWorld({ cfg: cfg2, secret: () => '' });
  const pv = await w2.invoke('brain', 'import', [{ path: portMeta.sqlite, preview: true }]);
  ok(pv.ok && pv.preview, '预览应成功');
  eq(pv.added, 0);
  ok(!existsSync(join(freshMem, 'entries.jsonl')), '预览不该写 entries.jsonl');
  const bad = await w2.invoke('brain', 'import', [{ path: join(freshMem, 'nope.sqlite') }]);
  ok(bad.ok === false, '文件不存在应如实失败');
  includes(bad.message, '不存在');
  await w2.stop();

  // 缺路径：默认挑 <记忆目录>/exports 里最新的一个
  const cfg3 = structuredClone(XINGTUAN_DEFAULTS);
  cfg3.memory.dir = portMeta.srcMem;
  const w3 = new XingTuanWorld({ cfg: cfg3, secret: () => '' });
  const latest = latestExportFile(join(portMeta.srcMem, 'exports'));
  ok(latest.endsWith('.md'), `最新一份应是 md，实际 ${latest}`);
  const auto = await w3.invoke('brain', 'import', [{ preview: true }]);
  ok(auto.ok && auto.preview, `缺路径预览应成功：${auto.message}`);
  eq(auto.path, latest, '应挑最新那份');
  await w3.stop();
});

await ta('导入：行转 Entry 时 id 按内容重生成，空正文/超长跳过', async () => {
  const rows = [
    { id: 'same', text: '同一条内容', t: '2026-10-31T09:00:00', region: '', level: '', weight: 0, state: 'active', imp: 0, src: {}, tags: [] },
    { id: 'same', text: '同一条内容', t: '2026-10-31T09:00:00', region: '', level: '', weight: 0, state: 'active', imp: 0, src: {}, tags: [] },
    { id: 'blank', text: '   ', t: '2026-10-31T09:00:00', region: '', level: '', weight: 0, state: 'active', imp: 0, src: {}, tags: [] },
    { id: 'huge', text: 'x'.repeat(4001), t: '2026-10-31T09:00:00', region: '', level: '', weight: 0, state: 'active', imp: 0, src: {}, tags: [] },
  ];
  const out = rowsToEntries(rows, { source: 'x.sqlite' });
  eq(out.entries.length, 2, '同文两条都留（去重交给 appendEntries），空/超长跳过');
  eq(out.skipped, 2);
  ok(out.entries[0].id.startsWith('imp_'), 'id 应带 imp_ 前缀');
  eq(out.entries[0].id, out.entries[1].id, '同时间同文 → 同一个新 id（appendEntries 会去重）');
  eq(out.entries[0].state, 'pending');
  includes(out.entries[0].reviewNote, '导入自 x.sqlite');
});

await ta('审核：导入批次可列出、可整批撤销（不删行、撤销后不进检索）', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'port-batch');
  mkdirSync(mem, { recursive: true });
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  const r1 = await w.invoke('brain', 'import', [{ path: portMeta.sqlite }]);
  ok(r1.ok && r1.added === 2, `导入应 2 条：${r1.message}`);
  const b = await w.invoke('review', 'batches', []);
  eq(b.batches.length, 1, '应有一批');
  const batch = b.batches[0];
  eq(batch.count, 2);
  eq(batch.pending, 2);
  includes(batch.source, '记忆-');
  const undo = await w.invoke('review', 'undoImport', [{ batch: batch.batch, reason: '导错了' }]);
  ok(undo.ok, undo.message);
  eq(undo.count, 2, '应撤 2 条');
  const rows = loadEntries(join(mem, 'entries.jsonl'));
  eq(rows.length, 2, '不删行');
  ok(rows.every((e) => e.state === 'archived'), '撤销后应全部 archived');
  ok(!indexFor(rows, []).byId.size, '撤销后不进检索');
  const q = await w.invoke('review', 'queue', [{ state: 'pending' }]);
  eq(q.counts.pending, 0, '待审应清空');
  const again = await w.invoke('review', 'undoImport', [{ batch: batch.batch }]);
  eq(again.count, 0, '重复撤销不该再动');
  const b2 = await w.invoke('review', 'batches', []);
  eq(b2.batches[0].archived, 2);
  includes(b2.batches[0].source, '记忆-', '撤销后仍要能看出原来导自哪份文件');
  const g = openGovernance(join(mem, 'governance.db'));
  try {
    ok(g && g.ops(undefined, 50).some((o) => o.op === 'import-undo'), '撤销应写审计');
  } finally {
    g?.close();
  }
  // 翻页：limit/offset 真生效
  const p1 = await w.invoke('review', 'queue', [{ state: 'archived', limit: 1, offset: 0 }]);
  const p2 = await w.invoke('review', 'queue', [{ state: 'archived', limit: 1, offset: 1 }]);
  eq(p1.items.length, 1, '第一页 1 条');
  eq(p2.items.length, 1, '第二页 1 条');
  eq(p1.total, 2, 'total 是筛选后的总数');
  ok(p1.items[0].id !== p2.items[0].id, '两页应是不同条目');
  await w.stop();
});

// —— 过滤层（2026-11-01 另一路合并进来的 filter.ts）：shadow 只记账、enforce 才动 state ——
await ta('过滤层：shadow 只记账不改状态，enforce 才改；人的决定不被覆盖', async () => {
  const F = await import(SRC + 'filter.ts');
  const link = 'https://www.bilibili.com/video/BV1zDHw6aEio';
  const facts = [
    { id: 'f1', text: '主人明天要去上海出差三天' },
    { id: 'f2', text: link },
  ];
  const base = { dir: join(dir, 'filter-mem'), ownerId: '', selfId: '', chat: '私聊', recent: [], rules: [] };

  const j1 = F.judgeEntry(facts[0], base);
  const j2 = F.judgeEntry(facts[1], base);
  ok(j1.score >= 0 && j1.score <= 100, '分数要落在 0~100');
  ok(['active', 'pending', 'archived'].includes(j1.verdict), 'verdict 只能是三档之一');
  ok(j1.score > j2.score, '有信息的一句应比裸链接分高');

  const shadow = F.applyAdmission(structuredClone(facts), { ...base, cfg: { shadow: true } });
  eq(shadow.entries.every((e) => e.state === undefined), true, 'shadow 一个字都不改 state');
  eq(shadow.log.length, 2, 'shadow 也要记账');
  ok(Number(shadow.entries[0].filterScore) > 0, '打分挂到条目上（检索侧复用）');

  const enforced = F.applyAdmission(structuredClone(facts), { ...base, cfg: { shadow: false, archiveBelow: 100, pendingBelow: 0 } });
  eq(enforced.entries.every((e) => e.state === 'archived'), true, 'enforce 时低分要真归档');
  const fixed = F.applyAdmission([{ id: 'p', text: link, state: 'pending' }], { ...base, cfg: { shadow: false, archiveBelow: 100 } });
  eq(fixed.entries[0].state, 'pending', '已经是 pending 的是人的决定，不许覆盖');

  const hits = [{ id: 'f1', text: facts[0].text }, { id: 'f2', text: link }];
  const byId = new Map(facts.map((f) => [f.id, f]));
  eq(F.admitHits(hits, byId, { ...base, cfg: { shadow: true, injectMin: 50 } }).kept.length, 2, 'shadow 不卡注入');
  const gate = F.admitHits(hits, byId, { ...base, cfg: { shadow: false, injectMin: 50 } });
  eq(gate.kept.length, 1, 'enforce 时低于 injectMin 的丢掉');
  eq(gate.dropped, 1);

  eq(F.queryTooThin(link, { shadow: true }), false, 'shadow 时不拿查询闸挡人');
  eq(F.queryTooThin(link, { shadow: false }), true, '裸链接不值得去检索');
  eq(F.queryTooThin('主人明天要去上海出差三天', { shadow: false }), false, '正常句子放行');
  eq(F.FILTER_DEFAULTS.shadow, false, '2026-11-05 起默认开闸（shadow 关）');
});

// —— 别名钩子（2026-11-05，aliases.ts）：写的时候记「以后会怎么问」，查的时候先查钩子 ——
await ta('别名钩子：清洗 / 落盘 / 读回 / 命中排序', async () => {
  const A = await import(SRC + 'aliases.ts');
  eq(A.cleanAsks(['冰美式', '嗯', '我平时喝的那种冰美式一定要大杯加冰不要糖也不要奶而且必须是冷的谢谢你', '冰美式']), ['冰美式'], '2~30 字 + 去重；太短/太长都丢掉');
  eq(A.cleanAsks('冰美式, 咖啡那个; 冰美式'), ['冰美式', '咖啡那个'], '逗号/分号/顿号都能分隔');
  eq(A.cleanAsks('咖啡,奶茶,可乐,雪碧').length, 3, '最多留 3 个');
  const mem = join(dir, 'alias-mem');
  A.recordAliases(mem, 'e1', ['冰美式'], '她');
  A.recordAliases(mem, 'e2', ['周末钓鱼'], '主人');
  const map = A.loadAliases(mem);
  eq(map.get('e1')[0], '冰美式', '读回来');
  eq(A.matchAliases(map, '你还记得我喜欢喝冰美式吗')[0].id, 'e1', '查询包含说法 → 强命中');
  eq(A.matchAliases(map, '周末钓')[0].id, 'e2', '查询是说法的一部分（≥3 字）→ 弱命中');
  eq(A.matchAliases(map, '嗯').length, 0, '两字以下不猜');
  A.recordAliases(mem, 'e1', ['冰美式', '咖啡'], '她');
  eq(A.loadAliases(mem).get('e1').length, 2, '后写的覆盖先写的（只追加不删行）');
});

await ta('别名钩子：命中的在 recallReranked 里置顶并带 alias 标记；归档的不复活', async () => {
  const mkE = (id, text) => ({
    id, text, t: '2026-10-30T10:00:00', region: 'fact', tags: [],
    src: { file: 'x.md', line: 1, speaker: '阿杰', chat: '群1' },
    level: 1, weight: 1.5, valence: 0, hits: 0, lastHitAt: '', invalid: false, vec: [],
  });
  const entries = [mkE('a', '我平时喝冰美式，不加糖'), mkE('b', '明天要记得带伞，外面要下雨了')];
  const rr = recallReranked(entries, '冰美式', { covMin: 0.8, cap: 2, aliases: new Map([['a', ['冰美式']]]) });
  eq(rr.hits[0]?.id, 'a', '钩子命中要排第一（哪怕覆盖度不够）');
  eq(rr.hits[0]?.alias, true, '带 alias 标记（噪音闸据此放行）');
  const gone = [{ ...mkE('c', '那条已经归档了'), state: 'archived' }];
  eq(recallReranked(gone, '归档了', { aliases: new Map([['c', ['归档了']]]) }).hits.length, 0, '归档的不因钩子复活');
});

await ta('过滤层台账：同一 id 同 verdict 同分数档只记一行（跨档才写）', async () => {
  const F = await import(SRC + 'filter.ts');
  const mem = join(dir, 'filter-dedupe');
  const row = (score) => ({
    at: '2026-11-05T00:00:00.000Z', id: 'x1', score, verdict: 'active', applied: true,
    why: '', chat: '私聊', speaker: '她', text: 't',
  });
  F.appendFilterLog(mem, [row(85)]);
  F.appendFilterLog(mem, [row(86)]);
  F.appendFilterLog(mem, [row(92)]);
  const lines = readFileSync(join(mem, 'filter.jsonl'), 'utf8').split('\n').filter(Boolean);
  eq(lines.length, 2, '同档不重复写、跨档写一行');
});

await ta('她自己：xingtuan_reflect 写进 self 区、带出处、重复写不翻倍', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'self-reflect');
  mkdirSync(mem, { recursive: true });
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  const tool = w.tools().find((t) => t.name === 'xingtuan_reflect');
  ok(tool, '必须有 xingtuan_reflect 工具（世界没有模型通道，反思只能由她写）');
  const text = '这一周我发现，没人说话的时候我自己也能找事做，不用一直等指令。';
  includes(String(await tool.handler({ text })), '已写进记忆');
  const rows = loadEntries(join(mem, 'entries.jsonl'));
  eq(rows.length, 1);
  eq(rows[0].region, 'self');
  eq(rows[0].level, 'important');
  ok(rows[0].tags.includes('周反思') && rows[0].tags.includes('她说的'), '标签要能进「她自己 → 周反思」');
  ok(existsSync(join(mem, rows[0].src.file)), '出处文件要真的落盘（检视里要能看原文）');
  includes(String(await tool.handler({ text })), '已经写过');
  eq(loadEntries(join(mem, 'entries.jsonl')).length, 1, '同一句不重复记');
  eq(readFileSync(join(mem, rows[0].src.file), 'utf8').trim().split(/\r?\n/).length, 1, 'md 里也只该有一行');
  await w.stop();
});

await ta('她自己：归档接上 pet_say —— shadow 只记台账，enforce 才进记忆（self 区）', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mk = (shadow, tagName) => {
    const mem = join(dir, tagName);
    mkdirSync(mem, { recursive: true });
    const cfg = structuredClone(XINGTUAN_DEFAULTS);
    cfg.memory.dir = mem;
    cfg.memory.selfId = '100000002';
    cfg.memory.selfSay = { enabled: true, shadow, minChars: 12, minScore: 45 };
    const w = new XingTuanWorld({ cfg, secret: () => '' });
    w.host = {
      log: { info() {}, warn() {}, debug() {} },
      store: {
        latestCursor: () => 1,
        range: () => [{
          cursor: 1, type: 'desktop-pet.self', ts: '2026-11-02T09:30:00',
          text: '我觉得主人其实不需要我每分钟都在旁边说点什么，安静待着也挺好。',
          meta: { kind: 'say' },
        }],
      },
    };
    w.archiveCursor = 0;
    return { w, mem };
  };

  const s = mk(true, 'self-say-shadow');
  await s.w.archiveTick();
  const logFile = join(s.mem, 'self-say.jsonl');
  ok(existsSync(logFile), 'shadow 要写 self-say.jsonl 台账');
  const row = JSON.parse(readFileSync(logFile, 'utf8').trim().split(/\r?\n/)[0]);
  eq(row.keep, true, '这句要判成值得记');
  eq(row.shadow, true);
  ok(!existsSync(join(s.mem, '2026-11-02', '她自己.md')), 'shadow 不写归档');
  ok(!existsSync(join(s.mem, 'entries.jsonl')), 'shadow 一条记忆都不写');
  await s.w.stop();

  const e = mk(false, 'self-say-on');
  await e.w.archiveTick();
  ok(existsSync(join(e.mem, '2026-11-02', '她自己.md')), 'enforce 要写归档行');
  await e.w.ingestNewArchive();
  const rows = existsSync(join(e.mem, 'entries.jsonl')) ? loadEntries(join(e.mem, 'entries.jsonl')) : [];
  eq(rows.length, 1, 'enforce 之后抽成一条记忆');
  eq(rows[0].region, 'self', '她的话进自我区');
  eq(String(rows[0].src.speaker), '青');
  ok(rows[0].tags.includes('她说的'), '带「她说的」标签');
  await e.w.stop();
});

await ta('她自己：周反思会叫醒她（附素材），20 小时内不重复叫', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const mem = join(dir, 'self-reflect-tick');
  mkdirSync(mem, { recursive: true });
  const nowIso = new Date().toISOString();
  const mkRow = (i, text) => ({
    id: `r${i}`, text, t: nowIso.slice(0, 19), region: i % 2 ? 'episode' : 'fact',
    tags: [], level: 'normal', weight: 2, valence: 0, hits: 0, lastHitAt: '', invalid: false, imp: 40 + i,
    src: { file: '2026-11-02/x.md', line: i, speaker: '主人', chat: '私聊（1）' },
  });
  writeFileSync(join(mem, 'entries.jsonl'), [1, 2, 3, 4].map((i) => JSON.stringify(mkRow(i, `这周的第 ${i} 件小事，记得还挺清楚`))).join('\n') + '\n', 'utf8');
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  cfg.memory.reflect = { enabled: true, everyDays: 1, hour: 0, materialCount: 4 };
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  const pushed = [];
  w.host = {
    log: { info() {}, warn() {}, debug() {} },
    store: { latestCursor: () => 0, range: () => [] },
    pushEvent: async (ev) => { pushed.push(ev); },
  };
  await w.reflectTick();
  eq(pushed.length, 1, '该叫醒她一次');
  eq(pushed[0].type, 'xingtuan.reflect');
  eq(pushed[0].contextDelivery, 'deliver', '要真的投到她上下文里');
  includes(pushed[0].text, 'xingtuan_reflect', '要说清用什么写回去');
  includes(pushed[0].text, 'ask', '要提醒她写的时候带 ask（别名钩子）');
  includes(pushed[0].text, '第 1 件小事', '要附上这周的素材');
  await w.reflectTick();
  eq(pushed.length, 1, '20 小时内不重复叫');
  await w.stop();
});

await ta('日记进记忆：增量、去重、game 分区、状态文件', async () => {
  const mem = mkdtempSync(join(tmpdir(), 'ft-journal-'));
  const jf = join(mem, 'journal.jsonl');
  writeFileSync(jf, [
    JSON.stringify({ ts: '2026-11-04T14:08:01.709Z', text: '今天三把狼人杀，同一个死法死了两回，被女巫毒了。' }),
    JSON.stringify({ ts: '2026-11-05T02:40:51.023Z', text: '今天在花语乡收了小麦，房子还差一张床。' }),
  ].join('\n') + '\n', 'utf8');
  const r1 = ingestJournal({ memoryDir: mem, journalFile: jf, ownerId: '1', selfName: '青', selfId: '2' });
  eq(r1.added, 2, '两条新日记');
  const rows = loadEntries(join(mem, 'entries.jsonl'));
  eq(rows.length, 2, '落盘两条');
  eq(rows[0].region, 'game', '狼人杀日记进 game 区');
  eq(rows[0].src.speaker, '青', '说话人是她自己');
  eq(rows[1].region, 'self', '生活日记进 self 区');
  const r2 = ingestJournal({ memoryDir: mem, journalFile: jf, ownerId: '1', selfName: '青', selfId: '2' });
  eq(r2.added, 0, '重复跑不再加');
  ok(existsSync(join(mem, '.journal-ingest.json')), '状态文件要落盘');
  rmSync(mem, { recursive: true, force: true });
});

t('换说法自测：固定题集按 top3 关键词判定（不再拿正文子串当 query）', () => {
  const mk = (id, text) => ({
    id, text, t: '2026-11-04T10:00:00', region: 'game', tags: [], level: 'normal',
    weight: 3, valence: 0, hits: 0, lastHitAt: '', invalid: false,
    src: { file: '2026-11-04/x.md', line: 1, speaker: '主人', chat: '私聊（1）' },
  });
  const rows = [
    mk('a', '星邮是鱼们的社区，狼人杀、剧本杀的约局都在星邮。'),
    mk('b', '今天在花语乡收了小麦，房子还差一张床。'),
  ];
  const hit = paraphraseRecall(rows, { set: [{ q: '狼人杀在哪约', expect: ['星邮'], about: '地点' }], now: 0 });
  eq(hit.checked, 1);
  eq(hit.hit, 1, '该命中星邮那条');
  const miss = paraphraseRecall(rows, { set: [{ q: '完全无关的问题', expect: ['不存在'], about: '反例' }], now: 0 });
  eq(miss.hit, 0, '无关问题不该算命中');
  const sr = selfRecall(rows, { count: 1, seed: 'x', paraphrase: true });
  ok(sr.paraphrase && sr.paraphrase.checked === PARAPHRASE_SET.length, 'selfRecall 要带上换说法结果');
});

await ta('A 批：常驻块按档位坍缩 —— 字变少了，但「有这回事」还在', async () => {
  const { XINGTUAN_DEFAULTS } = await import('../src/config.ts');
  const { renderBody, gistOf, clipAt } = await import('../src/memory/squash.ts');

  // ① 同一句话，三档露出的字数必须严格递减
  const long = '主人说他下周要去杭州出差三天，让我记得别在晚上十一点以后给他发消息打扰他休息。';
  const fresh = renderBody({ text: long }, 'fresh');
  const fuzzy = renderBody({ text: long }, 'fuzzy');
  const trace = renderBody({ text: long }, 'trace');
  ok(fresh.length > fuzzy.length && fuzzy.length > trace.length,
    `三档要递减：fresh ${fresh.length} / fuzzy ${fuzzy.length} / trace ${trace.length}`);
  ok(fresh.length <= 81, `fresh 最多 80 字，实际 ${fresh.length}`);
  ok(fuzzy.length <= 22 && fuzzy.endsWith('…'), `fuzzy 要短且带省略号：「${fuzzy}」`);
  ok(trace.length <= 12, `trace 最多 12 字，实际 ${trace.length}（${trace}）`);
  ok(trace.length > 0, 'trace 绝不能是空串（空行等于告诉她「没这回事」）');
  ok(!/权重|档位|trace|fuzzy|0\.\d{2}/.test(fresh + fuzzy + trace), '注入里不许出现权重/档位字样');

  // ② 钩子：自己写的 > 规则（去壳取头部）> 硬截
  eq(gistOf({ text: '随便什么正文', gist: '出差' }), '出差', '她自己写的 gist 优先');
  eq(gistOf({ text: '我去，还有大头照' }), '大头照', '规则要剥掉「我去/还有」这类填充词');
  eq(gistOf({ text: '还得假装自己在认真休息' }), '还得假装自己在认真休息', '抽不出填充词就取开头一截（≤12 字原样）');
  const h = gistOf({ text: long });
  ok(h.length >= 2 && long.includes(h), `钩子必须出自原文（不是 n-gram 碎片）：${h}`);
  ok(!h.includes('·'), '钩子不该是拼起来的词');
  eq(gistOf({ text: '@1972456860' }), '', '纯平台号抽不出钩子（不拿 id 当记忆）');
  eq(renderBody({ text: '@1972456860' }, 'trace'), '（只记得有这么件事）', '真的没字可露时要说「记不清」，不留空行');
  eq(gistOf({ text: '嗯嗯好的' }), '嗯嗯好的', '抽不出就退回原话（不空）');
  const br = gistOf({ text: '好开心（？）' });
  ok(!/（[^）]*$/.test(br), `括号要补齐，不能只剩左半边：${br}`);
  eq(clipAt('一二三四五六七八九十', 4), '一二三四…', '找不到标点就硬截 max 字 + 省略号');

  // ③ 常驻块：同一份条目数组下逐字节稳定；写库之后必须重算
  const mem = join(dir, 'squash-mem');
  mkdirSync(mem, { recursive: true });
  const nowIso = new Date().toISOString();
  const mkRow = (i, weight = 4) => ({
    id: `sq${i}`, text: `第 ${i} 条：主人说下周要去杭州出差三天，让我记得提醒他买票`,
    t: nowIso, region: 'episode', tags: [], level: 'normal', weight, valence: 0,
    hits: 0, lastHitAt: '', invalid: false, imp: 40,
    src: { file: '2026-11-06/x.md', line: i, speaker: '主人', chat: '私聊（100000001）' },
  });
  const file = join(mem, 'entries.jsonl');
  writeFileSync(file, [1, 2, 3].map((i) => JSON.stringify(mkRow(i))).join('\n') + '\n', 'utf8');
  const cfg = structuredClone(XINGTUAN_DEFAULTS);
  cfg.memory.dir = mem;
  const w = new XingTuanWorld({ cfg, secret: () => '' });
  cfg.memory.ownerId = '100000001';
  const current = { cursor: 1, type: 'desktop-pet.message', origin: 'external', ts: nowIso, text: '杭州出差', meta: { text: '杭州出差' } };
  w.host = { log: { info() {}, warn() {} }, store: { latestCursor: () => 1, range: () => [current] } };
  const b1 = w.envPromptVars()['xingtuan.memory'] || '';
  const b2 = w.envPromptVars()['xingtuan.memory'] || '';
  eq(b1, b2, '同一 session 内逐字节稳定（prompt 缓存不抖）');
  includes(b1, '写得越短');
  // 写一条**权重更高**的进去：mtime 变了才重算，权重更高才会挤进前三
  await new Promise((r) => setTimeout(r, 25));
  writeFileSync(file, [...[1, 2, 3].map((i) => JSON.stringify(mkRow(i))), JSON.stringify(mkRow(4, 90))].join('\n') + '\n', 'utf8');
  const b3 = w.envPromptVars()['xingtuan.memory'] || '';
  ok(b3 !== b1, '写库之后要重算（她刚记的事不能看不见）');
  includes(b3, '第 4 条');
});

await ta('C 批：ladder 是唯一出口 —— 面板/注入/权重三处同一个数', async () => {
  const { ladderOf, weightOf, stageOf, daysUntil, promoteBoostOf, selfPenaltyOf } = await import('../src/memory/ladder.ts');
  const { recallFidelity } = await import('../src/memory/decay.ts');
  const { rowOf } = await import('../src/memory/nav.ts');
  const now = Date.parse('2026-11-06T12:00:00');
  const e = {
    id: 'l1', text: '主人说每周三晚上要一起看片', t: '2026-10-20T20:00:00', region: 'habit',
    tags: [], level: 'normal', weight: 4.0, valence: 0, hits: 0, lastHitAt: '', imp: 50,
    recallCount: 0, src: { file: 'x.md', line: 1, speaker: '主人', chat: '私聊（1）', speakerId: '1' },
    ownerId: '1',
  };
  const l = ladderOf(e, now, { ownerId: '1' });
  eq(l.stage, recallFidelity(e, now), '面板档位 = 注入档位（同一个函数）');
  eq(rowOf(e, { now, ownerId: '1' }).fidelity, l.stage, 'nav 的 fidelity 也走 ladder');
  eq(rowOf(e, { now, ownerId: '1' }).weight, l.weight, 'nav 的 weight 也走 ladder');
  eq(l.base, 4, '主人基线 4.0');
  eq(l.tau, 90, 'imp=50 → τ 90 天');
  ok(l.weight === 4.0, `老条目（无 wv）weight 原样：${l.weight}`);

  // wv=2：晋升不写 weight，但 weightOf 现乘 1.2
  const nw = { ...e, id: 'l2', wv: 2 };
  eq(weightOf(nw), 4.0, '新条目刚写进来 = base');
  nw.level = 'important';
  eq(nw.weight, 4.0, 'wv=2 晋升**不改** weight 字段');
  eq(Math.round(weightOf(nw) * 100) / 100, 4.8, 'wv=2 的晋升倍率由 ladder 现算（4×1.2）');
  nw.selfMiss = 2;
  eq(Math.round(weightOf(nw) * 100) / 100, Math.round(4 * 1.2 * 0.81 * 100) / 100, '自降 0.9^2 也是现算');
  eq(promoteBoostOf({ ...e, level: 'core' }), 1.44, 'core 档 1.2²');
  eq(Math.round(selfPenaltyOf({ ...e, selfMiss: 3 }) * 1000) / 1000, 0.729, '0.9³');

  // 老条目（wv 缺省）行为不变：晋升照旧烤进 weight
  const old = { ...e, id: 'l3', weight: 4.0 };
  old.level = 'important';
  eq(weightOf(old), 4.0, '老条目不会因为 level 变了就自己涨权重（要等巩固去写）');

  // 里程碑
  const young = { ...e, id: 'l4', imp: 20, t: new Date(now).toISOString() };
  const d = daysUntil(young, 0.7, now);
  const expectDays = Math.round(currentTauDays().normal * Math.log(1 / 0.7) * 10) / 10;
  ok(Math.abs(d - expectDays) < 0.2, `普通档的 fresh 寿命 = τ×ln(1/0.7) = ${expectDays} 天，实际 ${d}`);
  eq(stageOf(0.01, true), 'fresh', '置顶永远 fresh');
  eq(stageOf(0.5), 'fuzzy');
  eq(stageOf(0.2), 'trace');
});

await ta('B 批：待办约定 —— 到点摘身份不删条、取消不算错过、提前叫一次', async () => {
  const P = await import('../src/memory/promise.ts');
  const now = Date.parse('2026-11-06T12:00:00+08:00');
  const mk = (due, extra = {}) => ({
    id: 'p1', text: '12:40 有一局狼人杀，我要去报到', t: '2026-11-06T11:00:00+08:00',
    region: 'episode', tags: [], level: 'normal', weight: 4, valence: 0, hits: 0,
    lastHitAt: '', due, src: { file: 'x.md', line: 1, speaker: '主人', chat: '私聊（1）' }, ...extra,
  });

  // ① 还在待办里
  const live = mk('2026-11-06T12:40:00+08:00');
  ok(P.promiseActive(live, now), '没到点 = 还在待办');
  ok(!P.isOverdue(live, now));
  eq(P.dueAtOf(live), Date.parse('2026-11-06T12:40:00+08:00'), 'due 能被解析');

  // ② 过点但没到宽限（10:30 + 120 分钟 = 12:30 > 12:00）→ 仍然算待办
  const grace = mk('2026-11-06T10:30:00+08:00');
  ok(P.promiseActive(grace, now), '过了点但在宽限内，不能判失约');
  ok(!P.isOverdue(grace, now));

  // ③ 过了宽限 → 落成「没去成」，但正文和 due 都留着
  const missed = mk('2026-11-06T09:00:00+08:00');
  ok(P.isOverdue(missed, now));
  ok(!P.promiseActive(missed, now));
  const r1 = P.expirePromises([missed], now);
  eq(r1.length, 1);
  eq(missed.done, true, '摘掉待办身份');
  ok(missed.text.startsWith('（没去成）'), `要挂「没去成」：${missed.text}`);
  eq(missed.due, '2026-11-06T09:00:00+08:00', 'due 不清（还要解释本来定的是几点）');
  ok(missed.text.includes('狼人杀'), '正文不能丢');
  eq(P.expirePromises([missed], now).length, 0, '幂等：第二遍不再处理');

  // ④ 取消 ≠ 错过
  const cancelled = mk('2026-11-06T09:00:00+08:00', { cancelled: true });
  ok(!P.promiseActive(cancelled, now), '取消了就不占待办位');
  const r2 = P.expirePromises([cancelled], now);
  eq(r2.length, 1);
  ok(cancelled.text.startsWith('（取消了）'), `要挂「取消了」：${cancelled.text}`);
  ok(!cancelled.text.includes('没去成'), '取消的绝不能被写成错过');

  // ⑤ 提前叫：只在窗口内叫一次，落盘 remindedAt 之后不再叫
  const soon = mk('2026-11-06T12:04:00+08:00');
  eq(P.dueSoon([soon], now, 5).length, 1, '提前 5 分钟内要叫');
  eq(P.dueSoon([live], now, 5).length, 0, '还早就不叫（12:40 差 40 分钟）');
  soon.remindedAt = new Date(now).toISOString();
  eq(P.dueSoon([soon], now, 5).length, 0, '提醒过就不再叫（重启也不重叫）');
  const txt = P.reminderText(mk('2026-11-06T12:04:00+08:00'), now);
  includes(txt, '待办提醒');
  includes(txt, 'xingtuan_review');
  includes(txt, '还有 4 分钟');

  // ⑥ 时间读不出来：一概不动（宁可少处理一次，也不误判好条目）
  const broken = mk('随便写的下午');
  eq(P.dueAtOf(broken), null);
  ok(!P.isOverdue(broken, now) && !P.promiseActive(broken, now), '坏时间既不算待办也不算过期');
  eq(P.expirePromises([broken], now).length, 0);
});

await ta('钩子撞名时能加长（同一句开头被记多次也不至于四行一样）', async () => {
  const { gistOf, longerHookOf } = await import('../src/memory/squash.ts');
  const a = { text: '你现在在干什么呢' };
  const b = { text: '你现在在干什么呀，怎么不吭声' };
  const ga = gistOf(a);
  ok(ga.length > 0 && ga.length <= 12, `默认钩子 12 字以内：${ga}`);
  const la = longerHookOf(a.text, 20);
  const lb = longerHookOf(b.text, 20);
  ok(la !== lb, `加长之后要能分开：${la} vs ${lb}`);
  ok(lb.length > ga.length, `加长版更长：${lb.length} > ${ga.length}`);
  eq(longerHookOf(a.text, 20), la, '同一个输入两次结果一样（幂等）');
  ok(longerHookOf(a.text, 99).length <= 20, '加长不超过 20 字');
});

await ta('D 批：短句被长条目整段包含也要去重（但极性不能反）+ id 容错寻址', async () => {
  const { overlapOf, appendEntries } = await import('../src/memory/store.ts');
  const { resolveEntryId, candidatesHint } = await import('../src/memory/resolve.ts');

  // D1：重叠系数是「短的那边被覆盖多少」，Jaccard 做不到这件事
  const longText = '主人说他下周三要去杭州出差三天，让我记得别在晚上十一点以后发消息打扰他休息';
  const shortText = '下周三去杭州出差';
  ok(overlapOf(shortText, longText) >= 0.85, `包含度应当很高：${overlapOf(shortText, longText)}`);
  const jac = (() => {
    const A = new Set(), B = new Set();
    const bi = (s) => { const t = s.replace(/[\s\p{P}\p{S}]/gu, ''); for (let i = 0; i + 1 < t.length; i += 1) A.add(t.slice(i, i + 2)); return t; };
    bi(shortText);
    const t2 = longText.replace(/[\s\p{P}\p{S}]/gu, '');
    for (let i = 0; i + 1 < t2.length; i += 1) B.add(t2.slice(i, i + 2));
    let inter = 0; for (const g of A) if (B.has(g)) inter += 1;
    return inter / (A.size + B.size - inter);
  })();
  ok(jac < 0.5, `同一对文本的 Jaccard 只有 ${jac.toFixed(2)} —— 这就是它会漏的原因`);

  const mem = mkdtempSync(join(tmpdir(), 'ft-d1-'));
  const file = join(mem, 'entries.jsonl');
  const base = {
    t: '2026-11-06T10:00:00', region: 'fact', tags: [], level: 'normal', valence: 0, hits: 0,
    lastHitAt: '', src: { file: 'x.md', line: 1, speaker: '主人', chat: '私聊（1）' },
  };
  appendEntries(file, [{ ...base, id: 'L1', text: longText, weight: 4 }]);
  const r1 = appendEntries(file, [{ ...base, id: 'S1', text: shortText, weight: 4 }]);
  eq(r1.merged, 1, '短句被长条目包含 → 并掉');
  rmSync(mem, { recursive: true, force: true });

  // 极性护栏：反义句包含度一样高，但绝不能并（合并 = 打 invalid，几乎不可逆）
  const mem2 = mkdtempSync(join(tmpdir(), 'ft-d1b-'));
  const file2 = join(mem2, 'entries.jsonl');
  appendEntries(file2, [{ ...base, id: 'P1', text: '她喜欢喝冰美式', weight: 4 }]);
  const r2 = appendEntries(file2, [{ ...base, id: 'P2', text: '她不喜欢喝冰美式', weight: 4 }]);
  eq(r2.merged, 0, '否定句不能并进肯定句');
  const kept = loadEntries(file2).filter((e) => !e.invalid).map((e) => e.id).sort();
  eq(kept.join(','), 'P1,P2', '两条都要留在库里');
  rmSync(mem2, { recursive: true, force: true });

  // D2：id 容错
  const rows = [
    { id: 'e_20261104_私聊_12', t: '2026-11-04T10:00:00', text: '甲' },
    { id: 'e_20261105_群1_03', t: '2026-11-05T10:00:00', text: '乙' },
  ];
  eq(resolveEntryId('#e_20261105_群1_03', rows).entry.id, 'e_20261105_群1_03', '带井号也认');
  eq(resolveEntryId('群1_03', rows).entry.id, 'e_20261105_群1_03', '唯一后缀也认');
  const ambiguous = resolveEntryId('e_2026110', rows);
  ok(!ambiguous.entry && ambiguous.candidates.length === 2, '对上多条时给候选、不替她挑');
  const missing = resolveEntryId('不存在的东西', rows);
  ok(!missing.entry && missing.candidates.length === 2, '找不到也给候选');
  includes(candidatesHint(missing.candidates), '最近的几条');
});

await ta('τ 可配：默认 normal 70 天（清楚 25 天），配置能改也能还原', async () => {
  const D = await import('../src/memory/decay.ts');
  eq(D.currentTauDays().normal, 70, '默认 normal 70 天');
  eq(D.currentTauDays().core, 365, 'core 仍 365');
  eq(D.currentTauDays().important, 90, 'important 仍 90');
  const e = { t: new Date().toISOString(), level: 'normal', imp: 10, recallCount: 0, lastHitAt: '' };
  const clearDays = Math.round(D.tauDaysFor(e) * Math.log(1 / 0.7) * 10) / 10;
  ok(Math.abs(clearDays - 25) < 0.3, `清楚期应 ≈25 天（70×ln(1/0.7)），实际 ${clearDays}`);
  D.setTauDays({ normal: 45 });
  eq(D.currentTauDays().normal, 45, '配置能覆盖');
  eq(D.tauDaysFor(e), 45, '覆盖立即生效');
  D.setTauDays({ normal: -5 });
  eq(D.currentTauDays().normal, 70, '非法值忽略、回到默认');
  D.setTauDays(null);
  eq(D.currentTauDays().normal, 70, '传 null 还原默认');
});

await ta('沉底：又老又没被想起又模糊才归档，且可关、可捞回', async () => {
  const { consolidate } = await import('../src/memory/consolidate.ts');
  const now = Date.now();
  const oldT = new Date(now - 200 * 86400000).toISOString();
  const mk = (id, text, over = {}) => ({
    id, text, t: oldT, region: 'episode', tags: [], level: 'normal', weight: 1.5, valence: 0,
    hits: 0, lastHitAt: '', imp: 10, recallCount: 0, state: 'active', invalid: false,
    src: { file: 'x.md', line: 1, speaker: '阿杰', chat: '群1（111111111）' }, ...over,
  });
  const a = mk('s1', '两百天前他说想学游泳');
  const b = mk('s2', '两百天前他说想去爬山', { recallCount: 3 });
  const c = mk('s3', '十天前他说想去看海', { t: new Date(now - 10 * 86400000).toISOString() });
  const d = mk('s4', '两百天前他说想种番茄', { pin: true });
  const r = consolidate([a, b, c, d], now, { sink: { enabled: true } });
  eq(r.stats.sunkToArchive, 1, '只沉那一条');
  eq(a.state, 'archived', '又老又没被想起 → 归档');
  eq(b.state, 'active', '被想起过 → 不沉');
  eq(c.state, 'active', '不够老 → 不沉');
  eq(d.state, 'active', '置顶 → 不沉');
  ok(!a.invalid && String(a.text).length > 0, '沉底不删行、不清正文（review approve 能捞回）');
  const a2 = mk('s5', '两百天前他说想学吉他');
  consolidate([a2], now, { sink: { enabled: false } });
  eq(a2.state, 'active', '默认关：一条都不动');
});

try {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
} catch (err) {
  console.warn(`⚠️  清理临时目录失败（不影响自检结论）：${(err && err.message) || err}`);
}

console.log(`\n===== ${pass} 通过 / ${failures.length} 失败 =====`);
if (failures.length) {
  for (const f of failures) console.log(`FAIL ${f.name}: ${f.message}`);
  process.exit(1);
}
console.log('全部通过');
