# 记忆星团 · 功能与核心代码

> 这是一篇**给第一次读这个项目的人**的导游：先看她做了什么，再看十七段真正干活的代码，
> 最后你应该能回答「她记住了什么、怎么想起来的、为什么不用模型、数据在哪」。
> 只想看功能、不想看代码：`guide/FEATURES.md`。
> 版本基线 **0.9.1**。

### 0.9.1 读取预算与时间保真

同轮主动读取上限为 10000 字符，每上下文累计 50000 字符。单轮额度剩余不足 80 字符时，`xingtuan_evidence` 可用最多 600 字符保底核对一条原话，输出仍计入上下文累计；上下文剩余不足 80 字符时拒绝读取。新用户消息会兜底调用 `onTurnEnded()`，仅重置单轮额度和读取时点。泛指、假设、条件及通用心法中的孤立「今天」保留原文，具体时点照常换成绝对日期。

### 0.9.0 模块拆分

- `src/memory/` 拆解循环依赖，将条目类型集中在 `types.ts`。`src/panels/` 通过 `dispatchPanelInvoke` 分派星图、导航、审核和情绪请求，`src/tools.ts` 通过 `buildTools` 注册模型工具。`src/world.ts` 提供这些入口所用的运行时上下文。
- `dist/webui.js` 仍是宿主直接加载的单文件。`createStarScene` 组装五个工厂并负责公开 API、偏好、镜头选择及 RAF、`ResizeObserver` 与全局事件的生命周期。五个工厂共享同一个 `D`，每次从 `D` 读取 `setGraph` 可能替换的数组与 Map。`starPanel.mount` 通过 `style.textContent` 注入 `STAR_CSS`。
- `createSongDrawer` 接收宿主 `ctx`、抽屉容器、反馈回调和销毁状态。关闭、切歌或卸载时停止播放并释放 Blob URL，迟到的音频响应会被丢弃。
- Windows 安装器先校验配置对象，再按需写回 `file:./vendor/cortico-world-xingtuan` 和布尔值 `worlds.xingtuan.enabled`。两项各自判定是否写回，BOM 或 JSON 校验失败时以非零状态退出。

| 星图工厂 | 职责 | 行数 |
|---|---|---:|
| `createStarModel` | 图、索引、分区计数、星尘数据和关联索引 | 93 |
| `createStarLayout` | 星环与星团布局、星尘坐标、布局切换 | 205 |
| `createStarHighlight` | 搜索匹配、时间切片、过期淡化、悬停关联 | 56 |
| `createStarRenderer` | 投影、精灵缓存、Canvas 绘制、DOM 标签 | 599 |
| `bindStarInteractions` | 命中、拖动、滚轮和点击回调，返回解绑函数 | 95 |

`createStarScene` 166 行，`createSongDrawer` 152 行。行数包含函数首尾、空行和注释。

### 0.8.28–0.8.36 增补

- **检索质量与通道解耦：** RRF 多路召回与精排分离；VAD 情绪轨道、目录 `mode='recent'` 与相对时间、B 站工具回执硬实体收割逐步落地。精排不再与语义召回互相牵连，`xingtuan_memory` 可混合词面与语义候选。
- **记忆与 UI 治理：** 重复簇合并带快照撤销；过期/未复核契约、手写 `她自己.md` 与编号清单完整入库；情绪中枢支持体感预览和宿主主题跟随。
- **可靠性与来源边界：** 来源路径解析真实路径以阻断 junction 越界；启动定时任务可取消；发行包计数、自检句柄关闭与新装空库检查均补强。

### 0.8.26–0.8.27 增补

