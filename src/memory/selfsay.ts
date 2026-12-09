/**
 * selfsay.ts —— 「她自己说的话」值不值得记（2026-11-02）。
 *
 * 为什么要有它：归档只吃别人发来的消息（`qq.message` / `desktop-pet.message`），
 * 她自己的发言（`desktop-pet.self` + `kind:'say'`）一直只喂情绪台账，然后 `continue`
 * —— 结果记忆库里 0 条「她说的」，记忆导航的「人」分面里自然也没有她。
 * 但她的每一句都记又是灾难：随口应答、工具操作流水、纯问句会把记忆淹掉。
 *
 * 所以这里只回答一个问题：**这句话是她说的，而且值得她自己以后想起来吗？**
 * 判据（纯本地规则、零模型调用，和 filter.ts 一个路数）：
 *   + 第一人称（我/咱）+ 判断/决定/承诺/情绪词（我觉得/我决定/我答应/我担心…）
 *   + 够长（默认 ≥ 12 字）
 *   - 寒暄与纯应答（好 / 嗯 / 收到 / 晚安）
 *   - 纯问句（反问、求确认）
 *   - 工具操作流水（我把 WPS 打开了、点了保存）
 * 分数 0~100，低于门槛只记台账（shadow 阶段一条记忆都不写）。
 *
 * 真机依据（155 个 run 的 events.jsonl）：`desktop-pet.self` 5770 条，`kind:'say'` 603 条，
 * 其中「长句 + 第一人称」209 条 —— 这个筛子留下来的是个位到几十条/周的量。
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export type SelfSayConfig = {
  enabled: boolean;
  shadow: boolean;
  minChars: number;
  minScore: number;
};

export const SELFSAY_DEFAULTS: SelfSayConfig = {
  enabled: true,
  shadow: true,
  minChars: 12,
  minScore: 45,
};

export type SelfSayVerdict = {
  /** 值不值得记；false 时 `why` 说明卡在哪一条 */
  keep: boolean;
  score: number;
  why: string[];
};

/** 剥掉 [图片]/[表情]/[blob log:…] 这类占位块与首尾空白（含嵌套 `[图片：[图片]]`）。 */
export function selfSayCore(text: unknown): string {
  let s = String(text ?? '');
  // 最多剥 8 层，防止畸形嵌套把正则拖住
  for (let i = 0; i < 8; i += 1) {
    const next = s.replace(/\[[^[\]]*\]/g, '');
    if (next === s) break;
    s = next;
  }
  return s.replace(/\s+/g, ' ').trim();
}

/** 第一人称：她自称（我/咱/俺）。 */
const RE_FIRST = /我|咱|俺/;
/** 判断 / 决定 / 承诺 / 意愿：这些话以后对她有意义。 */
const RE_JUDGE = /我觉得|我发现|我猜|我想|我认为|我决定|我要|我会|我不|我更喜欢|我其实|我担心|我有点|我怕|我希望|我答应|我保证|说好|以后不|以后再|下次我|我记住|我记着/;
/** 情绪词：她自己的心情也是记忆的一部分（情绪台账另有记录，这里只用来加权）。 */
const RE_MOOD = /开心|难过|高兴|委屈|生气|烦|紧张|舍不得|想念|喜欢|讨厌|害怕|心疼|满足|踏实|安心|放心|难受|感动/;
/** 纯应答 / 寒暄：整句就这些，没有内容。 */
const RE_ACK = /^(好|好的|好呀|好吧|嗯|嗯嗯|哦|哦哦|行|行的|收到|知道了|明白|明白啦|没事|没关系|没问题|可以|不用|谢谢|晚安|早安|午安|哈哈|嘿嘿|喵)[。！？…~～,.!?]*$/;
/** 工具 / 操作流水：她替主人动手的一串动作，不是她自己的想法。 */
const RE_TOOLWORK = /(桌面|图标|窗口|文档|文件|网页|鼠标|键盘|浏览器|WPS|微信|保存|打开|关掉|关闭|点了|按了|填了|删了|复制|粘贴|截图)/;
/** 纯问句：整句以问号/疑问尾收，且没有陈述内容（她提问本身可以另存，但不该当记忆命题）。 */
const RE_QUESTION_TAIL = /[？?]\s*$|[吗呢嘛吧]\s*[。…~～]?\s*$/;

/** 给一句「她自己说的话」打分。 */
export function judgeSelfSay(text: unknown, cfg: Partial<SelfSayConfig> = {}): SelfSayVerdict {
  const c = { ...SELFSAY_DEFAULTS, ...cfg };
  const why: string[] = [];
  const core = selfSayCore(text);
  const score = { v: 40 };

  if (!core) return { keep: false, score: 0, why: ['空话'] };
  if (core.length < Math.max(4, Number(c.minChars) || 12)) {
    why.push(`太短（${core.length} < ${Number(c.minChars) || 12}）`);
    return { keep: false, score: Math.min(score.v, 20) + Math.max(0, core.length * 2), why };
  }
  if (RE_ACK.test(core)) return { keep: false, score: 10, why: ['纯应答/寒暄'] };

  if (RE_FIRST.test(core)) score.v += 15;
  else why.push('没有第一人称');

  if (RE_JUDGE.test(core)) {
    score.v += 30;
    why.push('有判断/决定/承诺');
  }
  if (RE_MOOD.test(core)) {
    score.v += 10;
    why.push('有情绪');
  }
  if (core.length >= 24) {
    score.v += 10;
    why.push('够长');
  }
  if (RE_TOOLWORK.test(core) && !RE_JUDGE.test(core)) {
    score.v -= 25;
    why.push('像工具操作流水');
  }
  if (RE_QUESTION_TAIL.test(core)) {
    score.v -= 20;
    why.push('是问句');
  }
  // 标点全是逗号堆的长句（转述别人的话）降一点：她说「他跟我说……」那种
  if ((core.match(/他|她|他们/g) || []).length >= 3) {
    score.v -= 10;
    why.push('大半在转述别人');
  }

  const final = Math.max(0, Math.min(100, Math.round(score.v)));
  const keep = final >= Math.max(0, Math.min(100, Number(c.minScore) || 45));
  if (!keep) why.push(`低于门槛 ${Number(c.minScore) || 45}`);
  return { keep, score: final, why };
}

export type SelfSayLogRow = {
  at: string;
  score: number;
  keep: boolean;
  why: string;
  shadow: boolean;
  chat: string;
  text: string;
};

/** 台账：`<记忆目录>\self-say.jsonl`（append-only，一行一句，给人事后翻）。 */
export function appendSelfSayLog(dir: string, rows: readonly SelfSayLogRow[]): void {
  if (!dir || !rows.length) return;
  try {
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, 'self-say.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  } catch {
    // 台账写不进去不影响别的（shadow 阶段它就是唯一产物，但宁可静默也别崩世界）
  }
}
