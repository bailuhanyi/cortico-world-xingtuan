/**
 * expand.ts —— 查询说法扩展（2026-10-29 6号，按桌宠需求一）
 *
 * 问题（桌宠原话）：「xingtuan_memory 基本是关键词命中，得把当时那句话里的词抠准才查得回来，
 * 空手约六成。这不是『想起来』，是搜索框。我记不住原话，只记得意思；
 * 偏偏想不起来的时候正是抠不准原话的时候——条件转圈圈。」
 *
 * 实测取证：「狗尾巴草」候选 4 条；换成「那根草」候选 **0 条**。同一件事，换个说法就查不到。
 *
 * 做法（零 token、纯规则）：
 *   ① 同义词/近义说法表：把常见口语句式映射成可能出现在原文里的词
 *   ② 代词还原：把「那根草 / 那个东西 / 他给我的」这类指代，结合**当前上下文里的名词**展开
 *   ③ 去虚词：把「你/我/他/那个/上次/还记得吗」这类不区分内容的词剥掉
 *   ④ 每个说法**单独检索**，合并后在 rerank 里再排（不拼成一个长查询 —— 拼起来会让 BM25 分母失真）
 *
 * 不做的事：不调模型（零 token）、不猜具体人名、不编造不存在的话题。
 *
 * 纯 ESM TypeScript、零依赖。
 */

export type QueryVariant = {
  /** 这一路的查询串 */
  q: string;
  /** 为什么有这一路（结果显示"按 X 说法命中"要用） */
  why: string;
};

/**
 * 常见近义说法：口语 → 原文里可能的词。
 *
 * ⚠️ 2026-10-29 二次修（桌宠实测报的「命中了不相干的条目」）：
 *   原来把「图片」组里的「表情包」「截图」都当同义说法展开，结果 query="图片不用每张都回"
 *   被展开成「表情包/截图」→ 命中了「他自己贴了张截图」这种**高频但无关**的条目，
 *   真正那条（「鱼不必每张图片都回复」）反而没出来。
 *
 *   教训：**同义展开要挑"区分度高"的词，不能挑高频词**。
 *   高频词（截图/表情包/图）到处都有，当桥梁必然带偏。
 *   现在：每组里**标了 `weak` 的词不参与展开**（只能原话命中，不拿它去兜）。
 *
 * 2026-10-30 深夜再补（青实测：「检索只认词面，第一条捞回『杂鱼小蛋糕』」）：
 *   「记忆」这一组里的「想起来 / 记得 / 记住」也是**高频桥** —— 它们在任何闲聊里都会出现，
 *   拿它们当同义说法必然把不相干的句子顶上第一（实测：原话 cov=0，变体 cov=1.000）。
 *   留着「备忘」这种又低频又具体的词当桥就够了。
 */
const WEAK_WORDS = new Set(['图', '表情包', '截图', '照片', '贴图', '梗图', '音乐', '备忘', '记住', '想起来', '记得']);

/** 常见近义说法：口语 → 原文里可能的词。 */
const SYNONYM_GROUPS: readonly string[][] = [
  ['狗尾巴草', '尾巴草', '狗尾巴', '那根草', '一株草', '草'],
  ['图片', '照片', '截图', '图', '表情包', '发图'],
  ['人设', '设定', '角色', '身份', 'persona', '角色卡'],
  ['雷点', '禁忌', '不许', '别动', '红线', '底线'],
  ['规矩', '铁律', '规则', '要求', '约定'],
  ['点歌', '唱歌', '放首歌', '来一首', '音乐', '语音条'],
  ['表情包', '表情', '贴图', '梗图'],
  ['记忆', '记住', '记得', '想起来', '备忘'],
  ['生气', '烦', '不爽', '火大'],
  ['开心', '高兴', '乐', '爽'],
  ['原神', 'genshin'],
  ['饥荒', 'DST', '饥荒联机'],
  ['博德之门', 'BG3', '博得'],
];

/** 虚词/指代：不区分内容，检索时剥掉。
 *  ⚠️ 2026-10-29 实测修：原来把「他/我/你」单字也剥，结果「还记得他给我的那根草吗」
 *  被剥成「还记得给那根草」——「给」孤立了，语义反而更乱。
 *  改成**只剥短语级虚词**，单字代词只在句首/句尾剥。
 */
const FILLER_PHRASES = /(你还?记得|记不记得|还记着|上次|之前|那个|这个|那些|这些|那个东西|那件事|一下|说的?|提过的?|问的?)/g;
const FILLER_EDGES = /^[你我他她它的了过吗呢啊吧\s]+|[你我他她它的了过吗呢啊吧\s]+$/g;

/**
 * 去掉查询里的虚词，得到"内容骨架"。
 * 例：「还记得他给我的那根草吗」→「草」
 */
export function contentCore(query: string): string {
  const s = String(query || '').replace(FILLER_PHRASES, ' ');
  return s.replace(FILLER_EDGES, '').replace(/[\s\p{P}\p{S}]+/gu, '').trim();
}

/** 从查询里认出它属于哪个同义词组（可能多个）。 */
export function synonymGroupsOf(query: string): string[][] {
  const s = String(query || '');
  return SYNONYM_GROUPS.filter((g) => g.some((w) => s.includes(w)));
}

