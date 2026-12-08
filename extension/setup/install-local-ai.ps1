# tubeSumm 로컬 AI 설치: 로컬 AI(Ollama) 준비 → 크롬 확장 접속 허용 → 켜기 → 요약 모델 내려받기 → 실제 요약 시험
# 사용: install-local-ai.cmd 더블클릭 (크롬만 있는 PC에서도 필요한 것을 모두 받아요)
# 옵션: -Model qwen3.5:4b  모델 지정        -Yes        묻지 않고 추천 모델
#       -CheckOnly        바꾸지 않고 점검   -Uninstall  tubeSumm 로컬 AI 지우기
#       -Test -InstallRoot <폴더> -Port <번호>  개발 시험용: 사용자 설정·자동 실행을 건드리지 않고 별도 폴더·포트에 설치
param([string]$Model, [switch]$Yes, [switch]$CheckOnly, [switch]$Uninstall, [switch]$Test, [string]$InstallRoot, [int]$Port = 11434, [ValidatePattern('^[a-p]{32}$')][string]$BrowserExtensionId)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
trap { Write-Host ''; Write-Host "  × $($_.Exception.Message)" -ForegroundColor Red; exit 1 }
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

if (-not $InstallRoot) { $InstallRoot = Join-Path $env:LOCALAPPDATA 'tubeSumm\Ollama' }
$api = "http://127.0.0.1:$Port"
# Chromium uses the UTF-16 Windows path to identify an unpacked extension.
$extensionPath = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
if ($extensionPath -cmatch '^[a-z]:') { $extensionPath = $extensionPath.Substring(0,1).ToUpperInvariant() + $extensionPath.Substring(1) }
$sha = [Security.Cryptography.SHA256]::Create()
try { $digest = $sha.ComputeHash([Text.Encoding]::Unicode.GetBytes($extensionPath)) } finally { $sha.Dispose() }
$extensionId = -join $(foreach ($byte in $digest[0..15]) {
  [char](97 + ($byte -shr 4))
  [char](97 + ($byte -band 15))
})
if ($BrowserExtensionId) { $extensionId = $BrowserExtensionId }
$extOrigin = 'chrome-extension://' + $extensionId
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$runName = 'tubeSumm Local AI'
# 확장 설정 화면(common.js localModels)과 같은 목록
$catalog = @(
  @{ Id = 'qwen3.5:2b'; Label = '가벼움'; Size = 2.7; Fit = '그래픽카드 없는 보통 PC·메모리 8GB' },
  @{ Id = 'qwen3.5:4b'; Label = '기본';   Size = 3.3; Fit = '그래픽카드 3GB 이상 또는 8코어·메모리 16GB' },
  @{ Id = 'qwen3.5:9b'; Label = '고품질'; Size = 6.6; Fit = '그래픽카드 메모리 8GB 이상' }
)

function Say-Step($n, $text) { Write-Host ''; Write-Host "[$n/5] $text" -ForegroundColor Cyan }
function Say-Ok($text) { Write-Host "  √ $text" -ForegroundColor Green }
function Say-Warn($text) { Write-Host "  ! $text" -ForegroundColor Yellow }
function Say($text) { Write-Host "  $text" }

# 0 = 꺼짐, 200 = 정상, 403 = 켜져 있지만 크롬 확장 접속 차단
function Get-OllamaStatus {
  try {
    $r = Invoke-WebRequest "$api/api/version" -UseBasicParsing -TimeoutSec 3 -Headers @{ Origin = $extOrigin }
    return [int]$r.StatusCode
  } catch {
    if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode }
    return 0
  }
}

function Wait-Ollama([int]$seconds) {
  for ($i = 0; $i -lt $seconds; $i++) {
    $s = Get-OllamaStatus
    if ($s -ne 0) { return $s }
    Start-Sleep -Seconds 1
  }
  return 0
}

# 한글이 깨지지 않게 UTF-8로 주고받는 JSON 요청
function Invoke-Json($url, $body, [int]$timeout = 30) {
  $req = @{ Uri = $url; UseBasicParsing = $true; TimeoutSec = $timeout; Headers = @{ Origin = $extOrigin } }
  if ($body) {
    $req.Method = 'Post'
    $req.ContentType = 'application/json; charset=utf-8'
    $req.Body = [Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Depth 6 -Compress))
  }
  $r = Invoke-WebRequest @req
  $bytes = $r.RawContentStream.ToArray()
  return [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
}

