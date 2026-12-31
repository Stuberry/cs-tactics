$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
function Invoke-Checked([string]$Program, [string[]]$Arguments) {
  & $Program @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$Program failed with exit code $LASTEXITCODE" }
}
Invoke-Checked pnpm @('install', '--frozen-lockfile')
Invoke-Checked node @('scripts/generate-icons.mjs', '--windows')
Invoke-Checked pnpm @('build')
Invoke-Checked node @('scripts/check-dist-no-fake.mjs')
Invoke-Checked pnpm @('tauri', 'build', '--features', 'custom-protocol')
# Older releases can coexist in a local target directory. Verify this build.
$installer = Get-ChildItem 'src-tauri/target/release/bundle/nsis' -Filter '*.exe' -File |
  Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
if (-not $installer) { throw 'The Windows build produced no NSIS installer.' }
Invoke-Checked node @('scripts/check-windows-icons.mjs', 'src-tauri/target/release/cs2-tactics-desktop.exe', $installer.FullName)
Write-Host 'Build finished. Inspect src-tauri/target/release/bundle/nsis for the installer.'
