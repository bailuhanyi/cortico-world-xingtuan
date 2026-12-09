/**
 * sentiment.ts —— 情绪价（valence）词典打分（W11，2026-10-30）
 *
 * 为什么要它：`extract.ts` 一直写死 `valence: 0`，全库实测 354 条 **0 条非零**。
 * 于是三处依赖情绪价的机制全是死的：
 *   - `gua.ts` 初爻（valence >= 0 → 1）恒为阳，6 位卦实际只有 5 位在工作；
 *   - `search.ts` 的反刍抑制（负面且命中 ≥ 6 → ×0.6）永不触发；
 *   - `consolidate.ts` 的「情绪回归 ×0.98」每夜空转。
 *
 * 做法（零模型、零依赖、可单测）：
 *   1. 词典命中「明确情绪词」（多字词，避免「好/行/可以」这种到处都有的字）；
 *   2. 命中的词前面挨着「不/没/无/未」→ 极性翻转；前面 3 字内有**两个**否定词（「不是不开心」）→ 不翻；
 *   3. valence = (正 - 负) / max(1, 正 + 负)，夹在 -1..1，保留两位。
 *
 * 2026-10-30 深夜补（青实测报的「否定句、反问句容易判反」）：
 *   · **A不A（正反问）**：「喜不喜欢 / 累不累 / 喜欢不喜欢」里的「不」是「是否」，不是否定 —— 两边都不计；
 *   · **双重否定**：「不是不开心」= 正面（旧逻辑只看前一个字，判成负面）；
 *   · **反问**：「难道…吗 / 不是…吗」按**肯定**算（反问的语义是反着的）：「难道不开心吗」= 开心；
 *   · **否定不跨界**：「已经很不错了不错」里第二个「不错」不借第一个的「不」（会少算一次正面）。
 *   仍不做程度副词加权、不做句法分析 —— 那要模型。
 *
 * 不做什么：不做程度副词加权（「非常」「有点」）、不做句式分析 —— 那要模型；
 * 这里只需要一个**方向对、量级小**的符号，供初爻/抑制/回归用。
 */

/** 正面情绪词：只收多字、语义明确的口语词。 */
const POSITIVE = [
  '开心', '高兴', '喜欢', '舒服', '放心', '满意', '好玩', '可爱',
  '谢谢', '感谢', '厉害', '太棒', '太好了', '不错', '期待', '安心',
  '轻松', '温柔', '好吃', '好看', '幸福', '感动', '惊喜', '热闹',
  '顺利', '成功', '表扬', '夸我', '爱了', '爱你', '喜欢上', '爽',
];

/** 负面情绪词：收情绪，不收「不许/别/不要」这类规矩词（那是约束，不是情绪）。 */
const NEGATIVE = [
  '生气', '烦人', '不爽', '火大', '难受', '难过', '伤心', '失望',
  '讨厌', '恶心', '崩溃', '焦虑', '害怕', '担心', '无聊', '糟糕',
  '垃圾', '吵架', '挨骂', '压力', '熬夜', '睡不着', '委屈', '郁闷',
  '烦', '累', '困', '疼', '痛',
];

/** 否定前缀：命中的词前面挨着这些就翻转极性（不收「别」：「别烦我」不是正面）。 */
const NEGATORS = new Set(['不', '没', '无', '未']);

/**
 * 「被否定的偏好/意愿词」不算情绪（2026-11-02）。
 *
 * 为什么：主人 19:43 说「没事，我在想安装这么多插件会不会有你不喜欢的，你不喜欢我就给删了」，
 * 词典只看见两个「不 + 喜欢」→ pos=0 / neg=2 → valence -1.00，面板上是「喜欢 · 主人 · -1.0」。
 * 但那不是在表达负面情绪，是在**问、在迁就对方的偏好**（还是假设句）—— 词典看不见
 * 「会不会」，也分不清「我不喜欢下雨天」（偏好）和「我很难受」（情绪）。
 * 偏好本来就由 `extract.ts` 的 preference 分区负责，情绪台账不该再收一遍。
 *
 * 口径（故意很窄）：只有**整句一次正面命中都没有**、且**全部负面命中都来自这几个词的否定**时，
 * valence 记 0（中性 = 不记台账）。句子里只要还有一次真情绪（担心 / 烦 / 难受 / 开心…），
 * 原来的极性照旧 —— 所以「担心你不喜欢」仍是负面，「我不喜欢这样，很难受」也还是负面。
 *
 * 为什么不收「爱你 / 爱了」：「我不爱你了」是关系情绪，不能因为一个「不」就当中性。
 */
