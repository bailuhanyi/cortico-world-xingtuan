/**
 * squash.ts —— 「她还记得多少」的呈现层（A 批，2026-11-06）
 *
 * 为什么要有：`decay.ts` 只把时间衰减算成一个数，注入时在命中行尾加一句
 * 「（这条有点模糊：加软化词）」—— 内容永远是全文。于是「记忆会淡」对她来说
 * 只是一句备注，不是体验；对主人来说是不可见的（面板上有数字，她不看面板）。
 *
 * 这里让档位直接决定**她能看见多少字**：
 *   fresh → 整句（80 字，标点处收口）
 *   fuzzy → 半句（20 字 + …）
 *   trace → 只剩一个钩子（去壳后的开头，最多 12 字）
 * 跟 cortico-world-memory-weight 的「整句 → 标题 → 要义 → 墓地」一个思路，
 * 但阈值沿用我们自己的保真度（0.70 / 0.35，见 decay.ts），**不引它的 0.12/0.08/0.05**
 * —— 那是它 base=0.15 口径下的数，挪过来没有含义。
 *
 * 四条纪律：
 *   ① 只改**呈现**，不改库：`gist` 是可选缓存字段，没有就现算，算不出就截原话；
 *   ② 注入里不写档位标签。让她看见的是「字变少了」，不是「这条是 trace 档 0.31」
 *      —— 后者会被模型原样复述出来（memory-weight 的 prefix.js 头注释踩过这个坑）；
 *   ③ 任何一条都必须有字：算不出钩子就截前 8 字，宁可模糊也不要空行；
 *   ④ 钩子必须是**人话**。规则抽出来的东西一旦是乱码（见 hookOf 的注释），
 *      这一档就变成了噪音 —— 宁可变长，也不要"看起来像关键词"的碎片。
 *
 * 纯 ESM TypeScript、零依赖、零模型调用。
 */
import type { Entry } from './store.ts';
import type { LadderStage } from './ladder.ts';

/** 每档最多露多少字。fuzzy 那一档要短到「明显不完整」，才会让她自己去做 open。 */
export const LINE_MAX: Record<LadderStage, number> = { fresh: 80, fuzzy: 20, trace: 12 };

/** 钩子最多几个字。 */
const HOOK_MAX = 12;

/** 拆同名时最多加长到几个字（再加长就不是钩子、是标题了）。 */
const HOOK_LONG_MAX = 20;

/** 在标点处收口，别把句子切成半个词。找不到合适标点就直接硬截。 */
export function clipAt(text: unknown, max: number): string {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const head = t.slice(0, max);
  const cut = Math.max(head.lastIndexOf('，'), head.lastIndexOf('。'), head.lastIndexOf('；'),
    head.lastIndexOf('？'), head.lastIndexOf('！'), head.lastIndexOf('、'), head.lastIndexOf(' '));
  return `${cut > max * 0.5 ? head.slice(0, cut) : head}…`;
}

/**
 * 剥掉 [图片]/[引用]/链接这类外壳（与 topics.cleanTopicText 同一口径，但这里不必 export）。
 *
 * 括号要**反复剥**：真实归档里有 `[图片：[图片]]` 这种嵌套写法，一遍只能剥掉内层，
 * 外层会留下 `[blob log:a6…]` 这种壳子，然后被当成钩子（真库抽样踩到过）。
 */
