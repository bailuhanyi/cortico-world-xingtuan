# 记忆星团 · 从这里开始

**这是给 Coo（Coopanion）桌宠装的一间记忆库：带出处、带时间、能自己想起来。**
顺带两样：翻唱点歌、情绪记录。

> 本指南对应 **0.9.1**。发行包版本可查 `MANIFEST.json`。给 DSH / 会命令行的人看 `guide\INSTALL_FOR_DSH.md`。
> **想先知道她到底做了什么**：看 `guide\FEATURES.md`（功能清单，不含代码）。
> **想看代码怎么写的**：看 `guide\ARCHITECTURE.md`（十二段核心代码走读）。

主动读取额度为同轮 10000 字符、每上下文累计 50000 字符；常驻 1800、单次自动回想 520、每上下文自动回想 6000 字符。新用户消息会兜底重置单轮额度；单轮不足时，单条原话核对可保底读取最多 600 字符，仍计入上下文累计。通用心法里的孤立「今天」保留原文，具体时点仍转成日期。

---

## 三步装好

### 第 0 步：把这一整个文件夹交给你的 DSH

然后跟它说一句：

> **「按 guide/INSTALL_FOR_DSH.md 把记忆星团装到我的 Coo 里。」**

DSH 会自己读指南、跑 `install\install.ps1`、做校验。**你不需要懂命令行。**

### 前置条件

- Coo 已经装好，并且**至少启动过一次**（否则没有 `data\extensions` 目录）
- Coo 最好先**关掉**（安装器会检查；关掉最稳，运行中的配置会被内存态回写）
- Windows；Node ≥ 22.6（Coo 自带 tsx，不装 Node 也能跑，但 `install\` 下的脚本要它）

### 装

```powershell
# 先预演：只打印会做什么，不写任何文件
powershell -ExecutionPolicy Bypass -File .\install\install.ps1 -CooRoot "D:\Apps\Coopanion" -DryRun