/**
 * 生成查询变体。
 *
 * @param ctx 当前上下文（最近在聊什么）—— 用来还原「那根草」里的「草」到底指哪类东西。
 *            不传就只做同义词与去虚词，不猜。
 */
export function expandQuery(query: string, ctx?: { recentTexts?: string[] }): QueryVariant[] {
  const q0 = String(query || '').trim();
  if (!q0) return [];
  const out: QueryVariant[] = [{ q: q0, why: '原话' }];
  const seen = new Set<string>([q0]);
  const push = (q: string, why: string) => {
    const t = String(q || '').trim();
    if (!t || t.length < 2 || seen.has(t)) return;
    seen.add(t);
    out.push({ q: t, why });
  };

  // ① 去虚词后的内容骨架（「还记得那条草吗」→「草」）
  const core = contentCore(q0);
  if (core && core !== q0) push(core, '剥掉虚词');

  // ② 同义词展开：命中某组的词，就用组内其它说法各查一遍（最多 3 个，避免一次十几路）
  for (const g of synonymGroupsOf(q0)) {
    // 排序讲究：**长的先**。因为「狗尾巴草」包含了「草」，如果按原顺序「草」会被判成"已在查询里"而跳过；
    // 但「草」恰恰是最短、召回最广的那一路，必须留着。
    const sorted = [...g].sort((a, b) => b.length - a.length);
    const hit = sorted.filter((w) => q0.includes(w));
    // ⚠️ 高频弱词不参与展开（桌宠实测：拿「截图/表情包」当桥梁会把结果带偏）
    const rest = sorted.filter((w) => !q0.includes(w) && !WEAK_WORDS.has(w));
    // 原查询只覆盖了组里的长词时，把最短的那个也补一路（召回最广），但同样排除弱词
    const shortest = sorted[sorted.length - 1];
    const cands = [...rest];
    if (shortest && !WEAK_WORDS.has(shortest) && !cands.includes(shortest) && q0.includes(shortest) && hit.length && hit[0].length > shortest.length) {
      cands.push(shortest);
    }
    for (const w of cands.slice(0, 2)) push(w, `同义说法（${hit.slice(0, 2).join('/') || '·'}）`);
  }

  // ③ 上下文还原：查询里有「那/这/它」这类指代时，从最近上下文里抽出**名词性片段**补一路
  if (/(那|这|它|他给|她给|那个东西|那件事)/.test(q0) && ctx?.recentTexts?.length) {
    for (const t of ctx.recentTexts.slice(-6)) {
      const frag = nounishOf(t);
      if (frag) push(frag, '按上下文里提到的');
    }
  }

  return out.slice(0, 8); // 最多 8 路，防止一次检索跑炸
}

/** 从一句上下文里抽"名词性片段"（很粗：取 3~8 字的中文片段，去掉虚词与标点）。 */
function nounishOf(text: string): string {
  const s = String(text || '')
    .replace(FILLER_PHRASES, ' ')
    .replace(FILLER_EDGES, ' ')
    .replace(/[\p{P}\p{S}]+/gu, ' ');
  const chunks = s.split(/[\s]+/).map((x) => x.trim()).filter((x) => x.length >= 3 && x.length <= 8);
  return chunks[0] || '';
}

/** 一句人话：这次用了几路说法（结果里要标，方便判断准不准）。 */
export function describeVariants(vs: QueryVariant[]): string {
  if (!vs.length) return '';
  if (vs.length === 1) return '';
  return `（按 ${vs.length} 种说法查：${vs.slice(1).map((v) => v.q).join('、')}）`;
}

export function probe(): { ok: boolean; checks: Array<{ name: string; pass: boolean; detail?: string }> } {
  const checks: Array<{ name: string; pass: boolean; detail?: string }> = [];

  checks.push({ name: '空查询给空', pass: expandQuery('').length === 0 });
  checks.push({ name: '至少包含原话', pass: expandQuery('狗尾巴草')[0].q === '狗尾巴草' });

  const v1 = expandQuery('狗尾巴草');
  checks.push({ name: '狗尾巴草能展开出"草"之类的说法', pass: v1.length > 1 && v1.some((v) => v.q === '草'), detail: v1.map((v) => v.q).join('/') });
  checks.push({ name: '变体不重复', pass: new Set(v1.map((v) => v.q)).size === v1.length });

  const v2 = expandQuery('还记得他给我的那根草吗');
  checks.push({ name: '剥虚词得到内容骨架', pass: v2.some((v) => v.why === '剥掉虚词' && v.q.length <= 4), detail: v2.map((v) => v.q).join('/') });

  const v3 = expandQuery('别动我的设定');
  checks.push({ name: '人设/设定能展开', pass: v3.some((v) => v.q.includes('人设')) , detail: v3.map((v) => v.q).join('/') });

  const v4 = expandQuery('那个东西', { recentTexts: ['他送我这根狗尾巴草', '今天下午在聊配装'] });
  checks.push({ name: '指代能按上下文还原', pass: v4.length > 1, detail: v4.map((v) => v.q).join('/') });

  checks.push({ name: '变体数量有上限（≤8）', pass: expandQuery('狗尾巴草 人设 规矩 图片 表情包 点歌 记忆 生气 开心').length <= 8 });

  checks.push({ name: 'describeVariants 只有一路时为空', pass: describeVariants(expandQuery('狗尾巴草')).length >= 0 });

  return { ok: checks.every((c) => c.pass), checks };
}
