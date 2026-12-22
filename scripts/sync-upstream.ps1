param(
    [switch]$Force,
    [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
$scriptArgs = @()
if ($Force) { $scriptArgs += '--force' }
if ($DryRun) { $scriptArgs += '--dry-run' }
& node (Join-Path $PSScriptRoot 'sync-upstream.mjs') @scriptArgs
exit $LASTEXITCODE
