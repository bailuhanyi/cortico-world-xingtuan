# 换机器 / 迁移 / 恢复记忆

> 记忆是纯文本，全在一个目录里，**复制粘贴就能搬**。但有三件事必须先做对：
> 关掉 Coo、保持目录结构、搬完核对条数。

---

## 1. 记忆到底存在哪

| 位置 | 是什么 |
|---|---|
| `<companion>\workspace\memory\` | **记忆库本体**（下面这些都是） |
| `...\memory\entries.jsonl` | 一行一条记忆（正文 / 时间 / 说话人 / 出处 / 权重 / 情绪价 / 治理状态） |
| `...\memory\governance.db` | 出处存档：原文流水、命题→原文的钉子、版本历史、审核日志（node:sqlite） |
| `...\memory\exports\` | 导出的记忆快照（`.sqlite` / `.md`，0.7.2 可以直接导回来） |
| `...\memory\emotions.jsonl` | 情绪台账（谁的、什么词、±几分、原句、文件:行号） |
| `...\memory\edges.jsonl` | 记忆之间的边（同一时段 / 同一话题），检索扩散用 |
| `...\memory\entries.hits.jsonl` / `.hits.json` | 命中记录（「这条被想起过几次」） |
| `...\memory\retrieve.jsonl` | 检索日志（谁问了什么、命中哪几条）——嫌隐私可删 |
| `...\memory\selfrecall.jsonl` | 她自己的「主动回想」记录 |
| `...\memory\<YYYY-MM-DD>\*.md` | 那天的群聊/私聊归档（记忆就是从这儿抽的） |
| `...\memory\.ingest-state.json` | 增量抽取游标（已经抽到哪个文件、多少字节） |
| `...\memory\.chat-alias.json` | 会话名 ↔ 群号对照 |
| `...\memory\.capacity.json` | 容量闸状态 |
| `...\memory\expression.md` | 表达校准（她"该怎么说"的规则，可选） |
| `<companion>\data\xingtuan-archive.json` | 归档游标（事件库 → md 的进度） |
| `backup.dir`（默认空，需自行配置） | 配置后每日整份快照，一天一个 `<YYYY-MM-DD>\` |

`companion` = `<Coo>\data\home\companion`。

---

## 2. 换机器（完整搬家）

**前提：两台机器都完全退出 Coo。**

```powershell
# 旧机器：整份复制（含隐藏文件！）
robocopy "<旧Coo>\data\home\companion\workspace\memory" "D:\迁移\memory" /E /COPY:DAT
Copy-Item "<旧Coo>\data\home\companion\data\xingtuan-archive.json" "D:\迁移\" -Force

# 新机器：贴回去（新 Coo 至少启动过一次、装好记忆星团并退出）
robocopy "D:\迁移\memory" "<新Coo>\data\home\companion\workspace\memory" /E /COPY:DAT
Copy-Item "D:\迁移\xingtuan-archive.json" "<新Coo>\data\home\companion\data\" -Force
```

> 用 `robocopy /E` 或 `Copy-Item -Recurse`，**别用会丢隐藏文件的复制方式**
> （资源管理器默认会带上隐藏文件，但某些同步盘/压缩工具会漏 `.ingest-state.json`）。
> 隐藏文件丢了不会坏库，只是新机器第一次会**全量重扫**所有 md——条目会按 id/内容指纹去重，
> 不会写重复，但会多花几分钟 CPU。

搬完改配置（面板 → 记忆星团 → 配置 → 记忆沉淀）：

| 键 | 为什么必须改 |
|---|---|
| `memory.ownerId` | 主人的 QQ。换了号还留旧号，「主人权重 ×4」就加错人 |
| `memory.selfId` | 她自己的 QQ（区分"她自己说的"和群友说的） |
| `backup.dir` | 默认空；请设置本机可用的备份目录（例如 `D:\Backups\xingtuan`），已有配置仍沿用原值 |

---

## 3. 从每日备份恢复（误删 / 升级搞坏）

备份结构：

```
D:\Backups\xingtuan\
├── README.txt
└── 2026-10-30\
    ├── manifest.json      ← 那天复制了多少条、什么时候复制的
    ├── entries.jsonl
    ├── emotions.jsonl
    ├── 2026-10-26\ … 2026-10-30\   ← 归档 md
    └── （其余同记忆库）
