import { fileURLToPath } from 'node:url';
import { readFile, writeFile, mkdir, appendFile, readdir, stat } from 'node:fs/promises';
import { existsSync, statSync, appendFileSync, mkdirSync, openSync, closeSync, readSync as fsReadSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { join, dirname, resolve, relative, isAbsolute, win32, sep } from 'node:path';
import type { Language } from 'cortico/core/language.ts';
import type { EventEnvelope, ToolDef, World, WorldHost, WorldWebUiDecl } from 'cortico/core/types.ts';
import { XINGTUAN_ID, xingtuanConfigGroups, type XingTuanConfigSection } from './config.ts';
import { coverStatus, coverLamp, enqueueCover, describeTicket, readQueueKey, queueDirs } from './cover.ts';
import { loadEntries, appendEntries, saveEntries, writeTextAtomic, isActiveEntry, canMergeEntries, normalizeLevel, type Entry, type EntryState } from './memory/store.ts';
import { consolidate } from './memory/consolidate.ts';
import { extractEntries } from './memory/extract.ts';
import { shouldMerge } from './memory/gua.ts';
import { contentKeyOf } from './memory/store.ts';
import { valenceOf } from './memory/sentiment.ts';
import { migrateSpeakerIdentity, migrateEntryValence, migrateNegationValence, migrateGameRegion, migrateSelfQuestions } from './memory/migrate.ts';
import { backupDaily, ensureBackupReadme, localDay } from './memory/backup.ts';
import { indexFor, search, type Hit } from './memory/search.ts';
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
import { loadAliases, recordAliases, cleanAsks, aliasesStamp } from './memory/aliases.ts';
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
import { loadHits, foldHits, recordHits, compactHits } from './memory/hits.ts';
import { expandQuery, describeVariants, type QueryVariant } from './memory/expand.ts';
import { touchMemories } from './memory/touch.ts';
import { recallFidelity, fidelityHintOf, setTauDays } from './memory/decay.ts';
import { ladderOf, weightOf } from './memory/ladder.ts';
import { renderBody, squashStatsOf, gistOf, clipAt } from './memory/squash.ts';
import { promiseActive, dueAtOf, expirePromises, dueSoon, reminderText, isPromise, hhmmOf, type PromiseEntry } from './memory/promise.ts';
import { resolveEntryId, candidatesHint } from './memory/resolve.ts';
import { loadRules, formatRulesDigest, matchRules, formatRuleAlert, type Rule } from './memory/rules.ts';
import { mineRules, appendPending, loadPending } from './memory/rulemine.ts';
import { checkCapacity, recordCapacity, shouldIngest, formatCapacityHint, loadCapacityState } from './memory/capacity.ts';
import { readEdges, appendEdges, coEdgesOf } from './memory/edges.ts';
import { selfRecall, applySelfRecallOutcome, appendSelfRecall, loadLastSelfRecall, type SelfRecallResult } from './memory/selfrecall.ts';
import { ingestJournal } from './memory/journal.ts';
import type { Edge } from './memory/graph.ts';
import { setDecayMode } from './memory/search.ts';
import { REGION_NAME } from './memory/nav.ts';
import { openGovernance, openGovernanceReadOnly, governanceError, auditEntries, writeSqliteSnapshot, type GovStore, type Evidence } from './memory/governance.ts';
import { readImportFile, rowsToEntries, latestExportFile, importSourceName, MAX_IMPORT, type ImportFile } from './memory/porting.ts';
import { scrubText } from './memory/sanitize.ts';
import { byOwner, emotionByPerson } from './memory/emotion.ts';
import { CostGuard, formatCostReport } from './cost.ts';
import { CreditGuard } from './credits.ts';
import { DEFAULT_QUEUE_DIR, DEFAULT_STATE_DIR, findCompanionDir } from './paths.ts';
import { dispatchPanelInvoke } from './panels/index.ts';

export interface ToolsContext {
  cfg: XingTuanConfigSection;
  world: any;
}

function toolReject(reason: string, state: string, next: string): string {
  return `原因：${reason}\n当前：${state}\n下一步：${next}。`;
}

const READ_BUDGET_REJECT = toolReject('预算不足', '本次未读取', '下一轮继续或交接后再查');
export function buildTools(ctx: ToolsContext): ToolDef[] {
    const world: any = ctx.world;
    const cfg = ctx.cfg;
    const list: ToolDef[] = [];

    if (cfg.enabled !== false && cfg.song?.enabled !== false) {
      list.push({
        name: 'xingtuan_song',
        description: [
          '点唱：让她**用自己的音色翻唱**一首歌，成品以真正的语音条发出来（约 2–3 分钟，后台做）。',
          '**这条大部分时候不该调**：主人说「唱一句/两句/一段/一首 X」「唱一首完整的 X」「整首 X」「点唱 X」「来首 X」「来一段 X」时，桥接层已经把单下进队列了，你只回一句「在做了」就行。**再调一次 = 多下一单 = 他会收到两条一模一样的语音**（2026-11-01《白鸟过河滩》就是这么双了的）。',
          '真该用的只有三种：① 说法没被桥接接走（比如「我想听 X」「放一下 X」）；② 主人明说重做/再唱一版（force=true）；③ 主人亲口让你把这首发给谁（to 写 private:<QQ号>）。**群里别人点歌一律不接、也不主动往群里发**；to 里填 group: 只在主人明确说「发到某个群」时用。',
          '内部是往本机翻唱队列下单，不是下载原曲 —— 所以**发出来的是她在唱**。',
          '同一个歌名已在歌单里会直接命中发成品；想强制重做传 force=true。',
          'to 可省略：默认发回当前会话；要指定就写 `group:<群号>` / `private:<QQ号>`（从消息事件原样取，别自己造）。',
          '点唱失败时如实转述原因与下单状态。',
        ].join(' '),
        tags: ['qq', 'music'],
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '歌名，可带歌手，例如「晴天 周杰伦」' },
            dur: { type: 'number', description: '唱多少秒（默认 45）；0 = 整首' },
            full: { type: 'boolean', description: 'true = 整首，不切副歌' },
            acapella: { type: 'boolean', description: 'true = 只要干声（纯人声）' },
            force: { type: 'boolean', description: 'true = 不认歌单命中，强制重做' },
            to: { type: 'string', description: '会话地址：group:<群号> / private:<QQ号>，可省略' },
          },
          required: ['name'],
        },
        handler: async (args) => {
          const name = String(args.name ?? args.keyword ?? '').trim();
          if (!name) return toolReject('没给歌名', '没有下单', '给 name 填歌名再试');
          const to = String(args.to ?? '').trim();
          const sendTo = String(cfg.song?.sendTo ?? 'same').trim();
          const plan = world.sourceReadPlan('');
          if (!plan.ok) return toolReject('无法确认当前会话', '没有下单', '回到点歌曲的会话再试');
          const ownerId = String(cfg.memory?.ownerId ?? '').trim();
          if (to && !/^(?:group|private):\d+$/.test(to)) return toolReject('to 格式无效', '没有下单', '用消息事件里的 group:<群号> 或 private:<QQ号>，或省略 to');
          const address = to || (sendTo === 'private' ? (ownerId ? `private:${ownerId}` : '') : plan.chat);
          if (!/^(?:group|private):\d+$/.test(address)) return toolReject('无法确认发送目标', '没有下单', '检查点歌的发送配置与主人 QQ');
          if (address !== plan.chat && !world.ownerToolPlan().ok) return toolReject('跨会话点歌需要可确认的主人私聊指令', '没有下单', '让主人在私聊明确指定目标后再试');
          const target = address.startsWith('group:') ? { group: address.slice(6) } : { qq: address.slice(8) };

          const maxDur = Math.max(0, Number(cfg.song?.maxDurSec ?? 300));
          const requestedDur = Number(args.dur ?? cfg.song?.defaultDurSec ?? 45);
          if (!Number.isFinite(requestedDur) || requestedDur < 0) return toolReject('dur 必须是非负秒数', '没有下单', '传合适的秒数，整首传 0');
          const wantFull = args.full === true || requestedDur === 0;
          let dur = wantFull ? 0 : requestedDur;
          if (maxDur > 0 && dur > maxDur) dur = maxDur;

          const ticket = {
            sing: name,
            ...(dur > 0 ? { dur } : {}),
            ...(wantFull ? { full: true } : {}),
            acapella: args.acapella === true,
            force: args.force === true,
            auto: true,
            ...target,
          };
          const r = enqueueCover(ticket as Parameters<typeof enqueueCover>[0], {
            queueDir: String(cfg.song?.queueDir ?? '').trim(),
          });
          if (!r.ok) return toolReject(`点唱失败（${r.error}）`, '没有下单', '告知点歌人，检查翻唱队列后再试');
          if (r.duplicate) return toolReject(`队列里已存在《${name}》的订单`, '没有重复下单，成品会自动发送', '回复「在做了」，等候成品');
          world.lastSong = { title: name, bvid: '', at: Date.now(), chat: plan.chat };
          const ahead = r.ahead > 0 ? `前面还有 ${r.ahead} 单` : '队列是空的';
          return [
            `已下单：${describeTicket(ticket as Parameters<typeof describeTicket>[0])}。`,
            `（${ahead}；成品大概 2–3 分钟后自动以语音条发出，不用再调工具。）`,
            '现在先回一句「在做了」，别等成品。',
          ].join('');
        },
      });
    }

    // 情绪（emotion.ts）：以前这块是「按情绪挑表情包」，现在改成「回头看她/主人的情绪」。
    // 光记录不查等于白记 —— 她真被问「我上次为什么不高兴」时，能翻到带出处的原句。
    if (cfg.enabled !== false && cfg.emotion?.enabled !== false && cfg.memory?.enabled !== false) {
      list.push({
        name: 'xingtuan_emotion',
        description: [
          '情绪记录：翻她和主人最近的情绪（开心/烦/累/委屈…），每条带 时间 + 情绪词 + 原句 + 文件:行号。',
          '什么时候用：被问「你记得我什么时候不开心吗」「我上次为什么烦」「你最近心情怎么样」这类问题。',
          '不带参数 = 最近 3 天的情绪 + 现在的心情；给 word 就按情绪词过滤（烦/开心/累…）。',
          'by=person = 按人统计（谁的情绪最重、最常出现什么情绪），用于「谁最容易让我情绪起伏」这类问题。',
          '查不到就说「这段时间没记到」，别编。情绪是词典判的，只认明确的情绪词。',
        ].join(' '),
        tags: ['memory', 'read'],
        parameters: {
          type: 'object',
          properties: {
            word: { type: 'string', description: '按情绪词过滤，如 烦 / 开心 / 累 / 委屈；省略 = 全部' },
            by: { type: 'string', enum: ['record', 'person'], description: 'record（默认）= 逐条情绪；person = 按人统计' },
            days: { type: 'number', description: '看最近几天（默认 3，最多 30）' },
            count: { type: 'number', description: '最多列几条（默认 6，最多 20）' },
          },
          required: [],
        },
        handler: async (args) => {
          const plan = world.sourceReadPlan('');
          if (!plan.ok) return toolReject('无法确认当前可读会话', '未读取情绪记录', '回到目标会话后重试');
          const days = Math.max(1, Math.min(30, Number(args.days ?? 3) || 3));
          const n = Math.max(1, Math.min(20, Number(args.count ?? 6) || 6));
          const word = String(args.word ?? '').trim();
          const since = Date.now() - days * 86400000;
          const scoped = world.scopedEmotions(plan.chat);
          const all = scoped.filter((r) => (Date.parse(r.t) || 0) >= since);
          const mood = world.scopedMood(plan.chat);
          // 按人统计（2026-10-30 晚）：台账里有 speakerId，能回答「谁最容易让关系起伏」。
          // 排序按 swing（Σ|valence|×强度）而不是条数 —— 分量比话多更接近「起伏」。
          if (String(args.by ?? '') === 'person') {
            const people = emotionByPerson(byOwner(all, 'other'), { ownerId: String(cfg.memory?.ownerId ?? '').trim(), sinceMs: since, limit: n });
            const head = `现在的心情：${mood.tone}${mood.label ? `（${mood.label}）` : ''}；近 ${days} 天记到 ${all.length} 条情绪。`;
            if (!people.length) return toolReject('这段时间没有能按人归属的情绪记录', head.trimEnd().replace(/。$/, ''), '改用 by=record 看逐条记录，或增大 days');
            const lines = people.map((p, i) => {
              const dir = p.avg > 0.15 ? '偏正面' : p.avg < -0.15 ? '偏负面' : '有起有落';
              const top = p.topLabel ? ` · 最常「${p.topLabel}」` : '';
              return `- ${i + 1}. ${p.who}：${p.count} 条（正 ${p.pos} / 负 ${p.neg}）· 平均 ${p.avg > 0 ? '+' : ''}${p.avg}（${dir}）${top}`;
            });
            return [head, ...lines, '这是关键词法统计出来的分量，不是评价；引用时说「记到几条」，别说成「她就是这样」。'].join(String.fromCharCode(10));
          }
          const rows = (word ? all.filter((r) => String(r.label || '').includes(word) || String(r.text).includes(word)) : all)
            .slice(-n)
            .reverse();
          const head = `现在的心情：${mood.tone}${mood.label ? `（${mood.label}）` : ''}`
            + `；近 ${days} 天记到 ${all.length} 条${word ? `，其中带「${word}」的 ${rows.length} 条` : ''}。`;
          if (!rows.length) return toolReject(`这段时间没有记到${word ? `和「${word}」有关的` : ''}情绪`, head.replace(/。$/, ''), '增大 days，或更换或省略 word');
          const lines = rows.map((r) => {
            const when = (r.t || '').replace('T', ' ').slice(5, 16);
            const who = r.speaker ? `${r.speaker}：` : '';
            const where = r.src?.file ? `（${r.src.file}:${r.src.line}）` : '';
            return `- ${when} ${r.label}${r.valence > 0 ? '↑' : '↓'} ${who}${r.text}${where}`;
          });
          return [head, ...lines, '引用时按原句说，别改写情绪。'].join(String.fromCharCode(10));
        },
      });
    }

    // 花费查询（2026-10-31 主人要的「让她能看见自己每天花了多少」）。
    // 以前只有跨档提醒：问「你今天花了多少」她只能说不记得，而且新模型名没价目时守门一整天都是 ¥0，
    // 连提醒都不会响。这里给一条主动查询的路，数字与守门同一个口径（cost.ts）。
    if (cfg.enabled !== false) {
      list.push({
        name: 'xingtuan_cost',
        description: [
          '花费账本：查今天花了多少人民币、每天上限多少、还剩多少；也能看最近几天每天各多少。',
          '什么时候用：被问「你今天花了多少」「还剩多少额度」「今天超没超」，或她自己想省着花时。',
          '金额按本机 usage.jsonl + 官方价目估算，不是扣款账单；被问就照返回的实数说，别自己加减。',
          '返回「读不到」就如实说查不到，别编一个数。',
        ].join(' '),
        tags: ['cost', 'read'],
        parameters: {
          type: 'object',
          properties: {
            days: { type: 'number', description: '看最近几天（默认 1 = 只看今天，最多 7）' },
          },
          required: [],
        },
        handler: async (args) => {
          const guard = world.costGuard;
          if (!guard) return toolReject('读不到花费账本（usage.jsonl 没找到）', '花费未知', '确认本机账本路径和文件后再查');
          const days = Math.max(1, Math.min(7, Math.floor(Number(args.days ?? 1)) || 1));
          const t = guard.peek();
          const rows = guard.recentDays(days);
          if (!rows.some((row) => row.calls)) return toolReject('所查日期没有调用记录', `账本内近 ${days} 天记为 ¥0.00，每天上限 ¥${t.budget.toFixed(2)}`, '等账本有新记录后重查');
          return formatCostReport({
            days: rows,
            budget: t.budget,
            step: t.step,
            over: t.over,
          });
        },
      });
    }

    // 口吻体检（xingtuan_check）已于 2026-10-30 整块删除：它每调一次都是一整轮上下文重发，
    // 是这套工具里最贵的功能，而「ai味」其实靠提示词和语料就能压住。

    if (cfg.enabled !== false && cfg.memory?.recall?.enabled !== false) {
      list.push({
        name: 'xingtuan_memory',
        description: [
          '记忆检索：从她的长期记忆（entries.jsonl，带出处）里找和 query 相关的几条事实。',
          '什么时候用：被问到「上次/之前/什么时候/谁说过/那个事」这类往事，或需要确认某个事实时。',
          'search 结果带时间、说话人与文件:行号；recent 列原始材料摘要，可按 id 续读。',
          '**查不到只能说「这次没检索到」，不能说「没发生过」**。检索支持词面与语义匹配；可换词再查，或用 mode=recent、days=3 浏览。',
          '易变事实可选 asOf=ISO 时间查询当时有效的版本，knownAt=ISO 时间查询系统当时已记录的信息；这只是筛选已标注条目，不会替未标注记忆推断历史。',
          '长正文可固定 id 并传 offset=0 开始分片读取，按返回的字符偏移续读；正文可能经过加工，核对原话仍用 xingtuan_evidence。',
        ].join(' '),
        tags: ['memory', 'read'],
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '要查的事，用自然语言，例如「上次说的存档」' },
            id: { type: 'string', description: '可选：按检索返回的 id 分片读取完整记忆正文（不是存档原话）' },
            offset: { type: 'integer', minimum: 0, description: '可选 UTF-16 字符偏移，从 0 开始；续读请固定 id 并使用返回的 offset，轮预算不足时下一轮继续' },
            mode: { type: 'string', enum: ['search', 'months', 'recent'], description: '默认 search；months 查当前会话的月份路标；recent 按时间浏览可读原始材料，无需 query' },
            month: { type: 'string', description: 'months 时可选 YYYY-MM' },
            before: { type: 'string', description: 'months 时可选，只列早于 YYYY-MM 的月份' },
            days: { type: 'integer', default: 2, minimum: 1, maximum: 14, description: 'recent 时查近几天（含今天，按本地日历日）；指定 date 时忽略' },
            date: { type: 'string', description: 'recent 时查指定本地日期：YYYY-MM-DD、today 或 yesterday；优先于 days' },
            source: { type: 'string', description: 'recent 时在可读结果中按来源、说话人、会话或标签关键词收窄' },
            asOf: { type: 'string', description: '可选 ISO 时间：只查事实在该时刻有效的版本' },
            knownAt: { type: 'string', description: '可选 ISO 时间：只查系统在该时刻已经记录的事实' },
          },
          required: [],
        },
        handler: async (args) => {
          if (args.mode === 'recent') return world.recentMemory(args);
          if (world.deliveryBudget.availableRead() < 80) {
            const trace = new MemoryTrace({ turnId: world.receiptTurn, trigger: 'tool', scope: '', query: String(args.query ?? ''), budget: world.deliveryBudget.availableRead() });
            const output = world.deliverRead(READ_BUDGET_REJECT);
            trace.receipt.reasonCounts['request:read-budget'] = 1;
            world.finishMemoryTrace(trace, output, [], 'blocked'); return output;
          }
          const temporal = temporalQueryOf(args.asOf, args.knownAt);
          if (temporal.error) return world.deliverRead(toolReject(temporal.error, '未读取记忆', '给 asOf / knownAt 传有效 ISO 时间，或省略后重查'));
          if (args.mode === 'months') {
            const plan = world.sourceReadPlan('');
            if (!plan.ok) return world.deliverRead(toolReject('当前可读会话无法确定', '未读取月份路标', '回到目标会话后重试'));
            const aliases = loadChatAlias(String(cfg.memory?.dir ?? ''));
            const scoped = filterTemporal(recallableEntries(world.memoryEntries()), temporal.query)
              .filter((e) => entryReadable(e, plan.chat, String(cfg.memory?.ownerId ?? ''), aliases));
            const block = renderRoadmap(scoped, { month: String(args.month ?? ''), before: String(args.before ?? ''), maxChars: Math.min(520, world.deliveryBudget.availableRead()) });
            if (block.startsWith('月份格式')) return world.deliverRead(toolReject('月份格式请用 YYYY-MM', '未读取月份路标', '改正 month / before 或省略后重查'));
            if (block.includes('没有对应月份的原始材料')) return world.deliverRead(toolReject('没有对应月份的原始材料', '当前会话的月份路标无匹配', '省略 month / before 查其他月份'));
            return world.deliverRead(block);
          }
          const q = String(args.query ?? '').trim();
          if (args.id !== undefined || args.offset !== undefined) return world.readMemory(String(args.id ?? '').trim(), q, args.offset ?? 0, temporal.query);
          if (!q) return world.deliverRead(toolReject('没给 query', '未检索记忆', '补 query，或用 mode=recent 浏览'));
          const r = await world.recall(q, temporal.query);
          if (!r.block) {
            const output = world.deliverRead(r.rejection ?? (r.count
              ? toolReject('预算不足，候选无法展开', '已匹配但未交付正文', '下一轮重试，或用 mode=recent 浏览')
              : toolReject('这次没检索到相关记忆', '词面与语义检索限本会话可读记忆，未命中不代表那件事没发生过', "试 mode='recent', days=3 或换词再查")));
            if (r.trace) world.finishMemoryTrace(r.trace, output, r.selected ?? [], r.rejection || r.count ? 'blocked' : 'empty', []);
            return output;
          }
          const output = world.deliverRead(r.block);
          const delivered = (r.selected ?? []).filter((hit) => {
            const rendered = r.rendered?.get(hit.id);
            return rendered ? output.includes(rendered) : output.includes(`[${hit.id}]`);
          });
          for (const hit of r.selected ?? []) if (!delivered.some((entry) => entry.id === hit.id)) r.trace?.note(hit, 'delivery', 'truncated');
          world.noteHits(delivered);
          if (r.trace) world.finishMemoryTrace(r.trace, output, r.selected ?? [], delivered.length ? 'returned' : r.selected?.length ? 'blocked' : 'empty', delivered);
          return output;
        },
      });
    }

    // 出处核对（v0.7.0）：记忆的「原话」要能翻出来 —— 没有原话，记忆就只是她自己的转述。
    if (cfg.enabled !== false && cfg.memory?.evidence?.enabled !== false && cfg.memory?.recall?.enabled !== false) {
      list.push({
        name: 'xingtuan_evidence',
        description: [
          '主动查证：按明确引用读取一条记忆的存档原话，默认只读该条，不扩展前后消息。',
          '什么时候用：要引用原话、对方问「我原话怎么说的」「这话真是我说的吗」，或你自己拿不准有没有记岔。',
          'id 可用检索结果里的条目 id；只给 query 会返回一个待核对候选，不代表已经证明相关。当前会话无法确定或混有多个会话时停止读取。',
          '返回「没有存档原文」时，只能确认有这条记忆，**不能编原话** —— 如实说原话查不到了。',
          '长原话按 UTF-16 字符 offset 分片，续读固定 id；每片包含下一偏移，轮预算不足时下一轮继续，上下文额度用尽后交接再续读。',
        ].join(' '),
        tags: ['memory', 'read'],
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '记忆条目 id（形如 e_…），可省略' },
            offset: { type: 'integer', minimum: 0, description: '存档原话的 UTF-16 字符偏移，默认 0；使用上片返回的 offset 续读' },
            query: { type: 'string', description: '要核对的事，用自然语言；没给 id 时用它先检索' },
            asOf: { type: 'string', description: '可选 ISO 时间；query 候选继承同轮检索时点，指定 id 时只作历史原文核对' },
            knownAt: { type: 'string', description: '可选 ISO 时间，限制 query 候选的系统知悉时点' },
          },
          required: [],
        },
        handler: async (args) => {
          const id = String(args.id ?? '').trim();
          const q = String(args.query ?? '').trim();
          const deliver = (text: string) => world.deliverRead(text, true);
          if (world.deliveryBudget.availableRead(true) < 80) return deliver(READ_BUDGET_REJECT);
          if (!id && !q) return deliver(toolReject('缺少 id 或 query', '未读取原文', '传返回的记忆 id，或用完整问题查候选'));
          const plan = world.sourceReadPlan(q);
          if (!plan.ok) return deliver(plan.reason === 'unresolved-reference'
            ? toolReject('这句话的指代还不明确', '没有读取原文', '补充人物或事情名称再查')
            : toolReject('当前可读会话无法确定', '没有读取原文', '回到要查证的会话再试'));
          const aliases = loadChatAlias(String(cfg.memory?.dir ?? ''));
          const time = temporalQueryOf(args.asOf, args.knownAt);
          if (time.error) return deliver(toolReject(time.error, '未读取原文', '给 asOf / knownAt 传有效 ISO 时间，或省略后重查'));
          const temporal = world.temporalFor(plan.chat, time.query);
          const allowed = (id ? world.memoryEntries().filter(isActiveEntry) : world.memoryRecallEntries(temporal, plan.chat))
            .filter((e) => entryReadable(e, plan.chat, String(cfg.memory?.ownerId ?? ''), aliases));
          let entry: Entry | undefined;
          if (id) {
            entry = allowed.find((x) => String(x.id) === id);
            if (!entry) return deliver(toolReject('这条记忆不在当前可读的有效范围内', '没有返回原文', '先用 xingtuan_memory 找到当前会话可读的 id'));
          } else {
            // 查证读取不记 hits、不建立共现边、不调用模型，也不把候选直接称为证据。
            const top = recallReranked(allowed, q, { covMin: Number(cfg.memory?.recall?.toolCovMin ?? 0.18), cap: 1, stripEcho: false }).hits[0];
            if (!top) return deliver(toolReject('这次没检索到相关记忆', '没有可核对的原文', '换词查询，或用目录找到 id 后再查证'));
            entry = allowed.find((x) => String(x.id) === String(top.id));
            if (!entry) return deliver(toolReject(`主库已找不到候选 ${String(top.id)}`, '没有返回原文', '重新检索取得有效 id 后再查证'));
          }
          return deliver(world.evidenceBlock(entry, plan.chat, !id, args.offset ?? 0));
        },
      });

      // 记忆体检（v0.7.0）：重复与「没有出处」。只读，不删不改 —— 要不要合并是她/你的事。
      list.push({
        name: 'xingtuan_audit',
        description: [
          '记忆体检：查完全相同的重复、只差标点/空白的近似重复、以及没有出处的条目。',
          '什么时候用：她发现自己反复记同一件事、或你问「有没有记重复」「这条是怎么来的」。',
          '只读：不删、不改、不合并。给出 id 之后由人或面板决定怎么处理。',
        ].join(' '),
        tags: ['memory', 'read'],
        parameters: {
          type: 'object',
          properties: {
            limit: { type: 'number', description: '每类最多列几组（默认 8，最多 20）' },
          },
          required: [],
        },
        handler: async (args) => {
          const plan = world.sourceReadPlan('');
          if (!plan.ok) return toolReject('无法确认当前可读会话', '没有读取记忆体检', '回到目标会话后重试');
          const limit = Math.max(1, Math.min(20, Number(args.limit ?? 8) || 8));
          const rep = auditEntries(world.memoryRecallEntries({ asOf: Date.now() }, plan.chat), { maxGroups: limit, maxNoSource: limit });
          const rows: string[] = [`共 ${rep.total} 条有效记忆，完全重复 ${rep.exact.length} 组、近似 ${rep.near.length} 组、没出处 ${rep.noSource.length} 条。`];
          if (rep.exact.length) {
            rows.push('完全重复：');
            for (const g of rep.exact) rows.push(`- 「${g.text.slice(0, 40)}」×${g.ids.length}（${g.ids.slice(0, 4).join(' / ')}）`);
          }
          if (rep.near.length) {
            rows.push('近似重复（只差标点/空白）：');
            for (const g of rep.near) rows.push(`- 「${g.text.slice(0, 40)}」×${g.ids.length}（${g.ids.slice(0, 4).join(' / ')}）`);
          }
          if (rep.noSource.length) {
            rows.push('没有出处：');
            for (const n of rep.noSource) rows.push(`- ${n.id}「${n.text.slice(0, 30)}」`);
          }
          if (!rep.exact.length && !rep.near.length && !rep.noSource.length) return toolReject('没查出重复，也没有缺出处的条目', rows[0].replace(/。$/, ''), '若要核查具体记忆，在「记忆导航」按 id 查看');
          rows.push('这是本地统计，不改任何东西；要处理就去「记忆导航」按 id 找。');
          return rows.join('\n');
        },
      });

      // 周反思落库（2026-11-02）：写一条「她自己的」记忆。
      // 为什么必须有这个工具：世界没有模型通道，反思只能由她自己写；而写进来的东西
      // 要能进记忆库（而不是随口一说），所以给一条窄通道：只写 self 区、只写一条、不删不改。
      list.push({
        name: 'xingtuan_reflect',
        description: [
          '写一条周反思（她自己的记忆）。什么时候用：被「周反思」叫醒时，或者你真的想留下点什么的时候。',
          '只写一条、只写你自己的话（你哪里变了/想明白了什么/答应过什么），别复述别人说了什么，80 字以内。',
          '写进去的条目在「记忆导航 → 类型 → 自我」和「她自己 → 周反思」里都能翻到，带出处。',
          '不想写就别调这个工具 —— 这一周空着比编一条强。',
        ].join(' '),
        tags: ['memory', 'write'],
        parameters: {
          type: 'object',
          properties: {
            text: { type: 'string', description: '反思正文（自己的话，80 字以内）' },
            sourceIds: { type: 'array', items: { type: 'string' }, maxItems: 8, description: '本次明确参考的原始材料 id；不得引用旧反思或日记。不带时标为未关联材料的自述' },
            ask: {
              type: 'string',
              description: '建议每次都带：1~3 个「以后你可能会怎么问这件事」的说法，用逗号隔开（每个 2~30 字）。'
                + '记下之后，她换个说法问也能直接翻到这条 —— 这是最硬的召回通道。',
            },
          },
          required: ['text'],
        },
        handler: async (args) => {
          const text = scrubText(String(args.text ?? '').trim()).slice(0, 400);
          if (!text) return toolReject('反思是空的', '没写入', '填写 text，或跳过本次反思');
          const dir = String(world.opts.cfg.memory?.dir ?? '').trim();
          if (!dir) return toolReject('记忆目录没配', '没写入', '配置 memory.dir 后再试');
          const ids = Array.isArray(args.sourceIds) ? [...new Set(args.sourceIds.map(String))] : [];
          if ((args.sourceIds !== undefined && !Array.isArray(args.sourceIds)) || ids.length > 8) return toolReject('sourceIds 格式或条数无效', '没写入', '传最多 8 个本次原始材料 id 的数组');
          const primary = primaryMaterials(world.memoryEntries());
          const pickedSources: Entry[] = [];
          for (const id of ids) {
            const offered = world.reflectionMaterials.find((e) => e.id === id);
            const current = primary.find((e) => e.id === id);
            if (!offered || !current || offered.text !== current.text || (offered.rev ?? 1) !== (current.rev ?? 1)) return toolReject('材料未提供、已变更或属于派生叙述', '没写入', '重新取材，使用本次提供的原始材料 id');
            pickedSources.push(current);
          }
          // 同一句话别写两遍（先查再落盘，否则 md 里也会多一行）
          const dup = world.memoryEntries().find((e) => String(e.text ?? '') === text
            && (e.tags || []).some((t) => String(t) === '周反思'));
          if (dup) return toolReject('这条已经写过了', `没重复记，已有条目 ${dup.id}`, '保留已有条目或改写新的反思');
          const nowIso = new Date().toISOString();
          const day = nowIso.slice(0, 10);
          const hms = nowIso.slice(11, 19);
          const selfName = String(world.opts.cfg.memory?.selfName ?? '青').trim() || '青';
          const relFile = `反思/${day}.md`;
          const full = join(dir, '反思', `${day}.md`);
          let line = 1;
          try {
            await mkdir(join(dir, '反思'), { recursive: true });
            if (existsSync(full)) {
              const old = await readFile(full, 'utf8');
              line = old.split(String.fromCharCode(10)).filter((l) => l.trim()).length + 1;
            }
            await appendFile(full, `- ${hms} **${selfName}**：${text.replace(/\s+/g, ' ')}${String.fromCharCode(10)}`, 'utf8');
          } catch (err) {
            return toolReject(`反思归档失败（${(err as Error).message}）`, '未写入记忆库', '检查记忆目录的写入权限后再试');
          }
          const dayCompact = day.replace(/\D/g, '');
          const entry: Entry = {
            id: `self_refl_${dayCompact}_${contentKeyOf(`${day}T${hms}`, text).slice(0, 6)}`,
            text,
            t: `${day}T${hms}`,
            region: 'self',
            level: 'important',
            weight: 3,
            valence: valenceOf(text),
            hits: 0,
            lastHitAt: '',
            invalid: false,
            vec: [],
            tConf: 1,
            tags: ['周反思', '自我', '她说的', '她自己'],
            derivation: derivationFor('reflection', pickedSources, nowIso),
            src: { file: relFile, line, speaker: selfName, chat: '她自己' },
          } as Entry;
          const ownerId = String(world.opts.cfg.memory?.ownerId ?? '').trim();
          if (ownerId) entry.ownerId = ownerId;
          const res = world.writeMemoryEntries([entry], { ownerId, batch: `reflect-${day}` });
          world.memoryCache = null;
          world.memoryBlockCache = null;
          if (res.added > 0) world.host?.log.info(`周反思：她写了一条（${entry.id}）`);
          if (res.added > 0) world.reflectionMaterials = [];
          // 别名钩子：她写的时候顺带记「以后会怎么问」，下次换个说法也能直接翻到
          let askNote = '';
          const asks = cleanAsks(args.ask);
          if (res.added > 0 && asks.length) {
            const rec = recordAliases(dir, entry.id, asks, '她');
            if (rec.saved.length) {
              world.aliasCache = null;
              askNote = `；记了 ${rec.saved.length} 个说法：${rec.saved.join(' / ')}`;
            }
          } else if (res.added > 0) {
            // 没带 ask 就提醒一次（下次她还在上下文里，能补上）
            askNote = '。下次带个 ask（1~3 个「以后会怎么问」的说法），换个说法也能翻到这条';
          }
          return res.added > 0
            ? `已写进记忆：${entry.id}（${text.length} 字${askNote}）`
            : toolReject('没有新增反思条目', '已写归档，记忆库未新增', '按正文查询已有反思，找不到时检查入库状态');
        },
      });
    }

    // 治理（v0.7.1）：通过 / 拒绝 / 归档 / 纠正 / 回滚 / 导出。
    // 一个工具装六个动作，而不是六个工具 —— 每个工具都常驻上下文，这里省下的是每轮的钱。
    if (cfg.enabled !== false && cfg.memory?.review?.enabled !== false) {
      list.push({
        name: 'xingtuan_review',
        description: [
          '记忆治理：改一条记忆的状态 / 纠正正文 / 回滚 / 导出。**不删行**，旧版都留着可追溯。',
          'action=approve|reject|archive：把 id 改成 生效 / 拒绝 / 归档（都不参与检索的只有后两个）。',
          'action=correct：给新正文（text），生成新版、旧版标 superseded；这是「她记错了」的标准修法。',
          'action=validity：给明确的事实有效期（validFrom / validTo）和可选 factKey / supersedes；旧标注快照会保留，普通查询不自动猜有效期。',
          'action=rollback：恢复成上一版正文（没被纠正过就没有历史，会如实说）。',
          'action=export：导出成 sqlite 或 md 文件，返回路径。',
          'action=import：把导出的 sqlite / md 读回来（换机器/恢复），条目全部进「待审」、不参与检索，要人点通过；'
            + '不给 path 就吃 exports 里最新的那份；先加 preview=true 可以只看条数、不写库。',
          '没有 id 时先别猜 —— 用 xingtuan_memory 或 xingtuan_audit 找到 id 再来。',
        ].join(' '),
        tags: ['memory', 'write'],
        parameters: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['approve', 'reject', 'archive', 'correct', 'rollback', 'validity', 'export', 'import', 'alias', 'promise', 'preview'], description: '要做什么' },
            id: { type: 'string', description: '记忆条目 id（export / import 不需要）' },
            text: { type: 'string', description: 'correct 时的新正文' },
            weight: { type: 'number', description: 'correct 时可顺带改权重（1–12），省略则沿用' },
            reason: { type: 'string', description: '为什么改（写进审计）' },
            validFrom: { type: 'string', description: 'validity 时，事实开始成立的 ISO 时间（含）；留空可清除' },
            validTo: { type: 'string', description: 'validity 时，事实停止成立的 ISO 时间（不含）；留空表示当前仍有效' },
            factKey: { type: 'string', description: 'validity 时，可选的稳定事实键，用于标记同一事实的多个版本' },
            supersedes: { type: 'string', description: 'validity 时，可选的旧条目 id；仅作明确链接，不自动替换旧事实' },
            format: { type: 'string', enum: ['sqlite', 'md'], description: 'export 的格式，默认 sqlite' },
            approvedOnly: { type: 'boolean', description: 'export 时是否只导生效中的（默认 true）' },
            path: { type: 'string', description: 'import 时读哪个文件（.sqlite / .md）；省略 = exports 里最新的' },
            preview: { type: 'boolean', description: 'import 时只报条数、不写库（默认 false）' },
            ask: {
              type: 'string',
              description: 'alias 时要记的说法：1~3 个「以后会怎么问这件事」，用逗号隔开（每个 2~30 字）',
            },
            due: {
              type: 'string',
              description: 'promise 时给：这件事定在什么时候（ISO，例 2026-11-07T12:40:00+08:00）。给了就把它变成待办约定。',
            },
            done: { type: 'boolean', description: 'promise 时给：这件事已经做完了（不是取消）。' },
            cancelled: { type: 'boolean', description: 'promise 时给：这件事取消了/不去了 —— 跟「没去成」不是一回事。' },
            speaker: { type: 'string', description: 'preview 时给：这句话是谁说的（默认「主人」）。' },
            chat: { type: 'string', description: 'preview 时给：在哪个会话说的（默认「预览（0）」）。' },
          },
          required: ['action'],
        },
        handler: async (args) => {
          const access = world.ownerToolPlan();
          if (!access.ok) return toolReject('无法确认主人私聊权限', '未读取或修改审核数据', '回到主人私聊后重试');
          const allEntries = world.memoryEntries();
          const idCounts = new Map<string, number>();
          for (const entry of allEntries) idCounts.set(entry.id, (idCounts.get(entry.id) ?? 0) + 1);
          const readable = allEntries.filter((entry) => idCounts.get(entry.id) === 1
            && entryReadable(entry, access.chat, String(cfg.memory?.ownerId ?? ''), loadChatAlias(String(cfg.memory?.dir ?? ''))));
          const action = String(args.action ?? '').trim();
          const id = String(args.id ?? '').trim();
          const reason = String(args.reason ?? '').trim();
          const needId = ['approve', 'reject', 'archive', 'correct', 'rollback', 'validity', 'alias', 'promise'];
          const findId = '用 xingtuan_memory 或 xingtuan_audit 找到可审核的 id';
          if (needId.includes(action) && !id) return toolReject(`${action} 要给 id`, '没有修改', findId);
          if (id && action !== 'promise' && !['export', 'import', 'preview'].includes(action)) {
            const matches = readable.filter((entry) => String(entry.id) === id);
            if (matches.length !== 1) return toolReject('这条记忆不在当前可审核范围内或 id 不唯一', '没有修改', findId);
            if (['correct', 'rollback'].includes(action) && matches[0].correctedFrom
              && !readable.some((entry) => entry.id === matches[0].correctedFrom)) return toolReject('版本链来源不在当前可审核范围内', '没有修改', '在「记忆导航」核对版本记录');
          }
          if (action === 'approve' || action === 'reject' || action === 'archive') {
            const map: Record<string, EntryState> = { approve: 'active', reject: 'rejected', archive: 'archived' };
            const r = world.reviewEntry(id, map[action], reason);
            return r.ok ? r.message : toolReject(r.message, '没有修改', findId);
          }
          if (action === 'correct') {
            const text = String(args.text ?? '').trim();
            if (!text) return toolReject('correct 缺少 text', '没有修改', '给 text 填纠正后的正文');
            const w = args.weight === undefined || args.weight === null || args.weight === '' ? null : Number(args.weight);
            const r = world.correctEntry(id, text, Number.isFinite(w as number) ? (w as number) : null, reason);
            return r.ok ? r.message : toolReject(r.message, '没有修改', '核对 id 和新正文后再试');
          }
          if (action === 'rollback') {
            const r = world.rollbackEntry(id, reason);
            return r.ok ? r.message : toolReject(r.message, '没有修改', '在「记忆导航」核对版本，或用 correct 提供新正文');
          }
          if (action === 'validity') {
            const r = world.setEntryValidity(id, args, reason);
            return r.ok ? r.message : toolReject(r.message, '没有修改', '检查有效期的 ISO 格式、先后顺序和引用 id 后再试');
          }
          if (action === 'export') {
            const fmt = String(args.format ?? 'sqlite') === 'md' ? 'md' : 'sqlite';
            const r = world.exportMemory(fmt, args.approvedOnly !== false);
            if (!r.ok) return toolReject(`导出失败（${r.path}）`, '未完成导出', '检查导出目录的写入权限后再试');
            return r.count ? `导出 ${r.count} 条 → ${r.path}` : toolReject('没有符合条件的条目', `已导出空文件 ${r.path}`, '核对库中状态，需包含待审条目时用 approvedOnly=false');
          }
          if (action === 'import') {
            const r = world.importMemory(String(args.path ?? '').trim(), { preview: args.preview === true });
            if (!r.ok) return toolReject(r.message, '未新增记忆', '核对记忆目录与 .sqlite / .md 文件，建议先传 preview=true 试读');
            if (!r.preview && !r.added) return toolReject(r.message, '没有新增条目', '保留已有条目，或选择另一份导出文件');
            return r.message;
          }
          if (action === 'alias') {
            // 别名钩子（2026-11-05）：给任意一条记忆补「以后会怎么问」。
            // 她自己写反思时能带 ask；这条是给「事后才想到」和面板/主人用的。
            const asks = cleanAsks(args.ask);
            if (!asks.length) return toolReject('ask 缺少有效说法', '未写入别名', '给 1~3 个以后可能用的问法，每个 2~30 字，用逗号隔开');
            const dir = String(world.opts.cfg.memory?.dir ?? '').trim();
            if (!dir) return toolReject('记忆目录没配', '未写入别名', '配置 memory.dir 后再试');
            const rec = recordAliases(dir, id, asks, '主人');
            world.aliasCache = null;
            return rec.saved.length
              ? `已给 ${id} 记下 ${rec.saved.length} 个说法：${rec.saved.join(' / ')}（以后这么问会直接置顶）`
              : toolReject('没有保存新问法', '未新增别名', '核对已有别名及目录的写入权限');
          }
          if (action === 'promise') {
            // 待办约定（B 批，2026-11-06）：只改 `due` / `done` / `cancelled` 三个字段，
            // 不新建条目、不加工具 —— 工具是每轮常驻的，这条链路用 review 的既有入口就够。
            const entries = world.memoryEntries();
            // D2：容错寻址 —— 她可能只记得 id 的尾巴，或者带了个 #。
            // 解析不到不报「没有」，而是把候选摆出来（省她一轮重新检索）。
            const hit = resolveEntryId(id, readable.filter(isActiveEntry));
            if (!hit.entry) return toolReject(hit.note ?? '没找到约定', `未修改约定${candidatesHint(hit.candidates)}`, '核对候选或检索后传完整 id');
            const target = hit.entry as PromiseEntry;
            const due = String(args.due ?? '').trim();
            const wantDone = args.done === true;
            const wantCancel = args.cancelled === true;
            if (!due && !wantDone && !wantCancel) {
              return toolReject('缺少约定的修改项', '未修改约定', '传 ISO 格式 due，或传 done=true / cancelled=true');
            }
            if (due) {
              const t = Date.parse(due);
              if (!Number.isFinite(t)) return toolReject(`due 读不出时间（${due}）`, '未修改约定', '传 ISO 时间，例如 2026-11-07T12:40:00+08:00');
              target.due = new Date(t).toISOString();
              target.done = false;
              target.cancelled = false;
              target.remindedAt = '';
            }
            // 完成与取消严格分开：取消不是「错过」，别让她背一份不属于她的过失。
            // 取消**不等于做了**（done 仍为 false）：它还要走到期收尾，只是挂的前缀不同。
            if (wantDone) { target.done = true; target.cancelled = false; }
            if (wantCancel) { target.cancelled = true; target.done = false; }
            if (String(world.opts.cfg.memory?.dir ?? '').trim()) {
              saveEntries(world.entriesFile(), entries);
              world.memoryCache = null;
              world.memoryBlockCache = null;
            }
            const when = target.due ? hhmmOf(Date.parse(target.due)) : '';
            if (wantCancel) return `已标成**取消**（不是错过）：${String(target.text ?? '').slice(0, 40)}`;
            if (wantDone) return `已了结：${String(target.text ?? '').slice(0, 40)}（它不再享有「暂时不忘」的待遇）`;
            return `记下了待办约定：${when} · ${String(target.text ?? '').slice(0, 40)}（到点前 ${Number(world.opts.cfg.memory?.promise?.leadMinutes ?? 5)} 分钟会叫你）`;
          }
          if (action === 'preview') {
            // 试算（D3，2026-11-06）：走**同一套**解析 + 抽取 + 去重判据，但一个字节不写。
            // 为什么不放在面板按钮上：世界没有自己的模型通道，面板按钮最容易做成
            // 「先调模型、再崩」（memory-weight 的 dryrun 就是这么坏的，见对比文档 §7-3）。
            // 这里全程本地规则，零花费，失败也不会留垃圾。
            const text = String(args.text ?? '').trim();
            if (!text) return toolReject('preview 缺少 text', '未试算，未写盘', '给 text 填一句话或一段对话流水');
            const nowIso = new Date().toISOString();
            // 把「一句话」包成归档流水行的形状：抽取器的判据就是按这个形状写的。
            const fake = /^\s*[-*+]?\s*\d{2}:\d{2}:\d{2}\s+\*\*/.test(text)
              ? text
              : `- ${nowIso.slice(11, 19)} **${String(args.speaker ?? '主人')}**：${text}`;
            const got = extractEntries(fake, {
              date: nowIso.slice(0, 10),
              chat: String(args.chat ?? '预览（0）'),
              file: `preview/${nowIso.slice(0, 10)}.md`,
              ownerId: String(world.opts.cfg.memory?.ownerId ?? ''),
              selfId: String(world.opts.cfg.memory?.selfId ?? ''),
            });
            if (!got.length) {
              return toolReject('没有识别出说清楚一件事的句子', '这条不会被收进记忆，未写盘', '改用含明确事实的对话重新试算');
            }
            const existing = readable;
            const lines = got.map((c) => {
              const dup = existing.find((x) => canMergeEntries(c, x) && shouldMerge(c, x));
              const where = dup ? `会并进 ${dup.id}「${String(dup.text ?? '').slice(0, 20)}」` : '会新建一条';
              return `- [${c.region}] ${String(c.text ?? '').slice(0, 48)} → ${where}`;
            });
            return `【试算】这条会变成 ${got.length} 条记忆（没有写盘）：${String.fromCharCode(10)}${lines.join(String.fromCharCode(10))}`;
          }
          return toolReject(action ? `不认识的动作（${action}）` : '缺少 action', '没有修改', '从工具参数的 action 列表选择动作');
        },
      });
    }

    // These read surfaces do not run recall(), so record their actual boundary output here.
    for (const tool of list) {
      if (!['xingtuan_evidence', 'xingtuan_memory'].includes(tool.name)) continue;
      const handler = tool.handler;
      tool.handler = async (args) => {
        if (tool.name === 'xingtuan_memory' && args.mode !== 'months') {
          try { return await handler(args); }
          catch (error) {
            const trace = new MemoryTrace({ turnId: world.receiptTurn, trigger: 'tool', scope: '', query: String(args.query ?? ''), budget: world.deliveryBudget.availableRead() });
            trace.receipt.reasonCounts['request:handler-error'] = 1;
            world.finishMemoryTrace(trace, '', [], 'failed'); throw error;
          }
        }
        const plan = world.sourceReadPlan(String(args.query ?? ''));
        const temporal = temporalQueryOf(args.asOf, args.knownAt).query;
        const trace = new MemoryTrace({ turnId: world.receiptTurn, trigger: tool.name === 'xingtuan_evidence' ? 'evidence' : 'months',
          scope: plan.ok ? plan.chat : '', query: String(args.query ?? args.month ?? ''), budget: world.deliveryBudget.availableRead(tool.name === 'xingtuan_evidence'), temporal });
        try {
          const output = String(await handler(args));
          if (world.readFrame?.chat === plan.chat && tool.name === 'xingtuan_evidence') trace.receipt.temporal = world.readFrame.temporal;
          const view = selectRecallEntries(world.memoryEntries(), { temporal: temporal ?? world.readFrame?.temporal ?? { asOf: Date.now() },
            scope: { chat: plan.ok ? plan.chat : '', ownerId: String(cfg.memory?.ownerId ?? ''), aliases: loadChatAlias(String(cfg.memory?.dir ?? '')) } });
          for (const excluded of view.excluded) trace.note(excluded.entry, 'eligibility', excluded.reason);
          const selected = tool.name === 'xingtuan_evidence' ? world.memoryEntries().filter((entry) => isActiveEntry(entry)
            && plan.ok && entryReadable(entry, plan.chat, String(cfg.memory?.ownerId ?? ''), loadChatAlias(String(cfg.memory?.dir ?? '')))
            && output.includes(`${entry.src?.file}:${entry.src?.line}`) && output.includes(String(entry.text ?? '').slice(0, 40))) : [];
          for (const entry of selected) trace.note(entry, 'assembly', /没有存档原文|没找到存档原文|原话查不到/.test(output) ? 'summary-without-raw' : 'evidence-read');
          if (tool.name === 'xingtuan_memory') trace.receipt.reasonCounts['assembly:index-only'] = 1;
          const rejected = output.startsWith('原因：') || !output;
          const empty = /^原因：(?:这次没检索到|没有对应月份)/.test(output);
          if (output.startsWith('原因：预算不足')) trace.receipt.reasonCounts['request:read-budget'] = 1;
          world.finishMemoryTrace(trace, output, selected, rejected ? (empty ? 'empty' : 'blocked') : 'returned');
          return output;
        } catch (error) { world.finishMemoryTrace(trace, '', [], 'failed'); throw error; }
      };
    }
    return list;
}
