// verify-qing-memory.mjs —— 校验导进来的「青的记忆」：证据链、重复、检索
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadEntries, entryContentKey } from '../src/memory/store.ts';
import { parseFlowLines, stripEvaluation, normalizeTimeWords } from '../src/memory/extract.ts';
import { buildSearchIndex, search } from '../src/memory/search.ts';

import { describePaths, cooRootFromArgs } from './paths.mjs';

const LIVE = describePaths({ cooRoot: cooRootFromArgs(process.argv.slice(2)) }).memoryDir;
const entries = loadEntries(join(LIVE, 'entries.jsonl'));

const valid = entries.filter((e) => !e.invalid && !e.hidden);
console.log(`条目 ${entries.length}（有效 ${valid.length}，合并/无效 ${entries.length - valid.length}）`);

// ① 按天 / 会话
const byDay = {};
const byChat = {};
for (const e of valid) {
  const d = String(e.t || '').slice(0, 10) || '?';
  byDay[d] = (byDay[d] || 0) + 1;
  byChat[e.src?.chat || '?'] = (byChat[e.src?.chat || '?'] || 0) + 1;
}
console.log('按天:', byDay);
console.log('按会话:', byChat);

// ② 内容指纹重复
const seen = new Map();
let dup = 0;
for (const e of entries) {
  const k = entryContentKey(e);
  if (seen.has(k)) {
    dup += 1;
    if (dup <= 3) console.log('  重复样例:', seen.get(k), '==', e.id, '|', e.text.slice(0, 30));
  } else seen.set(k, e.id);
}
console.log(`内容指纹重复: ${dup}`);

// ③ 证据链：src.file:line 追回原文
const cache = new Map();
let ok = 0;
const bad = [];
for (const e of valid) {
  const rel = e.src?.file;
  const full = join(LIVE, rel);
  if (!existsSync(full)) { bad.push(`${e.id} 文件不存在 ${rel}`); continue; }
  if (!cache.has(rel)) cache.set(rel, parseFlowLines(readFileSync(full, 'utf8'), { date: '', chat: '' }));
  const raw = cache.get(rel).find((x) => x.line === e.src.line);
  if (!raw) { bad.push(`${e.id} 行 ${e.src.line} 不是流水行（${rel}）`); continue; }
  const expect = stripEvaluation(raw.text);
  // 0.4.0 起写入时会做「今天/昨天 → 绝对日期」的归一，正文与归档原行不再逐字相等。
  // 但 0.4.0 之前落的条目**没有**归一（不回头改），所以两种形态都要认：
  // 原样相等 = 老条目；归一后相等 = 0.4.0 之后的新条目。否则会误报成证据链断了
  // （2026-10-30 实测：只认原样 341/343，只认归一 331/343，两者都认才是 343/343）。
  const day = /^(\d{4}-\d{2}-\d{2})\//.exec(String(rel || ''))?.[1] ?? '';
  const normalized = day ? normalizeTimeWords(expect, day) : expect;
  if (expect !== e.text && normalized !== e.text) {
    bad.push(`${e.id} 文本不符：期望「${normalized.slice(0, 20)}」实得「${e.text.slice(0, 20)}」`);
    continue;
  }
  ok += 1;
}
console.log(`证据链可追溯: ${ok}/${valid.length}`);
if (bad.length) console.log('  问题样例:', bad.slice(0, 5));

// ④ 检索
const idx = buildSearchIndex(entries);
for (const q of ['小星星', '表情包', '唱歌', '不要喊别人主人']) {
  const top = search(entries, q, { index: idx, topK: 3 }) || [];
  console.log(`\n问「${q}」→ ${top.length} 条`);
  for (const h of top) console.log(`  [${h.final.toFixed(2)}] ${h.text.slice(0, 40)}  (${h.src.file}:${h.src.line})`);
}