- **UI 与数据接口：** `dist/webui.js` 统一深空视觉、修复星图交互，加入即时搜索高亮、视图偏好保存和跨页签联动；操作反馈在面板内展示。`world.ts` 的 `brain` 使用 60 秒缓存，`ops` 返回正文摘要。
- **情绪与审核：** `emotion.ts` / `world.ts` 提供近 14 天双线走势、影响源排行与 `ignored` 标记（保留原记录、排除统计），情绪页支持筛选搜索与忽略/恢复。审核接口扩展 `reviewQueue` 筛选/分面/相似项、`reviewBatch`、Pin/别名/有效期，面板支持多选和 `J/K/A/X/E` 快捷键。模型工具仍按近期结构化事件保守推断会话，缺少可信身份时拒绝；面板本地治理保留原入口。
- **Mem0 式原子提炼：** `extract.ts` 用本地确定性规则切分超过 60 字的长句，最多提炼 3 条、每条 ≤80 字；子命题 id 可复现，保留来源行与消息引用，完整原文留在每日 Markdown / `governance.db`。
- **Graphiti 式后继覆盖：** `consolidate.ts` / `store.ts` 在同会话、同主体、严格时间先后的同类进展中建立 `supersededBy` / `supersedes` 链；旧条目标为 `superseded`、权重 ×0.25，不删行。置顶、核心、显式有效期和治理版本等受保护，不将其当作通用事实纠错器。
- **Letta 式近期缓冲：** `world.ts` 的 `recentDialogue` 只接收身份/会话/时间可确认的外部正文，保留 1 小时；每会话最多 12 条，全局 96 条 / 12000 字符，单条 ≤240 字符。短句或事实检索无命中时，只补同会话、标明未作事实核验的近期片段；共享注入预算与去重，停止世界时清空。
- **自动回想排序：** `rerank.ts` 增加长度惩罚、14 天新鲜度偏置与长自述覆盖门槛（0.42）；自动命中不再刷新老条目的 `lastHitAt`，避免旧叙事持续霸榜。

上述三种检索演进是对思路的本地借鉴，无需安装 Mem0、Graphiti 或 Letta；真实对话效果仍需实机验收。合成专项验证入口：`node --test tools/mem0-atomic-test.mjs tools/graphiti-supersede-test.mjs tools/letta-buffer-test.mjs`。

发布默认 `memory.backup.dir=''`，未配置时跳过自动备份；已有显式目录继续使用，`backupTick()` 的执行契约保持不变。示例身份使用合成号，实际归档的 QQ/群号仍用于身份与会话隔离。

---

## 一、她做了什么（用户能看到的部分）

| 功能 | 用户看到的样子 | 背后是谁 |
|---|---|---|
| **自动回想** | 你说话时，她偶尔接一句旧事：「上次你说…（10-28 02:22 · 某群）」 | `world.ts autoRecallTick` + `search/rerank` |
| **主动查** | 问她「昨天谁问过附伤机制」，她翻出原句 + `文件:行号` | `xingtuan_memory` 工具 |
| **出处核对** | 问「这话真是我说的吗」→ 只读那一条原文，不扩邻居 | `xingtuan_evidence` + `governance.db` 的 `raw` |
| **时间查询** | 「上个月那事」→ 只给当时有效的版本 / 系统当时已知的版本 | `temporal.ts` 的 `asOf` / `knownAt` |
| **月份路标** | 「今年都发生了什么」→ 一行一个月，只给存档位置 | `roadmap.ts` + `xingtuan_memory mode=months` |
| **查情绪** | 「我上次为什么不高兴」→ 哪天、什么词、±几分、原句 | `xingtuan_emotion` + `emotions.jsonl` |
| **翻唱点歌** | 「来首忘情牛肉面」→ 2~3 分钟后一条她的音色语音 | `xingtuan_song` → cover-queue runner |
| **星图** | 每条记忆一颗星；默认**星环布局**（每个分区一环，可切回星团）；想起来时点亮 | `dist/webui.js` + `brain` 数据接口 |
| **记忆导航** | 按类型/会话/人/日期/清晰度筛，点开看全部字段与出处 | `nav` 面板（同一份数据面） |
| **备份与会话隔离** | 配置目录后每天整份备份；读取按当前可确认会话隔离 | `backup.ts` + `eligibility.ts` / 世界层读取计划 + `gate.ts` 的 G0 闸 |
| **审核 / 迁移** | 待审队列、操作记录、导入批次（可整批撤销）；导出 sqlite/md 再导回（全部先进待审） | `porting.ts` + `governance.ts` + `review` 面板 |
| **过滤层**（0.8） | 「别再什么都往库里塞」：入库前打分、注入前再卡一道；默认只记账 | `filter.ts`（`memory.filter.*`） |
| **上下文预算**（0.8.24） | 记忆再多，注入也不会撑爆上下文 | `budget.ts`（`MEMORY_LIMITS`） |
| **自动回想去重**（0.8.24） | 同一句话不会每轮都被「想起来」 | `recallKey` + `.context-budget.json` |
| **派生溯源**（0.8.24） | 「反思里说的」不会被当成「原始事实」 | `derived.ts` + `eligibility.ts` |
| **注入回执**（0.8.24） | 这次为什么注入这条、为什么没注入那条 | `trace.ts` + `memory-receipts.jsonl` |
| **语义兜底**（0.6.18，可选） | 换个说法也找得到；只在主路空手时补一路，注入里标「按意思猜的」 | `embed.ts` + `@xenova/transformers`（要自己装模型，默认关） |

