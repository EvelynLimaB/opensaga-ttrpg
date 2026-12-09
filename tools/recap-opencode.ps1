#Requires -Version 5.1
<#
.SYNOPSIS
  Gera a ata de uma sessao do OpenSaga com o OpenCode e, opcionalmente, posta no Discord.

.DESCRIPTION
  O bot grava transcript.srt na pasta da sessao. Este script pega essa transcricao,
  manda para uma sessao do OpenCode com o schema de ata, grava recap.md ao lado e,
  com -Post, publica o resumo no canal de transcricao usando o token do proprio bot.

  Com -Watch, fica rodando: processa cada sessao nova assim que o bot termina a
  entrega (delivery-status.json presente) e ainda nao existe recap.md.

.PARAMETER SessionDir
  Pasta da sessao. Sem isso, usa a mais recente em -RecordingsDir que tenha
  transcript.srt e ainda nao tenha recap.md.

.PARAMETER Model
  Modelo do OpenCode (provider/model). Padrao: opencode/hy4-flash-free

  Medido no mesmo SRT (sessao de ~1h, 132 KB):
    opencode/hy4-flash-free           164 s  gratis  8/13 entidades, sem invencao
    opencode/deepseek-v4.1-flash-free 259 s  gratis  8/13 entidades
    opencode-go/gemini-4-argon         69 s  ~0,41   9/13, mas INVENTOU um NPC
    opencode-go/gpt-6-luna             19 s    -     7/13 (raso)
  hy4-flash-free e o padrao: gratuito, estrutura completa e nada inventado.

.PARAMETER Post
  Publica a ata no canal de transcricao do servidor (usa DISCORD_TOKEN do .env).

.PARAMETER Watch
  Fica em loop processando sessoes novas a cada -IntervalSeconds.

.PARAMETER DryRun
  Faz tudo menos postar; imprime o destino e o tamanho.
#>
[CmdletBinding()]
param(
  [string]$SessionDir,
  [string]$Model = 'opencode/hy4-flash-free',
  [string]$RecordingsDir = 'C:\OpenSaga\recordings',
  [string]$PromptFile,
  [string]$EnvFile = 'C:\OpenSaga\.env',
  [switch]$Post,
  [switch]$Watch,
  [switch]$DryRun,
  [switch]$Force,
  [int]$IntervalSeconds = 30
)

$ErrorActionPreference = 'Stop'

# $PSScriptRoot is empty while parameters bind, so resolve defaults here.
if (-not $PromptFile) { $PromptFile = Join-Path $PSScriptRoot 'recap-prompt.md' }

$opencode = Join-Path $env:APPDATA 'npm\opencode.cmd'
if (-not (Test-Path -LiteralPath $opencode)) {
  $cmd = Get-Command opencode.cmd -ErrorAction SilentlyContinue
  if (-not $cmd) { throw 'opencode.cmd nao encontrado no PATH.' }
  $opencode = $cmd.Source
}

function Get-EnvValue {
  param([string]$Path, [string]$Key)
  if (-not (Test-Path -LiteralPath $Path)) { return '' }
  $line = Get-Content -LiteralPath $Path -Encoding UTF8 |
    Where-Object { $_ -match "^\s*$([regex]::Escape($Key))\s*=" } |
    Select-Object -Last 1
  if (-not $line) { return '' }
  return ($line -replace "^\s*$([regex]::Escape($Key))\s*=", '').Trim()
}

function Get-PendingSession {
  param([string]$Dir, [switch]$ForceRegen, [datetime]$Since)
  if ($Dir) {
    $srt = Join-Path $Dir 'transcript.srt'
    if (-not (Test-Path -LiteralPath $srt)) { throw "Sem transcript.srt em $Dir" }
    return $Dir
  }
  if (-not (Test-Path -LiteralPath $RecordingsDir)) { throw "Pasta de gravacoes inexistente: $RecordingsDir" }
  $candidates = Get-ChildItem -LiteralPath $RecordingsDir -Directory |
    Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'transcript.srt') }
  if ($PSBoundParameters.ContainsKey('Since')) {
    $candidates = $candidates | Where-Object { $_.LastWriteTime -ge $Since }
  }
  $candidates = $candidates | Sort-Object LastWriteTime -Descending
  foreach ($c in $candidates) {
    if ($ForceRegen -or -not (Test-Path -LiteralPath (Join-Path $c.FullName 'recap.md'))) {
      return $c.FullName
    }
  }
  return $null
}

