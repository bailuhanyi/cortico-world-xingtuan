# 安装指南（给 DSH / 给会命令行的人）

> 读者是**执行安装的 agent 或人**，不是最终用户。最终用户只需要读 `START_HERE.md`。
> 目标：把记忆星团装进 Coo，并且**验证它真的在记事**，而不是"看起来装上了"。

---

## 1. 包长什么样

```
<包根>\
├── extension\          ← 插件本体（package.json / src / dist / tools / ENV_PROMPT.md）
├── install\
│   ├── install.ps1     ← 安装（-DryRun 预演）
│   ├── verify.ps1      ← 装后自检（只读）
│   ├── uninstall.ps1   ← 卸载（默认不删记忆数据）
│   └── selftest.mjs    ← 178 项自检（不需要 Coo）
├── guide\              ← 本目录
├── START_HERE.md
├── README.md
├── MANIFEST.json
└── checksums.txt
```

插件本体也可以直接是源码仓根（没有 `extension\` 时，脚本自动认仓库根）。
两种布局 `install.ps1` / `verify.ps1` / `selftest.mjs` 都认。

---

## 2. 前置检查（30 秒）

```powershell
# ① Coo 在哪：拿到正在跑的进程路径，去掉 \Coopanion.exe 就是 CooRoot
Get-Process Coopanion -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Path

# ② Node 版本（< 22.6 直接停；建议 22.18+，那是类型剥离默认开启的版本）
node -v

# ③ 插件清单（确认是世界扩展、api 6）
Get-Content .\extension\package.json -Raw -Encoding UTF8 | ConvertFrom-Json |
  Select-Object name, version, @{n='kind';e={$_.cortico.kind}}, @{n='api';e={$_.cortico.api}}
```

判断标准：

| 检查 | 通过条件 | 不通过怎么办 |
|---|---|---|
| CooRoot | 目录下有 `Coopanion.exe` 或 `resources\app` | 问用户 Coo 装在哪；常见 `C:\Users\<用户>\Coopanion`、`D:\Apps\Coopanion` |
| Node | `v22.6` 以上 | 装 Node LTS；Coo 自带的 tsx 不受影响，但 `tools\` 跑不了 |
| api | `cortico.api = 6`、`kind = world` | 版本对不上会被 Coo 拒绝加载，不要硬装 |

**Coo 必须完全退出**再装：运行中的 Coo 会把内存里的配置回写 `config.json`，盖掉你写的。
`install.ps1` 检测到进程会 `exit 2`（可用 `-SkipRunningCheck` 强行继续，但不建议）。

---

## 3. 安装

```powershell
# 先预演：只打印会做什么，不写任何文件
powershell -ExecutionPolicy Bypass -File .\install\install.ps1 -CooRoot "<CooRoot>" -DryRun

# 真装
powershell -ExecutionPolicy Bypass -File .\install\install.ps1 -CooRoot "<CooRoot>"
```

它会：

1. 校验 CooRoot 与包名（`cortico-world-xingtuan`）
2. 备份 `data\extensions\package.json` 与 `config.json`（`.bak-<时间戳>`）
3. 把 `extension\` 复制到 `<Coo>\data\extensions\vendor\cortico-world-xingtuan`
4. 建 junction：`node_modules\cortico-world-xingtuan` → 上面那个目录
5. 在 `data\extensions\package.json` 的 `dependencies` 里登记 `file:` 依赖
6. 在 `config.json` 的 `worlds` 里置 `xingtuan.enabled = true`
7. 写回自检（JSON 无 BOM、可解析）

**为什么是 vendor + junction 而不是直接放 node_modules**（别"优化"这一步）：
Coo 更新别的扩展时会跑 `pnpm install`，pnpm 会把"不是它装的"目录挪进 `node_modules\.ignored`，
`file:` 依赖随即失效，扩展从世界里消失（2026-10-28 实测）。放 vendor 后 pnpm 最多删链接，删不掉真身。

装完 **必须重启 Coo**（完全退出再打开），新代码才会加载。

---

## 4. 校验（三层，缺一不可）

### 4.1 自检（不需要 Coo，30 秒）

```powershell
node .\install\selftest.mjs
```

期望最后一行：`===== 178 通过 / 0 失败 =====`。

### 4.2 装后体检（需要已装 + 已配置）

```powershell
powershell -ExecutionPolicy Bypass -File .\install\verify.ps1 -CooRoot "<CooRoot>"
```

它会跑 `doctor`（十项）+ 版本一致性 + 记忆目录可写 + Node 版本。期望结尾：

```
✓ 自检通过
```

退出码：`0` 全过 / `1` 有硬问题 / `2` 缺参数。
沙箱或只读环境下写测试会误报，可加 `-SkipWriteCheck`（这时"可写"由人工确认）。

### 4.3 面板与冒烟（需要 Coo 启动）

1. 面板「世界」里 **记忆星团** 状态 `active`
2. 扩展页 6 个页签：`星图 ｜ 记忆导航 ｜ 情绪 ｜ 记忆审核 ｜ 配置 ｜ 记忆星团 · 环境提示词`
3. 工具 6 个：`xingtuan_memory` / `xingtuan_evidence` / `xingtuan_audit` / `xingtuan_review` / `xingtuan_emotion` / `xingtuan_song`
4. 让用户在任意会话说一句有辨识度的话 → **等 1~2 分钟** → 查归档：

```powershell
Get-ChildItem "<CooRoot>\data\home\companion\workspace\memory" -Recurse -Filter *.md |
  Where-Object { $_.LastWriteTime -gt (Get-Date).AddMinutes(-10) } | Select-Object FullName