const PREFERENCE_WORDS = new Set(['喜欢', '喜欢上', '期待']);

/** 标点/空白：否定窗口碰到这里就断（「不行，今天开心」里的「不」不该管到「开心」）。 */
const BREAK = /[\s，。！？、；：,.!?;:「」『』（）()［］[]~～…—]/;

/** 反问标记：出现在情绪词前面、且句末带「吗/嘛/么」时，按**肯定**算（反问的语义是反着的）。 */
const RHETORICAL = /(难道|岂|难不成|莫非|不是)/;

/**
 * 否定词与情绪词之间允许隔着的「无实义字」：副词/代词/虚词。
 *
 * 为什么要这张表（v0.6.17，2026-10-30）：窗口原来硬性 3 个字，`没有那么喜欢` 里
 * 「没」离「喜欢」隔了 4 个字（有/那/么），数不到 → 判成 **+1**（喜欢），正好是
 * 青说的「你不喜欢的事被记成喜欢」。但窗口不能直接放大：中文聊天常常没有标点，
 * `我不饿今天开心` 里的「不」离「开心」只有 4 个字，放大会把不爽判成开心。
 *
 * 口径：往回走，**只允许**穿过这些字（以及否定词本身，用来数双否）；
 * 碰到任何其它字就停 —— 那是实词，说明已经换了一个分句。
 */
const NEG_TRANSPARENT = new Set([...'有那这么太很真是都也还再就才又并完全根本一点些什么怎地得了吧呢啊哦嘛']);

/** 情绪词前面最多回看几个字找否定词：够「不是没有那么喜欢」这种长说法。 */
const NEG_WINDOW = 6;

/**
 * 情绪词前面有几个否定词（遇标点/空白/**另一个情绪词**就停）。
 *
 * 为什么要数个数：2026-10-30 实测「不是不开心」被只看前一个字的旧逻辑判成负面 ——
 * 双否是「负×负=正」，数到 2 就该按正面算。奇偶决定翻不翻。
 *
 * 为什么碰到别的情绪词要停：「已经很不错了不错」的第二句里，「不」是**前一个「不错」**的，
 * 不属于第二个「不错」；一直往回数 3 个字就会把上一句的否定借过来（实测把 +1 算成 0）。
 */
function negationCount(text: string, at: number, owned: boolean[]): number {
  let n = 0;
  let i = at - 1;
  for (let k = 0; k < NEG_WINDOW && i >= 0; k += 1, i -= 1) {
    if (owned[i]) break;
    const c = text[i];
    if (BREAK.test(c)) break;
    if (NEGATORS.has(c)) { n += 1; continue; }
    // 只许穿过无实义字（有/那/么/太/很…）；实词说明已经换分句，停
    if (!NEG_TRANSPARENT.has(c)) break;
  }
  return n;
}

/**
 * 「A不A」（正反问）的区间：喜不喜欢 / 累不累 / 喜欢不喜欢 / 开不开心。
 *
 * 这里的「不」是「是否」，不是否定 —— 2026-10-30 青实测：主人说
 * 「看你喜不喜欢玩狼人杀，不喜欢就不玩」，被记成「喜欢 · 偏负面」，
 * 就是因为它把「喜不喜欢」当成了「不 + 喜欢」。区间里的命中一律不计（既不算正也不算负）。
 */
function abuSpans(text: string, word: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const n = word.length;
  const first = word[0];
  let i = text.indexOf(word);
  while (i >= 0) {
    // <词>不<词>：喜欢不喜欢 / 累不累
    if (text[i + n] === '不') {
      const after = text.slice(i + n + 1);
      if (after.startsWith(word)) spans.push([i, i + n + 1 + n]);
      else if (after.startsWith(first)) spans.push([i, i + n + 2]);
    }
    // <词首字>不<词>：喜不喜欢 / 开不开心
    if (i >= 2 && text[i - 1] === '不' && text[i - 2] === first) spans.push([i - 2, i + n]);
    i = text.indexOf(word, i + 1);
  }
  return spans;
}

