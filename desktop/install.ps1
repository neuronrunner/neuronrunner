# Neuron Runner Desktop — One-command installer for Windows (PowerShell)
# Usage:
#   irm https://raw.githubusercontent.com/neuronrunner/neuronrunner/main/desktop/install.ps1 | iex
# Optional environment variables:
#   $env:NR_VERSION = "desktop-v0.1.0"   Install a specific release tag (default: latest desktop-v*)
#   $env:NR_SILENT  = "1"                Run NSIS installer silently (/S)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Repo = if ($env:NR_REPO) { $env:NR_REPO } else { "neuronrunner/neuronrunner" }
$Headers = @{
    "Accept"     = "application/vnd.github+json"
    "User-Agent" = "neuronrunner-desktop-installer"
}

Write-Host "==> Checking latest Neuron Runner Desktop release..." -ForegroundColor Cyan

if ($env:NR_VERSION) {
    $Release = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/tags/$($env:NR_VERSION)" -Headers $Headers
} else {
    $Releases = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases?per_page=15" -Headers $Headers
    $Release = $Releases | Where-Object { -not $_.draft -and $_.tag_name -like "desktop-v*" } | Select-Object -First 1
    if (-not $Release) {
        $Release = $Releases | Where-Object { -not $_.draft } | Select-Object -First 1
    }
}

if (-not $Release) {
    throw "Could not find a Neuron Runner Desktop release at https://github.com/$Repo/releases"
}

$Tag = $Release.tag_name
$Asset = $Release.assets | Where-Object { $_.name -match "\.exe$" } | Select-Object -First 1
if (-not $Asset) {
    throw "No Windows (.exe) installer found in release $Tag. See https://github.com/$Repo/releases/tag/$Tag"
}

$SumsAsset = $Release.assets | Where-Object { $_.name -eq "SHA256SUMS.txt" } | Select-Object -First 1
$TempDir = Join-Path $env:TEMP ("nr-desktop-" + [System.Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null

try {
    $InstallerPath = Join-Path $TempDir $Asset.name
    Write-Host "==> Downloading $($Asset.name) ($Tag)..." -ForegroundColor Cyan
    Invoke-WebRequest -Uri $Asset.browser_download_url -OutFile $InstallerPath -UseBasicParsing

    if ($SumsAsset) {
        try {
            $SumsText = (Invoke-WebRequest -Uri $SumsAsset.browser_download_url -UseBasicParsing).Content
            $Line = ($SumsText -split "`r?`n") | Where-Object { $_ -match ("\s+\*?" + [regex]::Escape($Asset.name) + "$") } | Select-Object -First 1
            if ($Line) {
                $ExpectedHash = ($Line.Trim() -split "\s+")[0].ToLowerInvariant()
                $ActualHash = (Get-FileHash -Path $InstallerPath -Algorithm SHA256).Hash.ToLowerInvariant()
                if ($ActualHash -ne $ExpectedHash) {
                    throw "SHA-256 checksum mismatch for $($Asset.name) (expected $ExpectedHash, got $ActualHash)."
                }
                Write-Host "==> Verified SHA-256 checksum for $($Asset.name)" -ForegroundColor Green
            }
        } catch {
            if ($_.Exception.Message -like "*SHA-256 checksum mismatch*") { throw }
        }
    }

    $InstallArgs = @()
    if ($env:NR_SILENT -eq "1") {
        $InstallArgs += "/S"
        Write-Host "==> Installing Neuron Runner Desktop ($Tag) silently..." -ForegroundColor Cyan
    } else {
        Write-Host "==> Launching Neuron Runner Desktop installer ($Tag)..." -ForegroundColor Cyan
    }

    $Proc = Start-Process -FilePath $InstallerPath -ArgumentList $InstallArgs -Wait -PassThru
    if ($Proc.ExitCode -ne 0) {
        throw "Installer exited with code $($Proc.ExitCode)."
    }

    Write-Host "==> Neuron Runner Desktop ($Tag) installed successfully!" -ForegroundColor Green
} finally {
    Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue
}
