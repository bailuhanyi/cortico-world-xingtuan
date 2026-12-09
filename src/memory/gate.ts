/**
 * gate.ts —— 回想闸门（2026-10-28 实测补的三道闸）
 *
 * 为什么要有：30 条真实群消息实测，自动回想 Top1 里 **21 条是"回声"**（命中就是这条消息本身，
 * 或同会话里刚说过的近似句），另有 7 条被同一句泛化高 DF 噪音「据说现在可以在电脑上240帧玩」占位，
 * 还有 1 条拿人物卡顶替（"我大号连着两只恶魔狼异色" → 命中某人的性格卡）。
 * 这类命中对回复毫无帮助，还白烧 token、让"她真的想起来了"变成"她把你说的话复读一遍"。
 *
 * 三道闸（都便宜、纯函数、可单测）：
 *   G1 回声闸：命中文本 ≈ 当前消息（归一化相等 / bigram Jaccard ≥ 0.8 / 同会话近期近似）→ 丢
 *   G2 噪音闸：与当前消息共享 bigram < minShared，且两者都不短 → 丢（挡泛化高 DF 句）
 *   G3 人物卡闸：relation 区的人物卡只有当前消息提到 @某人 / 卡里那个名字时才放行
 *
 * 不在这里做的事：不改 final 分（打分在 search.ts），不写盘（落盘在 world.ts）。
 */
import type { ChatAlias } from './chatalias.ts';
import { chatKey } from './chatalias.ts';
import type { Hit } from './search.ts';
import type { Entry } from './store.ts';
import { bigrams as textBigrams, dfTable as makeDfTable, jaccardSets } from './text.ts';

export type GateOpts = {
  query: string;
  chat?: string;
  now?: number;
  entries?: Iterable<Entry>;
  echoWindowMin?: number;
  minShared?: number;
  /** 允许跨会话召回（默认 false：群里只想起本群的事，私聊可以想全部） */
  crossChat?: boolean;
  /** 会话名 ↔ 群号 对照表（chatalias.ts 的)，用于把「示例群名」和 group:123456789 认成同一个群 */
  aliases?: ChatAlias;
  /** 共享 bigram 的 df 计数上限：只共享「到处都有」的词（现在/可以/这种）时判噪音（默认 8） */
  dfMaxCount?: number;
};

export type GateResult = {
  kept: Hit[];
  droppedEcho: number;
  droppedNoise: number;
  droppedPersona: number;
  droppedCrossChat: number;
};

const PUNCT = /[\s\p{P}\p{S}\u{FE0F}\u{200D}]/gu;

/** 归一化：去标点/空白/emoji、小写、去 @1234567890 与 #-123456 这类平台 ID */
export function normForEcho(s: string): string {
  return String(s || '')
    .replace(/@\d{5,}/g, '')
    .replace(/#-?\d{5,}/g, '')
    .replace(/\[[^\]]{0,20}\]/g, '')
    .replace(PUNCT, '')
    .toLowerCase();
}

/** 字符 bigram 集合（中文短句足够稳；英文顺带可用） */
export function bigrams(s: string): Set<string> {
  return textBigrams(normForEcho(s));
}

export function sharedBigrams(a: string, b: string): number {
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const g of A) if (B.has(g)) n += 1;
  return n;
}

/** 分句处：这些标点右边的字不该和左边的字粘成一个 bigram。 */
const CLAUSE_BREAK = /[，。！？；、,.!?;\n\r]+/;

/**
 * 分句 bigram：**不跨标点**成词，只给「覆盖度」用（rerank.coverageRank）。
 *
 * 为什么不直接用 bigrams()：`normForEcho` 会先把标点全删掉再切 bigram，
 * 于是「…联网了，你…」和「…关掉了，你…」会共享一个「了你」—— 跨了两个分句的接头，
 * 不是任何一句的信息。2026-10-30 实测：扩候选池后，「青少年模式我关掉了，你自己玩」
 * 被一条只靠「了你/你自/自己」匹配的旧话（cov 0.516）压过真答案（0.343，自己/己玩）。
 * 回声闸/噪音闸仍然用 bigrams()（它们比的是「是不是同一句话」，删标点更宽容）；
 * 只有「覆盖了多少信息量」该按分句算。
 *
 * 返回值是 bigrams() 的子集（切分只会丢掉跨标点的 gram），所以 dfTable 里的 df 计数照样有效。
 */
