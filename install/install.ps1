# install.ps1 —— 把记忆星团装进 Coo（Windows）
#
# 用法（两种目录布局都认）：
#   发行包：  powershell -ExecutionPolicy Bypass -File .\install\install.ps1 -CooRoot "D:\Apps\Coopanion"
#   源码仓：  powershell -ExecutionPolicy Bypass -File .\install\install.ps1 -CooRoot "D:\Apps\Coopanion"
#   预演：    ... -DryRun      （只打印会做什么，不写任何文件）
#
# 做的事：
#   1. 校验 CooRoot 是不是 Coo 目录（有 resources\app 或 Coopanion.exe）
#   2. 若 Coo 在运行 → 提示先退出（不替你杀进程，避免丢她正在写的东西）
#   3. 备份 data\extensions\package.json 与 config.json
#   4. 复制插件本体到 <Coo>\data\extensions\vendor\cortico-world-xingtuan（node_modules 外面！）
#      再建 node_modules\cortico-world-xingtuan → vendor 的 junction
#   5. 在 data\extensions\package.json 里登记依赖（指向 vendor）
#   6. 在 data\home\companion\config.json 的 worlds 里开启 xingtuan
#   7. 写回自检（BOM / 可解析）
#
# 2026-10-28 修（这三条以前都会坑人）：
#   · 本文件必须以「UTF-8 with BOM」保存：Windows PowerShell 5.1 读无 BOM 的 UTF-8 会按 GBK
#     解码，中文变乱码、引号被吞，脚本直接语法错误、一行都不跑。
#   · 写 JSON 一律用 [IO.File]::WriteAllText + UTF8Encoding($false)，不要用 Set-Content -Encoding UTF8
#     （5.1 下它写的是带 BOM 的 UTF-8，Node 的 JSON.parse 会报 Unexpected token '\uFEFF'，
#       把 Coo 的 config.json 读挂）。
#   · 包不能直接放进 node_modules：Coo 更新别的扩展时会跑 `pnpm install`，pnpm 会把
#     「不是它装的」目录挪进 node_modules\.ignored，file: 依赖随即失效、扩展从世界里消失。
#     现在放 vendor + junction，pnpm 最多删链接，删不掉真身。
#
# 2026-10-31：拆到 install\ 下，目录布局自适应（发行包 extension\ / 源码仓根），并加 -DryRun。

[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$CooRoot,
  [Alias('DryRun')][switch]$WhatIf,
  [switch]$SkipRunningCheck
)

$ErrorActionPreference = 'Stop'
$SelfDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PkgRoot = Split-Path -Parent $SelfDir
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false, $true)

function Say($msg) { Write-Host $msg }
function Die($msg) { Write-Host "❌ $msg" -ForegroundColor Red; exit 1 }
function WriteJsonNoBom($path, $text) {
  [System.IO.File]::WriteAllText($path, $text, $Utf8NoBom)
}
function ConvertFromJsonObject($text, $label) {
  if (-not $text.TrimStart().StartsWith('{')) { throw "$label 必须是 JSON 对象" }
  $obj = ConvertFrom-Json -InputObject $text
  if ($obj -isnot [pscustomobject]) { throw "$label 必须是 JSON 对象" }
  return $obj
}
function ReadJsonObject($path) {
  $text = $Utf8NoBom.GetString([System.IO.File]::ReadAllBytes($path)).TrimStart([char]0xFEFF)
  ConvertFromJsonObject $text $path
}
function GetJsonChildObject($parent, $name, $label) {
  $property = $parent.PSObject.Properties[$name]
  if ($null -eq $property) {
    $parent | Add-Member -MemberType NoteProperty -Name $name -Value ([pscustomobject]@{})
  } elseif ($property.Value -isnot [pscustomobject]) {
    throw "$label 必须是 JSON 对象"
  }
  return $parent.PSObject.Properties[$name].Value
}

# ---------- 0. 定位插件本体 ----------
# 注意：PowerShell 变量不区分大小写 —— 插件目录和 Coo 的 extensions 目录千万别都叫 $extDir
if (Test-Path (Join-Path $PkgRoot 'extension\package.json')) {
  $PluginDir = Join-Path $PkgRoot 'extension'        # 发行包：extension\
  $Layout = '发行包'
} elseif (Test-Path (Join-Path $PkgRoot 'package.json')) {
  $PluginDir = $PkgRoot                             # 源码仓：仓库根就是插件
  $Layout = '源码仓'
} else {
  Die "找不到插件本体：既没有 $PkgRoot\extension\package.json，也没有 $PkgRoot\package.json"
}

$extPkgMeta = ReadJsonObject (Join-Path $PluginDir 'package.json')
if ($extPkgMeta.name -ne 'cortico-world-xingtuan') { Die "插件包名不对：$($extPkgMeta.name)（应为 cortico-world-xingtuan）" }

