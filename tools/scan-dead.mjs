/**
 * scan-dead.mjs —— 找「导出了但没人用」的符号（只读，不改任何文件）
 * 用法：node xingtuan\tools\scan-dead.mjs
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// 注意：不能拿 import.meta.url 的 pathname 直接拼路径 —— 目录里带空格时它会是 %20，
// Windows 下会 ENOENT（2026-10-30 实测踩到）。统一走 fileURLToPath。
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
function walk(d, out = []) {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(ts|mjs)$/.test(n)) out.push(p);
  }
  return out;
}

const files = [...walk(join(ROOT, 'src')), ...walk(join(ROOT, 'tools'))];
const texts = new Map(files.map((f) => [f, readFileSync(f, 'utf8')]));
const srcFiles = files.filter((f) => f.includes('src'));

const exportsById = new Map();
for (const f of srcFiles) {
  const t = texts.get(f);
  for (const m of t.matchAll(/^export (?:async )?(?:function|const|type|interface|class) (\w+)/gm)) {
    exportsById.set(m[1], f);
  }
  for (const m of t.matchAll(/^export \{([^}]+)\}/gm)) {
    for (const n of m[1].split(',')) {
      const k = n.trim().split(/\s+as\s+/).pop();
      if (k) exportsById.set(k, f);
    }
  }
}

const rows = [];
for (const [name, file] of exportsById) {
  const re = new RegExp('\\b' + name + '\\b', 'g');
  let uses = 0;
  for (const [f, t] of texts) {
    if (f === file) continue;
    uses += (t.match(re) || []).length;
  }
  const selfCount = (texts.get(file).match(re) || []).length - 1;
  rows.push({
    name,
    file: file.slice(ROOT.length).replace(/\\/g, '/'),
    outside: uses,
    inside: Math.max(0, selfCount),
  });
}

const dead = rows.filter((r) => r.outside === 0 && r.inside === 0);
const local = rows.filter((r) => r.outside === 0 && r.inside > 0);

console.log('=== 完全没人用的导出（别处 0 次、同文件也没再用）===');
if (!dead.length) console.log('  (无)');
for (const r of dead) console.log(`  ${r.file.padEnd(24)} ${r.name}`);

console.log('\n=== 导出了、但只有自己文件在用（外面没人 import）===');
for (const r of local.sort((a, b) => a.file.localeCompare(b.file))) {
  console.log(`  ${r.file.padEnd(24)} ${r.name}`);
}
console.log(`\n统计：${exportsById.size} 个导出，${dead.length} 个完全没用，${local.length} 个只自用。`);
