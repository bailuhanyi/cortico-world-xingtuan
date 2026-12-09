#!/usr/bin/env node
/**
 * backup.mjs —— 手动跑一次记忆库备份（Coo 里已经每天自动跑；这个给手动补跑 / 计划任务用）
 *
 *   node tools\backup.mjs                          # 用配置里的记忆目录 + 配置里的备份目录
 *   node tools\backup.mjs --to "F:\记忆星团备份"        # 换备份位置
 *   node tools\backup.mjs --keep 60                # 保留 60 天
 *   node tools\backup.mjs --coo "D:\Apps\Coopanion"
 *
 * 注意：要跑在**源码目录**（`<源码目录>\xingtuan`）里。装在 node_modules 下时 Node 拒绝给
 * .ts 剥离类型（和 tools/doctor.mjs 顶部说的一样），那份体检/备份请直接从源码跑。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { backupDaily, ensureBackupReadme, latestBackupDay } from '../src/memory/backup.ts';
import { describePaths, cooRootFromArgs } from './paths.mjs';

const argv = process.argv.slice(2);
const argOf = (name, dflt = '') => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};

const p = describePaths({ cooRoot: cooRootFromArgs(argv) });
const memory = argOf('--memory', p.memoryDir);

// 备份目录 / 保留天数优先读配置，其次命令行
let cfgBackup = {};
try {
  const cfg = JSON.parse(readFileSync(join(p.companionDir, 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
  cfgBackup = cfg?.worlds?.xingtuan?.memory?.backup ?? {};
} catch {
  cfgBackup = {};
}
const to = argOf('--to', String(cfgBackup.dir || ''));
const keep = Number(argOf('--keep', String(cfgBackup.keepDays ?? 30))) || 0;

if (!to) {
  console.error('❌ 未配置备份目录。请传 --to <目录> 或在配置中设置 memory.backup.dir。');
  process.exit(1);
}

if (!memory || memory === '(未找到)') {
  console.error('❌ 没找到记忆目录。带 --coo 指到 Coo 安装目录，或 --memory 指到 workspace\\memory。');
  process.exit(1);
}

const res = await backupDaily({ sourceDir: memory, backupDir: to, keepDays: keep });
if (!res.ok) {
  console.error(`❌ ${res.error}`);
  process.exit(1);
}
if (res.skipped) {
  const latest = await latestBackupDay(to);
  console.log(`今天已经备份过：${res.dir}（最新快照 ${latest}）`);
  process.exit(0);
}
await ensureBackupReadme(to);
console.log(`✅ 备份 ${res.entries} 条记忆 / ${res.files} 个文件 → ${res.dir}`);
if (res.pruned.length) console.log(`清理过期快照：${res.pruned.join(', ')}`);
