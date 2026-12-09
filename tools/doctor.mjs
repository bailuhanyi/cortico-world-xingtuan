#!/usr/bin/env node
/**
 * doctor.mjs —— 先跑这个：它会把「扩展看到了什么」摊开给你看。
 * 用法：node tools\doctor.mjs [--json] [--strict] [--coo "D:\Apps\Coopanion"] [--fix-dups [--dry-run]]
 *
 * 退出码：0 = 扩展装了且开着；1 = 没找到数据目录 / 没装 / 没开（--strict 时还要求 entries 已存在）。
 * install\verify.ps1 靠它判成败，别改成「有 ❌ 就 1」—— runner 没起不算装坏。
 *
 * 2026-10-28 改：不再 import src/paths.ts。Node 24 拒绝为 node_modules 下的文件剥离类型，
 * 而扩展就装在 node_modules 里，所以以前「装好后在扩展目录里跑 doctor」必然崩
 * （ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING）。现在路径推导走 tools/paths.mjs（纯 JS）。
 * 在解压目录里跑也行：带上 --coo 指到 Coo 安装目录即可。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describePaths, cooRootFromArgs } from './paths.mjs';

const asJson = process.argv.includes('--json');
const p = describePaths({ cooRoot: cooRootFromArgs() });

async function fixDuplicates() {
  let hooks;
  if (import.meta.url.includes('/node_modules/')) {
    const { registerHooks, stripTypeScriptTypes } = await import('node:module');
    const sourceRoot = new URL('../src/', import.meta.url).href;
    hooks = registerHooks({
      load(url, context, nextLoad) {
        if (url.startsWith(sourceRoot) && url.endsWith('.ts')) {
          return { format: 'module', source: stripTypeScriptTypes(readFileSync(fileURLToPath(url), 'utf8'), { sourceUrl: url }), shortCircuit: true };
        }
        return nextLoad(url, context);
      },
    });
  }
  let store, consolidate;
  try {
    [store, consolidate] = await Promise.all([import('../src/memory/store.ts'), import('../src/memory/consolidate.ts')]);
  } finally {
    hooks?.deregister();
  }
  const file = join(p.memoryDir, 'entries.jsonl');
  if (!existsSync(file)) throw new Error(`记忆库不存在：${file}`);
  const dryRun = process.argv.includes('--dry-run');
  const run = () => {
    const entries = store.loadEntries(file);
    const preview = consolidate.previewDuplicateClusters(entries);
    const summary = { ok: true, dryRun, memoryDir: p.memoryDir, version: entries.length,
      totalClusters: preview.totalClusters, totalDuplicates: preview.totalDuplicates, mergedClusters: 0, mergedEntries: 0 };
    if (dryRun || !preview.totalDuplicates) return summary;
    const snapshots = store.loadDuplicateMergeSnapshots(p.memoryDir);
    const result = consolidate.applyDuplicateClusterMerge(entries, { clusterIds: preview.clusters.map((cluster) => cluster.clusterId) });
    store.saveDuplicateMergeSnapshots(p.memoryDir, [...snapshots, result.snapshot]);
    try {
      store.saveEntries(file, entries);
    } catch (error) {
      store.saveDuplicateMergeSnapshots(p.memoryDir, snapshots);
      throw error;
    }
    return { ...summary, batchId: result.batchId, mergedClusters: result.mergedClusters, mergedEntries: result.mergedEntries };
  };
  const summary = dryRun ? run() : store.withEntryWriteLock(file, run);
  if (asJson) console.log(JSON.stringify(summary, null, 2));
  else {
    console.log(`=== 重复簇合并${dryRun ? '（dry-run，只读预览）' : ''} ===`);
    console.log(`记忆库：${p.memoryDir}（${summary.version} 条，保留全部行）`);
    console.log(`发现 ${summary.totalClusters} 个重复簇 / ${summary.totalDuplicates} 条重复记忆`);
    console.log(dryRun ? '未写入条目或快照。' : `已合并 ${summary.mergedClusters} 个簇 / ${summary.mergedEntries} 条重复记忆`);
    if (summary.batchId) console.log(`撤销批次：${summary.batchId}；快照：dedup-snapshots.json（保留最近 20 批）`);
  }
}

if (process.argv.includes('--fix-dups')) {
  try {
    await fixDuplicates();
  } catch (error) {
    if (asJson) console.log(JSON.stringify({ ok: false, message: error.message }));
    else console.error(`重复簇合并失败：${error.message}`);
    process.exitCode = 1;
  }
  process.exit(process.exitCode ?? 0);
}

function countLines(file) {
  if (!existsSync(file)) return -1;
  try {
    return readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).length;
  } catch {
    return -2;
  }
}

/** 翻唱队列：目录 + 密钥 + runner 活没活 + 积压（2026-10-30 换成自己的 cover-queue 之后加的）。 */
function coverInfo(p) {
  const dirs = [p.queueDir].filter((d, i, a) => d && a.indexOf(d) === i);
  let dir = '';
  let key = '';
  for (const d of dirs) {
    try {
      const k = readFileSync(join(d, '.queue.key'), 'utf8').trim();
      if (k) { dir = d; key = k; break; }
    } catch { /* 试下一个 */ }
  }
  if (!dir) dir = p.queueDir || dirs[dirs.length - 1] || '';
  let runnerAlive = false;
  let runnerPid = 0;
  let runnerAgeMin = 0;
  try {
    const lock = JSON.parse(readFileSync(join(dir, 'runner.lock'), 'utf8'));
    runnerPid = Number(lock?.pid) || 0;
    const started = Date.parse(String(lock?.started || ''));
    if (runnerPid) {
      process.kill(runnerPid, 0);
      runnerAlive = true;
      if (Number.isFinite(started)) runnerAgeMin = Math.round((Date.now() - started) / 60000);
    }
  } catch (err) {
    runnerAlive = err?.code === 'EPERM';
  }
  let pending = 0;
  try {
    pending = readdirSync(dir).filter((f) => f.endsWith('.json') && !f.startsWith('.')).length;
  } catch { /* 目录不存在 = 0 */ }
  let songbook = 0;
  try {
    const raw = JSON.parse(readFileSync(join(p.songbookDir, 'index.json'), 'utf8'));
    const arr = Array.isArray(raw) ? raw : (raw?.songs || raw?.items || []);
    songbook = Array.isArray(arr) ? arr.length : 0;
  } catch { /* 没歌单也算 0 */ }
  return { dirs, dir, keyOk: Boolean(key), runnerAlive, runnerPid, runnerAgeMin, pending, songbook };
}

