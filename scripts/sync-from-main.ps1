<#
.SYNOPSIS
    Sync shared packages from quantscript-lang (main) into quantscript (open-source).

.DESCRIPTION
    Copies the shared packages (analytics, data, journal, lang, sim-broker, ta)
    from the main private repo into this open-source repo.
    Excludes build artifacts, node_modules, and temp directories.
    Tracks the last-synced commit for incremental syncs and commit message generation.

.PARAMETER DryRun
    Show what would be copied without making changes.

.PARAMETER NoCommit
    Copy files but skip the git commit step.

.EXAMPLE
    .\scripts\sync-from-main.ps1
    .\scripts\sync-from-main.ps1 -DryRun
    .\scripts\sync-from-main.ps1 -NoCommit
#>

[CmdletBinding()]
param(
    [switch]$DryRun,
    [switch]$NoCommit
)

$ErrorActionPreference = "Stop"

# ── Paths ────────────────────────────────────────────────────────────────────
$ossRoot     = Resolve-Path "$PSScriptRoot\.."
$mainRoot    = Resolve-Path "$ossRoot\..\quantscript-lang"
$lastSyncFile = Join-Path $ossRoot ".last-sync"

if (-not (Test-Path $mainRoot)) {
    Write-Error "Main project not found at $mainRoot. Adjust the path or clone it alongside this repo."
    exit 1
}

# ── What to sync ─────────────────────────────────────────────────────────────
$sharedPackages = @(
    "analytics",
    "data",
    "journal",
    "lang",
    "sim-broker",
    "ta"
)

# Directories to exclude inside each package (relative to package root)
$excludeDirs = @("node_modules", "dist", "temp", ".qs")

# Root-level files to sync (only if identical purpose — not package.json/LICENSE)
$sharedRootFiles = @(".nvmrc")

# ── Helpers ──────────────────────────────────────────────────────────────────
function Copy-PackageDir {
    param(
        [string]$Source,
        [string]$Destination,
        [string[]]$ExcludeDirs
    )

    # Build robocopy exclude switches
    $robocopyArgs = @("/E", "/NFL", "/NDL", "/NJH", "/NJS", "/NC", "/NS", "/NP")
    foreach ($dir in $ExcludeDirs) {
        $robocopyArgs += "/XD"
        $robocopyArgs += $dir
    }

    if ($DryRun) {
        # List files that would be copied
        $excludeFilters = $ExcludeDirs | ForEachObject { "/XD $_" }
        $files = & robocopy $Source $Destination /L /E /NFL /NDL /NJH /NJS /NC /NS /NP ($ExcludeDirs | ForEachObject { "/XD"; $_ }) 2>$null
        return
    }

    # Ensure destination exists
    if (-not (Test-Path $Destination)) {
        New-Item -ItemType Directory -Path $Destination -Force | Out-Null
    }

    # robocopy: /MIR = mirror, /XD = exclude dirs
    $args = @($Source, $Destination, "/MIR", "/NFL", "/NDL", "/NJH", "/NJS", "/NC", "/NS", "/NP")
    foreach ($dir in $ExcludeDirs) {
        $args += "/XD"
        $args += $dir
    }

    $result = & robocopy @args
    # robocopy exit codes: 0-7 = success, 8+ = errors
    if ($LASTEXITCODE -ge 8) {
        Write-Warning "robocopy returned exit code $LASTEXITCODE for $Source"
    }
}

# ── Get commit range for commit message ──────────────────────────────────────
$lastSyncHash = $null
if (Test-Path $lastSyncFile) {
    $lastSyncHash = (Get-Content $lastSyncFile -Raw).Trim()
}

$mainHeadHash = git -C $mainRoot rev-parse --short HEAD
$mainHeadFull = git -C $mainRoot rev-parse HEAD

