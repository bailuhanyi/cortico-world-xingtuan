#!/usr/bin/env node
/**
 * build-release.mjs —— 把仓库打成一个「鱼脑式」发行包（零依赖、可复现）
 *
 *   node tools\build-release.mjs                 # 输出到 release\记忆星团-xingtuan-<版本>\
 *   node tools\build-release.mjs --strict        # 隐私扫描有命中就失败（发布前用这个）
 *   node tools\build-release.mjs --smoke         # 在产物里跑一遍 140 项自检
 *   node tools\build-release.mjs --zip           # 额外压一个 zip（zip 时间戳不保证可复现）
 *   node tools\build-release.mjs --stamp         # 用当前时间当 builtAt（默认固定时间，保证可复现）
 *   node tools\build-release.mjs --verify        # 只校验已有发行包的 checksums.txt
 *
 * 产出结构：
 *   记忆星团-xingtuan-<版本>\
 *   ├── extension\        package.json / src / dist / tools / ENV_PROMPT.md
 *   ├── install\          install.ps1 / verify.ps1 / uninstall.ps1 / selftest.mjs
 *   ├── guide\            INSTALL_FOR_DSH.md / DATA_IMPORT.md / INTRO_AND_FAQ.md / ANNOUNCE_GROUP.md
 *   ├── START_HERE.md  README.md  [LICENSE]
 *   ├── MANIFEST.json     版本 / 文件数 / 字节数 / 入口
 *   └── checksums.txt     每个文件的 SHA256（不含自己）
 *
 * 可复现：文件顺序排序、mtime 固定（SOURCE_DATE_EPOCH 或 2026-01-01T00:00:00Z）、
 *          MANIFEST 不写墙钟时间。同一份源码重复构建，checksums.txt 应逐字节相同。
 *
 * 隐私：默认**不**打包 tools/eval-set.jsonl（60 条真实私聊标注），要带得加 --include-eval。
 *       扫描命中默认只警告；--strict 时直接失败，不产出半成品。
 */
import { createHash } from 'node:crypto';
import {
  copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const argOf = (name, dflt) => {
  const i = argv.indexOf(name);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('-')) return argv[i + 1];
  const m = argv.find((a) => a.startsWith(name + '='));
  return m ? m.slice(name.length + 1) : dflt;
};

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8').replace(/^\uFEFF/, ''));
const version = pkg.version;
const pkgDirName = `记忆星团-xingtuan-${version}`;
const outRoot = resolve(argOf('--out', join(ROOT, 'release')));
const outDir = join(outRoot, pkgDirName);

const REPRO_ISO = process.env.SOURCE_DATE_EPOCH
  ? new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000).toISOString()
  : '2026-01-01T00:00:00.000Z';
const builtAt = has('--stamp') ? new Date().toISOString() : REPRO_ISO;
const fixedTime = new Date(REPRO_ISO);

/* ---------------- 小工具 ---------------- */

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const rel = (base, file) => relative(base, file).split(sep).join('/');

function copyInto(srcDir, dstDir, { skip = [] } = {}) {
  const skipAbs = new Set(skip.map((s) => resolve(s)));
  for (const file of walk(srcDir)) {
    if (skipAbs.has(resolve(file))) continue;
    const to = join(dstDir, relative(srcDir, file));
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(file, to);
  }
}

function copyFileInto(src, dst) {
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(src, dst);
}