export function clauseBigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (const part of String(s || '').split(CLAUSE_BREAK)) {
    const t = normForEcho(part);
    if (!t) continue;
    if (t.length <= 2) {
      out.add(t);
      continue;
    }
    for (let i = 0; i + 1 < t.length; i += 1) out.add(t.slice(i, i + 2));
  }
  return out;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  return jaccardSets(a, b);
}

/**
 * G3 只处理「人物画像卡」，不是所有 relation 区条目。
 *
 * 为什么要判这一下：extract 把任何带 @ 的句子都归到 relation 区（`@我 你会看视频吗…` 就是），
 * 旧逻辑一视同仁当卡闸掉 —— 只要问句里没点名，这条正常记忆就直接消失（实测 dropPersona=1，
 * 「昨天谁说的附伤机制」召回到的那条 @ 消息就是这么没的）。
 * 导入的人物卡 id 是 `q_card_<群>_<QQ>`；也兼容文本像画像的情况（群名片/说话风格/性格…）。
 */
export function isPersonaCard(hit: Hit): boolean {
  const id = String((hit as unknown as { id?: string }).id || '');
  if (/(^|_)card_/.test(id)) return true;
  const text = String(hit.text || '');
  if (text.length < 60) return false;
  const marks = ['群名片', '说话风格', '性格', '常聊', '口头禅', '习惯'];
  return marks.filter((k) => text.includes(k)).length >= 2;
}

