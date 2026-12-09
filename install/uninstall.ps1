# uninstall.ps1 —— 把记忆星团从 Coo 里摘掉（默认不动你的记忆数据）
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File .\install\uninstall.ps1 -CooRoot "D:\Apps\Coopanion"
#   ... -Purge          连真身目录一起删（不留回滚余地）
#   ... -RemoveConfig   把 config.json 里的 worlds.xingtuan 整段删掉（默认只置 enabled=false）
#   ... -DryRun         只看会做什么
#
# 做的事：
#   1. Coo 在运行 → 先退出（不替你杀进程）
#   2. 备份 data\extensions\package.json 与 config.json
#   3. 删 node_modules 里的 junction（只删链接，不删 vendor 真身）
#   4. 从 data\extensions\package.json 的 dependencies 里删掉 cortico-world-xingtuan
#   5. config.json：worlds.xingtuan.enabled = false（-RemoveConfig 才整段删）
#   6. -Purge 时再删 vendor\cortico-world-xingtuan
#
# 不会做的事：**不碰 workspace\memory**（entries.jsonl / 每天的 md / 情绪台账都在那儿），
#             不删 coo 的日志、不删 cover-queue、不删 songbook。

[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$CooRoot,
  [Alias('DryRun')][switch]$WhatIf,
  [switch]$Purge,
  [switch]$RemoveConfig,
  [switch]$SkipRunningCheck
)

$ErrorActionPreference = 'Stop'
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Say($msg) { Write-Host $msg }
function Die($msg) { Write-Host "❌ $msg" -ForegroundColor Red; exit 1 }
function WriteJsonNoBom($path, $text) { [System.IO.File]::WriteAllText($path, $text, $Utf8NoBom) }

if (-not (Test-Path $CooRoot)) { Die "CooRoot 不存在：$CooRoot" }
$extDir = Join-Path $CooRoot 'data\extensions'
$vendorDir = Join-Path $extDir 'vendor\cortico-world-xingtuan'
$linkDir = Join-Path $extDir 'node_modules\cortico-world-xingtuan'
$extPkg = Join-Path $extDir 'package.json'
$companionCfg = Join-Path $CooRoot 'data\home\companion\config.json'
$memDir = Join-Path $CooRoot 'data\home\companion\workspace\memory'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

$realNote = if ($Purge) { '（-Purge：会删）' } else { '（保留，可重装）' }
$cfgNote = if ($RemoveConfig) { '（-RemoveConfig：整段删）' } else { '（只置 enabled=false）' }
Say "Coo 安装目录 : $CooRoot"
Say "扩展链接     : $linkDir"
Say "扩展真身     : $vendorDir $realNote"
Say "世界配置     : $companionCfg $cfgNote"

if (-not $SkipRunningCheck) {
  $running = Get-Process -Name 'Coopanion' -ErrorAction SilentlyContinue
  if ($running) {
    Say ""
    Say "⚠️  Coo 正在运行（PID $($running.Id -join ',')）。先完全退出再卸载。"
    if ($WhatIf) { Say '[DryRun] 继续显示预演操作；真实卸载前仍需完全退出 Coo。' }
    else { exit 2 }
  }
}

# ---------- 备份 ----------
if (-not $WhatIf) {
  foreach ($f in @($extPkg, $companionCfg)) {
    if (Test-Path $f) { Copy-Item $f "$f.bak-uninstall-$stamp" -Force; Say "已备份 $f.bak-uninstall-$stamp" }
  }
}

# ---------- 1. 删链接 ----------
if (Test-Path $linkDir) {
  $item = Get-Item $linkDir -Force
  $isLink = ($item.LinkType -ne $null) -and ($item.LinkType -ne '')
  if ($WhatIf) {
    Say "[DryRun] 会删链接 $linkDir$(if (-not $isLink) { '（注意：它现在是实体目录，不是链接）' })"
  } elseif ($isLink) {
    # PS 5.1 删 junction 会抛 NullReferenceException，用 rmdir
    & cmd /c rmdir "$linkDir" 2>$null | Out-Null
    if ([System.IO.Directory]::Exists($linkDir)) { [System.IO.Directory]::Delete($linkDir, $false) }
    Say "已删链接 $linkDir（vendor 真身没动）"
  } else {
    # 不是链接：可能是老装法，改名保命，绝不直接删
    Move-Item $linkDir "$linkDir.bak-uninstall-$stamp" -Force
    Say "它不是链接，已改名为 $linkDir.bak-uninstall-$stamp"
  }
} else {
  Say "链接不存在，跳过"
}

