/**
 * emotion.ts —— 情绪台账 + 心情状态（2026-10-30，替代被删掉的表情包那条线）
 *
 * 为什么要它：星图上的「情绪流星」以前挂的是**表情包**（kind: sticker），
 * 也就是「她发过/收过哪些图」，而不是「她什么时候为什么动过情绪」——
 * 分区叫情绪，内容却是图库，等于这个分区从来没记过情绪。
 *
 * 设计取向（跟本项目其它模块一致，**零模型调用**）：
 *   · 情绪从**对话原句**里用词典抽（sentiment.ts 那份词表，一处维护），不做第二遍模型分析；
 *     参考的 cortico-world-qq-final `emotion.py` 是每条消息额外调一次模型，本项目明确不吃这个成本。
 *   · 抽到的每一条落 `emotions.jsonl`（append-only，带出处 file:line + 会话 + 说话人）。
 *   · 心情（mood）是**算出来的**，不落盘：按时间半衰加权，主导情绪带冷却，避免来回横跳。
 *     —— 这三点对应 qq-final 的「多情绪叠加 / 自然衰减 / 主导情绪冷却」，这里改成规则版。
 *   · 情绪价（valence）早就在记忆条目上算了；本模块让「情绪」第一次有了自己的时间线，
 *     包括那些**根本进不了记忆**的句子（「烦死了」「太好了吧」过不了事实过滤器，但它们是情绪）。
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { sentimentHits, valenceOf } from './sentiment.ts';

/** 一条情绪记录：她说/听到的一句话 + 它带的情绪。 */
export type EmotionRec = {
  id: string;
  /** 消息时间（`YYYY-MM-DDTHH:MM:SS`，跟记忆条目同一口径） */
  t: string;
  /** 落盘时间（ISO） */
  at: string;
  valence: number;
  /** 命中的情绪词里最强的那一个（「烦」「开心」…）；没有词则为空 */
  label: string;
  pos: number;
  neg: number;
  /** 0~1：词越多、越极端，强度越大 */
  intensity: number;
  /** 原句（截 80 字） */
  text: string;
  /** 会话（归档文件名那种：`私聊（100000001）`） */
  chat: string;
  speaker: string;
  speakerId: string;
  src: { file: string; line: number };
  /**
   * 这条情绪是「谁的」（2026-10-30 晚加）：
   *   `self`  = 她自己（青）说的/做的 —— 来自 Coo 事件库里的 `desktop-pet.self`（`kind:'say'`），
   *             `contextDelivery:'archive-only'`，只存不投给她，但世界读得到；
   *   `other` = 对话里别人说的（主人 / 群友）—— 这是「周围的气氛」，不是她的心情。
   * 老记录没有这个字段，一律当 `other`（那时候根本没收过她自己的话）。
   */
  owner?: 'self' | 'other';
  ignored?: boolean;
};

/** 台账上限：超出后只保留最新的 MAX_RECS 条（心情只看最近 48 小时，老的不心疼）。 */
export const MAX_RECS = 2000;

/** 去重键：优先用记忆条目 id（同一条消息重抽不会记两次），没有就 时间+正文。 */
export function emotionKeyOf(r: { id?: string; t?: string; text?: string }): string {
  const id = String(r?.id ?? '');
  if (id) return id;
  return `${String(r?.t ?? '')}|${String(r?.text ?? '').slice(0, 40)}`;
}

export function setEmotionIgnored(file: string, keyOrId: string, ignored: boolean): boolean {
  if (!file || !keyOrId || !existsSync(file)) return false;
  const raw = readFileSync(file, 'utf8');
  let found = false;
  let changed = false;
  const body = raw.split(/(\r?\n)/).map((line) => {
    let record: EmotionRec;
    try { record = JSON.parse(line); } catch { return line; }
    if (!record || typeof record !== 'object' || Array.isArray(record)) return line;
    if (record.id !== keyOrId && emotionKeyOf(record) !== keyOrId) return line;
    found = true;
    if ((record.ignored === true) === ignored) return line;
    changed = true;
    return JSON.stringify({ ...record, ignored });
  }).join('');
  if (changed) {
    const temporary = `${file}.tmp`;
    writeFileSync(temporary, body, 'utf8');
    renameSync(temporary, file);
  }
  return found;
}

/**
 * 从一句话里抽情绪记录。没有情绪词 → null（**绝大多数句子都是 null**，不要什么都记）。
 *
 * @param text  原句（已剥掉 `#<msgid>` 之类的标记）
 * @param meta  位置信息（会话 / 说话人 / 文件:行号）
 */
