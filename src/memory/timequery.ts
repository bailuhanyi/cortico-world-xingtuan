/**
 * timequery.ts —— 「昨天/今天/前天/上周」这类相对时间词的处理。
 *
 * 实战问题（2026-10-28 18:0x，BD3 群）：问「昨天谁问的你附伤机制」，
 * 原句里「昨天/谁/问的/你」这些词和库里今天的对话高度重合，把真正的那段
 * （10-28 02:20~02:30 凌晨，口语里的「昨天」）挤出候选池；同时覆盖度分母被
 * 这些虚词撑大，真内容覆盖度算不过门槛。
 *
 * 两条修法：
 *   ① 解析时间词 → 一个时间窗，命中的条目按 t 过滤（问「昨天」就别给今天的）；
 *   ② 剥掉时间/疑问/人称虚词 → 得到一个「核心查询」，用它再召一路，
 *      这样分母只剩实体词，覆盖度才可能过门槛。
 */
export type TimeWindow = { from: number; to: number; label: string };

const DAY = 24 * 60 * 60 * 1000;

function startOfDay(d: Date, offsetDays = 0): Date {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() + offsetDays);
  return x;
}

/** 相对时间词 → 时间窗。认不出返回 null。 */
export function resolveTimeWindow(query: string, now: Date = new Date()): TimeWindow | null {
  const q = String(query ?? '');
  if (!q) return null;
  const nowMs = now.getTime();

  // 「昨天」常指「昨夜到今晨」，所以尾巴多留到今天 06:00，否则凌晨那段会漏
  const tailHour = (dayOffset: number, hour: number) => new Date(startOfDay(now, dayOffset).getTime() + hour * 60 * 60 * 1000);

  if (/前天/.test(q)) {
    return { from: startOfDay(now, -2).getTime(), to: tailHour(-1, 6).getTime(), label: '前天' };
  }
  if (/昨天|昨儿|昨晚|昨夜/.test(q)) {
    return { from: startOfDay(now, -1).getTime(), to: Math.min(nowMs, tailHour(0, 6).getTime()), label: '昨天' };
  }
  if (/今天|今儿|刚刚|刚才|今早|今晚/.test(q)) {
    return { from: startOfDay(now, 0).getTime(), to: nowMs, label: '今天' };
  }
  if (/上周|上星期|上个星期/.test(q)) {
    return { from: startOfDay(now, -13).getTime(), to: startOfDay(now, -6).getTime(), label: '上周' };
  }
  if (/这周|本周|这星期/.test(q)) {
    return { from: startOfDay(now, -6).getTime(), to: nowMs, label: '这周' };
  }
  if (/最近|这几天|近几天|前两天/.test(q)) {
    return { from: startOfDay(now, -3).getTime(), to: nowMs, label: '最近三天' };
  }
  if (/(上个月|上月)/.test(q)) {
    return { from: startOfDay(now, -60).getTime(), to: startOfDay(now, -30).getTime(), label: '上个月' };
  }
  return null;
}

const TIME_WORDS = /(前天|昨天|昨儿|昨晚|昨夜|今天|今儿|今早|今晚|刚刚|刚才|上周|上星期|这周|本周|这星期|最近|这几天|近几天|前两天|上个月|上月|那天|当时|后来)/g;
const QUESTION_WORDS = /(谁|哪个人|哪个|什么|怎么|为什么|是不是|有没有|还记得|记不记得|记得|知道|说过|问过|提过|说的|问的|提的|讲的|发的|时候|之前|以前|上次|那次|一下|请问|帮我|告诉我|你|我|他|她|它|们|吗|呢|吧|啊|呀|哦|嗯|啥|嘛|呗|啦|的|了|是|在|有|和|跟|给|对|就|都|也|还|要|会|能)/g;

/**
 * 剥掉时间词/疑问词/人称代词，留下「真正在说什么」。
 * 太短（<2 字）就退回原句 —— 宁可噪音也不给空。
 */
export function coreQuery(query: string): string {
  const q = String(query ?? '');
  if (!q) return '';
  let s = q.replace(/(?:那个|这期|那期|那部|这部|这个)\s*(?:视频|片子)\s*(?:讲|说|聊|写)了什么/g, ' ');
  if (s !== q) s = s.replace(/(?:我\s*)?去(?:了)?(?:一)?趟\s*/g, ' ');
  s = s
    .replace(/@\d{5,}/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(TIME_WORDS, ' ')
    .replace(QUESTION_WORDS, ' ');
  s = s.replace(/[，。！？、；：「」『』（）()\s,.!?;:~～…—\-]+/g, ' ').trim();
  if (s.length < 2) return '';
  return s;
}

/** t（本地 ISO 字符串）是否落在窗口内。 */
export function inWindow(t: string, w: TimeWindow | null): boolean {
  if (!w) return true;
  const ms = Date.parse(String(t ?? ''));
  if (!Number.isFinite(ms)) return false;
  return ms >= w.from && ms <= w.to;
}
