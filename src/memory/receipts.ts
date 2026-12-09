/** 增量留存宿主工具回执；模型参数里的 taskRef 不作为已验证任务关联。 */
import { existsSync, readdirSync, statSync, readFileSync, writeFileSync, openSync, readSync, closeSync } from 'node:fs';
import { join } from 'node:path';

export type StoredReceipt = {
  ref: string; run: string; callId: string; seq: number; tool: string; at: string;
  callState: 'returned' | 'failed'; taskOutcome: 'unknown'; taskRef: null;
  text: string; truncated: boolean; declaredChars: number | null;
};

export function toolReceiptOf(value: unknown, run: string): StoredReceipt | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const callId = typeof row.call === 'string' ? row.call : '';
  const seq = Number(row.seq);
  if (!run || !Number.isSafeInteger(seq) || seq < 1 || typeof row.tool !== 'string' || !row.tool || typeof row.receipt !== 'string') return null;
  const declaredChars = typeof row.chars === 'number' && Number.isFinite(row.chars) ? row.chars : null;
  const text = row.receipt.slice(0, 600);
  return {
    ref: `tool:${run}:${callId || `seq:${seq}`}`, run, callId, seq, tool: row.tool, at: String(row.ts ?? ''),
    callState: row.failed === true ? 'failed' : 'returned', taskOutcome: 'unknown', taskRef: null,
    text, declaredChars, truncated: declaredChars === null || declaredChars > text.length || row.receipt.length > text.length,
  };
}

export type BiliEntity = {
  bv: string; at: string; title?: string; author?: string; duration?: string;
  source: { tool: string; ts: string; failed?: boolean; receipt: string; args: Record<string, string | number> };
};

export function extractBiliEntity(value: unknown, run: string): BiliEntity | null {
  if (!run || !value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (row.failed === true || typeof row.receipt !== 'string' || !row.receipt.trim()) return null;
  if (typeof row.ts !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/.test(row.ts) || !Number.isFinite(Date.parse(row.ts))) return null;
  if (!['video_probe', 'bili_video', 'bili_watchlist'].includes(String(row.tool))) return null;
  const args: Record<string, string | number> = {};
  if (row.args && typeof row.args === 'object') {
    for (const key of ['action', 'video', 'part', 'title', 'author']) {
      const field = (row.args as Record<string, unknown>)[key];
      if (typeof field === 'string' || (key === 'part' && typeof field === 'number' && Number.isFinite(field))) args[key] = field;
    }
  }
  const receipt = row.receipt;
  const clean = (field: string | undefined) => field?.replace(/\s+/g, ' ').trim() || undefined;
  const field = (name: string) => clean(new RegExp(`(?:^|\\n)\\s*${name}:\\s*([^\\r\\n]+)`).exec(receipt)?.[1]);
  let bv: string | undefined;
  let title: string | undefined;
  let author: string | undefined;
  let duration: string | undefined;
  if (row.tool === 'video_probe') {
    bv = /\bid="(BV[0-9A-Za-z]{10})"/.exec(receipt)?.[1];
    title = field('title');
    author = field('author');
    duration = field('time');
  } else if (row.tool === 'bili_video') {
    bv = /\bid=(BV[0-9A-Za-z]{10})(?![0-9A-Za-z])/.exec(receipt)?.[1];
    const heading = /《([^\r\n]+?)》\s*·\s*([^\r\n·]+)/.exec(receipt);
    title = clean(heading?.[1]);
    author = clean(heading?.[2]);
    duration = clean(/时长[：: ]+([^\r\n·]+)/.exec(receipt)?.[1]);
  } else {
    if (args.action !== 'add' && args.action !== 'done') return null;
    if (/没找到|未找到|找不到|不存在|未命中|失败|错误|无法|未添加|未加入|未完成|未标记/i.test(receipt)) return null;
    bv = /\b(BV[0-9A-Za-z]{10})\b/.exec(receipt)?.[1];
    const video = String(args.video ?? '').trim();
    bv ??= /^(BV[0-9A-Za-z]{10})$/.exec(video)?.[1]
      ?? /^https?:\/\/(?:www\.)?bilibili\.com\/video\/(BV[0-9A-Za-z]{10})(?:[/?#]|$)/.exec(video)?.[1];
    title = clean(/《([^\r\n]+?)》/.exec(receipt)?.[1]) ?? clean(typeof args.title === 'string' ? args.title : undefined);
    author = field('author') ?? clean(/UP主[：:]\s*([^\r\n·]+)/.exec(receipt)?.[1])
      ?? clean(typeof args.author === 'string' ? args.author : undefined);
  }
  if (!bv) return null;
  return { bv, at: row.ts, ...(title ? { title } : {}), ...(author ? { author } : {}), ...(duration ? { duration } : {}),
    source: { tool: String(row.tool), ts: row.ts, ...(typeof row.failed === 'boolean' ? { failed: row.failed } : {}), receipt, args } };
}

/** 每次至多处理两个 run、每个至多 1MiB；保存成功后才推进偏移，失败下次重试。 */
export function harvestToolReceipts(runsDir: string, stateFile: string, save: (row: StoredReceipt, entity: BiliEntity | null) => void): number {
  if (!existsSync(runsDir)) return 0;
  let state: Record<string, number> = {};
  try { state = JSON.parse(readFileSync(stateFile, 'utf8')); } catch { /* 首次启动 */ }
  if (!state || typeof state !== 'object' || Array.isArray(state)) state = {};
  const files = readdirSync(runsDir).map((run) => ({ run, file: join(runsDir, run, 'toolcalls.jsonl') }))
    .filter((item) => existsSync(item.file)).map((item) => ({ ...item, mtime: statSync(item.file).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime).slice(0, 2).reverse();
  let saved = 0;
  for (const { run, file } of files) {
    const size = statSync(file).size;
    const known = Number(state[run]);
    const offset = Number.isSafeInteger(known) && known >= 0 && known <= size ? known : 0;
    const length = Math.min(1024 * 1024, size - offset);
    if (!length) continue;
    const buffer = Buffer.alloc(length);
    const fd = openSync(file, 'r');
    let bytes = 0;
    try { bytes = readSync(fd, buffer, 0, length, offset); } finally { closeSync(fd); }
    const cut = buffer.subarray(0, bytes).lastIndexOf(10);
    if (cut < 0) continue;
    const complete = buffer.subarray(0, cut + 1).toString('utf8');
    for (const line of complete.split('\n')) {
      if (!line.trim()) continue;
      let parsed: unknown;
      try { parsed = JSON.parse(line); } catch { continue; }
      const receipt = toolReceiptOf(parsed, run);
      if (receipt) { save(receipt, extractBiliEntity(parsed, run)); saved++; }
    }
    state[run] = offset + cut + 1;
  }
  writeFileSync(stateFile, JSON.stringify(state), 'utf8');
  return saved;
}
