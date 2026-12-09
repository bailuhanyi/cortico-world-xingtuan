/** 统一按 UTF-16 字符计费；不是模型 token 计数，也不管理宿主其他上下文。 */
import { createHash } from 'node:crypto';

export const MEMORY_LIMITS = { resident: 1800, perRead: 10000, autoBlock: 520, autoPerContext: 6000, readsPerContext: 50000 };
export function charLimit(value: unknown, fallback: number, maximum = fallback): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(maximum, Math.floor(value))) : fallback;
}
export function fitText(value: unknown, limit: number): string {
  const n = charLimit(limit, 0, Number.MAX_SAFE_INTEGER);
  const text = String(value ?? '');
  if (text.length <= n) return text;
  const marker = '\n（已到记忆预算，细节请按出处读取）';
  return n >= marker.length ? text.slice(0, n - marker.length).replace(/[\uD800-\uDBFF]$/, '') + marker : '';
}
/** 整块取舍，避免截断铁律使语义反转；重要块优先，装不下就不铺开。 */
export function fitBlocks(blocks: string[], limit: number): string {
  let output = '';
  for (const block of blocks.filter(Boolean)) {
    const next = output ? `${output}\n\n${block}` : block;
    if (next.length <= limit) output = next;
  }
  return output;
}
export function recallKey(chat: string, entry: { id: string; text?: string; rev?: number }): string {
  return createHash('sha256').update(JSON.stringify([chat, entry.id, entry.rev ?? 1, entry.text ?? ''])).digest('hex');
}
export class MemoryDeliveryBudget {
  private seen = new Set<string>();
  private autoUsed = 0;
  private readUsed = 0;
  private turnUsed = 0;
  availableRead(evidence = false): number {
    const available = Math.max(0, Math.min(MEMORY_LIMITS.perRead - this.turnUsed, MEMORY_LIMITS.readsPerContext - this.readUsed));
    return evidence && available < 80 ? Math.max(0, Math.min(600, MEMORY_LIMITS.readsPerContext - this.readUsed)) : available;
  }
  read(text: string, evidence = false): string {
    const available = this.availableRead(evidence);
    if (!available) return '记忆读取预算已用完；请先使用已有结果。';
    const output = fitText(text, available);
    this.turnUsed += output.length;
    this.readUsed += output.length;
    return output;
  }
  autoAvailable(maxBlock = MEMORY_LIMITS.autoBlock): number { return Math.max(0, Math.min(maxBlock, MEMORY_LIMITS.autoPerContext - this.autoUsed)); }
  unseen(chat: string, entries: Array<{ id: string; text?: string; rev?: number }>) { return entries.filter((e) => !this.seen.has(recallKey(chat, e))); }
  commitAuto(chat: string, entries: Array<{ id: string; text?: string; rev?: number }>, text: string): boolean {
    if (text.length > MEMORY_LIMITS.autoPerContext - this.autoUsed) return false;
    this.autoUsed += text.length;
    for (const entry of entries) this.seen.add(recallKey(chat, entry));
    return true;
  }
  cancelAuto(chat: string, entries: Array<{ id: string; text?: string; rev?: number }>, text: string): void {
    this.autoUsed = Math.max(0, this.autoUsed - text.length);
    for (const entry of entries) this.seen.delete(recallKey(chat, entry));
  }
  endTurn(): void { this.turnUsed = 0; }
  resetContext(): void { this.seen.clear(); this.autoUsed = this.readUsed = this.turnUsed = 0; }
  stats() { return { autoUsed: this.autoUsed, readUsed: this.readUsed, turnUsed: this.turnUsed, seen: this.seen.size }; }
  snapshot() { return { version: 1, autoUsed: this.autoUsed, readUsed: this.readUsed, seen: [...this.seen] }; }
  restore(value: unknown): void {
    const state = value as ReturnType<MemoryDeliveryBudget['snapshot']>;
    if (!state || state.version !== 1 || !Number.isSafeInteger(state.autoUsed) || state.autoUsed < 0 || !Number.isSafeInteger(state.readUsed) || state.readUsed < 0 || !Array.isArray(state.seen) || state.seen.some((key) => typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key))) {
      this.autoUsed = MEMORY_LIMITS.autoPerContext; this.readUsed = MEMORY_LIMITS.readsPerContext;
      return;
    }
    this.autoUsed = Math.min(MEMORY_LIMITS.autoPerContext, state.autoUsed);
    this.readUsed = Math.min(MEMORY_LIMITS.readsPerContext, state.readUsed);
    this.seen = new Set(state.seen.slice(0, MEMORY_LIMITS.autoPerContext));
  }
}
