# 3001 常驻服务（novel-smith）
#
# 为什么要有这个脚本：每次改完代码要"重新起服务"，而 `next start` 一旦随终端关掉就没了，
# 页面打不开时说不清是"服务没起"还是"代码挂了"。这个脚本把这件事变成一个确定的动作：
#
#   .\scripts\serve.ps1            有服务就复用，没有就起（不重建）
#   .\scripts\serve.ps1 -Build     强制重建再起（改了代码用它）
#   .\scripts\serve.ps1 -Force     杀掉现有 3001 进程再起
#   .\scripts\serve.ps1 -Open      起完自动打开浏览器
#   .\scripts\serve.ps1 -Install   注册"登录时自动起"（计划任务，当前用户，无需管理员）
#   .\scripts\serve.ps1 -Uninstall 取消上面的自启
#
# 端口固定 3001（package.json 的 start 也是 -p 3001），不在这里做参数化——
# 端口一变，浏览器书签、文档里的地址、DSH 插件配置全要跟着改。

param(
  [switch]$Build,
  [switch]$Force,
  [switch]$Open,
  [switch]$Install,
  [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
# Invoke-WebRequest 在 5.1 里会刷一屏进度条，把真正的输出顶掉
$ProgressPreference = "SilentlyContinue"

$Port = 3001
$Root = Split-Path -Parent $PSScriptRoot
$Node = "C:\Program Files\nodejs\node.exe"
$Url = "http://127.0.0.1:$Port"
$TaskName = "novel-smith-3001"
$LogDir = Join-Path $Root "data"
$LogOut = Join-Path $LogDir "serve-3001.log"
$LogErr = Join-Path $LogDir "serve-3001.err.log"

function Get-Listener {
  $c = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  return $c
}

function Wait-Http {
  param([int]$Seconds = 25)
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    try {
      $r = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2
      if ($r.StatusCode -eq 200) { return $true }
    } catch { }
    Start-Sleep -Milliseconds 500
  }
  return $false
}

# ── 自启注册（不需管理员：写当前用户的 Run 键） ──────────────────────────
if ($Install) {
  $binPath = Join-Path $Root "node_modules\next\dist\bin\next"
  $cmd = "`"$Node`" `"$binPath`" start `"$Root`" -p $Port"
  $key = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
  New-ItemProperty -Path $key -Name "novel-smith-3001" -Value $cmd -PropertyType String -Force | Out-Null
  Write-Host "已加入登录启动项：novel-smith-3001"
  Write-Host "取消：.\scripts\serve.ps1 -Uninstall"
  exit 0
}

if ($Uninstall) {
  Remove-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" `
    -Name "novel-smith-3001" -ErrorAction SilentlyContinue
  Write-Host "已移除登录启动项：novel-smith-3001"
  exit 0
}

# ── 已有服务就复用 ────────────────────────────────────────────────────────
$listener = Get-Listener
if ($listener -and -not $Force) {
  $ok = Wait-Http 3
  Write-Host ("3001 已在运行：{0}{1}" -f $Url, $(if ($ok) { "" } else { "（端口在监听但页面不通，可能要 -Force）" }))
  if ($Open) { Start-Process $Url }
  exit 0
}

if ($listener -and $Force) {
  $procId = ($listener | Select-Object -First 1).OwningProcess
  Write-Host "停掉旧进程 PID=$procId"
  Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 1
}

# ── 需要构建吗 ────────────────────────────────────────────────────────────
Set-Location $Root
$buildId = Join-Path $Root ".next\BUILD_ID"
if ($Build -or -not (Test-Path $buildId)) {
  Write-Host "开始构建（next build）…"
  & $Node (Join-Path $Root "scripts\safe-build.mjs")
  if ($LASTEXITCODE -ne 0) { throw "构建失败（见上面输出）" }
}

# ── 起服务（独立于本终端，关掉窗口也不影响） ────────────────────────────────
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$bin = Join-Path $Root "node_modules\next\dist\bin\next"
# 目录参数显式给出（next start [directory]）：从快捷方式/自启项拉起时工作目录可能不对，
# 给了目录就跟 cwd 无关了。
#
# -UseNewEnvironment：不继承当前 shell 的环境块。
# 但 Git Bash 起的 PowerShell 会同时注入 PATH 与 Path 两个键，Start-Process 内部
# 建环境字典时会因重名直接抛「已添加项」——那种情况下退回 .NET 直接起（脚本内可用）。
$started = $false
try {
  Start-Process -FilePath $Node `
    -ArgumentList "`"$bin`" start `"$Root`" -p $Port" `
    -WorkingDirectory $Root `
    -WindowStyle Hidden `
    -UseNewEnvironment `
    -RedirectStandardOutput $LogOut `
    -RedirectStandardError $LogErr `
    -ErrorAction Stop
  $started = $true
} catch {
  Write-Host "Start-Process 不可用（$($_.Exception.Message)），改用 .NET 直接启动…"
}

if (-not $started) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $Node
  $psi.Arguments = "`"$bin`" start `"$Root`" -p $Port"
  $psi.WorkingDirectory = $Root
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  [System.Diagnostics.Process]::Start($psi) | Out-Null
}

if (Wait-Http 30) {
  Write-Host "已启动：$Url"
  Write-Host "日志：$LogOut"
  if ($Open) { Start-Process $Url }
  exit 0
}

Write-Host "启动失败，最近 20 行错误："
if (Test-Path $LogErr) { Get-Content $LogErr -Tail 20 }
exit 1