function plainOf(text: unknown): string {
  let s = String(text ?? '').replace(/https?:\/\/\S+/g, ' ').replace(/「[^」]{0,60}」/g, ' ');
  let prev = '';
  while (s !== prev) {
    prev = s;
    // 不设长度上限：`[blob log:<一长串 base64>]` 比 64 字长得多，限长就会漏剥
    s = s.replace(/\[[^[\]]*\]/g, ' ');
  }
  // 归档里有被截断的壳子（`[blob log:…` 没有右括号），以及剥剩下的孤零零方括号
  s = s.replace(/\[[^[\]]*$/g, ' ').replace(/[[\]]/g, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

/** 开头要剥掉的残壳：`[...]` 被剥掉之后，`]` `）` `】` 这类右括号会留在句首。 */
const LEAD_JUNK = /^[\s，,、。:：;；~～\-—…·\]）)】」』》〉\\|]+/u;

/** 钩子里至少要有几个「字」（汉字 / 字母 / 数字），否则它就是一堆符号。 */
const MIN_WORD_CHARS = 2;

function wordCharsOf(s: string): number {
  return (String(s ?? '').match(/[\u4e00-\u9fa5A-Za-z0-9]/g) ?? []).length;
}

/**
 * 开头那类「说了等于没说」的话。
 *
 * 为什么是这几个而不是一张更大的表：真实库抽样里最高频的就是
 * 「我去，还有 X」「我觉得 X」「主人说 X」「他说 X」——剥掉它们，
 * 剩下的开头通常正好是那件事本身（「我去，还有大头照」→「大头照」）。
 */
const LEAD_FILLERS = [
  '我觉得', '我感觉', '我看', '我去', '啊这', '还有', '但是', '就是', '然后',
  '其实', '反正', '不过', '所以', '而且', '另外', '对了', '主人说', '他说',
  '她说', '跟我说', '我想说', '那', '这',
];

/** 句尾语气词：钩子里留着它们只会让「只剩一个词」变成「只剩一个叹词」。 */
const TAIL_TONE = /[吗呢吧啊呀哦哈嘛啦咯诶噢嘿~～。！？，、；：\s]+$/u;

/** 把括号补齐：`好开心（？` 这种少一个右括号的，看着像被截坏了。 */
function balanceBrackets(s: string): string {
  const pairs: Array<[string, string]> = [['（', '）'], ['(', ')'], ['【', '】'], ['「', '」']];
  let out = s;
  for (const [l, r] of pairs) {
    const nl = out.split(l).length - 1;
    const nr = out.split(r).length - 1;
    if (nl > nr) out += r.repeat(nl - nr);
    else if (nr > nl) out = r.repeat(nr - nl) + out;
  }
  // 补完可能出现空括号（「说的写了不影响一样 （」→「…（）」），那比缺括号更难看：
  // 括号里一个字都没有，就整对删掉（她看到的是「说的写了不影响一样」，正好）。
  return out.replace(/[（(]\s*[）)]/g, '').replace(/[【]\s*[】]/g, '').trim();
}

/** 句尾的残壳（被截断的右括号、竖线、省略号之类），截断之后才出现，得单独再剥一次。 */
const TAIL_JUNK = /[\])）】」』》〉\\|…·，。、；：\s]+$/u;

/**
 * 钩子的「源串」：剥掉外壳、@号、引用前缀、开头填充词之后的那一截正文。
 *
 * 抽出来单独一个函数，是因为「钩子撞车时要往后多取几个字」必须从**同一截**接着取
 * （见 `longerHookOf`）——如果各走各的清洗，加长之后的钩子会跟原来对不上。
 */
