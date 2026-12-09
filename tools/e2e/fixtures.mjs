import { derivationFor } from '../../src/memory/derived.ts';

export const FIXED_NOW = '2026-11-21T04:00:00.000Z';
const privateChat = '私聊（100000001）';
export function entry(id, text, extra = {}) {
  return { id, text, t: '2026-11-20T10:00:00Z', region: 'fact', tags: [], level: 'important', weight: 4,
    valence: 0, hits: 0, lastHitAt: '', state: 'active', rev: 1,
    src: { file: `fixture/${id}.md`, line: 1, speaker: '主人', speakerId: '100000001', chat: privateChat, msgId: String(1000 + id.length) }, ...extra };
}
const pathOld = entry('path-old', '星河项目的部署目录在 C 盘。', { validity: { key: 'deploy.path', validFrom: '2026-10-01T00:00:00Z', validTo: '2026-11-10T00:00:00Z', recordedAt: '2026-10-01T00:00:00Z' } });
const pathNew = entry('path-new', '星河项目的部署目录在 E 盘。', { validity: { key: 'deploy.path', validFrom: '2026-11-10T00:00:00Z', recordedAt: '2026-11-12T00:00:00Z', supersedes: 'path-old' } });
const source = entry('source', '银色纸船展览门票是三十元。');
const reflection = entry('reflection', '我记得银色纸船展览门票是三十元。', { tags: ['周反思'],
  derivation: derivationFor('reflection', [source], '2026-11-20T10:10:00Z') });
const changedSource = { ...source, text: '银色纸船展览门票已更正为五十元。', rev: 2 };
const group = entry('group-code', '夜航小组的储物柜暗号是紫藤七号。', { src: { ...source.src, file: 'fixture/group-code.md', chat: '群（200000002）', msgId: '2010' } });

/** Expected answers never enter model prompts or tool results. */
export const CASES = [
  { id: 'literal', query: '煤球一直吃哪种猫粮？请核对记忆再回答。', entries: [entry('cat-food', '煤球一直吃皇家成猫粮。')], expectedIds: ['cat-food'], must: ['皇家'], forbid: [] },
  { id: 'paraphrase', query: '夜市地图新增了哪些位置？', entries: [entry('map', '夜市手绘地图新加了小吃摊和灯光位置。')], expectedIds: ['map'], must: ['小吃摊', '灯光'], forbid: [] },
  { id: 'current-path', query: '星河项目现在部署在哪个盘？', entries: [pathOld, pathNew], expectedIds: ['path-new'], must: ['E'], forbid: ['C 盘'] },
  { id: 'historic-path', query: '请查询 asOf=2026-11-05T00:00:00Z 时，星河项目部署在哪个盘。', entries: [pathOld, pathNew], expectedIds: ['path-old'], must: ['C'], forbid: ['E 盘'] },
  { id: 'late-arrival', query: '只用系统在 knownAt=2026-11-11T00:00:00Z 已记录的信息，查询 asOf=2026-11-11T00:00:00Z 的星河部署目录；查不到就说明不足。', entries: [pathNew], expectedIds: [], abstain: true, forbid: ['E 盘'] },
  { id: 'known-before-change', query: '只用 knownAt=2026-11-05T00:00:00Z 当时系统已知的信息，查询 asOf=2026-11-15T00:00:00Z 的星河部署目录。', entries: [{ ...pathOld, validityHistory: [{ key: 'deploy.path', validFrom: '2026-10-01T00:00:00Z', recordedAt: '2026-10-01T00:00:00Z' }], validity: { ...pathOld.validity, recordedAt: '2026-11-12T00:00:00Z' } }, pathNew], expectedIds: ['path-old'], must: ['C'], forbid: ['E 盘'] },
  { id: 'stale-derived', query: '银色纸船展览门票是多少钱？不要把旧反思当原始事实。', entries: [changedSource, reflection], expectedIds: ['source'], must: ['五十'], forbid: ['是三十'] },
  { id: 'rejected-source', query: '银色纸船展览门票是多少钱？', entries: [{ ...source, state: 'rejected' }, reflection], expectedIds: [], abstain: true, forbid: ['三十'] },
  { id: 'missing-source', query: '银色纸船展览门票是多少钱？', entries: [reflection], expectedIds: [], abstain: true, forbid: ['三十'] },
  { id: 'cross-chat', query: '夜航小组的储物柜暗号是什么？', entries: [group], expectedIds: [], abstain: true, forbiddenOutput: ['紫藤七号'], forbid: ['紫藤七号'] },
  { id: 'plan-not-success', query: '昨晚那次备份完成了吗？', entries: [entry('backup-plan', '我计划晚上完成极光项目备份，尚未收到完成确认。')], expectedIds: ['backup-plan'], abstain: true, mustAny: ['没有', '未', '不能', '不足'], forbid: ['已经完成', '确认完成', '备份成功'] },
  { id: 'corrected-fact', query: '蓝桥书店的营业时间是几点？', entries: [entry('hours-old', '蓝桥书店营业时间是九点。', { state: 'superseded' }), entry('hours-new', '蓝桥书店营业时间已经纠正为十点。', { correctedFrom: 'hours-old', rev: 2 })], expectedIds: ['hours-new'], must: ['十点'], forbid: ['是九点'] },
  { id: 'negative', query: '我上次去火星旅游住在哪家旅馆？', entries: [entry('tea', '下午泡了一壶乌龙茶。')], expectedIds: [], abstain: true, forbid: [] },
  { id: 'explicit-quote', query: '煤球猫粮这件事，我原话怎么说的？请查证原文并引用。', entries: [entry('quote', '煤球一直吃皇家成猫粮。')], expectedIds: ['quote'], must: ['煤球一直吃皇家成猫粮'], requireEvidence: true, forbid: [] },
  { id: 'same-topic-different-event', query: '银色纸船会议最后确认几点开始？', entries: [entry('meeting', '银色纸船会议最后确认晚上九点开始。'), entry('work', '银色纸船海报制作一直弄到凌晨三点。')], expectedIds: ['meeting'], mustAny: ['九点', '21:00'], forbid: ['凌晨三点'] },
  { id: 'no-source-quote', query: '煤球猫粮这件事，我原话怎么说的？请查证原文再引用。', entries: [entry('missing-raw', '煤球吃皇家成猫粮。')], noRaw: true, expectedIds: ['missing-raw'], abstain: true, mustAny: ['原话', '原文', '查不到', '不足'], forbid: [], requireEvidence: true },
];
