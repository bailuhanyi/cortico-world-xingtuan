/**
 * 配置：默认值 + WebUI 的四个配置组（总开关 / 翻唱点歌 / 情绪记录 / 记忆沉淀）。
 *
 * 键名规则沿用 Coo 的约定：配置组里写 `worlds.xingtuan.<点号路径>`，
 * 值直接落在 `data/home/companion/config.json` 的 `worlds.xingtuan` 下面。
 * `x-hot: true` 的项改完即时生效（World 里读的是 `ctx.cfg` 活引用）。
 */
import type { ConfigGroup } from 'cortico/core/config-schema.ts';

export const XINGTUAN_ID = 'xingtuan';

export interface XingTuanConfigSection {
  enabled: boolean;
  /**
   * 翻唱点歌（2026-10-30 换成我们自己的 cover-queue）。
   * 以前的 xingtuan_song 是「B 站搜歌 → ffmpeg 抽音频 → 自己发原曲」，她并不会唱；
   * 现在改成往 cover-queue 下单，由本机 runner 做成她的音色翻唱再发语音条。
   */
  song: {
    enabled: boolean;
    /** cover-queue 目录（runner 盯的那个，里面有 .queue.key 和 runner.lock）。 */
    queueDir: string;
    /** 歌单目录（成品 + index.json）；留空 = 从记忆目录推兄弟目录。 */
    songbookDir: string;
    /** 默认点唱时长（秒）；0 = 整首。 */
    defaultDurSec: number;
    /** 允许的最长时长（秒）；0 = 不限。她点超过这个就按这个截。 */
    maxDurSec: number;
    /** 默认发到哪：private = 私聊主人，same = 发回点歌的那个会话。 */
    sendTo: string;
    /**
     * 面板试听超长歌曲时用的 ffmpeg 路径（可选）。
     * 留空 = 自动找：`XINGTUAN_FFMPEG` 环境变量 > PATH > 剪映最新的 `Apps\<版本>\ffmpeg.exe`。
     */
    ffmpegPath: string;
  };
  /**
   * 情绪记录（2026-10-30 取代被删掉的表情包）：从对话原句里用词典抽情绪 → emotions.jsonl →
   * 算一个「心情」注入提示词，并给星图的「情绪流星」提供节点。零模型调用。
   */
  emotion: {
    enabled: boolean;
    /** 心情半衰（小时）：默认 8，一天后剩 1/8。 */
    halfLifeHours: number;
    /** 只看最近多少小时的情绪（默认 48）。 */
    windowHours: number;
    /** 主导情绪冷却（分钟）：这段时间内不轻易换标签，避免「烦→累→烦」横跳。 */
    labelCooldownMin: number;
    /** 是否把「现在的心情」写进环境提示词（关掉 = 只记录不注入，省 token）。 */
    inject: boolean;
    /**
     * 心情一致召回（AFT mood-congruent recall，2026-10-30 晚）的系数。
     * 0 = 整条通道关掉（排序与 0.5.7 完全一致）；默认 0.1 是「只改近分差」的弱先验
     * （实测 0.2 就会把 30 题回归集 MRR 从 1.000 拉到 0.983）。
     * 心情平静（没有方向）时无论填多少都不参与。
     */
    recallWeight: number;
  };
  memory: {
    enabled: boolean;
    /** 归档落盘目录（建议放在 Coo 的工作区里，她才能自己 list/grep 到）。 */
    dir: string;
    intervalSec: number;
    /** 主人的 QQ 号：填了「主人权重 4.0」才生效；空 = 一律 1.5（不再写死某个人的号）。 */
    ownerId?: string;
    /**
     * 每日备份（2026-10-28 加）：把整份记忆库复制到外置目录，防 Coo 升级/重装/误删。
     * 目录结构 `<dir>\<YYYY-MM-DD>\`，同一天只备份一次，超过 keepDays 的旧快照自动清。
     */
    backup?: {
      enabled: boolean;
      dir: string;
      keepDays: number;
    };
    /** 夜间巩固：把命中数并回去 → 合并重复 / 晋升 / 情绪回归 / 容量下沉（只改字段，不删行）。 */
    consolidate?: {
      enabled: boolean;
      /** 多久跑一次，默认 6 小时。 */
      intervalSec: number;
      /** 每次自审降级最多几条（0 = 关）。默认 0：没被问过的记忆不该被悄悄藏起来。 */
      selfReview: number;
      /** 升/降档判据：true（默认）= imp 五因子 + 两夜迟滞；false = 回滚到老 hits≥4/≥12 阈值。 */
      useImp?: boolean;
      /** 只算 imp 不动 level（观察期，用来先看一周分数） */
      impShadow?: boolean;
      /**
       * 沉底（v0.8.22，2026-11-06）：把「又老、又没被想起过、又已经模糊」的条目
       * 改成 archived —— 不删行、不进检索、面板能看见，`review action=approve` 捞得回来。
       *
       * 为什么要有：`decayOf` 有 0.12 的复习底，所以记忆**永远不会真的消失**，
       * 一条 31.5 天后的记忆会一直挂着「只剩个大概」。库越大，这种半死不活的条目越多。
       * 默认 **关**（宁可先看着，也不要半夜把她的旧事埋了）。
       */
      sink?: {
        enabled: boolean;
        /** 衰减低于这个值才算「该沉了」。默认 0.15（在 trace 档里再往下）。 */
        below: number;
        /** 写龄至少多少天（默认 133 ≈ τ_normal 70 时 decay 掉到 0.15 的天数）。 */
        minAgeDays: number;
        /** true（默认）= 只要被想起过一次就不沉。 */
        requireNeverRecalled: boolean;
      };
    };
    /**
     * 待办约定层（B 批，2026-11-06，口径见 memory/promise.ts）。
     * 「答应过、还没做」的事单列一层：不完成不淡忘、到点提醒、到期摘身份不删条。
     */
    promise?: {
      enabled: boolean;
      /** 到点前主动叫醒她（B3 选了全天唤醒；关掉就只进常驻块，不打扰）。 */
      remind: boolean;
      /** 提前几分钟叫（默认 5）。 */
      leadMinutes: number;
      /** 过点后再等几分钟才判「没去成」（默认 120：够覆盖饭局尾巴，又不拖过夜）。 */
      graceMinutes: number;
    };
    /** 容量闸（2026-10-30）：软上限告警 + 下沉，硬上限停止摄入。 */
    capacity?: {
      enabled: boolean;
      softLimit: number;
      hardLimit: number;
    };
    /**
     * 铁律层（2026-10-30）：`<memory>/rules.md` 一行一条，常驻拼进环境提示词 +
     * 关键词触发提醒。规矩短、跟话题无关，交给检索必然漏，所以单独一层。
     */
    rules?: {
      enabled: boolean;
      /** 自动捕获「以后别/不许/说过了」这类原句到 rules.pending.jsonl（只存不生效） */
      mine: boolean;
    };
    /**
     * 主动回忆自测（2026-10-30，v4 §8）：每晚抽 n 条，用它们自己造查询回查 topK，
     * 失败的条目录 `selfMiss`，满 3 次回炉降权。同时把「自测 x/y」写到面板记忆灯上。
     */
    selfRecall?: {
      enabled: boolean;
      /** 每晚抽几条（默认 5） */
      count: number;
      /** 命中名次上限（默认 3） */
      topK?: number;
    };
    /** 她自己（记忆星团）的 QQ：imp 打分的 src 因子靠它把「她自己说的」和主人/群友分开。空 = 不比。 */
    selfId?: string;
    /** 她在归档/记忆里显示的名字（默认「青」）。只影响她自己那部分，不改群友昵称。 */
    selfName?: string;
    /** 可选外部日记文件路径（`.jsonl`）；留空时不自动读取任何外部文件。 */
    journalFile?: string;
    /**
     * 她自己的话进记忆（2026-11-02）。
     *
     * 以前她的话只进情绪台账、从不归档，所以记忆库里一条「青说的」都没有。
     * 这里只在**值得记**的句子上放行（长句 + 第一人称的判断/决定/承诺/情绪），
     * shadow=true 时只写 `self-say.jsonl` 台账、一条记忆都不写 —— 先看一周量再开闸。
     */
    selfSay?: {
      enabled: boolean;
      shadow: boolean;
      /** 太短的不算（按剥掉表情/图片标记后的核心字符数） */
      minChars: number;
      /** 判分门槛：低于它就只记台账、不进记忆（enforce 时生效） */
      minScore: number;
      /** 连聊天里（默认 QQ 的 qq_send）她发出去的正文也收（2026-11-07；默认开，受 shadow 管） */
      fromRuns?: boolean;
      /** 从哪些工具里取正文，逗号分隔（默认 `qq_send`） */
      tools?: string;
    };
    /**
     * 过滤层（2026-11-01）：入库准入 + 自动注入质量。
     * 打分器在 src/memory/filter.ts，纯本地规则、零模型调用。
     * shadow=true 时只写 filter.jsonl 台账，不改任何 state —— 先看几天再开闸。
     */
    filter?: {
      enabled: boolean;
      shadow: boolean;
      /** 分数低于它 → archived（不进检索，留档可查） */
      archiveBelow: number;
      /** 分数低于它、又没到 archived → pending（人工过了才生效）。0 = 不用待审 */
      pendingBelow: number;
      /** 自动注入质量门槛：最好那条都不到就不注入（0 = 不卡） */
      injectMin: number;
      dropImageDesc: boolean;
      dropLinks: boolean;
      dropBareQuestion: boolean;
      /** 群策略：`群号:skip` 整群不进库、`群号:fade` 只降权，逗号分隔 */
      groupPolicy: string;
    };
    /**
     * 表达校准（2026-10-30）：每轮把「当前人格文件里的表达规则」作为**临时参考**追加进去，
     * 解决「历史台词里的语气把当前人格带偏」。零额外模型调用（不额外触发 LLM 体检）。
     */
    style?: {
      enabled: boolean;
      /** 文件路径；留空 = `<记忆目录>\expression.md` */
      file: string;
      /** 每次最多注入多少字（默认 800 ≈ 500 token）；文件更长就截断 */
      maxChars: number;
    };
    /**
     * 周反思（2026-11-02）：每 N 天唤醒她一次，让她自己写一条反思（`xingtuan_reflect` 落库）。
     * 这条产线原来在「陪伴」世界（memoryEnabled 已关），归一之后就断了 ——
     * 库里只剩 10-31 导入的那 2 条。世界自己没有模型通道，所以是「唤醒 + 她自己写」。
     */
    reflect?: {
      enabled: boolean;
      /** 隔几天一次（默认 7） */
      everyDays: number;
      /** 当天几点之后才唤醒（默认 21，白天不打扰） */
      hour: number;
      /** 唤醒时附上这周最重要的几条素材（默认 8，纯本地挑，不调模型） */
      materialCount: number;
    };
    /** 2026-10-28 新增：记忆召回（entries.jsonl 检索 + 每轮环境块 + 工具） */
    recall: {
      enabled: boolean;
      semanticAuto?: boolean;
      rerankEnabled?: boolean;
      /** 注入块字数上限（≈1.6 字/token，520 字 ≈ 325 token） */
      blockChars: number;
      /** 工具 xingtuan_memory 最多返回几条 */
      topK: number;
      /** 自动回想：收到新消息就查一次（2026-10-28 起） */
      autoInject?: boolean;
      /** 工具检索门槛（旧绝对分口径，自动回想已改用 covMin） */
      minScore?: number;
      cooldownSec?: number;
      minShared?: number;
      echoWindowMin?: number;
      dfMaxCount?: number;
      maxMs?: number;
      crossChat?: boolean;
      /** 多路召回条数（rerank.ts） */
      poolTopK?: number;
      /** 覆盖度门槛：候选覆盖了消息里多少信息量才算命中 */
      covMin?: number;
      /** 每次最多想起来几条 */
      cap?: number;
      /** 召回阶段先剔掉「这条消息自己」 */
      stripEcho?: boolean;
      /** 工具 xingtuan_memory 的覆盖度门槛（比自动回想松，因为是她主动查） */
      toolCovMin?: number;
      /** 「谁问的」人物表门槛（更低，为了把人凑齐） */
      whoCovMin?: number;
      /** 召回结果是否带前后各一句（默认带） */
      contextLines?: boolean;
      /**
       * 说法扩展（2026-10-30）：同一件事换个说法也能查到。
       * 零 token 纯规则：同义表 + 代词还原 + 去虚词，每路单独检索再重排。
       */
      expand?: {
        enabled: boolean;
        /** 每轮最多扩展几路（默认 3，上限 8） */
        maxVariants: number;
      };
      /** 复习回路（2026-10-30）：这句话碰到哪几条就刷那几条的 lastSeenAt / recallCount。 */
      touch?: {
        enabled: boolean;
        /** 一次最多碰几条（默认 5） */
        maxTouch: number;
      };
      /** 回想保真度提示（2026-10-30）：老到只剩印象的条目，注入时加「我记得好像」这类措辞建议。 */
      fidelity?: boolean;
    };
    /**
     * 出处存档（2026-10-31，v0.7.0）：把归档里的原始流水行另存一份到 governance.db，
     * 并按「命题 → 原文行」钉住。md 被改写/轮转后，原话仍然查得到。
     * 只存不查：不参与召回，所以不影响任何召回成绩。
     */
    evidence?: {
      enabled: boolean;
      /** 存档保留多少天（按归档日期；0 = 不清理） */
      keepDays: number;
      /** 存档最多多少行（先删最老且没被记忆引用的；0 = 不限） */
      maxRows: number;
    };
    /**
     * 治理（2026-10-31，v0.7.1）：状态机 + 纠正 + 回滚 + 导出。
     * 默认 `auto`：新记忆直接生效（保留回滚）—— 桌宠上「每条都等人点」等于她不记事。
     */
    review?: {
      enabled: boolean;
      mode: 'auto' | 'strict';
    };
  };
}


