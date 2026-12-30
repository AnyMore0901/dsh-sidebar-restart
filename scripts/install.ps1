# Install dsh-sidebar-restart into the DeepSeek Harness desktop profile.
# Copyright (c) 2026 AnyMore0901 and contributors. Licensed under MIT.

$ErrorActionPreference = "Stop"

$repo = Split-Path -Parent $PSScriptRoot
$homeDir = Join-Path $env:USERPROFILE ".dsh"
$profileDir = Join-Path $homeDir "profiles\desktop"
$bundleRoot = Join-Path $homeDir "profile-bundles"

if (-not (Test-Path $profileDir)) {
    throw "DSH desktop profile not found: $profileDir"
}

New-Item -ItemType Directory -Force -Path $bundleRoot | Out-Null

# Copy to local paths first: pnpm cannot link from UNC shares.
foreach ($name in @("sidebar-restart", "sidebar-restart-main-ext")) {
    $src = Join-Path $repo "packages\$name"
    $dst = Join-Path $bundleRoot $name
    Copy-Item $src $dst -Recurse -Force
    Write-Host "Copied $name -> $dst"
}

Push-Location $profileDir
try {
    pnpm add "@local/sidebar-restart@file:$bundleRoot\sidebar-restart"
    if ($LASTEXITCODE -ne 0) { throw "pnpm add @local/sidebar-restart failed" }
    pnpm add "@local/sidebar-restart-main-ext@file:$bundleRoot\sidebar-restart-main-ext"
    if ($LASTEXITCODE -ne 0) { throw "pnpm add @local/sidebar-restart-main-ext failed" }
} finally {
    Pop-Location
}

$pkgPath = Join-Path $profileDir "package.json"
$pkg = Get-Content $pkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $pkg.dsh) {
    $pkg | Add-Member -NotePropertyName "dsh" -NotePropertyValue ([PSCustomObject]@{}) -Force
}
if (-not $pkg.dsh."profile.bundles") {
    if (-not $pkg.dsh.PSObject.Properties["profile.bundles"]) {
        $pkg.dsh | Add-Member -NotePropertyName "profile.bundles" -NotePropertyValue @() -Force
    }
}
$bundles = @($pkg.dsh."profile.bundles")
foreach ($name in @("@local/sidebar-restart", "@local/sidebar-restart-main-ext")) {
    if ($bundles -notcontains $name) { $bundles += $name }
}
$pkg.dsh."profile.bundles" = $bundles
$pkg | ConvertTo-Json -Depth 20 | Set-Content $pkgPath -Encoding UTF8 -NoNewline

Write-Host ""
Write-Host "Install complete. Restart DeepSeek Harness once to load the main extension, then click '重启' in the left sidebar."
