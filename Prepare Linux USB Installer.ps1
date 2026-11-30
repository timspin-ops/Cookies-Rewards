$ErrorActionPreference = 'Stop'

$projectDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$version = 'v22.23.5'
$archiveName = "node-$version-linux-x64.tar.xz"
$runtimeDir = Join-Path $projectDir 'runtime'
$archivePath = Join-Path $runtimeDir $archiveName
$downloadUrl = "https://nodejs.org/dist/$version/$archiveName"
$expectedHash = 'cdeb8670a0c81f51b4dc4ac61919f9b1ad917b304bf8221eb939570663d240f8'

New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null
if (-not (Test-Path -LiteralPath $archivePath)) {
    Write-Host "Downloading official Linux Node.js runtime..."
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $ProgressPreference = 'SilentlyContinue'
    Invoke-WebRequest -UseBasicParsing -Uri $downloadUrl -OutFile $archivePath
}

$actualHash = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualHash -ne $expectedHash) {
    throw "Node.js archive checksum mismatch. Expected $expectedHash but found $actualHash."
}

$bundleDir = Join-Path $projectDir 'Cookies Linux USB Installer'
New-Item -ItemType Directory -Path $bundleDir -Force | Out-Null
foreach ($file in @(
    'server.js',
    'package.json',
    'Start Cookies Reward Center Linux.sh',
    'Install Cookies Reward Center Linux.sh'
)) {
    Copy-Item -LiteralPath (Join-Path $projectDir $file) -Destination $bundleDir -Force
}

foreach ($scriptName in @(
    'Start Cookies Reward Center Linux.sh',
    'Install Cookies Reward Center Linux.sh'
)) {
    $scriptPath = Join-Path $bundleDir $scriptName
    $scriptText = [System.IO.File]::ReadAllText($scriptPath)
    $scriptText = $scriptText -replace "`r`n?", "`n"
    $utf8WithoutBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($scriptPath, $scriptText, $utf8WithoutBom)
}

$simpleInstallerPath = Join-Path $bundleDir 'install'
$simpleInstallerText = @'
#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec bash "$SCRIPT_DIR/Install Cookies Reward Center Linux.sh"
'@
$simpleInstallerText = $simpleInstallerText -replace "`r`n?", "`n"
[System.IO.File]::WriteAllText($simpleInstallerPath, $simpleInstallerText, $utf8WithoutBom)

$readme = @'
COOKIES REWARD CENTER — LINUX MINT USB INSTALLER

1. Copy this whole folder from the USB drive to your Linux Mint laptop.
2. In the file manager, right-click "Install Cookies Reward Center Linux.sh" and choose Properties > Permissions > Allow executing file as a program.
3. Double-click the installer and choose "Run in Terminal".
4. Wait for the success message, then press Enter to close the terminal.
5. Launch Cookies Reward Center from the desktop icon or Applications menu.
   Keep the terminal open while using the app; press Ctrl+C to stop the server.

If using a terminal opened in this folder, run `bash install`.
This bundle includes Node.js and does not require Git, a GitHub login, or internet on the laptop.
It is for 64-bit Intel/AMD Linux Mint. The app keeps its own local database, separate from Windows.
'@
Set-Content -LiteralPath (Join-Path $bundleDir 'LINUX USB INSTALL.txt') -Value $readme -Encoding UTF8

$libSource = Join-Path $projectDir 'lib'
$libDestination = Join-Path $bundleDir 'lib'
& robocopy.exe $libSource $libDestination /E /NFL /NDL /NJH /NJS
if ($LASTEXITCODE -ge 8) { throw "Copying lib failed with robocopy exit code $LASTEXITCODE." }

$publicSource = Join-Path $projectDir 'public'
$publicDestination = Join-Path $bundleDir 'public'
& robocopy.exe $publicSource $publicDestination /E /NFL /NDL /NJH /NJS
if ($LASTEXITCODE -ge 8) { throw "Copying public files failed with robocopy exit code $LASTEXITCODE." }

$bundleRuntimeDir = Join-Path $bundleDir 'runtime'
New-Item -ItemType Directory -Path $bundleRuntimeDir -Force | Out-Null
Copy-Item -LiteralPath $archivePath -Destination $bundleRuntimeDir -Force

$zipPath = Join-Path $projectDir 'Cookies Linux USB Installer.zip'
if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open(
    $zipPath,
    [System.IO.Compression.ZipArchiveMode]::Create
)
try {
    Get-ChildItem -LiteralPath $bundleDir -File -Recurse | ForEach-Object {
        $relativePath = $_.FullName.Substring($projectDir.Length + 1).Replace('\', '/')
        $entry = $zip.CreateEntry(
            $relativePath,
            [System.IO.Compression.CompressionLevel]::Optimal
        )
        $sourceStream = [System.IO.File]::OpenRead($_.FullName)
        try {
            $destinationStream = $entry.Open()
            try {
                $sourceStream.CopyTo($destinationStream)
            } finally {
                $destinationStream.Dispose()
            }
        } finally {
            $sourceStream.Dispose()
        }
    }
} finally {
    $zip.Dispose()
}

Write-Host ''
Write-Host "Linux USB bundle is ready:"
Write-Host "  $bundleDir"
Write-Host "  $zipPath"
Write-Host 'Copy either the folder or ZIP to your USB drive.'