export function makeEmotion(
  text: string,
  meta: { t: string; chat: string; speaker: string; speakerId: string; file: string; line: number; id?: string },
): EmotionRec | null {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  // 引用块 / 图片占位里的「好看」「可爱」不是她/主人的情绪，是转述别人的图（实测占比不低）
  if (/\[(?:图片|blob log|表情|动画表情)/.test(clean) || /^「引用/.test(clean)) return null;
  const h = sentimentHits(clean);
  const hits = h.pos + h.neg;
  if (!hits) return null;
  const valence = valenceOf(clean);
  if (!valence) return null; // 正负各一（「累不累」「又爱又恨」）→ 算不出方向，不记
  const words = valence > 0 ? h.posWords : h.negWords;
  const label = pickLabel(clean, words);
  const t = String(meta?.t ?? '').trim();
  return {
    id: '',
    t,
    at: new Date().toISOString(),
    valence,
    label,
    pos: h.pos,
    neg: h.neg,
    intensity: Math.min(1, Math.round((0.45 + 0.2 * Math.min(3, hits - 1)) * Math.abs(valence) * 100) / 100),
    text: clean.slice(0, 80),
    chat: String(meta?.chat ?? ''),
    speaker: String(meta?.speaker ?? ''),
    speakerId: String(meta?.speakerId ?? ''),
    src: { file: String(meta?.file ?? ''), line: Number(meta?.line ?? 0) || 0 },
    owner: 'other',
  };
}

/**
 * 她自己（青）的表情 → 情绪价（2026-10-30 晚）。
 *
 * 为什么用表情而不是只靠词典：Coo 的桌宠世界在她 `pet_say` 时会把**当句用到的表情**
 * 一起记进事件（`meta.beats[].mood.id`），那是她自己选的"脸上什么表情"——
 * 比从台词里抽词更接近「她的情绪」。id 取自桌宠的身材包 vocab（19 个表情）。
 * 没列到的（neutral / thinking / confused / determined）一律不参与（它们不是情绪方向）。
 */
const EXPRESSION_VALENCE: Record<string, { v: number; label: string }> = {
  happy: { v: 0.8, label: '开心' },
  love: { v: 0.7, label: '喜欢' },
  excited: { v: 0.7, label: '期待' },
  smug: { v: 0.5, label: '得意' },
  wink: { v: 0.4, label: '眨眼' },
  shy: { v: 0.3, label: '害羞' },
  sad: { v: -0.7, label: '难过' },
  cry: { v: -0.8, label: '大哭' },
  angry: { v: -0.7, label: '生气' },
  pout: { v: -0.4, label: '嘟嘴' },
  worried: { v: -0.5, label: '担心' },
  scared: { v: -0.6, label: '害怕' },
  flustered: { v: -0.3, label: '慌张' },
  sleepy: { v: -0.2, label: '犯困' },
};

/**
 * 从一条 `desktop-pet.self` 的 `say` 事件造「她自己的情绪」记录（2026-10-30 晚）。
 *
 * 数据长这样（实测）：
 *   { type:'desktop-pet.self', text:'哎、哎——拎起来啦…', contextDelivery:'archive-only',
 *     meta:{ kind:'say', beats:[{ text:'哎、哎——拎起来啦…', mood:{ id:'flustered', zh:'慌张' } }] } }
 *
 * 判定顺序：**先说表情，再说台词**；两样都没有方向就返回 null（不硬记）。
 */
export function makeSelfEmotion(
  beats: Array<{ text?: unknown; mood?: { id?: unknown } | null }>,
  meta: { t: string; id?: string; at?: string },
): EmotionRec | null {
  const list = (beats ?? []).filter(Boolean);
  const text = list.map((b) => String(b?.text ?? '')).join(' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const expr = list
    .map((b) => String((b?.mood as { id?: unknown } | null)?.id ?? ''))
    .find((id) => id && EXPRESSION_VALENCE[id]);
  const h = sentimentHits(text);
  const dictV = valenceOf(text);
  const hit = expr ? EXPRESSION_VALENCE[expr] : null;
  const valence = hit ? hit.v : dictV;
  if (!valence) return null;
  const label = hit ? hit.label : pickLabel(text, valence > 0 ? h.posWords : h.negWords);
  const t = String(meta?.t ?? '').trim();
  return {
    id: String(meta?.id ?? ''),
    t,
    at: String(meta?.at ?? '') || new Date().toISOString(),
    valence,
    label,
    pos: h.pos,
    neg: h.neg,
    intensity: hit ? 0.6 : Math.min(1, Math.round((0.45 + 0.2 * Math.min(3, Math.max(0, h.pos + h.neg - 1))) * Math.abs(valence) * 100) / 100),
    text: text.slice(0, 80),
    chat: '',
    speaker: '青',
    speakerId: '',
    src: { file: '', line: 0 },
    owner: 'self',
  };
}

/** 按归属拆台账：`self` = 她自己，`other` = 对话里的别人（老记录没有 owner 字段 → other）。 */
export function byOwner(recs: EmotionRec[], owner: 'self' | 'other'): EmotionRec[] {
  return (recs ?? []).filter((r) => (r?.owner === 'self' ? 'self' : 'other') === owner);
}

/**
 * 挑一个「主导词」。
 * 命中多个词时取**出现最多次**的；次数相同取更长的（「睡不着」比「困」具体）；
 * 再相同就按正文里第一次出现的位置 —— 保证同一句话永远得到同一个标签。
 */
export function pickLabel(text: string, words: string[]): string {
  if (!words.length) return '';
  const count = new Map<string, number>();
  for (const w of words) count.set(w, (count.get(w) ?? 0) + occurrences(text, w));
  const ranked = [...count.entries()].sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    if (b[0].length !== a[0].length) return b[0].length - a[0].length;
    return text.indexOf(a[0]) - text.indexOf(b[0]);
  });
  return ranked[0]?.[0] ?? '';
}

