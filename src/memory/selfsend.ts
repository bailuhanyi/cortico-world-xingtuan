/**
 * selfsend.ts —— 把「她在聊天里发出去的话」捞回来归档（2026-11-07）。
 *
 * 为什么要有它：事件库里她的发言只有桌宠气泡（`desktop-pet.self` + `kind:'say'`），
 * QQ 的 `qq_send` 只留一条 `kind:'activity'`（「做了:qq_send」），正文不在事件里。
 * 于是交接一清上下文，她的说话方式就没有任何来源可以接回来 —— 记忆库里也只有主人说的话。
 *
 * 正文在哪：`<数据目录>\runs\<run>\toolcalls.jsonl`，每行一次工具调用的 `ts / tool / args`。
 * 这里只读这份 append-only 的日志，按 tool 名挑出她自己发出去的正文。
 *
 * 增量：`.selfsend-state.json` 存「每个 run 文件读到第几个字节」+ 最近 600 条指纹。
 * 文件被重写/截短（offset > size）时从 0 重读，靠指纹挡重复。
 * 第一次启用只读最近两个 run，不把历史全灌进来。
 */

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type SelfSendConfig = {
  /** 关掉就完全不做（默认 true） */
  enabled: boolean;
  /** 从哪些工具里取她的正文，逗号分隔（默认 `qq_send`） */
  tools: string;
  /** 最多看最近几个 run 文件（默认 2，跨 run 切换时不丢尾巴） */
  maxRuns: number;
  /** 清理后太短的不算（默认 4） */
  minChars: number;
};

export const SELFSEND_DEFAULTS: SelfSendConfig = {
  enabled: true,
  tools: 'qq_send',
  maxRuns: 2,
  minChars: 4,
};

export type SelfSendPick = {
  ts: string;
  text: string;
  /** 发到哪儿（`private:100000001` / `group:...`），只留作追溯 */
  to: string;
  run: string;
  seq: number;
  callId?: string;
  tool?: string;
};

type SelfSendState = {
  files: Record<string, number>;
  seen: string[];
};

/** 去掉表情包/图片占位和桌宠动作标记，留下人话。 */
export function selfSendText(args: Record<string, unknown> | null | undefined): string {
  const raw = args && typeof args === 'object'
    ? String(args.text ?? args.content ?? args.message ?? '')
    : '';
  return raw
    .replace(/\[表情包:[^\]]*\]/g, ' ')
    .replace(/\[图片[^\]]*\]/g, ' ')
    // 桌宠气泡的动作/表情标记：`<眨眼>` 这类，到了聊天正文里只会原样显示
    .replace(/<[^<>]{1,12}>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 增量读 `runs\*\toolcalls.jsonl`，返回还没归档过的「她发出去的话」。
 * 顺带把读到的位置写回 `statePath`（调用方不用管）。
 */
export function harvestSelfSends(
  runsDir: string,
  statePath: string,
  cfg: Partial<SelfSendConfig> = {},
): SelfSendPick[] {
  const c: SelfSendConfig = { ...SELFSEND_DEFAULTS, ...cfg };
  if (!c.enabled) return [];
  const tools = new Set(
    String(c.tools || SELFSEND_DEFAULTS.tools)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  if (!tools.size) return [];

  let found: Array<{ file: string; run: string; mtime: number }> = [];
  try {
    for (const name of readdirSync(runsDir)) {
      const file = join(runsDir, name, 'toolcalls.jsonl');
      if (!existsSync(file)) continue;
      try {
        found.push({ file, run: name, mtime: statSync(file).mtimeMs });
      } catch {
        /* 单个 run 读不到就跳过 */
      }
    }
  } catch {
    return [];
  }
  if (!found.length) return [];
  found.sort((a, b) => b.mtime - a.mtime);

  let state: SelfSendState = { files: {}, seen: [] };
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf8') || '{}') as Partial<SelfSendState>;
    state = {
      files: parsed && typeof parsed.files === 'object' && parsed.files ? parsed.files : {},
      seen: Array.isArray(parsed?.seen) ? parsed.seen.map(String) : [],
    };
  } catch {
    /* 没有状态就从第一次开始 */
  }
  const known = Object.keys(state.files);
  // 第一次只从最近的 maxRuns 个 run 开始（刚交接完也不会漏掉上一段）；
  // 之后按 maxRuns 往前看，已经在读的旧文件继续读完
  const limit = Math.max(1, Number(c.maxRuns) || 2);
  let files = known.length
    ? found.filter((f, i) => i < limit || known.includes(f.file))
    : found.slice(0, limit);
  // 从旧到新处理，跨 run 的顺序才跟真实时间一致
  files = files.slice().sort((a, b) => a.mtime - b.mtime);

  const picked: SelfSendPick[] = [];
  const seen = new Set(state.seen);
  for (const ent of files) {
    let buf: Buffer;
    try {
      buf = readFileSync(ent.file);
    } catch {
      continue;
    }
    let offset = Number(state.files[ent.file] ?? 0) || 0;
    if (offset < 0 || offset > buf.length) offset = 0;
    const chunk = buf.subarray(offset).toString('utf8');
    // 只吃完整的行：最后一截可能正写到一半，留到下一轮
    const cut = chunk.lastIndexOf(String.fromCharCode(10));
    if (cut < 0) continue;
    const body = chunk.slice(0, cut + 1);
    for (const line of body.split(String.fromCharCode(10))) {
      if (!line.trim()) continue;
      let row: { ts?: unknown; tool?: unknown; args?: unknown; seq?: unknown; call?: unknown };
      try {
        row = JSON.parse(line) as typeof row;
      } catch {
        continue;
      }
      const tool = String(row?.tool ?? '');
      if (!tools.has(tool)) continue;
      const args = row?.args && typeof row.args === 'object' ? (row.args as Record<string, unknown>) : {};
      const text = selfSendText(args);
      if (text.length < Math.max(1, Number(c.minChars) || 4)) continue;
      const ts = String(row?.ts ?? '');
      const hash = `${ts}|${text}`;
      if (seen.has(hash)) continue;
      seen.add(hash);
      picked.push({ ts, text, to: String(args.to ?? ''), run: ent.run, seq: Number(row?.seq ?? 0), callId: typeof row.call === 'string' ? row.call : '', tool });
    }
    state.files[ent.file] = offset + Buffer.byteLength(body, 'utf8');
  }

  state.seen = [...seen].slice(-600);
  // 状态里只留还在的 run 文件，别无限长
  const alive = new Set(found.map((f) => f.file));
  state.files = Object.fromEntries(Object.entries(state.files).filter(([f]) => alive.has(f)));
  try {
    writeFileSync(statePath, JSON.stringify(state), 'utf8');
  } catch {
    /* 状态写不下去：下一轮会重读，靠 seen 指纹挡重复 */
  }
  return picked;
}