# 공식 설치본(시작 메뉴의 Ollama)
function Find-Official {
  if ($Test) { return $null }
  $std = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe'
  if (Test-Path $std) { return $std }
  $cmd = Get-Command ollama -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source -notlike "$InstallRoot*") { return $cmd.Source }
  return $null
}

# tubeSumm 전용 폴더에 푼 압축형
function Find-Portable {
  if (-not (Test-Path $InstallRoot)) { return $null }
  $f = Get-ChildItem $InstallRoot -Filter ollama.exe -Recurse -Depth 2 -ErrorAction SilentlyContinue |
    Where-Object { $_.DirectoryName -notlike '*.partial*' } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($f) { return $f.FullName }
  return $null
}

function Get-FreeGB($path) {
  $drive = (Split-Path -Qualifier $path).TrimEnd(':')
  return [math]::Round((Get-PSDrive $drive).Free / 1GB)
}

# 크롬만 있는 PC: 압축형 Ollama를 받아 전용 폴더에 푼다 (설치 프로그램·관리자 권한 필요 없음)
function Install-Portable {
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'amd64' }
  $asset = "ollama-windows-$arch.zip"
  $tag = $null; $size = 0
  try {
    $rel = Invoke-RestMethod 'https://api.github.com/repos/ollama/ollama/releases/latest' -Headers @{ 'User-Agent' = 'tubeSumm-setup' } -TimeoutSec 30
    $tag = $rel.tag_name
    $releaseAsset = $rel.assets | Where-Object { $_.name -eq $asset } | Select-Object -First 1
    $size = [long]$releaseAsset.size
  } catch {}
  $url = if ($tag) { "https://github.com/ollama/ollama/releases/download/$tag/$asset" } else { "https://github.com/ollama/ollama/releases/latest/download/$asset" }
  if (-not $tag) { $tag = 'latest' }
  New-Item -ItemType Directory -Force $InstallRoot | Out-Null
  if ((Get-FreeGB $InstallRoot) -lt 5) { throw '디스크 공간이 부족해요. 로컬 AI 프로그램을 받으려면 최소 5GB가 필요해요.' }
  $zip = Join-Path $InstallRoot "$asset.download"
  $dir = Join-Path $InstallRoot $tag
  $work = "$dir.partial" # 압축을 다 푼 뒤에만 진짜 폴더 이름으로 바꾼다 (중간에 끊겨도 반쯤 풀린 폴더를 쓰지 않게)
  Say "로컬 AI 프로그램(Ollama $tag)을 내려받는 중… 약 1.7GB라 몇 분 걸려요."
  $curl = Join-Path $env:windir 'System32\curl.exe'
  if ($size -gt 0 -and (Test-Path $zip) -and (Get-Item $zip).Length -eq $size) {
    Say '이미 다 받아 둔 파일이 있어서 그대로 써요.'
  } elseif (Test-Path $curl) {
    # 전에 받다 끊긴 파일이 있으면 이어서 받는다
    if (Test-Path $zip) { Say '전에 받다 만 파일이 있어서 이어서 받아요.' }
    & $curl -L --fail --retry 5 --retry-delay 3 -C - -o $zip $url
    if ($LASTEXITCODE -ne 0) { throw '로컬 AI 프로그램을 내려받지 못했어요. 인터넷 연결을 확인하고 다시 실행하면 받던 곳부터 이어서 받아요.' }
  } else {
    Invoke-WebRequest $url -OutFile $zip -UseBasicParsing
  }
  # 내려받은 파일이 Ollama 공식 체크섬과 같은지 확인한다 (다르면 지우고 중단)
  $sumUrl = if ($tag -eq 'latest') { 'https://github.com/ollama/ollama/releases/latest/download/sha256sum.txt' } else { "https://github.com/ollama/ollama/releases/download/$tag/sha256sum.txt" }
  $want = $null
  try {
    $sums = (Invoke-WebRequest $sumUrl -UseBasicParsing -TimeoutSec 30).Content
    if ($sums -is [byte[]]) { $sums = [Text.Encoding]::UTF8.GetString($sums) }
    foreach ($ln in ($sums -split "`n")) { if ($ln.Trim() -match '^([0-9a-fA-F]{64})\s+\*?(?:\./)?(.+)$' -and $Matches[2] -eq $asset) { $want = $Matches[1].ToLower() } }
  } catch {}
  if (-not $want -and $releaseAsset.digest -match '^sha256:([a-fA-F0-9]{64})$') { $want = $Matches[1].ToLower() }
  if (-not $want) { throw '공식 체크섬을 확인하지 못해 설치를 멈췄어요. 인터넷 연결을 확인하고 다시 실행해 주세요.' }
  Say '내려받은 파일을 공식 체크섬과 비교하는 중…'
  $got = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
  if ($got -ne $want) { Remove-Item $zip -Force -ErrorAction SilentlyContinue; throw '내려받은 파일이 공식 체크섬과 달라 지웠어요. 다시 실행하면 새로 받아요.' }
  Say '압축을 푸는 중…'
  if (Test-Path $work) { Remove-Item $work -Recurse -Force }
  New-Item -ItemType Directory -Force $work | Out-Null
  $tar = Join-Path $env:windir 'System32\tar.exe'
  if (Test-Path $tar) {
    & $tar -xf $zip -C $work
    if ($LASTEXITCODE -ne 0) { Remove-Item $zip -Force -ErrorAction SilentlyContinue; throw '내려받은 파일이 손상됐어요. 다시 실행하면 새로 받아요.' }
  } else {
    Expand-Archive $zip $work -Force
  }
  if (-not (Test-Path (Join-Path $work 'ollama.exe'))) { throw '로컬 AI 프로그램 파일을 찾지 못했어요. 다시 실행해 주세요.' }
  if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
  # 방금 푼 프로그램 파일을 백신이 검사하는 동안 잠깐 잠기므로 기다리며 다시 시도한다
  for ($i = 1; ; $i++) {
    try { Rename-Item $work (Split-Path $dir -Leaf) -ErrorAction Stop; break }
    catch {
      if ($i -ge 30) { throw '백신 검사 등으로 로컬 AI 프로그램 폴더를 정리하지 못했어요. 잠시 뒤 이 파일을 다시 실행해 주세요.' }
      if ($i -eq 1) { Say '백신이 새 파일을 검사하는 중이라 잠시 기다려요…' }
      Start-Sleep -Seconds 2
    }
  }
  Remove-Item $zip -Force -ErrorAction SilentlyContinue
  return (Join-Path $dir 'ollama.exe')
}

