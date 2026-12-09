/**
 * chatalias.ts —— 会话名 ↔ 群号 对照表（隐私闸用）
 *
 * 为什么需要：记忆星团里的记忆条目会话标识有三种写法 ——
 *   `group:100000001`（QQA 导入 / 事件）、`示例群名`（Coo 归档的 md 文件名）、
 *   `群100000002`（早期 Coo 归档）。要判断"这条记忆是不是本群的"，必须先把它们归一。
 *
 * 数据来源：归档时解析到的 `chatName + chatAddr`（两者同时存在）→ 落 `memory/.chat-alias.json`。
 * 没有对照的名字保持原样，隐私闸会按"不确定就保守"处理（见 gate.ts 的 crossChat）。
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type ChatAlias = Map<string, string>; // 名字(归一) → 群号/会话地址

export function aliasPath(memoryDir: string): string {
  return join(memoryDir, '.chat-alias.json');
}

export function loadChatAlias(memoryDir: string): ChatAlias {
  const out: ChatAlias = new Map();
  const f = aliasPath(memoryDir);
  if (!existsSync(f)) return out;
  try {
    const raw = JSON.parse(readFileSync(f, 'utf8')) as Record<string, string>;
    for (const [k, v] of Object.entries(raw)) if (k && v) out.set(k, String(v));
  } catch {
    /* 坏文件当空表，不阻塞回想 */
  }
  return out;
}

export function saveChatAlias(memoryDir: string, map: ChatAlias): void {
  const obj: Record<string, string> = {};
  for (const [k, v] of map) obj[k] = v;
  mkdirSync(dirname(aliasPath(memoryDir)), { recursive: true });
  writeFileSync(aliasPath(memoryDir), JSON.stringify(obj, null, 1), 'utf8');
}

/** 会话标识归一：'group:123456789' / '群123456789' / 群名 → 'g123456789' 或原名字 */
export function chatKey(chat: string, alias?: ChatAlias): string {
  const raw = String(chat || '').trim();
  if (!raw) return '';
  const id = /(\d{6,})/.exec(raw);
  if (id) return 'g' + id[1];
  const norm = raw.replace(/[\s,，。!！?？]+/g, '');
  const mapped = alias?.get(norm) || alias?.get(raw);
  if (mapped) {
    const mid = /(\d{6,})/.exec(String(mapped));
    if (mid) return 'g' + mid[1];
  }
  return 'n' + norm;
}