六个页签：`星图 ｜ 记忆导航 ｜ 情绪 ｜ 记忆审核 ｜ 配置 ｜ 环境提示词`；
八个工具：`xingtuan_memory / xingtuan_evidence / xingtuan_audit / xingtuan_review / xingtuan_emotion / xingtuan_cost / xingtuan_song / xingtuan_reflect`。

---

## 二、数据是怎么流动的

```
QQ / Coo 窗口的消息
   │  （事件库，Coo 存；每 1.5s 被看一次）
   ├──► 归档：每 2 分钟把新对话追加成 workspace\memory\<日期>\<会话>（群号）.md
   │        └── 为什么带群号：隐私闸靠它判断「这条是不是本群的」，不依赖对照表
   ├──► 抽取：每 5 分钟从新 md 里抽「命题」→ entries.jsonl（一行一条）
   │        └── 脱敏 → id/指纹双去重 → 惊讶度初权 → 过滤层打分
   └──► 回想：来消息 → 多路召回 → 覆盖度重排 → 四道闸 → 预算/去重 → 注入 1~2 条
            └── 每次注入写 memory-receipts.jsonl（候选/排除/预算/交付）
```

默认全是本地、纯文本、**零模型调用**。一次回想 20~80 ms。
唯一的例外是「语义兜底」：**可选**，要自己装 `@xenova/transformers` + 22.9MB 模型，
而且只在主动查询（`xingtuan_memory`）主路空手时才补一路 —— 自动回想默认不碰它。

---

## 三、十七段核心代码

> 行号会随版本漂，以函数名为准；每段都是**节选**，`…` 表示省略。

### 1. 世界入口只有 24 行

`src/index.ts`

```ts
export const XINGTUAN: WorldDefinition<XingTuanConfigSection> = {
  id: XINGTUAN_ID,                 // 'xingtuan'，配置键 worlds.xingtuan.* 永远不变
  label: '记忆星团',
  defaults: () => structuredClone(XINGTUAN_DEFAULTS),
  // 没有 preflight：以前那条检查会在路径解析失败时 throw，把整个世界（连记忆）判成 missing。
  create: (ctx) => new XingTuanWorld({ cfg: ctx.cfg, secret: (n) => ctx.secret(n) }),
};
```

Coo 只认 `id / defaults / create` 三样；其余全是这个类的内部实现。**入口薄，是为了让 Coo 的加载失败面最小。**

### 2. 什么样的句子才配进记忆库

`src/memory/extract.ts · isFactSentence()`

```ts
const core = stripMarkers(text).trim();
if (core.length < 6) return false;              // 「哈」「6」「草」不算
if (TONE_RE.test(core)) return false;           // 纯语气
if (!core.replace(/@\d{5,}/g, '').replace(/[\s\p{P}\p{S}]/gu, '')) return false; // 纯 @ 点名
if (/\d/.test(core)) return true;               // 含数字
if (DATE_RE.test(core)) return true;            // 含日期
if (PREDICATE_RE.test(core)) return true;       // 命中谓词表（是/有/去/买/记得…）
return false;
```

**宁可漏，不要脏**：语气词和纯点名进了库，会稀释 BM25、把真答案挤下去（实测过）。

### 3. 入库：先脱敏，再按内容指纹去重，最后用「惊讶度」定初权

`src/memory/store.ts · appendEntries()`

```ts
const clean = scrubText(e.text);                 // 手机号/身份证/银行卡/密码/token 打码
if (clean !== e.text) { e.text = clean; scrubbed += 1; }
if (idSet.has(e.id)) { merged++; continue; }     // 同 id
const key = entryContentKey(e);
if (keySet.has(key)) { merged++; continue; }     // 同内容指纹：换 id 方案后不重复全靠它
…
const s = surpriseOf(String(e.text ?? ''), recent);   // 与最近 200 条的最大 Jaccard
e.weight = Math.round(bw * (1 + s) * 100) / 100;      // 新事写重、老调重弹写轻（上限 2×）
```

