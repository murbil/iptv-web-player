# dist\ klasörünü üretir:
#   RedbulIPTVPlayer.exe  başlatıcı (uygulama paketi içine gömülü)
#   app.zip         uygulama paketi (server.js, public, node_modules, build.txt)
#   version.txt     paketin sürümü ve SHA-256 özeti; başlatıcı güncelleme denetiminde okur
#
# Kullanım:
#   pwsh launcher\build.ps1              yerel derleme ("dev": güncelleme denetlemez)
#   pwsh launcher\build.ps1 -Build 42    numaralı sürüm (GitHub Actions böyle çağırır)
# Windows PowerShell 5.1 ile de çalışır.

param([string]$Build = 'dev')

$ErrorActionPreference = 'Stop'

$here = $PSScriptRoot
$root = Split-Path -Parent $here
$obj  = Join-Path $here 'obj'
$dist = Join-Path $root 'dist'
$exe  = Join-Path $dist 'RedbulIPTVPlayer.exe'

# Windows'la birlikte gelen .NET Framework derleyicisi (ek kurulum gerekmez)
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
if (-not (Test-Path $csc)) { throw '.NET Framework derleyicisi (csc.exe) bulunamadı.' }
if (-not (Test-Path (Join-Path $root 'node_modules\express'))) { throw 'node_modules eksik: önce "npm ci --omit=dev" çalıştırın.' }

foreach ($dir in $obj, $dist) {
    if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
}

# 1) Simge (depoda hazır durur; silinirse MakeIcon.cs ile yeniden üretilir)
$icon = Join-Path $here 'icon.ico'
if (-not (Test-Path $icon)) {
    $iconTool = Join-Path $obj 'MakeIcon.exe'
    & $csc /nologo /codepage:65001 "/out:$iconTool" /r:System.Drawing.dll (Join-Path $here 'MakeIcon.cs')
    if ($LASTEXITCODE -ne 0) { throw 'MakeIcon derlenemedi.' }
    & $iconTool $icon
    if ($LASTEXITCODE -ne 0) { throw 'Simge üretilemedi.' }
}

# 2) Uygulama paketi. Kullanıcı verisi (servers.json, *.m3u, hls_cache) pakete girmez.
$stage = Join-Path $obj 'app'
New-Item -ItemType Directory -Force -Path $stage | Out-Null
Copy-Item (Join-Path $root 'server.js'), (Join-Path $root 'package.json') $stage
foreach ($dir in 'public', 'node_modules') {
    Copy-Item (Join-Path $root $dir) $stage -Recurse
}
[System.IO.File]::WriteAllText((Join-Path $stage 'build.txt'), $Build)

$zip = Join-Path $dist 'app.zip'
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip, [System.IO.Compression.CompressionLevel]::Optimal, $false)

$sha = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant()
[System.IO.File]::WriteAllText((Join-Path $dist 'version.txt'), "build=$Build`nsha256=$sha`n")

# 3) Başlatıcı
& $csc /nologo /target:winexe /optimize+ /codepage:65001 /platform:anycpu `
    "/out:$exe" "/win32icon:$icon" `
    "/resource:$zip,app.zip" "/resource:$icon,icon.ico" `
    /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.IO.Compression.dll `
    (Join-Path $here 'Launcher.cs')
if ($LASTEXITCODE -ne 0) { throw 'Başlatıcı derlenemedi.' }

$size = [Math]::Round((Get-Item $exe).Length / 1MB, 2)
Write-Host "Tamam: $exe ($size MB, sürüm $Build)"
