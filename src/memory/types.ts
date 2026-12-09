export type EntryLevel = 'normal' | 'important' | 'core';

/**
 * 记忆的治理状态（v0.7.1）。
 *
 * 为什么不用删：`entries.jsonl` 是只追加的，删一行就丢了「她曾经记过什么、为什么不要了」。
 * 所以「这条不作数了」= 改状态，检索只认 `active`，其余全部留在库里可追溯。
 *
 * - `pending`     待审（strict 模式下新抽的候选；不参与检索）
 * - `active`      生效（默认，老数据没有这个字段也等于 active）
 * - `rejected`    拒绝（人看过，明确不要）
 * - `superseded`  被新版替换（纠正会这样：旧版留着，新版接着用）
 * - `rolled_back` 已回滚（恢复成上一版，本版留档）
 * - `archived`    归档（不参与检索，但也不等于错）
 */
export type EntryState = 'pending' | 'active' | 'rejected' | 'superseded' | 'rolled_back' | 'archived';

/** 明确标注的事实有效期及其记录时间。 */
export type FactValidity = {
  validFrom?: string;
  validTo?: string;
  recordedAt?: string;
  key?: string;
  supersedes?: string;
};

export type Entry = {
  id: string;
  text: string;
  t: string;
  region: string;
  tags: string[];
  gua?: number;
  level: EntryLevel | number;
  weight: number;
  valence: number;
  hits: number;
  lastHitAt: string;
  src: {
    file: string; line: number; speaker: string; chat: string;
    speakerId?: string;
    /** qqbot 消息 id（2026-10-30 起保留）：行号会漂，消息 id 不会。 */
    msgId?: string;
    archivedPath?: string;
  };
  dupOf?: string | null;
  invalid?: boolean;
  hidden?: boolean;
  vec?: number[] | null;
  ownerId?: string;
  batch?: string;
  /** 复习回路（touch.ts）：最近一次被「碰」到、被碰过多少次。 */
  lastSeenAt?: string;
  recallCount?: number;
  lastVerifiedAt?: string;
  dupCount?: number;
  dupSources?: string[];
  /**
   * 权重版本（C 批，2026-11-06；口径见 ladder.ts）。
   * - 缺省 / 0：老条目，`weight` 里已经烤进了晋升 ×1.2、自降 ×0.9，原样用；
   * - 2：新条目，`weight` 只存 `base × (1 + 惊讶度)`，晋升与自降每次现算 ——
   *   以后再改权重公式不用回填库（这是「不落盘」真正买到的东西，零迁移）。
   */
  wv?: number;
  /** 重要度（imp.ts 五因子 0~100）与迟滞状态；只改字段不删行，可随时重算。 */
  imp?: number;
  impAt?: string;
  impStreak?: number;
  /** 人工置顶：永远 core、免疫降档、注入时不说「记不清」。 */
  pin?: boolean;
  /**
   * 钩子（A 批，2026-11-06；见 squash.ts）。
   * 「以后看到就能想起这件事」的 1–2 个词，褪到 trace 档时**注入的就是它**。
   * 可选：没有就按规则现抽，抽不出就截原话 —— 所以这个字段是加速缓存，不是前提。
   */
  gist?: string;
  /**
   * 待办约定（B 批，2026-11-06；口径见 promise.ts）。
   * `due` 存在 = 这条是「答应过、还没做」的事；`done` / `cancelled` 必须分开
   * —— 完成了和取消了不是一回事，把后者写成「错过了」等于替她认领过失。
   * 到期落成结论后 `due` **不清**：它还要用来解释「本来定的是几点」。
   */
  due?: string;
  done?: boolean;
  cancelled?: boolean;
  /** 这次约定已经提醒过她的时刻：落盘去重，重启后不重复叫。 */
  remindedAt?: string;
  /** 主动回忆自测连续失败次数（selfrecall.ts）：满 3 次回炉降权。 */
  selfMiss?: number;
  /** 热库标记（consolidate 容量下沉用）：false = 不在热子图。 */
  hot?: boolean;
  /** 时间置信度 0–1：<0.7 时注入要标「时间不确定」（模糊时间词的说法）。 */
  tConf?: number;
  /** 治理状态（v0.7.1）：缺省 = active。见 EntryState。 */
  state?: EntryState;
  /** 第几版（v0.7.1）：纠正一次 +1，原始条目为 1 或缺省。 */
  rev?: number;
  /** 这一版是从哪条纠正来的（旧条目 id）。 */
  correctedFrom?: string;
  /** 被哪条新版替换（旧条目上的指针）。 */
  replacedBy?: string;
  supersededBy?: string;
  supersedes?: string[];
  /** 最近一次治理操作的时间与备注（人看的，不参与检索）。 */
  reviewedAt?: string;
  reviewNote?: string;
  /**
   * 这条链已经回滚过几步（v0.8.12）。
   * 「回滚上一版」要沿链往更早走一格，而不是在两版之间来回跳 —— 指针记在条目上，
   * 回滚出来的新条目 = 上一条的 rbStep + 1（2026-11-01：以前能点成死循环，
   * 一次纠正点了 10 次回滚，长出一串一模一样的 _rb 条目）。
   */
  rbStep?: number;
  /** 派生叙述只允许一层；引用保留当时版本与文字指纹，结论仍未验证。 */
  derivation?: {
    kind: 'reflection' | 'journal'; depth: 1; createdAt: string;
    sourceRefs: Array<{ entryId: string; rev: number; textHash: string; file: string; line: number; chat: string; msgId?: string }>;
    basis: 'selected-primary-materials' | 'unlinked-self-report'; verified: false;
    documentRef?: { file: string; line: number; sha256: string; originalChars: number; storedChars: number };
  };
  /** 可选的事实双时间元数据；缺省时保持旧条目的开放语义。 */
  validity?: FactValidity;
  /** 元数据调整历史；保留当时系统知道的时间线，不覆盖旧快照。 */
  validityHistory?: FactValidity[];
};

type DuplicateBefore = Partial<Pick<Entry, 'state' | 'supersededBy' | 'tags' | 'dupCount' | 'dupSources' | 'text' | 'hits' | 'weight' | 'lastHitAt'>>;

export type DuplicateMergeSnapshot = {
  batchId: string;
  createdAt: string;
  entries: Array<{ id: string; before: DuplicateBefore }>;
  undone?: boolean;
  undoneAt?: string;
};