顺序很重要：**先脱敏再算指纹**，否则「带号 / 打码」两个版本会被当成两条。
QQ 号**不脱敏**——认人、跨群隔离、主人权重都靠它。

### 4. 检索打分：等级 × 主人加成 × 时间衰减

`src/memory/search.ts`

```ts
const W_LEVEL  = { core: 10, important: 3, normal: 1 };
const TAU_DAYS = { core: 365, important: 90, normal: 70 };

function nodeWeight(e, now, ownerId) {
  const deltaDays = Math.max(0, (now - Date.parse(e.lastHitAt || e.t)) / DAY);
  const decay = Math.exp(-deltaDays / tau);                 // exp(-Δt/τ)
  const ownerBonus = speakerId === ownerId ? 1.8 : 1;       // 主人说的更亮
  return W_LEVEL[level] * ownerBonus * decay;
}
```

再加一路**图扩散**：同一时段/同一话题的邻居节点给 `SPREAD_FACTOR = 0.1` 的加成。
有个细节：排序里的随机抖动是 `hash(query + 分钟桶)` 算出来的，**不是 `Math.random`**——
所以同样的查询在同一分钟内结果逐条可复现，测试才能对拍。

### 5. 重排：候选池 → 剔回声 → 覆盖度 → 多样性

`src/memory/rerank.ts · recallReranked()`

```ts
const pool = recallPool(entries, query, opts);                 // 多路召回（原话/扩展/稀有词）
const stripped = opts.stripEcho === false ? pool : stripEchoHits(pool, query);
const ranked = coverageRank(entries, stripped, query, opts.covMin ?? 0.25, opts.queries ?? []);
const cap = opts.cap ?? 2;
return {
  hits: diversifyByRegion(ranked, cap, opts.regionCap ?? 2),
  poolSize: pool.length, echoStripped: pool.length - stripped.length, covDropped: stripped.length - ranked.length,
};
```

- **回声剔除**：她不能把你刚说的话原样复读一遍当「想起来了」。
- **覆盖度 cov**：查询的分句 bigram 有多少被这条记忆覆盖——按分句算，不跨标点，
  否则「…联网了，你…」和「…关掉了，你…」会共享一个假的「了你」。
- **多样性**：同一个会话最多留 2 条（池子里不限制，输出才限制），避免一次推三条同群废话。

### 6. 四道闸：隐私 / 回声 / 噪音 / 人物卡

`src/memory/gate.ts`

```ts
// G0 隐私闸：往群里注入时，只允许「本群」的记忆（私聊/别的群的东西不外泄）。
// 私聊（非 group: 前缀）默认放开——那是主人自己的对话。
const scopeKey = !opts.crossChat && /^group:|^\d{6,}$/.test(String(opts.chat || ''))
  ? chatKey(String(opts.chat), opts.aliases)
  : '';
```

这是「她为什么不会把 A 群的事说到 B 群」的全部实现：**只在当前会话是群时过滤**，
群号从归档文件名里来（自描述，不依赖先建对照表）。`crossChat=true` 可关掉，但不建议。

### 7. 忘记：不是删，是「降级 + 说清记不清」

`src/memory/decay.ts`

```ts
export function decayOf(entry, now = Date.now()) {
  const tau = tauDaysFor(entry);
  const base = Math.exp(-Math.max(0, now - decayAnchorOf(entry)) / DAY / tau);
  return clamp01(base + reviewBoostOf(entry));      // 复习底：被碰一次 +0.02，封顶 0.12
}

export function recallFidelity(entry, now) {
  if (isPinnedOrCore(entry)) return 'fresh';        // pinned 或 imp≥70：不许说记不清
  const d = decayOf(entry, now);
  return d >= 0.7 ? 'fresh' : d >= 0.35 ? 'fuzzy' : 'trace';
}
```

三档保真度决定她说话的口径（「记得」/「有点印象」/「只记得有这么回事」），
但**不改检索判据**——话术和排序解耦，否则调语气会把召回调坏。

### 8. 重要度：五因子加权 + 两夜迟滞

