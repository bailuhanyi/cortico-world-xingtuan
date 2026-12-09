#!/usr/bin/env node
/**
 * backfill-journal.mjs —— 把显式指定的 `.jsonl` 日记补进记忆库。
 *
 *   node tools\backfill-journal.mjs --journal "<path\to\journal.jsonl>"         # 真跑
 *   node tools\backfill-journal.mjs --journal "<path\to\journal.jsonl>" --dry   # 预演
 *
 * 说明：禁止自动探测其他插件的内部目录；请通过 `--journal` 或配置项
 * `worlds.xingtuan.memory.journalFile` 显式指定日记文件路径。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describePaths, cooRootFromArgs } from './paths.mjs';

const argv = process.argv.slice(2);
const dry = argv.includes('--dry');
const argOf = (name, dflt = '') => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('-') ? argv[i + 1] : dflt;
};
const p = describePaths({ cooRoot: cooRootFromArgs(argv) });

let cfg = {};
try {
  cfg = JSON.parse(readFileSync(join(p.companionDir, 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
} catch { /* 配置读不到就用默认值 */ }
const mem = cfg?.worlds?.xingtuan?.memory ?? {};
const journalFile = String(argOf('--journal', mem.journalFile || '')).trim();
const ownerId = String(mem.ownerId || p.ownerId || '').trim();
const selfId = String(mem.selfId || '').trim();
const selfName = String(mem.selfName || '青').trim() || '青';

console.log(`companion: ${p.companionDir}`);
console.log(`memory   : ${p.memoryDir}`);
console.log(`journal  : ${journalFile || '(未指定)'}`);

if (!journalFile || !existsSync(journalFile)) {
  console.error('❌ 请通过 --journal "<path>" 或 worlds.xingtuan.memory.journalFile 指定存在的日记文件。');
  process.exit(1);
}

const { ingestJournal } = await import('../src/memory/journal.ts');

if (dry) {
  const lines = readFileSync(journalFile, 'utf8').split(/\r?\n/).filter((l) => l.trim());
  console.log(`\n[dry] journal 共 ${lines.length} 行；正式跑会按 .journal-ingest.json 只补新增。`);
  for (const l of lines) {
    try {
      const row = JSON.parse(l);
      const text = String(row.text ?? '').replace(/\s+/g, ' ');
      console.log(`- ${row.ts} ${text.slice(0, 50)}…`);
    } catch { /* 跳过坏行 */ }
  }
  process.exit(0);
}

const r = ingestJournal({ memoryDir: p.memoryDir, journalFile, ownerId, selfName, selfId });
console.log(`\n日记进记忆：新增 ${r.added} 条 / 去重 ${r.merged} 条（journal 共 ${r.lines} 行）`);
for (const e of r.addedEntries) console.log(`  + ${e.id}  [${e.region}] ${String(e.text).slice(0, 46)}…`);
