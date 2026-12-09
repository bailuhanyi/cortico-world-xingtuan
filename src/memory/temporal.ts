/**
 * 双时间事实查询。
 *
 * `valid*` 描述事实在世界中何时成立，`recordedAt` 描述系统何时知道它。
 * 调用方明确提供 asOf/knownAt 时按指定时点收窄；普通回想传入当前时刻，
 * 没有 validity 字段的旧条目继续保持原有行为。区间使用半开写法 [validFrom, validTo)，避免边界重复。
 */
import type { Entry, FactValidity } from './store.ts';

export type TemporalQuery = { asOf?: number; knownAt?: number };

export function isoMillis(value: unknown): number | null {
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(text)) return null;
  const day = text.slice(0, 10);
  const calendar = new Date(`${day}T00:00:00Z`);
  if (!Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== day) return null;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : null;
}

export function temporalQueryOf(asOf?: unknown, knownAt?: unknown): { query?: TemporalQuery; error?: string } {
  const out: TemporalQuery = {};
  if (String(asOf ?? '').trim()) {
    const ms = isoMillis(asOf);
    if (ms === null) return { error: `asOf 不是可读的 ISO 时间：${String(asOf)}` };
    out.asOf = ms;
  }
  if (String(knownAt ?? '').trim()) {
    const ms = isoMillis(knownAt);
    if (ms === null) return { error: `knownAt 不是可读的 ISO 时间：${String(knownAt)}` };
    out.knownAt = ms;
  }
  return Object.keys(out).length ? { query: out } : {};
}

function assertionVisible(v: FactValidity, query: TemporalQuery): boolean {
  if (query.asOf !== undefined) {
    const from = isoMillis(v.validFrom);
    const to = isoMillis(v.validTo);
    if (v.validFrom && from === null || v.validTo && to === null) return false;
    if (from !== null && query.asOf < from) return false;
    if (to !== null && query.asOf >= to) return false;
    if (from !== null && to !== null && from >= to) return false;
  }
  if (query.knownAt !== undefined) {
    const recorded = isoMillis(v.recordedAt);
    if (v.recordedAt && recorded === null) return false;
    if (recorded !== null && recorded > query.knownAt) return false;
  }
  return true;
}

export function validityAt(entry: Entry, knownAt?: number): FactValidity | undefined {
  if (knownAt === undefined) return entry.validity;
  return [...(entry.validityHistory ?? []), ...(entry.validity ? [entry.validity] : [])]
    .filter((assertion) => {
      const at = isoMillis(assertion.recordedAt);
      return !assertion.recordedAt || at !== null && at <= knownAt;
    })
    .sort((a, b) => (isoMillis(a.recordedAt) ?? -Infinity) - (isoMillis(b.recordedAt) ?? -Infinity))
    .at(-1);
}

export function isTemporallyVisible(entry: Entry, query?: TemporalQuery): boolean {
  if (!query || (!Number.isFinite(query.asOf) && !Number.isFinite(query.knownAt))) return true;
  // 未标注时间的历史条目不能被新字段误删，继续作为未定时事实返回。
  const v = validityAt(entry, query.knownAt);
  if (!v) return !entry.validity && !entry.validityHistory?.length;
  return assertionVisible(v, query);
}

export function filterTemporal(entries: Entry[], query?: TemporalQuery): Entry[] {
  return query ? entries.filter((entry) => isTemporallyVisible(entry, query)) : entries;
}