# 真装
powershell -ExecutionPolicy Bypass -File .\install\install.ps1 -CooRoot "D:\Apps\Coopanion"
```

装完**重启一次 Coo**（完全退出再打开），新代码才会加载。

### 装完怎么确认

一条命令：

```powershell
powershell -ExecutionPolicy Bypass -File .\install\verify.ps1 -CooRoot "D:\Apps\Coopanion"
```

结尾是 `✓ 自检通过` 才算装好。它会跑十项体检、比对已装版本、试写一次记忆目录。
（沙箱/只读环境里写测试会误报，加 `-SkipWriteCheck`。）

再看一眼面板：

- 「世界」里出现「**记忆星团**」，状态 `active`
- 扩展页 **6 个页签**：`星图 ｜ 记忆导航 ｜ 情绪 ｜ 记忆审核 ｜ 配置 ｜ 记忆星团 · 环境提示词`
- 工具 **8 个**：`xingtuan_memory`（查记忆）、`xingtuan_evidence`（翻原话）、`xingtuan_audit`（查重复/缺出处）、`xingtuan_review`（通过/拒绝/纠正/回滚/导出/导入/别名）、`xingtuan_emotion`（查情绪）、`xingtuan_cost`（查今天花了多少）、`xingtuan_song`（点歌，可关）、`xingtuan_reflect`（她自己的周反思，写进 self 区）

---

## 装完怎么测「她是不是真在记事」

### 最快的验证（1 分钟，不碰你的记忆库）

```powershell
node .\install\selftest.mjs
```

预期：`===== 178 通过 / 0 失败 =====`。全在系统临时目录里跑，不读也不写你的记忆。

### 真正的验证（5~30 分钟）

1. **跟她聊一句有辨识度的话**，比如「记住我喜欢喝冰美式」
2. **等 5 分钟**（归档每 2 分钟一次、抽取每 5 分钟一次）
3. 查一下：

   ```powershell
   Select-String -Path "<Coo目录>\data\home\companion\workspace\memory\entries.jsonl" -Pattern "冰美式"
   ```

4. **能搜到就说明她在记事**

> 先确认 `workspace\memory\<今天>\` 下**有 md 文件**。这一步没过，后面所有回忆都是空的——
> 她也只会一直说「记忆里没有相关的」。

### 验证隐私闸（装完建议做一次）

1. 在 **A 群**说一句：「我的暗号是紫色橘子」
2. 在 **B 群**让她查：`A群那个暗号是什么` → **应该答不上来**
3. 在**私聊**问她：`我在A群说过什么暗号` → **能想起来**

默认按当前可确认会话隔离（`crossChat=false` 时不往群里注入其他会话记忆）；如在私聊允许跨会话，需显式在配置中确认。

### 换机器 / 把旧记忆导进来（0.7.2）

旧机器上先导出一份：对她说 / 用工具 `xingtuan_review action=export`，或打开面板
「记忆星团 → **记忆审核** → 导入…」旁边的导出入口，文件落在 `<记忆目录>\exports\`。

到新机器（**记忆星团已装好并重启过**）：

1. 面板「记忆星团 → **记忆审核** → 导入…」，路径留空 = 吃 `exports` 里最新那份（也可以填完整路径）
2. 勾着「只预览」点「开始」：只报「读到几条 / 可用几条」，**不写库**
3. 取消预览再点：条目**全部进「待审」**，不参与检索
4. 在「待审」里翻一遍 → 逐条「通过」，或「全部通过」
5. **导错了**：切到「导入批次」→「撤销这一批」→ 整批改「已归档」（不删行，之后可在「已归档」里逐条恢复）

> 为什么先待审：一次几百条直接生效，等于把旧机器上的判断（包括记错的）一起信了。
> 想连归档 / 情绪 / 检索日志一起搬，仍然用整目录复制（见 `guide\DATA_IMPORT.md`）；
> **导入只是「只搬记忆条目」的那条路**。

---

## 出问题了怎么办

**先别自己动手改文件。** 把这三样发给 DSH：

1. 报错原文（截图或复制文字）
2. `install\verify.ps1` 的完整输出
3. Coo 的日志：`<Coo目录>\data\logs\core.log` 最后 30 行

**最常见的四个坑**：

| 现象 | 真正原因 |
|---|---|
| 面板上没有「记忆星团」 | **没重启 Coo**，或 `data\extensions\package.json` 里依赖没登记 |
| `xingtuan_memory` 一直说「没有相关的」 | 归档没通：`workspace\memory\<今天>\` 下没有 md |
| `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` | 在 `node_modules` 里跑了 `.ts`；回解压目录跑 `node install\selftest.mjs` |
| `.ps1` 报「字符串缺少终止符」/中文乱码 | 脚本丢了 UTF-8 BOM；用 `extension\tools\fix-ps1-bom.mjs` 补 |

更细的 10 条排查顺序在 `guide\INSTALL_FOR_DSH.md` 第 5 节。

---

## 这个文件夹里有什么

```
记忆星团-xingtuan-<版本>\
├── START_HERE.md          ← 你正在读的这页
├── README.md              ← 完整说明（原理 / 配置 / 跑分 / 卸载）
├── MANIFEST.json          ← 版本、文件数、大小、入口
├── checksums.txt          ← 每个文件的 SHA256（装前可核对）
├── extension\             ← 插件本体（Coo 从这里装）
│   ├── package.json
│   ├── src\               ← 记忆 / 检索 / 情绪 / 点歌 / 面板源码
│   ├── dist\              ← 面板前端（手写源码，不是构建产物）
│   ├── tools\             ← 纯 JS 小工具（doctor / eval / backup…）
│   └── ENV_PROMPT.md
├── install\
│   ├── install.ps1        ← 安装（支持 -DryRun）
│   ├── verify.ps1         ← 装后自检（只读）
│   ├── uninstall.ps1      ← 卸载（**默认不删记忆数据**）
│   └── selftest.mjs       ← 178 项自检（不需要 Coo）
└── guide\
    ├── INSTALL_FOR_DSH.md ← 给 DSH 看的安装指南（你不用读）
    ├── FEATURES.md        ← 功能清单（只讲能做什么，不含代码）
    ├── ARCHITECTURE.md    ← 功能介绍 + 十二段核心代码（想知道她怎么做到的看这个）
    ├── DATA_IMPORT.md     ← 换机器 / 从备份恢复
    ├── INTRO_AND_FAQ.md   ← 功能介绍 + FAQ + 五层验收
    └── ANNOUNCE_GROUP.md  ← 群发文案（想转发就复制这个）
