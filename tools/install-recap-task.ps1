#Requires -Version 5.1
<#
.SYNOPSIS
  Liga (ou desliga) a ata automatica: watcher que gera e posta a ata de cada sessao.

.DESCRIPTION
  Cria um wrapper .cmd e registra a inicializacao no logon. Tenta primeiro uma
  tarefa agendada; se o Windows negar (sem elevacao), usa a chave Run do usuario,
  que nao exige administrador.

  Requisitos: OpenCode instalado e autenticado para o usuario do logon, e o
  C:\OpenSaga\.env com DISCORD_TOKEN.

.PARAMETER Remove
  Desliga a automacao.
#>
[CmdletBinding()]
param(
  [string]$RecapScript,
  [string]$Model = 'opencode/hy4-flash-free',
  [int]$IntervalSeconds = 30,
  [string]$TaskName = 'OpenSaga Recap',
  [string]$WrapperPath = (Join-Path $env:LOCALAPPDATA 'OpenSaga\recap-watch.cmd'),
  [switch]$Remove
)

$ErrorActionPreference = 'Stop'

if (-not $RecapScript) { $RecapScript = Join-Path $PSScriptRoot 'recap-opencode.ps1' }
$wrapper = $WrapperPath
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'

function Remove-Automation {
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  schtasks /delete /tn $TaskName /f 2>$null | Out-Null
  $ErrorActionPreference = $prev
  if (Test-Path $runKey) {
    $existing = (Get-ItemProperty -Path $runKey -Name $TaskName -ErrorAction SilentlyContinue)
    if ($existing) { Remove-ItemProperty -Path $runKey -Name $TaskName }
  }
  if (Test-Path -LiteralPath $wrapper) { Remove-Item -LiteralPath $wrapper -Force }
  Write-Host 'Automacao desligada.'
}

if ($Remove) { Remove-Automation; exit 0 }

if (-not (Test-Path -LiteralPath $RecapScript)) { throw "Script nao encontrado: $RecapScript" }

$opencode = Get-Command opencode.cmd -ErrorAction SilentlyContinue
if (-not $opencode) {
  Write-Warning 'opencode.cmd nao esta no PATH deste usuario. A automacao vai falhar ate o OpenCode ser instalado e autenticado.'
}

# The wrapper keeps quoting sane for both schtasks and the Run key, and sends
# the watcher output to a log: a hidden process that dies silently is invisible.
$wrapperDir = Split-Path -Parent $wrapper
if ($wrapperDir -and -not (Test-Path -LiteralPath $wrapperDir)) {
  New-Item -ItemType Directory -Force -Path $wrapperDir | Out-Null
}
$logPath = Join-Path $wrapperDir 'watcher.log'
$lines = @(
  '@echo off',
  ('echo [%DATE% %TIME%] start >> "{0}"' -f $logPath),
  ('powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -Watch -Post -Model "{1}" -IntervalSeconds {2} >> "{3}" 2>&1' -f $RecapScript, $Model, $IntervalSeconds, $logPath),
  ('echo [%DATE% %TIME%] exit %ERRORLEVEL% >> "{0}"' -f $logPath)
)
[IO.File]::WriteAllLines($wrapper, $lines, (New-Object System.Text.UTF8Encoding($false)))

$viaTask = $false
$prev = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
schtasks /create /tn $TaskName /tr "`"$wrapper`"" /sc onlogon /f 2>$null | Out-Null
if ($LASTEXITCODE -eq 0) { $viaTask = $true }
$ErrorActionPreference = $prev

if (-not $viaTask) {
  if (-not (Test-Path $runKey)) { New-Item -Path $runKey -Force | Out-Null }
  Set-ItemProperty -Path $runKey -Name $TaskName -Value "`"$wrapper`""
}

if ($viaTask) {
  Write-Host "Automacao ligada via tarefa agendada '$TaskName' (roda no proximo logon)."
} else {
  Write-Host "Automacao ligada via chave Run do usuario (roda no proximo logon)."
}
Write-Host "Wrapper: $wrapper"
Write-Host 'Para iniciar agora sem sair da sessao:'
Write-Host ("  Start-Process -WindowStyle Hidden -FilePath '{0}'" -f $wrapper)
Write-Host ("Para desligar: powershell -File {0} -Remove" -f $PSCommandPath)