const cover = coverInfo(p);

const entriesFile = join(p.memoryDir, 'entries.jsonl');
const entries = countLines(entriesFile);
const report = {
  ...p,
  memoryDirExists: existsSync(p.memoryDir),
  entriesFileExists: existsSync(entriesFile),
  entries,
  emotionsFileExists: existsSync(join(p.memoryDir, 'emotions.jsonl')),
  emotionRecords: countLines(join(p.memoryDir, 'emotions.jsonl')),
  cover,
  memoryDayDirs:
    existsSync(p.memoryDir)
      ? readdirSync(p.memoryDir).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).length
      : 0,
  memoryDirSizeMB: (() => {
    if (!existsSync(p.memoryDir)) return 0;
    let sum = 0;
    const walk = (d) => {
      for (const f of readdirSync(d)) {
        const full = join(d, f);
        let st;
        try {
          st = statSync(full);
        } catch {
          continue;
        }
        if (st.isDirectory()) walk(full);
        else sum += st.size;
      }
    };
    walk(p.memoryDir);
    return Math.round((sum / 1048576) * 10) / 10;
  })(),
};

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

const ok = (v) => (v ? '✅' : '❌');
console.log('=== 记忆星团体检 ===');
console.log(`${ok(p.companionDir !== '(未找到)')} Coo 数据目录   ${p.companionDir}`);
console.log(`${ok(p.cooRoot !== '(未找到)')} Coo 安装根     ${p.cooRoot}`);
console.log(`${ok(report.memoryDirExists)} 记忆目录       ${p.memoryDir}`);
console.log(`${ok(report.entriesFileExists)} entries.jsonl  ${entries >= 0 ? entries + ' 条' : '缺失'}（${report.memoryDirSizeMB} MB，${report.memoryDayDirs} 个日期目录）`);
if (!report.memoryDirExists || !report.entriesFileExists) console.log('ℹ️  可运行 node tools\\init-data.mjs 预建记忆目录与空库');
console.log(`${ok(report.emotionsFileExists)} 情绪台账       ${report.emotionsFileExists ? `${report.emotionRecords} 条（emotions.jsonl）` : '还没有（等带情绪词的消息；「烦死了」这种也算）'}`);
console.log(`${ok(cover.keyOk)} 翻唱队列       ${cover.dir || '(未找到)'}${cover.keyOk ? '' : '  → 缺 .queue.key，下单会被拒'}`);
console.log(`${ok(cover.runnerAlive)} 队列 runner    ${cover.runnerAlive ? `在跑（pid ${cover.runnerPid}${cover.runnerAgeMin ? ` · 已 ${cover.runnerAgeMin} 分钟` : ''}）` : '没在跑 → 点唱下单没人捡，先启动 cover-queue'}${cover.pending > 0 ? ` · 排队 ${cover.pending} 单` : ''}`);
console.log(`${ok(cover.songbook > 0)} 成品歌单       ${p.songbookDir || '(未配置)'}${cover.songbook > 0 ? ` · ${cover.songbook} 首` : ' · 还没有成品（第一次点唱会生成）'}`);
// 装没装、开没开 —— 这两行才是「为什么面板里没有」的第一现场
console.log(`${ok(p.extensionInstalled)} 扩展已安装     ${p.extensionInstalled ? `${p.extensionDir}（v${p.extensionVersion || '?'}）` : '未找到目录：' + (p.extensionDir || '(Coo 根未知)')}`);
console.log(`${ok(p.xingtuanEnabled)} 世界已开启     ${p.xingtuanEnabled ? 'worlds.xingtuan.enabled = true' : (p.xingtuanPresent ? 'config 里有 xingtuan 但 enabled 不是 true' : 'config.json 里没有 worlds.xingtuan')}`);
if (p.ownerId) console.log(`ℹ️  主人 QQ      ${p.ownerId}（memory.ownerId，权重 ×4；留空则一律 ×1.5）`);

// 退出码：只把「装了但跑不起来」算失败。
// 条目 0 条 / runner 没起 / 歌单空 都是新装的正常状态，不算失败（要连条目一起卡，用 --strict）。
const hardFail =
  p.companionDir === '(未找到)' ||
  !p.extensionInstalled ||
  !p.xingtuanEnabled;
const strict = process.argv.includes('--strict');
if (hardFail || (strict && (!report.memoryDirExists || !report.entriesFileExists))) process.exitCode = 1;

if (p.companionDir === '(未找到)') {
  console.log('\n⚠️ 没找到 Coo 的数据目录。最省事的办法是直接指过去：');
  console.log('   node tools\\doctor.mjs --coo "D:\\Apps\\Coopanion"');
  console.log('   或者设环境变量（只对新开的终端生效）：');
  console.log('   setx XINGTUAN_DATA_DIR "D:\\Apps\\Coopanion\\data\\home\\companion"');
}
if (!report.memoryDirExists || !report.entriesFileExists) {
  console.log('\n提示：记忆库还是空的，跑 `node tools\\init-data.mjs` 建好骨架，之后随聊天自动累积。');
}