`src/memory/imp.ts · importanceFactors()`

```ts
const raw = 0.35 * freq + 0.2 * src + 0.15 * manual + 0.15 * fresh + 0.1 * surprise + 0.05 * l2;
```

- `freq`：真实命中次数（没有 `lastHitAt` 的 hits 打 5 折，防「@我 叫妈妈」靠假 hits 升档）
- `src`：主人 1.0 / 她自己 0.7 / 群友 0.45 / QQA 导入 0.2
- `fresh` / `surprise` / `manual`（pin）/ `l2`（被几条二级命题引用）

升档要**连续两夜达标**（`impStreak`），第一夜绝不升——这就是「shadow 期」。

### 9. 她怎么「自己想起来」

`src/world.ts · autoRecallTick()`

```ts
const evs = host.store.range({ fromCursor: this.watchCursor + 1, limit: 40 });
this.watchCursor = evs[evs.length - 1].cursor;
for (const e of evs) {
  if (e.type !== 'qq.message' && e.type !== 'desktop-pet.message') continue;
  if (Date.now() - this.lastAutoRecallAt < cooldownMs) return;   // 默认 15s 冷却
  …
}
```

两个容易忽略的点：① **Coo 窗口里打字也算**（只认 `qq.message` 时，主人在窗口里说「你还记得吗」她一次都不会被触发）；
② 每 1.5s 轮询一次事件库，不是等消息推送——因为 Coo 的事件接口是游标式的。

### 10. 过滤层：同一个分数，两种用法

`src/memory/filter.ts`

```ts
const verdict =
  score < cfg.archiveBelow ? 'archived'
  : cfg.pendingBelow > 0 && score < cfg.pendingBelow ? 'pending'
  : 'active';
…
// shadow 模式：只打分、只写 filter.jsonl 台账，不改任何 state —— 先跑几天看台账再开闸
if (!fixed && !cfg.shadow) e.state = j.verdict;
```

为什么加它（实测依据）：435 条里 **53.6% 来自群聊**、12% 正文不到 8 字、14.5% 是纯疑问句，
而 208 次回想里 **87.8% 都注入了**——不是想不起来，是**太容易想起来**，想起来的多半是群友闲聊。
分数全由句法/长度/疑问/图片转述/链接/重复这类规则算，零模型；默认 `shadow=true`（只记账），
把 `memory.filter.shadow` 设成 `false` 才真正开闸。

### 11. 治理：不删行，只改状态

`src/memory/store.ts`

```ts
export type EntryState = 'pending' | 'active' | 'rejected' | 'superseded' | 'rolled_back' | 'archived';
export function isActiveEntry(e: Entry): boolean { return e.state === undefined || e.state === 'active'; }
```

「她记错了」的标准修法是 `correct`：新正文生成新版、旧版标 `superseded`；回滚沿版本链往更早走一格，
到最早那版服务端直接返回 `canRollback:false`。导入的条目一律先 `pending`（不参与检索），要人点通过。
**任何治理动作都不物理删行**——旧版都留着可追溯。

### 12. 话题星：零依赖的中文 n-gram 聚类

`src/memory/topics.ts`

```ts
export function semanticTopics(all: Entry[], opts?: { max?: number; minCount?: number }): SemanticTopic[] {
  const max = Math.max(1, Math.min(24, Number(opts?.max) || 14));
  const minCount = Math.max(2, Number(opts?.minCount) || 3);   // 至少 3 条共用才算一个话题
  …
}
```

语义星系从「一条记忆一颗星」变成「一个话题一颗星」：取 fact/habit/preference 区，
抽 2–4 字候选词、踢掉停用词与人名/会话名，按「文档频率 × 词长」挑最多 14 个话题。
**只读视图**：库里的条目一条不动，没进话题的仍在记忆导航里。

### 13. 上下文预算：一个额度，五种出口（0.8.24）

`src/memory/budget.ts`

```ts
export const MEMORY_LIMITS = {
  resident: 1800,        // 常驻块总长
  perRead: 10000,        // 同轮主动读取
  autoBlock: 520,        // 单次自动回想
  autoPerContext: 6000,  // 自动回想+周反思在整个上下文的累计
  readsPerContext: 50000 // 主动读取在整个上下文的累计
};

/** 整块取舍，避免截断铁律使语义反转；重要块优先，装不下就不铺开。 */
export function fitBlocks(blocks: string[], limit: number): string {
  let output = '';
  for (const block of blocks.filter(Boolean)) {
    const next = output ? `${output}\n\n${block}` : block;
    if (next.length <= limit) output = next;
  }
  return output;
}
```

