/**
 * tools/paths.mjs —— 给 tools/ 下的脚本用的纯 JS 路径推导（不 import 任何 .ts）
 *
 * 为什么不能复用 src/paths.ts：Node 24 拒绝为 node_modules 下的文件剥离类型
 * （ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING），而扩展就装在
 * `<Coo>/data/extensions/node_modules/cortico-world-xingtuan/` 里 ——
 * 所以 `node tools\doctor.mjs` 一 import ../src/paths.ts 就崩。
 * 这份逻辑与 src/paths.ts 保持一致，只多了一个 --coo 参数支持。
 *
 * 解析顺序（先命中先用）：
 *   路径本身 = config.json 里 `worlds.xingtuan` 的显式值 > 环境变量 > 默认推导
 *   （运行时 Coo 也是这个优先级；早先只算默认值，导致 doctor 报错路径和实际不一致）
 *   3. 从「当前目录 / 脚本所在目录」往上找 <Coo>/data/home/companion（要求有 workspace）
 *   4. 找不到就返回 null，相关功能降级
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** 从命令行参数里取 --coo <路径>（也认 --cooRoot）。 */
export function cooRootFromArgs(argv = process.argv.slice(2)) {
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--coo' || a === '--cooRoot' || a === '-CooRoot') {
      const v = argv[i + 1];
      if (v && !v.startsWith('-')) return v;
    }
    const m = /^--(?:coo|cooRoot)=(.+)$/.exec(a);
    if (m) return m[1];
  }
  return '';
}

/** <cand> 像个 companion 目录吗：有 workspace 或 config.json 都算（Coo 还没建 workspace 时也别误判）。 */
function looksLikeCompanion(cand) {
  return existsSync(join(cand, 'workspace')) || existsSync(join(cand, 'config.json'));
}

/** 从「某个目录」往上找 <Coo>/data/home/companion。 */
function walkUp(from, limit = 16) {
  let cur = resolve(from);
  for (let i = 0; i < limit; i += 1) {
    for (const cand of [join(cur, 'data', 'home', 'companion'), join(cur, 'home', 'companion')]) {
      if (looksLikeCompanion(cand)) return cand;
    }
    const up = dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return null;
}

export function findCompanionDir(cooRoot = '') {
  const envDir = String(process.env.XINGTUAN_DATA_DIR || '').trim();
  if (envDir && existsSync(envDir)) return resolve(envDir);

  if (cooRoot) {
    const cand = join(resolve(cooRoot), 'data', 'home', 'companion');
    if (looksLikeCompanion(cand) || existsSync(cand)) return cand;
  }

  for (const start of [process.cwd(), HERE]) {
    const hit = walkUp(start);
    if (hit) return hit;
  }
  return null;
}

/** <Coo>/data/home/companion → <Coo>（有 resources/app 才算）。 */
export function cooRootOf(companionDir) {
  if (!companionDir) return null;
  const root = resolve(companionDir, '..', '..', '..');
  return existsSync(join(root, 'resources', 'app')) ? root : null;
}

function envOr(key, fallback) {
  const v = String(process.env[key] || '').trim();
  return v || fallback;
}

/**
 * 读 `worlds.xingtuan`（实际生效的配置）。
 *
 * 为什么需要：扩展运行时用的是 config.json 里的值（Coo 把默认值合并进来），
 * 而 tools/ 之前只算「默认路径」—— 用户在面板里把目录改到别处之后，doctor 还在报默认路径不存在。
 * 这里让工具跟运行时一致：优先级 = config.json 的显式值 > 环境变量 > 默认推导。
 */
function readXingtuanConfig(companion) {
  if (!companion) return null;
  const file = join(companion, 'config.json');
  if (!existsSync(file)) return null;
  try {
    const cfg = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const ft = cfg?.worlds?.xingtuan;
    return {
      present: Boolean(ft),
      enabled: Boolean(ft) && ft.enabled !== false,
      memory: ft?.memory || {},
      emotion: ft?.emotion || {},
      song: ft?.song || {},
    };
  } catch {
    return null;
  }
}

/** 扩展本体装在哪、装没装。 */
function extensionInfo(cooRoot) {
  if (!cooRoot) return { dir: '', installed: false, version: '' };
  const dir = join(cooRoot, 'data', 'extensions', 'node_modules', 'cortico-world-xingtuan');
  let version = '';
  try {
    version = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8').replace(/^\uFEFF/, '')).version || '';
  } catch {
    version = '';
  }
  return { dir, installed: existsSync(dir), version };
}

export function describePaths(opts = {}) {
  const cooRootArg = opts.cooRoot || '';
  const companion = findCompanionDir(cooRootArg);
  const cooRoot = cooRootOf(companion) || (cooRootArg ? resolve(cooRootArg) : null);
  const joinOr = (base, ...rest) => (base ? join(base, ...rest) : '');
  const cfg = readXingtuanConfig(companion);
  const pick = (explicit, fallback) => (explicit && String(explicit).trim()) || fallback;
  const ext = extensionInfo(cooRoot);
  return {
    companionDir: companion || '(未找到)',
    cooRoot: cooRoot || '(未找到)',
    memoryDir: envOr('XINGTUAN_MEMORY_DIR', pick(cfg?.memory?.dir, joinOr(companion, 'workspace', 'memory') || join(process.cwd(), 'data', 'memory'))),
    stateDir: envOr('XINGTUAN_STATE_DIR', joinOr(companion, 'data') || join(process.cwd(), 'data')),
    queueDir: pick(cfg?.song?.queueDir, envOr('XINGTUAN_QUEUE_DIR', joinOr(companion, 'workspace', 'cover-queue'))),
    songbookDir: pick(cfg?.song?.songbookDir, envOr('XINGTUAN_SONGBOOK_DIR', joinOr(companion, 'workspace', 'songbook'))),
    ownerId: String(cfg?.memory?.ownerId || '').trim(),
    xingtuanPresent: Boolean(cfg?.present),
    xingtuanEnabled: Boolean(cfg?.enabled),
    extensionDir: ext.dir,
    extensionInstalled: ext.installed,
    extensionVersion: ext.version,
  };
}