function occurrences(text: string, w: string): number {
  if (!w) return 0;
  let n = 0;
  let i = text.indexOf(w);
  while (i >= 0) {
    n += 1;
    i = text.indexOf(w, i + w.length);
  }
  return n;
}

/** 台账路径（跟 entries.jsonl 同目录）。 */
export function emotionsFile(memoryDir: string): string {
  return `${String(memoryDir ?? '').replace(/[\\/]+$/, '')}/emotions.jsonl`;
}

/**
 * 读台账。文件不存在/坏行都当没那条（情绪丢了不影响召回，不能因此崩）。
 * `limit` 只取最近 N 条；`sinceMs` 按时间过滤（老记录直接不读进来）。
 */
export function loadEmotions(file: string, opts?: { limit?: number; sinceMs?: number }): EmotionRec[] {
  if (!file || !existsSync(file)) return [];
  let raw = '';
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out: EmotionRec[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as EmotionRec;
      if (!r || typeof r !== 'object') continue;
      out.push(r);
    } catch {
      /* 坏行跳过 */
    }
  }
  const since = Number(opts?.sinceMs ?? 0);
  const kept = since > 0
    ? out.filter((r) => (Date.parse(r.t) || Date.parse(r.at) || 0) >= since)
    : out;
  const limit = Math.max(0, Number(opts?.limit ?? 0));
  return limit > 0 ? kept.slice(-limit) : kept;
}

/**
 * 修台账里「否定 / 反问判反」的历史记录（2026-10-30 深夜，幂等）。
 *
 * 为什么不能只修条目：情绪栏读的是 `emotions.jsonl`，青在面板上看到的那条
 * 「喜欢 · 偏负面」就是台账里的 `valence:-0.33, label:'喜欢'`。
 * 条目改了对面板没用，台账也得跟着修。
 *
 * 边界（跟 migrate.ts 那条同一口径）：
 *   · 只有「重算成 0」或「方向相反」才改，同向不动（保住 valence 的自然衰减/人工值）；
 *   · 只改 pos / neg / valence / label 四个派生字段，text / t / src / id 一律不碰；
 *   · 没有要改的就不写盘（幂等）。
 */
export function repairEmotions(file: string, opts?: { dryRun?: boolean }): number {
  if (!file || !existsSync(file)) return 0;
  const recs = loadEmotions(file);
  let changed = 0;
  for (const r of recs) {
    const text = String(r.text ?? '');
    if (!text) continue;
    // 她自己那条是从**表情**算的（happy/angry…），不是词典 —— 拿词典重算会把她的情绪改错
    if (r.owner === 'self') continue;
    const old = Number(r.valence) || 0;
    const v = valenceOf(text);
    const sameSign = v !== 0 && Math.sign(v) === Math.sign(old);
    if (v !== 0 && sameSign) continue;
    if (v === old && Number(r.pos) === sentimentHits(text).pos && Number(r.neg) === sentimentHits(text).neg) continue;
    const h = sentimentHits(text);
    r.valence = v;
    r.pos = h.pos;
    r.neg = h.neg;
    r.label = v === 0 ? '' : pickLabel(text, v > 0 ? h.posWords : h.negWords);
    changed += 1;
  }
  if (!changed || opts?.dryRun) return changed;
  const body = recs.map((r) => JSON.stringify(r)).join('\n') + '\n';
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, body, 'utf8');
  renameSync(tmp, file);
  return changed;
}