```

恢复：

```powershell
# 退出 Coo 后
$snap = "D:\Backups\xingtuan\2026-10-30"
$live = "<Coo>\data\home\companion\workspace\memory"
# 先把现状另存一份（别问，先存）
robocopy $live "$live.bak-$(Get-Date -Format yyyyMMdd-HHmmss)" /E | Out-Null
robocopy $snap $live /E /COPY:DAT
```

然后用 `install\verify.ps1` 看条数，并在面板「记忆导航」里翻两页确认内容对。

**注意**：备份目录里的 `manifest.json`、`README.txt` 是快照自带的说明，贴回记忆库也无害
（它们不在抽取路径上）。

---

## 4. 只搬某几天 / 只搬某个群

- 只想要某些天的归档：把 `<日期>\*.md` 复制进对应日期目录即可；`entries.jsonl` 不用动，
  5 分钟内增量抽取会把它们抽成记忆。
- 只想删某个群的记忆：**不要手删 entries.jsonl 的行**（id 与边会一起悬空）。
  在面板「记忆导航」里按会话筛出来、逐条「隐藏」更安全；确实要物理删，先整份备份再动。

---

## 5. 只搬记忆条目：用 0.7.2 的导入（sqlite / md）

不想整目录复制，或者只想把另一台机器的「命题」并过来：

1. **旧机器导出**：`xingtuan_review action=export`（默认 sqlite，`format=md` 也行），
   文件落在 `<记忆目录>\exports\记忆-<时间>.sqlite`
2. **新机器导入**：面板「记忆星团 → 记忆审核 → 导入…」，路径留空 = 吃 `exports` 里最新一份；
   先勾「只预览」确认条数，再取消预览点「开始」
3. 进来的条目**全部是「待审」**（`pending`），不参与检索；在「待审」栏逐条「通过」或「全部通过」
4. 也可以让她用工具：`xingtuan_review action=import path=<文件>`；`preview=true` 只报条数、不写库
5. **导错了不用逐条拒绝**：切到「导入批次」→「撤销这一批」——这批里还「在场」的条目整批改「已归档」
   （不删行，之后可在「已归档」栏逐条恢复；已被新版替换/已回滚的不动）

导入会保留：正文、时间 `t`、出处 `src`（会话 / 说话人 / 文件:行号 / msgId）、权重、标签。
`id` 按「时间 + 正文」重新生成（`imp_…`），同文条目自动跳过 —— 重复导入不会翻倍。
**导入不搬**：归档 md、情绪台账、检索日志、命中次数；这些要连目录一起复制。

---

## 6. 验证搬对了没有

```powershell
# ① 条数（和旧机器 doctor 的第四行对比）
node "<Coo>\data\extensions\vendor\cortico-world-xingtuan\tools\doctor.mjs" --coo "<Coo>"

# ② 抽一条老记忆，用 xingtuan_memory 的原词查（在 Coo 里让她查，或看面板记忆导航）
```

判定：条数一致（或只差最后一次抽取的几条）、随便挑三条老对话都能在「记忆导航」里搜到 → 搬对了。

---

## 7. 常见问题

**Q：搬完条目翻倍了？**
说明两次都抽了同一批 md，但 id 不同（比如归档被重写过、行号变了）。先备份，再按正文去重；
不要直接删行。下一次遇到，搬的时候连 `.ingest-state.json` 一起搬，能避免重扫。

**Q：搬完时间全乱了？**
用 `robocopy /COPY:DAT` 保留时间戳。普通复制会把 mtime 变成"现在"，
影响"最近/昨天"这类时间窗查询，也会让衰减算法以为记忆是新的。

**Q：`entries.jsonl` 能不能直接编辑？**
能，它是纯文本一行一个 JSON；但改完要保证 JSON 合法，且**先备份**。
手改 id 会让 `edges.jsonl` / 命中表对不上——非必要不动。

**Q：备份能只留 7 天吗？**
面板 → 配置 → `backup.keepDays`（0 = 不清理）。默认 30 天。

**Q：没有外置盘怎么办？**
`backup.dir` 指到任意别的目录（比如 `D:\backup\记忆星团`）即可；同盘也能防误删，但防不了盘坏。