# ---------- 2. 删依赖登记 ----------
if (Test-Path $extPkg) {
  if ($WhatIf) {
    Say "[DryRun] 会从 $extPkg 的 dependencies 里删掉 cortico-world-xingtuan"
  } else {
    $pkg = Get-Content $extPkg -Raw -Encoding UTF8 | ConvertFrom-Json
    if ((@($pkg.PSObject.Properties.Name) -contains 'dependencies') -and
        (@($pkg.dependencies.PSObject.Properties.Name) -contains 'cortico-world-xingtuan')) {
      $pkg.dependencies.PSObject.Properties.Remove('cortico-world-xingtuan')
      WriteJsonNoBom $extPkg ($pkg | ConvertTo-Json -Depth 30)
      Say "已从 dependencies 删除 cortico-world-xingtuan"
    } else {
      Say "dependencies 里本来就没有它，跳过"
    }
  }
}

# ---------- 3. 关世界 ----------
if (Test-Path $companionCfg) {
  if ($WhatIf) {
    if ($RemoveConfig) { Say "[DryRun] 会删掉 config.json 的 worlds.xingtuan" }
    else { Say "[DryRun] 会把 worlds.xingtuan.enabled 置为 false" }
  } else {
    $cfg = Get-Content $companionCfg -Raw -Encoding UTF8 | ConvertFrom-Json
    $hasFt = (@($cfg.PSObject.Properties.Name) -contains 'worlds') -and
             (@($cfg.worlds.PSObject.Properties.Name) -contains 'xingtuan')
    if ($hasFt -and $RemoveConfig) {
      $cfg.worlds.PSObject.Properties.Remove('xingtuan')
      WriteJsonNoBom $companionCfg ($cfg | ConvertTo-Json -Depth 60)
      Say "已删除 worlds.xingtuan（配置项一起没了；重装会回到默认值）"
    } elseif ($hasFt) {
      $cfg.worlds.xingtuan | Add-Member -MemberType NoteProperty -Name enabled -Value $false -Force
      WriteJsonNoBom $companionCfg ($cfg | ConvertTo-Json -Depth 60)
      Say "已把 worlds.xingtuan.enabled 置为 false（配置项保留，重装直接生效）"
    } else {
      Say "config.json 里没有 worlds.xingtuan，跳过"
    }
  }
}

# ---------- 4. 可选：删真身 ----------
if ($Purge) {
  if (Test-Path $vendorDir) {
    if ($WhatIf) { Say "[DryRun] 会删真身 $vendorDir" }
    else { Remove-Item $vendorDir -Recurse -Force; Say "已删真身 $vendorDir" }
  } else {
    Say "真身目录不存在，跳过"
  }
}

# ---------- 5. 写回自检 ----------
if (-not $WhatIf) {
  foreach ($f in @($extPkg, $companionCfg)) {
    if (-not (Test-Path $f)) { continue }
    try {
      $bytes = [System.IO.File]::ReadAllBytes($f)
      $hasBom = ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF)
      Get-Content $f -Raw -Encoding UTF8 | ConvertFrom-Json | Out-Null
      if ($hasBom) { Say "FAIL $f 写回带了 BOM（Node 会解析失败）" }
      else { Say "OK   $f 校验通过" }
    } catch {
      Say "FAIL $f 写回后解析失败：$($_.Exception.Message)"
    }
  }
}

Say ""
Say "记忆数据**没有动**：$memDir"
Say "（entries.jsonl / 每天的 md / 情绪台账 / 备份都在；要彻底清掉请自己删那个目录）"
Say ""
Say "如果只是想升级：不用卸载，直接跑 install\install.ps1，再完全退出并重开 Coo。"
