#!/usr/bin/env node
/**
 * init-data.mjs —— 建好记忆库骨架（幂等，重复跑不会覆盖已有内容）。
 *   node tools\init-data.mjs [--coo "D:\Apps\Coopanion"]
 *
 * 干的事：
 *   1. 确认能定位到 Coo 数据目录（找不到就提示设 XINGTUAN_DATA_DIR 或带 --coo 退出）
 *   2. 建 <companion>/workspace/memory 目录
 *   3. 建空的 entries.jsonl（已存在就不动）
 *   4. 建 .ingest-state.json（记录每个 md 抽到第几行）
 *   5. 打印下一步
 *
 * 2026-10-28 改：路径推导改用 tools/paths.mjs（纯 JS）。原因见 doctor.mjs 顶部：
 * 扩展装在 node_modules 里，Node 24 不给那里的 .ts 剥离类型，import ../src/paths.ts 会崩。
 */
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describePaths, cooRootFromArgs } from './paths.mjs';

const p = describePaths({ cooRoot: cooRootFromArgs() });
if (p.companionDir === '(未找到)') {
  console.error('❌ 没找到 Coo 数据目录（<Coo>/data/home/companion）。');
  console.error('   最省事：带上 --coo 指到 Coo 安装目录（含 Coopanion.exe 的那一层）：');
  console.error('   node tools\\init-data.mjs --coo "D:\\Apps\\Coopanion"');
  console.error('   或者设环境变量（setx 只对新开的终端生效）：');
  console.error('   setx XINGTUAN_DATA_DIR "D:\\Apps\\Coopanion\\data\\home\\companion"');
  process.exit(1);
}

const dir = p.memoryDir;
mkdirSync(dir, { recursive: true });
console.log(`✅ 记忆目录 ${dir}`);

const entries = join(dir, 'entries.jsonl');
if (existsSync(entries)) {
  console.log(`✅ entries.jsonl 已存在（不动它）：${entries}`);
} else {
  writeFileSync(entries, '', 'utf8');
  console.log(`✅ 建好空 entries.jsonl：${entries}`);
}

const state = join(dir, '.ingest-state.json');
if (existsSync(state)) {
  console.log(`✅ .ingest-state.json 已存在（不动它）`);
} else {
  writeFileSync(state, '{}\n', 'utf8');
  console.log(`✅ 建好 .ingest-state.json`);
}

// 建一个 README 进去，方便以后自己看懂这堆文件
const note = join(dir, 'README.txt');
if (!existsSync(note)) {
  appendFileSync(
    note,
    [
      '这是记忆星团的记忆库。',
      '',
      'entries.jsonl      一行一条记忆（JSON），纯文本，可 grep / 备份 / 手改',
      '.ingest-state.json 每个归档 md 抽到第几行（增量抽取用）',
      'retrieve.jsonl     检索日志（谁问了什么、命中哪几条），嫌隐私可删',
      '.chat-alias.json   群名 ↔ 群号对照表（隐私闸用，自动生成）',
      '.hits.json         命中计数（夜间巩固把它并回条目，可删）',
      '<日期>/*.md        Coo 自己写的群聊/私聊日志，记忆就是从这些文件里抽出来的',
      '',
      '想清空记忆：删掉 entries.jsonl + .ingest-state.json，再跑一次 init-data。',
      '',
    ].join('\n'),
    'utf8',
  );
  console.log(`✅ 写了说明文件 ${note}`);
}

console.log('\n下一步：');
console.log('  1) node tools\\doctor.mjs   核对路径');
console.log('  2) 启动 Coo → 面板「世界」里确认「记忆星团」是 active、工具列表含 xingtuan_memory');
console.log('  3) 正常聊天即可：每 5 分钟会从 <日期>/*.md 增量抽取新对话进 entries.jsonl');