function Start-Local($exe, [bool]$official) {
  if ($official) {
    $app = Join-Path (Split-Path $exe) 'ollama app.exe'
    if (Test-Path $app) { Start-Process $app; return }
  }
  Start-Process $exe -ArgumentList 'serve' -WindowStyle Hidden
}

# 이 설치가 띄운 로컬 AI만 끈다 (압축형은 폴더로, 공식본은 이름으로 구분)
function Stop-Local([bool]$official) {
  $procs = Get-Process -Name 'ollama', 'ollama app', 'llama-server' -ErrorAction SilentlyContinue
  foreach ($p in $procs) {
    $path = $null
    try { $path = $p.Path } catch {}
    if ($official -or ($path -and $path -like "$InstallRoot*")) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
  }
  Start-Sleep -Seconds 2
}

# 압축형: PC를 켤 때 창 없이 켜지게 등록 (작업 관리자 → 시작 앱에서 끌 수 있음)
# 켜는 순간 필요한 값(접속 허용·모델 폴더·대화 길이)을 직접 넣는다. 오래 켜 둔 탐색기 등이 예전 환경값을 물려줘도 모델을 찾는다
function Set-Autostart($exe) {
  $vbs = Join-Path $InstallRoot 'start-hidden.vbs'
  $lines = @(
    'Set sh = CreateObject("WScript.Shell")',
    'Set env = sh.Environment("Process")',
    ('env("OLLAMA_ORIGINS") = "' + [Environment]::GetEnvironmentVariable('OLLAMA_ORIGINS', 'User') + '"'),
    ('env("OLLAMA_MODELS") = "' + [Environment]::GetEnvironmentVariable('OLLAMA_MODELS', 'User') + '"'),
    ('env("OLLAMA_CONTEXT_LENGTH") = "' + [Environment]::GetEnvironmentVariable('OLLAMA_CONTEXT_LENGTH', 'User') + '"'),
    'env("OLLAMA_HOST") = "127.0.0.1:11434"',
    ('sh.Run """' + $exe + '"" serve", 0, False')
  )
  [IO.File]::WriteAllText($vbs, ($lines -join "`r`n"), [Text.Encoding]::Unicode)
  Set-ItemProperty -Path $runKey -Name $runName -Value ('wscript.exe "' + $vbs + '"')
}

