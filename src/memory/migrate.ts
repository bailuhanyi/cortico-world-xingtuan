/**
 * migrate.ts —— 数据模型升级用的一次性迁移（幂等，可重复跑）。
 *
 * 背景：0.2.4 之前抽出来的条目只存昵称（私聊里是「匿名」），没有 `src.speakerId`。
 * 于是 `store.baseWeight`（主人 4.0 / 其他人 1.5）、`gua` 的四爻、`search` 的 1.8 倍
 * 都拿昵称去和 QQ 号比，永远不相等 —— 主人权重等于没实现（2026-10-28 查出来的）。
 *
 * 为什么要在启动时补：抽取是按 `(mtime, size)` 增量做的，已有行不会再被重写；
 * 换上新代码也不会让旧条目的 speakerId 自己长出来。
 *
 * 纯 ESM TypeScript、零依赖。
 */
import { baseWeight } from './store.ts';
import type { Entry } from './store.ts';
import { chatAddrOf, isGameText } from './extract.ts';
import { computeGua } from './gua.ts';
import { valenceOf } from './sentiment.ts';

/** 从条目里推出「谁说的」：私聊的对侧就是说话人；群聊只认纯数字昵称（一般认不出）。 */
export function speakerIdOf(e: Entry): string {
  const { digits, isPrivate } = chatAddrOf(e.src?.chat || '');
  if (isPrivate) return digits;
  return /^\d{5,}$/.test(String(e.src?.speaker || '')) ? String(e.src?.speaker) : '';
}

/**
 * 给没有 `speakerId` 的条目补身份，并重算 `weight` 与 `gua`。返回改了几条。
 *
 * weight 只在原来是 1（旧代码的初值）时按 baseWeight 重置 —— 已经因晋升/降级调过的
 * 权重不覆盖，免得把巩固的结果抹平。补过的行带 `speakerId`（哪怕是空串），下次直接跳过。
 */
export function migrateSpeakerIdentity(entries: Entry[], ownerId?: string): number {
  let changed = 0;
  for (const e of entries) {
    if (!e.src || 'speakerId' in e.src) continue;
    const speakerId = speakerIdOf(e);
    e.src.speakerId = speakerId;
    const bw = baseWeight(ownerId || e.ownerId, speakerId);
    if (!Number(e.weight) || Number(e.weight) === 1) e.weight = bw;
    e.gua = computeGua({
      valence: e.valence,
      weight: e.weight,
      lastHitAt: e.lastHitAt || null,
      t: e.t,
      region: e.region,
      speakerId: speakerId || null,
      text: e.text,
      ownerId: ownerId || e.ownerId,
      // 二爻阈值跟写入时同一口径（基线 ×1.5），否则迁移过的条目和老条目会分两套
      baseWeight: bw,
    });
    changed += 1;
  }
  return changed;
}

/**
 * 给情绪价为 0 的老条目按同一本词典补算 `valence`（2026-10-30 晚，幂等）。
 *
 * 为什么要补：`valence` 是 0.3.0 才在抽取时算的，之前落库的 300+ 条一律是 0。
 * 于是「心情一致召回」「初爻」「负面抑制」三处都只在**新条目**上有效 ——
 * 实测 343 条里只有 1 条有情绪价，心情一致召回等于没有素材。
 *
 * 边界：
 *   · 只补 `valence === 0`（或缺失）的，**不覆盖**已经算过的值（真被人工改过也保留）；
 *   · 只动 valence + gua 两个字段，text / id / src 一律不碰 —— 证据链和内容指纹不受影响；
 *   · 中性句补完还是 0，下次启动会再算一遍（343 条一次词典扫描，微秒级，不写盘）。
 */
export function migrateEntryValence(entries: Entry[], ownerId?: string): number {
  let changed = 0;
  for (const e of entries) {
    if (e.invalid || e.hidden) continue; // 不进检索的条目不浪费这一步
    if (Number(e.valence)) continue;
    const v = valenceOf(String(e.text ?? ''));
    if (!v) continue;
    e.valence = v;
    const speakerId = e.src?.speakerId || speakerIdOf(e);
    e.gua = computeGua({
      valence: e.valence,
      weight: e.weight,
      lastHitAt: e.lastHitAt || null,
      t: e.t,
      region: e.region,
      speakerId: speakerId || null,
      text: e.text,
      ownerId: ownerId || e.ownerId,
      baseWeight: baseWeight(ownerId || e.ownerId, speakerId),
    });
    changed += 1;
  }
  return changed;
}

