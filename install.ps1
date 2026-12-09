# install.ps1 —— 兼容入口（真正实现在 install\install.ps1）
#
# 老命令 `powershell -File .\install.ps1 -CooRoot "..."` 继续可用。
# 两种目录布局（发行包 extension\ / 源码仓根）install\install.ps1 都会自己认。
& (Join-Path $PSScriptRoot 'install\install.ps1') @args
exit $LASTEXITCODE