function Add-UserEnv($name, $value) {
  $cur = [Environment]::GetEnvironmentVariable($name, 'User')
  if (($cur -split ',') -contains $value) { return $false }
  [Environment]::SetEnvironmentVariable($name, $(if ($cur) { "$cur,$value" } else { $value }), 'User')
  return $true
}

Write-Host '==============================================' -ForegroundColor Cyan
Write-Host $(if ($Uninstall) { '  tubeSumm 로컬 AI 지우기' } else { '  tubeSumm 로컬 AI 설치' }) -ForegroundColor Cyan
Write-Host $(if ($Uninstall) { '  이 PC에 설치한 요약용 AI를 지워요.' } else { '  이 PC에서 영상 자막을 요약할 AI를 준비해요.' }) -ForegroundColor Cyan
Write-Host '==============================================' -ForegroundColor Cyan
if ($Test) { Say-Warn "시험 모드: $InstallRoot, 포트 $Port (사용자 설정·자동 실행은 바꾸지 않아요)" }
if ($CheckOnly) { Say-Warn '점검만 해요. 아무것도 설치하거나 바꾸지 않아요.' }

# ---------- 지우기 ----------
if ($Uninstall) {
  Stop-Local $false
  if (-not $Test) {
    Remove-ItemProperty -Path $runKey -Name $runName -ErrorAction SilentlyContinue
    if ([Environment]::GetEnvironmentVariable('OLLAMA_MODELS', 'User') -like "$InstallRoot*") { [Environment]::SetEnvironmentVariable('OLLAMA_MODELS', $null, 'User') }
    $left = ([Environment]::GetEnvironmentVariable('OLLAMA_ORIGINS', 'User') -split ',' | Where-Object { $_ -and $_ -ne $extOrigin }) -join ','
    [Environment]::SetEnvironmentVariable('OLLAMA_ORIGINS', $(if ($left) { $left } else { $null }), 'User')
    Say-Ok '자동 실행과 접속 허용 설정을 지웠어요.'
  }
  if (Test-Path $InstallRoot) {
    $ok = $Yes -or ((Read-Host "  $InstallRoot 폴더(프로그램·모델)를 지울까요? 지우려면 Y") -match '^[Yy]')
    if ($ok) { Remove-Item $InstallRoot -Recurse -Force; Say-Ok '로컬 AI 프로그램과 모델을 지웠어요.' } else { Say '폴더는 남겨 뒀어요.' }
  }
  if (Find-Official) { Say-Warn '공식 Ollama도 설치되어 있어요. 지우려면 Windows 설정 → 앱에서 Ollama를 제거해 주세요.' }
  Write-Host ''; Say-Ok '끝났어요.'
  exit 0
}

# ---------- 1. PC 사양으로 모델 추천 ----------
Say-Step 1 'PC 사양 확인'
$ramGB = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB)
$vramGB = 0
$smi = Get-Command nvidia-smi -ErrorAction SilentlyContinue
if ($smi) {
  try { $vramGB = [math]::Round([double](& $smi.Source --query-gpu=memory.total --format=csv,noheader,nounits | Select-Object -First 1) / 1024) } catch {}
}
$cores = [int]((Get-CimInstance Win32_Processor | Measure-Object NumberOfCores -Sum).Sum)
# 그래픽카드(NVIDIA)가 있으면 그 메모리에 맞추고, 없으면 CPU로 돈다
# CPU만 쓸 때 측정(8코어 데스크톱): 2b 약 24토큰/초, 4b 약 14토큰/초 → 보통 사무용 PC(4~6코어)는 2b가 알맞다
$recommend = if ($vramGB -ge 8) { 'qwen3.5:9b' } elseif ($vramGB -ge 3) { 'qwen3.5:4b' } elseif ($ramGB -ge 16 -and $cores -ge 8) { 'qwen3.5:4b' } else { 'qwen3.5:2b' }
Say "메모리 ${ramGB}GB, CPU ${cores}코어, 그래픽카드 $(if ($vramGB) { "NVIDIA ${vramGB}GB" } else { '없음(또는 NVIDIA 아님) → CPU로 실행' })"
Say-Ok "추천 모델: $recommend"
$freeGB = Get-FreeGB $InstallRoot.Substring(0, 3)
Say "남은 디스크: ${freeGB}GB"
if ($freeGB -lt 10) { Say-Warn '디스크 공간이 부족할 수 있어요. 프로그램과 모델에 최소 10GB가 필요해요.' }