/** 反问句（难道…吗）：方向拿不准，返回 true 表示这一次「不计」。 */
function rhetorical(text: string, at: number, word: string): boolean {
  const before = text.slice(Math.max(0, at - 8), at);
  if (!RHETORICAL.test(before)) return false;
  return /[吗嘛么]/.test(text.slice(at + word.length, at + word.length + 4));
}

/**
 * 一个命中该记正还是记负：'pos' / 'neg'。
 * @param flipped 词典里这个词本身是负面 → true
 * @param owned   哪些字属于某个情绪词（否定不跨越另一个情绪词）
 *
 * 反问句不是「不计」而是「反向」：「难道不开心吗」= 肯定开心、「不是放心吃吗」= 放心。
 * 所以反向标记算作**多一次否定**（奇偶 +1）。
 */
function verdictOf(text: string, at: number, word: string, flipped: boolean, owned: boolean[]): 'pos' | 'neg' {
  const inversions = rhetorical(text, at, word) ? 1 : 0;
  const odd = (negationCount(text, at, owned) + inversions) % 2 === 1;
  return flipped !== odd ? 'neg' : 'pos';
}

/**
 * 算情绪价：-1 ~ 1，两位小数。没有任何情绪词 → 0（中性，保持原口径）。
 *
 * 例：
 *   「今天特别开心」→ 1
 *   「不开心，别烦我」→ -1（开心被否定记负；烦记负）
 *   「今天下午三点开会」→ 0
 */
export function valenceOf(text: string): number {
  const h = sentimentHits(text);
  if (h.pos === 0 && h.neg === 0) return 0;
  // 整句只有「被否定的偏好」→ 那是一句偏好陈述，不是情绪（见 PREFERENCE_WORDS）
  if (h.pos === 0 && h.prefNeg === h.neg) return 0;
  const raw = (h.pos - h.neg) / Math.max(1, h.pos + h.neg);
  return Math.round(raw * 100) / 100;
}

/**
 * 情绪词命中明细（2026-10-30 从 valenceOf 里拆出来）。
 *
 * 为什么要拆：valence 只给一个方向，情绪流星要的是「哪种情绪、多重、几次」——
 * 同一个词典算一遍就够，两处各写一份词表迟早漂移（valence 说 -1、情绪却说没词）。
 * 否定前缀照旧翻转极性（「不累」记一次正面、「不累」不记负面）。
 */
export type SentimentHits = {
  /** 正面命中次数（含被否定翻转的负面词） */
  pos: number;
  /** 负面命中次数（含被否定翻转的正面词） */
  neg: number;
  /** `neg` 里有多少次来自 PREFERENCE_WORDS 的否定（偏好陈述，valence 会因此归 0） */
  prefNeg: number;
  /** 命中的正面词（去重、按第一次出现排序） */
  posWords: string[];
  /** 命中的负面词 */
  negWords: string[];
};

export function sentimentHits(text: string): SentimentHits {
  const s = String(text ?? '');
  const out: SentimentHits = { pos: 0, neg: 0, prefNeg: 0, posWords: [], negWords: [] };
  if (!s) return out;
  // 先标出「哪些字属于某个情绪词」：否定词不许跨过另一个情绪词去管别人
  const owned = new Array<boolean>(s.length).fill(false);
  for (const w of [...POSITIVE, ...NEGATIVE]) {
    let j = s.indexOf(w);
    while (j >= 0) {
      for (let k = j; k < j + w.length; k += 1) owned[k] = true;
      j = s.indexOf(w, j + 1);
    }
  }
  const count = (words: string[], flipped: boolean) => {
    for (const w of words) {
      const spans = abuSpans(s, w);
      const inSpan = (at: number) => spans.some(([a, b]) => at >= a && at < b);
      let i = s.indexOf(w);
      while (i >= 0) {
        if (!inSpan(i)) {
          const v = verdictOf(s, i, w, flipped, owned);
          if (v === 'pos') {
            out.pos += 1;
            if (!out.posWords.includes(w)) out.posWords.push(w);
          } else {
            out.neg += 1;
            if (PREFERENCE_WORDS.has(w)) out.prefNeg += 1;
            if (!out.negWords.includes(w)) out.negWords.push(w);
          }
        }
        i = s.indexOf(w, i + w.length);
      }
    }
  };
  count(POSITIVE, false);
  count(NEGATIVE, true);
  return out;
}