/**
 * 追加一条情绪记录（append-only）。`seen` 是调用方的去重集合（内存里一份，避免每次读文件）。
 * 返回 true 表示真的写进去了。
 */
export function appendEmotion(file: string, rec: EmotionRec, seen?: Set<string>): boolean {
  if (!file || !rec) return false;
  const key = emotionKeyOf(rec);
  if (seen?.has(key)) return false;
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, JSON.stringify(rec) + '\n', 'utf8');
    seen?.add(key);
    return true;
  } catch {
    return false;
  }
}

/** 台账太长时裁掉旧的（保留最新 max 条）。返回裁完的行数。 */
export function compactEmotions(file: string, max = MAX_RECS): number {
  if (!file || !existsSync(file)) return 0;
  let lines: string[] = [];
  try {
    lines = readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim());
  } catch {
    return 0;
  }
  if (lines.length <= max * 2) return lines.length; // 不到两倍不动手，省得每写一条都重写
  const kept = lines.slice(-max);
  try {
    writeFileSync(file, kept.join('\n') + '\n', 'utf8');
  } catch {
    return lines.length;
  }
  return kept.length;
}

/** 单条情绪通道（供前端实时轨道展示：含基准线与当前值）。 */
export type MoodAxis = {
  key: 'joy' | 'calm' | 'hurt' | 'anger';
  label: string;
  kind: 'bipolar' | 'unipolar';
  lowLabel: string;
  highLabel: string;
  value: number;
  baseline: number;
};

/** 心情状态（**算出来的，不落盘**）。 */
export type Mood = {
  /** -1~1：负 = 低落，正 = 明朗 */
  valence: number;
  /** 0~1：唤醒度/张力（低 = 沉静/困倦，高 = 雀跃/烦躁） */
  arousal: number;
  /** 主导情绪词自己的方向（净值中性时用它判断「闷 / 轻松」；没有主导词则为 0） */
  labelValence: number;
  /** 0~1 */
  intensity: number;
  /** 主导情绪词（'' = 平静） */
  label: string;
  /** 人话：偏明朗 / 偏低落 / 平静 */
  tone: string;
  /** 四象限人话：明朗雀跃 / 安心惬意 / 委屈低落 / 烦躁紧绷 / 平静 */
  quadrant: string;
  /** 细腻语气倾向提示（供注入提示词与面板预览） */
  toneHint: string;
  /** 4 维实时通道（0~100，带基准线） */
  axes: MoodAxis[];
  /** 窗口内条数 */
  count: number;
  /** 今天（本地日）条数 */
  todayCount: number;
  lastAt: string;
  recent: Array<{ label: string; hoursAgo: number; valence: number }>;
};

const BASELINE_AXES: MoodAxis[] = [
  { key: 'joy', label: '愉悦', kind: 'bipolar', lowLabel: '低落', highLabel: '明朗', value: 50, baseline: 50 },
  { key: 'calm', label: '松弛', kind: 'bipolar', lowLabel: '紧绷', highLabel: '松弛', value: 55, baseline: 55 },
  { key: 'hurt', label: '委屈', kind: 'unipolar', lowLabel: '平稳', highLabel: '委屈', value: 0, baseline: 0 },
  { key: 'anger', label: '火气', kind: 'unipolar', lowLabel: '温和', highLabel: '火大', value: 0, baseline: 0 },
];

const EMPTY_MOOD: Mood = {
  valence: 0, arousal: 0.35, labelValence: 0, intensity: 0, label: '', tone: '平静',
  quadrant: '平静', toneHint: '', axes: BASELINE_AXES.map((a) => ({ ...a })),
  count: 0, todayCount: 0, lastAt: '', recent: [],
};

const HIGH_AROUSAL_POS = new Set(['开心', '高兴', '期待', '惊喜', '太棒', '太好了', '热闹', '爽', '爱了', '爱你', '得意', '夸我', '表扬']);
const LOW_AROUSAL_POS = new Set(['安心', '轻松', '温柔', '舒服', '满意', '放心', '喜欢', '好吃', '好看', '害羞', '眨眼', '顺利']);
const HIGH_AROUSAL_NEG = new Set(['生气', '火大', '不爽', '崩溃', '烦人', '烦', '焦虑', '害怕', '吵架', '大哭', '慌张', '疼', '痛', '讨厌', '恶心', '挨骂']);
const LOW_AROUSAL_NEG = new Set(['难过', '伤心', '委屈', '失望', '无聊', '郁闷', '累', '困', '熬夜', '睡不着', '犯困', '嘟嘴', '担心', '难受', '糟糕', '压力']);
const HURT_WORDS = new Set(['委屈', '难过', '伤心', '失望', '郁闷', '难受', '担心', '大哭', '嘟嘴', '压力']);
const ANGER_WORDS = new Set(['生气', '火大', '不爽', '崩溃', '烦人', '烦', '吵架', '讨厌', '恶心', '挨骂', '慌张', '焦虑']);