# ---------- 2. 로컬 AI 프로그램 준비 ----------
Say-Step 2 '로컬 AI 프로그램(Ollama) 준비'
$official = Find-Official
$exe = if ($official) { $official } else { Find-Portable }
$isOfficial = [bool]$official
if ($exe) {
  Say-Ok "이미 있어요. $exe"
} elseif ($CheckOnly) {
  Say-Warn '로컬 AI 프로그램이 없어요. 설치하면 약 1.7GB를 내려받아요.'
} else {
  $exe = Install-Portable
  Say-Ok "설치했어요. $exe"
}

# ---------- 3. 크롬 확장 접속 허용·모델 폴더·자동 실행 ----------
Say-Step 3 '크롬 확장 접속 허용과 자동 실행'
$models = Join-Path $InstallRoot 'models'
if ($Test) {
  $env:OLLAMA_ORIGINS = $extOrigin
  $env:OLLAMA_MODELS = $models
  Say-Ok '시험 모드라 이 창에만 적용했어요.'
} elseif ($CheckOnly) {
  if (([Environment]::GetEnvironmentVariable('OLLAMA_ORIGINS', 'User') -split ',') -contains $extOrigin) { Say-Ok '크롬 확장 접속이 허용되어 있어요.' } else { Say-Warn '크롬 확장 접속을 허용해야 해요.' }
  if (-not $isOfficial -and $exe) {
    if ((Get-ItemProperty -Path $runKey -Name $runName -ErrorAction SilentlyContinue).$runName) { Say-Ok 'PC를 켤 때 자동으로 켜져요.' } else { Say-Warn 'PC를 켤 때 자동으로 켜지지 않아요.' }
  }
} else {
  if (Test-Path (Join-Path $InstallRoot 'start-hidden.vbs')) {
    $origins = [Environment]::GetEnvironmentVariable('OLLAMA_ORIGINS', 'User')
    if (($origins -split ',') -contains 'chrome-extension://*') {
      $specific = ($origins -split ',' | Where-Object { $_ -and $_ -ne 'chrome-extension://*' }) -join ','
      [Environment]::SetEnvironmentVariable('OLLAMA_ORIGINS', $specific, 'User')
    }
  }
  $originChanged = Add-UserEnv 'OLLAMA_ORIGINS' $extOrigin
  Say-Ok $(if ($originChanged) { '크롬 확장 접속을 허용했어요.' } else { '크롬 확장 접속이 이미 허용되어 있어요.' })
  # 긴 자막 조각을 한 번에 읽도록 대화 길이를 넉넉히 둔다
  if (-not [Environment]::GetEnvironmentVariable('OLLAMA_CONTEXT_LENGTH', 'User')) { [Environment]::SetEnvironmentVariable('OLLAMA_CONTEXT_LENGTH', '8192', 'User') }
  if (-not $isOfficial) {
    if (-not [Environment]::GetEnvironmentVariable('OLLAMA_MODELS', 'User')) { [Environment]::SetEnvironmentVariable('OLLAMA_MODELS', $models, 'User') }
    Set-Autostart $exe
    Say-Ok 'PC를 켤 때 로컬 AI가 자동으로 켜지게 했어요. (작업 관리자 → 시작 앱의 "tubeSumm Local AI")'
  }
  $env:OLLAMA_ORIGINS = [Environment]::GetEnvironmentVariable('OLLAMA_ORIGINS', 'User')
  $env:OLLAMA_MODELS = [Environment]::GetEnvironmentVariable('OLLAMA_MODELS', 'User')
}
$env:OLLAMA_CONTEXT_LENGTH = '8192'
$env:OLLAMA_HOST = "127.0.0.1:$Port"

