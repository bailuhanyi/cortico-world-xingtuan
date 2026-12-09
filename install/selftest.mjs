#!/usr/bin/env node
/**
 * selftest.mjs —— 发行包里的自检入口（不需要 Coo，不碰你的记忆库）
 *
 *   node install\selftest.mjs            # 发行包：自动找 ..\extension
 *   node install/selftest.mjs            # 源码仓：自动用仓库根当插件
 *
 * 真正的断言在 <extension>\tools\selftest.mjs 里（161 项），这里只负责：
 *   1. 找到插件本体（发行包 extension\ 或源码仓根）
 *   2. 拒绝对 node_modules 下的副本跑（Node 不给 node_modules 里的 .ts 剥类型，必报
 *      ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING —— 那不是测试失败，是跑错地方了）
 *   3. 切到插件目录再加载，让被测代码的相对路径都对
 *
 * 退出码：0 全过 / 1 有断言失败 / 2 找不到插件或跑错地方
 */
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = resolve(here, '..');

const candidates = [join(pkg, 'extension'), pkg];
const ext = candidates.find(
  (d) => existsSync(join(d, 'package.json')) && existsSync(join(d, 'tools', 'selftest.mjs')),
);

if (!ext) {
  console.error('❌ 找不到插件本体：既没有 ../extension/tools/selftest.mjs，也没有 ../tools/selftest.mjs');
  console.error('   如果在 Coo 的 vendor 目录里跑：请回到解压出来的发行包目录再跑。');
  process.exit(2);
}

const norm = ext.replace(/\\/g, '/').toLowerCase();
if (/\/node_modules\//.test(norm)) {
  console.error('❌ 这里在 node_modules 里面，Node 拒绝为这里的 .ts 剥类型（必报');
  console.error('   ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING）。请回到解压出来的发行包目录再跑：');
  console.error('   node install\\selftest.mjs');
  process.exit(2);
}

process.chdir(ext);
await import(pathToFileURL(join(ext, 'tools', 'selftest.mjs')).href);