/**
 * 修「否定 / 反问判反」的历史情绪价（2026-10-30 深夜，幂等）。
 *
 * 为什么：青在面板上撞见一条 —— 主人 16:36 说
 * 「看你喜不喜欢玩狼人杀…不喜欢就不玩」，被记成「喜欢 · 偏负面」（-0.33）。
 * 根因是旧词典把「喜不喜欢」里的「不」当否定、又数了第二个「不喜欢」，pos=1/neg=2。
 * `sentiment.ts` 现在认 A不A / 双否 / 反问，重算这条是 0（中性），但**老条目不会自己变**
 * ——抽取是按 (mtime,size) 增量的，历史行不会被重写。
 *
 * 边界（故意很窄，宁可不改）：
 *   · 只处理**已经有非零情绪价**的条目（0 的那些交给 migrateEntryValence）；
 *   · 只有「重算成 0」或「方向跟原来相反」才改写 —— **同向不覆盖**，
 *     否则会把 consolidate 每晚 ×0.98 的衰减一次抹平（实测 -0.33 → -0.264 就是衰减后的值）；
 *   · 只动 valence + gua 两个字段，正文 / id / 出处一行不碰。
 */
export function migrateNegationValence(entries: Entry[], ownerId?: string): number {
  let changed = 0;
  for (const e of entries) {
    if (e.invalid || e.hidden) continue;
    const old = Number(e.valence);
    if (!old) continue;
    const v = valenceOf(String(e.text ?? ''));
    const sameSign = v !== 0 && Math.sign(v) === Math.sign(old);
    if (v !== 0 && sameSign) continue; // 方向没变 → 尊重衰减/人工改动，不碰
    if (v === old) continue;
    e.valence = v;
    const speakerId = e.src?.speakerId || speakerIdOf(e);
    e.gua = computeGua({
      valence: e.valence,
      weight: e.weight,
      lastHitAt: e.lastHitAt || null,
      t: e.t,
      region: e.region,
      speakerId: speakerId || null,
      text: e.text,
      ownerId: ownerId || e.ownerId,
      baseWeight: baseWeight(ownerId || e.ownerId, speakerId),
    });
    changed += 1;
  }
  return changed;
}

/**
 * 把已有的「游戏」相关记忆划进 `game` 分区（0.8.8，幂等，可重复跑）。
 *
 * 为什么要有：`guessRegion` 只影响**以后新抽出来的**条目，老条目（现在 400+ 条）
 * 是按旧规则落库的 —— 狼人杀/剧本杀/斗地主散在 relation / preference / habit / flash /
 * episode / self / fact 七个区里。不迁移一次，星图上就永远没有「游戏」这一环。
 *
 * 边界：
 * - 只改 `region` 一个字段，正文 / id / 出处 / 权重 / 情绪价一行不碰；
 * - **自我反思不迁**（带「周反思 / 自我」标签的）：游戏只是里面举的例子，不是它的话题。
 *   已经被搬走的还回 `self`（2026-11-01 青点名要留那条「打满五局」）；
 * - 已经判定过的不重复写盘（启动时只在 changed > 0 时保存）。
 */
const REFLECT_TAGS = new Set(['周反思', '自我']);

function isReflection(e: Entry): boolean {
  return Array.isArray(e.tags) && e.tags.some((tg) => REFLECT_TAGS.has(String(tg)));
}

export function migrateGameRegion(entries: Entry[]): number {
  let changed = 0;
  for (const e of entries) {
    // 反思条目：不往游戏区搬；如果之前已经被搬过去，还回自我。
    if (isReflection(e)) {
      if (e.region === 'game') { e.region = 'self'; changed += 1; }
      continue;
    }
    if (e.region === 'game') continue;
    if (!isGameText(String(e.text ?? ''))) continue;
    e.region = 'game';
    changed += 1;
  }
  return changed;
}

/**
 * 「自我」里的问句搬去「情景」（2026-11-02）。
 *
 * 为什么：`guessRegion` 用「你 + 能/会/有/是」判 self，结果别人问她的即时问题
 * （「你今天额度是不是花超了」「你11月1日有什么安排」）全落进自我区，
 * 跟她自己的反思混在一起 —— 打开「自我」看到的是主人在给她派活。
 * 问句是「那一刻发生的事」，不是「她是谁」，所以搬去情景。
 * 只搬 region=self、没被标成她说的/周反思、且**明确是问句**的行；幂等。
 */
const RE_ASKING = /[？?]\s*$|(吗|呢|吧|么|嘛)[。！…~～]?\s*$|是不是|有什么|多少|多久|几天|怎么样|要不要|对不对|行不行/;

export function migrateSelfQuestions(entries: Entry[]): number {
  let changed = 0;
  for (const e of entries) {
    if (e.region !== 'self') continue;
    const tags = Array.isArray(e.tags) ? e.tags.map((t) => String(t)) : [];
    if (tags.includes('她说的') || tags.includes('周反思')) continue; // 她自己的话不搬
    const text = String(e.text ?? '').trim();
    if (!text || !RE_ASKING.test(text)) continue;
    e.region = 'episode';
    changed += 1;
  }
  return changed;
}