按 **UTF-16 字符**计费，不冒充 token。常驻块按「铁律 → 表达校准 → 近期内容」整块取舍；
主动检索的说话人、时间、出处、前后文、人物表都计入输出预算。单轮额度不足时，原话核对可使用最多 600 字符保底，仍计入上下文累计；上下文额度耗尽返回简短状态说明，不再展开正文。

### 14. 自动回想去重：同一句话不推两次（0.8.24）

`src/memory/budget.ts · recallKey`

```ts
export function recallKey(chat: string, entry: { id: string; text?: string; rev?: number }): string {
  return createHash('sha256').update(JSON.stringify([chat, entry.id, entry.rev ?? 1, entry.text ?? ''])).digest('hex');
}
```

- 只有**实际提交发送**的条目占额度、记 hits；发送失败 `cancelAuto` 释放预占；
- 状态存 `.context-budget.json`（不存正文）：重启恢复，`onHandoffEnded` 清零；
- 状态损坏时把额度视为已耗尽（保守停止自动展开），等上下文交接，而不是悄悄给满额重来。

### 15. 双时间：内容时间 / 事实有效期 / 系统知悉时间（0.8.24）

`src/memory/temporal.ts`

```ts
export function isTemporallyVisible(entry: Entry, query?: TemporalQuery): boolean {
  if (!query || (!Number.isFinite(query.asOf) && !Number.isFinite(query.knownAt))) return true;
  // 未标注时间的历史条目不能被新字段误删，继续作为未定时事实返回。
  const v = validityAt(entry, query.knownAt);
  if (!v) return !entry.validity && !entry.validityHistory?.length;
  return assertionVisible(v, query);
}
```

区间是半开的 `[validFrom, validTo)`，避免边界重复；`knownAt` 从 `validityHistory` 里挑「当时已记录」的快照。
`xingtuan_review action=validity` 负责标注；**没标注的旧条目保持原行为**，不替它猜历史。

### 16. 资格边界：一个出口，所有人共用

`src/memory/eligibility.ts`

```ts
if ((byId.get(String(entry.id))?.length ?? 0) !== 1) reason = 'ambiguous-id';
else if (!isActiveEntry(entry)) reason = 'inactive-state';
else if (options.scope && !entryReadable(entry, ...)) reason = 'scope';
else if (!isTemporallyVisible(entry, options.temporal)) reason = 'temporal';
else {
  const dependency = derivationStatus(entry, entries, byId);
  if (!dependency.usable) reason = `derived:${dependency.reason}`;
  else if (… sourceRefs 不可读 …) reason = 'dependency-scope';
  else if (… sourceRefs 时间不可见 …) reason = 'dependency-temporal';
}
```

`derived.ts` 的 `derivationStatus` 校验每个来源的版本、正文 SHA-256、出处、状态；
来源被更正、拒绝、缺失、跨会话或过期时，派生结论一起排除（`revision-changed` / `text-changed` / `scope-changed` / `source-state` …）。
派生条目在注入里标「派生自述，非原始事实」。

### 17. 注入回执：记录「为什么」，不记录「正文」（0.8.24）

`src/memory/trace.ts`

```ts
export type MemoryReceipt = {
  version: 1; kind: 'memory-injection'; id: string; at: string; turnId: string;
  trigger: 'tool' | 'auto' | 'evidence' | 'months' | 'resident'; scope: string; queryHash: string;
  temporal?: TemporalQuery; decisions: Array<Reference & { stage: string; reason: string; score?: number }>;
  reasonCounts: Record<string, number>; omittedDecisions: number;
  selected: Reference[]; delivered: Reference[]; outputHash: string; chars: number; budget: number;
  delivery: 'empty' | 'blocked' | 'returned' | 'pushed' | 'failed';
  answerUse: 'unknown'; latencyMs: number;
};
```