```

想核对文件没被改过：

```powershell
Get-Content .\checksums.txt | ForEach-Object {
  $h, $f = $_ -split '  ', 2
  if ((Get-FileHash $f -Algorithm SHA256).Hash -ne $h.ToUpper()) { "BAD $f" }
}
```

没有输出 = 和发布时一模一样。

---

## 0.7 → 0.9.1 加了什么（一句话版）

| 版本段 | 加了什么 |
|---|---|
| 0.7.1–0.7.5 | **记忆审核页签**：待审 / 拒绝 / 纠正 / 回滚 / 导出 / 导入（导入条目一律先进待审，可整批撤销） |
| 0.8.4–0.8.5 | **星图按视频重做**：换掉旧布局，右侧「记忆数据」列表撤掉 |
| 0.8.6 | **歌曲库能删歌**：连成品 / 干声 / 试听缓存一起删，否则 runner 下次启动又登记回来 |
| 0.8.7–0.8.9 | 星环落地；新增 **「游戏」分区**（狼人杀 / 剧本杀 / 斗地主…）；自我反思不被误搬 |
| 0.8.8–0.8.12 | **过滤层**：入库准入 + 注入质量（代码默认只记账，设 `memory.filter.shadow=false` 才开闸） |
| 0.8.23 | **主动查证只读原文**、来源留存（`source_meta` / `tool_receipt`）、会话范围收紧 |
| 0.8.24 | **统一长度预算**、自动回想去重、派生内容不再当摘要材料、**月份路标** |
| 0.8.24+（11-21） | **双时间与派生失效**、真实模型端到端评测、**注入回执**、只读 checkpoint/bisect |
| 0.8.25–0.8.27 | **情绪走势 / 审核批量**；Mem0·Graphiti·Letta 检索演进 |
| 0.8.28–0.8.30 | **回想透视 / 连续阅读上下文 / 自动覆盖复核 / 星图时间切片 / 情绪下钻** |
| 0.8.31–0.8.35 | **重复簇合并撤销 / VAD 情绪与浅色主题 / RRF 检索与精排解耦 / `mode='recent'` 目录浏览 / B 站硬实体收割** |
| 0.8.36 | **来源路径阻断 junction 越界 / 启动任务可停止 / 新装空库体检修正 / 安装清单与自检健壮性加固** |
| 0.9.0 | **星图单文件内拆为五个模块，歌曲库独立管理播放资源，重复安装保留已正确配置的 JSON** |
| 0.9.1 | **读取预算 10000/50000、新消息兜底重置单轮、原话核对保底最多 600 字、通用心法里的「今天」保留原文** |
| 0.6.18 起 | **语义兜底**（可选）：换个说法也找得到；要自己装 `@xenova/transformers` + 22.9MB 模型，默认关 |

> 升级：重跑 `install\install.ps1` 即可（它会保留 vendor 里的 `node_modules`，语义依赖不会丢），
> 然后**完全退出并重开 Coo**。已经手工调过 vendor 的，先跑 `install\verify.ps1` 看版本对不对。

想查星图和后端的模块分工与实测行数，可看 [架构指南](guide/ARCHITECTURE.md#五规模和验证)。

---

## 几个要提前知道的实话

1. **她不会什么都记得起来。** 真实问句里约六成能想起点什么，其余空手——**带上原词**明显更好使。
2. **她不会总结「这件事后来怎么了」。** 只能给线索和后续条目，一句结论得靠她自己组织。
3. **她自己的情绪从 0.6.7 才开始收，历史不回填。** 而且情绪是词典判的，只认「烦 / 累 / 开心 / 好吃…」。
4. **点歌只是下单。** 真正干活的是本机 `cover-queue` 的 runner（RVC / UVR / ffmpeg），红灯先看它。
5. **记忆从空开始。** 随聊天自动累积；想搬旧库：整目录复制（`guide\DATA_IMPORT.md`），或用 0.7.2 的导入只搬条目（进来的都是「待审」）。
6. **每轮都花的是工具描述 + 环境提示**（点歌全开约 1900 token/轮，关掉约 600）；记忆本身很便宜。
7. **过滤层代码默认只记账**（`memory.filter.shadow=true`）：只写 `filter.jsonl` 台账，不改条目状态；想把低分条目真正挡在库外，把它设成 `false`。
8. **语义兜底默认关**，没装模型时整条通道自动失效，主路照旧——别以为装完就有。
9. **只在 Windows 上验证过**；也**别把目录直接塞进 `node_modules`**（Coo 更新时会被 pnpm 清掉）。
10. 备份目录默认留空（`memory.backup.dir`），在 Coo 面板配置本机外置路径后启用每日自动备份。

---

## 想改她的行为？

打开 Coo 面板 →「记忆星团」→ **配置**，4 组 / 84 项，每项都写了「管什么、默认值为什么、改完要不要重启」。

| 想做什么 | 调哪里 |
|---|---|
| 让她少/多想起（注入条数） | `memory.recall.cap`（默认 2） |
| 想得更准 / 更宽 | `memory.recall.covMin`（默认 0.25，调高更严） |
| 改「谁是主人」（权重 ×4） | `memory.ownerId`（填你的 QQ，最稳） |
| 允许跨会话串记忆 | `memory.recall.crossChat`（**不建议**开，会串私聊） |
| 心情那行不花 token | `emotion.inject` 关掉（记录照旧） |
| 记忆涨太多 | `memory.capacity.softLimit`（默认 8000） |
| 过滤层真正开闸（拦掉低分条目） | `memory.filter.shadow` 设 `false`（默认 `true` = 只记台账，设为 `false` 才真闸） |
| 给她的一句话补「以后怎么问」 | `xingtuan_review` action=alias（或她自己写反思时带 ask） |
| 觉得注入太随便 | `memory.filter.injectMin`（默认 45，调高更严） |
| 关掉审核工具 | `memory.review.enabled` |
| 关掉点歌 | `song.enabled` |
| 备份到别的盘 | `backup.dir` |

---

## 卸载

```powershell
# 预演
powershell -ExecutionPolicy Bypass -File .\install\uninstall.ps1 -CooRoot "D:\Apps\Coopanion" -DryRun

# 摘掉（保留 vendor 真身和配置，方便重装）
powershell -ExecutionPolicy Bypass -File .\install\uninstall.ps1 -CooRoot "D:\Apps\Coopanion"
```

`-Purge` 连真身一起删，`-RemoveConfig` 连 `worlds.xingtuan` 配置一起删。
**任何情况下都不删 `workspace\memory`** —— 要删记忆是你自己的决定。
