#!/usr/bin/env node
/**
 * fix-ps1-bom.mjs —— 给 .ps1 补 UTF-8 BOM（2026-10-30，从记忆星团 1.0 的 tools/ 里学来的）
 *
 * 为什么需要它：
 *   Windows PowerShell 5.1 读**没有 BOM 的 UTF-8 脚本**时会按系统 ANSI 代码页解码，
 *   文件里的中文全变乱码，然后 `"字符串"` 的引号被吃掉 → 报「字符串缺少终止符」，
 *   一行都不执行。这个坑我们自己踩了三次（install.ps1 一次、两个分析脚本、deploy 脚本）。
 *
 *   PowerShell 7（pwsh）默认认 UTF-8，所以只对 5.1 有影响 —— 但 Coo 用户点右键「用 PowerShell 运行」
 *   拿到的是 5.1，所以 .ps1 一律要有 BOM。
 *
 * 用法：
 *   node tools\fix-ps1-bom.mjs                  # 修当前目录下所有 .ps1（递归）
 *   node tools\fix-ps1-bom.mjs --check          # 只检查，缺 BOM 就 exit 1
 *   node tools\fix-ps1-bom.mjs 路径1 路径2       # 只处理指定文件/目录
 */
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const argv = process.argv.slice(2);
const checkOnly = argv.includes('--check');
const targets = argv.filter((a) => !a.startsWith('--'));
if (!targets.length) targets.push('.');

/** 递归收集 .ps1。 */
function collect(p, out = []) {
  let st;
  try {
    st = statSync(p);
  } catch {
    return out;
  }
  if (st.isDirectory()) {
    for (const name of readdirSync(p)) {
      if (name === 'node_modules' || name === '.git' || name === 'vendor') continue;
      collect(join(p, name), out);
    }
  } else if (extname(p).toLowerCase() === '.ps1') {
    out.push(p);
  }
  return out;
}

const files = [];
for (const t of targets) collect(t, files);
if (!files.length) {
  console.log('没有找到 .ps1 文件。');
  process.exit(0);
}

let fixed = 0;
let missing = 0;
for (const f of files) {
  const buf = readFileSync(f);
  const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  if (hasBom) {
    console.log(`ok    ${f}`);
    continue;
  }
  missing += 1;
  if (checkOnly) {
    console.log(`缺BOM ${f}  → 跑 node tools/fix-ps1-bom.mjs 修`);
    continue;
  }
  // 确认是 UTF-8 文本再加 BOM：不是合法 UTF-8 就跳过（别把别的编码搞坏）
  const text = buf.toString('utf8');
  if (Buffer.from(text, 'utf8').compare(buf) !== 0) {
    console.log(`跳过  ${f}  （不是 UTF-8，先转编码再加 BOM）`);
    continue;
  }
  writeFileSync(f, Buffer.concat([BOM, buf]));
  console.log(`补BOM ${f}`);
  fixed += 1;
}

console.log(`\n共 ${files.length} 个 .ps1：补了 ${fixed} 个，缺 BOM ${missing} 个${checkOnly ? '（--check 模式，没写文件）' : ''}。`);
process.exit(checkOnly && missing > 0 ? 1 : 0);
