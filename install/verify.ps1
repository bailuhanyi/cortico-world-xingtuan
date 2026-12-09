# verify.ps1 —— 装完自检（只读，不改任何文件）
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File .\install\verify.ps1 -CooRoot "D:\Apps\Coopanion"
#
# 它做四件事：
#   1. 跑扩展自带的 doctor（十项体检），看进程退出码【0 = 装了且开着】
#   2. 比对「已装版本」与「本包版本」是否一致（装完没重启、或装的是旧包，这里会露出来）
#   3. 试写一次记忆目录（装完不可写，是最常见的权限问题）
#   4. 检查 Node 版本（< 22.6 直接报，别等 Coo 里报看不懂的错）
#
# 退出码：0 全过 / 1 有硬问题 / 2 参数缺失

[CmdletBinding()]
param(
  [string]$CooRoot = '',
  # 沙箱/只读环境里跑（比如 CI、或 agent 被限制写 Coo 目录）时跳过写测试
  [switch]$SkipWriteCheck
)

$ErrorActionPreference = 'Stop'
# PS 5.1 默认按 ANSI 解码子进程输出，node 输出的是 UTF-8 —— 不设这行，中文全变乱码
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

$SelfDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PkgRoot = Split-Path -Parent $SelfDir
$fail = 0
$warn = 0

function Ok($msg)   { Write-Host "✅ $msg" -ForegroundColor Green }
function Bad($msg)  { Write-Host "❌ $msg" -ForegroundColor Red; $script:fail += 1 }
function Warn($msg) { Write-Host "⚠️  $msg" -ForegroundColor Yellow; $script:warn += 1 }

# ---------- 0. 定位 ----------
if (Test-Path (Join-Path $PkgRoot 'extension\package.json')) {
  $ExtDir = Join-Path $PkgRoot 'extension'
} elseif (Test-Path (Join-Path $PkgRoot 'package.json')) {
  $ExtDir = $PkgRoot
} else {
  Write-Host "❌ 找不到插件本体（既没有 extension\package.json，也没有 package.json）" -ForegroundColor Red
  exit 1
}
$localVer = (Get-Content (Join-Path $ExtDir 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version

if (-not $CooRoot) {
  $envDir = [Environment]::GetEnvironmentVariable('XINGTUAN_DATA_DIR')
  if ($envDir -and (Test-Path $envDir)) {
    $CooRoot = (Resolve-Path (Join-Path $envDir '..\..\..')).Path
  } else {
    Write-Host "❌ 缺 -CooRoot。例：" -ForegroundColor Red
    Write-Host '   .\install\verify.ps1 -CooRoot "D:\Apps\Coopanion"'
    exit 2
  }
}
if (-not (Test-Path $CooRoot)) { Write-Host "❌ CooRoot 不存在：$CooRoot" -ForegroundColor Red; exit 2 }

$vendor = Join-Path $CooRoot 'data\extensions\vendor\cortico-world-xingtuan'
$installedVer = ''
if (Test-Path (Join-Path $vendor 'package.json')) {
  try { $installedVer = (Get-Content (Join-Path $vendor 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version } catch { }
}

Write-Host "=== 记忆星团 · 装后自检 ==="
Write-Host "本包版本 : v$localVer"
Write-Host "Coo 目录 : $CooRoot"
Write-Host ""

# ---------- 1. Node ----------
$nodeRaw = ''
try { $nodeRaw = (& node -v) 2>$null } catch { }
if (-not $nodeRaw) {
  Bad 'Node 不在 PATH 里（Coo 自带的 tsx 不受影响，但 tools\ 下的脚本跑不了）'
} else {
  $nodeOk = $false
  if ($nodeRaw -match '^v(\d+)\.(\d+)') {
    $maj = [int]$Matches[1]; $min = [int]$Matches[2]
    # 22.6 起有类型剥离（要 flag），22.18 起默认开
    $nodeOk = ($maj -gt 22) -or ($maj -eq 22 -and $min -ge 6)
  }
  if ($nodeOk) { Ok "Node $nodeRaw" } else { Bad "Node $nodeRaw 太旧（要 >= 22.6，建议 22.18+）" }
}

# ---------- 2. doctor ----------
$doctor = Join-Path $ExtDir 'tools\doctor.mjs'
if (-not (Test-Path $doctor)) {
  Bad "缺少 $doctor（包不完整？）"
} else {
  Push-Location $ExtDir
  try {
    & node 'tools\doctor.mjs' --coo "$CooRoot"
    $docCode = $LASTEXITCODE
  } finally { Pop-Location }
  if ($docCode -eq 0) { Ok 'doctor 退出码 0（扩展已装且世界已开启）' }
  else { Bad "doctor 退出码 $docCode（见上方 ❌ 行；世界没开或没装好）" }
}

# ---------- 3. 版本一致性 ----------
if (-not $installedVer) {
  Bad '没找到已装扩展的 package.json（vendor\cortico-world-xingtuan）'
} elseif ($installedVer -eq $localVer) {
  Ok "已装版本 v$installedVer 与本包一致"
} else {
  Bad "已装 v$installedVer ≠ 本包 v$localVer（装的是旧包，或装完改了版本号）"
  Write-Host '   → 重跑 install\install.ps1，然后完全退出并重开 Coo' -ForegroundColor DarkGray
}

# ---------- 4. 记忆目录可写 ----------
$companion = Join-Path $CooRoot 'data\home\companion'
$memDir = Join-Path $companion 'workspace\memory'
if ($SkipWriteCheck) {
  Warn '跳过写测试（-SkipWriteCheck）'
} elseif (-not (Test-Path $memDir)) {
  Warn "记忆目录还不存在：$memDir（可先运行 node tools\init-data.mjs --coo `"$CooRoot`" 预建骨架；第一次启动并收到消息后也会创建）"
} else {
  $probe = Join-Path $memDir '.verify-write-test'
  try {
    [System.IO.File]::WriteAllText($probe, 'ok')
    Remove-Item $probe -Force
    Ok "记忆目录可写：$memDir"
  } catch {
    Bad "记忆目录不可写：$memDir（$($_.Exception.Message)）"
  }
}

# ---------- 5. 结果 ----------
Write-Host ''
if ($fail -gt 0) {
  Write-Host "✗ 自检未通过：$fail 个硬问题，$warn 个提醒" -ForegroundColor Red
  Write-Host '  排查顺序见 guide\INSTALL_FOR_DSH.md 第 5 节。' -ForegroundColor DarkGray
  exit 1
}
Write-Host "✓ 自检通过（$warn 个提醒不阻塞）" -ForegroundColor Green
Write-Host '  还要做一次「真在记事」的冒烟：说句话 → 等 1~2 分钟 → 看 memory\<今天>\ 有没有 md。'
exit 0
