import { readFile, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { songbookAudio, songbookDelete, songbookList } from '../songbook.ts';
import { loadEntries, type Entry } from '../memory/store.ts';
import { tauDaysFor, currentTauDays } from '../memory/decay.ts';
import { semanticTopics } from '../memory/topics.ts';
import { scrubText } from '../memory/sanitize.ts';
import { emotionNodeId, type EmotionRec } from '../memory/emotion.ts';
import type { BrainPanelContext, PanelTable } from './types.ts';

export function createBrainHandlers(ctx: BrainPanelContext): PanelTable {
  return {
    activity: (args) => {
      // 2026-10-28：顺手把最近 5 条检索带回（面板底部条要"实时且详细"，省一次往返）
      let latest: unknown[] = [];
      try { latest = ctx.readRetrieveTail(5); } catch { latest = []; }
      return { ok: true, ...ctx.readActivity(), latest, mem: { total: ctx.memTotal, today: ctx.memTodayAdded, lastAdded: ctx.lastIngestAdded, evidenceRows: ctx.govRows, evidenceLinked: ctx.govLinked }, now: new Date().toISOString() };
    },
    songbook: (args) => {
      return songbookList(ctx.songbookDir());
    },
    songaudio: (args) => {
      // 大文件（>24MB）走 ffmpeg 压缩试听：首次转码几秒，之后读 `.preview\` 缓存。
      return songbookAudio(ctx.songbookDir(), Number(args[0]) || 0, Number(args[1]) === 1, {
        ffmpegPath: String(ctx.getConfig().song?.ffmpegPath ?? ''),
      });
    },
    songdelete: (args) => {
      // 0.8.6：删歌 = 删条目 + 删文件。runner 启动时会扫 *.wav 重新登记，
      // 只删索引等于没删，所以必须在服务端连文件一起删（且只删库目录里的）。
      return songbookDelete(ctx.songbookDir(), Number(args[0]) || 0);
    },
    recallInspect: (args) => {
      return ctx.recallInspect();
    },
    recallSimulate: (args) => {
      return ctx.recallSimulate((args[0] ?? {}) as { query?: unknown; conv?: unknown });
    },
    brain: async (args) => {
      const o = (args[0] ?? {}) as Record<string, unknown>;
      const numIn = (v: unknown, dflt: number, lo: number, hi: number): number => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt;
      };
      const displayDays = numIn(o.displayDays ?? o.reawakenDays, 200, 1, 36500);
      const dropAfterDays = Math.max(displayDays, numIn(o.dropAfterDays, 720, 1, 36500));
      const coreCap = Math.round(numIn(o.coreCap, 24, 0, 500));
      const midCap = Math.round(numIn(o.midCap, 60, 0, 1000));
      const edgeCap = Math.round(numIn(o.edgeCap, 80, 0, 2000));
      // 默认关软删线：要求是「默认不要把任何历史从数据里抹掉」
      const minScore = numIn(o.minScore, 0, 0, 100);
      const redactOn = o.redact !== false;
      const maskIds = o.maskIds !== false;

      const memoryDir = String(ctx.getConfig().memory?.dir || '').trim();
      const knowledgeDir = join(dirname(memoryDir || '.'), 'knowledge');
      const NL = String.fromCharCode(10);
      const p2 = (n: number): string => String(n).padStart(2, '0');
      /** 本地时区的 YYYY-MM-DD（老实现用 toISOString = UTC，凌晨会差一天）。 */
      const dayOf = (d: Date): string => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
      const dayStart = (day: string): number => new Date(`${day}T00:00:00`).getTime();
      const dayMs = 86400000;
      const realNow = new Date();
      const realDay = dayOf(realNow);

      let asOfDay = realDay;
      const asOfRaw = String(o.asOf ?? '').trim();
      if (asOfRaw) {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(asOfRaw);
        const probe = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
        if (!m || !probe || Number.isNaN(probe.getTime()) || dayOf(probe) !== asOfRaw) {
          throw new Error(`asOf 要是真实的 YYYY-MM-DD，收到「${asOfRaw}」`);
        }
        asOfDay = asOfRaw;
      }
      const asOfMs = dayStart(asOfDay);
      const cacheKey = JSON.stringify([
        memoryDir, asOfDay, displayDays, dropAfterDays, coreCap, midCap, edgeCap,
        minScore, redactOn, maskIds, o.ringLayout !== false, o.flowEdges !== false,
      ]);
      const cacheNow = Date.now();
      for (const [key, cached] of ctx.brainCache) {
        if (cacheNow - cached.at >= 60000) ctx.brainCache.delete(key);
      }
      const cached = ctx.brainCache.get(cacheKey);
      if (o.force !== true && cached) return cached.value;
      const brainRevision = ctx.brainRevision;

      type Kind = 'person' | 'chat' | 'topic' | 'emotion' | 'fact';
      type Ring = 'core' | 'mid' | 'edge';
      type DropWhy = '' | 'displayDays' | 'dropAfterDays' | 'minScore';
      type N = {
        id: string; kind: Kind; label: string; short: string;
        mentions: number; lastSeen: string; ageDays: number; decay: number;
        score: number; fade: number; ring: Ring; pinned: boolean; uid?: string; dropWhy: DropWhy;
      };
      const nodes = new Map<string, N>();
      const edges = new Map<string, { source: string; target: string; kind: string }>();
      const bump = (id: string, kind: Kind, label: string, seenAt: string, inc = 1): N => {
        const cur: N = nodes.get(id) ?? {
          id, kind, label, short: label.slice(0, 1), mentions: 0, lastSeen: seenAt,
          ageDays: 0, decay: 1, score: 0, fade: 1, ring: 'edge' as Ring, pinned: false, dropWhy: '' as DropWhy,
        };
        cur.mentions += inc;
        if (seenAt > cur.lastSeen) cur.lastSeen = seenAt;
        if (label && label.length > cur.label.length) cur.label = label;
        cur.short = cur.label.slice(0, 1);
        nodes.set(id, cur);
        return cur;
      };
      const link = (a: string, b: string, kind: string): void => {
        if (!a || !b || a === b) return;
        const key = a < b ? a + '|' + b : b + '|' + a;
        if (!edges.has(key)) edges.set(key, { source: a, target: b, kind });
      };
      const TEMPLATE_SECTIONS = /^(人|这个群的规矩|服务器.*|今天我在这个群说过的话.*|原始流水.*|备注|待办)$/;
      const isPinHeading = (title: string): boolean => /^pin\b/i.test(title) || title.startsWith('永不忘');

      // ── 扫盘：窗口内的按老口径聚合；窗口外的老目录只为 PIN 读一眼 ──
      const dayFloor = asOfMs - dropAfterDays * dayMs;
      let allDays: string[] = [];
      try {
        allDays = (await readdir(memoryDir)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
      } catch {
        allDays = [];
      }
      const inWindow = (day: string): boolean => dayStart(day) >= dayFloor;
      const daysInWindow = allDays.filter(inWindow);
      const daysPinOnly = allDays.filter((d) => !inWindow(d));

      let files = 0;
      let lines = 0;
      let pinOnlyFiles = 0;
      let skippedDays = 0;
      const nameToQq = new Map<string, string>();
      const personByQq = new Map<string, string>();
      const personByName = new Map<string, string>();
      const pinQqs = new Set<string>();
      const pinNames = new Set<string>();
      const pinEntries: Array<{ text: string; raw: string; day: string }> = [];
      /** 每个文件读两次（别名表一次、聚合一次），不做全量缓存：400 天 × 几千文件时峰值内存会炸。 */
      const readBody = async (dir: string, fname: string): Promise<string> =>
        readFile(join(dir, fname), 'utf8').catch(() => '');
      /** PIN 抽取：`## PIN` 段里的每一条，或任意位置的 `**PIN**：xxx`。原文与纯文本都留。 */
      const scanPin = (body: string, day: string): void => {
        let inPin = false;
        for (const rawLine of body.split(NL)) {
          const line = rawLine.trim();
          if (!line) continue;
          const h = /^#{1,6}\s*(.*)$/.exec(line);
          if (h) {
            inPin = isPinHeading(h[1].trim());
            continue;
          }
          let raw = '';
          if (inPin) raw = line.replace(/^[-*+\s]+/, '');
          else {
            // 行首可能先有列表符号 / 粗体标记，所以前面允许多个 * - + 空白
            const inline = /^[-*+\s]*\*\*PIN\*\*\s*[：:]\s*(.*)$/i.exec(line);
            if (inline) raw = inline[1];
          }
          if (!raw) continue;
          // 流水行（HH:MM:SS **名字**：内容）是对话记录，不是钉子
          if (/^\d{2}:\d{2}:\d{2}\s+\*\*/.test(raw)) continue;
          // 段内又写了一次 **PIN**：xxx → 去掉重复标记
          raw = raw.replace(/^(?:\*\*PIN\*\*|PIN)\s*[：:]\s*/i, '');
          const text = raw.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
          if (!text) continue;
          pinEntries.push({ text, raw, day });
          for (const m of raw.matchAll(/(\d{5,12})/g)) pinQqs.add(m[1]);
          for (const m of raw.matchAll(/\*\*([^*]{1,24})\*\*/g)) {
            const nm = m[1].trim();
            if (nm) pinNames.add(nm);
          }
        }
      };

      // 第一遍：名字 → QQ（这样带 QQ 的那处能统一掉流水里的裸名）
      for (const day of daysInWindow) {
        let names: string[] = [];
        try { names = (await readdir(join(memoryDir, day))).filter((f) => f.endsWith('.md')); } catch { continue; }
        for (const fname of names) {
          const body = await readBody(join(memoryDir, day), fname);
          for (const m of body.matchAll(/\*\*([^*]{1,24})\*\*[（(](\d{5,12})/g)) {
            const nm = m[1].trim();
            if (nm) nameToQq.set(nm, m[2]);
          }
        }
      }

      // 第二遍：聚合（会话 / 人 / 话题 / PIN）
      for (const day of daysInWindow) {
        const dayDir = join(memoryDir, day);
        let names: string[] = [];
        try { names = (await readdir(dayDir)).filter((f) => f.endsWith('.md')); } catch { continue; }
        for (const fname of names) {
          const body = await readBody(dayDir, fname);
          files += 1;
          scanPin(body, day);
          const rawFirst = body.split(NL)[0] ?? '';
          // 只有真的 `# 标题` 才从正文取团名；否则退回文件名（否则没 H1 的文件会把流水首行当群名）
          const firstLine = /^#\s+/.test(rawFirst) ? rawFirst.replace(/^#\s*/, '') : '';
          const headQq = /[（(](\d{5,12})[）)]/.exec(firstLine);
          const chatLabel = (firstLine.replace(/[（(]\d{5,12}[）)]/g, '').split('·')[0] || '').trim() || fname.replace(/\.md$/, '');
          const chatId = 'chat:' + (headQq?.[1] || chatLabel);
          bump(chatId, 'chat', chatLabel, day);

          let inPin = false;
          for (const rawLine of body.split(NL)) {
            const line = rawLine.trim();
            if (!line) continue;
            lines += 1;
            const h = /^#{1,6}\s*(.*)$/.exec(line);
            if (h) {
              const title = h[1].trim();
              inPin = isPinHeading(title);
              // 小节名当话题（PIN / 永不忘 段名不是话题）
              if (!inPin && !TEMPLATE_SECTIONS.test(title) && title.length <= 14) {
                const tid = 'topic:' + title;
                bump(tid, 'topic', title, day);
                link(tid, chatId, 'about');
              }
              continue;
            }
            let personName = '';
            let personQq = '';
            const flow = /^(?:-\s*)?\d{2}:\d{2}:\d{2}\s+\*\*([^*]{1,24})\*\*[：:]/.exec(line);
            if (flow) {
              personName = flow[1].trim();
              personQq = nameToQq.get(personName) ?? '';
            } else {
              const withQq = /\*\*([^*]{1,24})\*\*[（(](\d{5,12})/.exec(line);
              if (withQq) {
                personName = withQq[1].trim();
                personQq = withQq[2];
                nameToQq.set(personName, personQq);
              }
            }
            if (personName) {
              const pid = 'person:' + (personQq || personName);
              const nb = bump(pid, 'person', personName, day);
              if (personQq) {
                nb.uid = personQq;
                personByQq.set(personQq, pid);
              }
              personByName.set(personName, pid);
              link(pid, chatId, 'in-chat');
            }
            if (inPin) continue; // PIN 行不算流水（scanPin 已单独收过）
          }
        }
      }

      // 窗口外的老目录：只为 PIN 读一眼（PIN 是「永不忘」，不能被 dropAfterDays 埋掉）
      for (const day of daysPinOnly) {
        let names: string[] = [];
        try { names = (await readdir(join(memoryDir, day))).filter((f) => f.endsWith('.md')); } catch { continue; }
        for (const fname of names) {
          pinOnlyFiles += 1;
          scanPin(await readBody(join(memoryDir, day), fname), day);
        }
        skippedDays += 1;
      }

      // 知识库：递归两级，lastSeen 用文件 mtime（本地日，不是 UTC 日）
      const walk = async (dir: string, depth: number, out: string[]): Promise<void> => {
        if (depth > 2 || out.length > 400) return;
        let entries: Array<{ name: string; isDirectory: () => boolean }> = [];
        try { entries = (await readdir(dir, { withFileTypes: true })) as unknown as typeof entries; } catch { return; }
        for (const e of entries) {
          const full = join(dir, e.name);
          if (typeof e.isDirectory === 'function' && e.isDirectory()) await walk(full, depth + 1, out);
          else out.push(full);
        }
      };
      const knFiles: string[] = [];
      await walk(knowledgeDir, 0, knFiles);
      let knCount = 0;
      for (const f of knFiles.slice(0, 200)) {
        try {
          const st = await stat(f);
          const base = f.split(/[\\/]/).pop() || f;
          bump('kn:' + f, 'topic', base.replace(/\.[a-z]+$/i, '').slice(0, 24), dayOf(new Date(st.mtimeMs)));
          knCount += 1;
        } catch { /* 读不到就跳 */ }
      }

      // ── 情绪层（emotion.ts）：一个情绪词一颗星，挂在它发生的会话上 ──
      // 以前这里是表情包（kind: sticker），也就是「图库」——分区叫情绪流星，内容却是表情。
      // 现在读 emotions.jsonl：窗口内每条记录按 情绪词 聚合，label 就是那个词本身，
      // mentions = 次数（越常出现的情绪越亮），lastSeen = 最后一次，强度参与权重。
      let emotionRecs: EmotionRec[] = [];
      let emotionWindowCount = 0;
      try {
        emotionRecs = ctx.emotionRecords(800);
        const floorMs = asOfMs - displayDays * dayMs;
        const inWin = emotionRecs.filter((r) => {
          const ts = Date.parse(r.t) || Date.parse(r.at) || 0;
          return ts >= floorMs && ts <= asOfMs + dayMs;
        });
        emotionWindowCount = inWin.length;
        for (const r of inWin) {
          const label = String(r.label || '').trim();
          if (!label) continue;
          const ts = Date.parse(r.t) || Date.parse(r.at) || asOfMs;
          const id = emotionNodeId(label);
          const nb = bump(id, 'emotion', label, dayOf(new Date(ts)), 1);
          // 权重（nodeWeight 之外，bump 只数次数）：强烈情绪多算一点，避免「烦」被「累」稀释
          nb.mentions += Math.max(0, Math.min(1, Number(r.intensity) || 0));
          const digits = /(\d{6,})/.exec(String(r.chat || ''))?.[1] ?? '';
          if (digits) link(id, 'chat:' + digits, 'felt-in');
          // 按人（2026-10-30 晚）：情绪星挂到「谁」身上 —— 有 QQ 号就按号找人，没号按昵称。
          // 只用**已经存在的**人物节点，连不上的不建悬空边（brain 的 danglingEdges 会因此变多）。
          const who = String(r.speakerId || r.speaker || '').trim();
          if (who) {
            const pid = 'person:' + who;
            if (nodes.has(pid)) link(id, pid, 'felt-by');
          }
        }
      } catch { /* 没有情绪台账就没这一层 */ }

      // ── PIN 归属：QQ → 名字（含别名）→ 谁都没点到就建「钉子话题」 ──
      const pinnedIds = new Set<string>();
      for (const qq of pinQqs) {
        const pid = personByQq.get(qq);
        if (pid) pinnedIds.add(pid);
      }
      for (const nm of pinNames) {
        const pid = personByName.get(nm);
        if (pid) { pinnedIds.add(pid); continue; }
        const qq = nameToQq.get(nm);
        const byAlias = qq ? personByQq.get(qq) : '';
        if (byAlias) pinnedIds.add(byAlias);
      }
      let pinOnlyNodes = 0;
      for (const entry of pinEntries) {
        const qqs = [...entry.raw.matchAll(/(\d{5,12})/g)].map((m) => m[1]);
        const names = [...entry.raw.matchAll(/\*\*([^*]{1,24})\*\*/g)].map((m) => m[1].trim());
        const resolved = qqs.some((q) => personByQq.has(q)) || names.some((nm) => personByName.has(nm) || nameToQq.has(nm));
        if (resolved) continue;
        const id = 'topic:pin:' + createHash('sha1').update(entry.text).digest('hex').slice(0, 8);
        if (nodes.has(id) || pinnedIds.has(id)) continue;
        const nb = bump(id, 'topic', entry.text.slice(0, 24), entry.day);
        nb.short = entry.text.slice(0, 1);
        pinnedIds.add(id);
        pinOnlyNodes += 1;
      }

      // ── 衰减 + 淘汰口径（默认只影响计算/返回，不抹数据） ──
      const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
      const round = (v: number, d = 3): number => Number(v.toFixed(d));

      // τ 从 entries 来（跟真实检索同一套，见 decay.ts）。节点是聚合体，取「成员里最耐忘的那条」：
      // 只要这个人名下有一条核心记忆，整个节点就不该先于那些真正会忘的东西消失。
      const tauEntries: Entry[] = (() => {
        try { return ctx.memoryEntries().filter((e) => !e.invalid && !e.hidden); } catch { return []; }
      })();
      const tauByChat = new Map<string, number>();
      const tauByPerson = new Map<string, number>();
      /** 条目 id → 条目：事实星按**自己那条**的 imp 定 τ（不能退回 30，核心事实会跟普通闲聊一样快忘）。 */
      const entryById = new Map<string, Entry>();
      for (const e of tauEntries) entryById.set(String(e.id || ''), e);
      /** 话题星 id → τ：话题是聚合体，取组里最耐忘的那条（跟会话/人的口径一致）。 */
      const semTau = new Map<string, number>();
      const keepMax = (m: Map<string, number>, k: string, v: number): void => {
        if (k && v > (m.get(k) ?? 0)) m.set(k, v);
      };
      for (const e of tauEntries) {
        const tau = tauDaysFor(e);
        for (const mm of String(e.src?.chat ?? '').matchAll(/(\d{5,12})/g)) keepMax(tauByChat, mm[1], tau);
        const sid = String(e.src?.speakerId ?? '').trim();
        if (sid) keepMax(tauByPerson, sid, tau);
      }
      // 认不出成员时按 normal（最保守的「该淡就淡」）。**跟着配置走**，别写死 30：
      // 改 τ 之后写死会让星图和生活动作的衰减口径跟检索分成两套（2026-11-06 踩到）。
      const TAU_FALLBACK = currentTauDays().normal;
      /** 一个节点该用多大的 τ。 */
      const tauForNode = (n: { id: string; kind: string }): number => {
        const key = n.id.slice(n.id.indexOf(':') + 1);
        // 事实/话题星：id 是条目 id（小库兜底）或 `fact:sem:<话题词>`（话题星），
        // 条目按自己的 imp 定 τ，话题星按组里最耐忘的那条（见 semTau）。
        if (n.kind === 'fact') {
          const e = entryById.get(key);
          if (e) return tauDaysFor(e);
          return semTau.get(n.id) ?? TAU_FALLBACK;
        }
        if (n.kind === 'chat') {
          for (const mm of key.matchAll(/(\d{5,12})/g)) {
            const t = tauByChat.get(mm[1]);
            if (t) return t;
          }
          return TAU_FALLBACK;
        }
        if (n.kind === 'person') {
          const direct = tauByPerson.get(key);
          if (direct) return direct;
        }
        // 情绪节点：情绪词不是条目正文里的字面串（「烦」到处都有），别用「正文里出现」去猜 τ。
        // 情绪闪回本来就该跟 normal 一样会淡（30 天），给高 τ 会让它抢核心位。
        if (n.kind === 'emotion') return TAU_FALLBACK;
        // 人或话题：按 id 里的名字/标题在正文里出现来认（条目才 300 多条，扫一遍不慢）
        let best = 0;
        for (const e of tauEntries) {
          const text = String(e.text ?? '');
          if (!text || text.length > 600) continue;
          if (text.includes(key)) {
            const t = tauDaysFor(e);
            if (t > best) best = t;
          }
        }
        return best || TAU_FALLBACK;
      };
      const tauHist: Record<string, number> = { '365': 0, '90': 0, '30': 0 };

      // ── 语义星系（2026-10-31）：按话题聚合，不再「一句话一颗星」 ──
      // 0.6.4 起是「一条记忆一颗星」：真实库 154 条 fact/habit/preference 在星图上就是一团紫点，
      // 悬停全是原话（「我去，还有大头照」），原话的抱怨是「太杂乱了，是所有的话语」。
      // 现在用 topics.ts 聚成十几个话题，一颗话题星 = 一组反复在说同一件事的记忆（「狼人杀」「星邮」…）；
      // 点开话题星仍能看到组里每条原话（nav 按正文包含话题词过滤）。
      // ⚠️ 这段**必须建在下面衰减循环之前**：节点建在循环之后会拿到 bump() 的默认值
      //    （decay=1 / fade=1 / ageDays=0），语义星就恒「清晰度 100% · 已经 0 天没被提起」（实测 154/154 颗）。
      const chatIdsForLink = [...nodes.keys()].filter((id) => id.startsWith('chat:'));
      const personIdsForLink = [...nodes.keys()].filter((id) => id.startsWith('person:'));
      /** 会话 → 节点：号码、完整标签、去括号的基名、以及 id 里带号码，依次试。 */
      const resolveChatNode = (chat: string): string => {
        const s = String(chat || '').trim();
        if (!s) return '';
        const dg = /(\d{5,})/.exec(s)?.[1] || '';
        if (dg && nodes.has('chat:' + dg)) return 'chat:' + dg;
        if (nodes.has('chat:' + s)) return 'chat:' + s;
        const base = s.replace(/[（(].*$/, '').trim();
        for (const id of chatIdsForLink) {
          const label = String(nodes.get(id)?.label || '');
          if (label === s || (base && (label.includes(base) || base.includes(label)))) return id;
        }
        if (dg) for (const id of chatIdsForLink) if (id.includes(dg)) return id;
        return '';
      };
      /** 人 → 节点：先按 QQ 号，再按昵称（2 字以上才做包含匹配，免得单字误伤）。 */
      const resolvePersonNode = (who: string, uid: string): string => {
        const id = String(uid || '').trim();
        const name = String(who || '').trim();
        if (id && nodes.has('person:' + id)) return 'person:' + id;
        if (name && nodes.has('person:' + name)) return 'person:' + name;
        if (name.length >= 2) {
          for (const pid of personIdsForLink) {
            const label = String(nodes.get(pid)?.label || '');
            if (label && (label.includes(name) || name.includes(label))) return pid;
          }
        }
        return '';
      };

      const semAll = ctx.memoryRecallEntries();
      const semEntries = semAll.filter((e) => !e.invalid && !e.hidden
        && (e.region === 'fact' || e.region === 'habit' || e.region === 'preference' || e.region === 'game'));
      const semTopics = semanticTopics(semAll, { max: 14, minCount: 3 });
      /** 条目 id → 它被归到的话题星 id（回想点亮用）。 */
      const entryTopic = new Map<string, string>();
      if (semTopics.length > 0) {
        for (const t of semTopics) {
          const id = 'fact:sem:' + t.term;
          const ts = Date.parse(String(t.lastT || '')) || asOfMs;
          // mentions 用组大小：越常被说的话题，星越大（size 由 log2(mentions) 算）
          bump(id, 'fact', t.term, dayOf(new Date(ts)), t.count);
          let tau = 30;
          for (const e of t.entries) tau = Math.max(tau, tauDaysFor(e));
          semTau.set(id, tau);
          const cn = resolveChatNode(t.topChat);
          if (cn) link(id, cn, 'about');
          const pn = resolvePersonNode(t.topPerson, '');
          if (pn) link(id, pn, 'said-by');
          for (const e of t.entries) if (e.id) entryTopic.set(String(e.id), id);
        }
      } else {
        // 小库（语义条目太少 / 没有词被 3 条共用）：退回一条一颗星，否则新库的语义星系会空着
        for (const e of semEntries.slice(-400)) {
          const fid = 'fact:' + String(e.id || '');
          if (!e.id || nodes.has(fid)) continue;
          const label = String(e.text || '').replace(/\s+/g, ' ').trim().slice(0, 28) || String(e.id);
          const ts = Date.parse(String(e.t || '')) || asOfMs;
          bump(fid, 'fact', label, dayOf(new Date(ts)));
          const cn = resolveChatNode(String(e.src?.chat || ''));
          if (cn) link(fid, cn, 'about');
          const pn = resolvePersonNode(String(e.src?.speaker || ''), String(e.src?.speakerId || ''));
          if (pn) link(fid, pn, 'said-by');
          entryTopic.set(String(e.id), fid);
        }
      }

      for (const n of nodes.values()) {
        const t = dayStart(n.lastSeen);
        n.ageDays = Number.isNaN(t) ? 99999 : Math.max(0, (asOfMs - t) / dayMs);
        const tau = tauForNode(n);
        tauHist[String(tau)] = (tauHist[String(tau)] ?? 0) + 1;
        n.decay = Math.exp(-n.ageDays / tau);
        n.fade = clamp01(n.decay);
        n.score = Math.log(1 + n.mentions) * n.decay;
        if (pinnedIds.has(n.id)) {
          // PIN：永不忘 —— 时间清零、清晰度拉满、强度保底进核心，不吃任何淘汰线
          n.pinned = true;
          n.decay = 1;
          n.fade = 1;
          n.score = Math.max(n.score, Math.log(1 + n.mentions), 1.6);
          n.dropWhy = '';
          continue;
        }
        if (n.ageDays > dropAfterDays) n.dropWhy = 'dropAfterDays';
        else if (minScore > 0 && n.score < minScore) n.dropWhy = 'minScore';
        else if (n.ageDays > displayDays) n.dropWhy = 'displayDays';
        else n.dropWhy = '';
      }

      // ── 三环 + 配额（PIN 与会话不进配额也不被淘汰） ──
      const alive = [...nodes.values()].filter((n) => n.dropWhy === '');
      const chats = alive.filter((n) => n.kind === 'chat');
      const pins = alive.filter((n) => n.pinned && n.kind !== 'chat');
      // 语义话题星不参与核心/中圈的配额竞争（它们本来就是一组组零散记忆），单独保底保留
      const facts = alive.filter((n) => n.kind === 'fact').sort((a, b) => b.score - a.score).slice(0, 300);
      const rest = alive.filter((n) => n.kind !== 'chat' && n.kind !== 'fact' && !n.pinned).sort((a, b) => b.score - a.score);
      for (const c of chats) c.ring = 'core'; // 会话是骨架，永远在核心
      for (const p of pins) p.ring = 'core';
      for (const f of facts) f.ring = 'edge';
      let coreUsed = chats.length + pins.length;
      let midUsed = 0;
      for (const n of rest) {
        if (coreUsed < coreCap && n.score >= 1.0) { n.ring = 'core'; coreUsed += 1; continue; }
        if (midUsed < midCap && n.score >= 0.35) { n.ring = 'mid'; midUsed += 1; continue; }
        n.ring = 'edge';
      }
      const edgeKept = rest.filter((n) => n.ring === 'edge').sort((a, b) => b.score - a.score).slice(0, edgeCap);
      const kept = [...chats, ...pins, ...rest.filter((n) => n.ring === 'core' || n.ring === 'mid'), ...edgeKept, ...facts];

      // ── 脱敏：手机号 / 邮箱 / 密钥 / 5–12 位数字（QQ、群号）保留首尾各 2 位 ──
      const maskToken = (s: string): string => (s.length <= 4
        ? '*'.repeat(s.length)
        : s.slice(0, 2) + '*'.repeat(Math.min(12, s.length - 4)) + s.slice(-2));
      const SECRET_RULES: RegExp[] = [
        /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,64}\.[A-Za-z]{2,10}/g, // 邮箱
        /\b(?:sk|pk|rk|ghp|gho|ghu|xoxb|xoxp|AKIA|ASIA)[-_A-Za-z0-9]{8,}\b/g, // 常见密钥前缀
        /\b[0-9a-fA-F]{32,}\b/g, // 长十六进制（密钥 / 哈希）
        /(?<!\d)1[3-9]\d{9}(?!\d)/g, // 手机号
        /(?<!\d)[1-9]\d{4,11}(?!\d)/g, // QQ / 群号
      ];
      const redactText = (input: string, keep?: Set<string>): { text: string; hit: boolean } => {
        if (!redactOn || !input) return { text: input, hit: false };
        let hit = false;
        // 密钥 key=value：值整体遮掉（密钥残片没有信息价值，不保留首尾）
        let out = input.replace(
          /\b(token|password|passwd|pwd|secret|api[_-]?key|access[_-]?key)\s*([=:])\s*[^\s，。；、,;]{4,}/gi,
          (_m: string, k: string, sep: string): string => { hit = true; return `${k}${sep}***`; },
        );
        for (const re of SECRET_RULES) {
          out = out.replace(re, (m: string): string => {
            if (keep && keep.has(m)) return m; // 节点自己的身份号不算泄露内容
            hit = true;
            return maskToken(m);
          });
        }
        return { text: out, hit };
      };
      /** 节点自己的身份号（id 尾部 / uid），打码时放行，免得 id 和显示自相矛盾。 */
      const ownNumbers = (n: N): Set<string> => {
        const out = new Set<string>();
        const tail = n.id.slice(n.id.indexOf(':') + 1);
        for (const m of tail.matchAll(/\d{5,12}/g)) out.add(m[0]);
        if (n.uid) out.add(n.uid);
        return out;
      };

      let redactedCount = 0;
      const entryMetadata = (entry: Entry) => ({
        t: Number.isFinite(Date.parse(entry.t)) ? new Date(entry.t).toISOString() : 0,
        state: String(entry.state ?? 'active'),
        expired: Boolean(entry.validity?.validTo && Date.parse(entry.validity.validTo) <= asOfMs),
        person: entry.src?.speakerId || entry.src?.speaker ? 'person:' + String(entry.src.speakerId || entry.src.speaker).trim() : '',
        file: redactText(scrubText(String(entry.src?.file || ''))).text,
        line: Number(entry.src?.line) || 0,
        supersedes: [...new Set([...(entry.supersedes ?? []), entry.validity?.supersedes, entry.correctedFrom].filter((id): id is string => Boolean(id)))],
        supersededBy: String(entry.supersededBy || entry.replacedBy || ''),
      });
      const dust = tauEntries.map((entry) => ({
        id: entry.id, entryId: entry.id, region: entry.region,
        text: redactText(scrubText(String(entry.text || ''))).text.slice(0, 160),
        ...entryMetadata(entry),
      }));
      const outNodes = kept
        .slice()
        .sort((a, b) => b.score - a.score)
        .map((n) => {
          const label = redactText(n.label, ownNumbers(n));
          let uid = n.uid ?? '';
          if (uid && maskIds) uid = maskToken(uid);
          if (label.hit) redactedCount += 1;
          const row: Record<string, unknown> = {
            id: n.id,
            kind: n.kind,
            label: label.text,
            short: (label.text || n.label).slice(0, 1),
            mentions: n.mentions,
            lastSeen: n.lastSeen,
            ageDays: round(n.ageDays, 1),
            decay: round(n.decay),
            fade: round(n.fade),
            score: round(n.score),
            ring: n.ring,
            pinned: n.pinned,
            t: Number.isFinite(Date.parse(n.lastSeen)) ? new Date(n.lastSeen).toISOString() : 0,
          };
          const entry = n.kind === 'fact' ? entryById.get(n.id.slice('fact:'.length)) : undefined;
          if (entry) Object.assign(row, entryMetadata(entry));
          if (n.kind === 'person') row.person = n.id;
          if (uid) row.uid = uid;
          if (n.pinned) row.pin = true;
          if (label.hit) row.redacted = true;
          return row;
        });
      const keptIds = new Set(kept.map((n) => n.id));
      const statOf = (ring: Ring): number => kept.filter((n) => n.ring === ring).length;
      const countDrop = (why: DropWhy): number => [...nodes.values()].filter((n) => n.dropWhy === why).length;
      const dropped = countDrop('dropAfterDays');

      // ── 2026-10-28：头骨检查 + 记忆层 join（只读 entries.jsonl，不写任何数据）──────────
      let skull: Record<string, unknown> = {};
      /** 条目 id → 面板节点 id（回想点亮用：retrieve.jsonl 里只有条目 id） */
      const entryNodeIds = new Map<string, string[]>();
      let memBadges: Record<string, { topTag: string; count: number; topCount: number; sample: { file: string; line: number; speaker: string; t: string } | null }> = {};
      try {
        const memDir = String((ctx.getConfig() as { memory?: { dir?: string } }).memory?.dir || '');
        const memFile = join(memDir, 'entries.jsonl');
        const mem = existsSync(memFile) ? loadEntries(memFile) : [];
        const panelChats = new Set(kept.filter((n) => n.kind === 'chat').map((n) => String(n.label)));
        // 2026-10-28 修：回想点亮。retrieve.jsonl 记的是条目 id（e_日期_会话_行号），
        // 面板节点 id 却是 chat:<群号> / person:<QQ> —— 前端拿条目 id 去 byId 查永远查不到，
        // 所以「想起来哪条那个点会亮」以前根本没生效过。这里先在后端把映射算好。
        const chatNodes = kept.filter((n) => n.kind === 'chat');
        const chatNodeOf = (chat: string): string => {
          const s = String(chat || '').trim();
          if (!s) return '';
          if (keptIds.has('chat:' + s)) return 'chat:' + s;
          const num = /(\d{6,})/.exec(s);
          if (num && keptIds.has('chat:' + num[1])) return 'chat:' + num[1];
          const base = s.replace(/[（(].*$/, '').trim();
          for (const n of chatNodes) {
            const label = String(n.label || '');
            if (!label) continue;
            if (label === s || (base && (label.includes(base) || base.includes(label)))) return n.id;
          }
          return '';
        };
        for (const e of mem) {
          if (e.invalid) continue;
          const s2 = e.src as { chat?: string; speaker?: string } | undefined;
          const ids: string[] = [];
          const cn = chatNodeOf(String(s2?.chat || ''));
          if (cn) ids.push(cn);
          const speaker = String(s2?.speaker || '').trim();
          const pn = 'person:' + speaker;
          if (speaker && keptIds.has(pn) && !ids.includes(pn)) ids.push(pn);
          // 语义条目挂到它被归到的那个话题星：想起来的时候那颗星亮，而不是只亮会话/人
          const tid = entryTopic.get(String(e.id || ''));
          if (tid && keptIds.has(tid) && !ids.includes(tid)) ids.push(tid);
          if (ids.length) entryNodeIds.set(e.id, ids);
        }
        const memChats = new Set<string>();
        let memHits = 0;
        const tagByChat = new Map<string, Map<string, number>>();
        for (const e of mem) {
          if (e.invalid) continue;
          const chat = String((e.src as { chat?: string } | undefined)?.chat || '');
          if (chat) memChats.add(chat);
          memHits += Number(e.hits || 0);
          if (!chat || !panelChats.has(chat)) continue;
          let m = tagByChat.get(chat);
          if (!m) { m = new Map(); tagByChat.set(chat, m); }
          for (const t of e.tags || []) {
            if (typeof t !== 'string' || t.length < 2 || t.length > 12) continue;
            m.set(t, (m.get(t) || 0) + 1);
          }
        }
        for (const [chat, m] of tagByChat) {
          let topTag = '', topCount = 0, count = 0;
          for (const [t, n] of m) { count += n; if (n > topCount) { topTag = t; topCount = n; } }
          // 证据链：给这个会话找一条最新命题的出处（文件:行号 + 说话人），面板悬停时可点开核对
          let sample: { file: string; line: number; speaker: string; t: string } | null = null;
          for (let k = mem.length - 1; k >= 0; k -= 1) {
            const e2 = mem[k];
            if (e2.invalid) continue;
            if (String((e2.src as { chat?: string } | undefined)?.chat || '') !== chat) continue;
            const s2 = e2.src as { file?: string; line?: number; speaker?: string } | undefined;
            if (s2 && s2.file) { sample = { file: String(s2.file), line: Number(s2.line || 0), speaker: String(s2.speaker || ''), t: String(e2.t || '') }; break; }
          }
          memBadges[chat] = { topTag, count, topCount, sample };
        }
        const matched = [...panelChats].filter((c) => memChats.has(c)).length;
        const dangling = [...edges.values()].filter((e) => !keptIds.has(e.source) || !keptIds.has(e.target)).length;
        skull = {
          pinned: pinnedIds.size,
          pinProbe: pinnedIds.size > 0 ? 'ok：有锚点' : '当前无锚点（去「打钉」钉一条）',
          redacted: redactedCount,
          truncated: alive.length - kept.length,
          caps: { core: coreCap, mid: midCap, edge: edgeCap },
          danglingEdges: dangling,
          mem: {
            entries: mem.length,
            chats: memChats.size,
            panelChats: panelChats.size,
            matched,
            coverage: panelChats.size ? Math.round((matched / panelChats.size) * 100) : 0,
            hits: memHits,
          },
        };
      } catch (e) {
        skull = { error: String((e as Error)?.message || e) };
      }
      const hidden = countDrop('displayDays') + countDrop('minScore');

      // ── 2026-10-28 v7：按人脑功能区聚合（只读 entries，不写盘）──────────────────
      let regionsOut: Array<Record<string, unknown>> = [];
      let coreOut: Record<string, unknown> | null = null;
      try {
        const memDirV7 = String((ctx.getConfig() as { memory?: { dir?: string } }).memory?.dir || '');
        const memFileV7 = join(memDirV7, 'entries.jsonl');
        const memV7 = existsSync(memFileV7) ? loadEntries(memFileV7) : [];
        const valid = memV7.filter((e) => !e.invalid);
        const zoneOf = (region: string): string => {
          if (region === 'self') return 'mpfc';
          if (region === 'fact' || region === 'habit' || region === 'preference' || region === 'game') return 'frontal';
          if (region === 'relation') return 'temporal';
          if (region === 'episode') return 'hippocampus';
          if (region === 'flash') return 'amygdala';
          return 'language';
        };
        // 2026-10-30「记忆星团」：分区换成星空名（映射关系与 key 不变，只改可读名称）
        const defs: Array<{ key: string; name: string; hint: string }> = [
          { key: 'mpfc', name: '自我星核', hint: '她是谁、怎么想（自我与人格）' },
          { key: 'frontal', name: '语义星系', hint: '语义事实 / 习惯 / 偏好' },
          { key: 'temporal', name: '关系星桥', hint: '人与关系' },
          { key: 'hippocampus', name: '时间星云', hint: '情景与时间线' },
          { key: 'amygdala', name: '情绪流星', hint: '情绪闪回' },
          { key: 'language', name: '语言星环', hint: '会话与表达' },
        ];
        const acc = new Map<string, { entries: number; hits: number; lastAt: string; samples: Array<Record<string, unknown>>; tags: Map<string, number> }>();
        for (const d of defs) acc.set(d.key, { entries: 0, hits: 0, lastAt: '', samples: [], tags: new Map() });
        for (const e of valid) {
          const zk = zoneOf(String(e.region || ''));
          const a = acc.get(zk);
          if (!a) continue;
          a.entries += 1;
          a.hits += Number(e.hits || 0);
          const tt = String(e.t || '');
          if (tt > a.lastAt) a.lastAt = tt;
          if (a.samples.length < 3) {
            const src = e.src as { file?: string; line?: number; speaker?: string } | undefined;
            a.samples.push({ id: e.id, file: src?.file || '', line: Number(src?.line || 0), speaker: src?.speaker || '', t: tt, text: String(e.text || '').slice(0, 60) });
          }
          for (const tg of (e.tags || []).slice(0, 3)) {
            if (typeof tg === 'string' && tg.length >= 2) a.tags.set(tg, (a.tags.get(tg) || 0) + 1);
          }
        }
        regionsOut = defs.map((d) => {
          const a = acc.get(d.key)!;
          const topTags = [...a.tags.entries()].sort((x, y) => y[1] - x[1]).slice(0, 3).map((it) => it[0]);
          return { key: d.key, name: d.name, hint: d.hint, entries: a.entries, hits: a.hits, lastAt: a.lastAt, samples: a.samples, topTags };
        });
        const selfE = valid.filter((e) => e.region === 'self');
        const relE = valid.filter((e) => e.region === 'relation');
        const flaE = valid.filter((e) => e.region === 'flash');
        coreOut = {
          selfCount: selfE.length,
          relationCount: relE.length,
          flashCount: flaE.length,
          pinned: pinnedIds.size,
          lastSelfAt: selfE.reduce((m, e) => (String(e.t || '') > String(m) ? String(e.t) : m), ''),
          lastAnyAt: valid.reduce((m, e) => (String(e.t || '') > String(m) ? String(e.t) : m), ''),
          samples: selfE.slice(-3).map((e) => {
            const src = e.src as { file?: string; line?: number } | undefined;
            return { id: e.id, text: String(e.text || '').slice(0, 80), file: src?.file || '', line: Number(src?.line || 0), t: String(e.t || '') };
          }),
        };
      } catch (e) {
        regionsOut = [];
        coreOut = { error: String((e as Error)?.message || e) };
      }

      // 歌曲库也做成星图里的一颗星球（2026-10-30）：这里只报条数和最近几首，
      // 试听/列表仍走单独的 songbook 方法（那才需要二进制音频）。
      let songsOut: { count: number; error: string; titles: string[] } = { count: 0, error: '', titles: [] };
      try {
        const sb = songbookList(ctx.songbookDir());
        songsOut = {
          count: Array.isArray(sb.songs) ? sb.songs.length : 0,
          error: String(sb.error || ''),
          titles: (sb.songs || []).slice(0, 3).map((s) => s.title),
        };
      } catch (e) {
        songsOut = { count: 0, error: String((e as Error)?.message || e), titles: [] };
      }

      const result = {
        ok: true,
        now: realNow.toISOString(),
        asOf: asOfDay,
        params: {
          // 衰减模型：跟真实检索同一套（decay.ts 的 imp 分档）；halfLifeDays 已废弃
          decayModel: 'imp',
          tauDays: { core: 365, important: 90, normal: 30 },
          displayDays, dropAfterDays, coreCap, midCap, edgeCap,
          minScore, asOf: asOfDay, redact: redactOn, maskIds,
          // 2026-10-28：面板实验开关（客户端读它决定走新布局还是老布局）
          ringLayout: (o as { ringLayout?: boolean }).ringLayout !== false,
          flowEdges: (o as { flowEdges?: boolean }).flowEdges !== false,
        },
        nodes: outNodes,
        dust,
        edges: [...edges.values()].filter((e) => keptIds.has(e.source) && keptIds.has(e.target)),
        // 星图里的「歌曲星球」：只报条数/最近几首，不塞音频
        songs: songsOut,
        // 「情绪流星」现在真的是情绪：**她自己的心情** + **周围的气氛**（2026-10-30 晚分开）+ 台账条数 + 最近几条
        mood: (() => {
          const self = ctx.moodSelfNow();
          const ambient = ctx.moodAmbientNow();
          const pick = (m: typeof self) => ({
            tone: m.tone, label: m.label, valence: m.valence,
            intensity: m.intensity, count: m.count, todayCount: m.todayCount, lastAt: m.lastAt,
          });
          // 老字段（面板老 bundle 与 selftest 读的是它）保留 = 她自己的；取不到时才退回气氛
          return { ...pick(self.count > 0 ? self : ambient), self: pick(self), ambient: pick(ambient) };
        })(),
        emotions: {
          records: emotionWindowCount,
          labels: [...nodes.values()]
            .filter((n) => n.kind === 'emotion')
            .sort((a, b) => b.mentions - a.mentions)
            .slice(0, 8)
            .map((n) => ({ label: n.label, count: Math.round(n.mentions) })),
          recent: emotionRecs.slice(-5).reverse().map((r) => ({
            t: r.t, label: r.label, valence: r.valence, text: String(r.text || '').slice(0, 40),
            file: r.src?.file || '', line: r.src?.line || 0,
          })),
        },
        stats: {
          files,
          filesAll: files + pinOnlyFiles,
          lines,
          days: daysInWindow.length,
          skippedDays,
          nodes: kept.length,
          chats: kept.filter((n) => n.kind === 'chat').length,
          people: kept.filter((n) => n.kind === 'person').length,
          emotions: kept.filter((n) => n.kind === 'emotion').length,
          emotionRecords: emotionWindowCount,
          topics: kept.filter((n) => n.kind === 'topic').length,
          // 语义星系（2026-10-31）：facts = 画出来的语义星（默认是话题星，小库退回一条一颗星）
          facts: kept.filter((n) => n.kind === 'fact').length,
          semanticTopics: semTopics.length,
          semanticEntries: semEntries.length,
          semanticCovered: semTopics.reduce((a, t) => a + t.count, 0),
          core: statOf('core'),
          mid: statOf('mid'),
          edge: statOf('edge'),
          pinned: pinnedIds.size,
          pinOnlyNodes,
          redacted: redactedCount,
          dropped,
          hidden,
          truncated: alive.length - kept.length,
          gone: dropped + hidden,
          knowledgeIndexed: knCount,
          knowledgeTotal: knFiles.length,
          halfLifeDays: null,
          decayModel: 'imp',
          tauHist,
          displayDays,
          dropAfterDays,
          minScore,
          asOf: asOfDay,
          now: realNow.toISOString(),
          skull,
          retrieve: ctx.retrieveStats(entryNodeIds),
        },
        memBadges,
        regions: regionsOut,
        core: coreOut,
      };
      if (brainRevision === ctx.brainRevision) {
        ctx.brainCache.delete(cacheKey);
        while (ctx.brainCache.size >= 24) ctx.brainCache.delete(ctx.brainCache.keys().next().value!);
        ctx.brainCache.set(cacheKey, { at: Date.now(), value: result });
      }
      return result;
    },
  };
}
