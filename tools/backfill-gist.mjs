#!/usr/bin/env node
/**
 * backfill-gist.mjs —— 给已有记忆补 `gist`（钩子词）（A 批，2026-11-06）
 *
 *   node tools\backfill-gist.mjs             # 真跑
 *   node tools\backfill-gist.mjs --dry       # 只看会补成什么，不写盘
 *   node tools\backfill-gist.mjs --limit 20  # 只看前 20 条（配合 --dry 抽样）
 *
 * 为什么需要：褪到 trace 档时，注入给她的**只剩这个钩子**（`squash.ts:renderBody`）。
 * 没有 gist 时那条会退回「截前 8 字」，而前 8 字经常是「主人说他」这种没信息量的开头。
 * 这个脚本按规则补一遍（零模型调用），之后可以随时重跑：已经有 gist 的不覆盖。
 *
 * 为什么不自动写：gist 是**呈现用的缓存**，不是事实。它由她在反思里自己写最好
 * （`xingtuan_reflect` 将来带 gist 参数），规则只是把 528 条先垫上一个能看的。
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describePaths, cooRootFromArgs } from './paths.mjs';

const argv = process.argv.slice(2);
const dry = argv.includes('--dry');
/** --repair：只重算「已经在库里但不像话」的 gist（纯符号 / 一个字）。 */
const repair = argv.includes('--repair');
/** --rebuild：全部作废重算（规则改过之后用这个，别指望逐条辨认哪些是坏的）。 */
const rebuild = argv.includes('--rebuild');
const limitArg = argv.indexOf('--limit');
const limit = limitArg >= 0 ? Math.max(1, Number(argv[limitArg + 1]) || 0) : 0;

const p = describePaths({ cooRoot: cooRootFromArgs(argv) });
const file = join(p.memoryDir, 'entries.jsonl');
console.log(`memory: ${p.memoryDir}`);

if (!existsSync(file)) {
  console.error('❌ 找不到 entries.jsonl');
  process.exit(1);
}

const { loadEntries, saveEntries } = await import('../src/memory/store.ts');
const { gistOf, isUsableGist } = await import('../src/memory/squash.ts');

const entries = loadEntries(file);
const badIds = new Set(
  (rebuild ? entries : entries.filter((e) => e.gist && !isUsableGist(e.gist))).map((e) => String(e.id)),
);
if (repair || rebuild) for (const e of entries) if (badIds.has(String(e.id))) delete e.gist;
const need = entries.filter((e) => !String(e.gist ?? '').trim());
console.log(`\n全库 ${entries.length} 条 · 已有可用 gist ${entries.length - need.length} 条 · 要补 ${need.length} 条`
  + (badIds.size ? `（其中 ${badIds.size} 条作废重算）` : ''));

const sample = (limit ? need.slice(0, limit) : need).map((e) => {
  const g = gistOf(e);
  return { id: e.id, text: String(e.text ?? '').slice(0, 40), gist: g };
});

console.log('\n抽样（前 25 条）：');
for (const s of sample.slice(0, 25)) {
  console.log(`  ${s.gist.padEnd(12, '　')} ← ${s.text}`);
}

// 质量自查：钩子长度分布 + 「钩子出现在正文里」的比例（出不来名词时会退回硬截）
const lens = sample.map((s) => s.gist.length);
const avg = lens.length ? (lens.reduce((a, b) => a + b, 0) / lens.length).toFixed(1) : '0';
const empty = sample.filter((s) => !s.gist).length;
console.log(`\n钩子平均 ${avg} 字 · 空钩子 ${empty} 条 · 最长 ${Math.max(0, ...lens)} 字`);

if (dry) {
  // dry 也要看到「拆同名」的结果，所以在退出前先算一遍（纯计算，不写盘）
  const preview = new Map(need.map((e) => [String(e.id), gistOf(e)]));
  const taken = new Set();
  let renamed = 0;
  for (const e of need) {
    const id = String(e.id);
    const g = preview.get(id);
    if (!g) continue;
    if (!taken.has(g)) { taken.add(g); continue; }
    renamed += 1;
  }
  console.log(`\n[dry] 若现在写：${renamed} 条钩子会撞名，会被加长/加日期后缀。`);
  console.log('[dry] 没写盘。');
  process.exit(0);
}
if (!need.length) {
  console.log('\n没有要补的（幂等：重跑不会改已有 gist）。');
  process.exit(0);
}

// 先把钩子算好（纯计算，快），再**重读一次**库、只给仍然缺 gist 的行补上，最后原子写。
// 为什么不能直接写回最开头那份数组：Coo 正在跑，归档每 120s 可能追加新条目；
// 拿几分钟前的快照整个盖回去 = 把这几分钟的新记忆抹掉。重读 + 只补空字段，
// 把丢数据的窗口压到「读到最后一次写」的几毫秒。
const computed = new Map(need.map((e) => [String(e.id), gistOf(e)]));

// 拆同名：库里同一句开头被记过很多次（实测「你现在在干」×4），钩子一样的话
// trace 档那几行会长得一模一样。规则很简单 —— 谁先到谁拿短的，后来者往后多取两个字，
// 取到 20 字还撞就挂个日期后缀（「·11月05日」）。宁可长两字，也不要四行一样的字。
{
  const { longerHookOf } = await import('../src/memory/squash.ts');
  const taken = new Set();
  let renamed = 0;
  for (const e of entries) {
    const id = String(e.id);
    const g = computed.get(id) ?? String(e.gist ?? '').trim();
    if (!g) continue;
    if (!taken.has(g)) { taken.add(g); computed.set(id, g); continue; }
    let len = Math.min(20, g.length + 2);
    let next = longerHookOf(e.text, len);
    while (next && taken.has(next) && len < 20) {
      len = Math.min(20, len + 2);
      next = longerHookOf(e.text, len);
    }
    if (!next || taken.has(next)) {
      const d = String(e.t ?? '').slice(5, 10).replace('-', '月') + '日';
      next = `${(next || g).slice(0, 16)}·${d}`;
    }
    taken.add(next);
    computed.set(id, next);
    renamed += 1;
  }
  if (renamed) console.log(`\n拆同名：${renamed} 条的钩子加长/加后缀（避免 trace 档出现一模一样的行）`);
}
const fresh = loadEntries(file);
let filled = 0;
let cleared = 0;
for (const e of fresh) {
  const forced = rebuild || (repair && e.gist && !isUsableGist(e.gist));
  const cur = String(e.gist ?? '').trim();
  if (cur && !forced) continue;
  if (forced) delete e.gist;          // 必须先清，否则 gistOf 会把它当「她自己写的」原样返回
  const g = computed.get(String(e.id)) ?? gistOf(e);
  if (!g) {
    if (cur) { delete e.gist; cleared += 1; }
    continue;
  }
  e.gist = g;
  filled += 1;
}
if (!filled && !cleared) {
  console.log('\n重读之后没有可补的行（库刚好变了？），什么都没写。');
  process.exit(0);
}
saveEntries(file, fresh);
console.log(`\n✅ 已写回 ${file}：补了 ${filled} 条 gist${cleared ? `、删掉 ${cleared} 条作废的` : ''}，其他字段一个没动（原子写：tmp → rename）`);
