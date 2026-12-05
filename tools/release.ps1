# 新しい版を公開する：zipを作る → GitHub に push → Releases に zip を置く
# 使い方: manifest.json の version を上げてから
#   powershell -ExecutionPolicy Bypass -File tools\release.ps1 "変更点のメモ"
param([string]$Notes = "")

# git や gh は普通の案内も stderr に出すので Stop にしない（失敗は $LASTEXITCODE で見る）
$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$ver = (Get-Content "manifest.json" -Raw -Encoding UTF8 | ConvertFrom-Json).version
$tag = "v$ver"

# 同じ版を二度出さない
gh release view $tag 2>&1 | Out-Null
if ($LASTEXITCODE -eq 0) { throw "$tag はもう公開済みです。manifest.json の version を上げてください" }

Write-Host "リアルタイム検索ウォッチャー $ver を公開します"
& (Join-Path $PSScriptRoot "build.ps1")
if (-not (Test-Path "dist/realtime-watcher-v$ver.zip")) { throw "zip の作成に失敗しました" }

if (-not $Notes) { $Notes = "v$ver" }

# GitHub に push
git add -A
git diff --cached --quiet
if ($LASTEXITCODE -ne 0) {
  git commit -m "v${ver}: $Notes" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
  if ($LASTEXITCODE -ne 0) { throw "commit に失敗しました" }
}
git push origin HEAD
if ($LASTEXITCODE -ne 0) { throw "push に失敗しました" }

# Releases に zip を置く（固定名は「いつも最新」リンク用）
$body = @"
$Notes

### 入れ方・入れ替え方
realtime-watcher.zip をダウンロードして展開し、中の「導入方法.txt」を見てください。
前の版を使っている人は、フォルダの中身を上書きして chrome://extensions で ↻（再読み込み）を押すだけです。
"@
gh release create $tag "dist/realtime-watcher.zip" "dist/realtime-watcher-v$ver.zip" --title "v$ver" --notes $body
if ($LASTEXITCODE -ne 0) { throw "リリースの作成に失敗しました" }
Write-Host "公開しました: https://github.com/kaikomziu/yahoo-rt-ext/releases/tag/$tag"