/** G3：命中是人物卡时，当前消息里是否提到那人（@QQ 或卡内名字前 8 字） */
function personaMentioned(hit: Hit, query: string): boolean {
  if (hit.region !== 'relation') return true;
  const q = normForEcho(query);
  // 卡文本通常以「群名片常显示…/说话风格…/常聊…」开头的画像；抽出可能的 @ 或数字 QQ
  const ats = Array.from(String(hit.text || '').matchAll(/@(\d{5,})/g)).map((m) => m[1]);
  if (ats.length && ats.some((id) => q.includes(id))) return true;
  // 卡内出现的引号昵称
  const nick = Array.from(String(hit.text || '').matchAll(/[「『"]([^」』"]{2,12})[」』"]/g)).map((m) => m[1]);
  if (nick.length && nick.some((n) => q.includes(normForEcho(n)))) return true;
  // 当前消息本身在点名/引用某人（@ / 引用）时也放行，交给下游判断
  return /@\d{5,}|引用/.test(String(query || ''));
}

/** 文档频率表缓存：同一个 entries 数组只建一次（WeakMap，数组换了自动重建） */
const dfCache = new WeakMap<object, { n: number; df: Map<string, number> }>();

function dfTable(entries: Iterable<Entry>): { n: number; df: Map<string, number> } {
  const key = entries as unknown as object;
  const hit = dfCache.get(key);
  if (hit) return hit;
  const eligible = [...entries].filter((entry) => entry && !entry.invalid && !entry.hidden);
  const df = makeDfTable(eligible, (text) => bigrams(text));
  const n = eligible.length;
  const out = { n: Math.max(1, n), df };
  dfCache.set(key, out);
  return out;
}

/** 判别性：共享 bigram 里有没有「稀有」的（df 计数 ≤ maxCount）。实测阈值见文件头。 */
const GENERIC_BIGRAM = /^(?:[你我他她它您][都也就还又能会可]|[都也就还又][能会可]|能不|不能|能自|不自|自己|可以)$/;

export function isContentBigram(gram: string): boolean {
  return !GENERIC_BIGRAM.test(gram);
}

function hasDiscriminativeShare(a: string, b: string, table: { n: number; df: Map<string, number> }, maxCount: number): boolean {
  const A = bigrams(a);
  const B = bigrams(b);
  for (const g of A) {
    if (!isContentBigram(g)) continue;
    if (!B.has(g)) continue;
    if ((table.df.get(g) || 0) <= maxCount) return true;
  }
  return false;
}

export function gateHits(hits: Hit[], opts: GateOpts): GateResult {
  const q = String(opts.query || '');
  const qNorm = normForEcho(q);
  const qBi = bigrams(q);
  const minShared = opts.minShared ?? 2;
  const echoWindowMs = (opts.echoWindowMin ?? 10) * 60 * 1000;
  const now = opts.now ?? Date.now();
  const dfMaxCount = opts.dfMaxCount ?? 8;
  const dfTab = opts.entries ? dfTable(opts.entries) : null;

  // 同会话「刚说过」的文本集合（用于回声判断，不依赖 id 对得上）
  const recentSameChat: { t: number; text: string }[] = [];
  if (opts.entries) {
    for (const e of opts.entries) {
      if (!e || e.invalid || e.hidden) continue;
      if (opts.chat && e.src?.chat && e.src.chat !== opts.chat) continue;
      const t = Date.parse(String(e.t || e.src?.t || ''));
      if (!Number.isFinite(t) || now - t > echoWindowMs) continue;
      if (now - t < -5 * 60 * 1000) continue;
      recentSameChat.push({ t, text: String(e.text || '') });
    }
  }

  let droppedEcho = 0;
  let droppedNoise = 0;
  let droppedPersona = 0;
  let droppedCrossChat = 0;
  const kept: Hit[] = [];
  // G0 隐私闸：往群里注入时，只允许「本群」的记忆（私聊/别的群的东西不外泄）。
  // 私聊（非 group: 前缀）默认放开——那是主人自己的对话。
  const scopeKey = !opts.crossChat && /^group:|^\d{6,}$/.test(String(opts.chat || '')) ? chatKey(String(opts.chat), opts.aliases) : '';

  for (const h of hits) {
    if (scopeKey) {
      const hc = String(h.src?.chat || '');
      if (hc) {
        const hk = chatKey(hc, opts.aliases);
        // 名字没能对照上群号（n 开头）时保守处理：不确定是不是本群 → 不注入
        if (hk !== scopeKey) {
          droppedCrossChat += 1;
          continue;
        }
      }
    }
    const hNorm = normForEcho(h.text);

    // G1 回声：与当前消息几乎相同
    const sameText = hNorm.length >= 4 && (hNorm === qNorm || hNorm.includes(qNorm) || qNorm.includes(hNorm));
    const near = jaccard(qBi, bigrams(h.text)) >= 0.8;
    const recentEcho = recentSameChat.some((r) => {
      const rb = bigrams(r.text);
      return jaccard(qBi, rb) >= 0.8;
    });
    if ((sameText && qNorm.length >= 6) || near || recentEcho) {
      droppedEcho += 1;
      continue;
    }

    // G3 人物卡（先于 G2：卡是结构性噪音，不该被算进"泛化句"统计）
    // 只对真正的画像卡生效；普通 relation 区（比如带 @ 的聊天）照常放行。
    if (isPersonaCard(h) && !personaMentioned(h, q)) {
      droppedPersona += 1;
      continue;
    }

    // G2 噪音：①共享 bigram 太少；②共享的全是"到处都有"的泛化词（现在/可以/这种…）
    // v0.6.18：语义兜底通道（h.semantic）直接放行 —— 它本来就是「换个说法、不共享字面」才进来，
    // 拿共享 bigram 判它必然全丢。回声闸（G1）、隐私闸（G0）、人物卡闸（G3）仍然照常管它。
    // 2026-11-05：别名钩子（h.alias）同理放行 —— 它是「她自己说会这么问」的命中，
    // 不共享字面是意料之中；隐私/回声/跨会话三道闸照旧。
    const shared = sharedBigrams(q, h.text);
    const longEnough = qNorm.length >= 6 || hNorm.length >= 12;
    if (!h.semantic && !h.alias) {
      if (dfTab) {
        // 有语料统计时：共享词是否「稀缺」是硬标准（短句也照样判，挡「还在听吗」这种）
        const disc = hasDiscriminativeShare(q, h.text, dfTab, dfMaxCount);
        if (!disc && (shared < minShared || longEnough)) {
          droppedNoise += 1;
          continue;
        }
      } else if (shared < minShared && longEnough) {
        droppedNoise += 1;
        continue;
      }
    }

    kept.push(h);
  }

  return { kept, droppedEcho, droppedNoise, droppedPersona, droppedCrossChat };
}
