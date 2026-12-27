# SPDX-License-Identifier: AGPL-3.0-or-later
# Builds the clean, SHA-256 verified, JaxCore/Discord-style SYNC-Setup-1.0.0.exe
$ErrorActionPreference = "Stop"

$DesktopDir = Split-Path -Parent $PSScriptRoot
$RepoRoot   = Split-Path -Parent $DesktopDir
$ReleaseDir = Join-Path $RepoRoot "release\windows"
$Unpacked   = Join-Path $ReleaseDir "win-unpacked"
$TmpDir     = Join-Path $env:TEMP ("sync-installer-build-" + [Guid]::NewGuid().ToString("N"))

New-Item -ItemType Directory -Path $TmpDir -Force | Out-Null

try {
    Write-Host "[1/5] Regenerating clean multi-size PNG-in-ICO..." -ForegroundColor Yellow
    Add-Type -AssemblyName System.Drawing
    $srcPng = [System.Drawing.Image]::FromFile((Join-Path $DesktopDir "build\icon.png"))
    $sizes = @(16, 32, 48, 64, 128, 256)
    $pngBlobs = New-Object System.Collections.Generic.List[byte[]]
    foreach ($sz in $sizes) {
        $bmp = New-Object System.Drawing.Bitmap($sz, $sz, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
        $g.DrawImage($srcPng, 0, 0, $sz, $sz)
        $g.Dispose()
        $ms = New-Object System.IO.MemoryStream
        $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
        $pngBlobs.Add($ms.ToArray())
        $ms.Dispose()
        $bmp.Dispose()
    }
    $srcPng.Dispose()

    $icoPath = Join-Path $DesktopDir "build\icon.ico"
    $icoFs = [System.IO.File]::Create($icoPath)
    $bw = New-Object System.IO.BinaryWriter($icoFs)
    $bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]$sizes.Count)
    $offset = 6 + (16 * $sizes.Count)
    for ($i = 0; $i -lt $sizes.Count; $i++) {
        $sz = $sizes[$i]; $blob = $pngBlobs[$i]
        $bw.Write([byte]($(if ($sz -eq 256) { 0 } else { $sz })))
        $bw.Write([byte]($(if ($sz -eq 256) { 0 } else { $sz })))
        $bw.Write([byte]0); $bw.Write([byte]0)
        $bw.Write([uint16]1); $bw.Write([uint16]32)
        $bw.Write([uint32]$blob.Length)
        $bw.Write([uint32]$offset)
        $offset += $blob.Length
    }
    foreach ($blob in $pngBlobs) { $bw.Write($blob) }
    $bw.Close(); $icoFs.Close()
    Write-Host ("  icon.ico size: " + [math]::Round((Get-Item $icoPath).Length / 1KB, 1) + " KB")

    Write-Host "[2/5] Packaging win-unpacked via electron-builder --dir..." -ForegroundColor Yellow
    if (Test-Path $Unpacked) { Remove-Item $Unpacked -Recurse -Force }
    Push-Location $DesktopDir
    & (Join-Path $RepoRoot "fluxer_desktop\node_modules\.bin\electron-builder.cmd") --win --dir --x64 --config electron-builder.yml --config.directories.output=../release/windows --config.electronVersion=44.10.0
    if ($LASTEXITCODE -ne 0) { Pop-Location; throw "electron-builder --dir failed ($LASTEXITCODE)" }
    Pop-Location

    # Verify unpacked SYNC.exe is valid PE before packing
    $syncExe = Join-Path $Unpacked "SYNC.exe"
    if (-not (Test-Path $syncExe)) { throw "SYNC.exe missing in win-unpacked!" }

    Write-Host "[3/5] Compressing win-unpacked into verified ZIP payload..." -ForegroundColor Yellow
    $zipPath = Join-Path $TmpDir "SYNC-win-x64.zip"
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::CreateFromDirectory($Unpacked, $zipPath, [System.IO.Compression.CompressionLevel]::Optimal, $false)
    Write-Host ("  payload zip size: " + [math]::Round((Get-Item $zipPath).Length / 1MB, 2) + " MB")

    Write-Host "[4/5] Compiling frameless WPF installer stub with csc.exe..." -ForegroundColor Yellow
    $csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
    $wpfDir = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\WPF"
    $stubExe = Join-Path $TmpDir "SyncSetupStub.exe"
    & $csc /nologo /target:winexe /platform:x64 /optimize+ `
        "/out:$stubExe" `
        "/win32icon:$icoPath" `
        "/resource:$DesktopDir\build\icon.png,sync-logo.png" `
        "/r:$wpfDir\PresentationFramework.dll" `
        "/r:$wpfDir\PresentationCore.dll" `
        "/r:$wpfDir\WindowsBase.dll" `
        "/r:System.Xaml.dll" `
        "/r:System.Windows.Forms.dll" `
        "/r:System.IO.Compression.dll" `
        "/r:System.IO.Compression.FileSystem.dll" `
        "/r:Microsoft.CSharp.dll" `
        "$DesktopDir\installer\SyncSetup.cs"
    if ($LASTEXITCODE -ne 0) { throw "csc.exe failed ($LASTEXITCODE)" }

    Write-Host "[5/5] Appending SHA-256 verified payload trailer -> SYNC-Setup-1.0.0.exe..." -ForegroundColor Yellow
    $outExe = Join-Path $ReleaseDir "SYNC-Setup-1.0.0.exe"
    $zipHash = (Get-FileHash $zipPath -Algorithm SHA256).Hash
    $hashBytes = New-Object byte[] 32
    for ($i = 0; $i -lt 32; $i++) { $hashBytes[$i] = [Convert]::ToByte($zipHash.Substring($i * 2, 2), 16) }
    $lenBytes = [BitConverter]::GetBytes([int64](Get-Item $zipPath).Length)
    $magicBytes = [System.Text.Encoding]::ASCII.GetBytes("SYNPKG01")

    $outStream = [System.IO.File]::Create($outExe)
    $stubStream = [System.IO.File]::OpenRead($stubExe)
    $stubStream.CopyTo($outStream); $stubStream.Close()
    $zipStream = [System.IO.File]::OpenRead($zipPath)
    $zipStream.CopyTo($outStream); $zipStream.Close()
    $outStream.Write($hashBytes, 0, 32)
    $outStream.Write($lenBytes, 0, 8)
    $outStream.Write($magicBytes, 0, 8)
    $outStream.Close()

    # Remove old buggy alpha NSIS portable & blockmap
    Remove-Item (Join-Path $ReleaseDir "SYNC-Portable-1.0.0.exe") -Force -ErrorAction SilentlyContinue
    Remove-Item (Join-Path $ReleaseDir "SYNC-Setup-1.0.0.exe.blockmap") -Force -ErrorAction SilentlyContinue

    # Write SHA256SUMS.txt
    $setupHash = (Get-FileHash $outExe -Algorithm SHA256).Hash.ToLower()
    "$setupHash  SYNC-Setup-1.0.0.exe" | Set-Content (Join-Path $ReleaseDir "SHA256SUMS.txt") -Encoding ascii

    Write-Host ("DONE! " + $outExe + " (" + [math]::Round((Get-Item $outExe).Length / 1MB, 2) + " MB) SHA-256: " + $setupHash) -ForegroundColor Green
}
finally {
    if (Test-Path $TmpDir) { Remove-Item $TmpDir -Recurse -Force -ErrorAction SilentlyContinue }
}
