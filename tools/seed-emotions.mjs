#!/usr/bin/env node
/**
 * seed-emotions.mjs —— 把**已有的归档**扫一遍，补出情绪台账（emotions.jsonl）。
 *
 *   node tools\seed-emotions.mjs --dry                    # 只预演，不写
 *   node tools\seed-emotions.mjs --coo "D:\Apps\Coopanion"
 *   node tools\seed-emotions.mjs --days 7 --memory "<dir>"
 *
 * 为什么需要：实时情绪记录只在**新消息**进来时写（归档游标之后的事件）。
 * 装上新版那一刻，历史对话里明明有一堆情绪（「今天好烦」「睡不着」），
 * 情绪流星却还是空的 —— 这个脚本按归档原样重扫一遍补上，幂等（按消息 id / 时间+正文去重）。
 *
 * 判据跟运行时**完全同一套**（makeEmotion → sentiment.ts 词典），所以不用猜「补出来的准不准」：
 * 词典认不出的句子实时也不会记。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describePaths, cooRootFromArgs } from './paths.mjs';

const argv = process.argv.slice(2);
const argOf = (name, dflt = '') => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const dry = argv.includes('--dry');
const days = Math.max(0, Number(argOf('--days', '0')) || 0); // 0 = 全部
const p = describePaths({ cooRoot: cooRootFromArgs(argv) });
const memoryDir = argOf('--memory', p.memoryDir);

if (!existsSync(memoryDir)) {
  console.error(`❌ 找不到记忆目录：${memoryDir}`);
  console.error('   --coo "D:\\Apps\\Coopanion" 或 --memory "<...>\\workspace\\memory"');
  process.exit(1);
}

const SRC = new URL('../src/memory/', import.meta.url).href;
const { makeEmotion, loadEmotions, appendEmotion, emotionKeyOf, emotionsFile, moodOf, formatMoodLine } = await import(SRC + 'emotion.ts');
const { parseFlowLines } = await import(SRC + 'extract.ts');

const file = emotionsFile(memoryDir);
const existing = loadEmotions(file);
const seen = new Set(existing.map((r) => emotionKeyOf(r)));
console.log(`台账：${file}`);
console.log(`已有 ${existing.length} 条${dry ? '（--dry：只预演，不写盘）' : ''}\n`);

const dayDirs = readdirSync(memoryDir)
  .filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n))
  .sort();
const picked = days > 0 ? dayDirs.slice(-days) : dayDirs;

let scanned = 0;
let found = 0;
let added = 0;
const byLabel = new Map();
const byDay = new Map();
for (const day of picked) {
  const dir = join(memoryDir, day);
  let names = [];
  try {
    names = readdirSync(dir).filter((f) => f.endsWith('.md'));
  } catch {
    continue;
  }
  for (const fname of names) {
    const chat = fname.replace(/\.md$/, '');
    const content = readFileSync(join(dir, fname), 'utf8');
    for (const raw of parseFlowLines(content, { date: day, chat })) {
      scanned += 1;
      const rec = makeEmotion(raw.text, {
        t: `${day}T${raw.time}`,
        chat,
        speaker: raw.speaker,
        speakerId: String(raw.speakerId ?? ''),
        file: `${day}/${fname}`,
        line: raw.line,
        id: raw.msgId ? `m_${raw.msgId}` : '',
      });
      if (!rec) continue;
      found += 1;
      byLabel.set(rec.label, (byLabel.get(rec.label) ?? 0) + 1);
      byDay.set(day, (byDay.get(day) ?? 0) + 1);
      if (dry) {
        added += seen.has(emotionKeyOf(rec)) ? 0 : 1;
        continue;
      }
      if (appendEmotion(file, rec, seen)) added += 1;
    }
  }
}

console.log(`扫了 ${picked.length} 个日期目录 / ${scanned} 条流水行 → 认出 ${found} 条情绪，新增 ${added} 条`);
if (byDay.size) console.log('按天：' + [...byDay.entries()].map(([d, n]) => `${d} ${n}`).join(' · '));
if (byLabel.size) {
  const top = [...byLabel.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
  console.log('按情绪：' + top.map(([k, n]) => `${k}×${n}`).join(' · '));
}

if (!dry) {
  const recs = loadEmotions(file);
  const mood = moodOf(recs, Date.now());
  console.log(`\n现在的心情：${mood.tone}${mood.label ? `（${mood.label}）` : ''} · 近两天 ${mood.count} 次 · 今天 ${mood.todayCount} 次`);
  const line = formatMoodLine(mood);
  if (line) console.log(`注入的那一行：${line}`);
  console.log(`台账现在 ${recs.length} 条。`);
}
