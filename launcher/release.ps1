# Yeni sürüm yayınlar: kodu GitHub'a gönderir, derler ve bir GitHub sürümü oluşturur.
# Kullanıcıların başlatıcısı bir sonraki açılışta bu sürümü indirip kurar.
#
# Kullanım:  pwsh launcher\release.ps1
# Gerekenler: git, gh (GitHub CLI, oturum açık), node_modules (npm ci --omit=dev)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (git status --porcelain) { throw 'Commit edilmemiş değişiklik var. Önce commit edin.' }

# Sıradaki sürüm numarası: yayınlanmış en büyük v1.0.N + 1
$max = 0
foreach ($tag in (gh release list --limit 200 --json tagName --jq '.[].tagName')) {
    if ($tag -match '^v1\.0\.(\d+)$' -and [int]$Matches[1] -gt $max) { $max = [int]$Matches[1] }
}
$next = $max + 1

git -c credential.helper= -c 'credential.helper=!gh auth git-credential' push origin HEAD:main
if ($LASTEXITCODE -ne 0) { throw 'git push başarısız.' }

& (Join-Path $PSScriptRoot 'build.ps1') -Build $next

gh release create "v1.0.$next" dist/RedbulIPTVPlayer.exe dist/app.zip dist/version.txt `
    --target (git rev-parse HEAD) `
    --title "Sürüm $next" `
    --notes 'İndir: RedbulIPTVPlayer.exe. Kurulu olanlar bir sonraki açılışta kendiliğinden güncellenir.'
if ($LASTEXITCODE -ne 0) { throw 'Sürüm oluşturulamadı.' }

Write-Host "Yayınlandı: sürüm $next"
