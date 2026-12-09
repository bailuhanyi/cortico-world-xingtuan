/** Durable delivery receipts contain references/hashes, never memory bodies or raw queries. */
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Entry } from './store.ts';
import type { TemporalQuery } from './temporal.ts';

type Reference = { id: string; rev: number; textHash: string };
export type MemoryReceipt = {
  version: 1; kind: 'memory-injection'; id: string; at: string; turnId: string;
  trigger: 'tool' | 'auto' | 'evidence' | 'months' | 'resident'; scope: string; queryHash: string;
  temporal?: TemporalQuery; decisions: Array<Reference & { stage: string; reason: string; score?: number }>;
  reasonCounts: Record<string, number>; omittedDecisions: number;
  selected: Reference[]; delivered: Reference[]; outputHash: string; chars: number; budget: number;
  delivery: 'empty' | 'blocked' | 'returned' | 'pushed' | 'failed';
  answerUse: 'unknown'; latencyMs: number;
};
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function ref(entry: { id: string; text?: string; rev?: number }): Reference {
  return { id: String(entry.id), rev: entry.rev ?? 1, textHash: hash(String(entry.text ?? '')) };
}
export class MemoryTrace {
  readonly receipt: MemoryReceipt;
  private started = performance.now();
  constructor(args: { turnId: string; trigger: MemoryReceipt['trigger']; scope: string; query: string; budget: number; temporal?: TemporalQuery }) {
    this.receipt = { version: 1, kind: 'memory-injection', id: randomUUID(), at: new Date().toISOString(),
      turnId: args.turnId, trigger: args.trigger, scope: args.scope, queryHash: hash(args.query), temporal: args.temporal,
      decisions: [], reasonCounts: {}, omittedDecisions: 0, selected: [], delivered: [], outputHash: hash(''),
      chars: 0, budget: args.budget, delivery: 'empty', answerUse: 'unknown', latencyMs: 0 };
  }
  note(entry: Pick<Entry, 'id' | 'text' | 'rev'>, stage: string, reason: string, score?: number): void {
    const key = `${stage}:${reason}`;
    this.receipt.reasonCounts[key] = (this.receipt.reasonCounts[key] ?? 0) + 1;
    if (this.receipt.decisions.length >= 2048) { this.receipt.omittedDecisions++; return; }
    this.receipt.decisions.push({ ...ref(entry), stage, reason, ...(Number.isFinite(score) ? { score } : {}) });
  }
  finish(text: string, selected: Array<{ id: string; text?: string; rev?: number }>, delivery: MemoryReceipt['delivery'],
    delivered = selected): MemoryReceipt {
    this.receipt.selected = selected.map(ref);
    this.receipt.delivered = ['returned', 'pushed'].includes(delivery) ? delivered.map(ref) : [];
    this.receipt.chars = text.length; this.receipt.outputHash = hash(text);
    this.receipt.delivery = delivery; this.receipt.latencyMs = Math.round(performance.now() - this.started);
    return this.receipt;
  }
}

/** Single-process synchronous append; retain one rotated generation, no source data touched. */
export function appendMemoryReceipt(dir: string, receipt: MemoryReceipt): void {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'memory-receipts.jsonl');
  if (existsSync(file) && statSync(file).size >= 8 * 1024 * 1024) renameSync(file, `${file}.1`);
  appendFileSync(file, JSON.stringify(receipt) + '\n', 'utf8');
}