/* ---------------- --verify：只校验 ---------------- */
if (has('--verify')) {
  const sums = join(outDir, 'checksums.txt');
  if (!existsSync(sums)) {
    console.error(`❌ 找不到 ${sums}`);
    process.exit(2);
  }
  let bad = 0;
  let n = 0;
  for (const line of readFileSync(sums, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const m = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (!m) { console.error(`❌ 行格式不对：${line}`); bad += 1; continue; }
    const file = join(outDir, m[2]);
    n += 1;
    if (!existsSync(file)) { console.error(`❌ 缺文件：${m[2]}`); bad += 1; continue; }
    const got = sha256(file);
    if (got !== m[1]) { console.error(`❌ 哈希不符：${m[2]}`); bad += 1; }
  }
  if (bad) { console.error(`\n✗ 校验失败：${bad} 个问题 / 共 ${n} 个文件`); process.exit(1); }
  console.log(`✓ 校验通过：${n} 个文件`);
  process.exit(0);
}

/* ---------------- 组装 ---------------- */

console.log(`构建 ${pkgDirName}`);
console.log(`  输出 : ${outDir}`);
console.log(`  时间 : ${builtAt}${has('--stamp') ? '（--stamp，不可复现）' : '（固定值，可复现）'}`);

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

// 1. 插件本体：显式白名单（避免把 release/backups/.git 带进去）
const extDst = join(outDir, 'extension');
mkdirSync(extDst, { recursive: true });
const evalSet = join(ROOT, 'tools', 'eval-set.jsonl');
const selfScript = join(ROOT, 'tools', 'build-release.mjs');
const includeEval = has('--include-eval');
for (const item of ['package.json', 'src', 'dist', 'tools', 'ENV_PROMPT.md']) {
  const src = join(ROOT, item);
  if (!existsSync(src)) throw new Error(`缺文件：${item}`);
  if (statSync(src).isDirectory()) {
    copyInto(src, join(extDst, item), { skip: includeEval ? [selfScript] : [evalSet, selfScript] });
  } else {
    copyFileInto(src, join(extDst, item));
  }
}
if (existsSync(join(ROOT, 'assets'))) {
  copyInto(join(ROOT, 'assets'), join(extDst, 'assets'));
}
if (!includeEval) console.log('  跳过 : tools/eval-set.jsonl（真实私聊标注，--include-eval 才带）');

// 发行包里没有 build-release.mjs，把指向它的 npm script 摘掉，免得装了之后 `npm run release` 骗人
{
  const extPkgPath = join(extDst, 'package.json');
  const extPkg = JSON.parse(readFileSync(extPkgPath, 'utf8').replace(/^\uFEFF/, ''));
  let changed = false;
  for (const k of ['release', 'release:strict', 'release:verify']) {
    if (extPkg.scripts && k in extPkg.scripts) { delete extPkg.scripts[k]; changed = true; }
  }
  if (changed) writeFileSync(extPkgPath, JSON.stringify(extPkg, null, 2) + '\n', 'utf8');
}

// 2. install / guide / 顶层文档
copyInto(join(ROOT, 'install'), join(outDir, 'install'));
copyInto(join(ROOT, 'guide'), join(outDir, 'guide'));
for (const f of ['START_HERE.md', 'README.md', 'LICENSE']) {
  const src = join(ROOT, f);
  if (existsSync(src)) copyFileInto(src, join(outDir, f));
}

/* ---------------- 检查 ---------------- */

const allFiles = () => walk(outDir);

// .ps1 必须有 BOM，否则 Windows PowerShell 5.1 按 GBK 解码，中文乱码/语法错
for (const f of allFiles().filter((p) => p.toLowerCase().endsWith('.ps1'))) {
  const buf = readFileSync(f);
  const bom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  if (!bom) {
    console.error(`❌ ${rel(outDir, f)} 缺 UTF-8 BOM。先跑：node tools\\fix-ps1-bom.mjs install`);
    process.exit(1);
  }
}

// 隐私扫描：真实号 / 作者本机路径（这些不该进公开包）
const PRIVACY = [
  [/\b1411280748\b/g, '主人 QQ（测试夹具/注释）'],
  [/\b644641077\b/g, '群号（README/注释）'],
  [/\b3185771895\b/g, '她的 QQ（配置说明）'],
  [/C:\\Users\\asus/gi, '作者本机路径'],
  [/E:\\记忆星团记忆库/g, '作者外置备份默认路径'],
];
const textExt = /\.(md|mjs|js|ts|json|jsonl|ps1|txt|css)$/i;
const hits = [];
for (const f of allFiles().filter((p) => textExt.test(p))) {
  const text = readFileSync(f, 'utf8');
  for (const [re, label] of PRIVACY) {
    const m = text.match(re);
    if (m) hits.push({ file: rel(outDir, f), label, count: m.length });
  }
}
if (hits.length) {
  const total = hits.reduce((s, h) => s + h.count, 0);
  console.log(`\n⚠️  隐私扫描：${hits.length} 个文件 / ${total} 处命中`);
  for (const h of hits.slice(0, 12)) console.log(`   ${h.file}  ${h.label} ×${h.count}`);
  if (hits.length > 12) console.log(`   …另有 ${hits.length - 12} 个文件`);
  if (has('--strict')) {
    console.error('\n❌ --strict：先脱敏再发布（换假号 / 改本机路径），否则这个包不能公开。');
    rmSync(outDir, { recursive: true, force: true });
    process.exit(1);
  }
  console.log('   （未加 --strict，继续构建；公开前必须处理）');
}

/* ---------------- MANIFEST + checksums ---------------- */

const contentFiles = allFiles().filter((f) => !/[\\/](MANIFEST\.json|checksums\.txt)$/.test(f));
const totalBytes = contentFiles.reduce((s, f) => s + statSync(f).size, 0);

const manifest = {
  name: pkg.name,
  displayName: pkg.cortico?.displayName || '记忆星团',
  version,
  kind: pkg.cortico?.kind,
  api: pkg.cortico?.api,
  builtAt,
  node: { min: '22.6', recommended: '22.18' },
  platform: 'windows',
  reproducible: !has('--stamp'),
  fileCount: contentFiles.length + 1,
  bytes: totalBytes,
  entrypoints: {
    install: 'install/install.ps1',
    verify: 'install/verify.ps1',
    uninstall: 'install/uninstall.ps1',
    selftest: 'install/selftest.mjs',
    extension: 'extension/package.json',
  },
};
writeFileSync(join(outDir, 'MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

const sums = allFiles()
  .filter((f) => rel(outDir, f) !== 'checksums.txt')
  .map((f) => ({ rel: rel(outDir, f), hash: sha256(f) }))
  .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
writeFileSync(join(outDir, 'checksums.txt'), sums.map((s) => `${s.hash}  ${s.rel}`).join('\n') + '\n', 'utf8');

// 固定 mtime（由深到浅，目录最后），让重复构建逐字节一致
const dirs = [];
(function collectDirs(d) {
  dirs.push(d);
  for (const name of readdirSync(d)) {
    const full = join(d, name);
    if (statSync(full).isDirectory()) collectDirs(full);
  }
})(outDir);
for (const f of allFiles()) utimesSync(f, fixedTime, fixedTime);
for (const d of dirs.sort((a, b) => b.length - a.length)) utimesSync(d, fixedTime, fixedTime);

/* ---------------- 可选 zip ---------------- */

let zipPath = '';
if (has('--zip')) {
  zipPath = join(outRoot, `${pkgDirName}.zip`);
  rmSync(zipPath, { force: true });
  const ps = `Compress-Archive -Path '${outDir}' -DestinationPath '${zipPath}' -Force`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], { stdio: 'inherit' });
  if (r.status !== 0) console.error(`⚠️  zip 失败（不影响目录版）：exit ${r.status}`);
  else console.log(`\nzip  : ${zipPath}（注意：zip 内嵌时间戳，不保证可复现）`);
}

/* ---------------- 可选冒烟 ---------------- */

if (has('--smoke')) {
  // 在产物里跑一遍 140 项自检：能抓住「源码正在被别的进程改，拷到一半不一致」这种问题
  console.log('\n冒烟：在产物里跑 install\\selftest.mjs …');
  const r = spawnSync(process.execPath, [join(outDir, 'install', 'selftest.mjs')], {
    cwd: outDir,
    stdio: 'inherit',
  });
  if (r.status !== 0) {
    console.error(`\n❌ 产物自检失败（exit ${r.status}）——源码可能正在被改，重跑一次构建。`);
    process.exit(1);
  }
  console.log('冒烟通过');
}

console.log(`\n✓ 完成：${outDir}`);
console.log(`  文件 ${manifest.fileCount} 个 / ${(totalBytes / 1024).toFixed(1)} KB`);
console.log(`  清单 MANIFEST.json + checksums.txt（${sums.length} 条）`);
console.log('\n发布前建议：');
console.log('  node tools\\build-release.mjs --strict        # 隐私扫描必须 0 命中');
console.log('  node tools\\build-release.mjs --verify        # 重算 checksums 校验');
console.log('  node install\\selftest.mjs                    # 在发行包目录里跑，178 项');
if (!includeEval) console.log('  注意：这版没带 tools/eval-set.jsonl，eval.mjs 需要自己的标注集。');
