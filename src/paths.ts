/**
 * paths.ts —— 所有默认路径都在这里算出来，源码里不再出现某台机器的绝对路径。
 *
 * 解析顺序（先命中先用）：
 *   1. 环境变量覆盖：XINGTUAN_DATA_DIR（直接指到 companion 目录）、XINGTUAN_MEMORY_DIR、
 *      XINGTUAN_STATE_DIR、XINGTUAN_QUEUE_DIR、XINGTUAN_SONGBOOK_DIR
 *   2. 从本文件所在目录往上找 Coo 数据目录：谁的机器都能找到 `<Coo>/data/home/companion`
 *   3. 实在找不到就给空串 —— 相关功能自己降级（点歌不可用，记忆退到进程工作目录下 data/memory），
 *      但不会因为路径不存在把整个扩展拖崩。
 */
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * 往上找 Coo 的 companion 目录。部署后扩展在
 * `<Coo>/data/extensions/node_modules/.pnpm/.../node_modules/cortico-world-xingtuan/src`，
 * 插件市场装上后是 `<Coo>/data/extensions/node_modules/cortico-world-xingtuan/src`，
 * 两种都能在十几层内碰到 `<Coo>`，在那里断言 `data/home/companion` 是否存在。
 */
export function findCompanionDir(from: string = HERE): string | null {
  const envDir = String(process.env.XINGTUAN_DATA_DIR || '').trim();
  if (envDir && existsSync(envDir)) return resolve(envDir);

  // 有 workspace 或 config.json 都算 companion（Coo 还没建 workspace 时别误判成「找不到」）
  const looksLike = (cand: string): boolean => existsSync(join(cand, 'workspace')) || existsSync(join(cand, 'config.json'));

  let cur = resolve(from);
  for (let i = 0; i < 16; i += 1) {
    for (const cand of [join(cur, 'data', 'home', 'companion'), join(cur, 'home', 'companion')]) {
      if (looksLike(cand)) return cand;
    }
    const up = dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return null;
}

/** `<Coo>/data/home/companion` → `<Coo>`；不是这种结构就返回 null。 */
export function cooRootOf(companionDir: string | null): string | null {
  if (!companionDir) return null;
  const root = resolve(companionDir, '..', '..', '..');
  return existsSync(join(root, 'resources', 'app')) ? root : null;
}

const COMPANION = findCompanionDir();
const COO_ROOT = cooRootOf(COMPANION);

function envOr(key: string, fallback: string): string {
  const v = String(process.env[key] || '').trim();
  return v || fallback;
}

function joinOr(base: string | null, ...rest: string[]): string {
  return base ? join(base, ...rest) : '';
}

/** 记忆库目录（内含 entries.jsonl / emotions.jsonl / 日期子目录的 md）。 */
export const DEFAULT_MEMORY_DIR = envOr(
  'XINGTUAN_MEMORY_DIR',
  joinOr(COMPANION, 'workspace', 'memory') || join(process.cwd(), 'data', 'memory'),
);

/**
 * 扩展自己的小状态文件目录（归档游标 `xingtuan-archive.json` 等）。
 *
 * ⚠️ 这个默认值**必须保持 `<companion>/data`**：0.5.5 之前它算的是 `dirname(sticker.indexFile)`，
 * 也就是同一个目录。表情包删掉后如果换了位置，归档游标会从 0 重新扫一遍 → 把历史消息再追加一遍。
 */
export const DEFAULT_STATE_DIR = envOr(
  'XINGTUAN_STATE_DIR',
  joinOr(COMPANION, 'data') || join(process.cwd(), 'data'),
);

/**
 * 翻唱队列目录（cover-queue runner 盯的那个目录）。
 * 跟记忆目录同级：`<Coo>\data\home\companion\workspace\cover-queue`。
 * runner 也可配置同时盯本地开发副本目录，两个目录写哪个都收。
 */
export const DEFAULT_QUEUE_DIR = envOr(
  'XINGTUAN_QUEUE_DIR',
  joinOr(COMPANION, 'workspace', 'cover-queue') || join(process.cwd(), 'data', 'cover-queue'),
);

/** 成品歌单目录（songbook/index.json + wav）。 */
export const DEFAULT_SONGBOOK_DIR = envOr(
  'XINGTUAN_SONGBOOK_DIR',
  joinOr(COMPANION, 'workspace', 'songbook') || join(process.cwd(), 'data', 'songbook'),
);

/** 给「诊断/首启」用：一次把这些路径的解析结果摊开，方便用户自己核对。 */
export function describePaths(): Record<string, string> {
  return {
    companionDir: COMPANION || '(未找到)',
    cooRoot: COO_ROOT || '(未找到)',
    memoryDir: DEFAULT_MEMORY_DIR,
    stateDir: DEFAULT_STATE_DIR,
    queueDir: DEFAULT_QUEUE_DIR,
    songbookDir: DEFAULT_SONGBOOK_DIR,
  };
}
