# Install dsh-sidebar-restart into the DeepSeek Harness desktop profile.
# Copyright (c) 2026 AnyMore0901 and contributors. Licensed under MIT.

$ErrorActionPreference = "Stop"

$repo = Split-Path -Parent $PSScriptRoot
$homeDir = Join-Path $env:USERPROFILE ".dsh"
$profileDir = Join-Path $homeDir "profiles\desktop"
$bundleRoot = Join-Path $homeDir "profile-bundles"
$packageName = "sidebar-restart"
$legacyPackage = "sidebar-restart-main-ext"

if (-not (Test-Path $profileDir)) {
    throw "DSH desktop profile not found: $profileDir"
}

New-Item -ItemType Directory -Force -Path $bundleRoot | Out-Null

# Copy to a local path first: pnpm cannot link from UNC shares.
$src = Join-Path $repo "packages\$packageName"
$dst = Join-Path $bundleRoot $packageName
$staging = Join-Path $bundleRoot ".$packageName-staging-$PID"
if (Test-Path -LiteralPath $staging) {
    Remove-Item -LiteralPath $staging -Recurse -Force
}
# Copy-Item nests the source when Destination already exists. Copy into a fresh
# staging directory, then replace the old copy so upgrades never leave a stale
# top-level package.json next to a nested sidebar-restart\sidebar-restart dir.
Copy-Item -LiteralPath $src -Destination $staging -Recurse -Force
if (Test-Path -LiteralPath $dst) {
    Remove-Item -LiteralPath $dst -Recurse -Force
}
Move-Item -LiteralPath $staging -Destination $dst
Write-Host "Copied $packageName -> $dst"

$pkgPath = Join-Path $profileDir "package.json"
$installed = Get-Content $pkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
$hasLegacyDependency = $false
if ($installed.dependencies) {
    $hasLegacyDependency = @($installed.dependencies.PSObject.Properties.Name) -contains "@local/$legacyPackage"
}

Push-Location $profileDir
try {
    # v1.0.x shipped a second Electron-main package. Newer DSH desktop builds
    # never load it, so remove the dependency when upgrading. --ignore-scripts
    # is essential here: a plain pnpm remove on this profile re-runs native
    # dependency installers (for example frida's prebuild-install), which can
    # stall the update for minutes. This plugin has no install scripts.
    if ($hasLegacyDependency) {
        pnpm remove --ignore-scripts "@local/$legacyPackage"
        if ($LASTEXITCODE -ne 0) { throw "pnpm remove @local/$legacyPackage failed" }
    }
    pnpm add --ignore-scripts "@local/$packageName@file:$bundleRoot\$packageName"
    if ($LASTEXITCODE -ne 0) { throw "pnpm add @local/$packageName failed" }
} finally {
    Pop-Location
}

# Re-read after pnpm so unrelated dependencies written by pnpm are preserved.
$pkg = Get-Content $pkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $pkg.PSObject.Properties["dsh"] -or -not $pkg.dsh) {
    $pkg | Add-Member -NotePropertyName "dsh" -NotePropertyValue ([PSCustomObject]@{}) -Force
}
if (-not $pkg.dsh.PSObject.Properties["profile"] -or -not $pkg.dsh.profile) {
    $pkg.dsh | Add-Member -NotePropertyName "profile" -NotePropertyValue ([PSCustomObject]@{}) -Force
}
# v1.0.1 wrote to dsh."profile.bundles" instead of dsh.profile.bundles.
# Remove that stray property if an older installer created it.
if ($pkg.dsh.PSObject.Properties["profile.bundles"]) {
    $pkg.dsh.PSObject.Properties.Remove("profile.bundles")
}
if (-not $pkg.dsh.profile.PSObject.Properties["bundles"] -or $null -eq $pkg.dsh.profile.bundles) {
    $pkg.dsh.profile | Add-Member -NotePropertyName "bundles" -NotePropertyValue @() -Force
}

$bundles = @($pkg.dsh.profile.bundles | Where-Object {
    $_ -and $_ -ne "@local/$packageName" -and $_ -ne "@local/$legacyPackage"
})
$bundles += "@local/$packageName"
$pkg.dsh.profile.bundles = @($bundles)

$json = $pkg | ConvertTo-Json -Depth 20
$utf8NoBom = New-Object System.Text.UTF8Encoding -ArgumentList $false
[System.IO.File]::WriteAllText($pkgPath, $json, $utf8NoBom)

# The retired source copy is no longer loaded; remove it if present.
$legacyBundleDir = Join-Path $bundleRoot $legacyPackage
if (Test-Path $legacyBundleDir) {
    Remove-Item -LiteralPath $legacyBundleDir -Recurse -Force
}

Write-Host ""
Write-Host "Install complete. Quit and reopen DeepSeek Harness once to load the updated host plugin."
Write-Host "After that, the Restart entry in the left sidebar will work directly."