```

**有 md = 归档通了**。归档不通时，所有记忆功能都是空的，`xingtuan_memory` 只会一直说"没有相关的"。

---

## 5. 排查顺序（按这个顺序查，别跳）

1. **Coo 重启了吗** —— 装完不重启，面板上什么都没有。这是第一原因，比任何配置都常见。
2. **依赖登记了吗** —— `<Coo>\data\extensions\package.json` 里有没有
   `"cortico-world-xingtuan": "file:...vendor..."`。没有就重跑 `install.ps1`。
3. **世界开了吗** —— `config.json` 的 `worlds.xingtuan.enabled` 是不是 `true`；`doctor` 最后一行会直说。
4. **归档有没有落盘** —— `workspace\memory\<今天>\*.md` 在不在。不在就去看
   `<Coo>\data\logs\core.log` 里 qqbot 写的事件正文长什么样；解析入口是 `src/world.ts` 的 `parseQqLine()`，
   认不出就整条丢弃。**先确认格式，再改代码。**
5. **有 md 但条目是 0** —— 归档行必须是 `- HH:MM:SS **昵称**：正文`；纯语气句（"哈"、"6"）和纯表情本来就不抽。
6. **`xingtuan_memory` 说"没有相关的"** —— 先看 `entries.jsonl` 条数（`doctor` 第四行）。条数为 0 是第 4 步的问题；
   有几百条还查不到，是查询太模糊（让她带上原词），不是坏了。
7. **`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`** —— 在 `node_modules` 里跑了 `.ts`。
   回解压目录跑 `node install\selftest.mjs`，或在扩展目录跑 `tools\doctor.mjs`（纯 JS）。
8. **`.ps1` 报"字符串缺少终止符"/中文乱码** —— 脚本丢了 UTF-8 BOM（PS 5.1 按 GBK 解码）。
   补它：发行包里 `node extension\tools\fix-ps1-bom.mjs`，源码仓里 `node tools\fix-ps1-bom.mjs`。
9. **装完能用，过一阵没了** —— pnpm 清过 `node_modules`。重跑 `install.ps1`（vendor 真身还在，会重新链）。
10. **点唱红灯** —— 那是 cover-queue 的 runner 没起，与记忆无关；`doctor` 会写原因。

---

## 6. 回滚与卸载

```powershell
# 预演
powershell -ExecutionPolicy Bypass -File .\install\uninstall.ps1 -CooRoot "<CooRoot>" -DryRun

# 摘掉（保留 vendor 真身和配置，方便重装）
powershell -ExecutionPolicy Bypass -File .\install\uninstall.ps1 -CooRoot "<CooRoot>"

# 连真身一起删
... -Purge

# 连 worlds.xingtuan 配置一起删
... -RemoveConfig
```

**卸载永远不碰 `workspace\memory`。** 要删记忆是用户自己的决定，别替用户做。

升级不需要卸载：直接重跑 `install.ps1`，然后完全退出并重开 Coo。

> 0.6.18 起有一条可选的语义依赖（`@xenova/transformers`，装在 vendor 的 `node_modules` 里）。
> `install.ps1` 会在重建前把那个 `node_modules` 挪出来、拷完再放回去 —— 所以升级不会丢。
> 但如果 vendor 里还有**手工改过的源文件**（同事会话直接写进 vendor 的那种），先跑
> `deploy-xingtuan.ps1 -Check` 把差异合回源码，再升级，否则会被 `.bak-<时间戳>` 盖住。

---

## 7. 禁止事项

- ❌ 不要把插件目录直接复制进 `node_modules`（见 §3 的 pnpm 说明）
- ❌ 不要在 Coo 运行时改 `config.json`（会被内存态回写覆盖）
- ❌ 不要为了"修好"去删 `entries.jsonl` / `.ingest-state.json`
- ❌ 不要改 `src\` 里的检索系数来"调效果" —— 先跑 `tools\eval.mjs` 拿数字
- ❌ 不要把用户的 `workspace\memory` 或 `eval-set.jsonl` 之类的真实语料放进公开仓库 / issue
- ❌ 不要 kill Coo 进程来"重启" —— 用正常退出，避免她正在写的东西丢

---

## 8. 失败时该汇报什么

按这个模板给用户/上游，比"装不上"有用一百倍：

```
Coo 版本 / 安装路径：
Node 版本：
包版本（package.json version）：
执行到哪一步（install / verify / selftest / 冒烟）：
完整命令：
完整输出（含退出码）：
core.log 最后 30 行：
```
