/** 出处与当前会话的保守读取规则；不生成事件关系或任务成功结论。 */
import type { Entry } from './types.ts';

export type SourceMeta = {
  eventRef: string;
  sourceKind: 'user-message' | 'assistant-speech';
  sourceWorld: string;
  capturedAt: string;
  messageId?: string;
  replyToMessageId?: string;
  toolCallRef?: string;
  originalChars: number;
  storedChars: number;
  truncated: boolean;
};

/** 平台数字 ID 只接受结构化值，不从自然语言的“引用了谁”里猜。 */
export function platformId(value: unknown): string {
  const text = typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
  return /^-?\d{1,30}$/.test(text) ? text : '';
}

export function sourceMetaFor(event: { cursor?: number; run?: string; type: string; source?: string; ts?: string; meta?: Record<string, unknown> }, original: string, stored: string): SourceMeta {
  const meta = event.meta ?? {};
  const messageId = platformId(meta.platformMessageId ?? meta.messageId ?? meta.message_id ?? meta.msgId);
  const replyToMessageId = platformId(meta.replyToMessageId ?? meta.reply_to_message_id);
  return {
    eventRef: Number.isSafeInteger(event.cursor) && Number(event.cursor) > 0 ? `coo:cursor:${event.cursor}` : '',
    sourceKind: event.type === 'desktop-pet.self' ? 'assistant-speech' : 'user-message',
    sourceWorld: String(event.source ?? ''), capturedAt: String(event.ts ?? ''),
    ...(messageId ? { messageId } : {}), ...(replyToMessageId ? { replyToMessageId } : {}),
    originalChars: original.length, storedChars: stored.length, truncated: stored.length < original.length,
  };
}

/** 不把 private:123 和 group:123 合成同一地址。 */
export function sourceChatKey(chat: string, aliases?: Map<string, string>): string {
  const value = String(chat ?? '').trim();
  if (/^(?:private|group):\d+$/.test(value)) return value;
  const priv = /^私聊[（(](\d+)[）)]$/.exec(value);
  if (priv) return `private:${priv[1]}`;
  const mapped = aliases?.get(value) ?? aliases?.get(value.replace(/[\s,，。!！?？]+/g, ''));
  if (mapped && /^(?:private|group):\d+$/.test(mapped)) return mapped;
  const group = /^(?!私聊).+[（(](\d+)[）)]$/.exec(value) ?? /^群(\d+)$/.exec(value);
  return group ? `group:${group[1]}` : '';
}

export function entryReadable(entry: Entry, chat: string, ownerId: string, aliases?: Map<string, string>): boolean {
  if (!chat) return false;
  if (entry.src?.chat === '她自己') return Boolean(ownerId) && chat === `private:${ownerId}`;
  return sourceChatKey(entry.src?.chat ?? '', aliases) === chat;
}

export type CurrentMessage = { cursor: number; chat: string; text: string; ts: string };
/** 仅包装真实事件，不将召回结果充作当前对话，也不自动补全实体。 */
export function currentQueryPlan(query: string, messages: CurrentMessage[], now = Date.now()) {
  const recent = messages.filter((m) => Number.isFinite(Date.parse(m.ts)) && Date.parse(m.ts) <= now && now - Date.parse(m.ts) <= 15 * 60000);
  const chats = new Set(recent.map((m) => m.chat).filter(Boolean));
  if (chats.size !== 1) return { ok: false, chat: '', query, context: [] as CurrentMessage[], reason: chats.size ? 'mixed-chats' : 'missing-current-chat', needsClarification: true };
  const chat = [...chats][0];
  let remaining = 700;
  const context: CurrentMessage[] = [];
  for (const message of recent.filter((m) => m.chat === chat).slice(-5).reverse()) {
    if (remaining <= 0) break;
    const text = message.text.slice(0, remaining);
    remaining -= text.length;
    context.unshift({ ...message, text });
  }
  const referential = /^(?:这个|那个|这件事|那件事|后来|改了吗|做完了吗|弄好了吗)[呢吗？?。\s]*$/.test(query.trim());
  return { ok: !referential, chat, query, context, reason: referential ? 'unresolved-reference' : '', needsClarification: referential };
}
