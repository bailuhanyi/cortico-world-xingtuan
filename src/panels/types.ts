import type { XingTuanConfigSection } from '../config.ts';
import type { Entry, EntryState } from '../memory/store.ts';
import type { Edge } from '../memory/graph.ts';
import type { GovStore } from '../memory/governance.ts';
import type { EmotionRec, Mood } from '../memory/emotion.ts';

export type PanelHandler = (args: unknown[]) => unknown | Promise<unknown>;
export type PanelTable = Record<string, PanelHandler>;

export interface MoodPanelContext {
  getMoodCalmSince(): number;
  setMoodCalmSince(value: number): void;
  clearMoodCache(): void;
  readMoodPanel(): unknown;
  readMoodDrilldown(input: unknown): unknown;
  emotionsPath(): string;
}

export interface NavPanelContext {
  getOwnerId(): string;
  getMemoryDir(): string;
  memoryEntries(): Entry[];
  edgeList(): Edge[];
  sourceWindow(arg: { id?: unknown; offset?: unknown; limit?: unknown }): unknown;
  archiveSnippet(entry: Entry): unknown;
  entrySiblings(entry: Entry, entries: Entry[]): unknown;
  entrySupersedeChain(entry: Entry, entries: Entry[]): unknown;
  chainRoot(entry: Entry): string;
  rollbackTarget(entry: Entry): unknown;
  governance(): GovStore | null;
}

export interface ReviewPanelContext {
  getConfig(): XingTuanConfigSection;
  entriesFile(): string;
  saveAll(entries: Entry[]): void;
  governance(): GovStore | null;
  memoryEntries(): Entry[];
  clearAliasCache(): void;
  unsupersedeEntry(id: string, reason: string): { ok: boolean; message: string };
  reviewEntry(id: string, state: EntryState, reason: string): { ok: boolean; message: string };
  reviewBatch(ids: string[], state: EntryState, reason: string): unknown;
  setEntryValidity(id: string, args: Record<string, unknown>, reason: string): { ok: boolean; message: string };
  setEntryPin(id: string, pinned: boolean, reason: string): { ok: boolean; message: string };
  correctEntry(id: string, text: string, weight: number | null, reason: string): { ok: boolean; message: string };
  rollbackEntry(id: string, reason: string): { ok: boolean; message: string };
  exportMemory(format: 'sqlite' | 'md', approvedOnly: boolean): unknown;
  reviewQueue(options: { state?: string; limit?: number; offset?: number; q?: string; region?: string; chat?: string; speaker?: string }): unknown;
  importMemory(path: string, options: { preview?: boolean }): unknown;
  approveAllPending(reason: string): unknown;
  importBatches(): unknown;
  undoImportBatch(batch: string, reason: string): unknown;
}

export interface BrainPanelContext {
  getConfig(): XingTuanConfigSection;
  readonly brainCache: Map<string, { at: number; value: unknown }>;
  readonly brainRevision: number;
  readonly memTotal: number;
  readonly memTodayAdded: number;
  readonly lastIngestAdded: number;
  readonly govRows: number;
  readonly govLinked: number;
  readRetrieveTail(limit: number): unknown[];
  readActivity(): Record<string, unknown>;
  songbookDir(): string;
  recallInspect(): unknown;
  recallSimulate(arg: { query?: unknown; conv?: unknown }): unknown | Promise<unknown>;
  memoryEntries(): Entry[];
  memoryRecallEntries(): Entry[];
  emotionRecords(limit: number): EmotionRec[];
  moodSelfNow(): Mood;
  moodAmbientNow(): Mood;
  retrieveStats(entryNodeIds?: Map<string, string[]>): unknown;
}