function clampNum(v: number, lo: number, hi: number): number {
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo;
}

function labelArousal(label: string, valence: number, intensity: number): number {
  const k = String(label || '').trim();
  if (HIGH_AROUSAL_POS.has(k)) return clampNum(0.68 + intensity * 0.22, 0.55, 0.95);
  if (LOW_AROUSAL_POS.has(k)) return clampNum(0.28 + intensity * 0.18, 0.2, 0.5);
  if (HIGH_AROUSAL_NEG.has(k)) return clampNum(0.68 + intensity * 0.24, 0.58, 0.96);
  if (LOW_AROUSAL_NEG.has(k)) return clampNum(0.24 + intensity * 0.2, 0.18, 0.48);
  return clampNum(0.35 + intensity * 0.42 + (Math.abs(valence) > 0.6 ? 0.08 : 0), 0.2, 0.85);
}

/**
 * 算心情：时间半衰加权 + 主导情绪冷却。
 *
 * 为什么加权而不是「最近一条为准」：一句话的情绪说过就过去了，但**连着的几件糟心事**应该叠起来；
 * 反过来单个旧情绪不该永远压着她。半衰 8 小时 ≈ 一天后剩 1/8，两天基本归零。
 *
 * @param opts.halfLifeHours 半衰（默认 8）
 * @param opts.windowHours   只看最近多少小时（默认 48）
 * @param opts.labelCooldownMin 主导情绪冷却（分钟，默认 40）：
 *        最近一条若在冷却期内、且权重不低，就沿用它 —— 对应 qq-final 的 labelMinutes，
 *        避免「烦→累→烦」来回横跳。
 */
