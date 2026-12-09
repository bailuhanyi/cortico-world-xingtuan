/**
 * songbook.ts —— 面板「歌曲库」区的数据面（列表 / 试听 / 删除）。
 *
 * 数据源：`<workspace>/songbook/index.json`，是 cover-queue 的 runner 写出来的成品库
 * （每首歌有成品 wav + 可选纯人声 wav）。0.8.6 之前这里只读；现在多了「删除」：
 * 删条目 + 删文件（runner 启动时会按 *.wav 重新登记，所以**只删索引不删文件等于没删**）。
 *
 * 安全边界：试听只认索引里登记的路径 —— 前端传的是下标，不是路径，
 * 免得面板变成一个「能读整台电脑」的口子。
 *
 * 纯 ESM TypeScript、零依赖（ffmpeg 是可选的外部程序，只在需要压缩试听时调用）。
 */
import { existsSync, readFileSync, statSync, mkdirSync, readdirSync, rmSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** 面板里单首试听的上限：超过就走「压缩试听」（base64 体积会翻 1/3，41MB 的 wav 直接塞给浏览器很慢）。 */
const MAX_AUDIO_MB = 24;
/** 压缩试听的码率：128k 立体声，5 分钟的整首歌约 4MB。 */
const PREVIEW_KBPS = '128k';
const PREVIEW_TIMEOUT_MS = 120_000;

export type SongItem = {
  /** index.json 里的原始下标 —— 试听要用它，别用排序后的位置。 */
  i: number;
  title: string;
  duration: number;
  source: string;
  addedAt: string;
  aliases: string[];
  file: string;
  sizeKB: number;
  hasVocal: boolean;
  vocalKB: number;
  missing: boolean;
  /** 超过面板直传上限 → 试听会先压成 m4a（首次几秒） */
  needsPreview: boolean;
};

export type SongbookList = { dir: string; songs: SongItem[]; error?: string; limitMB: number };

function sizeKBOf(p: string): number {
  try {
    return p && existsSync(p) ? Math.round(statSync(p).size / 1024) : 0;
  } catch {
    return 0;
  }
}

/** 读原始条目；索引不在/坏了就返回空表 + 人话错误，别让面板崩。 */
export function readSongbookRaw(dir: string): { songs: Array<Record<string, unknown>>; error?: string } {
  const idx = dir ? join(dir, 'index.json') : '';
  if (!idx || !existsSync(idx)) return { songs: [], error: '歌曲库还没建（songbook/index.json 不存在）' };
  try {
    const raw = JSON.parse(readFileSync(idx, 'utf8').replace(/^\uFEFF/, '')) as { songs?: unknown };
    const songs = Array.isArray((raw as { songs?: unknown })?.songs) ? ((raw as { songs: Array<Record<string, unknown>> }).songs) : [];
    return { songs };
  } catch (err) {
    return { songs: [], error: `songbook/index.json 读不出来：${(err as Error).message}` };
  }
}

/** 歌曲库清单（按加入时间倒序，保留原始下标）。 */
export function songbookList(dir: string): SongbookList {
  const { songs, error } = readSongbookRaw(dir);
  if (error) return { dir, songs: [], error, limitMB: MAX_AUDIO_MB };
  // runner 会把干声 wav 也当独立歌曲登记一份（标题带 `_纯人声`、时长 0）。
  // 它们其实已经是别的条目的 vocalFile —— 列表只留正主，不然一首歌会占两行。
  const vocalNames = new Set(songs.map((s) => String(s.vocalFile ?? '')).filter(Boolean).map((p) => basename(p)));
  const list: SongItem[] = songs
    .map((s, i) => {
      const file = String(s.file ?? '');
      const vocal = String(s.vocalFile ?? '');
      // 「有没有文件」看存在性，不看 KB —— 极小的文件四舍五入会变成 0 KB，误判成缺失。
      const hasFile = Boolean(file) && existsSync(file);
      const sizeKB = hasFile ? sizeKBOf(file) : 0;
      return {
        i,
        title: String(s.title ?? `歌曲 ${i + 1}`),
        duration: Number(s.duration) || 0,
        source: String(s.source ?? ''),
        addedAt: String(s.addedAt ?? ''),
        aliases: Array.isArray(s.aliases) ? (s.aliases as unknown[]).map(String).slice(0, 3) : [],
        file: file ? basename(file) : '',
        sizeKB,
        hasVocal: Boolean(vocal) && existsSync(vocal),
        vocalKB: vocal && existsSync(vocal) ? sizeKBOf(vocal) : 0,
        missing: !hasFile,
        needsPreview: sizeKB > MAX_AUDIO_MB * 1024,
      };
    })
    .filter((it) => !(it.duration === 0 && /_纯人声\.wav$/i.test(it.file) && vocalNames.has(it.file)));
  list.sort((a, b) => String(b.addedAt).localeCompare(String(a.addedAt)));
  return { dir, songs: list, limitMB: MAX_AUDIO_MB };
}

/**
 * ffmpeg 候选路径（按优先级）。
 *
 * 为什么要有「候选」而不是写死一个：剪映升级后 `Apps\8.9.0.13361\ffmpeg.exe` 会变目录
 * （2026-10-28 就因为这个在 doctor 里红过一次）。顺序：配置 > 环境变量 > PATH > 剪映最新的 Apps 目录。
 */
export function ffmpegCandidates(configured?: string): string[] {
  const out: string[] = [];
  const push = (p: string) => {
    const s = String(p ?? '').trim();
    if (s && !out.includes(s)) out.push(s);
  };
  push(configured ?? '');
  push(process.env.XINGTUAN_FFMPEG ?? '');
  push('ffmpeg');
  try {
    const base = join(process.env.LOCALAPPDATA ?? '', 'JianyingPro', 'Apps');
    if (base && existsSync(base)) {
      // 版本号目录按字符串倒序：8.9.0.13361 > 8.1.x
      for (const d of readdirSync(base).sort().reverse()) {
        const p = join(base, d, 'ffmpeg.exe');
        if (existsSync(p)) push(p);
      }
    }
  } catch {
    /* 没装剪映就只靠 PATH */
  }
  return out;
}

let ffmpegCache: string | null | undefined;

/** 找一个能跑的 ffmpeg：绝对路径看存在性，裸名（PATH）试着跑 `-version`。找不到返回 ''。 */
export async function findFfmpeg(configured?: string): Promise<string> {
  if (ffmpegCache !== undefined && !String(configured ?? '').trim()) return ffmpegCache ?? '';
  for (const cand of ffmpegCandidates(configured)) {
    try {
      if (cand.includes('\\') || cand.includes('/')) {
        if (!existsSync(cand)) continue;
      }
      await run(cand, ['-version'], { timeout: 8000, windowsHide: true });
      if (!String(configured ?? '').trim()) ffmpegCache = cand;
      return cand;
    } catch {
      /* 试下一个 */
    }
  }
  if (!String(configured ?? '').trim()) ffmpegCache = null;
  return '';
}

/** 压缩试听的缓存路径：`<songbook>\.preview\<原名>.m4a`。 */
export function previewFileOf(dir: string, src: string): string {
  return join(dir, '.preview', `${basename(src, extname(src))}.m4a`);
}

/**
 * 取一首歌的音频（成品或干声），返回框架认的二进制信封。
 *
 * 超过 24MB 的原曲（实测「棠梨煎雪」41MB、「腐草为萤」47MB）直接塞给浏览器会很慢，
 * 所以先问 ffmpeg 要一份 128k 的 m4a 缓存到 `.preview\`：首次几秒，之后直接读缓存。
 * 找不到 ffmpeg 时才报错，并在错误里写清怎么补（以前只报「太大了」，用户不知道能怎么办）。
 */
export async function songbookAudio(
  dir: string,
  index: number,
  pure: boolean,
  opts?: { ffmpegPath?: string },
): Promise<{ $binary: { mime: string; base64: string } }> {
  const { songs } = readSongbookRaw(dir);
  const s = songs[Math.trunc(Number(index))];
  if (!s) throw new Error('这首歌不在库里');
  const p = String(pure ? s.vocalFile ?? '' : s.file ?? '');
  if (!p || !existsSync(p)) throw new Error(`音频文件不在了：${p || '(空)'}`);
  const size = statSync(p).size;
  const ext = extname(p).toLowerCase();
  if (size <= MAX_AUDIO_MB * 1024 * 1024) {
    const mime = ext === '.mp3' ? 'audio/mpeg' : ext === '.m4a' ? 'audio/mp4' : 'audio/wav';
    return { $binary: { mime, base64: readFileSync(p).toString('base64') } };
  }

  const ff = await findFfmpeg(opts?.ffmpegPath);
  if (!ff) {
    throw new Error(
      `这首歌 ${Math.round(size / 1048576)} MB，超过面板直传的 ${MAX_AUDIO_MB} MB。`
      + '装个 ffmpeg（或在设置里填 `song.ffmpegPath`）就能在这里听压缩版（128k m4a）。',
    );
  }

  const out = previewFileOf(dir, p);
  let fresh = false;
  try {
    fresh = existsSync(out) && statSync(out).size > 1024 && statSync(out).mtimeMs >= statSync(p).mtimeMs;
  } catch {
    fresh = false;
  }
  if (!fresh) {
    mkdirSync(dirname(out), { recursive: true });
    const part = `${out}.${process.pid}.part.m4a`;
    try {
      await run(ff, ['-y', '-v', 'error', '-i', p, '-vn', '-c:a', 'aac', '-b:a', PREVIEW_KBPS, '-ac', '2', part], {
        timeout: PREVIEW_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
      });
      // Windows 上 rename 覆盖已存在文件会失败：先删旧的再改名（并发双击最多浪费一次转码）
      rmSync(out, { force: true });
      renameSync(part, out);
    } catch (err) {
      rmSync(part, { force: true });
      throw new Error(`压缩试听失败：${(err as Error).message}`);
    }
  }
  const outSize = statSync(out).size;
  if (outSize > MAX_AUDIO_MB * 1024 * 1024) {
    throw new Error(`压缩后还是 ${Math.round(outSize / 1048576)} MB，超过面板上限`);
  }
  return { $binary: { mime: 'audio/mp4', base64: readFileSync(out).toString('base64') } };
}

/** 删除结果：面板只认这几个字段，失败也给一句人话。 */
export type SongDeleteResult = {
  ok: boolean;
  title: string;
  removedEntries: number;
  deletedFiles: string[];
  keptFiles: string[];
  freedKB: number;
  message: string;
  error?: string;
};

/**
 * 从歌曲库删掉一首歌（0.8.6）。
 *
 * 为什么不能只删索引：runner 启动时会 `seedSongbook()` 扫 `*.wav` 重新登记，
 * 只删条目下次开 runner 又回来了。所以这里的动作是「删条目 + 删文件」。
 *
 * 边界：
 * - 只删**索引里登记过**的路径，且必须在 songbook 目录内（越界一律不删，报 keptFiles）；
 * - 只要还有别的条目引用同一个文件（共享干声），那个文件就不删；
 * - `_纯人声` 影子条目（runner 自动登记的）跟着它对应的正主一起删。
 */
export function songbookDelete(dir: string, index: number): SongDeleteResult {
  const base: SongDeleteResult = {
    ok: false, title: '', removedEntries: 0, deletedFiles: [], keptFiles: [], freedKB: 0, message: '',
  };
  if (!dir) return { ...base, error: '歌曲库目录没配置' };
  const idxFile = join(dir, 'index.json');
  if (!existsSync(idxFile)) return { ...base, error: '歌曲库还没建（songbook/index.json 不存在）' };

  let full: Record<string, unknown>;
  try {
    full = JSON.parse(readFileSync(idxFile, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
  } catch (err) {
    return { ...base, error: `songbook/index.json 读不出来：${(err as Error).message}` };
  }
  const songs = Array.isArray(full.songs) ? (full.songs as Array<Record<string, unknown>>) : [];
  const at = Math.trunc(Number(index));
  const target = songs[at];
  if (!target) return { ...base, error: `没有第 ${at} 首（索引可能刚被刷新，重开歌曲库再试）` };

  const root = resolve(dir).toLowerCase();
  const norm = (p: string) => resolve(p).toLowerCase();
  const inside = (p: string) => {
    const r = norm(p);
    return r === root || r.startsWith(root.endsWith(sep) ? root : root + sep);
  };
  const abs = (p: unknown) => {
    const s = String(p ?? '').trim();
    if (!s) return '';
    return isAbsolute(s) ? s : join(dir, s);
  };

  const files = [abs(target.file), abs(target.vocalFile)].filter(Boolean);
  const fileKeys = new Set(files.map(norm));

  // 要移除的条目：正主 + 同一个文件的重复条目 + 它的「_纯人声」影子条目
  const remove = new Set<number>([at]);
  songs.forEach((s, j) => {
    const f = abs(s.file);
    if (f && fileKeys.has(norm(f))) remove.add(j);
  });

  // 留下的条目还引用着哪些文件：共享的干声不能删
  const stillUsed = new Set<string>();
  songs.forEach((s, j) => {
    if (remove.has(j)) return;
    for (const k of ['file', 'vocalFile'] as const) {
      const f = abs(s[k]);
      if (f) stillUsed.add(norm(f));
    }
  });

  const deletedFiles: string[] = [];
  const keptFiles: string[] = [];
  let freedKB = 0;
  for (const f of files) {
    if (stillUsed.has(norm(f))) { keptFiles.push(basename(f)); continue; }
    if (!inside(f)) { keptFiles.push(basename(f)); continue; } // 索引里指到库外的，绝不删
    const existed = existsSync(f);
    const kb = existed ? sizeKBOf(f) : 0;
    try {
      rmSync(f, { force: true });
    } catch {
      keptFiles.push(basename(f));
      continue;
    }
    if (existed) { freedKB += kb; deletedFiles.push(basename(f)); }
    // 试听缓存顺手清掉（.preview/<原名>.m4a）
    try {
      const pv = previewFileOf(dir, f);
      if (existsSync(pv)) { freedKB += sizeKBOf(pv); rmSync(pv, { force: true }); }
    } catch { /* 缓存删不掉不影响主流程 */ }
  }

  const rest = songs.filter((_, j) => !remove.has(j));
  const tmp = `${idxFile}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeFileSync(tmp, JSON.stringify({ ...full, songs: rest }, null, 2), 'utf8');
    renameSync(tmp, idxFile);
  } catch (err) {
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
    return { ...base, title: String(target.title ?? ''), error: `索引写不回去：${(err as Error).message}` };
  }

  const title = String(target.title ?? '').replace(/_纯人声$/, '') || `第 ${at + 1} 首`;
  const mb = freedKB >= 1024 ? `${(freedKB / 1024).toFixed(1)} MB` : `${freedKB} KB`;
  const parts = [
    `已删除《${title}》`,
    `${remove.size} 条记录`,
    deletedFiles.length ? `删了 ${deletedFiles.length} 个文件（${mb}）` : '文件本来就不在',
  ];
  if (keptFiles.length) parts.push(`保留 ${keptFiles.join('、')}（还在被别的条目引用或不在库目录内）`);
  return {
    ok: true,
    title,
    removedEntries: remove.size,
    deletedFiles,
    keptFiles,
    freedKB,
    message: parts.join('，'),
  };
}
