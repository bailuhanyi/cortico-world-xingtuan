/** 月份路标只存分区和原文件引用，不复制正文，不再生成摘要。 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Entry } from './store.ts';
import { primaryMaterials } from './derived.ts';
import { entryReadable, sourceChatKey } from './source.ts';
import { fitText } from './budget.ts';

function safeFile(value: string): boolean {
  return Boolean(value) && !/^[\\/]|^[A-Za-z]:|[\r\n]/.test(value) && !value.replace(/\\/g, '/').split('/').includes('..');
}
export function monthRows(entries: Entry[]) {
  const months = new Map<string, { files: Set<string>; regions: Set<string>; count: number }>();
  for (const e of primaryMaterials(entries)) {
    const month = String(e.t).slice(0, 7);
    if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month) || !safeFile(e.src.file)) continue;
    if (!months.has(month)) months.set(month, { files: new Set(), regions: new Set(), count: 0 });
    const row = months.get(month)!;
    row.files.add(e.src.file); row.regions.add(e.region); row.count++;
  }
  return [...months.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([month, row]) => ({ month, count: row.count, regions: [...row.regions].sort(), files: [...row.files].sort() }));
}
export function renderRoadmap(entries: Entry[], options: { month?: string; before?: string; maxChars?: number } = {}) {
  if ((options.month && !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(options.month)) || (options.before && !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(options.before))) return '月份格式请用 YYYY-MM。';
  const rows = monthRows(entries).filter((row) => (!options.month || row.month === options.month) && (!options.before || row.month < options.before));
  const names: Record<string, string> = { fact: '事实', game: '游戏', self: '自我', relation: '关系', episode: '事件', flash: '短期', habit: '习惯', preference: '偏好' };
  const selected = rows.slice(0, options.month ? 1 : 3);
  const lines = ['【月份路标：仅列存档位置，不证明具体事实】'];
  for (const row of selected) {
    const refs = row.files.slice(0, 3).join('、');
    lines.push(`${row.month}：${row.regions.map((r) => names[r] || '其他').join('/')}；${row.count} 条；详见 ${refs}${row.files.length > 3 ? `（另有 ${row.files.length - 3} 个文件，按具体事情检索）` : ''}`);
  }
  if (!selected.length) lines.push('本次可读范围没有对应月份的原始材料。');
  if (rows.length > selected.length) lines.push(`更早月份：mode=months before=${selected.at(-1)!.month}`);
  return fitText(lines.join('\n'), options.maxChars ?? 520);
}

export function refreshRoadmaps(dir: string, entries: Entry[], ownerId: string, aliases?: Map<string, string>): number {
  if (!dir) return 0;
  const chats = new Set(entries.map((e) => e.src?.chat === '她自己' && ownerId ? `private:${ownerId}` : sourceChatKey(e.src?.chat ?? '', aliases)).filter(Boolean));
  const root = join(dir, 'routes');
  mkdirSync(root, { recursive: true });
  let written = 0;
  for (const chat of chats) {
    const scoped = entries.filter((e) => entryReadable(e, chat, ownerId, aliases));
    const rows = monthRows(scoped);
    const body = ['# 月份路标', '这里只列原始存档引用；不是事实摘要，不进入常驻提示。', ...rows.map((r) => `${r.month}：${r.regions.join('/')}；详见 ${r.files.join('、')}`)].join('\n') + '\n';
    const file = join(root, createHash('sha256').update(chat).digest('hex').slice(0, 24) + '.md');
    if (!existsSync(file) || readFileSync(file, 'utf8') !== body) { writeFileSync(file, body, 'utf8'); written++; }
  }
  return written;
}