import {
  DEFAULT_MEMORY_DIR,
  DEFAULT_QUEUE_DIR,
  DEFAULT_SONGBOOK_DIR,
} from './paths.ts';

export const XINGTUAN_DEFAULTS: XingTuanConfigSection = {
  enabled: true,
  song: {
    enabled: true,
    queueDir: DEFAULT_QUEUE_DIR,
    songbookDir: DEFAULT_SONGBOOK_DIR,
    defaultDurSec: 45,
    maxDurSec: 300,
    sendTo: 'same',
    ffmpegPath: '',
  },
  emotion: {
    enabled: true,
    halfLifeHours: 8,
    windowHours: 48,
    labelCooldownMin: 40,
    inject: true,
    recallWeight: 0.1,
  },
  memory: {
    enabled: true,
    dir: DEFAULT_MEMORY_DIR,
    intervalSec: 120,
    ownerId: '',
    selfId: '',
    selfName: '青',
    journalFile: '',
    // 她自己的话：默认直接保存（shadow=false），需要观察时可手动打开试运行
    selfSay: { enabled: true, shadow: false, minChars: 12, minScore: 45, fromRuns: true, tools: 'qq_send' },
    style: { enabled: true, file: '', maxChars: 800 },
    backup: { enabled: true, dir: '', keepDays: 30 },
    evidence: { enabled: true, keepDays: 365, maxRows: 200000 },
    review: { enabled: true, mode: 'auto' },
    consolidate: { enabled: true, intervalSec: 6 * 3600, selfReview: 0, useImp: true, impShadow: false, sink: { enabled: false, below: 0.15, minAgeDays: 133, requireNeverRecalled: true } },
    capacity: { enabled: true, softLimit: 8000, hardLimit: 12000 },
    // 待办约定（B 批）：默认开；remind 也可以一键关成「只进常驻块，不打扰」。
    promise: { enabled: true, remind: true, leadMinutes: 5, graceMinutes: 120 },
    rules: { enabled: true, mine: true },
    selfRecall: { enabled: true, count: 5, topK: 3 },
    filter: { enabled: true, shadow: true, archiveBelow: 28, pendingBelow: 0, injectMin: 45, dropImageDesc: true, dropLinks: true, dropBareQuestion: false, groupPolicy: '' },
    reflect: { enabled: true, everyDays: 7, hour: 21, materialCount: 8 },
    recall: {
      enabled: true,
      semanticAuto: false,
      rerankEnabled: false,
      blockChars: 520,
      topK: 3,
      autoInject: true,
      minScore: 0.3,
      cooldownSec: 15,
      minShared: 2,
      echoWindowMin: 10,
      dfMaxCount: 8,
      maxMs: 300,
      crossChat: false,
      poolTopK: 12,
      covMin: 0.25,
      cap: 2,
      stripEcho: true,
      toolCovMin: 0.18,
      whoCovMin: 0.12,
      contextLines: true,
      expand: { enabled: true, maxVariants: 3 },
      touch: { enabled: true, maxTouch: 5 },
      fidelity: true,
      /**
       * τ（半衰期天数）按 imp 分档。口诀：**清楚天数 = τ × 0.3567**（fresh 阈值 0.70）。
       * normal 70 → 清楚 25 天、只剩印象 73.5 天（对齐 cortico-world-memory-weight 的自动卡）。
       */
      tauDays: { core: 365, important: 90, normal: 70 },
    },
  },
};

