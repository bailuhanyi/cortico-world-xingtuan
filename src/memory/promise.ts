/**
 * promise.ts —— 「待办约定」层（B 批，2026-11-06）
 *
 * 为什么要有：库里 528 条记忆全是「发生过的事」，没有一条是「答应过、还没做的事」。
 * 而她那句「12:40 有一局狼人杀，我去报到」既不是事实也不是偏好 —— 它是**义务**，
 * 到期没去也不该淡成一句普通闲聊。memory-weight 用三层结构解决这件事（profile /
 * promise / episodic），我们只要中间那层。
 *
 * 三条产品判断直接借它的（不是抄代码，是抄结论）：
 *   ① **不删卡，只摘待办身份**。到期就不该再占「待办」位，但正文要留着、按正常曲线淡忘
 *      —— 她要的是「体感忘了」，不是「这件事没发生过」。
 *   ② **到期留宽限**。「12:40 的局」可能打到 13:30，一到点就判「她没去」，
 *      等于在牌桌上替她认了失约。默认 120 分钟，只覆盖尾巴、不拖过夜。
 *   ③ **「没去成」和「取消了」分开写**。取消了谁也不欠谁；写成「错过了」等于替她
 *      认领一份过失。两种前缀必须不同 —— 这条比任何算法都重要。
 *
 * 边界（想清楚再改）：
 *   - `done` 与 `cancelled` 是两件事，别合并成一个布尔；
 *   - 时间读不出来的约定**一概不动**（宁可不处理一次，也不要把好条目误判成过期）；
 *   - 这一层不引 LLM：认不出来的时间就是认不出来，不要猜。
 *
 * 纯 ESM TypeScript、零依赖、零模型调用。
 */
import type { Entry } from './store.ts';

export const DAY = 86_400_000;

/** 到期后再等多久才落成结论（分钟）。 */
export const GRACE_MINUTES = 120;

/** 落成结论时挂在正文前的两个前缀 —— 一个陈述事实，一个陈述取消。 */
export const MISSED_PREFIX = '（没去成）';
export const CANCELLED_PREFIX = '（取消了）';

/** 提前多少分钟叫醒她（B3 选了「全天都唤醒」，所以这个值只影响提前量）。 */
export const LEAD_MINUTES = 5;

export type PromiseEntry = Entry & { due?: string; done?: boolean; cancelled?: boolean; remindedAt?: string };

/** 这张卡是不是「待办约定」：有 `due` 才算。`done` 后仍然是约定（历史），但不再活跃。 */
export function dueAtOf(e: Entry): number | null {
  const t = Date.parse(String((e as PromiseEntry).due ?? ''));
  return Number.isFinite(t) ? t : null;
}

export function isPromise(e: Entry): boolean {
  return dueAtOf(e) !== null;
}

/**
 * 已经了结（真做完了）。
 *
 * **`cancelled` 不算了结** —— 取消是「不去」，不是「做完」；它仍然要走到期收尾，
 * 只是收尾时挂的前缀不同（「（取消了）」而不是「（没去成）」）。
 * 把两者合成一个布尔，就会出现「取消了的事被写成错过」——这条比任何算法都重要。
 */
export function isDone(e: Entry): boolean {
  return (e as PromiseEntry).done === true;
}

/** 已经取消（不去了）：不再占待办位，但还要等收尾挂前缀。 */
export function isCancelled(e: Entry): boolean {
  return (e as PromiseEntry).cancelled === true;
}

/**
 * 还在「要去做」的状态：没完成、没取消、还没过宽限。
 * 只有这个状态才该被摆进常驻块的待办位。
 */
export function promiseActive(e: Entry, now = Date.now(), graceMinutes = GRACE_MINUTES): boolean {
  const due = dueAtOf(e);
  if (due === null || isDone(e) || isCancelled(e)) return false;
  return now <= due + Math.max(0, graceMinutes) * 60_000;
}

/** 过了宽限、该落成结论了（取消的也要收尾）。跟 `promiseActive` 是两件事。 */
export function isOverdue(e: Entry, now = Date.now(), graceMinutes = GRACE_MINUTES): boolean {
  const due = dueAtOf(e);
  if (due === null || isDone(e)) return false;
  return now > due + Math.max(0, graceMinutes) * 60_000;
}

/**
 * 把过期的约定落成结论（就地改条目，调用方负责 saveEntries）。
 *
 * 只改三个字段：`done`（摘掉待办身份）、`text`（挂前缀）、`remindedAt`（清掉，
 * 免得下一轮又提醒一次）。**不动 `due`**：它还要用来解释「本来定的是几点」。
 */
export function expirePromises(
  entries: Entry[], now = Date.now(), graceMinutes = GRACE_MINUTES,
): Array<{ entry: Entry; prefix: string }> {
  const out: Array<{ entry: Entry; prefix: string }> = [];
  for (const e of entries) {
    if (!isOverdue(e, now, graceMinutes)) continue;
    const raw = e as PromiseEntry;
    const prefix = raw.cancelled === true ? CANCELLED_PREFIX : MISSED_PREFIX;
    const text = String(e.text ?? '').trim();
    if (!text.startsWith(MISSED_PREFIX) && !text.startsWith(CANCELLED_PREFIX)) {
      e.text = `${prefix}${text}`;
    }
    raw.done = true;
    raw.remindedAt = '';
    out.push({ entry: e, prefix });
  }
  return out;
}

/**
 * 该叫醒她的约定：进入「提前 `leadMinutes` 分钟」窗口、还没提醒过、还没到点。
 *
 * 为什么要求 `now < due`：到点之后由 `expirePromises` 收尾，不需要再叫一次；
 * 提前叫才有用（她还有时间去赴约）。
 */
export function dueSoon(
  entries: Entry[], now = Date.now(), leadMinutes = LEAD_MINUTES,
): PromiseEntry[] {
  const lead = Math.max(0, Number(leadMinutes) || 0) * 60_000;
  const out: PromiseEntry[] = [];
  for (const e of entries) {
    const due = dueAtOf(e);
    if (due === null || isDone(e) || isCancelled(e)) continue;
    if (now >= due) continue;
    if (due - now > lead) continue;
    const raw = e as PromiseEntry;
    if (raw.remindedAt) continue;
    out.push(raw);
  }
  return out.sort((a, b) => (dueAtOf(a) ?? 0) - (dueAtOf(b) ?? 0));
}

/** `HH:MM`，**本地时间**。
 *
 * 别用 `toISOString().slice(11,16)`：那是 UTC，+08 区会把「12:40 的局」显示成 04:40，
 * 她照着说出去就是错的。这条踩过（2026-11-06 冒烟里看到「定的是 05:48」）。
 */
export function hhmmOf(ts: number | null): string {
  if (ts === null || !Number.isFinite(ts)) return '';
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 给她的提醒文案（写成人话，不写字段名）。 */
export function reminderText(e: Entry, now = Date.now()): string {
  const due = dueAtOf(e);
  const at = hhmmOf(due);
  const body = String(e.text ?? '').replace(/^（(?:没去成|取消了)）/, '').trim();
  const mins = due === null ? 0 : Math.max(0, Math.round((due - now) / 60_000));
  return `【待办提醒】你答应过：${body}。定的是 ${at}，还有 ${mins} 分钟。`
    + '去赴约，或者用 xingtuan_review(action="promise", id="…", done=true) 把它了结；'
    + '去不成了就标 cancelled=true（那不算错过）。';
}