# Collect commits since last sync (for commit message)
$commitLines = @()
if ($lastSyncHash) {
    $commitLines = git -C $mainRoot log --oneline "$lastSyncHash..HEAD" -- "packages/$($sharedPackages -join ' packages/')" 2>$null
    if (-not $commitLines) {
        # Also check individual package paths
        $commitLines = @()
        foreach ($pkg in $sharedPackages) {
            $pkgCommits = git -C $mainRoot log --oneline "$lastSyncHash..HEAD" -- "packages/$pkg" 2>$null
            if ($pkgCommits) { $commitLines += $pkgCommits }
        }
    }
}

# ── Sync packages ────────────────────────────────────────────────────────────
Write-Host "`nSyncing packages from $mainRoot → $ossRoot" -ForegroundColor Cyan
if ($DryRun) { Write-Host "(DRY RUN — no changes will be made)`n" -ForegroundColor Yellow }

$changedPackages = @()

foreach ($pkg in $sharedPackages) {
    $src  = Join-Path $mainRoot "packages\$pkg"
    $dest = Join-Path $ossRoot "packages\$pkg"

    if (-not (Test-Path $src)) {
        Write-Warning "  Source not found: $src — skipping"
        continue
    }

    Write-Host "  packages/$pkg" -NoNewline

    # Check if there are actual differences
    if ($lastSyncHash) {
        $diff = git -C $mainRoot diff --stat "$lastSyncHash..HEAD" -- "packages/$pkg" 2>$null
        if (-not $diff) {
            Write-Host " — unchanged" -ForegroundColor DarkGray
            continue
        }
    }

    if (-not $DryRun) {
        Copy-PackageDir -Source $src -Destination $dest -ExcludeDirs $excludeDirs
    }

    $changedPackages += $pkg
    Write-Host " — synced" -ForegroundColor Green
}

# ── Sync root files ──────────────────────────────────────────────────────────
Write-Host "`nSyncing root files" -ForegroundColor Cyan

foreach ($file in $sharedRootFiles) {
    $src  = Join-Path $mainRoot $file
    $dest = Join-Path $ossRoot $file

    if (-not (Test-Path $src)) {
        Write-Warning "  Source not found: $src — skipping"
        continue
    }

    $srcHash  = (Get-FileHash $src).Hash
    $destHash = if (Test-Path $dest) { (Get-FileHash $dest).Hash } else { $null }

    if ($srcHash -eq $destHash) {
        Write-Host "  $file — unchanged" -ForegroundColor DarkGray
        continue
    }

    Write-Host "  $file" -NoNewline
    if (-not $DryRun) {
        Copy-Item $src $dest -Force
    }
    Write-Host " — synced" -ForegroundColor Green
}

# ── Update last-sync marker ──────────────────────────────────────────────────
if (-not $DryRun -and $changedPackages.Count -gt 0) {
    Set-Content -Path $lastSyncFile -Value $mainHeadFull -NoNewline
    Write-Host "`nUpdated .last-sync → $mainHeadHash" -ForegroundColor DarkGray
}

# ── Summary ──────────────────────────────────────────────────────────────────
if ($changedPackages.Count -eq 0) {
    Write-Host "`nEverything is up to date." -ForegroundColor Green
    exit 0
}

Write-Host "`nSynced $($changedPackages.Count) package(s): $($changedPackages -join ', ')" -ForegroundColor Green

# ── Git commit ───────────────────────────────────────────────────────────────
if ($DryRun -or $NoCommit) {
    if ($NoCommit) {
        Write-Host "`nSkipping git commit (--NoCommit)." -ForegroundColor DarkGray
    }
    exit 0
}

# Build commit message
$msg = "sync: update packages from quantscript-lang@$mainHeadHash"

if ($commitLines -and $commitLines.Count -gt 0) {
    $msg += "`n`nSource commits:`n"
    foreach ($line in $commitLines) {
        $msg += "  $line`n"
    }
}

# Stage and commit
Push-Location $ossRoot
try {
    git add packages/ @sharedRootFiles ".last-sync" 2>$null
    $status = git status --porcelain 2>$null
    if (-not $status) {
        Write-Host "`nNo changes to commit (working tree clean after sync)." -ForegroundColor Yellow
    } else {
        git commit -m $msg
        Write-Host "`nCommitted: $msg" -ForegroundColor Green
    }
} finally {
    Pop-Location
}