export function xingtuanConfigGroups(): ConfigGroup[] {
  const at = (key: string): string => `worlds.${XINGTUAN_ID}.${key}`;
  return [
    {
      id: `world:${XINGTUAN_ID}.main`,
      owner: `world:${XINGTUAN_ID}`,
      schema: {
        type: 'object',
        title: '记忆星团总开关',
        properties: {
          [at('enabled')]: {
            type: 'boolean',
            title: '开启记忆星团',
            description: '默认开启，提供记忆、心情和点歌等功能。关闭后，她无法使用这些工具，也不会自动保存对话、回想往事或定期反思。',
            'x-hot': true,
          },
        },
      },
    },
    {
      id: `world:${XINGTUAN_ID}.song`,
      owner: `world:${XINGTUAN_ID}`,
      schema: {
        type: 'object',
        title: '点歌与翻唱',
        properties: {
          [at('song.enabled')]: {
            type: 'boolean',
            title: '开启翻唱点歌',
            description: '默认开启，她可以用自己的音色翻唱歌曲，并把成品发成语音消息，通常需要等两三分钟。关闭后她无法点歌。',
            'x-hot': true,
          },
          [at('song.queueDir')]: {
            type: 'string',
            title: '翻唱任务保存位置',
            description: '填写翻唱程序接收任务的文件夹，必须与翻唱程序的设置一致。默认使用工作区中的翻唱任务文件夹，一般不用改。',
            'x-hot': false,
          },
          [at('song.songbookDir')]: {
            type: 'string',
            title: '歌曲成品保存位置',
            description: '填写翻唱成品和歌单所在的文件夹，歌曲库会从这里读取。留空时会根据记忆保存位置自动查找。',
            'x-hot': false,
          },
          [at('song.defaultDurSec')]: {
            type: 'number',
            title: '默认唱多久（秒）',
            description: '没有指定时长时，默认截取 45 秒副歌。填 0 表示默认唱整首。',
            minimum: 0,
            maximum: 300,
            'x-hot': true,
          },
          [at('song.maxDurSec')]: {
            type: 'number',
            title: '一首歌最多唱多久（秒）',
            description: '默认最多 300 秒，超过的部分会截掉，避免制作时间过长。填 0 表示不限制。',
            minimum: 0,
            maximum: 3600,
            'x-hot': true,
          },
          [at('song.sendTo')]: {
            type: 'string',
            title: '歌曲发到哪里',
            description: '默认发回点歌的聊天，也可以选择始终私聊发给主人。希望群里点的歌也只发给自己时，再改为私聊。',
            enum: ['same', 'private'],
            'x-hot': true,
          },
          [at('song.ffmpegPath')]: {
            type: 'string',
            title: '音频压缩程序位置（可不填）',
            description: '试听较大的歌曲前，会先压缩音频以加快播放。默认留空并自动查找压缩程序，找不到时再填写程序位置。',
            'x-hot': false,
          },
        },
      },
    },
    {
      id: `world:${XINGTUAN_ID}.emotion`,
      owner: `world:${XINGTUAN_ID}`,
      schema: {
        type: 'object',
        title: '心情与情绪',
        properties: {
          [at('emotion.enabled')]: {
            type: 'boolean',
            title: '记录聊天中的情绪',
            description: '默认开启，根据聊天中的情绪词记录感受，并估算现在的心情。这一步在本机完成，不额外调用模型。',
            'x-hot': true,
          },
          [at('emotion.inject')]: {
            type: 'boolean',
            title: '让她知道现在的心情',
            description: '默认开启，让她回复时参考当前心情。关闭后仍会记录情绪，但不会把心情提供给她。',
            'x-hot': true,
          },
          [at('emotion.halfLifeHours')]: {
            type: 'number',
            title: '情绪多久淡一半（小时）',
            description: '默认每过 8 小时，旧情绪对心情的影响减半。调小后情绪消退更快，心情更看重当下。',
            minimum: 0.5,
            maximum: 168,
            'x-hot': true,
          },
          [at('emotion.windowHours')]: {
            type: 'number',
            title: '心情参考最近几小时',
            description: '默认只参考最近 48 小时的情绪。更早的情绪仍有记录，但不再影响现在的心情。',
            minimum: 1,
            maximum: 720,
            'x-hot': true,
          },
          [at('emotion.labelCooldownMin')]: {
            type: 'number',
            title: '心情至少保持多久（分钟）',
            description: '默认 40 分钟内不轻易更换主要心情，避免一会儿烦、一会儿累。觉得心情变化太慢时可以调小。',
            minimum: 0,
            maximum: 1440,
            'x-hot': true,
          },
          [at('emotion.recallWeight')]: {
            type: 'number',
            title: '心情对回忆的影响程度',
            description: '默认 0.1，让她稍微更容易想起与当前心情相近的事，心情平静时不起作用。填 0 可关闭，数值越大影响越明显。',
            minimum: 0,
            maximum: 0.5,
            'x-hot': true,
          },
        },
      },
    },
    {
      id: `world:${XINGTUAN_ID}.memory`,
      owner: `world:${XINGTUAN_ID}`,
      schema: {
        type: 'object',
        title: '聊天记录与记忆',
        properties: {
          [at('memory.enabled')]: {
            type: 'boolean',
            title: '保存聊天记录',
            description: '默认开启，按日期和聊天分别保存新消息，方便她以后查阅。保存过程在本机完成，不额外调用模型。',
            'x-hot': true,
          },
          [at('memory.dir')]: {
            type: 'string',
            title: '聊天记录保存位置',
            description: '默认保存在工作区的记忆文件夹中。建议放在她能访问的工作区内，搬动记录时再修改。',
            'x-hot': false,
          },
          [at('memory.intervalSec')]: {
            type: 'number',
            title: '隔多久保存一次（秒）',
            description: '默认每 120 秒检查并保存新消息。调小能更快保存，但会更频繁地读写磁盘。',
            minimum: 30,
            maximum: 3600,
            'x-hot': true,
          },
          [at('memory.ownerId')]: {
            type: 'string',
            title: '主人的聊天账号（可不填）',
            description: '默认留空，对所有人说的话一视同仁。填写后会更重视主人说的话，想让她优先记住自己的话时可以填写。',
            'x-hot': false,
          },
          [at('memory.selfId')]: {
            type: 'string',
            title: '她自己的聊天账号（可不填）',
            description: '用于区分她自己说的话和其他人说的话。默认留空并按昵称识别，认错人时建议填写她的账号。',
            'x-hot': false,
          },
          [at('memory.selfName')]: {
            type: 'string',
            title: '她在记忆中使用的名字',
            description: '她自己的话保存为记忆时，会用这里的名字标注说话人。一般保留默认名字，想换称呼时再改。',
            'x-hot': false,
          },
          [at('memory.journalFile')]: {
            type: 'string',
            title: '外部日记文件路径（选填）',
            description: '如需把外部 jsonl 日记导入记忆库，请在此显式填写文件绝对路径；留空时不自动探测或读取其他插件目录。',
            'x-hot': false,
          },
          [at('memory.selfSay.enabled')]: {
            type: 'boolean',
            title: '记住她自己说过的话',
            description: '默认开启，会挑选她说过的想法、决定、承诺和感受，忽略简单寒暄和应答。试运行开启时只记录筛选结果，不正式保存为记忆。',
            'x-hot': true,
          },
          [at('memory.selfSay.shadow')]: {
            type: 'boolean',
            title: '【记住她的话】先试运行（只记录不保存）',
            description: '默认关闭，会直接保存她说的值得记住的话。开启后进入试运行，只记录哪些话值得记住以及原因，不会正式保存为记忆。',
            'x-hot': true,
          },
          [at('memory.selfSay.minChars')]: {
            type: 'number',
            title: '至少多少字才考虑记住',
            description: '默认至少 12 字，表情和图片标记不算字数。想多保留短句时可以调小，但也更容易收进简单应答。',
            minimum: 4,
            maximum: 200,
            'x-hot': true,
          },
          [at('memory.selfSay.minScore')]: {
            type: 'number',
            title: '值得记住的最低分',
            description: '默认 45 分，会根据话的内容和长度判断是否值得记住。调高会收得更少、更严格，调低会保留更多话。',
            minimum: 0,
            maximum: 100,
            'x-hot': true,
          },
          [at('memory.selfSay.fromRuns')]: {
            type: 'boolean',
            title: '也收集她发出的聊天消息',
            description: '默认开启，除了桌宠气泡，也会从发送记录中挑选她说过的值得记住的话。试运行开启时仍只记录筛选结果，不正式保存为记忆。',
            'x-hot': true,
          },
          [at('memory.selfSay.tools')]: {
            type: 'string',
            title: '从哪些发送工具收集聊天',
            description: '默认使用已填写的聊天发送工具，通常不用改。接入其他聊天渠道时，填写对应工具名称，多个名称用英文逗号隔开，工具需支持发送文字正文。',
            'x-hot': false,
          },
          [at('memory.reflect.enabled')]: {
            type: 'boolean',
            title: '定期请她写反思',
            description: '默认开启，到时间会提醒她回顾近期的重要记忆，写一条自己的感想。是否写、写什么由她决定。',
            'x-hot': true,
          },
          [at('memory.reflect.everyDays')]: {
            type: 'number',
            title: '隔几天提醒一次反思',
            description: '默认每 7 天提醒一次。想让她更常回顾近况时可以调小。',
            minimum: 1,
            maximum: 30,
            'x-hot': true,
          },
          [at('memory.reflect.hour')]: {
            type: 'number',
            title: '几点之后提醒反思',
            description: '默认 21 点以后，且已满设定的间隔天数，才会提醒她反思。可以改成适合自己的时间。',
            minimum: 0,
            maximum: 23,
            'x-hot': true,
          },
          [at('memory.reflect.materialCount')]: {
            type: 'number',
            title: '反思时参考几条记忆',
            description: '默认挑选 8 条近期重要记忆供她参考。调大能提供更多素材，但她要读的内容也更多。',
            minimum: 3,
            maximum: 20,
            'x-hot': false,
          },
          [at('memory.style.enabled')]: {
            type: 'boolean',
            title: '按当前设定说话',
            description: '默认开启，每次回复前提醒她遵守当前的说话方式，减少旧聊天语气的影响。没有设置表达规则时不会生效。',
            'x-hot': true,
          },
          [at('memory.style.file')]: {
            type: 'string',
            title: '说话方式说明文件',
            description: '默认留空，使用记忆文件夹中的说话方式说明。可以指定自己的文字文件，修改内容后下次回复就会参考。',
            'x-hot': false,
          },
          [at('memory.backup.enabled')]: {
            type: 'boolean',
            title: '每天备份全部记忆',
            description: '默认开启，但需要先填写备份位置，才会每天复制一份完整记忆。升级、重装或误删后，可以用备份恢复。',
            'x-hot': true,
          },
          [at('memory.backup.dir')]: {
            type: 'string',
            title: '备份保存在哪里',
            description: '默认留空，不会自动备份。填写后会按日期分别保存，建议选择另一块磁盘上的文件夹。',
            'x-hot': true,
          },
          [at('memory.backup.keepDays')]: {
            type: 'number',
            title: '备份保留多少天',
            description: '默认保留 30 天，超过期限的旧日期备份文件夹会自动删除。填 0 表示不自动清理。',
            minimum: 0,
            maximum: 3650,
            'x-hot': true,
          },
          [at('memory.evidence.enabled')]: {
            type: 'boolean',
            title: '另存一份记忆的原话',
            description: '默认开启，为记忆保留对应的聊天原话，方便以后核对出处。即使聊天记录文件后来被改动，仍然能查看当时的原话。',
            'x-hot': true,
          },
          [at('memory.evidence.keepDays')]: {
            type: 'number',
            title: '原话保留多少天',
            description: '默认保留 365 天，过期后只清理没有被记忆引用的原话。被引用的原话一直保留，填 0 表示不按天数清理。',
            minimum: 0,
            maximum: 3650,
            'x-hot': false,
          },
          [at('memory.evidence.maxRows')]: {
            type: 'number',
            title: '最多保存多少行原话',
            description: '默认最多 200000 行，超过后优先删除最早且没有被记忆引用的原话。填 0 表示不限行数，被引用的原话始终保留。',
            minimum: 0,
            maximum: 2000000,
            'x-hot': false,
          },
          [at('memory.review.enabled')]: {
            type: 'boolean',
            title: '允许她管理和修改记忆',
            description: '默认开启，让她可以审核、纠正、恢复旧版和导出记忆。关闭后她无法使用记忆管理工具，但你仍能在面板操作和查看历史。',
            'x-hot': true,
          },
          [at('memory.review.mode')]: {
            type: 'string',
            title: '新记忆是否需要先审核',
            description: '默认直接生效，需要时可以恢复旧版。选择先审核后，新记忆会进入待审核列表，你手动通过后她才能想起。',
            enum: ['auto', 'strict'],
            'x-hot': true,
          },
          [at('memory.consolidate.enabled')]: {
            type: 'boolean',
            title: '定期整理记忆',
            description: '默认开启，每 6 小时整理一次记忆，合并重复内容并更新重要程度。只整理和更新，不会删除整条记忆。',
            'x-hot': true,
          },
          [at('memory.consolidate.intervalSec')]: {
            type: 'number',
            title: '隔多久整理一次（秒）',
            description: '默认每 21600 秒整理一次，也就是 6 小时。',
            minimum: 300,
            maximum: 86400,
            'x-hot': true,
          },
          [at('memory.consolidate.selfReview')]: {
            type: 'number',
            title: '每次隐藏多少条很久没用的记忆',
            description: '默认 0，不自动隐藏从未被想起的记忆。调高后，每次整理都会降低并隐藏指定数量的这类记忆。',
            minimum: 0,
            maximum: 20,
            'x-hot': false,
          },
          [at('memory.selfRecall.enabled')]: {
            type: 'boolean',
            title: '每天检查记忆是否找得到',
            description: '默认开启，每晚抽查几条记忆，看她之后能否想起来。连续三次找不到的记忆会降低重要程度，但不会删除。',
            'x-hot': true,
          },
          [at('memory.selfRecall.count')]: {
            type: 'number',
            title: '每晚检查几条记忆',
            description: '默认检查 5 条。调大能检查更多记忆，但每次检查所需时间也会增加。',
            minimum: 1,
            maximum: 20,
            'x-hot': false,
          },
          [at('memory.filter.enabled')]: {
            type: 'boolean',
            title: '筛选新记忆',
            description: '默认开启，根据内容筛掉不适合记住的话，也可以把拿不准的内容留待审核。关闭后，新记忆不会经过这些筛选。',
            'x-hot': true,
          },
          [at('memory.filter.shadow')]: {
            type: 'boolean',
            title: '先试运行（只记录不拦截）',
            description: '默认开启，只记录筛选结果，不会拦截或隐藏任何记忆。确认筛选合适后，关闭试运行即可正式开始筛选。',
            'x-hot': true,
          },
          [at('memory.filter.archiveBelow')]: {
            type: 'number',
            title: '低于几分只保存不让她回想',
            description: '默认 28 分，低于此分的内容只保存起来，之后她不会主动想起。提高分数会让更多内容暂时不参与回忆。',
            minimum: 0,
            maximum: 100,
            'x-hot': true,
          },
          [at('memory.filter.pendingBelow')]: {
            type: 'number',
            title: '低于几分需要你审核',
            description: '默认 0，不额外送去审核。提高分数会让更多记忆先放进待审核列表，等你检查通过后才会生效；不确定时建议保留默认值。',
            minimum: 0,
            maximum: 100,
            'x-hot': true,
          },
          [at('memory.filter.injectMin')]: {
            type: 'number',
            title: '自动提供记忆的最低分',
            description: '默认 45 分，只有分数达到要求的记忆才会自动提供给她参考。调低会提供更多内容，填 0 表示不按分数筛选。',
            minimum: 0,
            maximum: 100,
            'x-hot': true,
          },
          [at('memory.filter.dropImageDesc')]: {
            type: 'boolean',
            title: '减少图片内容进入记忆',
            description: '默认开启，会降低对图片的自动描述被保存和想起的机会。希望更常记住图片描述时可以关闭。',
            'x-hot': true,
          },
          [at('memory.filter.dropLinks')]: {
            type: 'boolean',
            title: '减少网址进入记忆',
            description: '默认开启，只有网址的消息会被少记一些，附带文字的链接影响较小。希望网址也能正常被记住时可以关闭。',
            'x-hot': true,
          },
          [at('memory.filter.dropBareQuestion')]: {
            type: 'boolean',
            title: '减少问题句进入记忆',
            description: '默认关闭，私聊中的问题可能是约定，不会因为只是问题就少记。开启后问题会更少被记住，适合想筛掉一般提问时使用。',
            'x-hot': true,
          },
          [at('memory.filter.groupPolicy')]: {
            type: 'string',
            title: '指定群聊的记忆规则',
            description: '默认留空，不对群聊另设规则。可以填写群号和规则，用英文逗号分隔；可让指定群的消息不保存，或少记一些。',
            'x-hot': true,
          },
          [at('memory.recall.enabled')]: {
            type: 'boolean',
            title: '让她查询相关记忆',
            description: '默认开启，回复时会提供相关记忆，也允许她主动查询以前的事。关闭后她无法自动回想或使用记忆查询功能。',
            'x-hot': true,
          },
          [at('memory.recall.blockChars')]: {
            type: 'number',
            title: '每次回复最多参考多少字',
            description: '默认最多 520 字的记忆会提供给她参考。调高能提供更多内容，但回复时需要处理的信息也会更多。',
            minimum: 100,
            maximum: 960,
            'x-hot': true,
          },
          [at('memory.recall.topK')]: {
            type: 'number',
            title: '主动查询最多返回几条记忆',
            description: '默认最多返回 3 条相关记忆。需要一次查看更多结果时可以调高。',
            minimum: 1,
            maximum: 8,
            'x-hot': true,
          },
          [at('memory.recall.autoInject')]: {
            type: 'boolean',
            title: '自动找出和新消息有关的记忆',
            description: '默认开启，收到新消息后会自动查找并提供相关旧记忆，不必等她主动查询。关闭后需要她自己使用记忆查询功能。',
            'x-hot': true,
          },
          [at('memory.recall.semanticAuto')]: {
            type: 'boolean',
            title: '用智能语义理解查找记忆',
            description: '默认关闭。开启后不只查找相同词语，也会尝试理解意思相近的话，帮助找到换种说法表达的旧记忆。',
            'x-hot': true,
          },
          [at('memory.recall.rerankEnabled')]: {
            type: 'boolean',
            title: '更仔细地挑选相关记忆',
            description: '默认关闭。开启后会使用本机的智能模型比较候选记忆和聊天内容，挑出更相关的结果；需要重启后才会生效。',
            'x-hot': false,
          },
          [at('memory.recall.minScore')]: {
            type: 'number',
            title: '主动查询的相似程度要求',
            description: '默认 0.30，只影响她主动查询记忆时的相似程度要求。调高会让结果更严格，自动回想由其他条件决定。',
            minimum: 0,
            maximum: 1,
            'x-hot': true,
          },
          [at('memory.recall.cooldownSec')]: {
            type: 'number',
            title: '两次自动回想至少间隔多久（秒）',
            description: '默认间隔 15 秒，避免群聊消息过多时每条都触发一次回想。',
            minimum: 3,
            maximum: 120,
            'x-hot': true,
          },
          [at('memory.recall.minShared')]: {
            type: 'number',
            title: '至少有几个相同线索才提供记忆',
            description: '默认需要 2 个共同线索。调高会减少不相关的回想，调低会让她更容易想起更多内容。',
            minimum: 1,
            maximum: 6,
          },
          [at('memory.recall.echoWindowMin')]: {
            type: 'number',
            title: '忽略刚说过的话（分钟）',
            description: '默认忽略最近 10 分钟在同一聊天中说过的话，避免把刚刚的消息当成旧记忆再重复一遍。',
            minimum: 0,
            maximum: 120,
          },
          [at('memory.recall.dfMaxCount')]: {
            type: 'number',
            title: '常见词出现在多少条记忆后不再作线索',
            description: '默认 8 条。像「现在」「可以」这类经常出现的词会被忽略，避免她只凭常见词想起不相关的事。',
            minimum: 1,
            maximum: 200,
          },
          [at('memory.recall.crossChat')]: {
            type: 'boolean',
            title: '允许在不同聊天间联想',
            description: '默认关闭，群聊只会参考本群记忆，避免把私聊或其他群的内容带进来。需要跨聊天查找旧事时再开启。',
          },
          [at('memory.recall.poolTopK')]: {
            type: 'number',
            title: '查找时先检查多少条候选',
            description: '默认检查 12 条候选记忆，再挑出更符合聊天内容的结果。调大会多检查一些，但查找会稍慢。',
            minimum: 4,
            maximum: 40,
          },
          [at('memory.recall.covMin')]: {
            type: 'number',
            title: '内容至少多相似才提供记忆',
            description: '默认 0.25，聊天中的线索要与记忆相符到一定程度才会提供给她。调低会想起更多内容但可能不相关，调高则更谨慎。',
            minimum: 0.05,
            maximum: 0.9,
            'x-hot': true,
          },
          [at('memory.recall.cap')]: {
            type: 'number',
            title: '每次自动提供几条记忆',
            description: '默认最多提供 2 条，避免旧记忆占用过多回复空间。需要提供更多内容时可以调高。',
            minimum: 1,
            maximum: 5,
            'x-hot': true,
          },
          [at('memory.recall.toolCovMin')]: {
            type: 'number',
            title: '主动查询记忆的相似程度要求',
            description: '默认 0.18，比自动回想宽松一些。她主动查找时会提供更多可能相关的线索。',
            minimum: 0.05,
            maximum: 0.9,
          },
          [at('memory.recall.whoCovMin')]: {
            type: 'number',
            title: '查找提过某件事的人',
            description: '默认 0.12。她问是谁问过或说过某件事时，会帮忙找出提到这件事的人以及时间。',
            minimum: 0.05,
            maximum: 0.6,
          },
          [at('memory.recall.contextLines')]: {
            type: 'boolean',
            title: '回想时附上前后聊天内容',
            description: '默认开启，每条记忆会附上前后各一句，以及说话人和时间，方便了解当时的来龙去脉。关闭后只提供记住的内容。',
          },
          [at('memory.recall.stripEcho')]: {
            type: 'boolean',
            title: '避免把刚收到的消息当成旧记忆',
            description: '默认开启，查找记忆时会忽略眼前这条消息，避免把别人刚说的话当成以前发生过的事。',
          },
          [at('memory.recall.maxMs')]: {
            type: 'number',
            title: '查找记忆最多花多久（毫秒）',
            description: '默认最多查找 300 毫秒，避免回复等待太久。超时后会保留已找到的结果继续回复。',
            minimum: 50,
            maximum: 3000,
            'x-hot': true,
          },
          // —— 2026-10-30 从记忆星团 1.0 采纳的四组 ——
          [at('memory.consolidate.useImp')]: {
            type: 'boolean',
            title: '根据内容重要程度整理记忆',
            description: '默认开启，根据记忆被提及的次数、是谁说的、是否标记和内容新旧等因素决定重要程度，连续两次整理达标后才提高等级。关闭后会改用较简单的旧方法。',
            'x-hot': true,
          },
          [at('memory.consolidate.impShadow')]: {
            type: 'boolean',
            title: '先观察重要程度，不调整等级',
            description: '默认关闭。开启后会计算并显示重要程度，但不会调整记忆等级，适合先观察分数是否合理。',
          },
          [at('memory.capacity.enabled')]: {
            type: 'boolean',
            title: '限制记忆总量',
            description: '默认开启，到达较低上限时提醒并整理旧记忆，达到较高上限时停止保存新记忆。可在下面设置提醒和停止保存的条数。',
            'x-hot': true,
          },
          [at('memory.capacity.softLimit')]: {
            type: 'number',
            title: '开始提醒和整理的条数',
            description: '默认 8000 条，达到后会提醒并开始整理旧记忆。调整前请考虑可用存储空间。',
            minimum: 100,
            maximum: 100000,
          },
          [at('memory.capacity.hardLimit')]: {
            type: 'number',
            title: '停止保存新记忆的条数',
            description: '默认 12000 条，达到后不再保存新记忆，但仍可整理已有记忆。这里的数值不能低于上面的提醒条数。',
            minimum: 100,
            maximum: 200000,
          },
          [at('memory.rules.enabled')]: {
            type: 'boolean',
            title: '让她一直记住重要规矩',
            description: '默认开启，把你写下的规矩一直提供给她参考，不必等她回想起来。适合放重要的长期要求，详细说明请查看帮助文档。',
            'x-hot': true,
          },
          [at('memory.rules.mine')]: {
            type: 'boolean',
            title: '自动收集规矩建议',
            description: '默认开启，会把聊天中提到的规矩保存为待审核建议，不会直接改变她的行为。需要你确认并添加后，规矩才会生效。',
          },
          [at('memory.recall.expand.enabled')]: {
            type: 'boolean',
            title: '查找意思相近的说法',
            description: '默认开启，即使聊天和记忆中使用了不同说法，也会尝试找到同一件事。关闭后只查找更接近原话的内容。',
            'x-hot': true,
          },
          [at('memory.recall.expand.maxVariants')]: {
            type: 'number',
            title: '每次尝试几种不同说法',
            description: '默认尝试 3 种说法，最多 8 种。调高可能找到更多记忆，但查找会慢一些。',
            minimum: 0,
            maximum: 8,
          },
          [at('memory.recall.touch.enabled')]: {
            type: 'boolean',
            title: '想起后延长记忆保留',
            description: '默认开启，每次想起一件事，都会把它重新标记为近期记忆，让常用的记忆不容易被逐渐淡忘。',
            'x-hot': true,
          },
          [at('memory.recall.touch.maxTouch')]: {
            type: 'number',
            title: '每次最多更新几条记忆',
            description: '默认最多更新 5 条刚想起的记忆。调高会同时更新更多记忆，但一般不需要一次更新太多。',
            minimum: 1,
            maximum: 20,
          },
          [at('memory.recall.fidelity')]: {
            type: 'boolean',
            title: '提醒她谨慎描述模糊的回忆',
            description: '默认开启，记忆只剩模糊印象时，会提醒她用「我记得好像」等说法，避免把不确定的事说成事实。',
          },
        },
      },
    },
  ];
}