function Get-SessionMetadata {
  param([string]$Dir)
  $path = Join-Path $Dir 'metadata.json'
  if (-not (Test-Path -LiteralPath $path)) { return $null }
  try {
    return (Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json)
  } catch {
    Write-Warning "metadata.json ilegivel em $Dir"
    return $null
  }
}

function Send-DiscordRecap {
  param(
    [string]$Text,
    [string]$GuildId,
    [string]$Campaign
  )

  $token = Get-EnvValue -Path $EnvFile -Key 'DISCORD_TOKEN'
  if (-not $token) { Write-Warning 'DISCORD_TOKEN ausente no .env; nada sera postado.'; return $false }

  $channelName = Get-EnvValue -Path $EnvFile -Key 'TRANSCRIPT_CHANNEL_NAME'
  if (-not $channelName) { $channelName = 'transcript' }
  if ($channelName -eq 'transcript') {
    $utf = 'transcri' + [char]0xE7 + [char]0xE3 + 'o'
    $channelName = $utf
  }

  $headers = @{
    Authorization = "Bot $token"
    'User-Agent'  = 'OpenSagaRecap/1.0 (+https://github.com/EvelynLimaB/opensaga-ttrpg)'
  }
  # PowerShell 5.1 defaults to older TLS; Discord's edge rejects it.
  try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }
  $channels = Invoke-RestMethod -Uri "https://discord.com/api/v10/guilds/$GuildId/channels" `
    -Headers $headers -Method Get
  $target = $channels | Where-Object { $_.type -eq 0 -and $_.name -eq $channelName } | Select-Object -First 1

  if (-not $target) {
    Write-Warning "Canal #$channelName nao encontrado no servidor $GuildId; ata fica so no arquivo."
    return $false
  }

  if ($DryRun) {
    Write-Host "[DryRun] postaria $($Text.Length) caracteres em #$channelName ($($target.id))"
    return $true
  }

  # Discord caps a message at 2000 characters; split on paragraph boundaries.
  $chunks = New-Object System.Collections.Generic.List[string]
  $current = ''
  foreach ($para in ($Text -split "`r?`n`r?`n")) {
    $piece = $para.Trim()
    if (-not $piece) { continue }
    if (($current.Length + $piece.Length + 2) -gt 1800 -and $current) {
      $chunks.Add($current)
      $current = $piece
    } else {
      $current = if ($current) { "$current`n`n$piece" } else { $piece }
    }
  }
  if ($current) { $chunks.Add($current) }

  $sent = 0
  for ($i = 0; $i -lt $chunks.Count; $i++) {
    $suffix = if ($chunks.Count -gt 1) { "`n`n_($($i + 1)/$($chunks.Count))_" } else { '' }
    $body = @{ content = $chunks[$i] + $suffix } | ConvertTo-Json -Depth 3
    try {
      Invoke-RestMethod -Uri "https://discord.com/api/v10/channels/$($target.id)/messages" `
        -Headers $headers -Method Post -ContentType 'application/json; charset=utf-8' `
        -Body ([Text.Encoding]::UTF8.GetBytes($body)) | Out-Null
      $sent++
      Start-Sleep -Milliseconds 600
    } catch {
      Write-Warning "Falha ao postar trecho $($i + 1)/$($chunks.Count): $($_.Exception.Message)"
      break
    }
  }
  if ($sent -gt 0) { Write-Host "Ata postada em #$channelName ($sent trecho(s))." }
  return ($sent -gt 0)
}

function Invoke-Recap {
  param([string]$Session)

  $srt = Join-Path $Session 'transcript.srt'
  $recap = Join-Path $Session 'recap.md'
  $meta = Get-SessionMetadata -Dir $Session

  $campaign = ''
  if ($meta -and $meta.callName) { $campaign = [string]$meta.callName }
  if (-not $campaign) { $campaign = Split-Path $Session -Leaf }

  $message = "Campanha: $campaign.`nSiga as instrucoes de recap-prompt.md e use o SRT anexado. Responda apenas com a ata em Markdown."

  Write-Host "Sessao: $Session"
  Write-Host "Campanha: $campaign"
  Write-Host "Modelo: $Model"

  $started = Get-Date
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $raw = & $opencode run --model $Model --auto -f $PromptFile -f $srt $message 2>&1
  $code = $LASTEXITCODE
  $ErrorActionPreference = $previous
  $elapsed = (Get-Date) - $started

  if ($code -ne 0) {
    $tail = ($raw | Out-String)
    Write-Error "opencode run falhou (exit $code). Ultimas linhas:`n$($tail.Substring([Math]::Max(0, $tail.Length - 800)))"
    return $false
  }

  $text = ($raw | Out-String)
  $index = $text.IndexOf('# ')
  if ($index -lt 0) {
    Write-Error "O modelo nao devolveu uma ata. Primeiras linhas:`n$($text.Substring(0, [Math]::Min(800, $text.Length)))"
    return $false
  }

  $ata = $text.Substring($index).TrimEnd()

  # Number the scenes when the model omits the ordinals (small models often do).
  $outLines = New-Object System.Collections.Generic.List[string]
  $inEvents = $false
  $scene = 0
  foreach ($line in ($ata -split "`r?`n")) {
    if ($line -match '^## Acontecimentos') { $inEvents = $true; $outLines.Add($line); continue }
    if ($inEvents -and $line -match '^## ') { $inEvents = $false }
    if ($inEvents -and $line -match '^###\s+(\d+)\.') { $scene = [int]$Matches[1]; $outLines.Add($line); continue }
    if ($inEvents -and $line -match '^###\s+(.+)$') {
      $scene++
      $outLines.Add("### $scene. $($Matches[1])")
      continue
    }
    $outLines.Add($line)
  }
  $ata = ($outLines -join "`n").TrimEnd()

  # Force the exact title with the campaign name from metadata; models abbreviate it.
  # Built from code points because PowerShell 5.1 misreads accented literals in a
  # UTF-8 file without BOM (it would double-encode the word).
  $sessionWord = 'sess' + [char]0xE3 + 'o'
  $titleLines = $ata -split "`r?`n"
  for ($i = 0; $i -lt $titleLines.Count; $i++) {
    if ($titleLines[$i] -match '^#\s') {
      $titleLines[$i] = "# $campaign - Resumo da $sessionWord"
      break
    }
  }
  $ata = ($titleLines -join "`n").TrimEnd()

  # Accent-free prefixes so the check survives any encoding of the output.
  $required = @('## Resumo geral', '## Acontecimentos da sess', '## NPCs e informa',
    '## Destaques dos personagens', '## Situa', '## Pontos incertos',
    '## Nota sobre a transcri')
  $missing = $required | Where-Object { $ata -notmatch [regex]::Escape($_) }
  if ($missing) {
    Write-Warning "Secoes ausentes (o arquivo sera gravado mesmo assim): $($missing -join ', ')"
  }

  $utf8 = New-Object System.Text.UTF8Encoding($false)
  [IO.File]::WriteAllText($recap, $ata + "`n", $utf8)
  Write-Host ("Ata gravada em {0} ({1} caracteres, {2:n1}s)" -f $recap, $ata.Length, $elapsed.TotalSeconds)

  if ($Post) {
    $guildId = ''
    if ($meta -and $meta.guildId) { $guildId = [string]$meta.guildId }
    if (-not $guildId) {
      Write-Warning 'guildId ausente no metadata; ata nao sera postada.'
    } else {
      Send-DiscordRecap -Text $ata -GuildId $guildId -Campaign $campaign | Out-Null
    }
  }

  return $true
}

