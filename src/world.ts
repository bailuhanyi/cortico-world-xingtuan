/**
 * 记忆星团（World）：翻唱点歌 + 记忆库 + 情绪台账。
 *
 * 设计边界：
 *  · 只做 qqbot 那个 World 做不到/没做的几件事：**翻唱点歌**（往本机 cover-queue 下单）、
 *    **记忆归档/回想**、**情绪记录**（情绪流星）；
 *  · 发送尽量复用既有通道；翻唱成品由 cover-queue 的 runner 自己发语音条，我们只负责下单和报状态；
 *  · 设置全部走 webUi().config 的配置组，改了即时生效（`ctx.cfg` 是活引用）。
 */
import { fileURLToPath } from 'node:url';
import { readFile, writeFile, mkdir, appendFile, readdir, stat } from 'node:fs/promises';
import { existsSync, statSync, appendFileSync, mkdirSync, openSync, closeSync, readSync as fsReadSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { join, dirname, resolve, relative, isAbsolute, win32, sep } from 'node:path';
import type { Language } from 'cortico/core/language.ts';
import { dispatchPanelInvoke } from './panels/index.ts';
import { buildTools, type ToolsContext } from './tools.ts';
import type { EventEnvelope, ToolDef, World, WorldHost, WorldWebUiDecl } from 'cortico/core/types.ts';
import { XINGTUAN_ID, xingtuanConfigGroups, type XingTuanConfigSection } from './config.ts';
import { coverStatus, coverLamp, enqueueCover, describeTicket, readQueueKey, queueDirs } from './cover.ts';
import { songbookAudio, songbookDelete, songbookList } from './songbook.ts';
import { loadEntries, appendEntries, saveEntries, writeTextAtomic, isActiveEntry, canMergeEntries, withEntryWriteLock, loadDuplicateMergeSnapshots, saveDuplicateMergeSnapshots, normalizeLevel, type Entry, type EntryState } from './memory/store.ts';
import { consolidate, previewDuplicateClusters, applyDuplicateClusterMerge, undoDuplicateClusterMerge, type DuplicateMergeOptions } from './memory/consolidate.ts';
import { extractEntries } from './memory/extract.ts';
import { shouldMerge } from './memory/gua.ts';
import { contentKeyOf } from './memory/store.ts';
import { valenceOf } from './memory/sentiment.ts';
import { migrateSpeakerIdentity, migrateEntryValence, migrateNegationValence, migrateGameRegion, migrateSelfQuestions } from './memory/migrate.ts';
import { backupDaily, ensureBackupReadme, localDay } from './memory/backup.ts';
import { indexFor, search, retrievalWeightOf, type Hit } from './memory/search.ts';
import { gateHits } from './memory/gate.ts';
import { applyAdmission, admitHits, queryTooThin, appendFilterLog } from './memory/filter.ts';
import { judgeSelfSay, appendSelfSayLog } from './memory/selfsay.ts';
import { harvestSelfSends } from './memory/selfsend.ts';
import { sourceMetaFor, platformId, sourceChatKey, entryReadable, currentQueryPlan, type CurrentMessage } from './memory/source.ts';
import { harvestToolReceipts, extractBiliEntity, type BiliEntity } from './memory/receipts.ts';
import { MEMORY_LIMITS, MemoryDeliveryBudget, fitBlocks, fitText } from './memory/budget.ts';
import { primaryMaterials, isDerived, derivationFor, derivationStatus, recallableEntries } from './memory/derived.ts';
import { refreshRoadmaps, renderRoadmap } from './memory/roadmap.ts';
import { pickSelfVoice } from './memory/selfvoice.ts';
import { recallReranked, coverageRank, coverageOf } from './memory/rerank.ts';
// 别名钩子（2026-11-05）：写记忆时记下「以后会怎么问」，查询先查钩子再打分
import { loadAliases, recordAliases, cleanAsks, aliasesStamp } from './memory/aliases.ts';
// 语义兜底（v0.6.18）：本地向量只在「主路空手/很弱」时补一路，模型没装就静默退回纯词面
import { embedStatus, ensureEmbedder, ensureReranker, rerankStatus, localInferenceBusy, type DegradeReason } from './memory/embed.ts';
import { backfillVectors, semanticRescue, SEMANTIC_WEAK_COV, hybridRecall, type HybridResult } from './memory/semantic.ts';
import { loadChatAlias, saveChatAlias, type ChatAlias } from './memory/chatalias.ts';
import { formatMemoryBlock, formatMemoryBlockRich, historyPrefix, fitMemoryLine } from './memory/inject.ts';
import { isWhoQuestion, whoLookup } from './memory/who.ts';
import { relativeWhen, resolveRealPath, shortWhen } from './memory/context.ts';
import { coreQuery, resolveTimeWindow, inWindow } from './memory/timequery.ts';
import { filterTemporal, temporalQueryOf, isoMillis, validityAt, type TemporalQuery } from './memory/temporal.ts';
import { selectRecallEntries } from './memory/eligibility.ts';
import { MemoryTrace, appendMemoryReceipt, type MemoryReceipt } from './memory/trace.ts';
// —— 2026-10-30 从「记忆星团 1.0 发行包」采纳的六个模块 ——
import { loadHits, foldHits, recordHits, compactHits } from './memory/hits.ts';
import { expandQuery, describeVariants, type QueryVariant } from './memory/expand.ts';
import { touchMemories } from './memory/touch.ts';
import { recallFidelity, fidelityHintOf, tauDaysFor, setTauDays, currentTauDays } from './memory/decay.ts';
import { ladderOf, weightOf } from './memory/ladder.ts';
import { renderBody, squashStatsOf, gistOf, clipAt } from './memory/squash.ts';
import { promiseActive, dueAtOf, expirePromises, dueSoon, reminderText, isPromise, hhmmOf, type PromiseEntry } from './memory/promise.ts';
import { resolveEntryId, candidatesHint } from './memory/resolve.ts';
import { semanticTopics } from './memory/topics.ts';
import { loadRules, formatRulesDigest, matchRules, formatRuleAlert, type Rule } from './memory/rules.ts';
import { mineRules, appendPending, loadPending } from './memory/rulemine.ts';
import { checkCapacity, recordCapacity, shouldIngest, formatCapacityHint, loadCapacityState } from './memory/capacity.ts';
import { readEdges, appendEdges, coEdgesOf } from './memory/edges.ts';
import { selfRecall, applySelfRecallOutcome, appendSelfRecall, loadLastSelfRecall, type SelfRecallResult } from './memory/selfrecall.ts';
import { ingestJournal } from './memory/journal.ts';
import type { Edge } from './memory/graph.ts';
import { setDecayMode } from './memory/search.ts';
// —— 2026-10-30 晚：面板「记忆导航 / 记忆检视」的只读数据层（纯函数，见 nav.ts）——
import { buildNav, queryEntries, describeEntry, REGION_NAME, type EntryQuery } from './memory/nav.ts';
// —— 2026-10-31：出处存档（governance.ts，v0.7.0）——
// 只存原文与「命题→原文」的钉子，不参与召回；拿不到 node:sqlite 就静默降级。
import { openGovernance, openGovernanceReadOnly, governanceError, auditEntries, writeSqliteSnapshot, type GovStore, type Evidence } from './memory/governance.ts';
import { readImportFile, rowsToEntries, latestExportFile, importSourceName, MAX_IMPORT, type ImportFile } from './memory/porting.ts';
import { scrubText } from './memory/sanitize.ts';
// —— 2026-10-30 晚：表情包整块删掉，换成真正记录情绪的「情绪台账」（emotion.ts）——
import {
  appendEmotion, compactEmotions, emotionsFile, emotionKeyOf, emotionNodeId, emotionByPerson, moodDirection, repairEmotions, setEmotionIgnored,
  formatMoodLine, loadEmotions, makeEmotion, makeSelfEmotion, byOwner, moodOf, type EmotionRec, type Mood, type MoodCtx,
} from './memory/emotion.ts';
import { CostGuard, formatCostReport } from './cost.ts';
import { CreditGuard } from './credits.ts';
import { DEFAULT_QUEUE_DIR, DEFAULT_STATE_DIR, findCompanionDir } from './paths.ts';

const ENV_PROMPT_FILE = fileURLToPath(new URL('../ENV_PROMPT.md', import.meta.url));

function toolReject(reason: string, state: string, next: string): string {
  return `原因：${reason}\n当前：${state}\n下一步：${next}。`;
}

const READ_BUDGET_REJECT = toolReject('预算不足', '本次未读取', '下一轮继续或交接后再查');

function nextLocalMidnightMs(nowMs: number): number {
  return new Date(nowMs).setHours(24, 0, 0, 0);
}

/** 每轮增量抽取最多读/抽多少个文件（剩下的下一轮继续），避免一次把事件循环卡住。 */
const INGEST_MAX_FILES = 200;

/** 空边表：没配记忆目录时复用一个常量数组，保证 indexFor 的引用缓存不变。 */
const EMPTY_EDGES: Edge[] = [];

/**
 * `.ingest-state.json` 的每个文件的标记。
 * 0.2.1 之前只存行数（number），那时靠「行数变多」判断增量，md 一插行就漂。
 * 现在存 (mtime, size, 行数)：没变就只花一次 stat。老数据是 number，读的时候兼容。
 */
type IngestMark = { n: number; mt: number; sz: number };

const RECENT_DIALOGUE = { ttlMs: 3600000, perChat: 12, total: 96, chars: 12000, perMessage: 240 };
type RecentDialogue = { id: string; chat: string; cursor: number; at: number; text: string; speaker: string };

export interface XingTuanWorldOptions {
  cfg: XingTuanConfigSection;
  secret: (name: string) => string | undefined;
}

/** 导入结果（v0.7.2）：工具文本、面板返回、selftest 共用同一份形状。 */
type ImportResult = {
  ok: boolean;
  message: string;
  path: string;
  format: string;
  /** 导出文件里读到多少条 */
  read: number;
  /** 实际新增多少条（全部 pending） */
  added: number;
  /** 跳过多少条（重复 / 空正文 / 无效） */
  skipped: number;
  preview: boolean;
};

export class XingTuanWorld implements World {
  /** 装配层校验：World 实例的 id 必须与定义里的 id 一致，否则整个 World 判为 missing。 */
  readonly id = XINGTUAN_ID;
  private host: WorldHost | null = null;
  private deliveryBudget = new MemoryDeliveryBudget();
  private reflectionMaterials: Entry[] = [];
  private autoRecallBusy = false;
  private recentDialogue: RecentDialogue[] = [];
  private lastSong: { title: string; bvid: string; at: number; chat: string } | null = null;
  /** 记忆召回：entries.jsonl 的 10 分钟缓存（文件变化才重读），避免每轮都扫盘。 */
  private memoryCache: { at: number; mtime: number; entries: ReturnType<typeof loadEntries> } | null = null;
  private recallViewCache: { all: Entry[]; expiresAt: number; entries: Entry[] } | null = null;
  private readFrame: { chat: string; temporal: TemporalQuery } | null = null;
  private receiptTurn = randomUUID();
  private lastMemoryReceipt: MemoryReceipt | null = null;
  /** 别名钩子表缓存（mtime+size 变了才重读）；写一条 ask 之后置 null 立刻生效。 */
  private aliasCache: { stamp: string; map: Map<string, string[]> } | null = null;
  /** 环境块缓存：同样的内容不要每轮重算（保护 prompt 前缀缓存）。 */
  private memoryBlockCache: { entries: Entry[]; scope: string; expiresAt: number; block: string } | null = null;
  private lastResidentHash = '';
  /** 情绪台账去重集合（消息 id / 时间+正文）：启动后第一次用的时候加载。 */
  private emotionSeen: Set<string> | null = null;
  /** 心情缓存（30 秒）：心情是「现在」的，缓存久了不准；但也不能每轮都扫一遍台账。 */
  private moodCache: { at: number; self: Mood; ambient: Mood } | null = null;
  private moodCalmSince = 0;
  /** 归档文件行数（本 tick 内维护）：情绪要记 file:line，不能为了一条记录去读整份 md。 */
  private readonly archiveLineCache = new Map<string, number>();
  /** 检索日志（retrieve.jsonl）路径。 */
  private retrieveLogFile(): string {
    return join(String(this.opts.cfg.memory?.dir ?? ''), 'retrieve.jsonl');
  }

  private readonly opts: XingTuanWorldOptions;
  /** 出处存档（governance.db）：懒打开；null = 这轮用不了（node 太老/目录不可写） */
  private gov: GovStore | null = null;
  private govTried = false;
  private govLastError = '';
  /** 存档里已经钉住多少条 / 总共多少行（面板底部条用，别每轮查库） */
  private govRows = 0;
  private govLinked = 0;

  constructor(opts: XingTuanWorldOptions) {
    // 不用 TS 的「参数属性」写法：Node 的类型剥离跑不了它，写成普通字段就能直接 import 做单测
    this.opts = opts;
  }

  onTurnEnded(): void { this.deliveryBudget.endTurn(); this.readFrame = null; this.receiptTurn = randomUUID(); }
  onHandoffEnded(): void { this.deliveryBudget.resetContext(); this.reflectionMaterials = []; this.readFrame = null; this.receiptTurn = randomUUID(); this.saveDeliveryBudget(); }

  private finishMemoryTrace(trace: MemoryTrace, output: string, selected: Array<{ id: string; text?: string; rev?: number }>, delivery: MemoryReceipt['delivery'],
    delivered = selected): void {
    const receipt = trace.finish(output, selected, delivery, delivered);
    this.lastMemoryReceipt = receipt;
    const dir = String(this.opts.cfg.memory?.dir ?? '').trim();
    if (!dir) return;
    try { appendMemoryReceipt(dir, receipt); }
    catch (error) { this.host?.log.warn(`记忆交付回执写入失败：${(error as Error).message}`); }
  }

  private saveDeliveryBudget(): void {
    const dir = String(this.opts.cfg.memory?.dir ?? '').trim();
    if (!dir) return;
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, '.context-budget.json'), JSON.stringify(this.deliveryBudget.snapshot()), 'utf8');
    } catch (err) { this.host?.log.warn(`上下文预算状态未保存：${(err as Error).message}`); }
  }
  private deliverRead(text: string, evidence = false): string {
    if (!text) return '';
    const available = this.deliveryBudget.availableRead(evidence);
    if (!available) return READ_BUDGET_REJECT;
    if (text.startsWith('原因：') && text.length > available) text = READ_BUDGET_REJECT.slice(0, available);
    let result = this.deliveryBudget.read(text, evidence);
    if (!result) result = this.deliveryBudget.read(READ_BUDGET_REJECT.slice(0, available), evidence);
    this.saveDeliveryBudget();
    return result;
  }

  private refreshMonthRoutes(): void {
    try {
      const dir = String(this.opts.cfg.memory?.dir ?? '');
      refreshRoadmaps(dir, this.memoryEntries(), String(this.opts.cfg.memory?.ownerId ?? ''), loadChatAlias(dir));
    } catch (err) { this.host?.log.warn(`月份路标未更新：${(err as Error).message}`); }
  }

  /** 归档游标：只把「上次之后的新消息」落盘，重启不重扫。 */
  private archiveCursor = 0;
  private archiveTimer: ReturnType<typeof setInterval> | null = null;
  private startupTimers: ReturnType<typeof setTimeout>[] = [];
  /** 增量抽取：每个归档 md 已经抽到第几行（记在 data/memory/.ingest-state.json）。 */
  private ingestState: Record<string, number> | null = null;
  /** 最近一次"真记住"（抽到新命题）：面板要实时显示，不能造假。 */
  private lastIngestAt = 0;
  private lastIngestAdded = 0;
  private lastIngestText = '';
  private ingestTimer: ReturnType<typeof setInterval> | null = null;
  /** 记忆总量（有效命题数）+ 今日新增，面板底部条要报实数。 */
  private memTotal = 0;
  private memTodayAdded = 0;
  /** 自动回想：盯着事件库里的新 QQ 消息，自己检索、自己把结果塞回上下文。 */
  private recallTimer: ReturnType<typeof setInterval> | null = null;
  private watchCursor = 0;
  private lastAutoRecallAt = 0;
  private autoRecallCount = 0;
  private chatAlias: ChatAlias | null = null;
  private chatAliasAt = 0;
  private chatAliasDirty = false;
  /** 夜间巩固（合并/晋升/情绪回归/容量下沉）的定时器。 */
  private consolidateTimer: ReturnType<typeof setInterval> | null = null;
  /** 每日备份（2026-10-28 加）：每小时看一次「今天备份过没有」，没有就复制一份到外置目录。 */
  private backupTimer: ReturnType<typeof setInterval> | null = null;
  private lastBackupDay = '';
  private lastBackupError = '';
  /** 花费守门：每 60s 读一次 usage.jsonl，跨过 ¥1 档就推一条提醒给她（2026-10-29 加）。 */
  private costTimer: ReturnType<typeof setInterval> | null = null;
  /** 周反思（2026-11-02）：每半小时看一次「该不该叫醒她写反思」，跨过 N 天 + 过了点才推。 */
  private reflectTimer: ReturnType<typeof setInterval> | null = null;
  private lastReflectAt = '';
  private costGuard: CostGuard | null = null;
  private creditGuard: CreditGuard | null = null;
  /** 待落盘的命中计数：id → 次数 + 最近一次。攒着走 archiveTick 一起写，别每次回想都写文件。 */
  private hitPending = new Map<string, { n: number; last: string }>();
  /** 复习回路（touch.ts）改过内存里的条目，等下一次 saveEntries 一起落盘。 */
  private memoryDirty = false;
  private brainCache = new Map<string, { at: number; value: unknown }>();
  private brainRevision = 0;

  private invalidateBrain(): void {
    this.brainCache.clear();
    this.brainRevision += 1;
  }
  /**
   * 复习回路待落盘清单：id → 次数 + 最近时间。
   *
   * 为什么不能只靠 `memoryDirty` + `memoryCache`：同一次 archiveTick 里先跑了
   * `ingestNewArchive`，一旦抽到新命题就把 `memoryCache` 置 null，落盘循环遍历 0 条，
   * `memoryDirty` 又被清成 false → 复习回路一次都落不下来（实测 lastSeenAt/recallCount = 0/354）。
   * 改成像 `hitPending` 一样自己攒一份，跟内存缓存是否还在无关。
   */
  private touchPending = new Map<string, { n: number; at: string }>();
  /** 待落盘的边（co / temporal）：攒到 archiveTick 一起写 edges.jsonl。 */
  private edgePending: Edge[] = [];
  /** edges.jsonl 的读缓存：mtime 变了才重读；数组引用保持稳定，供 indexFor 的缓存判等。 */
  private edgeCache: { mtime: number; edges: Edge[]; seen: Set<string> } | null = null;
  /** 主动回忆自测（selfrecall.ts）：上次跑的日期（每天一次）与上一次结果（面板显示）。 */
  private selfRecallDay = '';
  private lastSelfRecall: SelfRecallResult | null = null;
  /** 铁律缓存（rules.ts 内部按 mtime 缓存，这里只留最近一次读到的列表给灯用）。 */
  private rulesCache: Rule[] = [];
  private rulesAt = 0;
  /** 表达校准缓存（按 mtime）：文件不变就不重读、不重建字符串。 */
  private styleCache: { at: number; mtime: number; text: string } | null = null;
  private archiveStateFile(): string {
    // 归档游标放在 `<companion>/data`（= 旧版 dirname(sticker.indexFile)，路径刻意不变：
    // 换了位置游标就从 0 重扫，历史消息会被再追加一遍）。
    return join(DEFAULT_STATE_DIR, 'xingtuan-archive.json');
  }

  async start(host: WorldHost): Promise<void> {
    this.host = host;
    const budgetFile = join(String(this.opts.cfg.memory?.dir ?? ''), '.context-budget.json');
    if (existsSync(budgetFile)) {
      try { this.deliveryBudget.restore(JSON.parse(readFileSync(budgetFile, 'utf8'))); }
      catch { this.deliveryBudget.restore(null); }
    }
    // 衰减口径跟巩固判据一致：走 imp 就用 imp 的半衰期，回滚到老阈值口径连衰减也一起回滚
    // （否则会出现「等级按老口径、衰减按新口径」这种自相矛盾的状态）。
    setDecayMode(this.opts.cfg.memory?.consolidate?.useImp === false ? 'level' : 'imp');
    // τ 从配置读一次（v0.8.22）。默认 normal=70 天 → 清楚 25 天；
    // 想让她记更久就调 `memory.recall.tauDays.normal`，口诀「清楚天数 = τ × 0.3567」。
    setTauDays(this.opts.cfg.memory?.recall?.tauDays);
    // 记忆沉淀：把 QQ 对话按「天/会话」落盘到工作区，她以后能自己翻。
    // 设计取舍：不做 LLM 摘要（会烧钱、world 也没有自己的模型通道），只做**忠实归档**；
    // 她需要时用 list_files / grep_files 自己查。零 token，纯本地。
    try {
      const raw = await readFile(this.archiveStateFile(), 'utf8');
      const st = JSON.parse(raw) as { cursor?: number };
      if (typeof st.cursor === 'number' && st.cursor >= 0) this.archiveCursor = st.cursor;
    } catch {
      // 第一次跑：从「现在」开始，不把历史一次性倒进工作区
      this.archiveCursor = Math.max(0, host.store.latestCursor() - 50);
    }
    // 一次性迁移：旧条目补说话人身份 + 补情绪价（详见 memory/migrate.ts）。幂等，没旧行就不写盘。
    // 为什么放在定时器之前：抽取是按 (mtime,size) 增量做的，旧行不会被重写，
    // 不在这里补，0.2.4 之前落的条目永远拿不到主人权重 / 四爻 / 检索加成，
    // 0.3.0 之前落的条目也永远没有 valence（心情一致召回就没有素材）。
    try {
      const file = this.entriesFile();
      if (existsSync(file)) {
        const all = loadEntries(file);
        const ownerId = String(this.opts.cfg.memory?.ownerId ?? '').trim();
        const idChanged = migrateSpeakerIdentity(all, ownerId);
        const valenceChanged = migrateEntryValence(all, ownerId);
        // 否定/反问判反的旧值（青实测那条「看你喜不喜欢…」）—— 只改方向反了的和该归零的，见 migrate.ts
        const negationChanged = migrateNegationValence(all, ownerId);
        // 0.8.8「游戏分区」：把散在 relation/preference/habit/flash/episode/self/fact 里的
        // 狼人杀 / 剧本杀 / 斗地主 / 牌局划进 game（只改 region，幂等）
        const gameChanged = migrateGameRegion(all);
        // 2026-11-02「自我里的问句」：别人问她的即时问题（「你11月1日有什么安排」）被
        // 你+有的规则判成 self，跟她自己的反思混在一起 —— 只搬明确的问句，幂等。
        const askChanged = migrateSelfQuestions(all);
        // 台账里同一条判反记录（面板「情绪」栏读的是它，不修她还会看到「喜欢 · 偏负面」）
        let ledgerRepaired = 0;
        try {
          ledgerRepaired = repairEmotions(this.emotionsPath());
        } catch (err) {
          host.log.warn(`情绪台账修复失败：${(err as Error).message}`);
        }
        const changed = idChanged + valenceChanged + negationChanged + gameChanged + askChanged;
        if (changed > 0 || ledgerRepaired > 0) {
          if (changed > 0) saveEntries(file, all);
          this.memoryCache = null;
          host.log.info(
            `记忆迁移：补了 ${idChanged} 条说话人身份（主人权重 / 四爻 / 检索加成）`
            + `、${valenceChanged} 条情绪价（心情一致召回 / 初爻 / 负面抑制）`
            + `、${negationChanged} 条判反的情绪价（A不A / 双否 / 反问）`
            + `、${gameChanged} 条「游戏」分区调整（游戏记忆划入；带「周反思/自我」标签的还回自我）`
            + (askChanged ? `、${askChanged} 条问句从「自我」挪到「情景」（别人问她的即时问题不算她的自我）` : ''),
          );
        }
        if (ledgerRepaired > 0) host.log.info(`情绪台账：修了 ${ledgerRepaired} 条判反的记录（面板情绪栏读的是它）`);
      }
    } catch (err) {
      host.log.warn(`记忆身份迁移失败：${(err as Error).message}`);
    }
    // 0.7.0 出处存档：第一次跑（governance.db 还空）时，把历史归档补进存档。
    // 不补的话，只有「以后新归档的文件」有原文 —— 已有的几百条老记忆永远查不到原话。
    try {
      await this.backfillEvidence();
    } catch (err) {
      host.log.warn(`出处存档回填失败（不影响记忆本体）：${(err as Error).message}`);
    }
    const sec = Math.max(30, Math.min(3600, Number(this.opts.cfg.memory?.intervalSec) || 120));
    this.archiveTimer = setInterval(() => void this.archiveTick().catch(() => undefined), sec * 1000);
    this.archiveTimer.unref?.();
    this.startupTimers.push(setTimeout(() => void this.archiveTick().catch(() => undefined), 4000));
    // 周反思（2026-11-02）：每半小时看一次该不该叫醒她。真正「叫醒」是 pushEvent，
    // 醒了以后写不写由她自己决定（工具 xingtuan_reflect 落库）。
    this.reflectTimer = setInterval(() => void this.reflectTick().catch(() => undefined), 30 * 60 * 1000);
    this.reflectTimer.unref?.();
    this.startupTimers.push(setTimeout(() => void this.reflectTick().catch(() => undefined), 5 * 60 * 1000));
    // 自动回想：每 1.5s 看一次事件库，来了新消息就先检索记忆，命中就当成「想起来了」推回上下文。
    // 这是「大脑装在她身上」的关键一步：不是等她主动调 xingtuan_memory，而是被消息触发。
    this.watchCursor = host.store.latestCursor();
    this.recallTimer = setInterval(() => void this.autoRecallTick().catch(() => undefined), 1500);
    this.recallTimer.unref?.();
    // 增量抽取：进一句就长一条记忆。独立定时器，空闲也跑（5 分钟一次；启动 8 秒后先跑一遍）。
    this.ingestTimer = setInterval(() => {
      void this.ingestNewArchive().catch(() => undefined);
      void this.ingestJournalArchive().catch(() => undefined);
    }, 5 * 60 * 1000);
    this.ingestTimer.unref?.();
    this.startupTimers.push(setTimeout(() => {
      void this.ingestNewArchive().catch(() => undefined);
      void this.ingestJournalArchive().catch(() => undefined);
    }, 8000));
    // 夜间巩固：默认 6 小时一次（启动 90 秒后先跑一遍，把上次攒的命中并进去）。
    // 它做的是「合并重复 / hits≥4 升 important / ≥12 升 core / 情绪回归 / 容量下沉」，只改字段不删行。
    const consSec = Math.max(300, Math.min(24 * 3600, Number(this.opts.cfg.memory?.consolidate?.intervalSec) || 6 * 3600));
    this.consolidateTimer = setInterval(() => void this.consolidateTick().catch(() => undefined), consSec * 1000);
    this.consolidateTimer.unref?.();
    this.startupTimers.push(setTimeout(() => void this.consolidateTick().catch(() => undefined), 90 * 1000));
    // 每日备份：启动 40 秒后先看一眼（差一天没备份就补），之后每小时轮询接住跨天。
    this.backupTimer = setInterval(() => void this.backupTick().catch(() => undefined), 60 * 60 * 1000);
    this.backupTimer.unref?.();
    this.startupTimers.push(setTimeout(() => void this.backupTick().catch(() => undefined), 40 * 1000));
    // 花费守门（2026-10-29，主人要的「每涨 ¥2 提醒她一次、每天上限 ¥5」）。
    // 只读 usage.jsonl + 推 internal 事件，不改配置、不发 QQ；账本读不到就静默跳过。
    // 阈值在 data\xingtuan-cost-guard.settings.json（{budgetCny, stepCny}），改它不用重启应用。
    try {
      const companion = findCompanionDir();
      if (companion) {
        const cfgRate = Number((this.opts.cfg as { cost?: { rateCny?: unknown } }).cost?.rateCny);
        this.costGuard = new CostGuard({
          usageFile: join(companion, 'data', 'usage.jsonl'),
          stateFile: join(companion, 'data', 'xingtuan-cost-guard.json'),
          settingsFile: join(companion, 'data', 'xingtuan-cost-guard.settings.json'),
          rateCny: Number.isFinite(cfgRate) && cfgRate > 0 ? cfgRate : 7.69,
          budgetCny: 5,
          stepCny: 2,
        });
        // 积分守门（2026-10-29 主人定的硬预算：WorkBuddy 桥每天最多 200 积分）。
        // 与花费守门同频；桥没起/读不到就静默跳过。阈值在 data\xingtuan-credit-guard.settings.json。
        this.creditGuard = new CreditGuard({
          stateFile: join(companion, 'data', 'xingtuan-credit-guard.json'),
          settingsFile: join(companion, 'data', 'xingtuan-credit-guard.settings.json'),
          budgetCredits: 200,
          stepCredits: 100,
        });
        this.costTimer = setInterval(() => { void this.costTick().catch(() => undefined); void this.creditTick().catch(() => undefined); }, 60_000);
        this.costTimer.unref?.();
        this.startupTimers.push(setTimeout(() => { void this.costTick().catch(() => undefined); void this.creditTick().catch(() => undefined); }, 15_000));
      }
    } catch (err) {
      host.log.warn(`花费守门没起来：${(err as Error).message}`);
    }
    host.log.info(`xingtuan 已就绪：点歌 + 记忆归档（每 ${sec}s 落一次盘）+ 情绪记录 + 自动回想（1.5s 轮询）+ 巩固（每 ${Math.round(consSec / 3600)}h）`);
    this.refreshMonthRoutes();
    // 语义兜底预热（v0.6.18）：加载模型 + 补向量，**不阻塞启动**；没装模型就只留一条 info。
    void this.warmSemantic();
  }

  /**
   * 语义兜底预热（v0.6.18）：加载本地小模型 + 把还没有向量的条目补上。
   * 在 start() 末尾用 `void` 调用 —— 模型 ~130MB，加载要几百 ms，绝不能挡住世界启动。
   */
  private async warmSemantic(): Promise<void> {
    const cfg = this.opts.cfg;
    if (cfg.memory?.recall?.semantic === false) return;
    const dir = String(cfg.memory?.dir || '').trim();
    if (!dir) return;
    try {
      const ok = await ensureEmbedder();
      const st = embedStatus();
      if (!ok) {
        this.host?.log.info(`语义兜底：不可用 —— ${st.error}`);
        return;
      }
      const r = await backfillVectors(this.memoryEntries(), dir, { batch: 16 });
      this.host?.log.info(
        `语义兜底：模型已加载（${st.loadedMs}ms），向量 ${r.total} 条${r.added ? `（本次补 ${r.added}）` : ''}${r.failed ? `；${r.failed}` : ''}`,
      );
      if (cfg.memory?.recall?.rerankEnabled === true) {
        const loaded = await ensureReranker();
        const rank = rerankStatus();
        this.host?.log.info(`语义精排：${loaded ? `已加载 ${rank.model}` : rank.error ? `加载失败：${rank.error}` : localInferenceBusy() ? '推理忙碌，暂不可用' : `未安装：${rank.dir}`}`);
      }
    } catch (err) {
      this.host?.log.warn(`语义兜底预热失败：${(err as Error).message}`);
    }
  }

  private vectorBackfillScheduled = false;
  private vectorBackfillPending = false;
  private vectorBackfillFailures = 0;

  private scheduleBackfillVectors(): void {
    const dir = String(this.opts.cfg.memory?.dir ?? '').trim();
    if (!dir || this.opts.cfg.memory?.recall?.semantic === false || this.vectorBackfillFailures >= 3) return;
    if (this.vectorBackfillScheduled) { this.vectorBackfillPending = true; return; }
    this.vectorBackfillScheduled = true;
    this.vectorBackfillPending = false;
    const timer = setTimeout(() => {
      void (async () => {
        let again = false;
        try {
          if (!this.host || !existsSync(dir) || this.opts.cfg.memory?.recall?.semantic === false) return;
          const result = await backfillVectors(this.memoryEntries(), dir, { limit: 16, batch: 8 });
          if (result.failed || (result.missing > 0 && result.added === 0)) {
            this.vectorBackfillFailures++;
            this.host?.log.warn(`增量补向量失败（${this.vectorBackfillFailures}/3）：${result.failed || '未写入向量'}`);
            again = this.vectorBackfillFailures < 3;
          } else {
            this.vectorBackfillFailures = 0;
            again = result.missing > 0;
          }
        } catch (error) {
          this.vectorBackfillFailures++;
          again = this.vectorBackfillFailures < 3;
          this.host?.log.warn(`增量补向量失败（${this.vectorBackfillFailures}/3）：${(error as Error).message}`);
        } finally {
          this.vectorBackfillScheduled = false;
          if (again || this.vectorBackfillPending) this.scheduleBackfillVectors();
        }
      })();
    }, 250);
    timer.unref?.();
  }

  private recallDeadline(startedAt: number): number {
    const configured = Number(this.opts.cfg.memory?.recall?.maxMs ?? 300);
    return startedAt + (Number.isFinite(configured) ? Math.max(0, Math.min(300, configured)) : 300);
  }

  private async hybridRecallFor(entries: Entry[], query: string, lexHits: Hit[], queries: string[], deadlineMs: number,
    opts: { mode?: 'auto' | 'tool'; cap?: number; stripEcho?: boolean; semanticAuto?: boolean; primaryQuery?: string } = {}): Promise<HybridResult> {
    const recall = this.opts.cfg.memory?.recall;
    try {
      const result = await hybridRecall(entries, query, lexHits, {
        memoryDir: String(this.opts.cfg.memory?.dir ?? ''),
        semanticAuto: recall?.semanticAuto === true && recall?.semantic !== false,
        rerankEnabled: recall?.rerankEnabled === true,
        deadlineMs,
        ...opts,
      });
      if (result.degradeReason !== 'ok') return result;
      const lexIds = new Set(lexHits.map((hit) => hit.id));
      const eligibleIds = new Set(entries.map((entry) => String(entry.id)));
      const primaryQuery = String(opts.primaryQuery ?? '').trim();
      const allowedIds = new Set(coverageRank(entries, result.hits, primaryQuery || query, 0, primaryQuery ? [] : queries, { selfNarrativeCovMin: 0.42 }).map((hit) => hit.id));
      const window = resolveTimeWindow(query);
      const hits = result.hits.filter((hit) => eligibleIds.has(hit.id) && (!window || inWindow(hit.t, window))
        && (lexIds.has(hit.id) || hit.semantic === true || allowedIds.has(hit.id)));
      if (Date.now() >= deadlineMs) return { hits: lexHits, degradeReason: 'timeout' };
      return { ...result, hits: hits.slice(0, Math.max(1, Number(opts.cap ?? recall?.cap ?? 2))) };
    } catch {
      return { hits: lexHits, degradeReason: 'error' };
    }
  }

  /**
   * 语义兜底：只在主路「空手或很弱」时跑。
   * 触发线：一条没召回，或首选命中的覆盖率 < SEMANTIC_WEAK_COV（0.35）。
   * 语义命中排在前面（主路那几条本来就弱），去重后截到 cap。
   */
  private async semanticRescueFor(entries: Entry[], query: string, lexical: Hit[], cap: number, opts: { auto: boolean }): Promise<Hit[] | null> {
    const cfg = this.opts.cfg;
    if (cfg.memory?.recall?.semantic === false) return null;
    // 自动回想默认**不开**：实测 0.62 阈值下真实闲聊的弱问句仍有 22/64 会注入，且样本多是错的。
    // 要开：config 里 `memory.recall.semanticAuto: true`（风险自负）。
    if (opts.auto && cfg.memory?.recall?.semanticAuto !== true) return null;
    if (!embedStatus().available) return null; // 预热还没好 → 这一轮照旧走词面
    const dir = String(cfg.memory?.dir || '').trim();
    if (!dir) return null;
    try {
      const topCov = lexical.length ? coverageOf(entries, String(lexical[0].text || ''), query) : 0;
      if (lexical.length > 0 && topCov >= SEMANTIC_WEAK_COV) return null;
      const r = await semanticRescue(entries, query, { memoryDir: dir, topK: 6 });
      if (!r || !r.hits.length) return null;
      const out: Hit[] = [];
      const seen = new Set<string>();
      for (const h of [...r.hits, ...lexical]) {
        const id = String(h.id);
        if (seen.has(id)) continue;
        seen.add(id);
        out.push(h);
        if (out.length >= Math.max(1, cap)) break;
      }
      this.host?.log.debug?.(
        `语义兜底：主路 ${lexical.length} 条（cov ${topCov.toFixed(2)}）→ 语义补 ${r.hits.length} 条，最高 cos ${r.cos.toFixed(3)}`,
      );
      return out;
    } catch (err) {
      this.host?.log.debug?.(`语义兜底失败：${(err as Error).message}`);
      return null;
    }
  }

  async stop(): Promise<void> {
    for (const timer of this.startupTimers) clearTimeout(timer);
    this.startupTimers = [];
    if (this.archiveTimer) clearInterval(this.archiveTimer);
    this.archiveTimer = null;
    if (this.recallTimer) clearInterval(this.recallTimer);
    this.recallTimer = null;
    if (this.ingestTimer) clearInterval(this.ingestTimer);
    this.ingestTimer = null;
    if (this.consolidateTimer) clearInterval(this.consolidateTimer);
    this.consolidateTimer = null;
    if (this.backupTimer) clearInterval(this.backupTimer);
    this.backupTimer = null;
    if (this.costTimer) clearInterval(this.costTimer);
    this.costTimer = null;
    if (this.reflectTimer) clearInterval(this.reflectTimer);
    this.reflectTimer = null;
    // 退出前把还没落盘的命中计数写掉，别丢
    try { await this.flushHits(); } catch { /* 写不掉就算了 */ }
    // 出处存档：先 checkpoint 再关句柄（v0.7.2）。不 checkpoint 的话 WAL 里还留着
    // 最后几条事务，拷贝目录时容易只拿到半份；Windows 下不关句柄又会锁住
    // governance.db-wal，卸载/重装/删目录时报 EPERM（selftest 里抓到的就是它）。
    try { this.gov?.checkpoint(); } catch { /* 截断失败不影响关闭 */ }
    try { this.gov?.close(); } catch { /* 已关就算了 */ }
    this.gov = null;
    this.govTried = false;
    this.recentDialogue = [];
    this.host = null;
  }

  /**
   * 花费守门（主人 2026-10-29 的要求：每涨 ¥1 提醒一次，每天上限 ¥5）。
   * 跟自动回想同一条路：pushEvent(contextDelivery:'deliver')，她会当成「想起来了」读进上下文。
   * 不主动发 QQ、不重启任何东西 —— 报的是账，花不花由她。
   */
  private async costTick(): Promise<void> {
    const host = this.host;
    const guard = this.costGuard;
    if (!host || !guard) return;
    let hit: ReturnType<CostGuard['check']> | null = null;
    try {
      hit = guard.check();
    } catch (err) {
      host.log.debug?.(`花费守门读取失败：${(err as Error).message}`);
      return;
    }
    if (!hit) return;
    try {
      await host.pushEvent({
        type: 'xingtuan.cost.guard',
        source: 'xingtuan',
        origin: 'internal',
        ts: new Date().toISOString(),
        senderKey: 'xingtuan.costguard',
        contextDelivery: 'deliver',
        text: hit.text,
      });
      host.log.info(`花费守门：今天 ¥${hit.cny.toFixed(2)}（第 ${hit.level} 档${hit.over ? '，额度用完' : ''}）已提醒`);
    } catch (err) {
      host.log.warn(`花费提醒推送失败：${(err as Error).message}`);
    }
  }

  /**
   * 积分守门（2026-10-29 主人定的硬预算：WorkBuddy 桥每天最多 200 积分）。
   * 跟花费守门同一条路：pushEvent(contextDelivery:'deliver')，她会读进上下文。
   * 读不到桥就静默跳过 —— 不把「没数据」报成「花了 0」。
   */
  private async creditTick(): Promise<void> {
    const host = this.host;
    const guard = this.creditGuard;
    if (!host || !guard) return;
    let hit: Awaited<ReturnType<CreditGuard['check']>> = null;
    try {
      hit = await guard.check();
    } catch (err) {
      host.log.debug?.(`积分守门读取失败：${(err as Error).message}`);
      return;
    }
    if (!hit) return;
    try {
      await host.pushEvent({
        type: 'xingtuan.credit.guard',
        source: 'xingtuan',
        origin: 'internal',
        ts: new Date().toISOString(),
        senderKey: 'xingtuan.creditguard',
        contextDelivery: 'deliver',
        text: hit.text,
      });
      host.log.info(`积分守门：今天 ${hit.credit.toFixed(1)} 积分（第 ${hit.level} 档${hit.over ? '，到上限' : ''}）已提醒`);
    } catch (err) {
      host.log.warn(`积分提醒推送失败：${(err as Error).message}`);
    }
  }

  /**
   * 待办约定巡检（B 批，2026-11-06）：每 120s 一次，两件事。
   *
   *   ① **到点收尾**：过了 `graceMinutes` 还没了结 → 摘掉待办身份、正文前挂
   *      「（没去成）」/「（取消了）」。不删条、不清正文 —— 要的是「体感忘了」，
   *      不是「这件事没发生过」。之后它就按普通情景的正常曲线淡忘。
   *   ② **提前提醒**（`promise.remind`，默认开，B3 选了全天唤醒）：
   *      进入「提前 `leadMinutes` 分钟」窗口就 pushEvent 叫醒她一次，
   *      并落盘 `remindedAt` —— 重启后不会重复叫。
   *
   * 为什么放在 archiveTick 里而不是自己的定时器：世界已经有 120s 那条心跳，
   * 再加一个只为了「同一件事两分钟问一次」的定时器不值得（每多一个 timer 就多一处
   * stop() 要记得清）。放在这里，代价是「没有新事件时也要跑一遍」——所以调用点
   * 在 archiveTick 的**早退之前**。
   */
  private async promiseTick(): Promise<void> {
    const host = this.host;
    const cfg = this.opts.cfg;
    if (!host) return;
    if (cfg.memory?.enabled === false || cfg.memory?.promise?.enabled === false) return;
    const file = this.entriesFile();
    if (!String(cfg.memory?.dir ?? '').trim()) return;
    const now = Date.now();
    const grace = Number(cfg.memory?.promise?.graceMinutes ?? 120);
    const lead = Number(cfg.memory?.promise?.leadMinutes ?? 5);
    let entries: Entry[] = [];
    try {
      entries = this.memoryEntries();
    } catch {
      return;
    }
    if (!entries.some((e) => isPromise(e))) return;

    // ① 收尾
    try {
      const expired = expirePromises(entries, now, grace);
      if (expired.length) {
        saveEntries(file, entries);
        this.memoryCache = null;
        for (const x of expired) {
          host.log.info(`待办落定：${x.prefix}${String(x.entry.text ?? '').slice(0, 30)}`);
        }
      }
    } catch (err) {
      host.log.warn(`待办收尾失败：${(err as Error).message}`);
    }

    // ② 提醒
    if (cfg.memory?.promise?.remind === false) return;
    let soon: Array<PromiseEntry> = [];
    try {
      soon = dueSoon(entries, now, lead) as Array<PromiseEntry>;
    } catch {
      return;
    }
    for (const p of soon) {
      try {
        await host.pushEvent({
          type: 'xingtuan.promise.due',
          source: 'xingtuan',
          origin: 'internal',
          ts: new Date().toISOString(),
          senderKey: 'xingtuan.promise',
          contextDelivery: 'deliver',
          text: reminderText(p, now),
        });
      } catch (err) {
        // 推送失败就**不写 remindedAt**：下一轮再试，宁可叫两次也不漏
        host.log.warn(`待办提醒推送失败：${(err as Error).message}`);
        continue;
      }
      p.remindedAt = new Date(now).toISOString();
      try {
        saveEntries(file, entries);
        this.memoryCache = null;
      } catch { /* 下一轮再写；反正 remindedAt 已经在内存里了 */ }
      host.log.info(`待办提醒：${String(p.text ?? '').slice(0, 30)}`);
    }
  }


  /**
   * 周反思（2026-11-02）：到点叫醒她，让她自己写一条反思。
   *
   * 为什么是「叫醒」而不是「生成」：世界没有自己的模型通道（见 start() 里的注释），
   * 硬编一段总结只会是模板；而她要的是「她自己想的」。所以这里只做三件事：
   *   ① 判断该不该叫（隔 N 天 + 过了点 + 这周有素材）；
   *   ② 纯本地挑几条这周重要的记忆当素材（不调模型）；
   *   ③ pushEvent 一条 internal，把「写一条」这件事连同素材递给她，落库用 xingtuan_reflect。
   * 她不想写就不写 —— 这一周空着，比替她编一条强。
   */
  private async reflectTick(): Promise<void> {
    const host = this.host;
    if (!host) return;
    const cfg = this.opts.cfg.memory?.reflect;
    if (this.opts.cfg.enabled === false || this.opts.cfg.memory?.enabled === false || cfg?.enabled === false) return;
    const dir = String(this.opts.cfg.memory?.dir || '').trim();
    if (!dir) return;

    const now = new Date();
    const everyDays = Math.max(1, Math.min(30, Number(cfg?.everyDays ?? 7) || 7));
    const hour = Math.max(0, Math.min(23, Number(cfg?.hour ?? 21) || 0));
    if (now.getHours() < hour) return;
    if (!this.lastReflectAt) {
      try {
        const raw = JSON.parse(await readFile(this.reflectStateFile(), 'utf8')) as { lastAt?: string };
        this.lastReflectAt = String(raw?.lastAt ?? '');
      } catch {
        this.lastReflectAt = '';
      }
    }
    const last = Date.parse(this.lastReflectAt) || 0;
    // 差一点点不算到期（避免「隔一天多一点点」永远差几小时不触发）
    // 2026-11-02：判到期看的是「上一次真写完反思的时间」，不是「上一次叫醒的时间」——
    // 她那次没写的话，第二天还能再叫一次（一天最多叫一次），而不是傻等一整周。
    let newestReflect = 0;
    try {
      for (const e of this.memoryEntries()) {
        if (!(e.tags || []).some((t) => String(t) === '周反思')) continue;
        newestReflect = Math.max(newestReflect, Date.parse(String(e.t || '')) || 0);
      }
    } catch {
      newestReflect = 0;
    }
    if (newestReflect && now.getTime() - newestReflect < (everyDays * 86400000) * 0.9) return;
    if (last && now.getTime() - last < 20 * 3600 * 1000) return; // 一天最多叫一次

    // 素材：这 N 天里还活着、不归档的条目，按 imp / 权重各取一点
    const since = now.getTime() - everyDays * 86400000;
    let pool: ReturnType<XingTuanWorld['memoryEntries']> = [];
    try {
      pool = this.memoryEntries();
    } catch {
      pool = [];
    }
    const recent = primaryMaterials(pool).filter((e) => {
      if (e.invalid || e.hidden) return false;
      if (String(e.state ?? 'active') !== 'active') return false;
      const t = Date.parse(String(e.t || '')) || 0;
      return t >= since;
    });
    if (recent.length < 3) return; // 这周本来就没什么，别硬叫
    const n = Math.max(3, Math.min(20, Number(cfg?.materialCount ?? 8) || 8));
    const candidates = [...recent]
      .sort((a, b) => (Number(b.imp) || 0) - (Number(a.imp) || 0) || (Number(b.weight) || 0) - (Number(a.weight) || 0))
      .slice(0, n);
    const selectedMaterial: Entry[] = [];
    const materialLines: string[] = [];
    for (const entry of candidates) {
      const line = `· [${entry.id}] ${String(entry.t || '').slice(5, 10)} ${REGION_NAME[String(entry.region || '')] || ''}｜${String(entry.text || '').slice(0, 40)}（${entry.src.file}:${entry.src.line}）`;
      if ([...materialLines, line].join('\n').length > 600) continue;
      selectedMaterial.push(entry); materialLines.push(line);
    }
    if (!selectedMaterial.length) return;
    const material = materialLines.join('\n');
    const text = [
      `这${everyDays >= 7 ? '周' : `${everyDays} 天`}过完了（${String(recent.length)} 条新记忆）。`,
      '别复述发生了什么，挑一件你真正想留下的：你自己哪里变了、想明白了什么、或者答应过什么。',
      '用 `xingtuan_reflect` 写一条，只写一条、只写你自己的话，80 字以内；不想写就不写。',
      '若依据这些材料写，传 sourceIds（材料的完整 id 数组）；它们只是出处，不代表结论已被证明。不要再摘要日记或旧反思。',
      // 别名钩子（2026-11-05）：她写的时候是唯一知道「以后会怎么问」的时刻，唤醒文案里明说
      '写的时候带上 `ask`：1~3 个「以后我可能会怎么问这件事」的说法（每个 2~30 字，逗号隔开）。'
        + '比如想留下「我学会了先问再答应」，就问自己「我什么时候开始先问的」「上次那个先问再答应」——'
        + '这几个说法会存进别名表，以后换个问法也能直接翻到这条。',
      material ? `这${everyDays >= 7 ? '周' : '几天'}里比较重要的几条（只是提醒，别逐条复述）：` + String.fromCharCode(10) + material : '',
    ].filter(Boolean).join(String.fromCharCode(10));
    if (text.length > this.deliveryBudget.autoAvailable(MEMORY_LIMITS.perRead)) return;
    if (!this.deliveryBudget.commitAuto('reflection', [], text)) return;
    this.saveDeliveryBudget();
    try {
      await host.pushEvent({
        type: 'xingtuan.reflect',
        source: 'xingtuan',
        origin: 'internal',
        ts: now.toISOString(),
        senderKey: 'xingtuan.reflect',
        contextDelivery: 'deliver',
        ephemeral: true,
        meta: { sourceEntryIds: selectedMaterial.map((e) => e.id) },
        text,
      });
      this.reflectionMaterials = structuredClone(selectedMaterial);
      this.lastReflectAt = now.toISOString();
      try {
        await mkdir(dir, { recursive: true });
        await writeFile(this.reflectStateFile(), JSON.stringify({ lastAt: this.lastReflectAt }), 'utf8');
      } catch { /* 唤醒已成功，保留进程内时间避免重复 */ }
      host.log.info(`周反思：已叫醒她（这${everyDays >= 7 ? '周' : '几天'} ${recent.length} 条新记忆，素材 ${Math.min(n, recent.length)} 条）`);
    } catch (err) {
      this.deliveryBudget.cancelAuto('reflection', [], text);
      this.saveDeliveryBudget();
      host.log.warn(`周反思唤醒失败：${(err as Error).message}`);
    }
  }

  /** 周反思的状态文件（只记上次叫醒时间，不放进 entries 里）。 */
  private reflectStateFile(): string {
    return join(String(this.opts.cfg.memory?.dir ?? ''), '.reflect-state.json');
  }

  /**
   * 自动回想：读事件库新事件 → 遇上 QQ 消息就按它检索 → 命中够强就推一条 internal 事件回上下文。
   * 为什么这样做：envPromptVars() 拿不到当前用户消息，xingtuan_memory 又要靠她主动调；
   * 只有「被新消息触发 + pushEvent(contextDelivery:'deliver')」这条路是真正装到她身上的。
   */
  private async autoRecallTick(): Promise<void> {
    if (this.autoRecallBusy) return;
    this.autoRecallBusy = true;
    try { await this.autoRecallOnce(); } finally { this.autoRecallBusy = false; }
  }

  private recentDialogueMessage(event: EventEnvelope): RecentDialogue | null {
    if (!['qq.message', 'desktop-pet.message'].includes(event.type) || event.origin !== 'external'
      || event.contextDelivery === 'archive-only' || !Number.isSafeInteger(event.cursor) || event.cursor <= 0) return null;
    const at = Date.parse(event.ts);
    if (!Number.isFinite(at) || at > Date.now() || Date.now() - at >= RECENT_DIALOGUE.ttlMs) return null;
    const owner = String(this.opts.cfg.memory?.ownerId ?? '').trim();
    const parsed = parseChatEvent(event, owner);
    const meta = event.meta ?? {};
    const conv = meta.conv;
    const structured = typeof conv === 'string' ? conv : conv && typeof conv === 'object'
      ? `${(conv as { kind?: unknown }).kind}:${(conv as { id?: unknown }).id}` : '';
    const chat = sourceChatKey(structured || parsed?.chatAddr || '');
    if (!chat || (conv !== undefined && sourceChatKey(structured) !== chat)
      || (parsed?.chatAddr && sourceChatKey(parsed.chatAddr) !== chat)
      || (sourceChatKey(event.senderKey ?? '') && sourceChatKey(event.senderKey ?? '') !== chat)) return null;
    if (event.type === 'desktop-pet.message' && (!owner || chat !== `private:${owner}`
      || (meta.user !== undefined && String(meta.user) !== owner))) return null;
    const body = String(parsed?.body ?? meta.text ?? event.text ?? '')
      .replace(/\[(?:blob|图片|表情包)[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
    if (!/[\p{Script=Han}A-Za-z0-9]/u.test(body) || /^https?:\/\/\S+$/i.test(body)) return null;
    const text = body.slice(0, RECENT_DIALOGUE.perMessage).replace(/[\uD800-\uDBFF]$/, '');
    const speaker = owner && (parsed?.personId === owner || (meta.user !== undefined && String(meta.user) === owner))
      ? '主人' : String(parsed?.personName || meta.user || '').slice(0, 24);
    return { id: `recent:${event.cursor}:${createHash('sha256').update(chat + '\0' + text).digest('hex').slice(0, 16)}`,
      chat, cursor: event.cursor, at, text, speaker };
  }

  private refreshRecentDialogue(events: EventEnvelope[]): string {
    let tail: EventEnvelope[] = [];
    let latest = 0;
    try {
      latest = this.host?.store.latestCursor() ?? 0;
      if (latest) tail = (this.host?.store.range({ fromCursor: Math.max(1, latest - 199), limit: 200 }) ?? []).slice(-200);
    } catch (err) {
      this.host?.log.debug?.(`读取近期对话失败：${(err as Error).message}`);
    }
    const merged = new Map(this.recentDialogue.map((message) => [message.id, message]));
    for (const event of [...tail, ...events]) {
      const message = this.recentDialogueMessage(event);
      if (message) merged.set(message.id, message);
    }
    const counts = new Map<string, number>();
    let chars = 0;
    this.recentDialogue = [...merged.values()].filter((message) => message.at <= Date.now()
      && Date.now() - message.at < RECENT_DIALOGUE.ttlMs).sort((first, second) => second.at - first.at || second.cursor - first.cursor)
      .filter((message) => {
        const count = counts.get(message.chat) ?? 0;
        const size = message.text.length + message.speaker.length + message.chat.length + message.id.length;
        if (count >= RECENT_DIALOGUE.perChat || chars + size > RECENT_DIALOGUE.chars) return false;
        counts.set(message.chat, count + 1); chars += size;
        return true;
      }).slice(0, RECENT_DIALOGUE.total);
    if (!latest || tail.at(-1)?.cursor !== latest) return '';
    const current: CurrentMessage[] = [];
    for (const event of tail) {
      if (!['qq.message', 'desktop-pet.message'].includes(event.type) || event.contextDelivery === 'archive-only') continue;
      const at = Date.parse(event.ts);
      if (!Number.isFinite(at) || at > Date.now()) return '';
      if (Date.now() - at > 15 * 60000) continue;
      const message = this.recentDialogueMessage(event);
      if (!message) return '';
      current.push({ cursor: message.cursor, chat: message.chat, text: message.text, ts: event.ts });
    }
    const plan = currentQueryPlan('', current);
    return plan.ok ? plan.chat : '';
  }

  private async recallRecentDialogue(event: EventEnvelope, currentChat: string): Promise<void> {
    const current = this.recentDialogueMessage(event);
    if (!current || !currentChat || current.chat !== currentChat || !this.host) return;
    const query = current.text.toLowerCase();
    const terms = query.match(/[a-z0-9]{2,}|[\p{Script=Han}]{2,}/gu) ?? [];
    const fragments = terms.flatMap((term) => /^[\p{Script=Han}]+$/u.test(term)
      ? Array.from({ length: term.length - 1 }, (_, index) => term.slice(index, index + 2)) : [term]);
    const followUp = /刚才|刚刚|刚说|刚聊|接着|继续|然后呢|后来呢|那件事|这个呢|那个呢/.test(query);
    const candidates = this.deliveryBudget.unseen(current.chat, this.recentDialogue.filter((message) => message.chat === current.chat
      && message.cursor < current.cursor && message.at <= current.at && message.text.toLowerCase() !== query
      && (followUp || fragments.some((term) => message.text.toLowerCase().includes(term)))));
    const header = '【本会话近期对话（原话片段，未作事实核验）】';
    const packed: string[] = [];
    const delivered: RecentDialogue[] = [];
    for (const message of candidates) {
      const date = new Date(message.at);
      const clock = [date.getHours(), date.getMinutes(), date.getSeconds()].map((part) => String(part).padStart(2, '0')).join(':');
      const line = `- ${clock} ${message.speaker}：${message.text}（事件 #${message.cursor}）`;
      if ([header, ...packed, line].join('\n').length > this.deliveryBudget.autoAvailable()) continue;
      packed.push(line); delivered.push(message);
      if (delivered.length >= 3) break;
    }
    if (!delivered.length) return;
    const text = [header, ...packed].join('\n');
    if (!this.deliveryBudget.commitAuto(current.chat, delivered, text)) return;
    this.saveDeliveryBudget();
    try {
      await this.host.pushEvent({ type: 'xingtuan.memory.recall', source: 'xingtuan', origin: 'internal',
        ts: new Date().toISOString(), senderKey: 'xingtuan.recall', contextDelivery: 'deliver', ephemeral: true,
        meta: { chat: current.chat, entryIds: [], eventRefs: delivered.map((message) => `coo:cursor:${message.cursor}`), chars: text.length }, text });
      this.autoRecallCount += 1;
      this.lastAutoRecallAt = Date.now();
    } catch (error) {
      this.deliveryBudget.cancelAuto(current.chat, delivered, text);
      this.saveDeliveryBudget();
      this.host.log.warn(`近期对话推送失败：${(error as Error).message}`);
    }
  }

  private async autoRecallOnce(): Promise<void> {
    const host = this.host;
    const cfg = this.opts.cfg;
    if (!host) return;
    let evs: EventEnvelope[] = [];
    try {
      evs = host.store.range({ fromCursor: this.watchCursor + 1, limit: 40 });
    } catch {
      return;
    }
    const recentChat = this.refreshRecentDialogue(evs);
    if (!evs.length) return;
    this.watchCursor = evs[evs.length - 1].cursor;
    if (this.deliveryBudget.stats().turnUsed > 0 && evs.some((event) =>
      (event.type === 'qq.message' || event.type === 'desktop-pet.message')
      && (!event.origin || event.origin === 'external') && event.source !== XINGTUAN_ID
      && event.contextDelivery !== 'archive-only')) this.onTurnEnded();
    if (cfg.enabled === false || cfg.memory?.recall?.enabled === false) return;
    if (cfg.memory?.recall?.autoInject === false) return;
    const cooldownMs = Math.max(3, Math.min(120, Number(cfg.memory?.recall?.cooldownSec) || 15)) * 1000;
    for (const e of evs) {
      // Coo 窗口里打字的对话也要触发回想：以前只认 qq.message，主人在窗口里问「你还记得吗」
      // 她一次都不会被触发（2026-10-28 查出来）。
      if (e.type !== 'qq.message' && e.type !== 'desktop-pet.message') continue;
      if (e.origin && e.origin !== 'external') continue;
      if (Date.now() - this.lastAutoRecallAt < cooldownMs) return;
      // QQ 消息形如「【QQ群 某某[group:123] 15:11】昵称(QQ:1)：正文」，只留正文；
      // Coo 窗口的对话正文就在 meta.text 里（`[11:16] [typed] 主人:…` 是兜底解析）。
      const petOwner = String(cfg.memory?.ownerId ?? '').trim();
      let rawBody = '';
      if (e.type === 'desktop-pet.message') {
        const pet = parsePetLine(e, petOwner);
        if (!pet) continue;
        rawBody = pet.body;
      } else {
        const m = /：([\s\S]*)$/.exec(e.text || '');
        rawBody = m ? m[1] : (e.text || '');
      }
      const body = rawBody
        .replace(/\[blob[^\]]*\]/g, '')
        .replace(/\[图片[^\]]*\]/g, '')
        .replace(/\[表情包[^\]]*\]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (body.length < 6) { await this.recallRecentDialogue(e, recentChat); continue; }
      // 去掉 @某人、#消息号、纯符号尾巴 —— 这些不是"内容"，会稀释 BM25
      const query = body
        .replace(/@\d{5,}/g, ' ')
        .replace(/#-?\d{5,}/g, ' ')
        .replace(/^[\s\p{P}\p{S}]+/u, '')
        .trim()
        .slice(0, 120);
      if (query.length < 4) { await this.recallRecentDialogue(e, recentChat); continue; }
      if (!/[\p{Script=Han}A-Za-z]/u.test(query)) continue;
      // 过滤层：这句话本身就没信息量（图片转述/十六进制/裸链接/太短）就别去检索了
      if (queryTooThin(query, this.opts.cfg.memory?.filter)) { await this.recallRecentDialogue(e, recentChat); continue; }
      // 铁律触发（rules.ts）：这句话踩到某条规矩 → 单独推一条提醒讲清细节。
      // 常驻的那份摘要已经在环境提示词里了，这里补的是「哪一条、为什么」。
      try {
        const rs = this.rules();
        const hit = rs.length ? matchRules(rs, query) : [];
        if (hit.length) {
          await host.pushEvent({
            type: 'xingtuan.rules.alert',
            source: 'xingtuan',
            origin: 'internal',
            ts: new Date().toISOString(),
            senderKey: 'xingtuan.rules',
            contextDelivery: 'deliver',
            text: formatRuleAlert(hit),
          });
        }
      } catch {
        /* 铁律提醒失败不该拖累回想 */
      }
      // 会话标识：正常情况下 meta.conv 是 'group:123' 这样的字符串；但真实事件里也见过
      // `{kind:'private', id:'123'}` 这种对象（本机 809 条里就有 2 条）。对象直接 String() 会变成
      // "[object Object]"，隐私闸匹配不上就静默放行一切 —— 这里统一归一成 kind:id。
      const convMeta = (e.meta as Record<string, unknown> | undefined)?.conv as unknown;
      const convRaw = typeof convMeta === 'string'
        ? convMeta
        : convMeta && typeof convMeta === 'object'
          ? [String((convMeta as { kind?: unknown }).kind ?? ''), String((convMeta as { id?: unknown }).id ?? '')].filter(Boolean).join(':')
          : String(e.senderKey || '');
      // Coo 窗口里没有 QQ 会话号：按「和主人的私聊」算，这样私聊记忆才不会被当跨会话挡掉
      const conv = e.type === 'desktop-pet.message' && petOwner ? `private:${petOwner}` : convRaw;
      let hits: Hit[] = [];
      let strong: Hit[] = [];
      let poolSize = 0;
      let echoStripped = 0;
      let passedEntries: Entry[] = [];
      let ms = 0;
      let degradeReason: DegradeReason = 'disabled';
      const recallStartedAt = Date.now();
      const deadlineMs = this.recallDeadline(recallStartedAt);
      const autoTime = { asOf: Date.now() };
      const autoScope = sourceChatKey(conv, loadChatAlias(String(cfg.memory?.dir ?? '')));
      const trace = new MemoryTrace({ turnId: this.receiptTurn, trigger: 'auto', scope: autoScope, query,
        budget: this.deliveryBudget.autoAvailable(), temporal: autoTime });
      let deliveredForReceipt: Hit[] = [];
      let attemptedText = '';
      try {
        const view = selectRecallEntries(this.memoryEntries(), { temporal: autoTime,
          scope: { chat: autoScope, ownerId: petOwner, aliases: loadChatAlias(String(cfg.memory?.dir ?? '')) } });
        for (const excluded of view.excluded) trace.note(excluded.entry, 'eligibility', excluded.reason);
        const entries = view.entries;
        passedEntries = entries;
        if (entries.length === 0) {
          this.finishMemoryTrace(trace, '', [], 'empty');
          await this.recallRecentDialogue(e, recentChat);
          continue;
        }
        const index = indexFor(entries, this.edgeList());
        // 2026-10-28 第二轮（依据 团队产出/18 + 30 条真实消息盲标实测）：
        // 原来「绝对分 minScore + lex 兜底」等价于只放行近乎原句的条目 —— 该想起的 10 条只抓到 5 条。
        // 现在改成：多路召回 → 剔掉「这条消息自己」 → 按覆盖度重排（src/memory/rerank.ts）→ 再交给四道闸。
        // 网格实测 covMin=0.25 / cap=2：抓到 9/10、注入 15/30、pick 精度 48%（原 5/10、8/30、55%）。
        const win = resolveTimeWindow(query);
        const core = coreQuery(query);
        const queries = [...(core && core !== query ? [core] : []), ...this.variantsFor(query)];
        const rr = recallReranked(entries, query, {
          onDecision: (hit, stage, reason) => trace.note(hit, stage, reason, hit.final),
          index,
          poolTopK: Number(cfg.memory?.recall?.poolTopK ?? 12),
          covMin: Number(cfg.memory?.recall?.covMin ?? 0.25),
          lengthPenalty: true,
          recencyHalfLifeDays: 14,
          selfNarrativeCovMin: 0.42,
          cap: Number(cfg.memory?.recall?.cap ?? 2),
          stripEcho: cfg.memory?.recall?.stripEcho !== false,
          // 说法扩展（expand.ts）：同一件事换个说法也查得到。
          // 每路单独检索、再在 rerank 里合并 —— 不拼成长查询，拼起来 BM25 分母会失真。
          queries,
        // 别名钩子（2026-11-05）：她写记忆时记下的「以后会怎么问」，命中直接置顶
        aliases: this.aliasMap(),
          within: win,
          // 场景锚（v4 §2.11 本地化）：同一会话 ×1.12、同一时段 ×1.05。
    // conv 是 `private:100000001` / `group:123`，条目里是 `私聊（100000001）`，
          // search 内部按号码比对，所以两种写法都认。
          scene: { chat: conv, hour: new Date(e.ts).getHours() },
          // 心情一致召回（AFT）：她现在低落时更容易想起低落的事、明朗时更容易想起开心的事。
          // 心情平静返回 undefined —— 这条通道在平静的日子里完全不参与。
          mood: this.moodCtxFor(),
          moodWeight: this.moodRecallWeight(),
        });
        hits = rr.hits;
        poolSize = rr.poolSize;
        echoStripped = rr.echoStripped;
        const hybrid = await this.hybridRecallFor(entries, query, rr.hits, queries, deadlineMs);
        hits = hybrid.hits;
        degradeReason = hybrid.degradeReason;
        trace.receipt.reasonCounts[`hybrid:${degradeReason}`] = 1;
        if (hybrid.rerankDegraded) trace.receipt.reasonCounts[`rerank:${hybrid.rerankDegraded}`] = 1;
        for (const hit of hits) if (hit.semantic) trace.note(hit, 'semantic', 'candidate', hit.final);
        strong = hits;
        ms = Date.now() - recallStartedAt;
      } catch (err) {
        trace.receipt.reasonCounts['request:retrieval-error'] = 1;
        this.finishMemoryTrace(trace, '', [], 'failed');
        host.log.warn(`自动回想检索失败：${(err as Error).message}`);
        return;
      }
      // 聚合块 / 人物卡伪条目已在 rerank.recallPool 里过滤（真人原句优先）
      if (poolSize > 0) host.log.debug?.(`回想重排：池 ${poolSize} 条 → 剔回声 ${echoStripped} → 覆盖度留 ${strong.length}`);
      // 2026-10-28 实测 30 条真实消息：Top1 里 21 条是「回声」（就是这条消息本身）→ 三道闸（gate.ts）
      const memoryDir = String(cfg.memory?.dir || '').trim();
      // 群名↔群号对照表 60 秒重读一次：归档那边一写进来就能用上，否则隐私闸会把本群记忆误判成跨群丢掉
      if (!this.chatAlias || Date.now() - this.chatAliasAt > 60 * 1000) {
        this.chatAlias = memoryDir ? loadChatAlias(memoryDir) : new Map();
        this.chatAliasAt = Date.now();
      }
      const gated = gateHits(strong, {
        query,
        chat: conv,
        entries: passedEntries,
        minShared: Number(cfg.memory?.recall?.minShared ?? 2),
        echoWindowMin: Number(cfg.memory?.recall?.echoWindowMin ?? 10),
        dfMaxCount: Number(cfg.memory?.recall?.dfMaxCount ?? 8),
        crossChat: cfg.memory?.recall?.crossChat === true,
        aliases: this.chatAlias ?? undefined,
      });
      // 过滤层（注入侧）：同一套分数卡一道质量门槛 —— 群里别人的闲聊不再主动往她脑子里倒，
      // 条目仍在库里，xingtuan_memory 和她自己 grep 都查得到。
      const quality = admitHits(gated.kept, new Map(passedEntries.map((e) => [String(e.id), e])), {
        cfg: this.opts.cfg.memory?.filter,
        ownerId: String(this.opts.cfg.memory?.ownerId ?? '').trim(),
        selfId: String(this.opts.cfg.memory?.selfId ?? '').trim(),
        chat: conv, rules: this.rules().map((r) => String(r.text ?? '')),
      });
      if (quality.dropped > 0) host.log.debug?.(`回想质量闸：${quality.dropped} 条低于 injectMin（best=${quality.best}）`);
      const gatedIds = new Set(gated.kept.map((hit) => hit.id));
      for (const hit of strong) if (!gatedIds.has(hit.id)) trace.note(hit, 'gate', 'rejected');
      const qualityIds = new Set(quality.kept.map((hit) => hit.id));
      for (const hit of gated.kept) if (!qualityIds.has(hit.id)) trace.note(hit, 'quality', 'inject-min');
      const finalHits = this.deliveryBudget.unseen(conv, quality.kept);
      const unseenIds = new Set(finalHits.map((hit) => hit.id));
      for (const hit of quality.kept) if (!unseenIds.has(hit.id)) trace.note(hit, 'dedup', 'already-delivered');
      // 复习回路：这句话碰到哪几条，就给那几条刷 lastSeenAt / recallCount（碰不到就什么都不做）
      this.touchFor(query);
      if (gated.droppedEcho + gated.droppedNoise + gated.droppedPersona > 0) {
        host.log.debug?.(
          `回想闸：跨会话 ${gated.droppedCrossChat} / 回声 ${gated.droppedEcho} / 噪音 ${gated.droppedNoise} / 人物卡 ${gated.droppedPersona}，留 ${finalHits.length}`
        );
      }
      let pushed = false;
      if (finalHits.length > 0 && this.deliveryBudget.autoAvailable() > 0) {
        // 注入前收拾干净：去掉聚合块前缀，多句只留最长那句（像人话）
        const tidy = (t: string): string => {
          const body = String(t || '').replace(/^group:[^ ]+ @ [^；]*；\s*/, '');
          const parts = body.split(' | ').map((x) => x.replace(/^\??[:：]?\s*/, '').trim()).filter((x) => x.length >= 6);
          const best = parts.sort((a, b) => b.length - a.length)[0] || body;
          return best.replace(/\s+/g, ' ').slice(0, 96);
        };
        // 带「线」：时间 + 说话人 + 出处（实战反馈：只给出处，她还得自己翻文件看谁说的）
        // 保真度提示（decay.ts）：老到只剩印象的条目，就让她用「我记得好像」这种说法，别当确凿事实。
        const fidelityOn = cfg.memory?.recall?.fidelity !== false;
        const entryById = new Map(passedEntries.map((e) => [String(e.id), e]));
        const lines = finalHits.map((h) => (available: number) => {
          const meta = [shortWhen(h.t), String(h.src?.speaker ?? '').trim()].filter(Boolean).join(' ');
          const e = entryById.get(String(h.id));
          const hint = fidelityOn && e ? fidelityHintOf(e) : '';
          return fitMemoryLine(tidy(String(h.text || '')),
            `- ${e && isDerived(e) ? '（派生自述）' : ''}${historyPrefix(h, { eligibleContextEntries: passedEntries })}`,
            `（${meta ? meta + '｜' : ''}${h.src?.file}:${h.src?.line}）${hint}`, available, 96);
        });
        const delivered: Hit[] = [];
        const packed: string[] = [];
        const header = (count: number) => `【想起来了 ${count} 条（因为有人说到「${query.slice(0, 20)}」）】`;
        for (let i = 0; i < lines.length; i++) {
          const available = this.deliveryBudget.autoAvailable() - [header(delivered.length + 1), ...packed].join('\n').length - 1;
          const line = lines[i](available);
          if (!line) { trace.note(finalHits[i], 'assembly', 'budget'); continue; }
          packed.push(line); delivered.push(finalHits[i]);
          trace.note(finalHits[i], 'assembly', 'expanded');
        }
        if (!delivered.length) { this.finishMemoryTrace(trace, '', [], 'blocked'); continue; }
        const recallText = [header(delivered.length), ...packed].join('\n');
        deliveredForReceipt = delivered; attemptedText = recallText;
        if (!this.deliveryBudget.commitAuto(conv, delivered, recallText)) { this.finishMemoryTrace(trace, recallText, delivered, 'blocked'); continue; }
        this.saveDeliveryBudget();
        try {
          await host.pushEvent({
            type: 'xingtuan.memory.recall',
            source: 'xingtuan',
            origin: 'internal',
            ts: new Date().toISOString(),
            senderKey: 'xingtuan.recall',
            contextDelivery: 'deliver',
            ephemeral: true,
            meta: { chat: conv, entryIds: delivered.map((h) => h.id), chars: recallText.length },
            text: recallText,
          });
          this.noteHits(delivered, 'auto');
          pushed = true;
          this.autoRecallCount += 1;
          this.lastAutoRecallAt = Date.now();
        } catch (err) {
          this.deliveryBudget.cancelAuto(conv, delivered, recallText);
          this.saveDeliveryBudget();
          host.log.warn(`自动回想推送失败：${(err as Error).message}`);
        }
      }
      if (finalHits.length && !this.deliveryBudget.autoAvailable() && !attemptedText) trace.receipt.reasonCounts['request:auto-budget'] = 1;
      this.finishMemoryTrace(trace, attemptedText, deliveredForReceipt, pushed ? 'pushed' : attemptedText ? 'failed' : finalHits.length ? 'blocked' : 'empty');
      this.logRetrieve(query, 4, ms, pushed, finalHits, { trigger: 'auto', chat: conv, pushed, degradeReason });
      if (!finalHits.length) await this.recallRecentDialogue(e, recentChat);
    }
  }

  /**
   * 把新到的 QQ 消息按 `memory/<日期>/<会话>.md` 追加。
   * 只读事件库；写的是工作区文件，不动任何事件。
   */
  private async archiveTick(): Promise<void> {
    const host = this.host;
    if (!host) return;
    if (this.opts.cfg.enabled === false || this.opts.cfg.memory?.enabled === false) return;
    const dir = String(this.opts.cfg.memory?.dir || '').trim();
    if (!dir) return;

    this.invalidateBrain();

    // B 批（2026-11-06）：待办巡检挂在这条 120s 心跳上，**放在所有早退之前** ——
    // 没有新消息的深夜正是最需要「到点收尾 / 提前提醒」的时候。
    // 用 await 而不是 void：两个都要写 entries.jsonl，串行才不会互相覆盖。
    await this.promiseTick().catch(() => undefined);
    this.invalidateBrain();
    this.archiveLineCache.clear();

    let events: EventEnvelope[] = [];
    try {
      const latest = host.store.latestCursor();
      if (latest > this.archiveCursor) {
        events = host.store.range({ fromCursor: this.archiveCursor + 1, limit: 800 }) ?? [];
      }
    } catch (err) {
      host.log.warn(`归档读事件失败：${(err as Error).message}`);
      return;
    }
    // 这批没有新事件也继续往下走：QQ 回复的归档（runs 日志）和增量抽取都不靠事件库（2026-11-07）
    const ownerId = String(this.opts.cfg.memory?.ownerId ?? '').trim();
    let emotionAppended = 0;

    for (const e of events) {
      // 她自己的话（2026-10-30 晚）：Coo 把 `pet_say` 存成 `desktop-pet.self` + `kind:'say'`，
      // `contextDelivery:'archive-only'`（只存不投给她），所以**世界读得到、她自己看不到** ——
      // 正好当「青自己的情绪」的数据源。以前这块整条没接，情绪台账 42 条里她 0 条，
      // 面板上那个「现在的心情」其实是别人的情绪均值（青实测发现问题）。
      if (e.type === 'desktop-pet.self') {
        const meta = (e.meta ?? {}) as Record<string, unknown>;
        if (meta.kind === 'say' && this.opts.cfg.emotion?.enabled !== false) {
          try {
            const rec = makeSelfEmotion(
              (meta.beats as Array<{ text?: unknown; mood?: { id?: unknown } | null }> | undefined) ?? [{ text: e.text }],
              { t: String(e.ts ?? '').slice(0, 19), id: `self_${e.cursor}`, at: String(e.ts ?? '') },
            );
            if (rec && e.source === 'desktop-pet') rec.chat = '她自己';
            if (rec && appendEmotion(this.emotionsPath(), rec, this.emotionSeenSet())) {
              emotionAppended += 1;
              this.moodCache = null;
            }
          } catch {
            /* 她的情绪丢了不影响别人的归档 */
          }
        }
        // 她自己的话进记忆（2026-11-02）：以前这里只有情绪、然后无条件 continue，
        // 所以「她自己说过的话」一条都进不了库。现在先判值不值得记：
        //   shadow（默认）→ 只写 self-say.jsonl 台账；
        //   enforce       → 把这一句按普通流水行写进归档 md，交给 extractEntries 收成 self 区条目。
        if (meta.kind === 'say') {
          const selfSay = this.opts.cfg.memory?.selfSay;
          if (selfSay?.enabled !== false && this.opts.cfg.memory?.enabled !== false) {
            const sayText = String(e.text ?? '').trim();
            const verdict = judgeSelfSay(sayText, selfSay);
            const at = String(e.ts ?? '');
            const selfName = String(this.opts.cfg.memory?.selfName ?? '青').trim() || '青';
            const selfIdCfg = String(this.opts.cfg.memory?.selfId ?? '').trim();
            if (verdict.keep || selfSay?.shadow !== false) {
              try {
                appendSelfSayLog(dir, [{
                  at, score: verdict.score, keep: verdict.keep, why: verdict.why.join('；'),
                  shadow: selfSay?.shadow !== false, chat: String((meta as { chat?: unknown }).chat ?? '她自己'),
                  text: sayText.slice(0, 200),
                }]);
              } catch {
                /* 台账写不进去不影响归档 */
              }
            }
            if (verdict.keep && selfSay?.shadow === false && sayText) {
              const day = String(e.ts ?? '').slice(0, 10) || new Date().toISOString().slice(0, 10);
              const chatName = '她自己';
              const safeChat = chatName;
              const file = join(dir, day, `${safeChat}.md`);
              const line = `- ${String(e.ts ?? '').slice(11, 19)} **${selfName}**${selfIdCfg ? `(QQ:${selfIdCfg})` : ''}：${sayText.replace(/\s+/g, ' ').slice(0, 300)}\n`;
              try {
                await mkdir(join(dir, day), { recursive: true });
                const lineNo = this.archiveLineNo(file) + 1;
                await appendFile(file, line, 'utf8');
                try {
                  this.governance()?.captureSource({ chat: chatName, day, at: String(e.ts ?? '').slice(11, 19), line: lineNo,
                    speaker: selfName, speakerId: selfIdCfg, msgId: '', text: sayText.replace(/\s+/g, ' ').slice(0, 300) },
                  sourceMetaFor(e, sayText.replace(/\s+/g, ' '), sayText.replace(/\s+/g, ' ').slice(0, 300)));
                } catch (err) { host.log.warn(`她的发言出处元数据未存入：${(err as Error).message}`); }
              } catch (err) {
                this.archiveLineCache.delete(file);
                host.log.warn(`她自己那句话归档失败：${(err as Error).message}`);
              }
            }
          }
        }
        continue;
      }
      // 两种来源都归档：QQ 收到的消息 + Coo 里直接打字的对话（desktop-pet.message）。
      // 以前只认 qq.message，主人在 Coo 窗口里跟她说的话一条都进不了记忆星团（2026-10-28 查出来）。
      const parsed = parseChatEvent(e, ownerId);
      if (!parsed) continue;
      // 顺手维护「群名 ↔ 群号」对照表：记忆条目的会话标识有三种写法，隐私闸要先归一
      if (parsed.chatName && parsed.chatAddr) {
        if (!this.chatAlias) this.chatAlias = loadChatAlias(dir);
        const norm = parsed.chatName.replace(/[\s,，。!！?？]+/g, '');
        if (norm && this.chatAlias.get(norm) !== parsed.chatAddr) {
          this.chatAlias.set(norm, parsed.chatAddr);
          this.chatAliasDirty = true;
        }
        if (!this.chatAlias.get(parsed.chatAddr)) this.chatAlias.set(parsed.chatAddr, parsed.chatAddr);
      }
      const day = String(e.ts ?? '').slice(0, 10) || new Date().toISOString().slice(0, 10);
      // 归档文件名里带上群号：条目只存 `src.chat`（= 文件名），隐私闸靠它判断「是不是本群」。
      // 只写群名的话，就得依赖 .chat-alias.json 对照表 —— 表是后来才生成的，第一条消息回想时
      // 必然查不到 → 本群记忆被当跨群丢掉（实测 dropCrossChat=N）。带上群号后 self-describing。
      const addrDigits = /(\d{6,})/.exec(String(parsed.chatAddr || ''));
      const namePart = String(parsed.chatName || '未知会话').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40);
      const safeChat = addrDigits ? `${namePart}（${addrDigits[1]}）` : namePart;
      const file = join(dir, day, `${safeChat}.md`);
      // 正文前面常带 qqbot 写的 `#<message_id> ` 标记；正文里不留它，但**归档行要留着**——
      // 行号会随插行/重写漂移（为此修过两次），消息 id 是稳定的证据锚点（2026-10-30）。
      const msgIdM = /^\s*#(-?\d+)\s*/.exec(parsed.body);
      const msgId = platformId((e.meta ?? {}).platformMessageId ?? (e.meta ?? {}).messageId ?? (e.meta ?? {}).message_id ?? (e.meta ?? {}).msgId) || (msgIdM ? msgIdM[1] : '');
      const clean = parsed.body.replace(/^\s*#-?\d+\s*/, '').replace(/\s+/g, ' ').trim();
      if (!clean) continue;
      // 昵称可能为空（0.6.28 私聊里是 `[       ](QQ:…)`）：留个占位，否则 md 行解析不出说话人，
      // 整条消息会被 extract 丢掉（`- HH:MM:SS ****：…` 匹配不上）。
      const who = parsed.personName || '匿名';
      // 把说话人的 QQ 号一起写进流水行：群聊里昵称认不出人，只有号能证明「这句是主人说的」。
      // 老格式没有这个后缀，extract 会退回按会话地址推断（私聊仍然准）。
      const idPart = parsed.personId ? `(QQ:${parsed.personId})` : '';
      const line = `- ${String(e.ts ?? '').slice(11, 19)} **${who}**${idPart}：${msgId ? `#${msgId} ` : ''}${clean.slice(0, 300)}\n`;
      // 规矩候选捕获（rulemine.ts）：「捕获自动、生效手动」——
      // 只把像规矩的原句写进 rules.pending.jsonl（不生效、不进前缀、0 token），
      // 主人把它挪进 rules.md 才算铁律。自动生效会让她给自己加一条假约束。
      if (this.opts.cfg.memory?.rules?.mine !== false) {
        try {
          const cand = mineRules(clean, { chat: safeChat, speaker: who });
          if (cand) {
            const existing = this.rules().map((r) => r.text);
            appendPending(this.rulesPendingFile(), cand, existing);
          }
        } catch {
          /* 捕获失败不影响归档 */
        }
      }
      try {
        await mkdir(join(dir, day), { recursive: true });
        const lineNo = this.archiveLineNo(file) + 1;
        await appendFile(file, line, 'utf8');
        try {
          this.governance()?.captureSource({ chat: safeChat, day, at: String(e.ts ?? '').slice(11, 19), line: lineNo,
            speaker: who, speakerId: parsed.personId || '', msgId, text: clean.slice(0, 300) },
          { ...sourceMetaFor(e, clean, clean.slice(0, 300)), ...(msgId ? { messageId: msgId } : {}) });
        } catch (err) { host.log.warn(`新消息出处元数据未存入：${(err as Error).message}`); }
      } catch (err) {
        this.archiveLineCache.delete(file);
        host.log.warn(`归档写入失败：${(err as Error).message}`);
        break;
      }
      // 情绪记录（emotion.ts）：跟归档同源、同一遍扫，但**不看事实过滤**——
      // 「烦死了」「太好了吧」过不了 isFactSentence（进不了记忆），可它们正是情绪本身。
      // 词典抽取、零模型调用；写不进台账也不影响归档。
      if (this.opts.cfg.emotion?.enabled !== false) {
        try {
          const rec = makeEmotion(clean, {
            t: `${day}T${String(e.ts ?? '').slice(11, 19)}`,
            chat: safeChat,
            speaker: who,
            speakerId: String(parsed.personId ?? ''),
            file: `${day}/${safeChat}.md`,
            line: this.archiveLineCache.get(file) ?? 0,
            // 用消息 id 去重：同一行重扫/重投不会重复记情绪（行号会漂，id 不会）
            id: msgId ? `m_${msgId}` : '',
          });
          if (rec && appendEmotion(this.emotionsPath(), rec, this.emotionSeenSet())) {
            emotionAppended += 1;
            this.moodCache = null;
          }
        } catch {
          /* 情绪丢了不影响归档和记忆 */
        }
      }
    }

    // 台账太长就裁一次（只有这次真的写进去才检查，别每 2 分钟读一遍文件）
    if (emotionAppended > 0) {
      try {
        compactEmotions(this.emotionsPath());
      } catch {
        /* 裁不掉不影响使用 */
      }
    }

    // 工具调用回执单独留存；没有结构化任务证据时 outcome 一直为 unknown。
    try {
      const gov = this.governance();
      if (gov) harvestToolReceipts(join(dirname(dirname(dir)), 'data', 'runs'), join(dir, '.receipt-state.json'), (receipt, entity) => {
        gov.recordToolReceipt(receipt);
        if (entity) this.harvestBiliEntity(entity);
      });
    } catch (err) { host.log.warn(`工具回执留存失败：${(err as Error).message}`); }
    // 她自己在 QQ 里发出去的话（runs 日志，不在事件库）—— 先归档，下面同一轮就抽成条目
    try {
      await this.archiveSelfSends();
    } catch (err) {
      host.log.warn(`她自己的话归档失败：${(err as Error).message}`);
    }
    // 归档之后立刻抽命题进 entries.jsonl —— 「说一句话就长一条记忆」，不等夜里批量重建。
    try {
      await this.ingestNewArchive();
    } catch (err) {
      host.log.warn(`记忆抽取失败：${(err as Error).message}`);
    }
    // 顺手把攒着的命中计数落盘（默认 2 分钟一次，量小、可以接受）
    try {
      await this.flushHits();
    } catch {
      /* 计数丢了不影响召回 */
    }
    // 攒着的 co / temporal 边一起落盘（同批想起来的事，下次互相带出来）
    try {
      this.flushEdges();
    } catch {
      /* 边丢了不影响召回 */
    }
    // 复习回路（touch.ts）→ 把 touchPending 并进磁盘条目。
    // 2026-10-30 之前这里遍历 memoryCache，但同一个 tick 的抽取会把它置空 → touches 全丢
    // （实测 lastSeenAt/recallCount = 0/354）。现在按 id 清单落，跟缓存是否还在无关。
    if (this.touchPending.size > 0) {
      try {
        const all = loadEntries(this.entriesFile());
        const byId = new Map(all.map((e) => [String(e.id), e]));
        let touched = 0;
        for (const [id, t] of this.touchPending) {
          const disk = byId.get(id);
          if (!disk) continue;
          disk.lastSeenAt = t.at;
          disk.recallCount = Number(disk.recallCount || 0) + t.n;
          touched += 1;
        }
        if (touched) {
          saveEntries(this.entriesFile(), all);
          this.memoryCache = null;
        }
        this.touchPending.clear();
        this.memoryDirty = false;
      } catch (err) {
        host.log.warn(`复习回路落盘失败：${(err as Error).message}`);
      }
    } else if (this.memoryDirty) {
      this.memoryDirty = false;
    }

    this.archiveCursor = events[events.length - 1]?.cursor ?? this.archiveCursor;
    try {
      await writeFile(this.archiveStateFile(), JSON.stringify({ cursor: this.archiveCursor }), 'utf8');
    } catch {
      /* 记不下就下次重扫，最多重复几行 */
    }
    // 别名表有变化就落盘（隐私闸和面板都靠它把群名/群号认成同一处）
    if (this.chatAliasDirty && this.chatAlias) {
      try {
        saveChatAlias(dir, this.chatAlias);
        this.chatAliasDirty = false;
      } catch (err) {
        host.log.warn(`会话别名表写入失败：${(err as Error).message}`);
      }
    }
    this.invalidateBrain();
  }

  /**
   * 她在 QQ 里发出去的话进归档（2026-11-07）。
   *
   * 事件库里她的发言只有桌宠气泡（`desktop-pet.self` + `kind:'say'`）；`qq_send` 只留一条
   * `kind:'activity'`（「做了:qq_send」），正文不在事件里。正文在
   * `<Coo 数据目录>\runs\<run>\toolcalls.jsonl` 的 `args.text`，这里增量读它。
   *
   * 和桌宠气泡共用 `memory.selfSay` 的判据（第一人称 + 判断/决定/承诺/情绪、长度），
   * `shadow=true` 只写 `self-say.jsonl` 台账；关掉 shadow 才写 `<日期>/她自己.md`，
   * 再由 extractEntries 收成 `region=self` 的条目（说话人 = selfName）。
   */
  private async archiveSelfSends(): Promise<void> {
    const host = this.host;
    if (!host) return;
    if (this.opts.cfg.enabled === false || this.opts.cfg.memory?.enabled === false) return;
    const selfSay = this.opts.cfg.memory?.selfSay;
    if (selfSay?.enabled === false || selfSay?.fromRuns === false) return;
    const dir = String(this.opts.cfg.memory?.dir || '').trim();
    if (!dir) return;
    // memory → workspace → companion；runs 在 companion\data\runs
    const runsDir = join(dirname(dirname(dir)), 'data', 'runs');
    let picks: Awaited<ReturnType<typeof harvestSelfSends>> = [];
    try {
      picks = harvestSelfSends(runsDir, join(dir, '.selfsend-state.json'), {
        enabled: true,
        tools: selfSay?.tools,
        maxRuns: 2,
        minChars: 4,
      });
    } catch {
      return;
    }
    if (!picks.length) return;
    const selfName = String(this.opts.cfg.memory?.selfName ?? '青').trim() || '青';
    const selfId = String(this.opts.cfg.memory?.selfId ?? '').trim();
    const shadow = selfSay?.shadow !== false;
    const rows: Array<Parameters<typeof appendSelfSayLog>[1][number]> = [];
    let archived = 0;
    for (const p of picks) {
      const verdict = judgeSelfSay(p.text, selfSay);
      if (verdict.keep || !shadow) {
        rows.push({
          at: p.ts,
          score: verdict.score,
          keep: verdict.keep,
          why: verdict.why.join('；'),
          shadow,
          chat: p.to || '聊天',
          text: p.text.slice(0, 200),
        });
      }
      if (!verdict.keep || shadow) continue;
      const day = p.ts.slice(0, 10) || new Date().toISOString().slice(0, 10);
      const clock = p.ts.slice(11, 19) || '00:00:00';
      const line = `- ${clock} **${selfName}**${selfId ? `(QQ:${selfId})` : ''}：${p.text.slice(0, 300)}\n`;
      try {
        await mkdir(join(dir, day), { recursive: true });
        const file = join(dir, day, '她自己.md');
        const lineNo = this.archiveLineNo(file) + 1;
        await appendFile(file, line, 'utf8');
        try {
          const toolCallRef = `tool:${p.run}:${p.callId || `seq:${p.seq}`}`;
          this.governance()?.captureSource({ chat: '她自己', day, at: clock, line: lineNo,
            speaker: selfName, speakerId: selfId, msgId: '', text: p.text.slice(0, 300) },
          { eventRef: toolCallRef, toolCallRef, sourceKind: 'assistant-speech', sourceWorld: p.tool || 'qq_send', capturedAt: p.ts,
            originalChars: p.text.length, storedChars: p.text.slice(0, 300).length, truncated: p.text.length > 300 });
        } catch (err) { host.log.warn(`QQ 发言出处元数据未存入：${(err as Error).message}`); }
        archived += 1;
      } catch {
        this.archiveLineCache.delete(join(dir, day, '她自己.md'));
        /* 单行写不进去不影响后面的 */
      }
    }
    if (rows.length) {
      try {
        appendSelfSayLog(dir, rows);
      } catch {
        /* 台账写不进去不影响归档 */
      }
    }
    if (archived > 0) host.log.info(`她自己说的话归档：+${archived} 条（QQ）`);
  }

  /**
   * 日记进记忆：仅当用户在 worlds.xingtuan.memory.journalFile 显式填写了路径时，
   * 才按 `region=game|self`、`speaker=她` 增量导入 entries（状态在 `.journal-ingest.json`）。
   */
  private async ingestJournalArchive(): Promise<void> {
    const host = this.host;
    if (!host) return;
    if (this.opts.cfg.enabled === false || this.opts.cfg.memory?.enabled === false) return;
    const dir = String(this.opts.cfg.memory?.dir || '').trim();
    const journalFile = String(this.opts.cfg.memory?.journalFile ?? '').trim();
    if (!dir || !journalFile) return;
    const ownerId = String(this.opts.cfg.memory?.ownerId ?? '').trim();
    const selfName = String(this.opts.cfg.memory?.selfName ?? '青').trim() || '青';
    const selfId = String(this.opts.cfg.memory?.selfId ?? '').trim();
    try {
      const r = ingestJournal({ memoryDir: dir, journalFile, ownerId, selfName, selfId });
      if (r.added > 0) {
        this.memoryCache = null;
        host.log.info(`日记进记忆：+${r.added} 条（journal.jsonl）`);
      }
    } catch (err) {
      host.log.warn(`日记进记忆失败：${(err as Error).message}`);
    }
  }

  /**
   * 增量抽取（把归档里的新对话变成 entries.jsonl 的命题）。
   *
   * 0.2.1 之前两个毛病（2026-10-28 修）：
   *   ① 只扫最近 3 个日期目录（`slice(-3)`）—— Coo 停一周再开，中间几天的新会话永远进不来；
   *   ② 用「行数 > 上次行数」当增量条件 —— md 被重写/插行时行号会漂，同一句话被当新条目。
   * 现在：扫全部日期目录，靠 `(mtime, size)` 判断这个文件变没变（没变只花一次 stat），
   * 变了的文件整份重抽，去重交给 appendEntries 的「id + 内容指纹」。
   * 每次最多处理 INGEST_MAX_FILES 个文件，剩下的下一轮继续，避免一次卡住事件循环。
   */
  private async ingestNewArchive(): Promise<void> {
    const dir = String(this.opts.cfg.memory?.dir ?? '').trim();
    if (!dir) return;
    if (this.opts.cfg.memory?.recall?.enabled === false) return;
    const entriesFile = this.entriesFile();
    const stateFile = join(dir, '.ingest-state.json');
    if (!this.ingestState) {
      try {
        this.ingestState = JSON.parse((await readFile(stateFile, 'utf8')) || '{}') as Record<string, IngestMark>;
      } catch {
        this.ingestState = {};
      }
    }
    const state = this.ingestState as Record<string, IngestMark>;
    let days: string[] = [];
    try {
      days = (await readdir(dir)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
    } catch {
      return;
    }
    // 主人的 QQ 走配置（worlds.xingtuan.memory.ownerId）：写死某一个人的号会让「主人权重 4.0」
    // 在别人机器上永远不生效，也等于把作者数据带进了包里。空 = 不区分主人，一律按其他人 1.5。
    const ownerId = String(this.opts.cfg.memory?.ownerId ?? '').trim();
    // 过滤层要的两样上下文：最近 200 条正文（算重复）、铁律原文（命中加分）
    const filterRecent = this.memoryEntries().slice(-200).map((e) => String(e.text ?? ""));
    const filterRules = this.rules().map((r) => String(r.text ?? ""));
    // 容量闸（capacity.ts）：到了硬上限就**不再摄入新命题**，只留合并/改字段。
    // 为什么卡在这里：抽取是唯一会无限长大的写入口；不卡它，涨到几万条会先撞检索的 300ms
    // 预算闸，然后表现为「静默不注入」—— 比明确报错更难查。
    const cap = checkCapacity(this.memoryEntries(), this.opts.cfg.memory?.capacity);
    if (!shouldIngest(cap)) {
      const capRec = recordCapacity(dir, cap);
      if (capRec.shout) this.host?.log.warn(`记忆库容量 ${formatCapacityHint(cap)} —— 本轮跳过摄入`);
      return;
    }
    let totalAdded = 0;
    let lastText = '';
    let dirty = false;
    let budget = INGEST_MAX_FILES;
    for (const day of days) {
      if (budget <= 0) break;
      let files: string[] = [];
      try {
        files = (await readdir(join(dir, day))).filter((f) => f.endsWith('.md') && f !== '工具回执.md');
      } catch {
        continue;
      }
      for (const f of files) {
        if (budget <= 0) break;
        const rel = `${day}/${f}`;
        const full = join(dir, day, f);
        let st: { mtimeMs: number; size: number };
        try {
          st = await stat(full);
        } catch {
          continue;
        }
        const prev = state[rel];
        const prevMt = typeof prev === 'object' && prev ? Number(prev.mt) || 0 : 0;
        const prevSz = typeof prev === 'object' && prev ? Number(prev.sz) ?? -1 : -1;
        // 文件没动过 → 只花一次 stat，不读不抽
        if (prevMt === st.mtimeMs && prevSz === st.size) continue;
        budget -= 1;
        let content = '';
        try {
          content = await readFile(full, 'utf8');
        } catch {
          continue;
        }
        this.invalidateBrain();
        const chat = f.replace(/\.md$/, '');
        const raw = extractEntries(content, {
          date: day, chat, file: rel, ownerId,
          selfId: String(this.opts.cfg.memory?.selfId ?? '').trim(),
          selfName: String(this.opts.cfg.memory?.selfName ?? '青').trim(),
        }) as Parameters<typeof appendEntries>[1];
        if (raw.length) {
          // 整份重抽：行号会变、id 不会（id 用时间+内容指纹），重复的由 appendEntries 挡掉
          // strict 模式（v0.7.1）：新候选先标 pending，不参与检索，人工过一遍才生效。
          // 默认 auto：桌宠上「每条都等人点」等于她不记事 —— 所以自动生效、靠回滚兜底。
          const strict = this.opts.cfg.memory?.review?.mode === 'strict';
          const admitted = applyAdmission(raw, {
            cfg: this.opts.cfg.memory?.filter, dir, ownerId,
            selfId: String(this.opts.cfg.memory?.selfId ?? '').trim(),
            chat, recent: filterRecent, rules: filterRules,
          });
          if (admitted.log.length) appendFilterLog(dir, admitted.log);
          if (strict) {
            for (const entry of admitted.entries) {
              if (entry.state === undefined || entry.state === 'active') entry.state = 'pending';
            }
          }
          const res = this.writeMemoryEntries(admitted.entries, { ownerId, batch: `ingest-${day}` });
          // 出处存档（v0.7.0）：把这份 md 的原始流水行另存一份，并把本批命题钉上去。
          // 抽不出命题的文件不存（纯闲聊不值得占盘），但只要有命题，整份流水都留 ——
          // 否则「她记岔了」的时候，你想核对的往往正是前后那几句。
          const gov = this.governance();
          if (gov) {
            try {
              const g = gov.indexArchive({ chat, day, file: rel, content, entries: res.entries.filter((entry) => entry.src?.file === rel) });
              if (g.linked > 0) {
                const st = gov.stats();
                this.govRows = st.rows;
                this.govLinked = st.linked;
              }
            } catch (err) {
              this.host?.log.warn(`出处存档写入失败（不影响记忆本体）：${(err as Error).message}`);
            }
          }
          if (res.added > 0) {
            totalAdded += res.added;
            const lastOne = raw[raw.length - 1] as { text?: string };
            lastText = String(lastOne.text ?? '').slice(0, 40) || lastText;
            // 新命题进来 → 检索缓存作废，下一次回想立刻能看到
            this.memoryCache = null;
          }
        }
        state[rel] = { n: content.split(String.fromCharCode(10)).filter((l) => l.trim()).length, mt: st.mtimeMs, sz: st.size };
        dirty = true;
      }
    }
    if (dirty) {
      try {
        await writeFile(stateFile, JSON.stringify(state), 'utf8');
      } catch {
        // 写不下就下次重抽，靠 appendEntries 去重兜底
      }
    }
    try {
      const all = loadEntries(entriesFile);
      this.memTotal = all.filter((x) => !x.invalid).length;
      const today = new Date().toISOString().slice(0, 10);
      this.memTodayAdded = all.filter((x) => !x.invalid && String(x.t || '').slice(0, 10) === today).length;
    } catch {
      // 数不出来就保持旧值，不编造
    }
    if (totalAdded > 0) {
      this.lastIngestAt = Date.now();
      this.lastIngestAdded = totalAdded;
      this.lastIngestText = lastText;
      this.host?.log.info(`记住 ${totalAdded} 条新命题（entries.jsonl）`);
      this.refreshMonthRoutes();
    }
  }

  /**
   * 命中台账的旧文件（`.hits.json`）。现在改用 hits.ts 的 append-only 台账
   * （`entries.hits.jsonl`），这个文件只用来做**一次性迁移**：里面的老计数搬进台账后清空。
   */
  private legacyHitFile(): string {
    return join(String(this.opts.cfg.memory?.dir ?? ''), '.hits.json');
  }

  /**
   * 记一笔「这条被想起来过」。只在内存里累加，随 archiveTick（默认 2 分钟）统一落盘 ——
   * 自动回想最密 1.5 秒一次，每次回想都写文件太浪费。
   */
  private noteHits(hits: Hit[], trigger: 'tool' | 'auto' = 'tool'): void {
    if (!hits || !hits.length) return;
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    for (const h of hits) {
      const id = String(h?.id || '');
      if (!id) continue;
      if (trigger === 'auto') {
        const occurredAt = Date.parse(h.t);
        if (!Number.isFinite(occurredAt) || nowMs - occurredAt > 3 * 86_400_000) continue;
      }
      const cur = this.hitPending.get(id);
      if (cur) {
        cur.n += 1;
        if (now > cur.last) cur.last = now;
      } else {
        this.hitPending.set(id, { n: 1, last: now });
      }
    }
    // 同一批被想起来的记忆两两连 co 边（v4 §2.12）：让「一起想起过的事」下次互相带出来。
    this.queueCoEdges(hits.map((h) => String(h?.id || '')));
  }

  /**
   * 把内存里的命中计数写进 append-only 台账（2026-10-30 从 1.0 的 hits.ts 换上）。
   *
   * 为什么换掉原来的 `.hits.json`：那个文件是「整份 JSON 重写 + 累加」，
   * ① 每次 flush 都要读全文再写回；② 巩固那步用的是 `e.hits += n`，
   * 万一在「saveEntries 成功、'.hits.json' 还没清空」之间崩了，下次会**重复累加**。
   * 台账的折叠语义是 `max(主库, 台账)`，天然幂等，崩多少次都不会双计。
   */
  private async flushHits(): Promise<void> {
    const dir = String(this.opts.cfg.memory?.dir ?? '').trim();
    if (!dir) return;
    // 一次性迁移：老 .hits.json 里攒下的计数搬进台账，再把老文件清空。
    // 注意：recordHits 会对 ids 做去重，所以**一条 id 一次**地写，才能保住 n>1 的计数。
    try {
      const legacy = this.legacyHitFile();
      if (existsSync(legacy)) {
        const raw = JSON.parse(await readFile(legacy, 'utf8')) as Record<string, { n?: number; last?: string }>;
        let moved = 0;
        for (const [id, v] of Object.entries(raw || {})) {
          if (!id) continue;
          const n = Math.min(20, Math.max(1, Number(v?.n) || 1));
          for (let i = 0; i < n; i += 1) recordHits(dir, [id], String(v?.last || new Date().toISOString()));
          moved += n;
        }
        if (moved > 0) this.host?.log.info(`命中台账迁移：${moved} 次计数从 .hits.json 搬到 entries.hits.jsonl`);
        await writeFile(legacy, '{}', 'utf8');
      }
    } catch {
      /* 迁移失败不影响新台账 */
    }
    if (!this.hitPending.size) return;
    try {
      recordHits(dir, [...this.hitPending.keys()], new Date().toISOString());
      this.hitPending.clear();
    } catch (err) {
      this.host?.log.warn(`命中台账写入失败：${(err as Error).message}`);
    }
  }

  /**
   * 边表路径（`<memory>/edges.jsonl`）：temporal（同会话 2 小时内）与 co（同轮共激活）都落这里。
   */
  private edgesFile(): string {
    return join(String(this.opts.cfg.memory?.dir ?? ''), 'edges.jsonl');
  }

  /**
   * 读边表（按 mtime 缓存）。
   *
   * 数组引用在文件不变时保持同一个 —— `indexFor(entries, edges)` 靠引用判等来决定要不要重建索引，
   * 每次返回新数组会让检索索引每个 tick 都被重建。
   */
  private edgeList(): Edge[] {
    if (!String(this.opts.cfg.memory?.dir ?? '').trim()) return EMPTY_EDGES;
    const file = this.edgesFile();
    let mt = 0;
    try {
      mt = existsSync(file) ? statSync(file).mtimeMs : 0;
    } catch {
      mt = 0;
    }
    if (this.edgeCache && this.edgeCache.mtime === mt) return this.edgeCache.edges;
    const { edges, seen } = readEdges(file);
    this.edgeCache = { mtime: mt, edges, seen };
    return edges;
  }

  /** 攒 co 边：同一批被想起来的 2 条记忆两两连边（v4 §2.12 的 co，权重 1.00）。 */
  private queueCoEdges(ids: string[]): void {
    if (!ids || ids.length < 2) return;
    if (this.edgePending.length >= 200) return;
    this.edgePending.push(...coEdgesOf(ids));
  }

  /** 把攒下的边写进 edges.jsonl（已存在的跳过）；写完让边缓存失效。 */
  private flushEdges(): void {
    if (!this.edgePending.length) return;
    const pending = this.edgePending;
    this.edgePending = [];
    if (!String(this.opts.cfg.memory?.dir ?? '').trim()) return;
    try {
      this.edgeList(); // 确保看到文件里已有的边
      const seen = this.edgeCache?.seen ?? new Set<string>();
      const n = appendEdges(this.edgesFile(), pending, seen);
      if (n > 0) this.edgeCache = null;
    } catch (err) {
      this.host?.log.warn(`边表写入失败：${(err as Error).message}`);
    }
  }

  /**
   * 查询说法扩展（expand.ts）：同一件事换个说法也查得到。
   *
   * 实测取证（1.0 那边的数据）：「狗尾巴草」候选 4 条，换成「那根草」候选 0 条 ——
   * 这不是「想起来」，是搜索框。扩展全走规则（同义表 + 代词还原 + 去虚词），零 token。
   *
   * 高频弱词（截图/表情包/图）不参与扩展：拿它们当桥梁会把不相干的条目顶上来。
   */
  private variantsFor(q: string): string[] {
    const oc = this.opts.cfg.memory?.recall?.expand;
    if (oc?.enabled === false) return [];
    const max = Math.max(0, Math.min(8, Number(oc?.maxVariants ?? 3)));
    if (!max) return [];
    try {
      const vs: QueryVariant[] = expandQuery(q);
      return vs
        .filter((v) => v && v.q && v.q !== q && v.q.length >= 2)
        .slice(0, max)
        .map((v) => v.q);
    } catch {
      return [];
    }
  }

  /**
   * 复习回路（touch.ts）：用这句话去「碰」记忆 —— 碰到的条目刷 lastSeenAt、recallCount+1。
   *
   * 为什么需要：`hits` 只记「真的注入进提示词的」，实测召回只碰到全库 5% 左右；
   * 剩下 95% 的记忆永远收不到任何信号 → 衰减一路降到底 → 「记忆会淡」且「永不回温」。
   * 判据用「判别性 bigram」（df≤8 且至少命中 2 个），不是裸 includes —— 否则「一个/今天」到处命中。
   */
  private touchFor(text: string): void {
    const tc = this.opts.cfg.memory?.recall?.touch;
    if (tc?.enabled === false) return;
    const entries = this.memoryEntries();
    if (!entries || entries.length === 0) return;
    try {
      const r = touchMemories(entries, text, Date.now(), { maxTouch: Number(tc?.maxTouch ?? 5) });
      if (!r.touched.length) return;
      // 记进待落盘清单：不能只靠 memoryCache —— 同一次 tick 的抽取会把它置空（见字段注释）
      const at = new Date().toISOString();
      for (const t of r.touched) {
        const cur = this.touchPending.get(String(t.id));
        if (cur) {
          cur.n += 1;
          cur.at = at;
        } else {
          this.touchPending.set(String(t.id), { n: 1, at });
        }
      }
      this.memoryDirty = true;
    } catch {
      /* 碰不到不影响召回 */
    }
  }

  /** 铁律文件路径（`<memory>/rules.md`，一行一条，`- ` 开头）。 */
  private rulesFile(): string {
    return join(String(this.opts.cfg.memory?.dir ?? ''), 'rules.md');
  }

  /** 表达校准文件（默认 `<memory>/expression.md`，整段自由文本）。 */
  private styleFile(): string {
    return join(String(this.opts.cfg.memory?.dir ?? ''), 'expression.md');
  }

  /**
   * 表达校准（2026-10-30，采纳自 memory_companion 的 prompt-reminder 思路）。
   *
   * 解决的是「历史台词里的语气把当前人格带偏」：把当前人格文件里的表达规则作为**本轮临时参考**
   * 追加进去，并明确「历史台词只供核对事实，语气由当前提示决定」。
   *
   * 为什么不是 xingtuan_check：体检要她贴原句、走一整轮上下文重发（最贵的那个功能，已删）；
   * 这个是**零额外调用**的——只是每轮多几十到几百字的参考，且文件改了下一轮就生效。
   * 没有文件时返回空串（不花任何 token），空文件同理。
   */
  private styleReminder(): string {
    const sc = this.opts.cfg.memory?.style;
    if (sc?.enabled === false) return '';
    const file = String(sc?.file ?? '').trim() || this.styleFile();
    if (!file) return '';
    try {
      if (!existsSync(file)) return '';
      const mt = statSync(file).mtimeMs;
      const c = this.styleCache;
      if (c && c.mtime === mt) return c.text;
      const cap = Math.max(200, Math.min(3000, Number(sc?.maxChars) || 800));
      const body = String(readFileSync(file, 'utf8') || '').trim().slice(0, cap);
      const text = body
        ? [
          '【本轮表达校准】',
          '按当前系统提示处理眼前的新消息；历史台词和发送记录只供核对事实、对象与是否已回复，语气由当前提示决定。',
          '以下是当前人格文件里的表达规则，替代旧台词里的表达习惯：',
          '',
          body,
          '',
          '只当表达参考；不要回复本提醒本身，也不要复述规则。',
        ].join(String.fromCharCode(10))
        : '';
      this.styleCache = { at: Date.now(), mtime: mt, text };
      return text;
    } catch {
      return '';
    }
  }

  /** 规矩候选文件（`<memory>/rules.pending.jsonl`，只存不生效）。 */
  private rulesPendingFile(): string {
    return join(String(this.opts.cfg.memory?.dir ?? ''), 'rules.pending.jsonl');
  }

  /**
   * 读铁律（rules.ts，按 mtime 缓存）。
   * 60 秒内复用上次结果，避免每次开口都 stat 一遍。
   */
  private rules(): Rule[] {
    const rc = this.opts.cfg.memory?.rules;
    if (rc?.enabled === false) return [];
    if (Date.now() - this.rulesAt < 60 * 1000) return this.rulesCache;
    try {
      const loaded = loadRules(this.rulesFile());
      this.rulesCache = loaded.rules;
      this.rulesAt = Date.now();
      if (loaded.error) this.rulesCache = [];
    } catch {
      this.rulesCache = [];
    }
    return this.rulesCache;
  }

  /**
   * 夜间巩固：把 `.hits.json` 的命中数并回条目（hits / lastHitAt），然后跑 consolidate() ——
   * 合并重复、hits≥4 升 important、≥12 升 core、情绪回归、容量下沉。只改字段，不删行。
   *
   * 为什么需要它：检索里 nodeWeight 依赖 hits/lastHitAt，不更新的话「常被想起的老事」永远
   * 不会升权，作者设计里的「晋升/遗忘」就是死代码。0.2.1 之前 consolidate.ts 从没被调用过。
   */
  private async consolidateTick(): Promise<void> {
    const host = this.host;
    const cfg = this.opts.cfg;
    if (!host) return;
    if (cfg.memory?.consolidate?.enabled === false) return;
    const file = this.entriesFile();
    const dir = String(cfg.memory?.dir ?? '').trim();
    if (!file || !dir || !existsSync(file)) return;
    await this.flushHits();

    const entries = loadEntries(file);
    if (!entries.length) return;

    // 1) 命中台账折叠（hits.ts，max 语义 → 幂等，重复折叠不会双计）
    const folded = foldHits(entries, loadHits(dir));
    try {
      compactHits(dir, new Set(entries.map((e) => e.id)));
    } catch {
      /* 台账压缩失败不影响主流程 */
    }

    // 2) 巩固：默认走 imp.ts 的五因子 + 两夜迟滞（2026-10-30 从 1.0 搬）
    //    useImp=false 可一键回滚到老的 hits≥4/12 阈值口径。
    const selfReview = Math.max(0, Math.min(20, Number(cfg.memory?.consolidate?.selfReview) || 0));
    const ownerIds = String(cfg.memory?.ownerId ?? '').trim() ? [String(cfg.memory?.ownerId).trim()] : [];
    const selfIds = String(cfg.memory?.selfId ?? '').trim() ? [String(cfg.memory?.selfId).trim()] : [];
    const useImp = cfg.memory?.consolidate?.useImp !== false;
    const { edges, stats } = consolidate(entries, Date.now(), {
      maxSelfReview: selfReview,
      useImp,
      ownerIds,
      selfIds,
      impShadow: cfg.memory?.consolidate?.impShadow === true,
      // 沉底（v0.8.22）：默认关。开了之后「又老又没被想起又模糊」的条目会变 archived，
      // 不删行、面板可见、review approve 捞得回来。
      sink: cfg.memory?.consolidate?.sink,
    });

    // 2.1) 时间连线（temporal）落盘：2026-10-30 之前 consolidate 算完就丢，
    //      edges.jsonl 一条没有 → 图扩散永远用不上 temporal(1.00)。
    let edgesAdded = 0;
    try {
      if (edges.length) {
        // 只留两端都还有效的边（巩固里刚合并掉的条目不再连）
        const alive = new Set(entries.filter((e) => !e.invalid && !e.hidden).map((e) => String(e.id)));
        this.edgeList();
        const seen = this.edgeCache?.seen ?? new Set<string>();
        edgesAdded = appendEdges(
          this.edgesFile(),
          edges.filter((e) => alive.has(e.a) && alive.has(e.b)),
          seen,
        );
        if (edgesAdded > 0) this.edgeCache = null;
      }
    } catch (err) {
      host.log.warn(`时间连线落盘失败：${(err as Error).message}`);
    }

    // 3) 容量判定（capacity.ts）：软上限告警、硬上限停止摄入，同一档位只喊一次
    const cap = checkCapacity(entries, cfg.memory?.capacity);
    const capRec = recordCapacity(dir, cap);
    if (capRec.shout) {
      host.log.warn(`记忆库容量 ${formatCapacityHint(cap)}`);
    }

    // 4) 有变化才整库回写（原子写：断电不会把全库写成半截）
    //    注意 `stats.changed > 0` 也算「有变化」：imp / impStreak 必须每夜落盘，
    //    否则「连续两夜达标才升档」的迟滞永远不成立（streak 每次重算都从 0 开始）。
    if (folded > 0 || this.memoryDirty || stats.changed > 0 || stats.merged || stats.promoted || stats.demoted || stats.valenceDecayed || stats.sunk) {
      saveEntries(file, entries);
      this.memoryDirty = false;
      this.memoryCache = null;
      this.memTotal = entries.filter((x) => !x.invalid).length;
    }

    // 台账只追加、折叠幂等，所以**不用清空** —— 清了反而会丢计数。
    host.log.info(
      `巩固完成：合并 ${stats.merged} · 晋升 ${stats.promoted} · 降级 ${stats.demoted} · `
        + `命中并入 ${folded} · 情绪回归 ${stats.valenceDecayed} · 下沉 ${stats.sunk}`
        + (edgesAdded ? ` · 时间连线 ${edgesAdded}` : '')
        + (useImp ? ` · imp 待升 ${stats.impPendingUp}` : ' · 老阈值口径')
        + ` · 容量 ${cap.level}（${cap.valid}/${cap.total}） · ${stats.tookMs}ms`,
    );

    // 5) 主动回忆自测（v4 §8）：巩固每 6h 跑一次，用「日期」做闸，所以一天只跑一次。
    //    放在巩固之后：先让 imp / 权重 / 合并落定，再拿最终库去测，结果才代表线上。
    const today = localDay(new Date());
    if (cfg.memory?.selfRecall?.enabled !== false && this.selfRecallDay !== today) {
      try {
        await this.runSelfRecall(today);
      } catch (err) {
        host.log.warn(`主动回忆自测失败：${(err as Error).message}`);
      }
    }
  }

  /**
   * 跑一次主动回忆自测：抽几条记忆 → 用它们自己造查询 → 回查 → 记账。
   *
   * 失败 3 次的条目回炉降权（selfrecall.ts 的 applySelfRecallOutcome），不删、不隐藏。
   * 结果写 `<memory>/selfrecall.jsonl`，面板「记忆」灯显示「自测 x/y」。
   */
  private async runSelfRecall(day: string): Promise<void> {
    const host = this.host;
    const cfg = this.opts.cfg;
    const dir = String(cfg.memory?.dir ?? '').trim();
    if (!dir) return;
    const file = this.entriesFile();
    if (!existsSync(file)) return;
    const entries = loadEntries(file);
    const valid = entries.filter((e) => !e.invalid && !e.hidden);
    if (valid.length < 3) return;
    const count = Math.max(1, Math.min(20, Number(cfg.memory?.selfRecall?.count ?? 5) || 5));
    const topK = Math.max(1, Math.min(8, Number(cfg.memory?.selfRecall?.topK ?? 3) || 3));
    const t0 = Date.now();
    const r = selfRecall(valid, { count, topK, seed: day, aliases: this.aliasMap() });
    const changed = applySelfRecallOutcome(valid, r);
    if (changed) {
      saveEntries(file, entries);
      this.memoryCache = null;
    }
    try {
      appendSelfRecall(join(dir, 'selfrecall.jsonl'), r);
    } catch (err) {
      host?.log.warn(`自测结果写入失败：${(err as Error).message}`);
    }
    this.lastSelfRecall = r;
    this.selfRecallDay = day;
    const para = r.paraphrase;
    host?.log.info(
      `主动回忆：换说法 ${para ? `${para.hit}/${para.checked}` : '未跑'}`
        + (para?.misses.length ? `（未命中 ${para.misses.map((m) => m.q).join('、')}）` : '')
        + ` · 索引 ${r.hit}/${r.checked} 回到 top${topK}`
        + (r.misses.length ? `（${r.misses.length} 条搜不回）` : '')
        + ` · ${Date.now() - t0}ms`,
    );
  }

  /**
   * 每日备份：把整份记忆库（entries.jsonl + 每天的归档 md + 小索引文件）复制到外置目录，
   * 写入 `<备份目录>\<YYYY-MM-DD>\`；备份目录默认留空，未配置时跳过。
   *
   * 为什么按天、放在 Coo 里跑：记忆只有 Coo 在跑的时候才变；按天快照足够回滚到任意一天，
   * 又不会每次都重写几十 MB。同一天已经有快照就跳过 —— 重启一百次也只备一份。
   */
  private async backupTick(): Promise<void> {
    const cfg = this.opts.cfg.memory;
    if (cfg?.enabled === false || cfg?.backup?.enabled === false) return;
    const sourceDir = String(cfg?.dir ?? '').trim();
    const backupDir = String(cfg?.backup?.dir ?? '').trim();
    if (!sourceDir || !backupDir) return;
    // 备份前把 governance.db 的 WAL 并回主库（v0.7.2）：整目录复制不是原子快照，
    // 不 checkpoint 会把「抄到一半的 -wal」一起带走，恢复时库可能打不开或丢最近几分钟。
    try {
      const cp = this.governance()?.checkpoint();
      if (cp && !cp.ok && cp.busy > 0) this.host?.log.debug?.(`备份前 WAL checkpoint 没截断（busy=${cp.busy}），照常备份`);
    } catch {
      // 存档打不开/正在被读都不影响备份本身：记忆主库是 entries.jsonl + 归档 md
    }
    const res = await backupDaily({
      sourceDir,
      backupDir,
      keepDays: Number(cfg?.backup?.keepDays ?? 30),
    });
    if (!res.ok) {
      // 同样的错只报一次，别每小时刷一行日志
      if (res.error !== this.lastBackupError) {
        this.lastBackupError = res.error;
        this.host?.log.warn(`记忆备份失败：${res.error}`);
      }
      return;
    }
    this.lastBackupError = '';
    if (res.skipped) return;
    this.lastBackupDay = res.date;
    try {
      await ensureBackupReadme(backupDir);
    } catch {
      /* 说明文件写不下不影响备份本身 */
    }
    const pruned = res.pruned.length ? `，清掉 ${res.pruned.length} 份过期快照` : '';
    this.host?.log.info(`记忆备份：${res.entries} 条 / ${res.files} 个文件 → ${res.dir}${pruned}`);
  }

  /**
   * 翻唱点歌的真实状态（面板灯和环境提示词共用，保证两边说同一件事）。
   *
   * 2026-10-30 换成本机 cover-queue 之后，判断依据也换了：
   * 以前看「ffmpeg + OneBot 令牌」（我们自己下载 + 自己发），
   * 现在看「队列目录 + .queue.key + runner 活没活 + 队列积压」—— 因为下载/推理/发送全在 runner 里。
   */
  private coverState() {
    const cfg = this.opts.cfg;
    const enabled = cfg.enabled !== false && cfg.song?.enabled !== false;
    const status = coverStatus({
      enabled,
      // 配置没填就用推导出来的默认目录（Coo 的工作区），别退回空串 —— 空串会掉到
      // 本地开发副本目录上，票就下到别处去了。
      queueDir: String(cfg.song?.queueDir ?? '').trim() || DEFAULT_QUEUE_DIR,
      songbookDir: String(cfg.song?.songbookDir ?? '').trim() || this.songbookDir(),
    });
    return { status, ...coverLamp(status) };
  }

  /** 队列密钥（runner 认它，没有就拒单）。下单时用。 */
  private queueKeyOf(): string {
    return readQueueKey(queueDirs(String(this.opts.cfg.song?.queueDir ?? '').trim()))?.key ?? '';
  }

  tools(): ToolDef[] {
    const ctx: ToolsContext = { cfg: this.opts.cfg, world: this };
    return buildTools(ctx);
  }

  /** entries.jsonl 路径（跟归档目录同根）。 */
  private entriesFile(): string {
    return join(String(this.opts.cfg.memory?.dir ?? ''), 'entries.jsonl');
  }

  /** governance.db 路径（跟 entries.jsonl 同目录）。 */
  private govFile(): string {
    return join(String(this.opts.cfg.memory?.dir ?? ''), 'governance.db');
  }

  /**
   * 出处存档：懒打开。关掉（memory.evidence.enabled=false）或 Node 不支持时返回 null。
   *
   * 为什么要 try 到底：这是**加法**功能 —— 存档坏了最多退回「只有指针」，
   * 不能因为一个 SQLite 打不开就把记忆世界整个判成 missing（0.6.x 的 preflight 教训）。
   */
  private governance(): GovStore | null {
    if (this.opts.cfg.memory?.evidence?.enabled === false) return null;
    if (this.govTried) return this.gov;
    this.govTried = true;
    const dir = String(this.opts.cfg.memory?.dir ?? '').trim();
    if (!dir) return null;
    this.gov = openGovernance(this.govFile(), {
      keepDays: Number(this.opts.cfg.memory?.evidence?.keepDays ?? 365),
      maxRows: Number(this.opts.cfg.memory?.evidence?.maxRows ?? 200000),
    });
    if (!this.gov) {
      this.govLastError = governanceError() || '存档打不开（目录不可写或 Node 太老）';
      this.host?.log.warn(`出处存档不可用，退回指针模式：${this.govLastError}`);
    }
    return this.gov;
  }

  /** emotions.jsonl 路径（跟 entries.jsonl 同目录）。 */
  private emotionsPath(): string {
    return emotionsFile(String(this.opts.cfg.memory?.dir ?? ''));
  }

  /**
   * 刚 append 的那一行是第几行（1-based）。
   * 只在同一 tick 内维护一个「文件 → 行数」缓存；漂了也只是出处偏几行，不影响情绪本身。
   */
  private archiveLineNo(file: string): number {
    let n = this.archiveLineCache.get(file);
    if (n === undefined) {
      try {
        n = (readFileSync(file, 'utf8').match(/\n/g) ?? []).length;
      } catch {
        n = 0;
      }
      if (this.archiveLineCache.size > 64) this.archiveLineCache.clear();
    }
    this.archiveLineCache.set(file, n + 1);
    return n;
  }

  /** 去重集合（懒加载）：**写之前**必须先取它，否则第一条会因为没有集合而重复记（selftest 抓到过）。 */
  private emotionSeenSet(): Set<string> {
    if (!this.emotionSeen) {
      try {
        this.emotionSeen = new Set(loadEmotions(this.emotionsPath(), { limit: 500 }).map((r) => emotionKeyOf(r)));
      } catch {
        this.emotionSeen = new Set();
      }
    }
    return this.emotionSeen;
  }

  /** 读情绪台账（最近的 limit 条）。 */
  private emotionRecords(limit = 400): EmotionRec[] {
    this.emotionSeenSet();
    try {
      return loadEmotions(this.emotionsPath(), { limit });
    } catch {
      return [];
    }
  }

  /**
   * 现在的心情（30 秒缓存）：**优先她自己的**，她自己没有记录时退回「周围的气氛」。
   *
   * 为什么要分：以前所有人的话混在一起算，面板上「现在的心情」其实是这场对话的情绪均值
   * （青 2026-10-30 实测发现：台账 42 条里她自己 0 条）。现在 `self` 只来自她自己的话，
   * `ambient` 只来自别人的话，两者分开算、分开显示。
   */
  private activeEmotionRecords(recs: EmotionRec[]): EmotionRec[] {
    if (!this.moodCalmSince) return recs;
    return recs.filter((r) => (Date.parse(r.t) || Date.parse(r.at) || 0) >= this.moodCalmSince);
  }

  private moodNow(): Mood {
    const e = this.opts.cfg.emotion ?? ({} as XingTuanConfigSection['emotion']);
    if (this.opts.cfg.emotion?.enabled === false) {
      return moodOf([], Date.now());
    }
    const c = this.moodCache;
    if (c && Date.now() - c.at < 30_000) return c.self.count > 0 ? c.self : c.ambient;
    const opts = {
      halfLifeHours: Number(e?.halfLifeHours ?? 8),
      windowHours: Number(e?.windowHours ?? 48),
      labelCooldownMin: Number(e?.labelCooldownMin ?? 40),
    };
    const recs = this.activeEmotionRecords(this.emotionRecords(400));
    const self = moodOf(byOwner(recs, 'self'), Date.now(), opts);
    const ambient = moodOf(byOwner(recs, 'other'), Date.now(), opts);
    this.moodCache = { at: Date.now(), self, ambient };
    return self.count > 0 ? self : ambient;
  }

  /** 她自己的心情（没记录 → 平静，count 0）。 */
  private moodSelfNow(): Mood {
    if (this.opts.cfg.emotion?.enabled === false) return moodOf([], Date.now());
    this.moodNow();
    return this.moodCache?.self ?? moodOf([], Date.now());
  }

  /** 周围的气氛（别人的话；没记录 → 平静，count 0）。 */
  private moodAmbientNow(): Mood {
    if (this.opts.cfg.emotion?.enabled === false) return moodOf([], Date.now());
    this.moodNow();
    return this.moodCache?.ambient ?? moodOf([], Date.now());
  }

  /** 心情一致召回系数：0 = 关；没配就是默认 0.1（见 config.ts）。 */
  private moodRecallWeight(): number {
    if (this.opts.cfg.emotion?.enabled === false) return 0;
    const w = Number(this.opts.cfg.emotion?.recallWeight ?? 0.1);
    return Number.isFinite(w) && w > 0 ? Math.min(0.5, w) : 0;
  }

  /**
   * 交给 search 的心情上下文（心情一致召回）。
   * 心情平静 / 情绪层关着 / 系数为 0 → undefined：这条通道连一次乘法都不做，
   * 保证「没有情绪的日子」排序与 0.5.7 完全一致。
   * 方向取 `moodDirection()`：净值够大看净值，否则看主导词方向（跟「有点闷」的判法一致）。
   */
  private moodCtxFor(): MoodCtx | undefined {
    if (this.moodRecallWeight() <= 0) return undefined;
    const plan = this.sourceReadPlan('');
    if (!plan.ok) return undefined;
    const mood = this.scopedMood(plan.chat);
    const dir = moodDirection(mood);
    if (!dir) return undefined;
    return { valence: dir, intensity: mood.intensity };
  }

  /** 按人统计情绪（面板灯 + xingtuan_emotion by=person 共用）。 */
  private personEmotionRows(limit = 8, sinceMs = 0, days = 7) {
    const cfg = this.opts.cfg;
    const since = sinceMs || Date.now() - Math.max(1, Math.min(30, days)) * 86400000;
    try {
      // 只看别人（「最起伏的是谁」问的是人）；她自己的记录单独算心情，不该混进这张表
      return emotionByPerson(byOwner(this.emotionRecords(800), 'other'), {
        ownerId: String(cfg.memory?.ownerId ?? '').trim(),
        sinceMs: since,
        limit,
      });
    } catch {
      return [];
    }
  }

  /** 歌曲库目录：配置优先，否则取记忆目录的兄弟目录（runner 把成品写进这里）。 */
  private songbookDir(): string {
    const configured = String(this.opts.cfg.song?.songbookDir ?? '').trim();
    if (configured) return configured;
    const mem = String(this.opts.cfg.memory?.dir ?? '').trim();
    return mem ? join(dirname(mem), 'songbook') : '';
  }

  /**
   * 「情绪」页签的数据（2026-10-30 晚）：她自己的心情 + 周围的气氛 + 情绪台账（按天）+ 按人统计。
   *
   * 为什么要单独一个页签：记忆导航里那个「情绪价」分面只是**记忆条目的正负号**（0 = 没判出情绪，
   * 328/357 都是 0），跟情绪台账是两回事。控制台能看到台账的只有 `xingtuan_emotion` 工具，
   * 而面板上一直没有入口 —— 现在补上。只读：读 `emotions.jsonl`，不写、不调模型。
   */
  private readMoodDrilldown(input: unknown) {
    const request = (input ?? {}) as { day?: unknown; speaker?: unknown; limit?: unknown };
    const now = Date.now();
    const day = request.day === undefined ? localDay(new Date(now)) : request.day;
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || isoMillis(day) === null) {
      throw new Error('day 要是真实的 YYYY-MM-DD');
    }
    if (request.speaker !== undefined && typeof request.speaker !== 'string') throw new Error('speaker 必须是字符串');
    const speaker = String(request.speaker ?? '').trim();
    const limit = typeof request.limit === 'number' && Number.isFinite(request.limit)
      ? Math.max(1, Math.min(30, Math.floor(request.limit))) : 12;
    const plan = this.sourceReadPlan('');
    if (!plan.ok) return { ok: true, day, speaker, emotions: [], memories: [] };
    const ownerId = String(this.opts.cfg.memory?.ownerId ?? '').trim();
    const aliases = loadChatAlias(String(this.opts.cfg.memory?.dir ?? ''));
    const timestamp = (record: EmotionRec): number => {
      const time = Date.parse(record.t);
      return Number.isFinite(time) ? time : Date.parse(record.at);
    };
    const sameDay = (time: number): boolean => Number.isFinite(time) && time <= now && localDay(new Date(time)) === day;
    const who = (name: string, id: string, self: boolean): string => self ? '她'
      : ownerId && id === ownerId ? '主人' : String(name || '').trim() || '（无名）';
    const records = loadEmotions(this.emotionsPath(), { limit: 0 }).filter((record) => {
      if (record.ignored === true || !sameDay(timestamp(record))) return false;
      if (record.chat === '她自己' ? !ownerId || plan.chat !== `private:${ownerId}`
        : sourceChatKey(record.chat, aliases) !== plan.chat) return false;
      return !speaker || speaker === record.speakerId || speaker === record.speaker
        || speaker === who(record.speaker, record.speakerId, record.owner === 'self');
    }).sort((left, right) => timestamp(right) - timestamp(left));
    const samePerson = (entry: Entry, record: EmotionRec): boolean => {
      const self = entry.src?.chat === '她自己';
      if (self || record.owner === 'self') return self && record.owner === 'self';
      const id = String(entry.src?.speakerId || '').trim();
      const recordId = String(record.speakerId || '').trim();
      if (id && recordId) return id === recordId;
      const name = String(entry.src?.speaker || '').trim();
      return Boolean(name) && name === String(record.speaker || '').trim();
    };
    const memories = this.memoryRecallEntries({ asOf: now }, plan.chat)
      .filter((entry) => sameDay(Date.parse(entry.t)) && records.some((record) => samePerson(entry, record)))
      .sort((left, right) => Date.parse(right.t) - Date.parse(left.t))
      .slice(0, limit).map((entry) => ({
        id: entry.id, text: scrubText(String(entry.text || '')).slice(0, 160), t: entry.t, region: entry.region,
        speaker: scrubText(who(entry.src?.speaker, entry.src?.speakerId || '', entry.src?.chat === '她自己')),
      }));
    const emotions = records.slice(0, limit).map((record) => ({
      id: record.id, key: scrubText(emotionKeyOf(record)), t: new Date(timestamp(record)).toISOString(),
      label: scrubText(String(record.label || '')), valence: record.valence, intensity: record.intensity,
      owner: record.owner === 'self' ? 'self' : 'other',
      speaker: scrubText(who(record.speaker, record.speakerId, record.owner === 'self')),
      text: scrubText(String(record.text || '')).slice(0, 160),
      file: scrubText(String(record.src?.file || '')), line: Number(record.src?.line) || 0,
    }));
    return { ok: true, day, speaker, emotions, memories };
  }

  private readMoodPanel(limit = 400) {
    const e = this.opts.cfg.emotion ?? ({} as XingTuanConfigSection['emotion']);
    const ownerId = String(this.opts.cfg.memory?.ownerId ?? '').trim();
    const recs = this.emotionRecords(limit);
    const now = Date.now();
    const localDay = (timestamp: number): string => {
      const date = new Date(timestamp);
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    };
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - 13);
    const recent = this.emotionRecords(0).filter((record) => {
      const timestamp = Date.parse(record.t) || Date.parse(record.at) || 0;
      return record.ignored !== true && timestamp >= start.getTime() && timestamp <= now;
    });
    const average = (records: EmotionRec[]): number | null => records.length
      ? Math.round(records.reduce((sum, record) => sum + (Number(record.valence) || 0), 0) / records.length * 100) / 100
      : null;
    const topLabel = (records: EmotionRec[]): string => {
      const counts = new Map<string, number>();
      for (const record of records) {
        if (record.label) counts.set(record.label, (counts.get(record.label) ?? 0) + 1);
      }
      return [...counts].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))[0]?.[0] ?? '';
    };
    const timeline = Array.from({ length: 14 }, (_, index) => {
      const date = new Date(start);
      date.setDate(date.getDate() + index);
      const day = localDay(date.getTime());
      const records = recent.filter((record) => localDay(Date.parse(record.t) || Date.parse(record.at)) === day);
      const self = byOwner(records, 'self');
      const ambient = byOwner(records, 'other');
      return { day, selfValence: average(self), selfCount: self.length,
        ambientValence: average(ambient), ambientCount: ambient.length, topLabel: topLabel(records) };
    });
    const personNames = new Map(emotionByPerson(byOwner(recent, 'other'), { ownerId })
      .map((person) => [person.key, person.who]));
    // 台账里的 speaker 是归档昵称：私聊里主人叫「匿名」，还有些行是 `[       ]` 这种空白昵称。
    // 直接印出来会跟「按人统计」里的「主人」对不上（同一个人的两种写法），所以这里统一归一。
    const cleanWho = (speaker: string, speakerId: string, isSelf: boolean): string => {
      if (isSelf) return '她';
      if (ownerId && String(speakerId || '').trim() === ownerId) return '主人';
      const t = String(personNames.get(String(speakerId || '').trim()) || speaker || '').trim();
      return !t || /^\[.*\]$/.test(t) ? '（无名）' : t;
    };
    const pick = (m: Mood) => ({
      tone: m.tone, label: m.label, valence: m.valence, arousal: m.arousal,
      quadrant: m.quadrant, toneHint: m.toneHint, axes: m.axes, intensity: m.intensity,
      count: m.count, todayCount: m.todayCount, lastAt: m.lastAt, recent: m.recent,
    });
    const people = this.personEmotionRows(8, 0, 7).map((r) => ({
      who: cleanWho(r.who, r.speakerId, false), count: r.count, pos: r.pos, neg: r.neg,
      avg: Math.round(r.avg * 100) / 100, swing: Math.round(r.swing * 10) / 10, topLabel: r.topLabel,
    }));
    const personGroups = new Map<string, EmotionRec[]>();
    const labelGroups = new Map<string, EmotionRec[]>();
    for (const record of recent) {
      const owner = record.owner === 'self' ? 'self' : 'other';
      if (owner === 'other') {
        const who = cleanWho(record.speaker, record.speakerId, false);
        if (!personGroups.has(who)) personGroups.set(who, []);
        personGroups.get(who)!.push(record);
      }
      if (record.label) {
        const key = JSON.stringify([owner, record.label]);
        if (!labelGroups.has(key)) labelGroups.set(key, []);
        labelGroups.get(key)!.push(record);
      }
    }
    const influences = {
      people: [...personGroups].map(([who, records]) => ({
        who, count: records.length, avgValence: average(records)!,
        posCount: records.filter((record) => record.valence > 0).length,
        negCount: records.filter((record) => record.valence < 0).length, topLabel: topLabel(records),
      })).sort((left, right) => right.count - left.count || left.who.localeCompare(right.who)).slice(0, 5),
      labels: [...labelGroups.values()].map((records) => ({
        label: records[0].label, count: records.length, avgValence: average(records)!,
        owner: records[0].owner === 'self' ? 'self' : 'other',
      })).sort((left, right) => right.count - left.count || left.label.localeCompare(right.label) || left.owner.localeCompare(right.owner)).slice(0, 6),
    };
    const dayMap = new Map<string, Array<Record<string, unknown>>>();
    let selfCount = 0;
    for (const r of recs) {
      const t = String(r.t || '').trim() || String(r.at || '').trim();
      const timestamp = Date.parse(r.t) || Date.parse(r.at);
      const day = timestamp ? localDay(timestamp) : t.slice(0, 10) || '（无日期）';
      const owner = r.owner === 'self' ? 'self' : 'other';
      if (owner === 'self' && r.ignored !== true) selfCount += 1;
      if (!dayMap.has(day)) dayMap.set(day, []);
      dayMap.get(day)!.push({
        key: emotionKeyOf(r),
        ignored: Boolean(r.ignored),
        t: t.length >= 16 ? t.slice(11, 16) : t,
        label: String(r.label || ''),
        valence: Math.round((Number(r.valence) || 0) * 100) / 100,
        intensity: Math.round((Number(r.intensity) || 0) * 100) / 100,
        // 她自己的话和别人的话分开标：页面上要能一眼看出「这是她的情绪」还是「周围的气氛」
        owner,
        who: cleanWho(String(r.speaker || ''), String(r.speakerId || ''), owner === 'self'),
        text: String(r.text || '').slice(0, 90),
        fullText: String(r.text || ''),
        file: String(r.src?.file || ''),
        line: Number(r.src?.line) || 0,
      });
    }
    const days = [...dayMap.entries()]
      .sort((a, b) => (a[0] < b[0] ? 1 : -1))
      .map(([day, items]) => ({
        day,
        count: items.filter((item) => !item.ignored).length,
        self: items.filter((x) => x.owner === 'self' && !x.ignored).length,
        items: items.slice().reverse(),
      }));
    const selfMood = this.moodSelfNow();
    const ambientMood = this.moodAmbientNow();
    const injectEnabled = this.opts.cfg.enabled !== false && e?.enabled !== false && e?.inject !== false;
    const previewText = injectEnabled
      ? [
          selfMood.count > 0 ? formatMoodLine(selfMood, { label: '我的心情' }) : '',
          ambientMood.count > 0 ? formatMoodLine(ambientMood, { label: '周围的气氛' }) : '',
        ].filter(Boolean).join('\n')
      : '';
    return {
      ok: true,
      now: new Date().toISOString(),
      halfLifeHours: Number(e?.halfLifeHours ?? 8),
      windowHours: Number(e?.windowHours ?? 48),
      self: pick(selfMood),
      ambient: pick(ambientMood),
      injectedPreview: {
        enabled: injectEnabled,
        text: previewText,
        chars: Array.from(previewText).length,
        maxChars: 180,
        calmSince: this.moodCalmSince,
      },
      people,
      timeline,
      influences,
      days,
      totals: { records: recs.filter((record) => record.ignored !== true).length,
        days: days.filter((day) => day.count > 0).length, self: selfCount,
        other: recs.filter((record) => record.ignored !== true && record.owner !== 'self').length },
    };
  }

  /** 带缓存的条目载入：文件 mtime 变了才重读。 */
  /**
   * 别名钩子表（aliases.ts）：`<memory>/aliases.jsonl`，mtime+size 变了才重读。
   * 512 条的库这份表通常只有几十行，读一次可以忽略；写一条 ask 之后把缓存置 null 立刻生效。
   */
  private aliasMap(): Map<string, string[]> {
    const dir = String(this.opts.cfg.memory?.dir ?? '').trim();
    if (!dir) return new Map();
    const stamp = aliasesStamp(dir);
    if (this.aliasCache && this.aliasCache.stamp === stamp) return this.aliasCache.map;
    const map = loadAliases(dir);
    this.aliasCache = { stamp, map };
    return map;
  }

  private memoryEntries() {
    const file = this.entriesFile();
    if (!existsSync(file)) return [];
    let mtime = 0;
    try {
      mtime = statSync(file).mtimeMs;
    } catch {
      return [];
    }
    const c = this.memoryCache;
    if (c && c.mtime === mtime && Date.now() - c.at < 600000) return c.entries;
    const entries = loadEntries(file);
    this.memoryCache = { at: Date.now(), mtime, entries };
    return entries;
  }

  /** 普通召回的视图：保留全量 entries 做治理和审计，失效派生自述不进入答案。 */
  private temporalFor(chat: string, query?: TemporalQuery): TemporalQuery {
    const previous = this.readFrame?.chat === chat ? this.readFrame.temporal : {};
    const temporal = { ...previous, ...query };
    if (Object.keys(temporal).length === 0) temporal.asOf = Date.now();
    this.readFrame = { chat, temporal };
    return temporal;
  }

  private memoryRecallEntries(query?: TemporalQuery, chat?: string): Entry[] {
    const all = this.memoryEntries();
    if (query || chat !== undefined) return selectRecallEntries(all, { temporal: query ?? { asOf: Date.now() },
      ...(chat !== undefined ? { scope: { chat, ownerId: String(this.opts.cfg.memory?.ownerId ?? ''), aliases: loadChatAlias(String(this.opts.cfg.memory?.dir ?? '')) } } : {}) }).entries;
    const now = Date.now();
    const cached = this.recallViewCache;
    if (cached?.all === all && now < cached.expiresAt) return cached.entries;
    const eligible = selectRecallEntries(all).entries;
    let nextBoundary = Number.POSITIVE_INFINITY;
    for (const entry of eligible) {
      if (!isActiveEntry(entry)) continue;
      for (const value of [entry.validity?.validFrom, entry.validity?.validTo]) {
        const at = Date.parse(String(value ?? ''));
        if (Number.isFinite(at) && at > now && at < nextBoundary) nextBoundary = at;
      }
    }
    const entries = filterTemporal(eligible, { asOf: now });
    this.recallViewCache = { all, expiresAt: nextBoundary, entries };
    return entries;
  }

  private archivePath(e: Entry): string {
    const rel = String(e.src?.file || '');
    const dir = String(this.opts.cfg.memory?.dir || '').trim();
    if (!rel || !dir) throw new Error('这条没有记出处路径');
    if (rel.includes('\u0000') || isAbsolute(rel) || win32.isAbsolute(rel) || rel.split(/[\\/]+/).includes('..')) {
      throw new Error('出处不在记忆目录里，拒绝读取');
    }
    const base = resolve(dir);
    const full = resolve(base, rel);
    const inside = (root: string, file: string) => {
      const dist = relative(root, file);
      return Boolean(dist) && dist !== '..' && !dist.startsWith(`..${sep}`) && !isAbsolute(dist);
    };
    if (!inside(base, full)) throw new Error('出处不在记忆目录里，拒绝读取');
    const realBase = resolveRealPath(base);
    const realFull = resolveRealPath(full);
    if (!inside(realBase, realFull)) throw new Error('出处不在记忆目录里，拒绝读取');
    if (!statSync(realFull).isFile()) throw new Error('出处不是普通文件，拒绝读取');
    return realFull;
  }

  private sourceWindow(arg: { id?: unknown; offset?: unknown; limit?: unknown }): {
    ok: boolean; file: string; totalLines: number; startLine: number; endLine: number; hasPrev: boolean; hasNext: boolean;
    lines: Array<{ line: number; text: string; isFocus?: boolean }>; note?: string;
  } {
    const id = String(arg.id ?? '').trim();
    const entries = this.memoryEntries().filter((e) => String(e.id) === id);
    const result = { ok: false, file: '', totalLines: 0, startLine: 0, endLine: 0, hasPrev: false, hasNext: false, lines: [] as Array<{ line: number; text: string; isFocus?: boolean }> };
    if (!id || entries.length !== 1) return { ...result, note: entries.length > 1 ? '记忆 id 不唯一，拒绝读取' : '没有这条记忆' };
    const entry = entries[0];
    result.file = String(entry.src?.file || '');
    try {
      const text = readFileSync(this.archivePath(entry), 'utf8');
      const lines = text ? text.split(/\r?\n/) : [];
      if (lines.at(-1) === '') lines.pop();
      const totalLines = lines.length;
      if (!totalLines) return { ...result, ok: true, note: '归档文件为空' };
      const limit = typeof arg.limit === 'number' && Number.isFinite(arg.limit) ? Math.max(1, Math.min(80, Math.floor(arg.limit))) : 24;
      const focus = Number(entry.src?.line) || 0;
      const requested = typeof arg.offset === 'number' && Number.isFinite(arg.offset) ? Math.floor(arg.offset) : Math.min(focus - Math.floor(limit / 2), totalLines - limit + 1);
      const startLine = Math.max(1, Math.min(totalLines, requested));
      const endLine = Math.min(totalLines, startLine + limit - 1);
      return { ok: true, file: result.file, totalLines, startLine, endLine, hasPrev: startLine > 1, hasNext: endLine < totalLines,
        lines: lines.slice(startLine - 1, endLine).map((text, index) => ({ line: startLine + index, text, ...(startLine + index === focus ? { isFocus: true } : {}) })),
        ...(!Number.isInteger(focus) || focus < 1 || focus > totalLines ? { note: '出处行号可能已漂，未标记焦点' } : {}) };
    } catch (error) {
      return { ...result, note: `读不出来：${(error as Error).message}` };
    }
  }

  /**
   * 读一条记忆的「出处原文」（记忆检视用）：`src.file:line` 那一行。
   *
   * 安全边界：只允许读记忆目录里的文件（`src.file` 是相对路径，拼出来必须还在目录内），
   * 免得面板变成一个「按行号读整台电脑」的口子。读不到就返回原因，不抛错。
   */
  private archiveSnippet(e: Entry): { ok: boolean; raw?: string; note?: string; durable?: boolean; lines?: Array<{ at: string; speaker: string; text: string; line: number }> } {
    // 先看存档（governance.db）：md 被改写/轮转之后，只有这里还认得出原话
    try {
      const ev: Evidence | null = this.governance()?.evidenceFor(e) ?? null;
      if (ev && ev.ok && ev.items.length) {
        const lines = ev.items.map((r) => ({
          at: [r.day, r.at].filter(Boolean).join(' '),
          speaker: r.speaker || (r.speakerId ? `QQ:${r.speakerId}` : ''),
          text: r.text,
          line: r.line,
        }));
        return { ok: true, durable: true, raw: lines.map((l) => `${l.at} ${l.speaker}：${l.text}`).join('\n'), lines };
      }
    } catch {
      // 存档读失败就退回读归档本身
    }
    const rel = String(e.src?.file || '');
    const line = Number(e.src?.line) || 0;
    const dir = String(this.opts.cfg.memory?.dir || '').trim();
    if (!rel || !dir) return { ok: false, durable: false, note: '这条没有记出处路径' };
    try {
      const full = this.archivePath(e);
      const lines = readFileSync(full, 'utf8').split(/\r?\n/);
      const raw = lines[Math.max(0, line - 1)] ?? '';
      if (!raw.trim()) return { ok: false, durable: false, note: `第 ${line} 行是空的（行号可能已漂）` };
      return { ok: true, durable: false, raw: raw.slice(0, 600) };
    } catch (err) {
      return { ok: false, durable: false, note: `读不出来：${(err as Error).message}` };
    }
  }

  /**
   * 回填：把历史归档 md 的流水行补进存档，并按 msgId / 行号把老命题钉上去。
   * 只在存档为空时整体回填（一次）；之后靠 ingestNewArchive 增量保持。
   */  private async backfillEvidence(): Promise<void> {
    const gov = this.governance();
    if (!gov) return;
    if (gov.stats().rows > 0) return;
    const dir = String(this.opts.cfg.memory?.dir ?? '').trim();
    if (!dir) return;
    const byFile = new Map<string, Entry[]>();
    for (const e of this.memoryEntries()) {
      const f = String(e.src?.file ?? '');
      if (!f) continue;
      (byFile.get(f) ?? byFile.set(f, []).get(f)!).push(e);
    }
    let files = 0;
    for (const [rel, list] of byFile) {
      const day = /^(\d{4}-\d{2}-\d{2})[\\/]/.exec(rel)?.[1] ?? '';
      if (!day) continue;
      try {
        const content = await readFile(join(dir, rel), 'utf8');
        // 归档文件名去掉 .md 就是会话名（跟 ingestNewArchive 的口径一致）
        const chat = rel.split(/[\\/]/).slice(1).join('/').replace(/\.md$/, '');
        gov.indexArchive({ chat, day, file: rel, content, entries: list });
        files += 1;
      } catch {
        // 归档被删了/读不了：跳过，这条记忆就保持「没有原文」—— 不编
      }
    }
    const st = gov.stats();
    this.govRows = st.rows;
    this.govLinked = st.linked;
    if (files) this.host?.log.info(`出处存档回填：${files} 份归档 / ${st.rows} 行原文 / 钉住 ${st.linked} 条记忆`);
  }

  /**
   * 治理操作（v0.7.1）：通过 / 拒绝 / 归档 / 纠正 / 回滚。
   *
   * 三条原则：
   *  ① 不删行 —— 只改 `state`，旧版留在库里可追溯（跟 append-only 的老约定一致）；
   *  ② 纠正 = 新版接着用（旧版 superseded），不覆盖历史正文；
   *  ③ 每一步都写 `audit_log`，出了事能查到「什么时候、被谁、改成了什么」。
   */
  private writeMemoryEntries(entries: Entry[], opts?: Parameters<typeof appendEntries>[2]): ReturnType<typeof appendEntries> {
    const result = appendEntries(this.entriesFile(), entries, { dedupMode: 'noop', ...opts });
    this.memoryCache = null;
    this.memoryBlockCache = null;
    this.invalidateBrain();
    if (result.added > 0) this.scheduleBackfillVectors();
    return result;
  }

  private harvestBiliEntity(entity: BiliEntity): void {
    const dir = String(this.opts.cfg.memory?.dir ?? '').trim();
    const gov = this.governance();
    if (!dir || !gov) throw new Error('工具实体归档不可用');
    const day = entity.at.slice(0, 10);
    const id = `bili:${day}:${entity.bv}`;
    const file = `${day}/工具回执.md`;
    const full = join(dir, file);
    let content = existsSync(full) ? readFileSync(full, 'utf8') : '';
    const marker = `**工具回执**：${id} `;
    let line = content.split('\n').findIndex((row) => row.includes(marker));
    if (line < 0) {
      if (content && !content.endsWith('\n')) content += '\n';
      line = content.split('\n').length - 1;
      content += `- ${entity.at.slice(11, 19)} ${marker}${JSON.stringify(entity.source)}\n`;
      writeTextAtomic(full, content);
    } else {
      const original = content.split('\n')[line];
      let parsed: unknown;
      try {
        parsed = JSON.parse(original.slice(original.indexOf(marker) + marker.length));
      } catch {
        throw new Error('工具实体归档行损坏');
      }
      const stored = extractBiliEntity(parsed, 'archive');
      if (!stored || stored.bv !== entity.bv || stored.at.slice(0, 10) !== day) throw new Error('工具实体归档不一致');
      entity = stored;
    }
    const details = [entity.bv, ...(entity.author ? [`UP主：${entity.author}`] : []), ...(entity.duration ? [`时长 ${entity.duration}`] : [])];
    const entry: Entry = {
      id, text: `B站视频记录：${entity.title ? `《${entity.title}》` : ''}（${details.join('，')}）`,
      t: entity.at, region: 'fact', level: 'normal', weight: 1.5, valence: 0, hits: 0, lastHitAt: '', state: 'active',
      tags: ['auto-entity', 'bili', entity.bv], src: { chat: '她自己', file, line: line + 1, speaker: '工具回执' },
    };
    const result = this.writeMemoryEntries([entry], { dedupMode: 'noop' });
    const saved = result.entries.find((item) => item.id === id);
    if (!saved) throw new Error(`工具实体未落盘：${id}`);
    const indexed = gov.indexArchive({ chat: '她自己', day, file, content, entries: [saved] });
    if (indexed.linked !== 1) throw new Error(`工具实体原文未绑定：${id}`);
  }

  private saveAll(entries: Entry[]): void {
    this.invalidateBrain();
    saveEntries(this.entriesFile(), entries);
    this.memoryCache = null;
    this.recallViewCache = null;
  }

  /**
   * 一条记忆所属的「版本链根」（v0.8.12）。
   *
   * 纠正 / 回滚出来的条目都用 `correctedFrom` 指回最初那条；版本历史的 key 必须也用它，
   * 否则每纠正一次历史就散到新 id 上 —— 以前正是这样：`versions(cur.correctedFrom || id)`
   * 只能看到最初那一版，于是「回滚上一版」每次都还原到同一版，点几次都是一样的结果。
   */
  private chainRoot(e: Entry): string {
    return String(e.correctedFrom || e.id);
  }

  /** 只读透视用：同一出处的原子命题。 */
  private entrySiblings(entry: Entry, all: Entry[]): Array<{ id: string; text: string; t: string; state: string }> {
    const file = String(entry.src?.file || '');
    const line = Number(entry.src?.line) || 0;
    if (!file || !line) return [];
    return all.filter((item) => item !== entry && String(item.src?.file || '') === file && Number(item.src?.line) === line)
      .map((item) => ({ id: String(item.id), text: String(item.text || ''), t: String(item.t || ''), state: String(item.state ?? 'active') }));
  }

  /** 沿 corrected/supersedes 指针构造稳定的版本时间线，不读取或修改治理日志。 */
  private entrySupersedeChain(entry: Entry, all: Entry[]): Array<{ id: string; t: string; text: string; state: string; rev: number; isCurrent: boolean }> {
    const links = (item: Entry): string[] => [
      ...(Array.isArray(item.supersedes) ? item.supersedes.map(String) : []),
      String(item.validity?.supersedes || ''), String(item.correctedFrom || ''),
      String(item.supersededBy || ''), String(item.replacedBy || ''),
    ].filter(Boolean);
    const chain = new Map<string, Entry>();
    const queue = [entry];
    while (queue.length && chain.size < 64) {
      const current = queue.shift()!;
      const id = String(current.id);
      if (chain.has(id)) continue;
      chain.set(id, current);
      for (const link of links(current)) {
        const target = all.find((candidate) => String(candidate.id) === link || this.chainRoot(candidate) === link);
        if (target && !chain.has(String(target.id))) queue.push(target);
      }
      for (const candidate of all) {
        if (links(candidate).includes(id) && !chain.has(String(candidate.id))) queue.push(candidate);
      }
    }
    return [...chain.values()].sort((a, b) => (Number(a.rev) || 1) - (Number(b.rev) || 1) || String(a.t || '').localeCompare(String(b.t || '')))
      .map((item) => ({ id: String(item.id), t: String(item.t || ''), text: String(item.text || ''), state: String(item.state ?? 'active'), rev: Number(item.rev) || 1, isCurrent: String(item.id) === String(entry.id) }));
  }

  private unsupersedeEntry(id: string, reason = ''): { ok: boolean; message: string } {
    const all = this.memoryEntries();
    const entry = all.find((item) => String(item.id) === id);
    if (!entry) return { ok: false, message: `没有这条记忆：${id}` };
    if (String(entry.state ?? 'active') !== 'superseded') return { ok: false, message: '只有已覆盖条目可以撤销误覆盖。' };
    const nextId = String(entry.supersededBy || entry.replacedBy || '');
    entry.state = 'active';
    delete entry.supersededBy;
    delete entry.replacedBy;
    entry.reviewedAt = new Date().toISOString();
    entry.reviewNote = reason || '撤销误覆盖';
    for (const candidate of all) {
      if (candidate === entry) continue;
      const refs = Array.isArray(candidate.supersedes) ? candidate.supersedes.map(String) : [];
      if (refs.includes(id)) {
        candidate.supersedes = refs.filter((ref) => ref !== id);
        if (!candidate.supersedes.length) delete candidate.supersedes;
      }
      if (String(candidate.validity?.supersedes || '') === id) {
        candidate.validity = { ...(candidate.validity || {}) };
        delete candidate.validity.supersedes;
      }
    }
    this.saveAll(all);
    this.governance()?.logOp('unsupersede', id, Number(entry.rev) || 1, reason || (nextId ? `from ${nextId}` : ''));
    return { ok: true, message: `${id} 已恢复为 active（保留不可变审计记录）` };
  }

  private readMemoryReceipts(limit = 20): Array<Record<string, unknown>> {
    const file = join(String(this.opts.cfg.memory?.dir ?? ''), 'memory-receipts.jsonl');
    if (!existsSync(file)) return [];
    let raw = '';
    try { raw = readFileSync(file, 'utf8').slice(-256 * 1024); } catch { return []; }
    const out: Array<Record<string, unknown>> = [];
    for (const line of raw.split('\n').reverse()) {
      if (out.length >= Math.max(1, Math.min(20, limit))) break;
      try {
        const value = JSON.parse(line) as Record<string, unknown>;
        if (!value || value.kind !== 'memory-injection') continue;
        out.push({ id: String(value.id || ''), at: String(value.at || ''), trigger: String(value.trigger || ''), scope: String(value.scope || ''), chars: Number(value.chars || 0), budget: Number(value.budget || 0), delivery: String(value.delivery || ''), selected: Array.isArray(value.selected) ? value.selected.length : 0, delivered: Array.isArray(value.delivered) ? value.delivered.length : 0, reasonCounts: value.reasonCounts || {} });
      } catch { /* truncated/broken line */ }
    }
    return out;
  }

  private recallInspect(): Record<string, unknown> {
    const now = Date.now();
    const items = this.recentDialogue.filter((item) => now - item.at < RECENT_DIALOGUE.ttlMs)
      .map((item) => ({ id: item.id, conv: item.chat, t: new Date(item.at).toISOString(), chars: item.text.length, speaker: item.speaker, text: item.text }));
    const byConv: Record<string, { chars: number; count: number }> = {};
    for (const item of items) { const bucket = byConv[item.conv] || (byConv[item.conv] = { chars: 0, count: 0 }); bucket.chars += item.chars; bucket.count += 1; }
    const stats = this.deliveryBudget.stats();
    return { ok: true, buffer: { ttlMs: RECENT_DIALOGUE.ttlMs, items, byConv, totalChars: items.reduce((sum, item) => sum + item.chars, 0), maxChars: RECENT_DIALOGUE.chars }, budget: { autoUsed: stats.autoUsed, autoLimit: MEMORY_LIMITS.autoPerContext, autoAvailable: this.deliveryBudget.autoAvailable(), readUsed: stats.readUsed, readLimit: MEMORY_LIMITS.readsPerContext }, receipts: this.readMemoryReceipts(20), now: new Date().toISOString() };
  }

  private async recallSimulate(arg: { query?: unknown; conv?: unknown }): Promise<Record<string, unknown>> {
    const query = String(arg.query ?? '').trim().slice(0, 120);
    if (!query) return { ok: false, message: 'query 不能为空', degradeReason: 'disabled', hits: [], excluded: [], bufferFallback: [], budget: { totalChars: 0, limit: MEMORY_LIMITS.autoPerContext } };
    const conv = String(arg.conv ?? '').trim();
    const now = Date.now();
    const ownerId = String(this.opts.cfg.memory?.ownerId ?? '').trim();
    const aliases = loadChatAlias(String(this.opts.cfg.memory?.dir ?? ''));
    const scope = sourceChatKey(conv, aliases);
    const view = selectRecallEntries(this.memoryEntries(), { temporal: { asOf: now }, scope: { chat: scope, ownerId, aliases } });
    const excluded: Array<Record<string, unknown>> = view.excluded.map((item) => ({ id: String(item.entry.id), text: String(item.entry.text || '').slice(0, 120), reason: String(item.reason || 'ineligible'), state: String(item.entry.state ?? 'active') }));
    const entries = view.entries;
    const index = indexFor(entries, this.edgeList());
    const decisions: Array<{ id: string; reason: string; stage: string; score?: number }> = [];
    const core = coreQuery(query);
    const queries = [...(core && core !== query ? [core] : []), ...this.variantsFor(query)];
    const rr = recallReranked(entries, query, { index, poolTopK: Number(this.opts.cfg.memory?.recall?.poolTopK ?? 12), covMin: Number(this.opts.cfg.memory?.recall?.covMin ?? 0.25), lengthPenalty: true, recencyHalfLifeDays: 14, selfNarrativeCovMin: 0.42, cap: Number(this.opts.cfg.memory?.recall?.cap ?? 2), stripEcho: true, queries, aliases: this.aliasMap(), scene: conv ? { chat: conv, hour: new Date(now).getHours() } : undefined, onDecision: (hit, stage, reason) => { decisions.push({ id: String(hit.id), stage: String(stage), reason: String(reason), score: Number(hit.final || 0) }); } });
    const byId = new Map(entries.map((entry) => [String(entry.id), entry]));
    const hybrid = await this.hybridRecallFor(entries, query, rr.hits, queries, this.recallDeadline(now));
    const gated = gateHits(hybrid.hits, { query, chat: conv, entries, minShared: Number(this.opts.cfg.memory?.recall?.minShared ?? 2), echoWindowMin: Number(this.opts.cfg.memory?.recall?.echoWindowMin ?? 10), dfMaxCount: Number(this.opts.cfg.memory?.recall?.dfMaxCount ?? 8), crossChat: this.opts.cfg.memory?.recall?.crossChat === true, aliases });
    const gatedIds = new Set(gated.kept.map((hit) => String(hit.id)));
    for (const hit of hybrid.hits) if (!gatedIds.has(String(hit.id))) excluded.push({ id: String(hit.id), text: String(hit.text || '').slice(0, 120), reason: 'gate', stage: 'gate', state: String(byId.get(String(hit.id))?.state ?? 'active') });
    const quality = admitHits(gated.kept, new Map(entries.map((entry) => [String(entry.id), entry])), {
      cfg: this.opts.cfg.memory?.filter, ownerId, selfId: String(this.opts.cfg.memory?.selfId ?? ''), chat: conv,
      rules: this.rules().map((rule) => String(rule.text ?? '')),
    });
    const qualityIds = new Set(quality.kept.map((hit) => String(hit.id)));
    for (const hit of gated.kept) if (!qualityIds.has(String(hit.id))) excluded.push({ id: String(hit.id), text: String(hit.text || '').slice(0, 120), reason: 'quality', stage: 'quality', state: String(byId.get(String(hit.id))?.state ?? 'active') });
    const hitIds = new Set(quality.kept.map((hit) => String(hit.id)));
    for (const decision of decisions) if (!hitIds.has(decision.id)) excluded.push({ ...decision, reason: decision.reason || 'rerank' });
    const visibleHits = this.deliveryBudget.unseen(conv || scope, quality.kept);
    const hits = visibleHits.map((hit) => { const entry = byId.get(String(hit.id)); return { id: String(hit.id), text: String(entry?.text || hit.text || ''), score: Number(hit.final || 0), lexRank: hit.lexRank, semRank: hit.semRank, rrfScore: hit.rrfScore, rerankScore: hit.rerankScore, channel: hit.channel, chars: String(entry?.text || hit.text || '').length, source: String(entry?.src?.file || ''), t: String(entry?.t || ''), state: String(entry?.state ?? 'active') }; });
    const bufferFallback = hits.length ? [] : this.recentDialogue.filter((item) => (!conv || item.chat === conv || sourceChatKey(item.chat, aliases) === scope) && now - item.at < RECENT_DIALOGUE.ttlMs).slice(0, 3).map((item) => ({ conv: item.chat, t: new Date(item.at).toISOString(), chars: item.text.length, text: item.text }));
    const totalChars = hits.reduce((sum, hit) => sum + hit.chars, 0);
    return { ok: true, hits, excluded, bufferFallback, degradeReason: hybrid.degradeReason, rerankDegraded: hybrid.rerankDegraded, budget: { totalChars, limit: MEMORY_LIMITS.autoPerContext, available: Math.max(0, MEMORY_LIMITS.autoPerContext - totalChars) }, query, conv };
  }

  /**
   * 链上的正文历史（旧 → 新，**不含**回滚快照）。
   *
   * 回滚时写进历史的「回滚前」快照只用于留档：要是把它也算成回滚目标，
   * 就会在「新版 ↔ 旧版」之间无限来回（2026-11-01 踩过，10 次点击长出 10 个重复条目）。
   */
  private chainTexts(e: Entry): Array<{ rev: number; text: string; weight: number }> {
    const gov = this.governance();
    const out: Array<{ rev: number; text: string; weight: number }> = [];
    for (const v of gov?.versions(this.chainRoot(e)) ?? []) {
      if (String(v.note || '').startsWith('回滚前')) continue;
      out.push({ rev: v.rev, text: String(v.text ?? ''), weight: Number(v.weight) || 0 });
    }
    const curRev = Number(e.rev) || 1;
    const curText = String(e.text ?? '');
    // 当前这一版正文也算端点（纠正出来的新版在历史里可能还没有它的行）
    const at = out.findIndex((x) => x.rev === curRev);
    if (at >= 0) out[at] = { rev: curRev, text: curText, weight: Number(e.weight) || 0 };
    else out.push({ rev: curRev, text: curText, weight: Number(e.weight) || 0 });
    return out.sort((a, b) => a.rev - b.rev);
  }

  /**
   * 「回滚上一版」该落到哪一版；没有就返回 null（面板据此把键置灰）。
   *
   * 沿链往更早走 `rbStep + 1` 格，走到头就停 —— 停在最早那一版，不会在两版之间来回。
   */
  private rollbackTarget(e: Entry): { rev: number; text: string; weight: number } | null {
    const hist = this.chainTexts(e);
    const curRev = Number(e.rev) || 1;
    const curText = String(e.text ?? '');
    const idx = hist.findIndex((x) => x.rev === curRev);
    const step = Math.max(0, Math.trunc(Number(e.rbStep) || 0));
    const at = (idx >= 0 ? idx : hist.length - 1) - 1 - step;
    if (at < 0 || at >= hist.length) return null;
    const t = hist[at];
    if (!String(t.text ?? '').trim() || t.text === curText) return null;
    return t;
  }

  /** 改状态（active / rejected / archived / pending）。 */
  private reviewEntry(id: string, state: EntryState, reason = ''): { ok: boolean; message: string } {
    const all = this.memoryEntries();
    const e = all.find((x) => String(x.id) === id);
    if (!e) return { ok: false, message: `没有这条记忆：${id}` };
    if ((e.state ?? 'active') === state) return { ok: true, message: `本来就是 ${state}，没动。` };
    e.state = state;
    e.reviewedAt = new Date().toISOString();
    e.reviewNote = reason;
    this.saveAll(all);
    this.governance()?.logOp(`state:${state}`, id, Number(e.rev) || 1, reason);
    return { ok: true, message: `${id} → ${state}${reason ? `（${reason}）` : ''}` };
  }

  /** 给单条记忆补双时间字段；每次修改都保留旧快照，供 knownAt 历史查询。 */
  private setEntryValidity(id: string, args: Record<string, unknown>, reason = ''): { ok: boolean; message: string } {
    const all = this.memoryEntries();
    const matches = all.filter((entry) => String(entry.id) === id);
    if (matches.length !== 1) return { ok: false, message: matches.length ? `id 不唯一：${id}，没有修改。` : `没有这条记忆：${id}` };
    const entry = matches[0];
    const fields = ['validFrom', 'validTo', 'factKey', 'supersedes'];
    if (!fields.some((key) => Object.prototype.hasOwnProperty.call(args, key))) {
      return { ok: false, message: 'validity 至少要给 validFrom、validTo、factKey、supersedes 中的一项，没有修改。' };
    }
    const next = { ...(entry.validity ?? {}) };
    const assignTime = (key: 'validFrom' | 'validTo') => {
      if (!Object.prototype.hasOwnProperty.call(args, key)) return '';
      const raw = String(args[key] ?? '').trim();
      if (!raw) { delete next[key]; return ''; }
      const ms = isoMillis(raw);
      if (ms === null) return `${key} 不是可读的 ISO 时间：${raw}`;
      next[key] = new Date(ms).toISOString();
      return '';
    };
    for (const key of ['validFrom', 'validTo'] as const) {
      const error = assignTime(key);
      if (error) return { ok: false, message: `${error}，没有修改。` };
    }
    if (next.validFrom && next.validTo && Date.parse(next.validFrom) >= Date.parse(next.validTo)) {
      return { ok: false, message: 'validTo 必须晚于 validFrom，没有修改。' };
    }
    if (Object.prototype.hasOwnProperty.call(args, 'factKey')) {
      const key = String(args.factKey ?? '').trim();
      if (key.length > 120) return { ok: false, message: 'factKey 最长 120 字，没有修改。' };
      if (key) next.key = key; else delete next.key;
    }
    if (Object.prototype.hasOwnProperty.call(args, 'supersedes')) {
      const oldId = String(args.supersedes ?? '').trim();
      if (oldId === id) return { ok: false, message: 'supersedes 不能指向自身，没有修改。' };
      if (oldId) {
        const oldMatches = all.filter((item) => String(item.id) === oldId);
        if (oldMatches.length !== 1) return { ok: false, message: oldMatches.length ? `旧条目 id 不唯一：${oldId}，没有修改。` : `找不到要链接的旧条目：${oldId}，没有修改。` };
        if (String(oldMatches[0].src?.chat ?? '') !== String(entry.src?.chat ?? '')) {
          return { ok: false, message: 'supersedes 必须指向同一会话的记忆，没有修改。' };
        }
        next.supersedes = oldId;
      } else delete next.supersedes;
    }
    const same = (a: Entry['validity'], b: typeof next) => ['validFrom', 'validTo', 'key', 'supersedes']
      .every((key) => String(a?.[key as keyof NonNullable<Entry['validity']>] ?? '') === String(b[key as keyof typeof next] ?? ''));
    const hasValidity = ['validFrom', 'validTo', 'key', 'supersedes'].some((key) => String((entry.validity as Record<string, unknown> | undefined)?.[key] ?? '') !== '');
    if ((!hasValidity && !['validFrom', 'validTo', 'factKey', 'supersedes'].some((key) => String(args[key] ?? '').trim())) || (entry.validity && same(entry.validity, next))) {
      return { ok: true, message: `${id} 的有效期标注没有变化。` };
    }
    if (entry.validity) entry.validityHistory = [...(entry.validityHistory ?? []), { ...entry.validity }];
    // An empty assertion is a timestamped reset, rather than a missing current version.
    entry.validity = { ...next, recordedAt: new Date().toISOString() };
    entry.reviewedAt = new Date().toISOString();
    entry.reviewNote = reason || '更新事实双时间标注';
    this.saveAll(all);
    this.governance()?.logOp('validity', id, Number(entry.rev) || 1, JSON.stringify({ validity: entry.validity ?? null, reason }));
    return { ok: true, message: `${id} 的有效期已更新${entry.validity?.validFrom ? `：从 ${entry.validity.validFrom}` : ''}${entry.validity?.validTo ? ` 到 ${entry.validity.validTo}` : '，未标注结束时间视为仍有效'}` };
  }

  /**
   * 纠正：生成**新版**（旧版标 superseded，正文留着），新版立即生效。
   * 默认自动生效是刻意的：桌宠上「改一句还得人点一下」不现实，回滚兜底即可。
   */
  private correctEntry(id: string, text: string, weight: number | null, reason = ''): { ok: boolean; message: string; newId?: string } {
    const all = this.memoryEntries();
    const i = all.findIndex((x) => String(x.id) === id);
    if (i < 0) return { ok: false, message: `没有这条记忆：${id}` };
    const old = all[i];
    const clean = scrubText(String(text ?? '').trim());
    if (!clean) return { ok: false, message: '新正文是空的，没改。' };
    const rev = (Number(old.rev) || 1) + 1;
    const newId = `${id}_r${rev}`;
    // 先把「旧版正文」存进历史：以后回滚靠它，不靠读快照。
    // v0.8.12：history 的 key 必须是链根，不然一次纠正之后历史就断在旧 id 上了。
    this.governance()?.saveVersion(
      { id: this.chainRoot(old), rev: Number(old.rev) || 1, text: String(old.text ?? ''), weight: Number(old.weight) || 0 },
      `纠正前（rev ${Number(old.rev) || 1}）`,
    );
    const next: Entry = {
      ...old,
      id: newId,
      text: clean,
      weight: weight === null ? old.weight : Math.max(0.1, Number(weight) || 1),
      rev,
      // v0.8.12：指回链根，不是上一代。指上一代的话，改第二次就分叉出一个新链，
      // 「回滚上一版」在链根上看不到历史 —— 真机上就是这么点出死循环的。
      correctedFrom: this.chainRoot(old),
      rbStep: 0,
      state: 'active',
      reviewedAt: new Date().toISOString(),
      reviewNote: reason,
      hits: 0,
      lastHitAt: '',
      recallCount: 0,
      lastSeenAt: undefined,
      imp: undefined,
      impAt: undefined,
      impStreak: 0,
    };
    old.state = 'superseded';
    old.replacedBy = newId;
    old.reviewedAt = next.reviewedAt;
    old.reviewNote = reason;
    all.push(next);
    this.saveAll(all);
    const gov = this.governance();
    gov?.logOp('correct', id, rev, reason);
    gov?.logOp('corrected-into', newId, rev, `from ${id}`);
    return { ok: true, message: `${id} → 新版 ${newId}（rev ${rev}）`, newId };
  }

  /** 回滚：恢复成上一版正文（作为又一个新的版本，历史一条不删）。 */
  private rollbackEntry(id: string, reason = ''): { ok: boolean; message: string; newId?: string } {
    const all = this.memoryEntries();
    const i = all.findIndex((x) => String(x.id) === id);
    if (i < 0) return { ok: false, message: `没有这条记忆：${id}` };
    const cur = all[i];
    // v0.8.12：能不能回滚、回滚到哪一版，全交给 rollbackTarget —— 它会沿链往更早走一格，
    // 走到最早那版就返回 null。以前这里取 `hist[0]`，历史又只挂在链根上，
    // 结果每次点都还原成同一版，可以无限点下去（一次纠正长出 10 个 _rb 条目）。
    const prev = this.rollbackTarget(cur);
    if (!prev) {
      const hasAny = this.chainTexts(cur).length > 1;
      return {
        ok: false,
        message: hasAny
          ? '已经回到最早的那一版了，没再往回退。'
          : '这条没有可回滚的历史版本（没被纠正过，或者历史没记下来）。',
      };
    }
    const gov = this.governance();
    const rev = (Number(cur.rev) || 1) + 1;
    const newId = `${id}_rb${rev}`;
    gov?.saveVersion(
      { id: this.chainRoot(cur), rev: Number(cur.rev) || 1, text: String(cur.text ?? ''), weight: Number(cur.weight) || 0 },
      `回滚前（rev ${Number(cur.rev) || 1}）`,
    );
    const next: Entry = {
      ...cur,
      id: newId,
      text: prev.text,
      weight: Number(prev.weight) || cur.weight,
      rev,
      correctedFrom: String(cur.correctedFrom || id),
      rbStep: Math.max(0, Math.trunc(Number(cur.rbStep) || 0)) + 1,
      state: 'active',
      reviewedAt: new Date().toISOString(),
      reviewNote: reason || `回滚到 rev ${prev.rev}`,
      hits: 0,
      lastHitAt: '',
      recallCount: 0,
      lastSeenAt: undefined,
    };
    cur.state = 'rolled_back';
    cur.replacedBy = newId;
    all.push(next);
    this.saveAll(all);
    gov?.logOp('rollback', id, rev, reason || `restore rev ${prev.rev}`);
    gov?.logOp('rolled-back-into', newId, rev, `from ${id}`);
    return { ok: true, message: `已回滚到 rev ${prev.rev}「${prev.text.slice(0, 30)}…」→ 新版 ${newId}`, newId };
  }

  /** 导出：`sqlite`（可被 sqlite3 打开）或 `md`（人读）。 */
  private exportMemory(format: 'sqlite' | 'md', approvedOnly: boolean): { ok: boolean; path: string; count: number } {
    const dir = join(String(this.opts.cfg.memory?.dir ?? ''), 'exports');
    try {
      mkdirSync(dir, { recursive: true });
    } catch {
      return { ok: false, path: dir, count: 0 };
    }
    const live = this.memoryEntries().filter((e) => !e.invalid && !e.hidden && (approvedOnly ? isActiveEntry(e) : true));
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    if (format === 'sqlite') {
      const file = join(dir, `记忆-${ts}.sqlite`);
      const r = writeSqliteSnapshot(file, live.map((e) => ({
        id: String(e.id),
        text: String(e.text ?? ''),
        t: String(e.t ?? ''),
        region: String(e.region ?? ''),
        level: String(e.level ?? 'normal'),
        weight: Number(e.weight) || 0,
        state: String(e.state ?? 'active'),
        imp: Number(e.imp) || 0,
        src: JSON.stringify(e.src ?? {}),
        tags: (e.tags || []).join(','),
      })));
      return { ok: r.ok, path: file, count: r.rows };
    }
    const file = join(dir, `记忆-${ts}.md`);
    const lines: string[] = [
      `# 记忆导出 · ${new Date().toISOString()}`,
      '',
      `共 ${live.length} 条${approvedOnly ? '（仅生效中）' : '（全部状态）'}。`,
      '',
    ];
    const sorted = [...live].sort((a, b) => String(a.t).localeCompare(String(b.t)));
    for (const e of sorted) {
      // 0.7.2：时间写全到秒。0.7.1 只写到分，md 导回来时 t 差几秒，
      // 内容指纹（t+正文）就撞不上，会整整导出一批「重复」。
      lines.push(`## ${String(e.t ?? '').slice(0, 19)} · ${String(e.src?.chat ?? '')} · ${String(e.src?.speaker ?? '')}`);
      lines.push('');
      lines.push(String(e.text ?? ''));
      lines.push('');
      lines.push(`- 状态：${String(e.state ?? 'active')}${e.rev ? ` · rev ${e.rev}` : ''} · 权重 ${Number(e.weight).toFixed(2)} · 等级 ${String(e.level)}`);
      lines.push(`- 出处：${String(e.src?.file ?? '')}:${Number(e.src?.line) || 0}${e.src?.msgId ? ` · msg ${e.src.msgId}` : ''}`);
      lines.push('');
    }
    try {
      writeFileSync(file, lines.join('\n'), 'utf8');
      return { ok: true, path: file, count: live.length };
    } catch {
      return { ok: false, path: file, count: 0 };
    }
  }

  /**
   * 导入（v0.7.2）：把导出的 sqlite / md 读回来。
   *
   * 三条规矩：
   *  ① 导入的条目一律 pending（待审），不进检索 —— 换机器一次几百条，全盘接收等于
   *     把别处的判断（含记错的）一起信了；点过通过才生效；
   *  ② 不覆盖、不合并：id 按「时间 + 正文」重新生成；库里已有的「正文 + 同一天 + 同一会话」先剔掉，
   *     剩下的再由 appendEntries 按内容指纹去重（老 md 导出的时间只到分，光靠指纹会重复）；
   *  ③ 每一条都记进 audit_log（`import`），出了事能查到是哪份文件、什么时候进来的。
   *
   * 没给路径时挑 `<记忆目录>/exports` 里最新的一个 —— 「刚导出完」接着就能吃回来。
   */
  private importMemory(pathArg: string, opts: { preview?: boolean } = {}): ImportResult {
    const preview = opts.preview === true;
    const make = (patch: Partial<ImportResult> & { message: string }): ImportResult => ({
      ok: false, path: '', format: '', read: 0, added: 0, skipped: 0, preview, ...patch,
    });
    const dir = String(this.opts.cfg.memory?.dir ?? '').trim();
    if (!dir) return make({ message: '记忆目录没配（worlds.xingtuan.memory.dir 是空的）' });
    let file = String(pathArg ?? '').trim();
    if (!file) {
      file = latestExportFile(join(dir, 'exports'));
      if (!file) {
        return make({
          message: `没给路径，${join(dir, 'exports')} 里也没有导出文件。`
            + '先 xingtuan_review action=export 导一份，或直接给 .sqlite / .md 的完整路径。',
        });
      }
    } else {
      // resolve 对绝对路径原样返回，相对路径按记忆目录解释（面板里写文件名就够）
      file = resolve(dir, file);
    }
    const read: ImportFile = readImportFile(file, { max: MAX_IMPORT });
    if (!read.ok) return make({ message: read.note || `读不出来：${file}`, path: file, format: read.format });
    if (!read.rows.length) {
      return make({ message: read.note || `文件里没有可导入的记忆：${file}`, path: file, format: read.format, read: read.read });
    }
    const ownerId = String(this.opts.cfg.memory?.ownerId ?? '').trim();
    const conv = rowsToEntries(read.rows, { source: importSourceName(file), max: MAX_IMPORT });
    const skipped = read.skipped + conv.skipped;
    const truncated = read.truncated ? `（超过 ${MAX_IMPORT} 条上限，只取前 ${MAX_IMPORT} 条）` : '';
    const head = `${importSourceName(file)}（${read.format}）读到 ${read.read} 条，可用 ${conv.entries.length} 条${truncated}`;
    if (!conv.entries.length) {
      return make({ message: `${head}，但没有正文有效的条目（跳过 ${skipped} 条）`, path: file, format: read.format, read: read.read, skipped });
    }
    // 库里已有同一条时先剔掉（v0.7.2）：0.7.1 的 md 导出把时间截到「分」，
    // 同一条记忆的 t 和库里差几秒，内容指纹（t+正文）撞不上，直接写会变成一整批重复。
    // 判据取「正文 + 同一天 + 同一会话」——同一天在同一个会话里说出一模一样的一句话，就是同一条。
    const existing = new Map<string, Set<string>>();
    for (const e of this.memoryEntries()) {
      if (e.invalid || e.hidden) continue;
      const text = String(e.text ?? '').trim();
      const sig = `${String(e.t ?? '').slice(0, 10)}\u0000${String(e.src?.chat ?? '')}`;
      const set = existing.get(text) ?? new Set<string>();
      set.add(sig);
      existing.set(text, set);
    }
    let known = 0;
    const fresh = conv.entries.filter((e) => {
      const sig = `${String(e.t ?? '').slice(0, 10)}\u0000${String(e.src?.chat ?? '')}`;
      if (existing.get(e.text)?.has(sig)) {
        known += 1;
        return false;
      }
      return true;
    });
    const knownNote = known ? `；其中 ${known} 条库里已有（正文+同一天+同一会话），会跳过` : '';
    if (preview) {
      return {
        ok: true, preview: true, path: file, format: read.format, read: read.read, added: 0, skipped: skipped + known,
        message: `${head}，跳过 ${skipped} 条无效条目${knownNote}。**预览：没有写入任何东西。**`
          + `去掉 preview 就导入 ${fresh.length} 条 —— 全部进「待审」，不参与检索。`,
      };
    }
    if (!fresh.length) {
      return {
        ok: true, preview: false, path: file, format: read.format, read: read.read, added: 0, skipped: skipped + known,
        message: `${head}${knownNote}。全部已在库里，没有新增（重复导入不会翻倍）。`,
      };
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    this.invalidateBrain();
    const res = this.writeMemoryEntries(fresh, {
      ownerId,
      batch: `import-${stamp}`,
      state: 'pending',
      preserveWeight: true,
    });
    this.memoryCache = null;
    const gov = this.governance();
    for (const e of res.addedEntries) gov?.logOp('import', String(e.id), 1, `from ${importSourceName(file)}`);
    const skippedAll = res.merged + skipped + known;
    this.host?.log.info(`记忆导入：${res.added} 条 → 待审（来自 ${file}，跳过 ${skippedAll} 条）`);
    return {
      ok: true, preview: false, path: file, format: read.format, read: read.read, added: res.added, skipped: skippedAll,
      message: `${head} → 新增 ${res.added} 条（全部「待审」，不进检索），跳过 ${skippedAll} 条重复/已存在/无效。`
        + (res.added
          ? '\n下一步：去面板「记忆审核」页签点「通过」（可以按条，也可以「全部通过」），或对单条 xingtuan_review action=approve。'
          : ''),
    };
  }

  /**
   * 审核列表（v0.7.2，面板「记忆审核」用）：按状态出条目 + 各状态条数。
   * 只读；`state` 留空/不认识 = 全部状态。
   */
  private reviewQueue(stateOrOptions: string | { state?: string; limit?: number; offset?: number; q?: string; region?: string; chat?: string; speaker?: string } = '', limit = 100, offset = 0): {
    ok: boolean; state: string; counts: Record<string, number>; total: number; offset: number; limit: number;
    items: Array<Record<string, unknown>>; facets: { regions: string[]; chats: string[]; speakers: string[] };
  } {
    const opts = typeof stateOrOptions === 'string' ? { state: stateOrOptions, limit, offset } : (stateOrOptions || {});
    const state = String(opts.state ?? '');
    const live = this.memoryEntries().filter((e) => !e.invalid && !e.hidden);
    const counts: Record<string, number> = { active: 0, pending: 0, rejected: 0, superseded: 0, rolled_back: 0, archived: 0 };
    for (const e of live) {
      const s = String(e.state ?? 'active');
      counts[s] = (counts[s] ?? 0) + 1;
    }
    const keys = ['active', 'pending', 'rejected', 'superseded', 'rolled_back', 'archived'];
    const wanted = keys.includes(String(state ?? '')) ? String(state) : '';
    const q = String(opts.q ?? '').trim().toLowerCase();
    const region = String(opts.region ?? '').trim();
    const chat = String(opts.chat ?? '').trim();
    const speaker = String(opts.speaker ?? '').trim();
    const base = (wanted ? live.filter((e) => String(e.state ?? 'active') === wanted) : live)
      .filter((e) => !region || String(e.region ?? '') === region)
      .filter((e) => !chat || String(e.src?.chat ?? '') === chat)
      .filter((e) => !speaker || String(e.src?.speaker ?? '') === speaker)
      .filter((e) => !q || [e.text, e.region, e.src?.chat, e.src?.speaker, e.id].some((v) => String(v ?? '').toLowerCase().includes(q)));
    const filtered = base
      .slice()
      .sort((a, b) => String(b.t ?? '').localeCompare(String(a.t ?? '')));
    const off = Math.max(0, Math.min(100000, Number(opts.offset) || 0));
    const lim = Math.max(1, Math.min(500, Number(opts.limit) || 100));
    const active = live.filter((e) => String(e.state ?? 'active') === 'active');
    const byId = new Map(live.map((e) => [String(e.id), e]));
    const grams = (text: string) => { const s = String(text ?? ''); const out = new Set<string>(); for (let i = 0; i < s.length - 1; i += 1) out.add(s.slice(i, i + 2)); return out; };
    const similarity = (a: string, b: string) => { if (a === b) return 1; const x = grams(a), y = grams(b); if (!x.size || !y.size) return 0; let n = 0; for (const g of x) if (y.has(g)) n += 1; return n / (x.size + y.size - n); };
    const items = filtered.slice(off, off + lim).map((e) => {
      const successor = byId.get(String(e.supersededBy || e.replacedBy || ''));
      const candidates = active.filter((x) => x !== e && this.chainRoot(x) !== this.chainRoot(e));
      let similar: { id: string; text: string; t: string; score: number } | undefined;
      for (const x of candidates) { const score = similarity(String(e.text ?? ''), String(x.text ?? '')); if (score >= 0.65 && (!similar || score > similar.score)) similar = { id: String(x.id), text: String(x.text ?? ''), t: String(x.t ?? ''), score: Number(score.toFixed(3)) }; }
      return {
      id: String(e.id),
      text: String(e.text ?? ''),
      t: String(e.t ?? ''),
      region: String(e.region ?? ''),
      level: String(e.level ?? 'normal'),
      weight: Number(e.weight) || 0,
      state: String(e.state ?? 'active'),
      rev: Number(e.rev) || 1,
      chat: String(e.src?.chat ?? ''),
      speaker: String(e.src?.speaker ?? ''),
      file: String(e.src?.file ?? ''),
      line: Number(e.src?.line) || 0,
      reviewedAt: String(e.reviewedAt ?? ''),
      reviewNote: String(e.reviewNote ?? ''),
      correctedFrom: String(e.correctedFrom ?? ''),
      replacedBy: String(e.replacedBy ?? ''),
      supersededBy: String(e.supersededBy ?? ''),
      supersedes: Array.isArray(e.supersedes) ? [...e.supersedes] : [],
      supersededSource: successor ? { id: String(successor.id), text: String(successor.text ?? ''), t: String(successor.t ?? ''), state: String(successor.state ?? 'active'),
        file: String(successor.src?.file ?? ''), line: Number(successor.src?.line) || 0, chat: String(successor.src?.chat ?? ''), speaker: String(successor.src?.speaker ?? '') } : null,
      hits: Number(e.hits) || 0,
      pin: Boolean(e.pin), validity: e.validity ?? null, aliases: loadAliases(String(this.opts.cfg.memory?.dir ?? '')).get(String(e.id)) ?? [],
      similar,
    };
    });
    const unique = (values: string[]) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const facets = { regions: unique(live.map((e) => String(e.region ?? ''))), chats: unique(live.map((e) => String(e.src?.chat ?? ''))), speakers: unique(live.map((e) => String(e.src?.speaker ?? ''))) };
    return { ok: true, state: wanted || 'all', counts, total: filtered.length, offset: off, limit: lim, items, facets };
  }

  private reviewBatch(ids: string[], state: EntryState, reason = ''): { ok: true; count: number; failed: Array<{ id: string; message: string }>; message: string } {
    const failed: Array<{ id: string; message: string }> = []; let count = 0;
    for (const id of [...new Set(ids.map(String).filter(Boolean))]) { const r = this.reviewEntry(id, state, reason); if (r.ok) count += 1; else failed.push({ id, message: r.message }); }
    return { ok: true, count, failed, message: `已处理 ${count} 条${failed.length ? `，失败 ${failed.length} 条` : ''}` };
  }

  private setEntryPin(id: string, pinned: boolean, reason = ''): { ok: boolean; message: string } {
    const all = this.memoryEntries(); const entry = all.find((e) => String(e.id) === id);
    if (!entry) return { ok: false, message: `没有这条记忆：${id}` };
    if (Boolean(entry.pin) === pinned) return { ok: true, message: `${id} 的钉子状态没有变化。` };
    entry.pin = pinned; entry.reviewedAt = new Date().toISOString(); entry.reviewNote = reason;
    this.saveAll(all); this.governance()?.logOp('pin', id, Number(entry.rev) || 1, JSON.stringify({ pinned, reason }));
    return { ok: true, message: `${id} 已${pinned ? '钉住' : '取消钉住'}` };
  }

  /**
   * 批量通过（v0.7.2）：把当前所有 pending 改成 active。
   * 只给「导入之后一次过几百条」用 —— 逐条打 500 次接口不现实，而且过不过是人看过列表后的决定。
   */
  private approveAllPending(reason = '批量通过'): { ok: boolean; count: number } {
    const all = this.memoryEntries();
    const now = new Date().toISOString();
    let n = 0;
    for (const e of all) {
      if (e.invalid || e.hidden) continue;
      if (String(e.state ?? 'active') !== 'pending') continue;
      e.state = 'active';
      e.reviewedAt = now;
      e.reviewNote = reason;
      n += 1;
    }
    if (n) {
      this.saveAll(all);
      this.governance()?.logOp('approve-all', '-', 0, `${reason}（${n} 条）`);
    }
    return { ok: true, count: n };
  }

  /**
   * 导入批次列表（v0.7.3）：按 `entry.batch`（`import-<时间>`）分组。
   *
   * 为什么需要：0.7.2 导入一次最多 5000 条，导错文件只能逐条拒绝 —— 批次视图让
   * 「这一批是从哪份文件来的、现在几条待审几条生效」一眼看见，也给整批撤销一个入口。
   */
  private importBatches(): {
    ok: boolean;
    batches: Array<{
      batch: string; count: number; pending: number; active: number; rejected: number; archived: number; other: number;
      firstT: string; lastT: string; source: string;
    }>;
  } {
    const by = new Map<string, Entry[]>();
    for (const e of this.memoryEntries()) {
      const b = String(e.batch ?? '');
      if (!b.startsWith('import-')) continue;
      (by.get(b) ?? by.set(b, []).get(b)!).push(e);
    }
    const batches = [...by.entries()].map(([batch, list]) => {
      const count = (s: string): number => list.filter((e) => String(e.state ?? 'active') === s).length;
      const times = list.map((e) => String(e.t ?? '')).filter(Boolean).sort();
      let source = '';
      for (const e of list) {
        const m = /导入自\s+([^（）·]+)/.exec(String(e.reviewNote ?? ''));
        if (m) {
          source = m[1].trim();
          break;
        }
      }
      const pending = count('pending');
      const active = count('active');
      const rejected = count('rejected');
      const archived = count('archived');
      return {
        batch,
        count: list.length,
        pending,
        active,
        rejected,
        archived,
        other: list.length - pending - active - rejected - archived,
        firstT: times[0] ?? '',
        lastT: times[times.length - 1] ?? '',
        source,
      };
    }).sort((a, b) => b.batch.localeCompare(a.batch));
    return { ok: true, batches };
  }

  /**
   * 撤销一整批导入（v0.7.3）：把这一批里还「在场」的条目改成 archived（不参与检索）。
   *
   * 不删行（跟全库 append-only 的老约定一致）。`superseded` / `rolled_back` 不动 ——
   * 它们已经有后继版本，撤了只会断链；已经是 archived 的不重复改。
   * 撤销后想恢复：面板「已归档」栏逐条「通过」。
   */
  private undoImportBatch(batch: string, reason = '撤销导入批次'): { ok: boolean; count: number; message: string } {
    const b = String(batch ?? '').trim();
    if (!b.startsWith('import-')) return { ok: false, count: 0, message: `不是导入批次：${b || '(空)'}` };
    const all = this.memoryEntries();
    const now = new Date().toISOString();
    let n = 0;
    for (const e of all) {
      if (String(e.batch ?? '') !== b) continue;
      const s = String(e.state ?? 'active');
      if (s === 'superseded' || s === 'rolled_back' || s === 'archived') continue;
      // 保留「原来是从哪份文件导进来的」：批次页要靠它显示来源，撤销后别把线索抹掉
      const m = /导入自\s+([^（）·]+)/.exec(String(e.reviewNote ?? ''));
      const src = m ? m[1].trim() : '';
      e.state = 'archived';
      e.reviewedAt = now;
      e.reviewNote = `${reason}（${b}）${src ? ` · 原导入自 ${src}` : ''}`;
      n += 1;
    }
    if (n) {
      this.saveAll(all);
      this.governance()?.logOp('import-undo', b, 0, `${reason}（${n} 条）`);
      this.host?.log.info(`撤销导入批次 ${b}：${n} 条 → archived`);
    }
    return {
      ok: true,
      count: n,
      message: n
        ? `撤销 ${b}：${n} 条已归档（不进检索，可在「已归档」栏逐条恢复）`
        : `${b} 里没有可撤的条目（已经是归档 / 已被替换 / 已回滚）`,
    };
  }

  /** 主动读取只给明确出处；此会话推断来自近期事件，不是宿主授权 API。 */
  private sourceReadPlan(query: string) {
    const ownerId = String(this.opts.cfg.memory?.ownerId ?? '');
    const messages: CurrentMessage[] = [];
    try {
      const latest = this.host?.store.latestCursor() ?? 0;
      const events = this.host?.store.range({ fromCursor: Math.max(1, latest - 199), limit: 200 }) ?? [];
      if (!latest || events.at(-1)?.cursor !== latest) return currentQueryPlan(query, []);
      for (const event of events) {
        if (!['qq.message', 'desktop-pet.message'].includes(event.type) || (event.origin && event.origin !== 'external')) continue;
        if (event.contextDelivery === 'archive-only') continue;
        const parsed = parseChatEvent(event, ownerId);
        const structuredChat = sourceChatKey(String(event.meta?.conv ?? ''));
        if (structuredChat && parsed && structuredChat !== sourceChatKey(parsed.chatAddr)) return currentQueryPlan(query, []);
        if (Date.now() - Date.parse(event.ts) <= 15 * 60000 && (!parsed || !sourceChatKey(parsed.chatAddr))) return currentQueryPlan(query, []);
        if (parsed) messages.push({ cursor: event.cursor, chat: sourceChatKey(parsed.chatAddr), text: parsed.body, ts: event.ts });
      }
    } catch { return currentQueryPlan(query, []); }
    return currentQueryPlan(query, messages);
  }

  private ownerToolPlan() {
    const plan = this.sourceReadPlan('');
    const ownerId = String(this.opts.cfg.memory?.ownerId ?? '').trim();
    const denied = { ok: false, chat: '' };
    if (!ownerId || !plan.ok || plan.chat !== `private:${ownerId}`) return denied;
    try {
      const latest = this.host?.store.latestCursor() ?? 0;
      const events = this.host?.store.range({ fromCursor: Math.max(1, latest - 199), limit: 200 }) ?? [];
      if (!latest || events.at(-1)?.cursor !== latest) return denied;
      const current = events.filter((event) => ['qq.message', 'desktop-pet.message'].includes(event.type)
        && event.contextDelivery !== 'archive-only' && Number.isFinite(Date.parse(event.ts))
        && Date.parse(event.ts) <= Date.now() && Date.now() - Date.parse(event.ts) <= 15 * 60000);
      if (!current.length) return denied;
      for (const event of current) {
        if (event.origin !== 'external') return denied;
        const meta = event.meta ?? {};
        if (event.type === 'desktop-pet.message') {
          if (event.source !== 'desktop-pet' || (meta.conv !== undefined && meta.conv !== plan.chat)
            || (meta.user !== undefined && String(meta.user) !== ownerId)) return denied;
        } else {
          const parsed = parseChatEvent(event, ownerId);
          if (!event.source || meta.conv !== plan.chat || String(meta.user ?? '') !== ownerId
            || event.senderKey !== plan.chat || parsed?.personId !== ownerId
            || (meta.senderPrivate !== undefined && meta.senderPrivate !== plan.chat)) return denied;
        }
      }
      return { ok: true, chat: plan.chat };
    } catch { return denied; }
  }

  private scopedEmotions(chat: string): EmotionRec[] {
    const ownerId = String(this.opts.cfg.memory?.ownerId ?? '').trim();
    const aliases = loadChatAlias(String(this.opts.cfg.memory?.dir ?? ''));
    const now = Date.now();
    if (!chat) return [];
    return this.emotionRecords(800).filter((record) => {
      const at = Date.parse(record.t);
      return Number.isFinite(at) && at <= now && (record.chat === '她自己'
        ? Boolean(ownerId) && chat === `private:${ownerId}`
        : sourceChatKey(record.chat, aliases) === chat);
    });
  }

  private scopedMood(chat: string): Mood {
    if (this.opts.cfg.emotion?.enabled === false) return moodOf([], Date.now());
    const e = this.opts.cfg.emotion;
    const opts = { halfLifeHours: Number(e?.halfLifeHours ?? 8), windowHours: Number(e?.windowHours ?? 48), labelCooldownMin: Number(e?.labelCooldownMin ?? 40) };
    const records = this.activeEmotionRecords(this.scopedEmotions(chat));
    const self = moodOf(byOwner(records, 'self'), Date.now(), opts);
    return self.count > 0 ? self : moodOf(byOwner(records, 'other'), Date.now(), opts);
  }

  private recentMemory(args: Record<string, unknown>): string {
    const plan = this.sourceReadPlan('');
    const budget = this.deliveryBudget.availableRead();
    const trace = new MemoryTrace({ turnId: this.receiptTurn, trigger: 'tool', scope: plan.ok ? plan.chat : '', query: '', budget });
    trace.receipt.reasonCounts['assembly:recent'] = 1;
    const reject = (message: string, reason: string, delivery: 'blocked' | 'empty' = 'blocked', selected: Entry[] = []) => {
      trace.receipt.reasonCounts[`request:${reason}`] = 1;
      const reply = message.length <= budget ? message : READ_BUDGET_REJECT;
      const output = this.deliverRead(reply.length <= budget ? reply : '');
      this.finishMemoryTrace(trace, output, selected, delivery, []);
      return output;
    };
    if (!plan.ok) return reject(toolReject('当前可读会话无法确定', '未读取记忆目录', '回到目标会话后重试'), plan.reason);
    if (budget < 80) return reject(READ_BUDGET_REJECT, 'read-budget');
    if (['id', 'offset', 'month', 'before'].some((key) => args[key] !== undefined) || String(args.query ?? '').trim()) {
      return reject(toolReject('参数与 recent 模式不兼容', '未读取记忆目录', '只传 date / days、source 或历史时点，检索或分片读取时改用 search'), 'invalid-argument');
    }
    const temporal = temporalQueryOf(args.asOf, args.knownAt);
    if (temporal.error) return reject(toolReject(temporal.error, '未读取记忆目录', '给 asOf / knownAt 传有效 ISO 时间，或省略后重查'), 'invalid-argument');
    if (args.source !== undefined && typeof args.source !== 'string') {
      return reject(toolReject('source 必须是字符串', '未读取记忆目录', '传来源关键词或省略 source'), 'invalid-argument');
    }
    const source = String(args.source ?? '').trim().toLowerCase();
    const nowMs = Date.now();
    const now = new Date(nowMs);
    const localStart = (dayOffset: number) => {
      const day = new Date(nowMs);
      day.setHours(12, 0, 0, 0);
      day.setDate(now.getDate() + dayOffset);
      return day.setHours(0, 0, 0, 0);
    };
    let start: number;
    let end = nextLocalMidnightMs(nowMs);
    if (args.date !== undefined) {
      const date = String(args.date ?? '').trim();
      if (date === 'today' || date === 'yesterday') {
        start = localStart(date === 'today' ? 0 : -1);
        if (date === 'yesterday') end = localStart(0);
      } else {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isoMillis(date) === null) {
          return reject(toolReject('date 不是有效的本地日期', '未读取记忆目录', '改用 YYYY-MM-DD、today 或 yesterday'), 'invalid-argument');
        }
        start = Date.parse(`${date}T00:00:00`);
        end = nextLocalMidnightMs(start);
      }
    } else {
      const days = args.days === undefined ? 2 : args.days;
      if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > 14) {
        return reject(toolReject('days 必须是 1 到 14 的整数', '未读取记忆目录', '修正 days 或改用 date'), 'invalid-argument');
      }
      start = localStart(1 - days);
    }
    const cfg = this.opts.cfg.memory;
    const scope = { chat: plan.chat, ownerId: String(cfg?.ownerId ?? ''), aliases: loadChatAlias(String(cfg?.dir ?? '')) };
    const time = temporal.query ?? { asOf: nowMs };
    trace.receipt.temporal = time;
    const view = selectRecallEntries(this.memoryEntries(), { temporal: time, scope });
    for (const excluded of view.excluded) trace.note(excluded.entry, 'eligibility', excluded.reason);
    const rows = primaryMaterials(view.entries).map((entry) => ({ entry, at: Date.parse(entry.t) }))
      .filter(({ at }) => at >= start && at < end)
      .filter(({ entry }) => !source || [entry.src.chat, entry.src.speaker, entry.src.file, ...(entry.tags ?? [])]
        .some((value) => String(value ?? '').toLowerCase().includes(source)))
      .sort((left, right) => right.at - left.at || (left.entry.id < right.entry.id ? -1 : 1));
    if (!rows.length) return reject(toolReject('没检索到符合条件的原始材料', '本会话可读目录无匹配', '扩大日期范围或去掉 source 再查'), 'no-matches', 'empty');

    let block = '【记忆目录 · 按时间】';
    if (temporal.query?.asOf !== undefined) block += `\n事实时点 ${new Date(temporal.query.asOf).toISOString()}`;
    if (temporal.query?.knownAt !== undefined) block += `\n系统知悉截至 ${new Date(temporal.query.knownAt).toISOString()}`;
    const hint = '\n（还有条目。按 date=YYYY-MM-DD 或 source=... 收窄，或用 xingtuan_memory(id=..., offset=0) 读已列条目全文。）';
    const delivered: Entry[] = [];
    for (const { entry } of rows) {
      const where = clipAt(scrubText([entry.src.chat || entry.src.file, entry.src.speaker].filter(Boolean).join(' / ')), 54);
      const summary = clipAt(scrubText(entry.text), 72);
      const line = `\n[${entry.id}] ${relativeWhen(entry.t, nowMs)} · ${where} · ${summary}`;
      const more = delivered.length + 1 < rows.length;
      if (block.length + line.length + (more ? hint.length : 0) > budget) break;
      block += line;
      delivered.push(entry);
    }
    if (!delivered.length) return reject(toolReject('预算不足', '未展开目录', '下一轮按 date 或 source 收窄后再查'), 'read-budget', 'blocked', [rows[0].entry]);
    if (delivered.length < rows.length) {
      block += hint;
      trace.receipt.reasonCounts['delivery:truncated'] = rows.length - delivered.length;
    }
    const output = this.deliverRead(block);
    const actual = output === block ? delivered : [];
    if (actual.length) this.readFrame = { chat: plan.chat, temporal: time };
    this.finishMemoryTrace(trace, output, delivered, actual.length ? 'returned' : 'blocked', actual);
    return output;
  }

  private memoryPage(text: string, offset: unknown, head: string[], tail: string[], tool: string, id: string, available = this.deliveryBudget.availableRead()): string {
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) return toolReject('offset 必须是非负安全整数字符偏移', '没有读取正文', '传 offset=0 或上片返回的 UTF-16 偏移');
    if (offset > text.length) return toolReject(`offset 超过正文总长度 ${text.length}`, '没有读取正文', '传 offset=0 重读或核对上片的偏移');
    const prefix = fitText(head.filter(Boolean).join('\n'), 300);
    const suffix = fitText(tail.filter(Boolean).join('\n'), 300);
    const render = (end: number) => [prefix, `【正文分片 offset=${offset} end=${end} total=${text.length}】`, text.slice(offset, end), '【分片结束】', suffix,
      end < text.length ? `（还有后续 ${text.length - end} 字，可传 ${tool} id=${JSON.stringify(id)} offset=${end} 续读；轮预算不足时下一轮继续，上下文额度用尽后交接再续读。）` : '（已读到正文末尾。）'].filter(Boolean).join('\n');
    let end = Math.min(text.length, offset + available);
    let output = render(end);
    while (output.length > available && end > offset) {
      end = Math.max(offset, end - (output.length - available));
      if (end > offset && end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end])) end--;
      output = render(end);
    }
    if (output.length > available || (end === offset && offset < text.length)) {
      return toolReject('预算不足', '未展开正文', `下一轮或交接后传 ${tool} id=${JSON.stringify(id)} offset=${offset} 续读`);
    }
    return output;
  }

  private readMemory(id: string, query: string, offset: unknown, temporal?: TemporalQuery): string {
    const plan = this.sourceReadPlan(query);
    const time = plan.ok ? this.temporalFor(plan.chat, temporal) : temporal;
    const trace = new MemoryTrace({ turnId: this.receiptTurn, trigger: 'tool', scope: plan.ok ? plan.chat : '', query, budget: this.deliveryBudget.availableRead(), temporal: time });
    let entry: Entry | undefined;
    let block: string;
    if (!plan.ok) block = plan.reason === 'unresolved-reference'
      ? toolReject('指代还不明确', '没有读取正文', '补充人物或事件名称，或传已查到的 id')
      : toolReject('当前可读会话无法确定', '没有读取正文', '回到目标会话后重试');
    else if (!id && !query) block = toolReject('缺少 id 或 query', '没有读取正文', '传检索返回的 id 和 offset=0');
    else {
      const entries = this.memoryRecallEntries(time, plan.chat);
      const matches = id ? entries.filter((e) => String(e.id) === id) : [];
      entry = id ? (matches.length === 1 ? matches[0] : undefined)
        : query ? recallReranked(entries, query, { covMin: Number(this.opts.cfg.memory?.recall?.toolCovMin ?? 0.18), cap: 1, stripEcho: false }).hits[0] : undefined;
      block = entry ? this.memoryPage(scrubText(String(entry.text ?? '')), offset, [
        `【记忆正文 [${entry.id}]；${isDerived(entry) ? '派生自述，非原始事实' : '可能经过加工，不是存档原话'}】`,
        `时间 ${entry.t} · 会话 ${entry.src?.chat ?? ''} · 出处 ${entry.src?.file ?? ''}:${entry.src?.line ?? 0}`,
      ], [], 'xingtuan_memory', String(entry.id)) : toolReject('这条记忆不在当前可读的有效范围内，或没有唯一命中', '没有读取正文', '检索后传当前会话可读的完整 id');
    }
    const output = this.deliverRead(block);
    const delivered = entry && output.includes('【分片结束】') ? [entry] : [];
    if (entry) trace.note(entry, 'assembly', delivered.length ? 'memory-page' : 'page-blocked');
    this.finishMemoryTrace(trace, output, entry ? [entry] : [], delivered.length ? 'returned' : 'blocked', delivered);
    return output;
  }

  private evidenceBlock(e: Entry, chat: string, candidate = false, offset: unknown = 0): string {
    const available = this.deliveryBudget.availableRead(true);
    const dir = String(this.opts.cfg.memory?.dir ?? '');
    if (!isActiveEntry(e) || !entryReadable(e, chat, String(this.opts.cfg.memory?.ownerId ?? ''), loadChatAlias(dir))) return toolReject('不在当前可读范围内', '没有读取原文', '先用 xingtuan_memory 找到当前会话可读的 id');
    if (isDerived(e)) {
      const refs = e.derivation?.sourceRefs ?? [];
      const status = derivationStatus(e, this.memoryEntries());
      const aliases = loadChatAlias(dir);
      return this.memoryPage(String(e.text ?? ''), offset, [
        `【派生自述：${e.id}；不是原始事实证据】`,
        status.usable ? '' : `依据状态：已失效或无法核对（${status.reason}）；这段旧自述不参与普通回想。`,
        `自述记录：${e.src?.archivedPath || e.src?.file}:${e.src?.line}`,
        e.derivation?.documentRef ? `记录指纹：${e.derivation.documentRef.sha256.slice(0, 12)}${e.derivation.documentRef.storedChars < e.derivation.documentRef.originalChars ? '（正文曾截断）' : ''}` : '',
      ], [
        ...refs.filter((r) => {
          const source = this.memoryEntries().filter((item) => String(item.id) === String(r.entryId));
          const sourceRef = { src: { chat: String(r.chat ?? '') } } as Entry;
          return source.length === 1
            ? entryReadable(source[0], chat, String(this.opts.cfg.memory?.ownerId ?? ''), aliases)
            : entryReadable(sourceRef, chat, String(this.opts.cfg.memory?.ownerId ?? ''), aliases);
        }).map((r) => `材料 ${r.entryId}（v${r.rev}，文字指纹 ${r.textHash.slice(0, 12)}）：${r.file}:${r.line}`),
        refs.length ? '材料仅表示创作依据，结论未验证；核对时按材料 id 读取原文。当前会话不可读的材料引用已隐藏。' : '没有关联原始材料（包括未回填的旧记录）；只能确认这段自述，不能据此证明发生过什么。',
      ], 'xingtuan_evidence', String(e.id), available);
    }
    const reader = openGovernanceReadOnly(this.govFile());
    let ev: Evidence | null = null;
    try { ev = reader?.evidenceFor(e, { before: 0, after: 0 }) ?? null; } finally { reader?.close(); }
    const head = [
      `${candidate ? '检索候选（相关性待核对）' : '记忆摘要（可能经过加工）'}：${String(e.text ?? '').slice(0, 160)}`,
      `时间 ${String(e.t ?? '')} · 会话 ${String(e.src?.chat ?? '')} · 出处 ${String(e.src?.file ?? '')}:${Number(e.src?.line) || 0}`,
    ].join('\n');
    const rawId = ev?.ok ? ev.sourceRawId : undefined;
    const row = ev?.items.find((item) => item.id === rawId);
    if (!row) {
      const reason = ev?.ok ? '没找到存档原文的明确对应行' : ev?.note || '没找到存档原文';
      const reply = toolReject(reason, '只有记忆摘要，原话查不到', '只转述摘要并注明原话查不到');
      if (head.length + 1 + reply.length <= available) return `${head}\n${reply}`;
      return toolReject(reason, '原话查不到，本次未展开摘要', '下一轮用 xingtuan_memory 按 id 读取记忆正文');
    }
    return this.memoryPage(row.text, offset, [head, `存档原话 [raw:${row.id}]：`, `${row.day} ${row.at} ${row.speaker || (row.speakerId ? `QQ:${row.speakerId}` : '')}：`], [
      row.source?.truncated ? '（源存档文字有截断，不是完整消息；续读只能读取已存部分。）' : row.source ? '' : '（旧存档未记录原始长度，无法确认是否完整。）',
      row.source?.eventRef ? `事件引用：${row.source.eventRef}` : '',
      row.source?.replyToMessageId ? `原消息明确回复：${row.source.replyToMessageId}（尚未展开或确认同一任务）` : '',
      '这仅说明存档里有这句话；是否与问题相关、是否仍然有效、任务是否完成，均需另行核对。'], 'xingtuan_evidence', String(e.id), available);
  }

  /** 按问题召回：给 xingtuan_memory 工具用（纯本地；v0.6.18 起会是 async —— 语义兜底要等向量）。 */
  private async recall(query: string, temporal?: TemporalQuery): Promise<{ block: string; count: number; hits?: Hit[]; selected?: Hit[]; rendered?: Map<string, string>; trace?: MemoryTrace; rejection?: string }> {
    const cfg = this.opts.cfg;
    if (cfg.enabled === false || cfg.memory?.recall?.enabled === false) return { block: '', count: 0, hits: [] };
    const q = String(query ?? '').trim();
    if (!q) return { block: '', count: 0, hits: [] };
    const plan = this.sourceReadPlan(q);
    if (!plan.ok) {
      const trace = new MemoryTrace({ turnId: this.receiptTurn, trigger: 'tool', scope: '', query: q, budget: this.deliveryBudget.availableRead() });
      trace.receipt.reasonCounts[`request:${plan.reason}`] = 1;
      const state = '未检索记忆，不代表那件事没发生过';
      const rejection = plan.reason === 'unresolved-reference'
        ? toolReject('指代还不明确', state, '补上人物或事件名称再查')
        : toolReject('当前可读会话无法确定', state, '回到目标会话后重试');
      return { block: '', count: 0, hits: [], trace, rejection };
    }
    const effectiveTime = this.temporalFor(plan.chat, temporal);
    const trace = new MemoryTrace({ turnId: this.receiptTurn, trigger: 'tool', scope: plan.chat, query: q,
      budget: this.deliveryBudget.availableRead(), temporal: effectiveTime });
    const view = selectRecallEntries(this.memoryEntries(), { temporal: effectiveTime,
      scope: { chat: plan.chat, ownerId: String(cfg.memory?.ownerId ?? ''), aliases: loadChatAlias(String(cfg.memory?.dir ?? '')) } });
    for (const excluded of view.excluded) trace.note(excluded.entry, 'eligibility', excluded.reason);
    const entries = view.entries;
    if (entries.length === 0) return { block: '', count: 0, hits: [], selected: [], trace };
    const index = indexFor(entries, this.edgeList());
    const topK = Math.max(1, Math.min(8, Number(cfg.memory?.recall?.topK) || 3));
    const startedAt = Date.now();
    // 工具这条路也走重排（rerank.ts）：绝对分只放行近乎原句，问她"上次那个"会想不起来。
    // 工具不做回声剔除（她主动查的时候，消息本身通常不在库里）。
    // 「昨天谁问的附伤机制」这类问句：解析时间词 → 时间窗；剥掉虚词 → 核心查询。
    // 不这么做时，「昨天/谁/问的/你」这些词会把库里当下的对话顶到前面，真正的旧内容被挤掉。
    const win = resolveTimeWindow(q);
    const core = coreQuery(q);
    const primaryQuery = core && core !== q ? core : undefined;
    // 说法扩展：核心查询 + 同义/指代还原出来的那几路（expand.ts，零 token）
    const extra = [...(core && core !== q ? [core] : []), ...this.variantsFor(q)];
    const rr = recallReranked(entries, q, {
      onDecision: (hit, stage, reason) => trace.note(hit, stage, reason, hit.final),
      index,
      poolTopK: Number(cfg.memory?.recall?.poolTopK ?? 12),
      covMin: Number(cfg.memory?.recall?.toolCovMin ?? 0.18),
      cap: topK,
      stripEcho: false,
      queries: extra,
      primaryQuery,
      within: win,
      // 别名钩子（2026-11-05）：工具这条路同样先查钩子 —— 她主动查时最该命中自己记的说法
      aliases: this.aliasMap(),
      // 工具这条路没有「当前会话」（她主动查，可能查别人的事），只给时段锚
      scene: { hour: new Date().getHours() },
      // 心情一致召回：主动查也一样 —— 她低落时更容易翻到难过的事
      mood: this.moodCtxFor(),
      moodWeight: this.moodRecallWeight(),
    });
    const hybrid = await this.hybridRecallFor(entries, q, rr.hits, extra, this.recallDeadline(startedAt), {
      mode: 'tool', cap: topK, stripEcho: false, semanticAuto: cfg.memory?.recall?.semantic !== false, primaryQuery,
    });
    const hits = hybrid.hits.slice(0, topK);
    trace.receipt.reasonCounts[`hybrid:${hybrid.degradeReason}`] = 1;
    if (hybrid.rerankDegraded) trace.receipt.reasonCounts[`rerank:${hybrid.rerankDegraded}`] = 1;
    for (const hit of hits) if (hit.semantic) trace.note(hit, 'semantic', 'candidate', hit.final);
    const ms = Date.now() - startedAt;
    // 「谁问的 / 谁说过」：纯词面只回一条原句最容易扑空，额外压门槛聚一张人物表（时间线 + 提过的人）。
    let who = '';
    let whoHits: Hit[] = [];
    if (isWhoQuestion(q)) {
      try {
        const w = whoLookup(entries, q, {
          index,
          covMin: Number(cfg.memory?.recall?.whoCovMin ?? 0.12),
          maxHits: Math.max(4, topK * 3),
          queries: extra,
          within: win,
        });
        who = w.text;
        whoHits = w.hits;
        for (const hit of whoHits) trace.note(hit, 'who', 'candidate');
      } catch {
        who = '';
      }
    }
    if (hits.length === 0 && !who) {
      this.logRetrieve(q, topK, ms, false, []);
      return { block: '', count: 0, hits: [], selected: [], trace };
    }
    const selected: Hit[] = [];
    const rendered = new Map<string, string>();
    const longHit = hits.find((hit) => String(hit.text ?? '').length > 90);
    const hasSiblingAtom = (hit: Hit): boolean => Boolean(hit.src?.file && Number(hit.src?.line) > 0)
      && entries.some((entry) => String(entry.id) !== String(hit.id)
        && String(entry.src?.file ?? '') === String(hit.src?.file ?? '')
        && Number(entry.src?.line ?? 0) === Number(hit.src?.line ?? 0));
    const splitHit = !longHit ? hits.find((hit) => hasSiblingAtom(hit)) : undefined;
    const blockLimit = Math.min(this.deliveryBudget.availableRead(), Math.max(0, Math.min(1600, Number(cfg.memory?.recall?.blockChars) || 520)));
    const rerankHint = hybrid.rerankDegraded && hits.some((hit) => hit.semantic)
      ? hybrid.rerankDegraded === 'model_missing' ? '精排模型未就绪，语义候选按现有分数排列。' : '精排未完成，语义候选按现有分数排列。'
      : '';
    const rerankChars = rerankHint && rerankHint.length + 1 < blockLimit ? rerankHint.length + 1 : 0;
    const resultLimit = blockLimit - rerankChars;
    const command = `xingtuan_memory id=${JSON.stringify(String(longHit?.id ?? ''))} offset=0`;
    const fullHint = `长正文未完整展开；可传 ${command} 分片读取全文（不是原话），按返回偏移续读。`;
    const splitHint = splitHit ? `同出处还有未展开片段，完整原话用 xingtuan_evidence(id=${JSON.stringify(String(splitHit.id))}) 查看。` : '';
    const readHint = longHit ? (fullHint.length <= resultLimit ? fullHint : `续读：${command}`) : splitHint;
    const needsReadHint = Boolean(readHint) && readHint.length <= resultLimit;
    let block = hits.length
      ? formatMemoryBlockRich(hits, {
          maxChars: Math.max(0, resultLimit - (needsReadHint ? readHint.length + 1 : 0)),
          memoryDir: String(cfg.memory?.dir ?? ''),
          withContext: cfg.memory?.recall?.contextLines !== false,
          eligibleContextEntries: entries,
          contextScope: { chat: plan.chat, ownerId: String(cfg.memory?.ownerId ?? ''), aliases: loadChatAlias(String(cfg.memory?.dir ?? '')) },
          contextTemporal: effectiveTime,
          onDecision: (hit, reason, text) => {
            trace.note(hit, 'assembly', reason);
            if (reason === 'expanded') { selected.push(hit); if (text) rendered.set(hit.id, text); }
          },
          contextLabel: `${effectiveTime.asOf !== undefined ? `事实时点 ${new Date(effectiveTime.asOf).toISOString()}` : ''}${effectiveTime.knownAt !== undefined ? `；系统知悉截至 ${new Date(effectiveTime.knownAt).toISOString()}` : ''}`,
          // 保真度提示：告诉她这条是「记清楚」还是「只剩印象」，别把模糊的当事实说
          hintOf: (h) => {
            const e = entries.find((x) => String(x.id) === String(h.id));
            const v = e ? validityAt(e, effectiveTime.knownAt) : undefined;
            const validity = v ? `（有效期 ${v.validFrom ?? '未标注起点'} 至 ${v.validTo ?? '未标注终点'}；系统知悉标注于 ${v.recordedAt ?? '未知'}）`
              : effectiveTime.knownAt !== undefined ? '（未标注系统知悉时间，不能证明当时已经知道）' : '';
            return validity + (e && cfg.memory?.recall?.fidelity !== false ? fidelityHintOf(e) : '');
          },
          tail: who,
        })
      : fitText(who, Math.min(this.deliveryBudget.availableRead(), Number(cfg.memory?.recall?.blockChars) || 520));
    if (rerankChars && selected.some((hit) => hit.semantic)) block = [block, rerankHint].join('\n');
    const selectedIds = new Set(selected.map((hit) => String(hit.id)));
    const showReadHint = needsReadHint && (longHit || (splitHit && selectedIds.has(String(splitHit.id))
      && entries.some((entry) => !selectedIds.has(String(entry.id))
        && String(entry.src?.file ?? '') === String(splitHit.src?.file ?? '')
        && Number(entry.src?.line ?? 0) === Number(splitHit.src?.line ?? 0))));
    if (showReadHint && (block ? block.length + 1 : 0) + readHint.length <= blockLimit) block = [block, readHint].filter(Boolean).join('\n');
    for (const hit of whoHits) {
      if (block.includes(`[${hit.id}]`) && !selected.some((entry) => entry.id === hit.id)) {
        selected.push(hit); trace.note(hit, 'assembly', 'who-sample');
      }
    }
    // 主动查过也算「想起过」：刷 lastSeenAt / recallCount，让她问过的事下次更容易浮上来
    this.touchFor(q);
    this.logRetrieve(q, topK, ms, block.length > 0, hits);
    return { block, count: hits.length, hits, selected, rendered, trace };
  }

  /** 追加一行检索日志到 workspace/memory/retrieve.jsonl（失败只 warn，不影响检索）。 */
  private logRetrieve(query: string, topK: number, ms: number, injected: boolean, hits: Hit[], extra?: { trigger?: string; chat?: string; pushed?: boolean; degradeReason?: DegradeReason }): void {
    const file = this.retrieveLogFile();
    const dir = dirname(file);
    if (dir && !existsSync(dir)) {
      try {
        mkdirSync(dir, { recursive: true });
      } catch {
        // 目录建不起来就不记，别让日志拖垮检索
      }
    }
    // 心情一致召回的方向也记一笔（0 = 这条通道没参与）：线上验证时能从 retrieve.jsonl 直接看出来，
    // 不用猜「到底有没有生效」。算不出来就省略这个字段，日志保持兼容。
    let moodDir = 0;
    try {
      const plan = this.sourceReadPlan('');
      if (plan.ok && this.opts.cfg.emotion?.enabled !== false && this.moodRecallWeight() > 0) moodDir = moodDirection(this.scopedMood(plan.chat));
    } catch {
      moodDir = 0;
    }
    const row = {
      at: new Date().toISOString(),
      query,
      topK,
      ms,
      injected,
      trigger: extra?.trigger || 'tool',
      chat: extra?.chat || '',
      pushed: extra?.pushed === true,
      ...(extra?.degradeReason ? { degradeReason: extra.degradeReason } : {}),
      ...(moodDir ? { mood: moodDir } : {}),
      hits: hits.map((h) => ({ id: h.id, score: h.final, region: h.region, lexRank: h.lexRank, semRank: h.semRank, rrfScore: h.rrfScore, rerankScore: h.rerankScore, channel: h.channel, ...(h.moodBias !== 1 ? { moodBias: h.moodBias } : {}) })),
    };
    try {
      appendFileSync(file, JSON.stringify(row) + '\n', 'utf8');
    } catch (err) {
      this.host?.log.warn(`检索日志写入失败：${(err as Error).message}`);
    }
  }

  /** 只读 retrieve.jsonl 末尾 64KB，按行切出最近 n 条；解析失败的跳过。 */
  private readRetrieveTail(n: number): Array<{ at: string; query: string; topK: number; ms: number; injected: boolean; trigger: string; chat: string; pushed: boolean; degradeReason?: string; hits: Array<{ id: string; score: number; region: string }> }> {
    const file = this.retrieveLogFile();
    if (!existsSync(file)) return [];
    let text = '';
    try {
      const st = statSync(file);
      const size = st.size;
      const fd = openSync(file, 'r');
      try {
        const len = Math.min(64 * 1024, size);
        const buf = Buffer.alloc(len);
        let read = 0;
        while (read < len) {
          const r = fsReadSync(fd, buf, read, len - read, size - len + read);
          if (r <= 0) break;
          read += r;
        }
        text = buf.toString('utf8');
      } finally {
        closeSync(fd);
      }
    } catch {
      return [];
    }
    // 只取最后一段完整行（可能从 64KB 中间截断，首行丢弃）
    const lines = text.split('\n');
    if (lines[lines.length - 1]?.trim() === '') lines.pop();
    const out: Array<{ at: string; query: string; topK: number; ms: number; injected: boolean; trigger: string; chat: string; pushed: boolean; degradeReason?: string; hits: Array<{ id: string; score: number; region: string }> }> = [];
    for (let i = lines.length - 1; i >= 0 && out.length < n; i -= 1) {
      const s = lines[i].trim();
      if (!s) continue;
      try {
        const row = JSON.parse(s) as Record<string, unknown>;
        const hits = Array.isArray(row.hits) ? row.hits.map((h) => {
          const o = (h ?? {}) as Record<string, unknown>;
          return { id: String(o.id ?? ''), score: Number(o.score ?? 0), region: String(o.region ?? '') };
        }) : [];
        out.push({
          at: String(row.at ?? ''),
          query: String(row.query ?? ''),
          topK: Number(row.topK ?? 0),
          ms: Number(row.ms ?? 0),
          injected: Boolean(row.injected ?? false),
          trigger: String(row.trigger ?? 'tool'),
          chat: String(row.chat ?? ''),
          pushed: Boolean(row.pushed ?? false),
          ...(typeof row.degradeReason === 'string' ? { degradeReason: row.degradeReason } : {}),
          hits,
        });
      } catch {
        // 坏行跳过
      }
    }
    return out;
  }

  /**
   * 2026-10-28：她「现在在干嘛」——只读 Coo 自己的日志尾部和 retrieve.jsonl，不造假。
   * 解析规则简单直接：取最后一条能认出来的事件（收消息 / 回话 / 看图 / 检索 / 重试）。
   */
  private readActivity(): { at: string; kind: string; where: string; text: string; ageSec: number; line: string } {
    const out = { at: '', kind: 'idle', where: '', text: '', ageSec: 0, line: '' };
    try {
      const memDir = String(this.opts.cfg.memory?.dir || '');
      // core.log 在 data/logs 下：memory → workspace → companion → home → data
      const logFile = join(dirname(dirname(dirname(dirname(memDir)))), 'logs', 'core.log');
      if (!existsSync(logFile)) return out;
      const st = statSync(logFile);
      const start = Math.max(0, st.size - 96 * 1024);
      const fd = openSync(logFile, 'r');
      const buf = Buffer.alloc(st.size - start);
      try { fsReadSync(fd, buf, 0, buf.length, start); } finally { closeSync(fd); }
      const lines = buf.toString('utf8').split(String.fromCharCode(10)).filter((l) => l.trim());
      for (let i = lines.length - 1; i >= 0 && i > lines.length - 80; i -= 1) {
        const ln = lines[i];
        const tm = /^\[(\d{2}):(\d{2}):(\d{2})/.exec(ln);
        if (!tm) continue;
        const pick = (kind: string, where: string, text: string) => { out.kind = kind; out.where = where; out.text = text; out.line = ln.slice(0, 220); };
        const mi = /HANDLE_IN kind=(group|private) text=("*)(.{0,60})/.exec(ln);
        if (mi) { pick('read', mi[1] === 'group' ? '群' : '私聊', mi[3].replace(/\\s+/g, ' ').slice(0, 40)); break; }
        if (/qq_send调用参数|\[发送 -> /.test(ln)) { pick('send', '', ''); break; }
        if (/辅助视觉/.test(ln)) { pick('image', '', ''); break; }
        if (/LLM 调用失败|retrying/.test(ln)) { pick('retry', '', ''); break; }
        if (/HANDLE_PUSH ok/.test(ln)) continue;
      }
      // 检索日志更新的话，优先播报「刚想起来」
      try {
        const tail = this.readRetrieveTail(1);
        if (tail.length) {
          const last = tail[0];
          const ageMs = Date.now() - Date.parse(last.at);
          if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < 8 * 60 * 1000) {
            out.kind = 'recall';
            out.where = last.trigger === 'auto' ? '自动' : '';
            out.text = String(last.query || '').slice(0, 24);
            out.ageSec = Math.round(ageMs / 1000);
            return out;
          }
        }
      } catch { /* 忽略 */ }
      // 「刚记住」：抽取到新命题也算动静（用户要的"她真的在记"）
      const ingAge = this.lastIngestAt ? Date.now() - this.lastIngestAt : Infinity;
      if (ingAge < 3 * 60 * 1000) {
        out.kind = 'record';
        out.where = '记忆 +' + this.lastIngestAdded;
        out.text = this.lastIngestText;
        out.ageSec = Math.round(ingAge / 1000);
        return out;
      }
    } catch { /* 读不到就当 idle */ }
    return out;
  }

  /** brain 面板的 retrieve 摘要：行数、最后一条时间、最近 5 条（附带命中条目的面板节点 id）。 */
  private retrieveStats(entryNodeIds?: Map<string, string[]>): { lines: number; lastAt: string; latest: Array<{ at: string; query: string; topK: number; ms: number; injected: boolean; trigger: string; chat: string; pushed: boolean; hits: Array<{ id: string; score: number; region: string; nodeIds?: string[] }> }> } {
    const tail = this.readRetrieveTail(5);
    let lines = 0;
    for (const r of tail) lines += 1;
    // 行数：尾读只覆盖最后 64KB，补上文件整体行数
    const file = this.retrieveLogFile();
    if (existsSync(file)) {
      try {
        const raw = readFileSync(file, 'utf8');
        lines = raw.split('\n').filter((l) => l.trim() !== '').length;
      } catch {
        // 读不到就用尾读条数兜底
      }
    }
    const lastAt = tail.length ? tail[0].at : '';
    const latest = tail.map((r) => ({
      ...r,
      hits: (r.hits || []).map((h) => ({ ...h, nodeIds: entryNodeIds?.get(h.id) ?? [] })),
    }));
    return { lines, lastAt, latest };
  }

  /**
   * 每轮环境块（不依赖问题，所以能进 system 前缀；每次最多 3 行）。
   * 为什么不做「按问题注入」：Coo 的 envPromptVars() 拿不到当前用户消息；
   * 按问题的那条路靠 xingtuan_memory 工具补（见 docs 里 §注入的两条通道）。
   *
   * 缓存（A 批，2026-11-06 改）：原来按 10 分钟计时 —— 前缀每 10 分钟可能变一次，
   * 等于把 prompt 缓存抖掉一次。现在按**条目数组的身份**缓存：`memoryEntries()`
   * 在文件没变时返回同一个数组，所以「同一 session 内逐字节稳定」；一旦有人写库
   * （新记忆 / 纠正 / 审核 / 删条目），数组换新，这里立刻重算。
   * 这就是当初选的「session 内固定，但她写入/纠正后强制刷一次」。
   */
  private memoryEnvBlock(): string {
    const cfg = this.opts.cfg;
    if (cfg.enabled === false || cfg.memory?.recall?.enabled === false) return '';
    let all: Entry[] = [];
    const plan = this.sourceReadPlan('');
    if (!plan.ok) return '';
    const nowMs = Date.now();
    try {
      all = this.memoryEntries();
    } catch {
      return '';
    }
    const c = this.memoryBlockCache;
    const entries = this.memoryRecallEntries({ asOf: nowMs }, plan.chat);
    if (c && c.scope === plan.chat && nowMs < c.expiresAt && c.entries.length === entries.length
      && c.entries.every((entry, i) => entry === entries[i])) return c.block;
    let block = '';
    try {
      if (entries.length > 0) {
        // 2026-10-28：排序从「只看权重」改成「权重 x 新鲜度 x 来源」——
        // 之前 QQA 导入的人物卡（weight 3.0）会把 3 个名额全占满，她自己的新记忆挤不进来。
        const sortedAll = entries
          .filter((e) => nowMs - (Date.parse(e.t) || 0) < 30 * 24 * 3600 * 1000)
          .map((e) => {
            const ageDays = Math.max(0, (nowMs - (Date.parse(e.t) || 0)) / 86400000);
            const fresh = Math.exp(-ageDays / 2);
            const isQqa = String(e.batch || '').startsWith('qqa');
            // QQA 导入的是「人物印象卡」（weight 3.0），不是「今天发生了什么」；
            // 这一块要的是近期事件，所以给旧资料 0.3 的折扣，让它只在她自己没新鲜事时兜底。
            // C 批（2026-11-06）：权重走 ladder.weightOf —— 新条目（wv=2）的晋升倍率
            // 已经不在 weight 字段里了，直接读字段会让刚升档的记忆排不上去。
            const why = 'filterWhy' in e ? String(e.filterWhy ?? '') : '';
            const lowInformation = (e.text.trim().length < 12 || /极短|寒暄|纯问句/.test(why))
              && !/规矩|偏好|习惯|命中铁律/.test(why)
              && !e.pin && normalizeLevel(e.level) !== 'core' && e.region !== 'rule' && !promiseActive(e, nowMs);
            return { e, score: weightOf(e) * fresh * (isQqa ? 0.3 : 1) * (lowInformation ? 0.15 : 1) };
          })
          .sort((a, b) => b.score - a.score);
        // B 批（2026-11-06）：待办约定先占位 —— 最紧要的一件永远排第一，
        // 不然「12:40 的局」会被昨天的闲聊挤掉（memory-weight 的 maxPromises=1 也是这个取舍：
        // 一次只摆最紧急的一条，做完或超时后下一件自动顶上）。
        const picked: Array<{ e: Entry; score: number }> = [];
        const seenId = new Set<string>();
        const active = entries
          .filter((e) => promiseActive(e, nowMs))
          .sort((a, b) => (dueAtOf(a) ?? 0) - (dueAtOf(b) ?? 0));
        if (active.length) {
          picked.push({ e: active[0], score: Number.POSITIVE_INFINITY });
          seenId.add(String(active[0].id));
        }
        // 2026-10-28：先按会话去重（同群连发 3 条对「近期记得的事」没意义），不够 3 条再按分数补。
        const seenChat = new Set();
        for (const x of sortedAll) {
          if (picked.length >= 3) break;
          if (seenId.has(String(x.e.id))) continue;
          const chat = String(x.e.src?.chat || '');
          if (seenChat.has(chat)) continue;
          seenChat.add(chat);
          picked.push(x);
          seenId.add(String(x.e.id));
        }
        for (const x of sortedAll) {
          if (picked.length >= 3) break;
          if (seenId.has(String(x.e.id))) continue;
          picked.push(x);
          seenId.add(String(x.e.id));
        }
        const recent = picked.map((x) => x.e);
        // A 批（2026-11-06）：档位决定她看见多少字（squash.ts）。
        // **不写档位标签**，只让字变短 —— 她要感到「想不起来」，而不是看见「权重 0.31」。
        const stages = recent.map((e) => ladderOf(e, nowMs).stage);
        const lines = recent.map((e, i) => {
          const when = relativeWhen(e.t, nowMs);
          const who = e.src?.speaker ? e.src.speaker + '：' : '';
          // 模糊时间（「上周/前几天」）标出来：别让她把估算的时点当确凿事实
          const tWarn = typeof e.tConf === 'number' && e.tConf < 0.7 ? '（时间不确定）' : '';
          // 待办约定照原样给全文（整句里装着时间点，压短就没了），而且单独标出来。
          const tag = promiseActive(e, nowMs) ? '【待办约定】' : isDerived(e) ? '【派生自述】' : '';
          const body = tag ? String(e.text ?? '').trim() : renderBody(e, stages[i]);
          const dueHint = tag && dueAtOf(e) !== null
            ? `（定在 ${hhmmOf(dueAtOf(e))}）`
            : '';
          return `- ${when}${tWarn} ${who}${tag}${clipAt(body, 60)}${dueHint}（${e.src?.file}:${e.src?.line}） [${e.id}]`;
        });
        if (lines.length) {
          // 全库档位分布：跟 memory-weight 的「清楚 N 张 / 只剩一个词 M 张」同一个用途，
          // 但只报条数、不报权重。她因此知道「还有别的事，只是记不清了」，才会去查。
          const stat = squashStatsOf(entries.map((e) => ladderOf(e, nowMs).stage));
          const vague = stat.fuzzy + stat.trace;
          block = [
            `【近期记得的事（自动召回，最多 3 条${vague > 0 ? `；库里 ${stat.fresh} 条还清楚、${vague} 条只剩个大概` : ''}）】`,
            ...lines,
            '写得越短越模糊，不等于没发生。细节用 xingtuan_memory(query=…) 查。',
          ].join(String.fromCharCode(10));
        }
        // 语气锚（2026-11-07）：交接笔记不收她自己的发言，新 session 里没有「她怎么说话」的样本。
        // 这里补最近 2 句她真说过的话（剥掉标记、每条 35 字）——
        // 只当语气参考，不参与检索；来源是 `<日期>/她自己.md`，周反思在 `反思/` 下不会混进来。
        const voice = pickSelfVoice(entries, { count: 2, maxChars: 35 });
        if (voice.length) {
          const voiceBlock = [
            '【你最近说过的几句话（照这个口气，别复读）】',
            ...voice.map((v) => `- ${shortWhen(v.t)}：${v.text} [${v.id}]`),
          ].join(String.fromCharCode(10));
          block = block ? `${block}${String.fromCharCode(10, 10)}${voiceBlock}` : voiceBlock;
        }
      }
    } catch {
      block = '';
    }
    let expiresAt = Infinity;
    for (const entry of all) for (const value of [entry.validity?.validFrom, entry.validity?.validTo]) {
      const at = isoMillis(value);
      if (at !== null && at > nowMs) expiresAt = Math.min(expiresAt, at);
    }
    expiresAt = Math.min(expiresAt, nowMs + 60_000, nextLocalMidnightMs(nowMs));
    this.memoryBlockCache = { entries, scope: plan.chat, expiresAt, block };
    return block;
  }

  envPromptVars(): Record<string, string> {
    const cfg = this.opts.cfg;
    // 点歌的可用性只判一次：面板灯和提示词必须说同一件事。
    // 2026-10-30 换成 cover-queue 之后判据也换了（队列 + 密钥 + runner 活着），不再看 ffmpeg/令牌。
    const cover = this.coverState();
    const song = cover.state === 'online'
      ? `翻唱点歌可用（xingtuan_song）：对方说「唱两句 X / 点唱 X / 来首 X」，就调它下单，由后台用她自己的音色翻唱，`
        + `成品 2–3 分钟后自动以语音条发出（默认 ${Number(cfg.song?.defaultDurSec ?? 45) === 0 ? '整首' : `${Number(cfg.song?.defaultDurSec ?? 45)} 秒`}，说整首就传 full=true）。`
        + `下单成功后先回一句「在做了」，**不要等成品**，也不要重复调。${cover.status.pending > 0 ? `当前队列排着 ${cover.status.pending} 单。` : ''}`
      : `翻唱点歌（xingtuan_song）现在不可用：${cover.hint}。这时候如实说点不了，别假装点了，也别拿它当理由拒绝别的请求。`;
    // 心情（emotion.ts）：没有情绪记录时返回空串 —— 这条通道的成本是 0，直到她真的动过情绪。
    // 2026-10-30 晚起分两条：**她自己的**（她 pet_say 时说的话 + 表情）和**周围的**（别人的话）。
    // 以前只有一条，内容是所有人的情绪均值，却写着「现在的心情」—— 那不是她的心情。
    const mood = (() => {
      if (cfg.enabled === false || cfg.emotion?.enabled === false || cfg.emotion?.inject === false) return '';
      const plan = this.sourceReadPlan('');
      if (!plan.ok) return '';
      const records = this.activeEmotionRecords(this.scopedEmotions(plan.chat));
      const e = cfg.emotion;
      const opts = { halfLifeHours: Number(e?.halfLifeHours ?? 8), windowHours: Number(e?.windowHours ?? 48), labelCooldownMin: Number(e?.labelCooldownMin ?? 40) };
      const self = moodOf(byOwner(records, 'self'), Date.now(), opts);
      const ambient = moodOf(byOwner(records, 'other'), Date.now(), opts);
      const lines = [
        self.count > 0 ? formatMoodLine(self, { label: '我的心情' }) : '',
        ambient.count > 0 ? formatMoodLine(ambient, { label: '周围的气氛' }) : '',
      ].filter(Boolean);
      return lines.join(String.fromCharCode(10));
    })();
    const songPlan = this.sourceReadPlan('');
    const last = this.lastSong && songPlan.ok && this.lastSong.chat === songPlan.chat
      ? `上一次点唱的是《${this.lastSong.title}》（${new Date(this.lastSong.at).toISOString().slice(5, 16).replace('T', ' ')}）。`
      : '';
    // 铁律（rules.ts）：**常驻**拼在记忆块前面 —— 规矩短、跟话题无关，交给检索必然漏。
    // 内容随文件稳定（同一份 rules.md 每次输出逐字节一致），不会抖动 prompt 前缀缓存。
    const ruleDigest = (cfg.enabled === false || cfg.memory?.rules?.enabled === false) ? '' : formatRulesDigest(this.rules());
    const style = cfg.enabled === false ? '' : this.styleReminder();
    const memBlock = this.memoryEnvBlock();
    const memoryVar = cfg.enabled === false ? '' : fitBlocks([ruleDigest, style, memBlock], MEMORY_LIMITS.resident);
    const plan = this.sourceReadPlan('');
    const residentHash = createHash('sha256').update(`${plan.chat}\0${memoryVar}`).digest('hex');
    if (residentHash !== this.lastResidentHash) {
      this.lastResidentHash = residentHash;
      const trace = new MemoryTrace({ turnId: this.receiptTurn, trigger: 'resident', scope: plan.ok ? plan.chat : '', query: '', budget: MEMORY_LIMITS.resident });
      const view = selectRecallEntries(this.memoryEntries(), { temporal: { asOf: Date.now() },
        scope: { chat: plan.ok ? plan.chat : '', ownerId: String(cfg.memory?.ownerId ?? ''), aliases: loadChatAlias(String(cfg.memory?.dir ?? '')) } });
      for (const excluded of view.excluded) trace.note(excluded.entry, 'eligibility', excluded.reason);
      const selected = view.entries.filter((entry) => memoryVar.includes(`[${entry.id}]`));
      for (const entry of selected) trace.note(entry, 'assembly', 'resident-reference');
      this.finishMemoryTrace(trace, memoryVar, selected, selected.length ? 'returned' : 'empty');
    }
    return { 'xingtuan.song': song, 'xingtuan.mood': mood, 'xingtuan.lastSong': last, 'xingtuan.memory': memoryVar };
  }

  webUi(_language: Language = 'zh'): WorldWebUiDecl {
    const cfg = this.opts.cfg;
    // 翻唱点歌的状态：2026-10-30 起 xingtuan_song 就是「往 cover-queue 下单」，
    // 所以灯报的是「队列 + 密钥 + runner 活没活」，不再是 ffmpeg/令牌。
    const cover = this.coverState();
    const memOn = cfg.enabled !== false && cfg.memory?.enabled !== false;
    let memCount = 0;
    // 待审条数（v0.7.2）：strict 模式下「她什么都不记得」的真正原因就在这里，
    // 灯上不报，人只会以为记忆坏了。默认 auto 时一般是 0，不占地方。
    let memPending = 0;
    try {
      const live = memOn ? this.memoryEntries().filter((e) => !e.invalid) : [];
      memCount = live.length;
      memPending = live.filter((e) => e.state === 'pending').length;
    } catch {
      memCount = 0;
      memPending = 0;
    }
    // 备份状态：只看「今天那份快照在不在」（不在这里跑备份，那是定时器的事）
    const backupDir = String(cfg.memory?.backup?.dir ?? '').trim();
    const backupOn = memOn && cfg.memory?.backup?.enabled !== false && Boolean(backupDir);
    const backupToday = backupOn ? localDay(new Date()) : '';
    const backupHint = !backupOn
      ? ''
      : existsSync(join(backupDir, backupToday))
        ? ` · 已备份 ${backupToday}`
        : ' · 今天还没备份';
    // 容量（capacity.ts）：越线才显示，正常就不占地方
    let capHint = '';
    try {
      const cap = loadCapacityState(String(cfg.memory?.dir ?? ''));
      if (cap && cap.level !== 'ok') capHint = ` · 容量 ${cap.level}（${cap.valid}/${cap.hardLimit}）`;
    } catch {
      capHint = '';
    }
    // 铁律（rules.ts）：有效条数 + 待收候选数
    let ruleCount = 0;
    let pendingCount = 0;
    try {
      ruleCount = memOn ? this.rules().length : 0;
      pendingCount = memOn ? loadPending(this.rulesPendingFile()).length : 0;
    } catch {
      ruleCount = 0;
      pendingCount = 0;
    }
    // 主动回忆自测（v4 §8）：优先显示「换说法 x/y」（2026-11-05 起才是真信号），
    // 老日志没有 paraphrase 字段就退回索引自测，没有就留空。
    let selfHint = '';
    try {
      const last = this.lastSelfRecall
        ?? loadLastSelfRecall(join(String(cfg.memory?.dir ?? ''), 'selfrecall.jsonl'));
      const p = last?.paraphrase;
      if (p && p.checked > 0) selfHint = ` · 换说法 ${p.hit}/${p.checked}`;
      else if (last && last.checked > 0) selfHint = ` · 自测 ${last.hit}/${last.checked}`;
    } catch {
      selfHint = '';
    }
    // 心情（emotion.ts）：算不出来就当平静，绝不因为一条灯把面板打崩。
    // 2026-10-30 晚分两条：她自己的 / 周围的气氛（以前混在一起，显示的其实是别人的情绪均值）。
    let mood: Mood = moodOf([], Date.now());
    let ambientMood: Mood = moodOf([], Date.now());
    let topPerson: { who: string; count: number } | null = null;
    try {
      if (memOn && cfg.emotion?.enabled !== false) {
        mood = this.moodSelfNow();
        ambientMood = this.moodAmbientNow();
        // 按人统计（2026-10-30 晚）：灯上带一句「最起伏的是谁」，不用打开工具也能看见。
        const people = this.personEmotionRows(1, 0, 7);
        if (people[0]) topPerson = { who: people[0].who, count: people[0].count };
      }
    } catch {
      /* 保持平静 */
    }
    return {
      label: '记忆星团',
      lamps: [
        {
          // 名字写全「翻唱点歌」：以前这盏灯叫「B站点歌」，红灯一跳就让人以为点唱坏了
          // （2026-10-28 实际误会过）。现在它真的就是翻唱那条路，名字和数据源终于对上了。
          label: '翻唱点歌',
          state: cover.state,
          hint: cover.hint,
        },
        {
          // 情绪灯（2026-10-30）：显示「她自己的心情 + 周围的气氛 + 今天记到几次」。
          // 以前这盏是「表情包」，判的是索引在不在；后来混算所有人的情绪，写着「心情」其实不是她的。
          label: '心情',
          state: !memOn || cfg.emotion?.enabled === false
            ? 'offline'
            : mood.count > 0 || ambientMood.count > 0
              ? 'online'
              : 'warn',
          hint: !memOn || cfg.emotion?.enabled === false
            ? '情绪记录是关着的'
            : mood.count > 0
              ? `她自己：${mood.tone}${mood.label ? `（${mood.label}）` : ''} · 近两天 ${mood.count} 次 · 今天 ${mood.todayCount} 次`
                + (ambientMood.count > 0 ? ` ｜ 气氛：${ambientMood.tone}（${ambientMood.count} 次）` : '')
                + (topPerson ? ` · 最起伏 ${topPerson.who}` : '')
              : ambientMood.count > 0
                ? `她还没说过带情绪的话 ｜ 气氛：${ambientMood.tone}${ambientMood.label ? `（${ambientMood.label}）` : ''} · 近两天 ${ambientMood.count} 次`
                  + (topPerson ? ` · 最起伏 ${topPerson.who}` : '')
                : '还没有情绪记录（等带情绪词的消息；「烦死了」这种也算）',
        },
        {
          // 记忆是主功能，面板上却没有灯 —— 出问题时只能翻文件。这条显示条数，重启后一眼能对。
          label: '记忆',
          state: !memOn ? 'offline' : memCount > 0 ? 'online' : 'error',
          hint: !memOn
            ? '记忆是关着的'
            : memCount > 0
              ? `${memCount} 条${memPending ? ` · 待审 ${memPending}` : ''} · 今天 +${this.memTodayAdded}${selfHint}${capHint}${backupHint}`
              : `还没有记忆（等新消息，或先跑 init-data）${backupHint}`,
        },
        {
          // 铁律是「不许做的事」，看不见它就没法判断她到底知不知道规矩。
          // 缺文件也算 offline + 原因，绝不假装绿灯。
          label: '铁律',
          state: !memOn || cfg.memory?.rules?.enabled === false
            ? 'offline'
            : ruleCount > 0
              ? 'online'
              : 'warn',
          hint: !memOn || cfg.memory?.rules?.enabled === false
            ? '铁律层关着（或记忆关着）'
            : ruleCount > 0
              ? `${ruleCount} 条常驻 · 候选待收 ${pendingCount} 条`
              : `没有 rules.md（不是故障：没有铁律也能跑；候选 ${pendingCount} 条待收）`,
        },
      ],
      config: xingtuanConfigGroups(),
      promptDocs: [
        {
          key: `worlds.${XINGTUAN_ID}.envPrompt`,
          title: '记忆星团 · 环境提示词',
          description: '介绍点歌功能，显示她现在的心情、需要遵守的规矩和最近记住的事。',
          path: ENV_PROMPT_FILE,
          role: 'envPrompt',
          vars: [
            { name: 'xingtuan.song', description: '说明她是否能点歌、如何点歌以及大约需要等待多久。' },
            { name: 'xingtuan.mood', description: '显示她当前的心情和周围的气氛，没有记录时不会显示内容。' },
            { name: 'xingtuan.lastSong', description: '显示她最近一次点唱的歌，没有点过时为空。' },
            { name: 'xingtuan.memory', description: '提供她需要遵守的规矩、说话方式和近期记住的事，帮助她回答时想起相关内容。' },
          ],
        },
      ],
      panels: [
        {
          id: 'brain',
          title: '记忆星团',
          description: '按重要程度查看记忆，越重要的记忆显示得越突出。不常想起的内容会逐渐淡去，再次提起时又会变清楚。',
          getMethods: ['brain', 'moodDrilldown', 'dedupPreview', 'dedupMerge', 'dedupUndo'],
        },
        {
          // 2026-10-30 晚：Coo 的页签就是「每个 panel 一个 tab」（webui-pages/host.ts 的 tabbed()），
          // 所以把记忆导航单独列出来只能靠多声明一个 panel —— 数据面完全复用 brain 那几个只读方法。
          id: 'nav',
          title: '记忆导航',
          description: '按类别、聊天对象、重要程度和日期查找记忆，也可以搜索和排序。点开记忆可查看详细内容、原话和相关聊天。',
          getMethods: ['nav', 'dedupPreview'],
        },
        {
          // 2026-10-30 晚：青点「情绪」分面发现「全是聊天记录」—— 因为那是记忆条目的情绪价符号，
          // 不是情绪台账。情绪台账（谁/何时/什么词/多重/原句）单独给一个页签。
          id: 'emotion',
          title: '情绪',
          description: '查看她最近的心情和周围气氛，也可以按日期查看是谁在什么时间说了什么、当时是什么感受。',
          getMethods: ['mood', 'moodDrilldown', 'moodReset'],
        },
        {
          // 2026-10-31（v0.7.2）：治理按钮以前藏在单条检视里 —— 待审/已拒绝这些状态
          // 得先知道 id 才找得到。独立页签把「待审队列 + 操作记录 + 导入」放在一处。
          id: 'review',
          title: '记忆审核',
          description: '集中查看等你检查、已拒绝、已修改和已归档的记忆。你可以逐条或批量通过，也可以拒绝、隐藏、修改记忆，查看操作记录和导入旧备份。',
          getMethods: ['queue', 'ops', 'import', 'dedupPreview', 'dedupMerge', 'dedupUndo'],
        },
      ],
      invoke: (panel: string, method: string, args: unknown[]) => this.invoke(panel, method, args),
    };
  }

  /**
   * 面板数据面：把「看」和「标」都放在浏览器里做。
   * 返回 `{ $binary: { mime, base64 } }` 时框架会把它当二进制响应（图片用它）。
   */
  async invoke(panel: string, method: string, args: unknown[]): Promise<unknown> {
    const world = this;
    return dispatchPanelInvoke({
      mood: {
        getMoodCalmSince: () => this.moodCalmSince,
        setMoodCalmSince: (value) => { this.moodCalmSince = value; },
        clearMoodCache: () => { this.moodCache = null; },
        readMoodPanel: () => this.readMoodPanel(),
        readMoodDrilldown: (input) => this.readMoodDrilldown(input),
        emotionsPath: () => this.emotionsPath(),
      },
      nav: {
        getOwnerId: () => String(this.opts.cfg.memory?.ownerId ?? '').trim(),
        getMemoryDir: () => String(this.opts.cfg.memory?.dir ?? ''),
        memoryEntries: () => this.memoryEntries(),
        edgeList: () => this.edgeList(),
        sourceWindow: (arg) => this.sourceWindow(arg),
        archiveSnippet: (entry) => this.archiveSnippet(entry),
        entrySiblings: (entry, entries) => this.entrySiblings(entry, entries),
        entrySupersedeChain: (entry, entries) => this.entrySupersedeChain(entry, entries),
        chainRoot: (entry) => this.chainRoot(entry),
        rollbackTarget: (entry) => this.rollbackTarget(entry),
        governance: () => this.governance(),
      },
      review: {
        getConfig: () => this.opts.cfg,
        entriesFile: () => this.entriesFile(),
        saveAll: (entries) => this.saveAll(entries),
        governance: () => this.governance(),
        memoryEntries: () => this.memoryEntries(),
        clearAliasCache: () => { this.aliasCache = null; },
        unsupersedeEntry: (id, reason) => this.unsupersedeEntry(id, reason),
        reviewEntry: (id, state, reason) => this.reviewEntry(id, state, reason),
        reviewBatch: (ids, state, reason) => this.reviewBatch(ids, state, reason),
        setEntryValidity: (id, options, reason) => this.setEntryValidity(id, options, reason),
        setEntryPin: (id, pinned, reason) => this.setEntryPin(id, pinned, reason),
        correctEntry: (id, text, weight, reason) => this.correctEntry(id, text, weight, reason),
        rollbackEntry: (id, reason) => this.rollbackEntry(id, reason),
        exportMemory: (format, approvedOnly) => this.exportMemory(format, approvedOnly),
        reviewQueue: (options) => this.reviewQueue(options),
        importMemory: (path, options) => this.importMemory(path, options),
        approveAllPending: (reason) => this.approveAllPending(reason),
        importBatches: () => this.importBatches(),
        undoImportBatch: (batch, reason) => this.undoImportBatch(batch, reason),
      },
      brain: {
        getConfig: () => this.opts.cfg,
        get brainCache() { return world.brainCache; },
        get brainRevision() { return world.brainRevision; },
        get memTotal() { return world.memTotal; },
        get memTodayAdded() { return world.memTodayAdded; },
        get lastIngestAdded() { return world.lastIngestAdded; },
        get govRows() { return world.govRows; },
        get govLinked() { return world.govLinked; },
        readRetrieveTail: (limit) => this.readRetrieveTail(limit),
        readActivity: () => this.readActivity(),
        songbookDir: () => this.songbookDir(),
        recallInspect: () => this.recallInspect(),
        recallSimulate: (arg) => this.recallSimulate(arg),
        memoryEntries: () => this.memoryEntries(),
        memoryRecallEntries: () => this.memoryRecallEntries(),
        emotionRecords: (limit) => this.emotionRecords(limit),
        moodSelfNow: () => this.moodSelfNow(),
        moodAmbientNow: () => this.moodAmbientNow(),
        retrieveStats: (entryNodeIds) => this.retrieveStats(entryNodeIds),
      },
    }, panel, method, args);
  }
}

/**
 * 解析 qqbot 世界写进事件正文的那一行。
 * 不同版本 qqbot 的花样（下面都是实测见过的真实格式）：
 *   群聊 A：`【QQ群 名字[group:123] 12:34】昵称(QQ:456)：正文`
 *   群聊 B：`【QQ群 名字（群号 123） 12:34】昵称(QQ:456)：正文`   ← 0.6.28 起是这种
 *   私聊 A：`【QQ私聊 12:34 昵称(QQ:456)】[private:456] 正文`
 *   私聊 B：`【QQ私聊 12:34 [昵称](QQ:456)】：正文`             ← 0.6.28 起是这种
 *   老格式：`#-1234567 [私聊 22:58] [昵称](456): 正文`
 * 认不出就返回 null（表情/戳一戳/成员变动等事件不走这条路）。
 * 说明：以前只认 A 两种，碰到 B 就整条丢弃 → 归档不落盘 → 记忆库永远是空的（2026-10-28 修）。
 */
function parseQqLine(text: string): { chatName: string; chatAddr: string; personName: string; personId: string; body: string } | null {
  const raw = String(text ?? '');
  if (!raw) return null;

  const stripLeadingStamp = (value: string) => value.replace(
    /^\s*(?:\d{1,2}:\d{2}(?::\d{2})?|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-](?:\d{2}(?::?\d{2})?)?)?)/,
    '',
  ).trim();
  const privateName = (value: string) => stripLeadingStamp(value).replace(/[\[\]【】]/g, '').trim();

  const head = /^【QQ(群|群聊|私聊)\s+([^】]*)】\s*([\s\S]*)$/.exec(raw);
  if (head) {
    const kind = head[1];
    const inner = head[2];
    const rest = head[3] ?? '';

    // 会话地址：`[group:123]` / `[private:123]` / `（群号 123）`
    const addrInRest = /\[((?:group|private):\d+)\]/.exec(rest);
    const addrInInner = /\[((?:group|private):\d+)\]/.exec(inner);
    const numInInner = /[（(]\s*群号\s*[:：]?\s*(\d{5,12})\s*[）)]/.exec(inner);
    let chatAddr = addrInRest?.[1] || addrInInner?.[1] || '';
    if (!chatAddr && numInInner) chatAddr = 'group:' + numInInner[1];

    // 群名：地址标记 /（群号 …）之前的那段；私聊固定叫「私聊」
    let chatName = '私聊';
    if (kind !== '私聊') {
      const cut = inner.search(/\[(?:group|private):\d+\]|[（(]\s*群号\s*[:：]?\s*\d{5,12}\s*[）)]/);
      chatName = stripLeadingStamp(cut >= 0 ? inner.slice(0, cut) : inner);
      if (!chatName) chatName = chatAddr || '群聊';
    }

    let personName = '';
    let personId = '';
    let body = rest;

    if (kind === '私聊') {
      // 私聊的「昵称(QQ:456)」在【】里面；可能没有昵称（`[       ](QQ:…)`）
      const q = /\(QQ:(\d+)\)/.exec(inner);
      if (q) {
        personId = q[1];
        personName = privateName(inner.slice(0, q.index));
      } else {
        const parts = raw.split(/\r?\n(?=【QQ)/).map((part) =>
          /^【QQ私聊[^\S\r\n]+([^】\r\n]+)】([^\r\n]*?)\(QQ:(\d+)\)[^\S\r\n]*[：:][^\S\r\n]?([\s\S]*)$/.exec(part));
        const first = parts[0];
        if (!first || parts.some((part) => !part || part[3] !== first[3])) return null;
        personName = privateName(first[2]);
        personId = first[3];
        body = parts.map((part) => part![4]).join('\n');
        return { chatName, chatAddr: 'private:' + personId, personName, personId, body };
      }
      body = rest.replace(/^\s*\[(?:group|private):\d+\]\s*/, '').replace(/^\s*[：:]\s?/, '');
      if (!chatAddr && personId) chatAddr = 'private:' + personId;
    } else {
      // 群聊的「昵称(QQ:456)：正文」在【】后面
      const msg = /^(.*?)\(QQ:(\d+)\)\s*[：:]\s?([\s\S]*)$/.exec(rest);
      if (msg) {
        personName = stripLeadingStamp(msg[1]);
        personId = msg[2];
        body = msg[3] ?? '';
      } else {
        body = rest.replace(/^\s*[：:]\s?/, '');
      }
    }

    if (!String(body).trim() && !personId) return null;
    return { chatName, chatAddr, personName, personId, body };
  }

  // 老格式：`#-1234567 [私聊 22:58] [昵称](456): 正文`
  const legacy = /^(?:#-?\d+\s*)?\[(群聊|私聊|群)\s+\d{1,2}:\d{2}\]\s*\[([^\]]*)\]\((\d{5,12})\)\s*[：:]\s?([\s\S]*)$/.exec(raw);
  if (legacy) {
    const isGroup = legacy[1] !== '私聊';
    return {
      chatName: isGroup ? '群聊' : '私聊',
      chatAddr: isGroup ? '' : 'private:' + legacy[3],
      personName: String(legacy[2] || '').trim(),
      personId: legacy[3],
      body: legacy[4] ?? '',
    };
  }
  return null;
}