# ---------- 1. 校验 Coo ----------
if (-not (Test-Path $CooRoot)) { Die "CooRoot 不存在：$CooRoot" }
$CooRoot = (Resolve-Path -LiteralPath $CooRoot).ProviderPath
$hasApp = Test-Path (Join-Path $CooRoot 'resources\app')
$hasExe = Test-Path (Join-Path $CooRoot 'Coopanion.exe')
if (-not ($hasApp -or $hasExe)) { Die "$CooRoot 看起来不是 Coo 安装目录（既没有 resources\app 也没有 Coopanion.exe）" }

$cooExtDir = Join-Path $CooRoot 'data\extensions'
$vendorDir = Join-Path $cooExtDir 'vendor'
$destDir = Join-Path $vendorDir 'cortico-world-xingtuan'
$linkDir = Join-Path $cooExtDir 'node_modules\cortico-world-xingtuan'
$extPkg = Join-Path $cooExtDir 'package.json'
$companionCfg = Join-Path $CooRoot 'data\home\companion\config.json'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

# 防呆：如果当前就在已安装的 vendor 目录里，别再对自己装一遍（会把 install/guide 烤丢）
$pluginPath = (Resolve-Path $PluginDir).Path.TrimEnd('\')
$vendorPath = (Join-Path $CooRoot 'data\extensions\vendor\cortico-world-xingtuan').TrimEnd('\')
if ($pluginPath -ieq $vendorPath) {
  Die "当前目录就是已安装的扩展本体（$vendorPath），别对自己安装。请回到解压出来的发行包目录再跑。"
}

Say "布局         : $Layout（插件本体 $PluginDir）"
Say "版本         : v$($extPkgMeta.version)"
Say "Coo 安装目录 : $CooRoot"
Say "扩展真身目录 : $destDir"
Say "node_modules : $linkDir（junction）"
Say "世界配置     : $companionCfg"

# ---------- 2. 运行中检查 ----------
if (-not $SkipRunningCheck) {
  $running = Get-Process -Name 'Coopanion' -ErrorAction SilentlyContinue
  if ($running) {
    Say ""
    Say "⚠️  Coo 正在运行（PID $($running.Id -join ',')）。"
    Say "    运行中改 config.json 会被内存态回写覆盖。请先「完全退出 Coo」再跑本脚本。"
    Say "    （确认已退出仍报，用 -SkipRunningCheck）"
    exit 2
  }
}

$depName = 'cortico-world-xingtuan'
$depPath = 'file:./vendor/cortico-world-xingtuan'
try {
  if (Test-Path -LiteralPath $extPkg) {
    $pkg = ReadJsonObject $extPkg
  } else {
    $pkg = [pscustomobject]@{ name = 'extensions'; private = $true; version = '1.0.0' }
  }
  $dependencies = GetJsonChildObject $pkg 'dependencies' "${extPkg} 的 dependencies"
  $registered = $dependencies.PSObject.Properties[$depName].Value
  $writePkg = $registered -isnot [string] -or $registered -cne $depPath
  if ($writePkg) { $dependencies | Add-Member -MemberType NoteProperty -Name $depName -Value $depPath -Force }

  $hasConfig = Test-Path -LiteralPath $companionCfg
  $writeConfig = $false
  if ($hasConfig) {
    $cfg = ReadJsonObject $companionCfg
    $worlds = GetJsonChildObject $cfg 'worlds' "${companionCfg} 的 worlds"
    $world = GetJsonChildObject $worlds 'xingtuan' "${companionCfg} 的 worlds.xingtuan"
    $enabled = $world.PSObject.Properties['enabled'].Value
    $writeConfig = $enabled -isnot [bool] -or -not $enabled
    if ($writeConfig) { $world | Add-Member -MemberType NoteProperty -Name enabled -Value $true -Force }
  }
} catch {
  Die "配置预检失败：$($_.Exception.Message)"
}

# ---------- 3. 备份 ----------
if ($WhatIf) {
  Say "[DryRun] 会先备份 package.json / config.json（.bak-$stamp）"
} else {
  foreach ($f in @($extPkg, $companionCfg)) {
    if (Test-Path $f) {
      Copy-Item $f "$f.bak-$stamp" -Force
      Say "已备份 $f.bak-$stamp"
    }
  }
}

# ---------- 4. 复制到 vendor ----------
# 这些顶层项不进 vendor：开发/打包用的东西，插件运行时不需要
$skipTop = @('node_modules', '.git', '.tmp', 'tmp', 'release', 'releases', 'backups', 'install', 'guide', 'patch')
if ($WhatIf) {
  Say "[DryRun] 会把 $PluginDir 复制到 $destDir（排除：$($skipTop -join ', ')；跳过 *.bak*），再建 junction → $linkDir"
} else {
  if (-not (Test-Path $cooExtDir)) { New-Item -ItemType Directory -Path $cooExtDir -Force | Out-Null }
  New-Item -ItemType Directory -Path $vendorDir -Force | Out-Null
  if (Test-Path $destDir) {
    # 保命：语义兜底把 @xenova/transformers 装在 vendor 的 node_modules 里，
    # 直接改名重建会把它连同 22.9MB 模型一起弄丢（0.6.18 起有这条线）。
    $nmKeep = ''
    if (Test-Path (Join-Path $destDir 'node_modules')) {
      $nmKeep = Join-Path $vendorDir ".node_modules-keep-$stamp"
      Move-Item (Join-Path $destDir 'node_modules') $nmKeep
      Say "先保留已装的 node_modules（语义依赖 @xenova/transformers 在里面）"
    }
    $bak = "$destDir.bak-$stamp"
    Say "已存在旧版本，先改名备份：$bak"
    Move-Item $destDir $bak
  }
  New-Item -ItemType Directory -Path $destDir -Force | Out-Null
  $items = Get-ChildItem -Path $PluginDir -Force | Where-Object { $_.Name -notin $skipTop -and $_.Name -notlike '*.bak*' }
  foreach ($it in $items) {
    Copy-Item -Path $it.FullName -Destination $destDir -Recurse -Force
  }
  Say "已复制到 $destDir（$(@($items).Count) 个顶层项）"
  if ($nmKeep -and (Test-Path $nmKeep)) {
    Move-Item $nmKeep (Join-Path $destDir 'node_modules')
    Say "node_modules 已放回（@xenova/transformers 没丢）"
  }

  # 把 node_modules 里可能存在的旧「实体目录」挪开（老版本安装方式），再建链接
  if (Test-Path $linkDir) {
    $linkItem = Get-Item $linkDir -Force
    $isLink = ($linkItem.LinkType -ne $null) -and ($linkItem.LinkType -ne '')
    if ($isLink) {
      # PS 5.1 的 Remove-Item 删 junction 会抛 NullReferenceException（已知 bug），
      # 改用 rmdir：只删链接本身，不会动 vendor 里的真身。
      & cmd /c rmdir "$linkDir" 2>$null | Out-Null
      if ([System.IO.Directory]::Exists($linkDir)) { [System.IO.Directory]::Delete($linkDir, $false) }
    } else {
      $oldBak = "$linkDir.bak-$stamp"
      Say "node_modules 里有旧的实体目录，先改名备份：$oldBak"
      Move-Item $linkDir $oldBak -Force
    }
  }
  # junction 不需要管理员权限；目标用绝对路径
  New-Item -ItemType Junction -Path $linkDir -Target $destDir | Out-Null
  Say "已建立链接：$linkDir → $destDir"
}

# ---------- 5. 登记依赖 ----------
if (-not $writePkg) {
  Say "依赖路径已正确，跳过写回 $extPkg"
} elseif ($WhatIf) {
  Say "[DryRun] 会在 $extPkg 的 dependencies 里登记 $depName → $depPath"
} else {
  WriteJsonNoBom $extPkg (ConvertTo-Json -InputObject $pkg -Depth 100)
  Say "已在 $extPkg 登记依赖"
}

# ---------- 6. 开启 world ----------
if (-not $hasConfig) {
  Say "WARN 没找到 $companionCfg（Coo 还没初始化过？先启动一次 Coo 再装扩展）"
} elseif (-not $writeConfig) {
  Say "worlds.xingtuan 已开启，跳过写回 $companionCfg"
} elseif ($WhatIf) {
  Say "[DryRun] 会在 $companionCfg 的 worlds 里加 `"xingtuan`": { `"enabled`": true }"
} else {
  WriteJsonNoBom $companionCfg (ConvertTo-Json -InputObject $cfg -Depth 100)
  Say "已开启 worlds.xingtuan"
}

# ---------- 7. 写回自检（BOM / 可解析）----------
if (-not $WhatIf) {
  $jsonPaths = @($extPkg)
  if ($hasConfig) { $jsonPaths += $companionCfg }
  foreach ($f in $jsonPaths) {
    try {
      $text = $Utf8NoBom.GetString([System.IO.File]::ReadAllBytes($f))
      if ($text.StartsWith([string][char]0xFEFF, [StringComparison]::Ordinal)) { throw '含 UTF-8 BOM' }
      ConvertFromJsonObject $text $f | Out-Null
    } catch {
      Die "FAIL $f 校验失败：$($_.Exception.Message)。备份：$f.bak-$stamp"
    }
    Say "OK   $f 校验通过（无 BOM、可解析）"
  }
}

Say ""
Say "下一步："
Say "  1) 重启 Coo（必须完全退出再打开，新代码才会加载）"
Say "  2) 体检：node `"$destDir\tools\doctor.mjs`" --coo `"$CooRoot`""
Say "     或：powershell -ExecutionPolicy Bypass -File `"$(Split-Path -Parent $MyInvocation.MyCommand.Path)\verify.ps1`" -CooRoot `"$CooRoot`""
Say "  3) 冒烟：群里说句话 → 等 1~2 分钟 → 看 <companion>\workspace\memory\<今天>\ 有没有 md"
Say ""
Say "不想要了：删掉 $linkDir（链接）和 $destDir（真身），把 *.bak-$stamp 改名回去，"
Say "并从 $extPkg 与 $companionCfg 里删掉 xingtuan 相关条目；或跑 install\uninstall.ps1（不会删记忆数据）。"
