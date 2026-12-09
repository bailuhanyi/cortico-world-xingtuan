# 记忆星团 · cortico-world-xingtuan 0.9.1

给 [Coo](https://github.com/Pal-AI-Lab/Coopanion) 装一间「记得住、查得到、说得出出处」的记忆库。
顺带还有两样：翻唱点歌、情绪记录（星图上的「情绪流星」）。

> **0.9.1：提高读取预算，保留通用心法的时间语义。** 同轮主动读取 10000 字符，每上下文累计 50000 字符；单轮额度不足时，原话核对可使用最多 600 字符保底，仍计入上下文累计。新用户消息兜底重置单轮额度。「被凶了先想对方是不是今天不顺」中的「今天」保留原文，「今天晚上」等具体时点照常归一化。
>
> **0.9.0：拆分记忆、面板与星图代码。** 星图的模型、布局、高亮、渲染和交互各自独立，连同歌曲库仍由单个 `dist/webui.js` 加载（4,489 行，无需构建）。重复安装时，已正确配置的 JSON 保留原样。模块分工和代码统计见 [架构指南](guide/ARCHITECTURE.md)。
>
> **0.8.26–0.8.27：UI、情绪、审核与检索完善。** 0.8.26 统一深空视觉，修复星图交互，增加即时搜索高亮、视图偏好保存与跨页签联动；操作反馈改为面板内提示，`brain` 使用 60 秒缓存、操作记录返回正文摘要。0.8.27 情绪页增加近 14 天双线走势、影响源排行、筛选搜索与误判忽略/恢复（保留原记录，忽略项不参与统计）；审核页增加多维筛选、多选批量操作、疑似重复对比，以及 Pin、别名、有效期和 `J/K/A/X/E` 快捷键入口。
>
> **0.8.28–0.8.30：三期 UI 与检索可视化。** 增加回想透视、连续阅读上下文、自动覆盖复核、星图时间切片与已覆盖/过期记忆弱化，以及情绪下钻。
>
> **0.8.31–0.8.35：检索治理、情绪中枢、语义解耦与记忆解析修复。** 落地过期/未复核契约与带快照撤销的重复簇一键合并；情绪中枢升级 VAD 四维轨道、注入体感预览、自动跟随宿主明暗主题并全面改用大白话文案；新增 RRF 多路召回并与精排解耦、打通 `xingtuan_memory` 混合召回、新增 `mode='recent'` 目录浏览与相对时间、支持 `她自己.md` 手写笔记与编号清单完整入库、B 站工具回执硬实体收割，并修复近时对话缓冲和常驻槽位问题。
>
> **0.8.36：路径与生命周期加固。** 归档出处校验真实路径以阻断 NTFS junction 越界；启动期定时任务可随停止取消；新装空记忆库不再误判失败；安装排除临时目录，发行清单计数和自检清理更可靠。
>
> **检索演进（0.8.27）：** 借鉴 Mem0，将超过 60 字的长句按本地规则提炼为最多 3 条、每条不超过 80 字的原子命题，保留出处与完整原文；借鉴 Graphiti，在同会话、同主体、时间严格先后的同类进展中建立后继覆盖链，旧条目留档，并保护置顶、核心、显式有效期和治理版本；借鉴 Letta，增加 1 小时的同会话近期对话缓冲（每会话 12 条，全局 96 条 / 12000 字符，单条 240 字符），在短句或事实检索空手时补充标明「未作事实核验」的原话片段，共享注入预算。以上为本地实现，无需安装这三个框架；合成回归通过不等于真实对话效果已验收。
>
> **公开示例与备份：** 示例身份统一使用合成号（主人 `100000001`、她 `100000002`、其他人 `100000003`、群 `200000001`），实际使用请填写自己的配置。`memory.backup.dir` 默认空，配置后才执行自动备份；已有显式配置继续生效。

> **0.8.25（2026-11-30）：会话边界、历史保护和点歌队列修复。** 情绪查询（含人数、条数和心情）、情绪提示与记忆体检均只使用当前可确认会话的数据；未知会话或缺少归属的旧情绪不会通过工具暴露。模型审核工具要求结构化事件可确认的主人私聊，逐条操作还需核对目标会话与全库 id 唯一性；全局导入、导出也走同一入口。面板本地治理入口保留原行为。巩固与近似去重不再使用已拒绝、归档、被替换等历史条目吞掉当前版本，并保护同链和明确有效期历史；内容去重按会话及说话人隔离，旧内容指纹及既存 id 保持。strict 模式在准入之后统一决定待审状态，重要度与迟滞计分持久化；检索邻行必须通过状态、会话、时间及原文身份核对，原文路径限制在记忆目录真实路径内。点歌请求按目标、时长、整首、干声等实际参数去重，force 可重做，同毫秒票据不会覆盖；省略 to 时按真实当前会话路由，默认 0 秒正确表示整首，无效目标或未知会话直接失败。
>
> **权限范围：** 当前宿主的 ToolCallContext 没有可信的调用会话或用户身份。本版基于近期外部事件及结构化元数据保守推断，遇到混合会话、缺少身份或字段矛盾就拒绝；这不是宿主提供的强会话授权。后续应由宿主向工具传入可信的会话、用户和请求引用，再以该信息替代事件推断。
>
> **历史只读检查：** `node tools/detect-invalid-corrections.mjs --entries PATH_TO_ENTRIES_JSONL` 必须显式指定备份或待检查文件，只向标准输出报告可疑纠正链的 id、行号和关系；不复制正文、不改文件、不自动恢复。可疑项不等于已损坏，恢复需另行核对备份和版本历史。本次源码修复不迁移真实记忆、不替换已安装扩展，也不重启 Coo。运行全部合成回归使用 `npm test`。

> 核心不是「更大的上下文」，而是**按需检索**：不把历史全塞进前缀烧钱，而是在该想起来的时候，用 20~80 ms
> 从本地条目里捞 1~3 条**带时间、带说话人、带原文出处**的记忆递给她。

> **2026-11-21（0.8.24 之上的增补，未单独升号）：双时间、派生失效与注入回执。** 一条事实现在分三种时间：内容时间 `t`、事实有效期 `validFrom/validTo`（半开区间）、系统知悉时间 `recordedAt/knownAt`；`xingtuan_memory(asOf=…)` 查当时有效的版本，`knownAt=…` 查系统当时已记录的信息，`xingtuan_review(action="validity")` 负责标注，未标注的旧条目不推断历史。派生自述（日记/周反思）只在每个来源仍同版本、同正文、同出处、同状态时参与召回；来源被更正、拒绝、缺失、跨会话或过期时，派生结论一起排除。新增 `memory-receipts.jsonl` 记录每次注入的候选、排除原因、预算与交付（只存 `queryHash` 与条目指纹，不存 query 原文与记忆正文；`answerUse` 恒为 `unknown`）。新增只读诊断 `tools/memory-diagnostics.mjs`（checkpoint / diff / bisect）。离线检查 224 项；真实模型端到端开发集 16/16，新增 8 题首次 6/8（两题模型 5 轮内未收敛）。

> **0.8.24（2026-11-20）：控制记忆上下文与派生来源。** 常驻记忆总计最多 1800 字符；主动检索的前后文和人物表也计入上限。主动检索、查证和月份路标在 0.9.1 的同轮额度为 10000 字符，每上下文累计 50000 字符，单轮不足时原话核对保底最多 600 字符且仍计入累计；自动回想单次最多 520 字符、每上下文累计 6000 字符，同会话同版本不重复推送，按宿主支持标为临时消息。新反思可记录明确选用的材料 id、版本与文字指纹，日记与旧反思不再用作下一轮反思素材；缺材料的自述仍明确未验证。`xingtuan_memory(mode="months")` 按需查看当前可读会话的月份路标，不把全部月份放进常驻提示。以上按字符计数，不是 token 预算，也不覆盖 Coo 的所有提示和其他插件。
>
> **0.8.23（2026-11-19）：主动查证与出处留存收紧。** `xingtuan_evidence` 默认只读明确对应的一条存档，标出 raw 引用、摘要与原话的区别以及截断情况；当前会话不明确、指代不清或引用身份无法核对时返回原因。新消息保留事件引用、宿主提供的消息/回复 ID 与长度信息。工具回执按调用引用单独留存，“正常返回”不视为任务成功。历史缺字段不猜填，自动事件展开仍不启用。

---

## 一、它到底解决什么

Coo 默认的记忆是「workspace 文件 + 交接笔记」：知道细节只能 `glob → grep → read_file` 串行挖，
慢、且换个说法就查不到。这个扩展在她身上加了四件事：

| 能力 | 说明 |
| --- | --- |
| **自动回想** | 群里有人说话 → 1500 ms 内按那句话检索本地记忆，命中才推送一条「【想起来了 N 条（因为有人说到「…」）】」给她 |
| **主动查询** | 给她一个 `xingtuan_memory` 工具，她想知道什么自己查，返回带 `文件:行号` 的原文 |
| **四道闸** | 隐私（跨会话不串）、回声（刚说过的别再想起）、噪音（共享虚词不算命中）、人物卡（没人问就别把用户画像顶上来），再加 300 ms 预算闸 |
| **看得见** | 面板「记忆星团」：星图节点 = 记忆条目，命中时星点亮、星桥连线亮起；底部一条实时状态条 |

一条记忆长这样（`entries.jsonl` 一行一条，纯文本，可以直接 grep / 备份 / 手改）：

```json
{"id":"e_20261028_005","t":"2026-10-28T02:22:11","text":"@我 你会看视频吗 看看这个视频学习一下【示例游戏机制超详解】…",
 "region":"episode","tags":["示例游戏","机制"],"src":{"file":"2026-10-28/示例交流群.md","line":12,"speaker":"群友A","chat":"示例交流群"}}
```

她回想时看到的是：

```
【记忆 · 1 条，按相关度】
1) 【10-28 02:22 · 群友A · 示例交流群】@我 你会看视频吗 看看这个视频学习一下…
   出处 2026-10-28/示例交流群.md:12
   ↳ 前一句（02:21:37 群友B）然后给出答案
   ↳ 后一句（02:22:44 群友B）什么东西？被撤回了
【这个话题提过的人】
- 群友B · 4 次 · 10-28 02:24…17:53｜…
- 群友A · 1 次 · 10-28 02:22｜…
```

---

## 二、八个工具

| 工具 | 作用 |
| --- | --- |
| `xingtuan_memory` | 查记忆（支持「昨天谁问过…」这类问句：自动解析时间窗 + 剥虚词 + 给人物表） |
| `xingtuan_evidence` | 主动查证存档原话：只读明确对应的一条、标出处与截断，不自动展开邻居；当前可读会话不明时停止 |
| `xingtuan_audit` | 记忆体检：完全重复 / 近似重复 / 没出处（只读，不删不改） |
| `xingtuan_review` | 治理：通过 / 拒绝 / 归档 / 纠正 / 回滚 / 导出 / **导入**（一个工具七个动作，省上下文） |
| `xingtuan_emotion` | 查情绪（「我上次为什么不高兴」「你最近心情怎么样」）：带 时间 / 情绪词 / 原句 / `文件:行号` |
| `xingtuan_cost` | 查花费：今天花了多少 / 上限多少 / 还剩多少，也能看最近几天每天各多少（按账本 + 官方价目估算） |
| `xingtuan_song` | 翻唱点歌：往本机 cover-queue 下单，成品（她的音色）2–3 分钟后自动发语音条 |
| `xingtuan_reflect` | 周反思：在被唤醒或主动总结时写入一条带出处/材料指纹的 `self` 区反思 |

> 表情包那三个工具（`xingtuan_sticker*`）在 0.5.6 整块删除了。她照样能发图（qqbot 的 `qq_send` 支持
> `[表情包:文件名]`），只是记忆星团不再按情绪挑图、也不再维护表情索引。

---

## 三、环境要求

- **Windows**（路径解析按 Windows 写的，Linux/mac 未测）
- **Coo 0.2.x**，清单里 `kind: world` + `api: 6`（对不上会被 Coo 拒绝加载）
- **Node ≥ 22.6**：Coo 自带 `tsx`，TS 扩展直接加载，不需要构建
- 可选：`ffmpeg`（**cover-queue 的 runner 要**，我们不再自己下载；装进 PATH 即可）
- 可选：NapCat / SnowLuma 之类 OneBot 协议端（不装就只有控制台世界可用，记忆照常工作）
- 可选：RVC / UVR / SVC 那套翻唱环境（同属 runner，19 GB 那套）

> 提醒：**记忆库是空的**开始。它随她聊天自动累积——每 5 分钟从 `workspace/memory/<日期>/*.md`
> 增量抽取新对话进 `entries.jsonl`，也会把她主动记下的东西收进来。不需要你手动导入。
> 归档文件名形如 `示例群（200000001）.md`（合成群号；实际文件带自己的群号，隐私闸靠它认「这是本群」）。

---

## 四、安装（三步）

### 1. 退出 Coo

运行中的 Coo 会在退出时用内存里的配置回写 `config.json`，先改文件会被覆盖。**必须先完全退出**。

### 2. 放进扩展目录并登记依赖

方式 A（推荐，脚本）：

```powershell
# 先预演（只打印会做什么，不写文件），确认路径对了再真装
powershell -ExecutionPolicy Bypass -File .\install\install.ps1 -CooRoot "D:\Apps\Coopanion" -DryRun
powershell -ExecutionPolicy Bypass -File .\install\install.ps1 -CooRoot "D:\Apps\Coopanion"
```

发行包里插件本体在 `extension\`，源码仓里就是仓库根 —— 脚本两种布局都认。
老的 `.\install.ps1` 仍然可用（转发到 `install\install.ps1`）。
安装器预检 JSON 对象结构，依赖与开关已正确的文件各自跳过写回。BOM 或 JSON 校验不通过时，安装器以非零状态退出。

装完跑 `install\verify.ps1 -CooRoot "…"`（十项体检 + 版本一致性 + 目录可写），
它退出码 0 才算装好；细节见 `guide\INSTALL_FOR_DSH.md`。

方式 B（手动）：

> ⚠️ **不要**把目录直接复制进 `node_modules`。Coo 更新别的扩展时会跑一次 `pnpm install`，
> pnpm 会把「不是它装的」目录挪进 `node_modules\.ignored`，`file:` 依赖随即失效、扩展从世界里消失
> （2026-10-28 实测踩到）。放到 `vendor` 下再链进去就没事。

1. 把 `记忆星团-xingtuan-0.9.1\extension` 里的内容复制到 `<Coo>\data\extensions\vendor\cortico-world-xingtuan`
2. 建链接（普通权限即可）：
   ```powershell
   cmd /c mklink /J "<Coo>\data\extensions\node_modules\cortico-world-xingtuan" "<Coo>\data\extensions\vendor\cortico-world-xingtuan"
   ```
3. 打开 `<Coo>\data\extensions\package.json`，在 `dependencies` 里加一行（指向 **vendor**）：
   ```json
   "cortico-world-xingtuan": "file:./vendor/cortico-world-xingtuan"
   ```
4. 在 `<Coo>\data\home\companion\config.json` 的 `worlds` 里加：
   ```json
   "xingtuan": { "enabled": true }
   ```

### 3. 检查路径，然后启动

```powershell
# 在解压后的目录里跑（带 --coo 指到 Coo 安装目录，含 Coopanion.exe 的那一层）
node tools\doctor.mjs --coo "D:\Apps\Coopanion"
```

也可以 cd 到装好的扩展目录里跑 `node tools\doctor.mjs`（脚本会自己往上找 Coo）。
看到 `companionDir` 为 `(未找到)` 就带上 `--coo`，或者设环境变量：

```powershell
setx XINGTUAN_DATA_DIR "D:\Apps\Coopanion\data\home\companion"
```

**装完先做一次「归档确认」**：启动 Coo，随便让群里说几句话，等 1~2 分钟，看
`<companion>\workspace\memory\<今天>\` 下有没有 md 生成。**这一步没过，后面所有记忆功能都是空的**
（0.2.0 就是死在这一步：解析器认不出新版 qqbot 的格式，静默不写文件）。

启动 Coo → 面板「世界」里应出现 **记忆星团** 且状态 `active`，工具列表含 `xingtuan_memory`。

---

## 五、路径与配置

**默认值全部自动推导**（从扩展文件位置往上找 `<Coo>/data/home/companion`），所以换机器不用改代码。
需要覆盖时用环境变量：

| 环境变量 | 覆盖什么 |
| --- | --- |
| `XINGTUAN_DATA_DIR` | Coo 的 companion 目录（其它路径的基准） |
| `XINGTUAN_MEMORY_DIR` | 记忆库目录（默认 `<companion>/workspace/memory`，`entries.jsonl` + `emotions.jsonl` 都在这里） |
| `XINGTUAN_STATE_DIR` | 扩展自己的小状态目录（默认 `<companion>/data`，放归档游标 `xingtuan-archive.json`） |
| `XINGTUAN_QUEUE_DIR` | 翻唱队列目录（覆盖 `song.queueDir`） |
| `XINGTUAN_SONGBOOK_DIR` | 成品歌单目录（覆盖 `song.songbookDir`） |

常用配置项（写在 `config.json` 的 `worlds.xingtuan` 下，改完重启生效；`memory.recall.*` 是回忆参数）：

| 键 | 默认 | 含义 |
| --- | --- | --- |
| `memory.ownerId` | 空 | 主人的 QQ 号。填了「主人说的」权重 ×4；留空一律 ×1.5（0.2.0 写死过作者的号，已改） |
| `memory.recall.enabled` | `true` | 记忆召回开关（启停检索与 `xingtuan_memory`；插件总开关为 `enabled`，归档开关为 `memory.enabled`） |
| `memory.recall.autoInject` | `true` | 收到消息就自动回想 |
| `memory.recall.poolTopK` | `12` | 每次召回的候选池大小 |
| `memory.recall.covMin` | `0.25` | 自动回想的覆盖度门槛（多像才算想起；30 条真实消息实测 0.25 抓 9/10） |
| `memory.recall.cap` | `2` | 自动回想最多推几条 |
| `memory.recall.cooldownSec` | `15` | 两次自动回想的冷却 |
| `memory.recall.maxMs` | `300` | 检索预算，超时只记账不注入 |
| `memory.recall.crossChat` | `false` | 是否允许跨会话串记忆（**建议保持 false**，会串私聊） |
| `memory.recall.toolCovMin` | `0.18` | `xingtuan_memory` 主动查询的门槛（比自动回想松一点） |
| `memory.recall.contextLines` | `true` | 每条记忆带前后各几句 |
| `song.enabled` | `true` | 翻唱点歌：要不要注册 `xingtuan_song` |
| `song.queueDir` | `<companion>\workspace\cover-queue` | runner 盯的目录（要含 `.queue.key`、`runner.lock`） |
| `song.defaultDurSec` | `45` | 没说时长时切多长的副歌（0 = 整首） |
| `song.maxDurSec` | `300` | 最长时长上限（0 = 不限） |
| `song.sendTo` | `same` | 成品发回点歌的那个会话；`private` = 一律私聊主人 |
| `memory.consolidate.useImp` | `true` | 升档判据：五因子 + 两夜迟滞（`false` 回滚老 `hits≥4/12`，连衰减也一起回滚） |
| `memory.capacity.softLimit` / `hardLimit` | `8000` / `12000` | 容量闸：软上限告警+下沉，硬上限停止摄入 |
| `memory.rules.enabled` / `mine` | `true` / `true` | 铁律层（`rules.md` 常驻 + 候选捕获） |
| `memory.recall.expand.enabled` | `true` | 说法扩展（同义/指代/去虚词，零 token） |
| `memory.recall.touch.enabled` | `true` | 复习回路（被碰到的记忆刷新抗衰减） |
| `memory.consolidate.enabled` | `true` | 夜间巩固：命中数并回条目 → 合并重复 / 晋升 / 情绪回归 / 容量下沉 |
| `memory.consolidate.intervalSec` | `21600` | 巩固间隔（6 小时） |
| `memory.consolidate.selfReview` | `0` | 每轮把「从没被想起过」的几条降权隐藏；**默认 0（关）**，没被问过不等于没用 |

---

## 六、隐私

- 本包**不含任何作者数据**：`entries.jsonl` 从空开始，记忆里只会有你们自己的对话。
- 所有数据都在你本地 `<companion>/workspace/memory/`，纯文本，随时可删、可备份、可 `grep`。
- 检索日志 `retrieve.jsonl` 记录「谁问了什么、命中了哪几条」——嫌隐私就定期删。
- 默认 `crossChat=false`；世界层的读取资格检查按当前可确认会话隔离群聊与私聊，
  当前会话未知或身份矛盾时拒绝读取；底层 `gate.ts` 的 G0 另对群聊做防护。
  实现方式：归档文件名带群号（`示例群（200000001）.md`），条目 `src.chat` 自带群号，
  所以不依赖额外的对照表也能判断「这条是不是本群的」。

---

## 七、常见问题

**Q：面板里没有「记忆星团」？**
`data/extensions/package.json` 的依赖没写对，或 Coo 是在你改配置前启动的（退出重开）。

**Q：`xingtuan_memory` 一直说「记忆里没有相关的」？**
先分两种情况查：

1. **`<companion>\workspace\memory\<今天>\` 下有没有 md？** 没有 → 归档没通（0.2.0 的典型现象：
   解析器认不出新版 qqbot 的格式，静默不写）。0.2.1 已兼容 `【QQ群 名字（群号 123） …】` 和
   `【QQ私聊 …】：` 两种写法；如果还是没有，看 Coo 的 `data/logs/core.log` 里 qqbot 写的事件正文长什么样，
   照着改 `src/world.ts` 的 `parseQqLine()`（它是唯一入口，认不出就整条丢弃）。
2. **有 md 但条目数是 0？** `node tools\doctor.mjs --coo "…"` 看 `entries.jsonl` 条数；
   归档行必须是 `- HH:MM:SS **昵称**：正文` 才会被抽，纯语气句（「哈」「6」）和纯表情本来就会丢。

**Q：装完能用，过一阵面板里又没了？**

那是 Coo 更新别的扩展时跑了 `pnpm install`，把 `node_modules` 里「来历不明的目录」清掉了。
0.2.4 起改成了 `vendor` + `junction` 的装法，pnpm 最多删链接、删不掉真身，下次 install 会自己链回来。
如果你是从 0.2.3 及更早版本升上来的，重新跑一次 `install.ps1` 即可（它会把旧实体目录改名备份再建链接）。
自查：

```powershell
node tools\doctor.mjs --coo "D:\Apps\Coopanion"
# 「扩展已安装」那行会告诉你 node_modules 链接和版本在不在
```

**Q：`doctor` 报 `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`？**
那是 0.2.0 的老脚本（import 了 `src/paths.ts`）。0.2.1 的 `tools/` 已改成纯 JS，装在哪都能跑。

**Q：点唱没反应 / 面板「翻唱点歌」红灯？**
0.2.7 起 `xingtuan_song` 只是**下单**，真正干活的是 cover-queue 的 runner。红灯先看它报的原因：
`runner 没在跑` → 去 `cover-queue` 启动 runner（`restart-voice.cmd` / `start-runner.vbs`）；
`缺 .queue.key` → 队列目录里没有密钥文件，runner 会拒单；
`排队 N` → 正常，前面还有单，每单 2–3 分钟。
ffmpeg 现在是 **runner 的依赖**，不是我们的：它挂了去修 runner；如面板试听超长歌曲需要压制，可在配置里填写可选的 `song.ffmpegPath`（留空则自动探测）。

**Q：情绪流星是空的 / 心情一直不出现？**
情绪是**词典**认的（`src/memory/sentiment.ts` 里那份正/负词表），只认明确的情绪词：
「烦/累/睡不着/开心/放心/好吃…」会记，「嗯」「行」「666」这种不会。所以：
① 先看面板「心情」灯——`还没有情绪记录` 说明这段时间真的没出现情绪词；
② 历史对话要补：`node tools\seed-emotions.mjs --dry` 先看会补多少，去掉 `--dry` 真写（幂等）；
③ 嫌太吵就调 `emotion.windowHours` / `halfLifeHours`；只想记录、不想让她“带情绪说话”就把 `emotion.inject` 关掉（省 token）。
注意：**不会**像别家那样每条消息多调一次模型来判断情绪——这套是零模型调用，代价是只认词表里的词。

**Q：会不会很贵？**

分三块看，实测（记忆库 250 条，按 1.6 字/token；中文按 1 字/token 会更高）：

| 部分 | 什么时候花 | 量 |
| --- | --- | --- |
| 工具描述 + 环境提示 | **每轮都花**（进 system 前缀） | 点歌+记忆全开 ≈ 1,900 tok/轮；关掉点歌 ≈ 600 tok/轮 |
| 心情那一行 | 有情绪记录时每轮 | 约 33 字 ≈ 20~30 tok；**没有记录时 0** |
| 一次「想起来了」推送 | 命中时（约三成消息，受 15s 冷却） | 平均 159 字 ≈ 100~160 tok |
| 一次 `xingtuan_memory` / `xingtuan_emotion` 查询 | 她主动查时 | 平均 350 字 ≈ 220~350 tok |

所以**记忆和情绪本身都很便宜**（一天几十次也就一两万 token），固定开销才是大头。
只想要记忆就关掉 `song.enabled`；连心情那行都不想花就关 `emotion.inject`（记录照旧，只是不注入）。

**0.2.7 起最贵的那个工具没了**：口吻体检 `xingtuan_check` 已整块删除（它每查一次就是**一整轮上下文重发**，
比记忆贵一到两个数量级）。省下来的不止 token，还少一个工具描述进每轮前缀。

---

## 八、卸载

1. 退出 Coo
2. 删掉链接 `<Coo>\data\extensions\node_modules\cortico-world-xingtuan`（`cmd /c rmdir "…"`）
3. 删掉真身 `<Coo>\data\extensions\vendor\cortico-world-xingtuan`
4. `data\extensions\package.json` 里删掉那行依赖；`config.json` 的 `worlds` 里删掉 `xingtuan`
5. （可选）删掉 `<companion>\workspace\memory\entries.jsonl` 等文件

---

## 九、自检与跑分（不用装 Coo，不会碰你的记忆库）

两个脚本都只在**解压出来的包目录**里跑（Node 拒绝为 `node_modules` 下的 .ts 剥离类型）：

```powershell
node tools\selftest.mjs     # 178 项自检：时间词/流水解析/去重/检索/闸门/巩固/情绪/导航/治理/导入等
node tools\eval.mjs         # 用标注集跑命中率、MRR、精度（默认读 tools\eval-set.sample.jsonl）
```

> 发行包里用 `node install\selftest.mjs`（它会自己找 `extension\`，并拦住在 `node_modules` 里误跑）。

`eval.mjs` 的标注格式一行一条，换成你自己那 30 条就能复现「9/10」：

```jsonl
{"query":"昨天谁问的附伤机制","expectText":"附伤机制"}
{"query":"上次那个插件叫什么","expectIds":["e_20261026_私聊_231847_ab12cd"]}
```

```powershell
node tools\eval.mjs --set 你的标注.jsonl --memory "<companion>\workspace\memory" --cov 0.25 --topk 3
```

换 `--cov` 扫 0.15 / 0.2 / 0.25 / 0.3 就能看到「命中率 vs 误报」的平衡点。

---

## 十、打包发行（build-release）

发行包 = `extension/` + `install/` + `guide/` + 顶层文档 + `MANIFEST.json` + `checksums.txt`，
由脚本组装，别手拼：

```powershell
node tools\build-release.mjs            # → release\记忆星团-xingtuan-<版本>\
node tools\build-release.mjs --strict   # 隐私扫描有命中就失败（公开前必须）
node tools\build-release.mjs --smoke    # 在产物里跑一遍自检（源码在改动时尤其该加）
node tools\build-release.mjs --zip      # 额外压 zip（zip 内嵌时间戳，不保证可复现）
node tools\build-release.mjs --verify   # 重算 checksums.txt 校验
```

- **可复现**：文件按路径排序、mtime 固定（`SOURCE_DATE_EPOCH`，默认 `2026-01-01`）、
  MANIFEST 不写墙钟时间 —— 同一份源码重复构建，`checksums.txt` 应逐字节相同。
- **隐私**：默认**不**带 `tools/eval-set.jsonl`（60 条真实私聊标注）；`--strict` 遇到真实 QQ /
  作者本机路径会直接失败并删掉半成品。
- 发行包里 `node install\selftest.mjs` 可跑扩展自检，`install\verify.ps1` 做装后体检。

---

## 十一、许可

MIT。自用随意改；出了问题别找我赔（笑）。记忆系统还在迭代：时间线聚合、语义同义召回、
20 题问答基线评估都还没做，欢迎提 issue / 直接改。