if ($Watch) {
  # Only one watcher may run per machine, otherwise a logon task plus a manual
  # start would process and post the same session twice.
  $mutex = New-Object System.Threading.Mutex($false, 'Local\OpenSagaRecapWatch')
  if (-not $mutex.WaitOne(0)) {
    Write-Host 'Ja existe um watcher rodando; saindo desta instancia.'
    exit 0
  }

  # Only sessions that finish after the watcher starts, so a first launch does not
  # backfill (and post) every old session that never got a recap.
  $since = Get-Date
  Write-Host "Modo watch: $RecordingsDir, intervalo ${IntervalSeconds}s, so sessoes novas. Ctrl+C para sair."
  while ($true) {
    try {
      $pending = Get-PendingSession -Since $since
      if ($pending) {
        Write-Host "Sessao pendente detectada: $pending"
        Invoke-Recap -Session $pending | Out-Null
      }
    } catch {
      Write-Warning "Erro no ciclo do watch: $($_.Exception.Message)"
    }
    Start-Sleep -Seconds $IntervalSeconds
  }
} else {
  $session = Get-PendingSession -Dir $SessionDir -ForceRegen:$Force
  if (-not $session) {
    Write-Host 'Nenhuma sessao pendente de ata.'
    exit 0
  }
  $ok = Invoke-Recap -Session $session
  if (-not $ok) { exit 1 }
}
