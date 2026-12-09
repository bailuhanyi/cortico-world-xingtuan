/**
 * 从 Coo 记忆 md 里抽命题（proposition extraction）。
 *
 * 输入：Coo 归档的对话 md（如 `memory/2026-10-27/私聊.md`），典型内容：
 *
 *   # 私聊 · 示例昵称(100000001) · 10-27
 *   ## 规矩（他明确说过，照办）
 *   - **ai味**：不许「我认」这种模板腔…（提炼稿，不抽）
 *   ## 小事
 *   - 12:40:27 **示例昵称**：：#-983419053 你可以正常看见和标注了吗（原始流水，抽）
 *
 * 只抽「原始流水」行（`- HH:MM:SS **昵称**：正文`）；小节标题（##）与提炼稿
 * （不以时间开头）一律跳过。正文里的 `#<消息id>` 前缀是 qqbot 写的标记，
 * 进长期记忆前要去掉（与 world.ts 记忆归档口径一致；id 不参与命题内容）。
 *
 * 纯 ESM TypeScript、零依赖，Node 24 类型剥离直接可跑；不用 enum / namespace /
 * 装饰器（Node 剥离不了这类语法）。
 */

import { baseWeight, contentKeyOf } from './store.ts';
import { valenceOf } from './sentiment.ts';

/** 一条原始流水：时间（HH:MM:SS）、说话人、正文（已去掉 `#<消息id>` 前缀）、在文件里的行号（1 起）。 */
export type RawLine = {
  time: string;
  speaker: string;
  speakerId?: string;
  text: string;
  line: number;
  /** qqbot 的消息 id（2026-10-30 起保留）：行号会漂，消息 id 不会 —— 证据链靠它才稳。 */
  msgId?: string;
};

/**
 * 流水行正则：`[-*+]? HH:MM:SS **昵称**(QQ:123)?：正文`。
 * 列表符号可有可无（与 world.ts 的解析口径一致）；昵称 1–24 字；冒号中英都认。
 * 注意真实格式里说话人冒号后还跟着第二个冒号才是消息 id（`**昵称**：：#1700405392 内容`），
 * 所以 `#<id>` 前缀要连同前面的冒号一起剥（见 parseFlowLines）。
 * `(QQ:<号>)` 是 2026-10-28 之后归档才写的后缀（群聊里昵称认不出人，只有号能证明是主人）；
 * 老归档没有这个后缀，说话人身份退回按会话地址推断。
 * 不匹配：小节标题（##）、提炼稿（`- **ai味**：…` 无时间）、
 * 手写笔记（`- 11:31 他问我…` 只有分没有秒、也没有 `**昵称**：`）。
 */
const FLOW_RE = /^(?:[-*+]\s*)?(\d{2}:\d{2}:\d{2})\s+\*\*([^*]{1,24})\*\*(?:\(QQ:(\d{5,})\))?[：:]\s*(.*)$/;
/** 她自己.md 手写笔记行：`- 16:44 看了死亡蠕虫那期…`（无秒数也无 `**昵称**：`），仅在 `chat === '她自己'` 时启用。 */
const SELF_NOTE_RE = /^(?:[-*+]\s*)?(\d{2}:\d{2})(?::(\d{2}))?\s+(.+)$/;

/** 说话人冒号后的 `：#<消息id> `（或 `：#-<id> `）前缀：qqbot 标记，进长期记忆前去掉。 */
const MSGID_RE = /^[：:]*\s*#-?\d+\s*/;

/**
 * 剥掉消息里的占位/功能方括号块（图片、表情、blob 日志、reply、合并转发等）。
 * 用「反复剥最内层」处理 `[图片：[图片]]` 这种嵌套写法：先剥内层，再剥外层，
 * 直到没有可剥的块为止。
 */
function stripMarkers(s: string): string {
  let prev = '';
  let cur = String(s);
  while (cur !== prev) {
    prev = cur;
    cur = cur.replace(/\[[^[\]\n]*\]/g, '');
  }
  return cur;
}

/** 纯语气/叹词（含 6、常见标点、省略号）：整句都是这些 → 不是命题。 */
const TONE_RE = /^[哈嗯哦啊哎草6？！。，…~～\s]+$/;