/**
 * Coo 窗口里直接打字的对话（`desktop-pet.message`）→ 和 QQ 消息同一套归档结构。
 *
 * 事件长这样：`[10-26 周一 23:07] [typed] 主人:在网上搜索一个大肥鱼的头像…`，
 * `meta.text` 里是干净的正文。这条通道以前完全没接：归档和自动回想都只认 `qq.message`，
 * 结果主人在 Coo 里说的话（限额、群规、称呼优先级）一条都没进记忆星团（2026-10-28 查出来）。
 *
 * 说话人会记成「主人」，会话记成 `私聊（<ownerId>）` —— 和 QQ 私聊同一个会话，
 * 因为对面是同一个人；这样回想时两边的话都能互相想起来。
 */
export function parsePetLine(ev: EventEnvelope, ownerId: string): { chatName: string; chatAddr: string; personName: string; personId: string; body: string } | null {
  const meta = (ev.meta ?? {}) as Record<string, unknown>;
  let body = String(meta.text ?? '').trim();
  if (!body) {
    body = String(ev.text ?? '')
      .replace(/^\[[^\]]*\]\s*/, '') // [10-26 周一 23:07]
      .replace(/^\[[^\]]*\]\s*/, '') // [typed]
      .replace(/^(?:主人|你)\s*[:：]\s*/, '')
      .trim();
  }
  if (!body) return null;
  const id = String(ownerId || '').trim();
  return {
    chatName: '私聊',
    chatAddr: id ? `private:${id}` : '',
    personName: '主人',
    personId: id,
    body,
  };
}

/** 一条事件能不能进归档：QQ 消息、Coo 窗口对话；其它（表情/戳一戳/内部事件）一律 null。 */
export function parseChatEvent(ev: EventEnvelope, ownerId: string): { chatName: string; chatAddr: string; personName: string; personId: string; body: string } | null {
  if (ev.type === 'qq.message') return parseQqLine(String(ev.text ?? ''));
  if (ev.type === 'desktop-pet.message') return parsePetLine(ev, ownerId);
  return null;
}