export function hookSourceOf(text: unknown): string {
  let s = plainOf(text)
    .replace(/@\d{5,}/g, ' ')
    .replace(/#-?\d{5,}/g, ' ')
    .replace(/^\s*引用[^：:]{0,24}[：:]/, ' ')
    .trim();
  // 剥两层填充词：「我去，还有大头照」→「大头照」
  for (let round = 0; round < 2; round += 1) {
    s = s.replace(LEAD_JUNK, '');
    const hit = LEAD_FILLERS.find((f) => s.startsWith(f));
    if (!hit) break;
    s = s.slice(hit.length);
  }
  return s.replace(LEAD_JUNK, '').replace(TAIL_TONE, '').trim();
}

/** 把源串截成 `len` 字，并过一遍「像不像话」的检查；不合格返回空串。 */
function cutHook(s: string, len: number): string {
  if (!s) return '';
  // 纯数字 / 纯符号 / 纯平台号：不是「事」，别拿它当钩子
  if (/^[\d\s\p{P}\p{S}]+$/u.test(s)) return '';
  const out = balanceBrackets(clipAt(s, len).replace(/…$/, '').replace(LEAD_JUNK, '').replace(TAIL_JUNK, '').trim());
  // 截完还得是「话」：`] ] ] ] ] ]` 这种残壳、`blob log:a6` 这种日志 id、链接残片都不许当钩子
  if (out.length < 2 || wordCharsOf(out) < MIN_WORD_CHARS) return '';
  if (/[:：\/\\]/.test(out)) return '';
  return out;
}

/**
 * 规则抽钩子：把原话剥掉外壳，取开头那一截。
 *
 * **为什么不是 n-gram 关键词**（v1 写的是这个，被真库打回来了）：
 * 抽样 25 条，「4 字窗口」抽出来的是「插件ww·件wws」「得假装自·己在认真」
 * 「七八趟领·八趟领导」——中文没有分词，n-gram 会跨词切，拼起来是乱码；
 * 而 `@1972456860` 这类平台号还会被当成名词。**规则抽出来的东西必须是人话，
 * 否则不如不抽。** 所以这里改成「去壳 + 取头部」，代价是钩子偏长、不够"关键词"，
 * 但每一条都能看懂 —— 这一档要的是「认得出是哪件事」，不是「标签好看」。
 *
 * 真想要短关键词，正确做法是她自己写（`gist` 字段），不是让正则去猜。
 */
export function hookOf(text: unknown): string {
  return cutHook(hookSourceOf(text), HOOK_MAX);
}

/**
 * 加长版钩子：至少 `minLen` 字，专门用来**拆同名**。
 *
 * 为什么需要：库里同一句开头被记过很多次（真库实测「你现在在干」×4），
 * 钩子一样的话，`trace` 档那几行就长得一模一样，她只能靠时间和出处分辨 ——
 * 等于「只剩一个词」这一档白做了。加长两个字的成本远低于重做一套分词。
 *
 * 上限 `HOOK_LONG_MAX` 是刻意的：再加长就不叫「钩子」了，那是标题。
 */
export function longerHookOf(text: unknown, minLen: number): string {
  const want = Math.max(HOOK_MAX, Math.min(HOOK_LONG_MAX, Math.round(Number(minLen) || HOOK_MAX)));
  return cutHook(hookSourceOf(text), want);
}

/**
 * 这条字符串能不能当钩子用：至少两个字、不是纯符号。
 *
 * 回填脚本也用它判「库里这条 gist 已经作废了」（历史回填混进过 `] ] ] ] ] ]`）。
 */
export function isUsableGist(s: unknown): boolean {
  const t = String(s ?? '').trim();
  return t.length >= 2 && wordCharsOf(t) >= MIN_WORD_CHARS;
}

/**
 * 一条记忆的钩子：先看她自己写没写 `gist`，再规则抽，最后退回原话前 8 字。
 *
 * 顺序是刻意的：她自己填的 > 规则抽的 > 硬截。硬截一定会「通顺」，但可能截到
 * 「主人说他」这种没信息量的开头 —— 所以它排最后，只在规则彻底抽不出时兜底。
 */
export function gistOf(entry: Entry): string {
  const own = String((entry as Entry & { gist?: string }).gist ?? '').trim();
  // 自己写的也过一遍「像不像话」：历史回填里混进过 `] ] ] ] ] ]` 这种壳子
  if (own && isUsableGist(own)) return own.length > HOOK_MAX ? own.slice(0, HOOK_MAX) : own;
  const hook = hookOf(entry.text);
  if (hook) return hook;
  // 兜底只留「人话」：剥掉 @号 / 平台 id 之后还剩字才用。
  // 一条纯 `@1972456860` 的记忆，给她的钩子是「@1972456」毫无意义 —— 不如让她知道「记不清了」。
  const rest = clipAt(plainOf(entry.text).replace(/@\d{5,}/g, ' ').replace(/#-?\d{5,}/g, ' ').trim(), 8)
    .replace(/…$/, '').replace(LEAD_JUNK, '').trim();
  return wordCharsOf(rest) >= MIN_WORD_CHARS ? rest : '';
}

/**
 * 这一条现在该给她看多少。
 *
 * @param entry 条目（只读）
 * @param stage 档位（`ladderOf().stage`）
 * @returns 不含前缀破折号的正文片段；永远不会是空串（除非这条本来就没字）
 */
export function renderBody(entry: Entry, stage: LadderStage): string {
  const text = String(entry.text ?? '').trim();
  if (!text) return '';
  if (stage === 'fresh') return clipAt(text, LINE_MAX.fresh);
  if (stage === 'fuzzy') return clipAt(text, LINE_MAX.fuzzy);
  const hook = gistOf(entry);
  // 真的一点人话都剩不下（纯 @号 / 纯符号）：不要留空行，也不要把 id 当记忆念给她，
  // 直接说「只记得有这么件事」—— 这句话本身就是她该有的状态。
  if (!hook) return '（只记得有这么件事）';
  // 钩子本身不再补省略号：钩子 + … 会变成「狼人杀·出局…」，看着像个 id
  return hook;
}

/** 档位统计（给常驻块的开头那句用：她还剩几条是清楚的）。 */
export type SquashStats = { fresh: number; fuzzy: number; trace: number; total: number };

export function squashStatsOf(stages: LadderStage[]): SquashStats {
  const out: SquashStats = { fresh: 0, fuzzy: 0, trace: 0, total: stages.length };
  for (const s of stages) out[s] += 1;
  return out;
}