/** 纯标点/符号兜底（剥掉表情标记后剩下的还只有符号）。 */
const PUNCT_RE = /^[\p{P}\p{S}\s]+$/u;

/** 日期模式：2026-10-27 / 2026年10月27日 / 10-27 / 10月27。 */
const DATE_RE = /(?:\d{4}[-/年]\d{1,2}(?:[-/月]\d{1,2}日?)?|\d{1,2}[-/月]\d{1,2}日?)/;

/** 省略号（专名被截断的痕迹，如「米哈…」）。 */
const ELLIPSIS_RE = /…|\.{3,}/;

/**
 * 谓词表：出现任一 → 有事实信号。多字词放前面（避免被单字先截走）。
 * 2026-10-28 补了一批「规矩/命令」词：主人说「每天群聊语音回复限制三条」「以后生态箱都由你管」
 * 这类没有是/有/在 的短句，原来整句被判成没有事实信号丢掉 —— 而这些恰恰是她该记住的规矩。
 */
const PREDICATE_RE = /(?:已经|正在|上次|明天|昨天|限制|禁止|不许|不准|只能|必须|一律|不超过|提醒|取消|管理|以后|每天|出门|回家|是|有|在|叫|开|换|加|删|给|带|做|买|卖|去|来|能|会|要|别|吃|喝|煮|添|盛|炒|炖|睡|醒)/;

/** 评价尾巴标记：从第一个命中处截断（标记本身也算尾巴），前面的才是事实本体。 */
const EVAL_MARKERS = ['应该', '最好', '建议', '我觉得', '这说明', '总的来说'];

/** 长句原子化的上限：避免把一整段叙述再次写入 BM25 主索引。 */
const ATOMIC_MAX_CHARS = 80;
const ATOMIC_MAX_PARTS = 3;
const ATOMIC_LIST_MAX_PARTS = 6;
const ATOMIC_NUMBER_PREFIX_RE = /^(?:[①②③④⑤⑥⑦⑧⑨⑩]|\d{1,2}[.、)）])\s*/;
const ATOMIC_LIST_MARKER_RE = /[①②③④⑤⑥⑦⑧⑨⑩]|(?:^|[\s，,。；;：:])\d{1,2}(?:\.(?!\d)|[、)）])/g;

/** 只保留能独立表达事实、决定、偏好、承诺或状态的连接分句。 */
const ATOMIC_CONNECTOR_RE = /\s*(?:并且|而且|但是|不过|同时|然后|后来|现在|所以|因此|另外|此外|以及|还有|只是|如果|因为|并非|并|且)\s*/g;
const ATOMIC_LEADING_FILLER_RE = /^(?:(?:嗯+|呃+|啊+|哦+|哎+|哈哈+|呵呵+|其实|然后|就是说|那个|这个嘛)\s*[,，、:：；;\-—]*)+/;
const ATOMIC_STAGE_RE = /(?:\([^()\n]{0,16}(?:笑|叹气|点头|摇头|沉默|挥手|耸肩|动作|鼓掌|眨眼)[^()\n]{0,16}\)|（[^（）\n]{0,16}(?:笑|叹气|点头|摇头|沉默|挥手|耸肩|动作|鼓掌|眨眼)[^（）\n]{0,16}）|\*[^*\n]{0,16}(?:笑|叹气|点头|摇头|沉默|挥手|耸肩|动作|鼓掌|眨眼)[^*\n]{0,16}\*)/g;
const ATOMIC_CORE_SIGNAL_RE = /(?:我|我们|你|他|她|它|这|那|已经|正在|会|能|可以|不能|不会|没有|有|是|要|想|希望|喜欢|讨厌|偏好|决定|保证|答应|承诺|计划|准备|需要|记得|认为|觉得|担心|开心|难过|以后|每天|每次|总是|必须|愿意|部署|迁到|迁移|恢复|保存在|记录|吃|喝|煮|添|盛|睡|醒|出门|回家)/;
const ATOMIC_ACTION_SIGNAL_RE = /(?:部署|迁到|迁移|恢复|保存在|记录)/;

