#!/usr/bin/env node
/**
 * clean-stale-config.mjs —— 清掉 config.json 里已经没有任何代码读的键（2026-10-30）
 *
 * 目前这几块：
 *   worlds.xingtuan.speech   —— 口吻体检（xingtuan_check）整块删除后遗留
 *   worlds.xingtuan.onebot   —— 发语音条改由 cover-queue 的 runner 负责后遗留
 *   worlds.xingtuan.sticker  —— **表情包整块删除（0.5.6）后遗留**：里面还有 emojiDir / indexFile /
 *                                chance / cooldownSec 这些已经没人读的键，留着只会让排查的人以为表情还在
 *
 * 为什么要清：Coo 把 config.json 整份读写，面板一改设置就用**内存里的旧配置整份覆盖**文件，
 * 所以这些死键会一直躺在里面；它们不会报错，但会误导以后排查的人（「我明明关了口吻体检」）。
 *
 * 用法：
 *   node tools\clean-stale-config.mjs --dry     # 只说要删什么
 *   node tools\clean-stale-config.mjs            # 真删（会先备份 config.json.bak-clean-<时间戳>）
 *   node tools\clean-stale-config.mjs --coo "D:\Apps\Coopanion"
 *
 * 注意：**要先退出 Coo 再跑**。Coo 运行时它的内存里还有旧配置，退出时可能整份写回，
 * 把那几节又盖回来（不损坏数据，只是白干）。
 */
import { existsSync, readFileSync, writeFileSync, copyFileSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { cooRootFromArgs } from './paths.mjs';
import { describePaths } from './paths.mjs';

const argv = process.argv.slice(2);
const dry = argv.includes('--dry');

/**
 * 已经没有任何代码读的键。
 * `null` = 整个子对象删掉；`'song.xxx'` = 只删 song 下的某个字段。
 */
const STALE = [
  'speech', // 口吻体检整块删除（0.2.8）
  'onebot', // 发语音条改由 cover-queue 的 runner 负责（0.2.8）
  'sticker', // 表情包整块删除，换成情绪台账（0.5.6）
];
/** song 下已废的字段（0.2.8 换成翻唱队列后，这些只属于「B站下载 + 自己发」那套） */
const STALE_SONG_FIELDS = [
  'ffmpegPath',
  'maxDurationSec',
  'maxAudioMB',
  'sendCover',
  'keepFile',
  'minScore',
  'excludeWords',
];

const p = describePaths({ cooRoot: cooRootFromArgs(argv) });
if (!p.companionDir || p.companionDir === '(未找到)') {
  console.error('❌ 没找到 Coo 数据目录。带 --coo 指到 Coo 安装目录。');
  process.exit(1);
}
const file = join(p.companionDir, 'config.json');
if (!existsSync(file)) {
  console.error(`❌ 没有 config.json：${file}`);
  process.exit(1);
}

const raw = readFileSync(file, 'utf8');
const cfg = JSON.parse(raw.replace(/^\uFEFF/, ''));
const ft = cfg?.worlds?.xingtuan;
if (!ft) {
  console.log('config.json 里没有 worlds.xingtuan，没什么可清的。');
  process.exit(0);
}

const found = STALE.filter((k) => k in ft);
const songObj = ft?.song && typeof ft.song === 'object' ? ft.song : null;
const foundSong = songObj ? STALE_SONG_FIELDS.filter((k) => k in songObj) : [];

if (!found.length && !foundSong.length) {
  console.log('✓ 没有残留的死键（speech / onebot / sticker / song 旧字段 都已经不在了）。');
  process.exit(0);
}

if (found.length) {
  console.log(`发现 ${found.length} 个整块死键：`);
  for (const k of found) {
    const v = ft[k];
    const brief = JSON.stringify(v).slice(0, 70);
    console.log(`  worlds.xingtuan.${k} = ${brief}${brief.length >= 70 ? '…' : ''}`);
  }
}
if (foundSong.length) {
  console.log(`发现 song 下 ${foundSong.length} 个废弃字段：`);
  for (const k of foundSong) {
    const v = JSON.stringify(songObj[k]);
    console.log(`  worlds.xingtuan.song.${k} = ${String(v).slice(0, 60)}`);
  }
}

if (dry) {
  console.log('\n(--dry：没有改任何文件)');
  process.exit(0);
}

// 备份 → 删键 → 原子写回（同目录 tmp + rename，且**不带 BOM**）
const d = new Date();
const pad = (n) => String(n).padStart(2, '0');
const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
const bak = `${file}.bak-clean-${stamp}`;
copyFileSync(file, bak);
for (const k of found) delete ft[k];
for (const k of foundSong) delete songObj[k];
const tmp = `${file}.tmp-clean-${process.pid}`;
writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
renameSync(tmp, file);

console.log(`\n✓ 已删 ${found.length} 个整块键 + ${foundSong.length} 个 song 字段，备份在 ${bak}`);
console.log('  再确认一次：');
const after = JSON.parse(readFileSync(file, 'utf8'));
const aft = after.worlds?.xingtuan ?? {};
for (const k of STALE) console.log(`  worlds.xingtuan.${k}: ${k in aft ? '仍在（没删掉？）' : '已清'}`);
for (const k of STALE_SONG_FIELDS) console.log(`  song.${k}: ${aft.song && k in aft.song ? '仍在' : '已清'}`);
