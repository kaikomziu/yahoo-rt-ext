# 配布用zipを作る（dist/realtime-watcher-v<version>.zip と、固定名の dist/realtime-watcher.zip）
# ※ GitHub の Releases は日本語のファイル名が崩れるので、zip名は英字にする
# 使い方: powershell -ExecutionPolicy Bypass -File tools\build.ps1
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$manifest = Get-Content (Join-Path $root "manifest.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$ver = $manifest.version
$name = "リアルタイム検索ウォッチャー"

# zipに入れるもの（tools や dist は入れない）
$files = @("manifest.json", "setting.json", "popup.html", "popup.css", "popup.js",
           "common.js", "ai.js", "tutorial.js", "help.html", "help.css", "help.js", "options.html", "options.css", "options.js", "background.js", "icons", "導入方法.txt")

$dist = Join-Path $root "dist"
$stage = Join-Path $dist $name
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force $stage | Out-Null
foreach ($f in $files) { Copy-Item (Join-Path $root $f) $stage -Recurse }

Get-ChildItem $dist -Filter *.zip -ErrorAction SilentlyContinue | Remove-Item -Force
$zip = Join-Path $dist "realtime-watcher-v$ver.zip"
# フォルダごと入れるので、展開すると「リアルタイム検索ウォッチャー」フォルダができる
# Compress-Archive や PowerShell 5 の CreateFromDirectory は区切りが \ になり Mac などで崩れるので、
# 1ファイルずつ「/」区切りの名前で入れる（日本語名も UTF-8 で入る）
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::Open($zip, [IO.Compression.ZipArchiveMode]::Create)
try {
  foreach ($file in Get-ChildItem $stage -Recurse -File) {
    $rel = $name + "/" + $file.FullName.Substring($stage.Length + 1).Replace("\", "/")
    [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, $rel, [IO.Compression.CompressionLevel]::Optimal) | Out-Null
  }
} finally { $archive.Dispose() }
Remove-Item $stage -Recurse -Force
# 「いつも最新」のリンク用に固定名でも置く
Copy-Item $zip (Join-Path $dist "realtime-watcher.zip")
Write-Host "作成: $zip"