function cleanAtomicClause(value: string): string {
  let text = stripMarkers(String(value ?? ''))
    .replace(ATOMIC_STAGE_RE, '')
    .replace(/[\*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  text = text.replace(ATOMIC_LEADING_FILLER_RE, '').trim();
  text = text.replace(/^[，,、；;：:—\-\s]+|[，,、；;：:—\-\s]+$/g, '').trim();
  // 末尾语气词不承载事实时去掉；保留问号前的主体内容。
  text = text.replace(/(?:啊|呀|啦|嘛|吧|呢)\s*[！？!?]*$/u, '').trim();
  return text;
}

function splitAtomicClauses(text: string): string[] {
  const sentenceParts = String(text ?? '')
    .replace(/([①②③④⑤⑥⑦⑧⑨⑩])/g, '。$1')
    .replace(/(^|[\s，,。；;：:])(\d{1,2}(?:\.(?!\d)|[、)）]))/g, '$1。$2')
    .replace(/[。！？!?；;\n]+/g, '。')
    .split('。');
  const out: string[] = [];
  for (const sentence of sentenceParts) {
    const value = sentence.trim();
    if (!value) continue;
    const pieces = value.split(ATOMIC_CONNECTOR_RE);
    for (const piece of pieces) {
      const cleaned = cleanAtomicClause(piece);
      if (!cleaned) continue;
      // 避免把「后来又添了半碗」之类短续写切碎到 <8 字而丢掉；可合并进上一条时优先并回
      if (cleaned.length < 8 && !ATOMIC_NUMBER_PREFIX_RE.test(cleaned) && out.length && (out[out.length - 1].length + cleaned.length + 1) <= ATOMIC_MAX_CHARS) {
        out[out.length - 1] = `${out[out.length - 1]}，${cleaned}`;
        continue;
      }
      out.push(cleaned);
    }
  }
  return out;
}

function atomicCandidate(text: string, isSelf: boolean): boolean {
  const value = cleanAtomicClause(text);
  if (ATOMIC_NUMBER_PREFIX_RE.test(value)) {
    const body = value.replace(ATOMIC_NUMBER_PREFIX_RE, '').trim();
    return body.length >= 6 && !TONE_RE.test(body) && !PUNCT_RE.test(body)
      && Boolean(body.replace(/@\d{5,}/g, '').replace(/[\s\p{P}\p{S}]/gu, ''));
  }
  if (value.length < 6 || TONE_RE.test(value) || PUNCT_RE.test(value)) return false;
  if (!value.replace(/@\d{5,}/g, '').replace(/[\s\p{P}\p{S}]/gu, '')) return false;
  return isFactSentence(value) || (isSelf && ATOMIC_CORE_SIGNAL_RE.test(value)) || ATOMIC_ACTION_SIGNAL_RE.test(value);
}

function atomicScore(text: string, index: number): number {
  let score = Math.min(text.length, 40);
  if (/\d/.test(text)) score += 8;
  if (ATOMIC_CORE_SIGNAL_RE.test(text)) score += 5;
  if (RE_PREF.test(text) || RE_HABIT.test(text)) score += 20;
  if (/(决定|保证|答应|承诺|计划|准备|需要|担心|希望|喜欢|讨厌|偏好|部署|恢复|保存在)/.test(text)) score += 25;
  if (/(迁到|迁移)/.test(text)) score += 45;
  return score * 1000 - index;
}

/**
 * 将长流水句确定性地压成最多三条原子命题，显式编号清单最多六条。
 * 不调用模型、不改变归档原文；返回值只供 entries.jsonl 索引使用。
 */
export function extractAtomicFacts(text: string, isSelf = false): string[] {
  const source = cleanAtomicClause(text);
  if (!source) return [];
  const maxParts = (source.match(ATOMIC_LIST_MARKER_RE)?.length ?? 0) >= 2 ? ATOMIC_LIST_MAX_PARTS : ATOMIC_MAX_PARTS;
  const candidates = splitAtomicClauses(source)
    .filter((part) => atomicCandidate(part, isSelf))
    .map((part) => part.slice(0, ATOMIC_MAX_CHARS).trim())
    .filter((part) => part.length >= 6);
  const unique = [...new Set(candidates)];
  if (unique.length) {
    return unique
      .map((part, index) => ({ part, index, score: atomicScore(part, index) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, maxParts)
      .sort((a, b) => a.index - b.index)
      .map(({ part }) => part);
  }
  if (ATOMIC_NUMBER_PREFIX_RE.test(source) || maxParts === ATOMIC_LIST_MAX_PARTS) return [];
  // 有事实信号但没有可拆分标点时，保留一个短摘要；纯寒暄仍按旧规则过滤。
  if ((isSelf || isFactSentence(source)) && !TONE_RE.test(source)) {
    const summary = source.slice(0, ATOMIC_MAX_CHARS).trim();
    return summary.length >= 6 ? [summary] : [];
  }
  return [];
}

/** 关系/互动：@、权限规矩、找/回/问/跟/叫/帮/给 + 我/你。 */
const RE_RELATION = /(@|艾特|权限|规矩|找我|回我|问我|跟我|叫我|找你|问你|帮我|给我)/;

/** 习惯规律：频率词、条件句。 */
const RE_HABIT = /(每次|总是|经常|平时|一直|习惯|从来|以后|如果|一.{0,3}就)/;

/** 喜好：喜欢/讨厌/爱/想/希望/愿意/偏好/觉得。 */
const RE_PREF = /(喜欢|讨厌|爱|想|希望|愿意|偏好|觉得)/;

/**
 * 游戏（2026-11-01，青要的「游戏分区」）：
 * 狼人杀 / 剧本杀 / 斗地主这些桌游牌局，以及从星邮、B 站视频学来的玩法术语。
 *
 * 为什么放在最前面判：这些句子几乎同时命中 preference（「喜欢玩狼人杀」）、
 * habit（「每次约狼人杀」）、relation（「你狼人杀开始了叫我」）——
 * 按老的先后顺序会被拆进四个区，游戏区永远是空的。游戏是「话题」，比说话方式优先。
 * 另外补了几个只有牌局里才说的词（出局/队友/悍跳/查杀/几局/局数），
 * 否则「你怎么出局前还点一句」「想打几局打几局」这种会漏。
 */
const RE_GAME = /(狼人杀|剧本杀|斗地主|三国杀|桌游|跑团|麻将|扑克|打牌|牌局|开黑|组局|凑局|游戏攻略|游戏视频|打游戏|玩游戏|游戏规则|游戏区|游戏主播|UNO|大富翁|飞行棋|五子棋|象棋|围棋|天黑请闭眼|预言家|女巫|猎人|守卫|丘比特|白狼王|悍跳|对跳|查杀|金水|警长|刀人|出局|队友|打满.{0,2}局|[一二三四五六七八九十几]{1,2}局|打几局|报一局)/i;

/** 这条正文是不是「游戏」话题（抽取和迁移共用同一把尺子）。 */
export function isGameText(text: string): boolean {
  return RE_GAME.test(String(text ?? ''));
}


/** 关于「你」（对话里指助手）的能力/状态/身份。 */
const RE_SELF = /你[^，。！？\n]{0,8}(能|会|可以|在|有|是|没有|不能|不会|不在)/;

/** 当下琐碎：疑问尾或「现在/正在」等即时状态，无长期价值。 */
const RE_FLASH = /(吗|呢|嘛|吧|么|？|\?)$|(现在|正在|好了没|在干嘛)/;

/** 具体事件：时点词或完成体「了」。 */
const RE_EPISODE = /(昨天|今天|明天|上次|刚才|以前|之前|那天|晚上|早上|中午|下午|半夜|凌晨|月|号|了)/;

/**
 * 输入：整份 md 文本。输出：原始流水行数组（按文件顺序）。
 * 只认 `- HH:MM:SS **昵称**：正文` 的行（列表符号可有可无）；## 小节标题、
 * 提炼稿（不以时间开头）全部跳过。正文去掉 `#<消息id>` 前缀后 trim。
 * opts.date / opts.chat 目前不参与解析，仅为与 extractEntries 对齐签名（预留）。
 */
export function parseFlowLines(content: string, opts: { date: string; chat: string; selfName?: string }): RawLine[] {
  const out: RawLine[] = [];
  const lines = String(content ?? '').split(/\r?\n/);
  const allowSelfNote = String(opts?.chat ?? '').trim() === '她自己';
  const fallbackSpeaker = String(opts?.selfName ?? '').trim() || '她自己';
  for (let i = 0; i < lines.length; i++) {
    const m = FLOW_RE.exec(lines[i]);
    if (m) {
      const time = m[1];
      const speaker = m[2];
      const speakerId = m[3] || '';
      const raw = m[4];
      // 2026-10-30：`#<消息id>` 从「丢掉」改成「记下来」——
      // 行号会随插行/重写漂移（我们为此修过两次），消息 id 是稳定的证据锚点。
      const msgId = /^-?\d+$/.test((MSGID_RE.exec(raw)?.[0] ?? '').replace(/[^\d-]/g, ''))
        ? (MSGID_RE.exec(raw)?.[0] ?? '').replace(/[^\d-]/g, '')
        : '';
      const text = raw.replace(MSGID_RE, '').trim(); // 去 `：#<消息id>`（qqbot 标记）
      out.push({ time, speaker, speakerId, text, line: i + 1, ...(msgId ? { msgId } : {}) });
      continue;
    }
    if (allowSelfNote) {
      const note = SELF_NOTE_RE.exec(lines[i]);
      const raw = note?.[3]?.trim() ?? '';
      if (note && raw && !raw.startsWith('**')) {
        const time = `${note[1]}:${note[2] || '00'}`;
        const text = raw.replace(MSGID_RE, '').trim();
        if (text) out.push({ time, speaker: fallbackSpeaker, speakerId: '', text, line: i + 1 });
      }
    }
  }
  return out;
}

/**
 * 输入：单条正文（流水行去掉 `#<消息id>` 后的部分）。
 * 输出：是否值得当命题入库。
 * 为什么这样算：
 *  1) 长度 < 6 没有信息量，直接丢（长度按剥掉表情/图片标记后的核心文本算）；
 *  2) 剥掉 [表情]/[图片]/[blob log] 等占位块（含嵌套如 `[图片：[图片]]`）后，
 *     剩下若是纯语气（哈/嗯/6/标点）或纯符号 → 丢；
 *  3) 剩下的要命中至少一条「事实信号」才算命题：
 *     含数字 / 含日期模式 / 含省略号（专名截断）/ 命中谓词表
 *     （是/有/在/叫/开/换/加/删/给/带/做/买/卖/去/来/能/会/要/别/已经/正在/上次/明天/昨天）。
 *     数字等检查都看剥掉占位块之后的核心，否则 blob log 的文件名会被误当「含数字」。
 */
export function isFactSentence(text: string): boolean {
  const s = String(text ?? '');
  const core = stripMarkers(s).trim();
  if (core.length < 6) return false; // 按 UTF-16 字符数
  if (!core) return false; // 纯表情/纯图片标记
  if (TONE_RE.test(core)) return false; // 纯语气句
  if (PUNCT_RE.test(core)) return false; // 纯标点
  // 纯 @ 点名（`@100000003`）没有内容：不算记忆；而且它在合并判定里会把
  // 后面那句真话判成「重复」吞掉（例如 `@100000003 看看图片`）。
  if (!core.replace(/@\d{5,}/g, '').replace(/[\s\p{P}\p{S}]/gu, '')) return false;
  if (/\d/.test(core)) return true; // 含数字
  if (DATE_RE.test(core)) return true; // 日期模式
  if (ELLIPSIS_RE.test(core)) return true; // 含「…」（专名截断）
  if (PREDICATE_RE.test(core)) return true; // 命中谓词表
  return false;
}

/**
 * 输入：命题正文。输出：去掉评价尾巴后的正文。
 * 为什么这样算：评价尾巴（「应该…」「我觉得…」「这说明…」）是主观话，不该当事实存。
 * 两条规则：
 *  1) 整条以评价标记开头 → 整条都是评价，返回空串（「我觉得今天不用上早八」→ ''）；
 *  2) 标记出现在中间/结尾 → 从标记处截断（「你应该多学学」→「你应该」；「明天记得带伞，我觉得」→「明天记得带伞」）。
 */
export function stripEvaluation(text: string): string {
  const s = String(text ?? '');
  for (const m of EVAL_MARKERS) {
    if (s.startsWith(m)) return '';
  }
  let cut = -1;
  for (const m of EVAL_MARKERS) {
    const i = s.indexOf(m);
    if (i !== -1 && (cut === -1 || i < cut)) cut = i;
  }
  return cut === -1 ? s : s.slice(0, cut).replace(/[，。、；：！？,;:!?\s]+$/, '').trim();
}

/**
 * 输入：命题正文（已去评价尾巴）。输出：region 标签。
 * 规则（自上而下，先命中先得；写死的启发式，注释里就是判定依据）：
 *  game        游戏：狼人杀/剧本杀/斗地主/桌游/牌局…（0.8.8 新增，排最前，理由见 RE_GAME）
 *  relation    关系/互动：@/艾特/权限/规矩，找/回/问/跟/叫/帮/给 + 我/你
 *  habit       习惯规律：每次/总是/经常/平时/一直/习惯/从来/以后/如果/一…就
 *  preference  喜好：喜欢/讨厌/爱/想/希望/愿意/偏好/觉得
 *  flash       当下琐碎：疑问尾（吗/呢/嘛/吧/么/？）或 现在/正在/好了没——即时信息。
 *              排在 self 之前：带疑问尾的「你现在…？」问的是当下状态，不是自我描述
 *              （否则「你现在表情包OK了吗」会被 RE_SELF 的「在」误抓成 self）。
 *  self        关于「你」（对话里指助手）的能力/状态/身份：你 + 能/会/可以/在/有/是/没有/不能/不会/不在
 *  episode     具体事件：时点词（昨天/今天/刚才/…月…日/…号/晚上…）或完成体「了」
 *  fact        兜底：客观陈述/知识/信息
 */
export function guessRegion(text: string): string {
  const s = String(text ?? '');
  if (isGameText(s)) return 'game';
  if (RE_RELATION.test(s)) return 'relation';
  if (RE_HABIT.test(s)) return 'habit';
  if (RE_PREF.test(s)) return 'preference';
  if (RE_FLASH.test(s)) return 'flash';
  if (RE_SELF.test(s)) return 'self';
  if (RE_EPISODE.test(s)) return 'episode';
  return 'fact';
}

/** 命题条目：字段含义见注释；id 稳定（日期+会话+行号），同一天同一文件重跑结果一致。 */
interface MemoryEntry {
  id: string;
  text: string;
  t: string;
  region: string;
  tags: string[];
  src: { file: string; line: number; speaker: string; chat: string; speakerId?: string; msgId?: string };
  level: number; // 记忆层级：1 = 普通流水事实
  weight: number; // 初始权重：主人 4.0 / 其他人 1.5（见 store.baseWeight）
  valence: number; // 情绪价 -1..1，默认 0（中性，可后续由情感分析覆盖）
  hits: number; // 命中次数：新条目 0
  lastHitAt: string; // 最近命中时间：从未命中为空串
  invalid: boolean; // 恒 false（能进数组就是有效命题；无效行在入组前已被过滤）
  vec: number[]; // 向量占位：本项目无嵌入能力，空数组
  ownerId?: string; // 记忆归属人（主人 QQ），不是「说话人」
  /** 时间置信度 0–1（2026-10-30）：说出「上周/前几天/最近」这类模糊时间的降到 0.5。 */
  tConf?: number;
}

/**
 * 会话名 → 地址，以及它是不是私聊。
 * 归档文件名形如 `私聊（100000001）`、`示例群（200000001）`、`群200000001（200000001）`；
 * 事件里也可能给 `private:123` / `group:123`。返回的数字串就是这一侧的 QQ 号/群号。
 * 为什么需要：归档行里只有昵称（私聊里是「匿名」），没有 QQ 号，主人身份只能从
 * 会话地址推断 —— 私聊的另一侧就是来访者本人。
 */
export function chatAddrOf(chat: string): { digits: string; isPrivate: boolean } {
  const s = String(chat ?? '');
  const m = /[（(](\d{5,})[）)]\s*$/.exec(s) || /^(?:private|group):(\d{5,})$/.exec(s);
  return {
    digits: m ? m[1] : '',
    isPrivate: /^私聊/.test(s) || /^private:/.test(s),
  };
}

/** 会话名 → id 用的 slug：保留字母/数字/下划线/连字符（含中文），其余换下划线，截 24 字。 */
function slugify(s: string): string {
  const slug = s
    .replace(/[^\p{L}\p{N}_-]+/gu, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  return slug || 'chat';
}

/**
 * 写入时时间归一化（v4 §2.2，2026-10-30）。
 *
 * 为什么：归档正文里满是「今天/昨天/后天」，`t` 字段是对的，但正文三个月后读会自相矛盾 ——
 * 她照着念就成了「昨天我去看了海」（其实是三个月前）。
 *
 * 只把**相对日**换成「M月D日」；「上周/前几天/最近」这类模糊说法不动（已有 tConf 降置信度）。
 * 长词优先（「昨天晚上」先于「昨天」），跨月/跨年交给 Date 进位。
 */
export function normalizeTimeWords(text: string, date: string): string {
  const s = String(text ?? '');
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(date ?? '').trim());
  if (!m) return s;
  const base = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(base.getTime())) return s;
  const day = (offset: number): string => {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset);
    return `${d.getMonth() + 1}月${d.getDate()}日`;
  };
  const table: [string, string][] = [
    ['大前天', day(-3)], ['大后天', day(3)],
    ['前天晚上', `${day(-2)}晚上`], ['前天下午', `${day(-2)}下午`], ['前天早上', `${day(-2)}早上`],
    ['昨天早上', `${day(-1)}早上`], ['昨天上午', `${day(-1)}上午`], ['昨天下午', `${day(-1)}下午`],
    ['昨天中午', `${day(-1)}中午`], ['昨天晚上', `${day(-1)}晚上`],
    ['今天早上', `${day(0)}早上`], ['今天上午', `${day(0)}上午`], ['今天下午', `${day(0)}下午`],
    ['今天中午', `${day(0)}中午`], ['今天晚上', `${day(0)}晚上`],
    ['明天早上', `${day(1)}早上`], ['明天上午', `${day(1)}上午`], ['明天下午', `${day(1)}下午`],
    ['明天晚上', `${day(1)}晚上`],
    ['今晚', `${day(0)}晚上`], ['昨晚', `${day(-1)}晚上`], ['今早', `${day(0)}早上`],
    ['今晨', `${day(0)}早上`], ['昨夜', `${day(-1)}夜里`], ['明晚', `${day(1)}晚上`],
    ['前天', day(-2)], ['昨天', day(-1)], ['今天', day(0)], ['明天', day(1)], ['后天', day(2)],
  ];
  let out = s;
  for (const [w, r] of [...table].sort((a, b) => b[0].length - a[0].length)) {
    if (w === '今天') {
      out = out.replace(/今天/g, (word, index: number) => {
        const sentence = out.slice(0, index).split(/[。！？!?；;\n]/).at(-1) + out.slice(index).split(/[。！？!?；;\n]/)[0];
        const generic = /是不是|先想|如果|要是|万一|假设|每当|通常|一般|往往|总是|凡是/.test(sentence);
        const specific = /^(?:早上|上午|中午|下午|晚上|凌晨|清晨|傍晚|夜里|\d{1,2}[点时]|[一二三四五六七八九十两]+[点时])/.test(out.slice(index + word.length));
        return generic && !specific ? word : r;
      });
      continue;
    }
    if (out.includes(w)) out = out.split(w).join(r);
  }
  return out;
}

/**
 * 输入：整份 md 文本 + 上下文（日期 YYYY-MM-DD、会话名、文件路径、可选主人 QQ）。
 * 输出：命题 entries 数组——每条对应一条「原始流水」里值得记的正文，流水线：
 *   parseFlowLines → stripEvaluation → isFactSentence（不过滤的丢）→ guessRegion → 组装。
 * 没有 file:line 的一律丢弃（file 为空串就整个不抽）；text 已用 stripEvaluation 处理过，
 * `#<消息id>` 前缀在 parseFlowLines 里已去掉。
 * id = `e_<YYYYMMDD>_<chatSlug>_<HHMMSS>_<内容指纹6位>` —— 不再用行号（md 插行会漂）。
 *
 * 说话人身份（2026-10-28 补）：归档行只有昵称（私聊里是「匿名」），所以从会话地址推：
 * 私聊的另一侧（`私聊（100000001）`）就是说话人，群聊只记昵称、QQ 未知。算出来的
 * `src.speakerId` 让 baseWeight（主人 4.0）、卦的四爻、检索的 1.8 倍都能真的命中；
 * 以前这几处都拿昵称去和 QQ 号比，永远不相等，等于没实现。
 */
export function extractEntries(
  content: string,
  opts: { date: string; chat: string; file: string; ownerId?: string; selfId?: string; selfName?: string },
): object[] {
  const file = String(opts?.file ?? '').trim();
  const date = String(opts?.date ?? '').trim();
  const chat = String(opts?.chat ?? '').trim();
  const ownerId = String(opts?.ownerId ?? '').trim();
  const selfId = String(opts?.selfId ?? '').trim();
  const selfName = String(opts?.selfName ?? '').trim();
  const dateCompact = (date.replace(/\D/g, '') || '00000000').padStart(8, '0');
  const chatSlug = slugify(chat);
  const { digits: chatAddr, isPrivate } = chatAddrOf(chat);

  const out: MemoryEntry[] = [];
  for (const raw of parseFlowLines(content, { date, chat, selfName })) {
    if (!file || raw.line < 1) continue; // 没有 file:line 的一律丢弃
    // 她自己说的话（2026-11-02）：她的话由 selfsay.ts 判过才写进归档，
    // 所以这里**不再**过「去评价 + 判事实句」那两道（「我觉得…」对她自己恰恰是有信息量的），
    // 分区固定 self，并打「她自己」标签 —— 记忆导航 → 人 → 她 就能单独翻出来。
    const isSelfLine = Boolean(selfId && String(raw.speakerId || '') === selfId)
      || Boolean(selfName && String(raw.speaker || '') === selfName)
      || (chat === '她自己' && raw.speaker === '她自己');
    const rawText = isSelfLine ? String(raw.text ?? '') : stripEvaluation(raw.text);
    if (!rawText.trim()) continue;
    if (!isSelfLine && !isFactSentence(rawText)) continue; // 语气句/无事实信号的行被丢
    const shouldAtomicize = rawText.length > 60;
    const atoms = shouldAtomicize ? extractAtomicFacts(rawText, isSelfLine) : [rawText];
    if (!atoms.length) continue;
    // 时间归一化（v4 §2.2）：正文里的「今天/昨天/后天」换成绝对日期。
    // **id 仍按原文算** —— 否则同一行重抽时换 id，会被当成新条目重复入库。
    const t = date ? `${date}T${raw.time}` : raw.time;
    const timeCompact = (String(raw.time).replace(/\D/g, '') || '000000').padStart(6, '0').slice(0, 6);
    // 私聊 → 另一侧就是说话人；群聊优先用流水行里带的 QQ 号（新归档），没有才看昵称
    const explicitId = String(raw.speakerId || '').trim();
    const speakerId = explicitId || (isPrivate ? chatAddr : (/^\d{5,}$/.test(raw.speaker) ? raw.speaker : ''));
    const tags = [...new Set([chat, raw.speaker, ...(isSelfLine ? ['她说的'] : [])].filter(Boolean))];
    for (let atomIndex = 0; atomIndex < atoms.length; atomIndex += 1) {
      const atom = atoms[atomIndex];
      const text = normalizeTimeWords(atom, date);
      // 拆分后将原文、子命题和序号一起纳入指纹；短句继续沿用旧 id 口径。
      const idInput = atoms.length === 1 ? rawText : `${rawText}\u0000${atom}\u0000${atomIndex}`;
      const entry: MemoryEntry = {
        id: `e_${dateCompact}_${chatSlug}_${timeCompact}_${contentKeyOf(t, idInput).slice(0, 6)}`,
        text,
        t,
        region: isSelfLine ? 'self' : guessRegion(text),
        tags,
        src: { file, line: raw.line, speaker: raw.speaker, chat, speakerId, ...(raw.msgId ? { msgId: raw.msgId } : {}) },
        level: 1,
        weight: baseWeight(ownerId, speakerId),
        // 情绪价（sentiment.ts，2026-10-30）：以前恒 0，导致初爻恒阳、反刍抑制永不触发、
        // 情绪回归每夜空转。词典法零模型，只给方向和小量级。
        valence: valenceOf(text),
        hits: 0,
        lastHitAt: '',
        invalid: false,
        // 模糊时间（「上周/前几天/最近/那天」）降置信度：这类说法换算出来的 t 只能当参考，
        // 注入时要带「时间不确定」，别让模型把它当确凿时点（2026-10-30）。
        tConf: /(前几天|前阵子|前些天|上次|之前|那天|某天|最近|上周|上个月|去年|有一次|大概|好像)/.test(text) ? 0.5 : 1,
        vec: [],
      };
      if (ownerId) entry.ownerId = ownerId;
      out.push(entry);
    }
  }
  return out;
}