- 存 `queryHash` 与条目指纹，**不存 query 原文、不存记忆正文**；
- `selected` 与 `delivered` 分开：正文/出处没完整返回就不算完整交付；
- `answerUse` 恒为 `unknown`——回执不冒称模型采纳；
- 决策明细上限 2048 条（超出记 `omittedDecisions`），文件约 8 MiB 轮换，保留一代 `.1`。

---

## 四、为什么这么设计（取舍都写在这）

| 选择 | 代价 | 换来了什么 |
|---|---|---|
| **零依赖、零构建** | 没有生态加持，面板要手写 | clone 下来就能跑；半年后不会「装不上」 |
| **核心零模型**（检索/情绪/重要度全规则；语义兜底可选购） | 召回只有约六成，不会总结因果 | 免费、20~80ms、结果可复现、数据不出本机 |
| **纯文本 JSONL** | 没有索引服务，库大了靠内存 | 可 grep、可手改、可整份搬走、可每天备份 |
| **不删行的降级** | 库里永远留着旧条目 | 不会「忘了就没了」；保真度还能让她说清记不清 |
| **统一预算**（0.8.24） | 注入内容会被截断 | 记忆增长不会线性推高每轮成本 |
| **双时间**（0.8.24） | 需要人/模型显式标注有效期 | 「当时有效」与「现在知道」不再混为一谈 |
| **回执**（0.8.24） | 多写一份日志 | 能回答「为什么没注入」，而不是只看命中率 |

---

## 五、规模和验证

- `src/` **71 个 `.ts`、20,896 行**，其中 `src/memory/` **56 个模块、11,774 行**，`src/panels/` **6 个模块、1,216 行**。`src/world.ts` **4,756 行**，`src/tools.ts` **751 行**。
- `tools/` **55 个 `.mjs`、11,313 行**。手写前端 `dist/webui.js` **4,489 行、249,227 字节**，全文件 `innerHTML` 使用 **0 处**。
- 配置 **4 个顶层组 / 100 个默认叶子项**
- 自检 **178 项**（`node tools/selftest.mjs`），全部在临时目录跑，不碰你的库
- `npm.cmd test` 全量测试 **416 通过**（178 项自检 + 238 项 Node 测试）
- 真实模型端到端：开发集 **16/16**；新增 8 题首次 **6/8**
- 旧 60 题回归：0.8.23 / 0.8.24 改动前后排序 **60/60 一致**

```powershell
node tools\selftest.mjs                       # 178 项
node tools\eval.mjs --set 你的标注.jsonl --memory "<companion>\workspace\memory"
node tools\eval-e2e.mjs --provider-config <本机模型配置>   # 真实模型端到端
node tools\memory-diagnostics.mjs diff a.json b.json      # 只读诊断
```

---

## 六、读完自测

1. **她为什么不会把 A 群的事说到 B 群？** —— 世界层读取资格检查按当前可确认会话隔离，底层 G0 另按归档文件名中的群号过滤；未知或矛盾身份拒绝读取。
2. **她为什么有时说「记不清了」？** —— `recallFidelity` 看衰减值分三档；pinned/imp≥70 永远 fresh。
3. **为什么检索不需要模型？** —— BM25 + 同义扩展 + 图扩散 + 覆盖度重排，全是确定性规则。
4. **新记忆怎么定权重？** —— 与最近 200 条的最大 Jaccard（惊讶度）决定初权，上限 2×。
5. **同一条记忆会被重复入库吗？** —— 不会：id + 内容指纹双去重；先脱敏再算指纹。
6. **数据在哪、能不能带走？** —— 全在 `workspace\memory\` 的纯文本里，整份拷走即可。
7. **记忆再多会不会撑爆上下文？** —— 不会：常驻 1800 / 单次自动回想 520 / 同轮主动读取 10000 / 每上下文主动读取 50000、自动回想 6000；原话核对保底最多 600，仍受上下文累计限制。
8. **为什么同一句话不会被反复推送？** —— `recallKey`（会话 + id + 版本 + 指纹）去重；重启恢复、交接清零。
9. **「当时有效」和「现在知道」怎么分？** —— `temporal.ts` 的 `asOf` / `knownAt`，半开区间 + 知悉快照。
10. **反思能不能当事实证据？** —— 不能：派生条目标「派生自述」，源失效时整条排除。
11. **怎么知道这次为什么没注入？** —— `memory-receipts.jsonl` 里有候选、排除原因、预算与交付。