# ---------- 4. 켜기 ----------
Say-Step 4 '로컬 AI 켜기'
$status = Get-OllamaStatus
if ($CheckOnly) {
  Say "현재 상태: $(switch ($status) { 0 { '꺼져 있음' } 403 { '켜져 있지만 크롬 확장 접속 차단' } default { '실행 중' } })"
} else {
  if ($status -eq 403) {
    Say '예전 설정으로 켜져 있어서 다시 켜는 중…'
    Stop-Local $isOfficial
    $status = 0
  } elseif ($status -ne 0 -and -not $isOfficial -and -not $Test) {
    # 압축형은 방금 정한 모델 폴더·접속 허용으로 켜지도록 자동 실행과 같은 방법으로 다시 켠다
    Stop-Local $false
    $status = Get-OllamaStatus
  }
  if ($status -eq 0) {
    $vbs = Join-Path $InstallRoot 'start-hidden.vbs'
    if (-not $isOfficial -and -not $Test -and (Test-Path $vbs)) { Start-Process wscript.exe -ArgumentList ('"' + $vbs + '"') } else { Start-Local $exe $isOfficial }
    $status = Wait-Ollama 60
  }
  if ($status -eq 0) { throw '로컬 AI가 켜지지 않았어요. PC를 다시 시작한 뒤 이 파일을 다시 실행해 주세요.' }
  if ($status -eq 403) { throw '로컬 AI가 크롬 확장 접속을 막고 있어요. 작업 표시줄 오른쪽의 Ollama 아이콘에서 Quit 를 누른 뒤 이 파일을 다시 실행해 주세요.' }
  Say-Ok '로컬 AI가 켜졌고 크롬 확장 접속을 허용해요.'
}

# ---------- 5. 요약 모델 내려받기와 실제 요약 시험 ----------
Say-Step 5 '요약 모델 내려받기와 요약 시험'
if ($CheckOnly) {
  Say "설치하면 $recommend 모델을 추천해요."
  Write-Host ''; Say-Ok '점검을 마쳤어요.'
  exit 0
}
if (-not $Model -and -not $Yes) {
  for ($i = 0; $i -lt $catalog.Count; $i++) {
    $c = $catalog[$i]
    $mark = if ($c.Id -eq $recommend) { '  ← 이 PC 추천' } else { '' }
    Say ("{0}) {1,-4} {2,-11} 약 {3}GB · {4}{5}" -f ($i + 1), $c.Label, $c.Id, $c.Size, $c.Fit, $mark)
  }
  $pick = Read-Host '  번호를 입력하고 Enter (그냥 Enter = 추천 모델)'
  if ($pick -match '^[1-3]$') { $Model = $catalog[[int]$pick - 1].Id }
}
if (-not $Model) { $Model = $recommend }
$have = @()
try { $have = @((Invoke-Json "$api/api/tags").models | ForEach-Object { $_.name }) } catch {}
if ($have -contains $Model) {
  Say-Ok "$Model 모델은 이미 있어요."
} else {
  Say "$Model 모델을 내려받는 중… (인터넷 속도에 따라 몇 분 걸려요)"
  & $exe pull $Model
  if ($LASTEXITCODE -ne 0) { throw "$Model 모델을 내려받지 못했어요. 인터넷 연결을 확인하고 다시 실행해 주세요." }
  Say-Ok "$Model 모델을 설치했어요."
}
Say '크롬 확장과 같은 방식으로 짧은 요약을 시험하는 중… (처음엔 모델을 불러오느라 1분쯤 걸릴 수 있어요)'
$sw = [Diagnostics.Stopwatch]::StartNew()
$res = Invoke-Json "$api/v1/chat/completions" @{
  model = $Model; temperature = 0.2; max_tokens = 60; reasoning_effort = 'none'
  messages = @(@{ role = 'user'; content = '다음 문장을 한국어 한 줄로 요약해: 로컬 AI 설치가 끝나서 이제 유튜브 영상을 요약할 수 있습니다.' })
} 300
$reply = ($res.choices[0].message.content -replace '\s+', ' ').Trim()
if (-not $reply) { throw '요약 시험에서 AI가 빈 답을 보냈어요. 이 파일을 다시 실행해 주세요.' }
Say-Ok ("요약 시험 성공 ({0:N0}초): {1}" -f $sw.Elapsed.TotalSeconds, $reply)
if (-not $vramGB) { Say-Warn '그래픽카드 없이 CPU로 돌아가서 영상 하나 요약에 30초~3분 걸릴 수 있어요. 너무 느리면 설정에서 qwen3.5:2b를 고르세요.' }

Write-Host ''
Write-Host '==============================================' -ForegroundColor Green
Write-Host '  완료! 이제 크롬에서 마무리해요.' -ForegroundColor Green
Write-Host '  1. tubeSumm 설정 화면으로 돌아가요 (자동으로 알아채요)' -ForegroundColor Green
Write-Host "  2. `"이 PC의 로컬 AI`" → $Model 고르기 → 저장" -ForegroundColor Green
Write-Host '==============================================' -ForegroundColor Green