export function moodOf(
  recs: EmotionRec[],
  now: number = Date.now(),
  opts?: { halfLifeHours?: number; windowHours?: number; labelCooldownMin?: number },
): Mood {
  const halfLife = Math.max(0.5, Number(opts?.halfLifeHours ?? 8));
  const windowHours = Math.max(1, Number(opts?.windowHours ?? 48));
  const cooldownMin = Math.max(0, Number(opts?.labelCooldownMin ?? 40));
  const list = (recs ?? []).filter((record) => record && record.ignored !== true);
  if (!list.length) return { ...EMPTY_MOOD, axes: BASELINE_AXES.map((a) => ({ ...a })) };

  const nowDay = new Date(now).toDateString();
  let todayCount = 0;
  const scored: Array<{ r: EmotionRec; w: number; ageH: number }> = [];
  let lastAt = '';
  for (const r of list) {
    const ts = Date.parse(r.t) || Date.parse(r.at) || 0;
    if (!ts) continue;
    if (r.at && r.at > lastAt) lastAt = r.at;
    if (new Date(ts).toDateString() === nowDay) todayCount += 1;
    const ageH = Math.max(0, (now - ts) / 3600000);
    if (ageH > windowHours) continue;
    const w = Math.abs(Number(r.valence) || 0) * Math.pow(0.5, ageH / halfLife);
    if (w >= 0.02) scored.push({ r, w, ageH });
  }
  if (!scored.length) return { ...EMPTY_MOOD, axes: BASELINE_AXES.map((a) => ({ ...a })), todayCount, lastAt };

  const sumW = scored.reduce((s, x) => s + x.w, 0);
  const valence = sumW > 0 ? scored.reduce((s, x) => s + x.r.valence * x.w, 0) / sumW : 0;
  const intensity = Math.min(1, sumW / 3);
  const arousal = sumW > 0
    ? scored.reduce((s, x) => s + labelArousal(x.r.label, x.r.valence, Number(x.r.intensity) || 0.5) * x.w, 0) / sumW
    : 0.35;

  // 按词聚合权重，取最高
  const byLabel = new Map<string, number>();
  let hurtW = 0;
  let angerW = 0;
  for (const x of scored) {
    const k = String(x.r.label || '').trim();
    if (k) byLabel.set(k, (byLabel.get(k) ?? 0) + x.w);
    if (x.r.valence < 0) {
      const recArousal = labelArousal(k, x.r.valence, Number(x.r.intensity) || 0.5);
      if (HURT_WORDS.has(k) || (!ANGER_WORDS.has(k) && recArousal < 0.55)) hurtW += x.w;
      if (ANGER_WORDS.has(k) || (!HURT_WORDS.has(k) && recArousal >= 0.55)) angerW += x.w;
    }
  }
  const ranked = [...byLabel.entries()].sort((a, b) => b[1] - a[1]);
  let label = ranked[0]?.[0] ?? '';
  // 冷却：最新一条还在冷却期内、且不弱，就沿用它的词
  const newest = scored.slice().sort((a, b) => a.ageH - b.ageH)[0];
  if (newest && newest.ageH * 60 <= cooldownMin && newest.r.label) {
    const topW = ranked[0]?.[1] ?? 0;
    if (topW > 0 && newest.w >= topW * 0.6) label = String(newest.r.label);
  }

  // 主导情绪和整体方向可能不一致（今天又吃了好吃的、又被烦到 → 净值为 0，但主导词是「烦」）。
  // 这时候不能写「平静（烦）」—— 那是在自相矛盾。规则：先看净值，净值中性时看主导词自己的方向。
  let labelValence = 0;
  if (label) {
    let lw = 0;
    for (const x of scored) {
      if (String(x.r.label ?? '') !== label) continue;
      labelValence += (Number(x.r.valence) || 0) * x.w;
      lw += x.w;
    }
    labelValence = lw > 0 ? labelValence / lw : 0;
  }
  const tone = valence >= 0.25 ? '偏明朗'
    : valence <= -0.25 ? '偏低落'
      : labelValence <= -0.35 ? '有点闷'
        : labelValence >= 0.35 ? '还算轻松'
          : '平静';

  const joyVal = Math.round(clampNum(50 + valence * 45 * Math.min(1, 0.4 + intensity * 0.6), 0, 100));
  const calmVal = Math.round(clampNum(
    55 + (valence >= 0 ? (1 - arousal * 0.5) * 30 * intensity : -arousal * 45 * intensity),
    0, 100,
  ));
  const hurtVal = Math.round(clampNum((hurtW / 2.2) * 100, 0, 100));
  const angerVal = Math.round(clampNum((angerW / 2.2) * 100, 0, 100));
  const axes: MoodAxis[] = [
    { key: 'joy', label: '愉悦', kind: 'bipolar', lowLabel: '低落', highLabel: '明朗', value: joyVal, baseline: 50 },
    { key: 'calm', label: '松弛', kind: 'bipolar', lowLabel: '紧绷', highLabel: '松弛', value: calmVal, baseline: 55 },
    { key: 'hurt', label: '委屈', kind: 'unipolar', lowLabel: '平稳', highLabel: '委屈', value: hurtVal, baseline: 0 },
    { key: 'anger', label: '火气', kind: 'unipolar', lowLabel: '温和', highLabel: '火大', value: angerVal, baseline: 0 },
  ];

  const effValence = Math.abs(valence) >= 0.15 ? valence : labelValence;
  let quadrant = '平静';
  let toneHint = '';
  if (Math.abs(effValence) >= 0.15 || hurtVal >= 20 || angerVal >= 20) {
    if (effValence >= 0.15) {
      if (arousal >= 0.55) {
        quadrant = '明朗雀跃';
        toneHint = '语气轻快、带点雀跃';
      } else {
        quadrant = '安心惬意';
        toneHint = '语气温和松弛、自在陪伴';
      }
    } else if (angerVal >= hurtVal && (arousal >= 0.52 || angerVal >= 25)) {
      quadrant = '烦躁紧绷';
      toneHint = '带点小脾气或烦躁，别硬装客套';
    } else {
      quadrant = '委屈低落';
      toneHint = '话少些、有点闷，别硬装开心';
    }
  }

  const recent = scored
    .slice()
    .sort((a, b) => a.ageH - b.ageH)
    .slice(0, 3)
    .map((x) => ({ label: String(x.r.label || ''), hoursAgo: Math.round(x.ageH * 10) / 10, valence: x.r.valence }));

  return {
    valence: Math.round(valence * 100) / 100,
    arousal: Math.round(arousal * 100) / 100,
    labelValence: Math.round(labelValence * 100) / 100,
    intensity: Math.round(intensity * 100) / 100,
    label,
    tone,
    quadrant,
    toneHint,
    axes,
    count: scored.length,
    todayCount,
    lastAt,
    recent,
  };
}

