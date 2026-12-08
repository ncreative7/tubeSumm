# Windows PowerShell 5.1, .NET Framework 4.x. No build tools needed on the target PC.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$src = Join-Path $root 'extension'
$version = (Get-Content (Join-Path $src 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
$out = Join-Path $root 'dist'
New-Item -ItemType Directory -Force $out | Out-Null
$archive = Join-Path ([IO.Path]::GetTempPath()) ("tubeSumm-" + [guid]::NewGuid() + ".zip")
$stamp = [IO.Path]::GetTempFileName()
$exe = Join-Path $out "tubeSumm-$version-Windows.exe"
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
Add-Type -AssemblyName System.IO.Compression.FileSystem
try {
    [IO.Compression.ZipFile]::CreateFromDirectory($src, $archive)
    [IO.File]::WriteAllText($stamp, $version)
    & $compiler /nologo /target:winexe /platform:anycpu /optimize+ /codepage:65001 /reference:System.Web.Extensions.dll /reference:System.IO.Compression.dll /reference:System.Windows.Forms.dll "/resource:$archive,extension.zip" "/resource:$stamp,version.txt" "/out:$exe" (Join-Path $PSScriptRoot 'windows\Setup.cs')
    if ($LASTEXITCODE) { throw 'Windows installer build failed' }
    Get-Item -LiteralPath $exe
} finally {
    if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive }
    if (Test-Path -LiteralPath $stamp) { Remove-Item -LiteralPath $stamp }
}
