/**
 * backup.ts —— 记忆库每日备份（外置到别的盘，防 Coo 升级/重装/误删把记忆带走）。
 *
 * 做法：每天一份快照，目录是 `<备份根>\<YYYY-MM-DD>\`，整份复制记忆目录
 * （entries.jsonl + 每天的归档 md + 别名/增量/命中等小文件）。
 * 同一天已经备份过就跳过；超过 keepDays 的旧快照自动删。
 *
 * 为什么按「天」而不是每次变更都备份：记忆库每天都在长，按天快照足够回滚到任意一天，
 * 也不会因为频闪写盘把 SSD 写坏。
 *
 * 只用 node 内置模块，可单测（selftest 用临时目录跑）。
 */
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

/**
 * 不进快照的东西（v0.7.3）：`exports/` 是「导出的记忆快照」，随时可以再导一次，
 * 跟着每天整份复制只会让备份越滚越大（尤其导入/换机时）。
 * 注：`governance.db-wal` 不排除 —— 单跑 backup.mjs 时没有 checkpoint，排掉它就丢最近事务。
 */
const BACKUP_SKIP = new Set(['exports']);

export type BackupResult =
  | { ok: true; skipped: false; dir: string; date: string; entries: number; files: number; pruned: string[] }
  | { ok: true; skipped: true; dir: string; date: string }
  | { ok: false; error: string };

/** 本地时区的 YYYY-MM-DD（别用 toISOString，凌晨会差一天）。 */
export function localDay(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 数一份 entries.jsonl 里有多少条有效 JSON 行（坏了就跳过，不中断备份）。 */
function countEntries(text: string): number {
  let n = 0;
  for (const line of text.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try { JSON.parse(s); n += 1; } catch { /* 坏行跳过 */ }
  }
  return n;
}

/** 递归数文件个数（写进 manifest，后面核对用）。 */
async function countFiles(dir: string): Promise<number> {
  let n = 0;
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) n += await countFiles(p);
    else n += 1;
  }
  return n;
}

/**
 * 跑一次每日备份。
 * @returns skipped=true 表示「今天已经备份过」，不是错误。
 */
export async function backupDaily(opts: {
  sourceDir: string;
  backupDir: string;
  keepDays?: number;
  now?: Date;
}): Promise<BackupResult> {
  const sourceDir = String(opts.sourceDir || '').trim();
  const backupDir = String(opts.backupDir || '').trim();
  const keepDays = Math.max(0, Math.min(3650, Number(opts.keepDays ?? 30) || 0));
  const now = opts.now ?? new Date();
  const date = localDay(now);

  if (!sourceDir) return { ok: false, error: '记忆目录没配（worlds.xingtuan.memory.dir 是空的）' };
  if (!backupDir) return { ok: false, error: '备份目录没配（worlds.xingtuan.memory.backup.dir 是空的）' };

  try {
    const st = await stat(sourceDir);
    if (!st.isDirectory()) return { ok: false, error: `记忆目录不是文件夹：${sourceDir}` };
  } catch {
    return { ok: false, error: `记忆目录不存在：${sourceDir}` };
  }

  let targetExists = false;
  try {
    await mkdir(backupDir, { recursive: true });
    await stat(join(backupDir, date));
    targetExists = true;
  } catch {
    targetExists = false;
  }

  /** 清掉超过保留期的旧快照（只认 YYYY-MM-DD 目录，别误删备份根里的其它文件）。 */
  const prune = async (): Promise<string[]> => {
    const pruned: string[] = [];
    if (keepDays <= 0) return pruned;
    const cutoffDay = localDay(new Date(now.getTime() - keepDays * 86400000));
    for (const name of await readdir(backupDir)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(name)) continue;
      if (name < cutoffDay) {
        await rm(join(backupDir, name), { recursive: true, force: true });
        pruned.push(name);
      }
    }
    return pruned;
  };

  // 今天已经有一份了：顺手把过期快照清掉，然后跳过（重启一百次也只备一份）
  if (targetExists) {
    try { await prune(); } catch { /* 清理失败不影响今天已有的快照 */ }
    return { ok: true, skipped: true, dir: join(backupDir, date), date };
  }

  const target = join(backupDir, date);
  try {
    // 先复制到临时目录再改名：中途失败不会留下半份「今天的快照」
    const tmp = join(backupDir, `.tmp-${date}-${process.pid}`);
    await rm(tmp, { recursive: true, force: true });
    // 只跳过顶层 exports\：它在记忆目录第一层，basename 判等即可
    await cp(sourceDir, tmp, {
      recursive: true,
      filter: (src: string) => !BACKUP_SKIP.has(basename(src)),
    });

    let entries = 0;
    try {
      entries = countEntries(await readFile(join(tmp, 'entries.jsonl'), 'utf8'));
    } catch {
      entries = 0; // 还没生成 entries.jsonl 也算成功快照（空库）
    }
    const files = await countFiles(tmp);
    await writeFile(
      join(tmp, 'manifest.json'),
      JSON.stringify({
        date,
        at: now.toISOString(),
        source: sourceDir,
        entries,
        files,
        note: '记忆星团记忆库每日快照。恢复：把这一天的文件覆盖回 worlds.xingtuan.memory.dir。',
      }, null, 2) + '\n',
      'utf8',
    );
    await rm(target, { recursive: true, force: true });
    await cp(tmp, target, { recursive: true });
    await rm(tmp, { recursive: true, force: true });

    const pruned = await prune();
    return { ok: true, skipped: false, dir: target, date, entries, files, pruned };
  } catch (err) {
    return { ok: false, error: `备份失败：${(err as Error).message}` };
  }
}

/** 读备份根目录里最新的快照日期（面板/灯用）。 */
export async function latestBackupDay(backupDir: string): Promise<string> {
  try {
    const days = (await readdir(String(backupDir || '')))
      .filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n))
      .sort();
    return days[days.length - 1] || '';
  } catch {
    return '';
  }
}

/** 备份根目录的说明文件（第一次备份时写，已有就不动）。 */
export async function ensureBackupReadme(backupDir: string): Promise<void> {
  const p = join(backupDir, 'README.txt');
  try { await stat(p); return; } catch { /* 没有就写 */ }
  await mkdir(backupDir, { recursive: true }).catch(() => undefined);
  await writeFile(
    p,
    [
      '这是记忆星团记忆库的外置备份。',
      '',
      '每天一份：<YYYY-MM-DD>\\ 就是那天记忆库的完整副本。',
      '  entries.jsonl      一行一条记忆（可 grep / 手改）',
      '  governance.db      出处存档（原文 / 版本历史 / 审核日志）',
      '  <日期>\\*.md        那天的群聊/私聊归档（记忆就是从这里抽的）',
      '  manifest.json      那天复制了多少条、什么时候复制的',
      '',
      '注意：exports\\ 不备份（导出的 sqlite/md 随时可以再导一次，不必每天整份复制）。',
      '',
      '恢复办法：把某一天的文件夹内容覆盖回 Coo 的',
      '  <Coo>\\data\\home\\companion\\workspace\\memory\\',
      '然后重启 Coo。',
      '',
      `保留天数：由 worlds.xingtuan.memory.backup.keepDays 控制（默认 30 天）。`,
      '备份实现：fishfix\\src\\memory\\backup.ts（Coo 里每天自动跑一次）；',
      '也可以手动跑 node fishfix\\tools\\backup.mjs。',
      '',
    ].join('\n'),
    'utf8',
  );
}