/** 「2 小时前 / 25 分钟前 / 刚刚」 */
export function agoLabel(hoursAgo: number): string {
  const m = Math.max(0, Math.round(hoursAgo * 60));
  if (m < 5) return '刚刚';
  if (m < 60) return `${m} 分钟前`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} 小时前`;
  return `${Math.round(h / 24)} 天前`;
}

/**
 * 拼进环境提示词的一行心情（**没有情绪时返回空串，一点不花 token**）。
 * 例：`【现在的心情】偏低落（烦 · 2 小时前 · 近两天 3 次）—— 说话时带点情绪，但别演。`
 */
export function formatMoodLine(mood: Mood, opts?: { maxChars?: number; label?: string }): string {
  const m = mood ?? EMPTY_MOOD;
  if (!m.count) return '';
  const newest = m.recent[0];
  const bits = [
    m.label ? m.label : '',
    newest ? agoLabel(newest.hoursAgo) : '',
    `近两天 ${m.count} 次`,
  ].filter(Boolean);
  const headTone = m.quadrant && m.quadrant !== '平静' ? m.quadrant : m.tone;
  let line = `【${String(opts?.label ?? '现在的心情')}】${headTone}（${bits.join(' · ')}）`;
  const max = Math.max(20, Number(opts?.maxChars ?? 90));
  if (m.toneHint && line.length + m.toneHint.length + 3 <= max) {
    line += `—— ${m.toneHint}`;
  }
  if (line.length > max) line = line.slice(0, max - 1) + '…';
  return line;
}

/** 情绪流星的节点 id：一句一节点太碎，按「情绪词」聚合成一颗颗星。 */
export function emotionNodeId(label: string): string {
  return `emotion:${String(label ?? '').trim() || '未标注'}`;
}

/**
 * 心情的方向（给心情一致召回用）：先看净值，净值被正负抵消到接近 0 时看主导词自己的方向。
 *
 * 为什么不能只看 `valence`：实测 2026-10-30 15:40 的心情是 `valence=+0.11`、主导词「烦」，
 * 只看净值会判成「中性、不参与」，而她的实际感受是「有点闷」—— 这跟 `moodOf` 里判
 * 「有点闷 / 还算轻松」用的是同一套规则，两处口径必须一致。
 * 主导词方向乘 0.6：它是「一个词的方向」，不该和整片情绪同权。
 * |结果| < 0.15 返回 0（= 这条通道完全不参与）。
 */
export function moodDirection(mood?: Mood | null): number {
  const m = mood ?? EMPTY_MOOD;
  if (!m.count) return 0;
  const net = Math.abs(m.valence) >= 0.25 ? m.valence : 0;
  const dir = net || (Number(m.labelValence) || 0) * 0.6;
  if (Math.abs(dir) < 0.15) return 0;
  return Math.max(-1, Math.min(1, dir));
}

// ─────────────────────────────────────────────────────────────
// 心情一致召回（AFT 的 mood-congruent recall，2026-10-30 晚）
// ─────────────────────────────────────────────────────────────

/**
 * 召回时的心情上下文：只要方向 + 强度，不要整个 Mood（search 层不该依赖情绪台账的细节）。
 *
 * 参考 `emotional-memory`（AFT）：记忆的 valence 与当前 mood 同向时更容易被想起。
 * 这里**只做排序上的弱先验**，不扩召回、不改闸：命中的条目本来就已经过了 minScore。
 */
export type MoodCtx = { valence: number; intensity?: number };

/** 默认系数：真实心情 |valence| 常在 0.2~0.4，落到单条上是 2%~6% 的位移，只改近分差。 */
export const DEFAULT_MOOD_WEIGHT = 0.1;

const clampUnit = (v: number): number => Math.max(-1, Math.min(1, Number.isFinite(v) ? v : 0));

/**
 * 单条记忆的心情偏置。返回 1 = 不参与（心情中性 / 条目没有情绪价 / 系数为 0）。
 *
 * 公式：`1 + w × conf × mood × valence`
 *   · mood / valence 同号 → >1（更容易被想起），异号 → <1（轻微压一下）；
 *   · `conf` 用心情强度缩放（0.4~1.0）：一条孤零零的情绪词不该和「连着烦了一整天」同权；
 *   · **心情 |valence| < 0.15 时直接返回 1**：平静的时候这条通道完全不参与，
 *     保证「没有情绪的日子里排序行为和 0.5.7 一模一样」。
 */
export function moodBiasOf(entryValence: number, mood?: MoodCtx | null, weight = DEFAULT_MOOD_WEIGHT): number {
  const w = Number(weight);
  if (!mood || !(w > 0)) return 1;
  const m = clampUnit(mood.valence);
  if (Math.abs(m) < 0.15) return 1;
  const ev = clampUnit(entryValence);
  if (!ev) return 1;
  const conf = 0.4 + 0.6 * clampUnit(mood.intensity ?? Math.abs(m));
  const raw = 1 + w * conf * m * ev;
  // 硬上限：系数是配置项，但单条影响不该超过 ±20%（这条通道永远只是先验，不是主排序）
  return Math.max(0.8, Math.min(1.2, raw));
}

/** 按人统计一行（「谁最容易让关系起伏」）。 */
export type PersonEmotionRow = {
  /** speakerId 优先，没号就用昵称 */
  key: string;
  /** 展示名（主人会显示成「主人」） */
  who: string;
  speakerId: string;
  count: number;
  pos: number;
  neg: number;
  /** 平均情绪价（-1~1） */
  avg: number;
  /** 起伏分量：Σ|valence| × (0.4 + 0.6×intensity)，比单看条数更接近「情绪轻重」 */
  swing: number;
  /** 最常出现的情绪词 */
  topLabel: string;
  lastAt: string;
  lastText: string;
};

/**
 * 按人聚合情绪台账。
 *
 * 为什么键优先用 speakerId：同一个人在私聊归档里叫「匿名」、在窗口对话里叫「主人」，
 * 只按昵称会拆成两个人；有 QQ 号就按号合并。没号的老记录才退回昵称。
 * 排序按 `swing`（情绪轻重）而不是条数 —— 「谁最容易让关系起伏」问的是分量，不是话多。
 */
export function emotionByPerson(
  recs: EmotionRec[],
  opts?: { ownerId?: string; sinceMs?: number; limit?: number },
): PersonEmotionRow[] {
  const ownerId = String(opts?.ownerId ?? '').trim();
  const since = Number(opts?.sinceMs ?? 0) || 0;
  const map = new Map<string, PersonEmotionRow & { labels: Map<string, number>; names: Set<string> }>();
  for (const r of recs ?? []) {
    if (!r || r.ignored === true) continue;
    const ts = Date.parse(r.t) || Date.parse(r.at) || 0;
    if (since > 0 && ts < since) continue;
    const speaker = String(r.speaker ?? '').trim();
    let speakerId = String(r.speakerId ?? '').trim();
    // 老归档里「主人」这两个字没带 QQ 号（Coo 窗口对话早期就是这样）。
    // 主人是唯一的，有 ownerId 时直接认成他 —— 否则同一个人会被拆成「主人」和「主人(QQ)」两行。
    if (!speakerId && ownerId && speaker === '主人') speakerId = ownerId;
    const key = speakerId || speaker;
    if (!key) continue;
    const valence = clampUnit(r.valence);
    if (!valence) continue;
    const inten = Math.max(0, Math.min(1, Number(r.intensity) || 0));
    const cur = map.get(key) ?? {
      key, who: speaker, speakerId, count: 0, pos: 0, neg: 0, avg: 0, swing: 0,
      topLabel: '', lastAt: '', lastText: '', labels: new Map<string, number>(), names: new Set<string>(),
    };
    cur.count += 1;
    if (valence > 0) cur.pos += 1; else cur.neg += 1;
    cur.avg += valence;
    cur.swing += Math.abs(valence) * (0.4 + 0.6 * inten);
    if (speaker) cur.names.add(speaker);
    const label = String(r.label ?? '').trim();
    if (label) cur.labels.set(label, (cur.labels.get(label) ?? 0) + 1);
    if (r.at && r.at > cur.lastAt) cur.lastAt = r.at;
    if (r.text) cur.lastText = String(r.text).slice(0, 40);
    map.set(key, cur);
  }
  const rows: PersonEmotionRow[] = [];
  for (const v of map.values()) {
    // 展示名：主人优先认号；否则取「不是匿名/主人」的那个昵称，都没有才用原昵称
    const names = [...v.names];
    const real = names.find((n) => n && n !== '匿名' && n !== '主人');
    const who = ownerId && v.speakerId === ownerId ? '主人' : (real ?? names[0] ?? v.key);
    const top = [...v.labels.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
    rows.push({
      key: v.key,
      who,
      speakerId: v.speakerId,
      count: v.count,
      pos: v.pos,
      neg: v.neg,
      avg: Math.round((v.avg / Math.max(1, v.count)) * 100) / 100,
      swing: Math.round(v.swing * 100) / 100,
      topLabel: top,
      lastAt: v.lastAt,
      lastText: v.lastText,
    });
  }
  rows.sort((a, b) => b.swing - a.swing || b.count - a.count || a.who.localeCompare(b.who));
  const limit = Number(opts?.limit ?? 0);
  return limit > 0 ? rows.slice(0, limit) : rows;
}
