$ErrorActionPreference = 'Continue'
$taskCargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
if (Test-Path -LiteralPath $taskCargoBin) { $env:PATH = $taskCargoBin + ';' + $env:PATH }
$taskTools = @('node', 'pnpm', 'rustc', 'cargo', 'rustup', 'git')
foreach ($taskTool in $taskTools) {
  $taskResolved = Get-Command $taskTool -ErrorAction SilentlyContinue
  if ($taskResolved) { & $taskTool --version } else { Write-Warning "Missing: $taskTool" }
}
if (Get-Command node -ErrorAction SilentlyContinue) {
  & node (Join-Path $PSScriptRoot 'windows-build-env.mjs')
  exit $LASTEXITCODE
}
