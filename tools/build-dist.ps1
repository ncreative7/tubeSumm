# tubeSumm 배포 패키지 만들기
# - dist\tubeSumm-<버전>.zip          : 다른 사람에게 그대로 보내는 파일 (설치 안내·로컬 AI 설치 파일 포함)
# - dist\tubeSumm-<버전>-webstore.zip : 크롬 웹 스토어에 올릴 때 쓰는 파일 (확장 실행 파일만)
# 만들기 전에 manifest 와 화면이 가리키는 파일이 모두 있는지 검사한다.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$src  = Join-Path $root 'extension'
$dist = Join-Path $root 'dist'
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem

$manifest = Get-Content (Join-Path $src 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $manifest.version
foreach ($notice in 'LICENSE', 'PRIVACY.md', 'THIRD_PARTY_NOTICES.md') {
  Copy-Item -LiteralPath (Join-Path $root $notice) -Destination (Join-Path $src $notice) -Force
}

# 1) 가리키는 파일 검사
$need = @($manifest.background.service_worker, $manifest.action.default_popup, $manifest.options_page)
$need += $manifest.icons.PSObject.Properties.Value
$need += $manifest.content_scripts | ForEach-Object { $_.js }
foreach ($html in Get-ChildItem $src -Filter *.html) {
  $text = Get-Content $html.FullName -Raw -Encoding UTF8
  $need += [regex]::Matches($text, '(?:src|href)="([^"#:?]+)"') | ForEach-Object { $_.Groups[1].Value } | Where-Object { $_ -notmatch '^(https?:|data:|mailto:)' }
}
$missing = $need | Sort-Object -Unique | Where-Object { -not (Test-Path (Join-Path $src $_)) }
if ($missing) { throw "없는 파일: $($missing -join ', ')" }

# 1-2) 설치 파일 목록 만들기: 설정 화면의 "설치 파일 받기"가 이 목록으로 zip 을 만든다
$list = @(Get-ChildItem $src -Recurse -File | ForEach-Object { $_.FullName.Substring($src.Length + 1).Replace("\", "/") })
if ($list -notcontains "filelist.json") { $list += "filelist.json" }
[System.IO.File]::WriteAllText((Join-Path $src "filelist.json"), (($list | Sort-Object | ConvertTo-Json) + "`n"), (New-Object System.Text.UTF8Encoding($false)))

# 2) 압축 (경로 구분자는 / 로 맞춘다: 웹 스토어와 다른 운영체제 호환)
function New-Zip($zipPath, $exclude) {
  if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
  $zip = [System.IO.Compression.ZipFile]::Open($zipPath, 'Create')
  try {
    foreach ($f in Get-ChildItem $src -Recurse -File) {
      $rel = $f.FullName.Substring($src.Length + 1).Replace('\', '/')
      if ($exclude | Where-Object { $rel -like $_ }) { continue }
      [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $f.FullName, $rel, 'Optimal') | Out-Null
    }
  } finally { $zip.Dispose() }
}

New-Item -ItemType Directory -Force $dist | Out-Null
$share = Join-Path $dist "tubeSumm-$version.zip"
$store = Join-Path $dist "tubeSumm-$version-webstore.zip"
New-Zip $share @()
New-Zip $store @('setup/*', 'README.md')

foreach ($z in $share, $store) {
  $a = [System.IO.Compression.ZipFile]::OpenRead($z)
  "{0}  ({1} files, {2:N0} KB)" -f (Split-Path $z -Leaf), $a.Entries.Count, ((Get-Item $z).Length / 1KB)
  $a.Dispose()
}
"검사한 참조 파일: $(($need | Sort-Object -Unique).Count)개, 빠진 파일 없음"

& (Join-Path $PSScriptRoot 'build-windows.ps1') | Out-Null

# 3) 옛 버전 배포 파일 정리 (최신 버전 두 개만 남긴다)
Get-ChildItem $dist -Filter *.zip | Where-Object { $_.Name -notlike "tubeSumm-$version.zip" -and $_.Name -notlike "tubeSumm-$version-webstore.zip" } | Remove-Item -Force

# 4) 새 버전 안내 파일 (공개 저장소 맨 위에 version.json 으로 올리면, 설정의 [업데이트 확인]이 읽는다)
#    zip 은 GitHub 릴리스(태그 v<버전>)에 올린 tubeSumm-<버전>.zip 을 가리킨다. 올리는 일은 직접 한다
$repo = 'https://github.com/ncreative7/tubeSumm'
$info = [ordered]@{
  version = $version
  zip     = "$repo/releases/download/v$version/tubeSumm-$version.zip"
  page    = "$repo/releases/tag/v$version"
  notes   = ''
}
($info | ConvertTo-Json) | Set-Content (Join-Path $dist 'version.json') -Encoding UTF8
"새 버전 안내 파일: dist\version.json (notes 에 바뀐 점을 한 줄 적어 올리세요)"
