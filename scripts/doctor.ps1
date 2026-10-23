$ErrorActionPreference = 'Continue'
$taskCargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
if (Test-Path -LiteralPath $taskCargoBin) { $env:PATH = $taskCargoBin + ';' + $env:PATH }
$taskTools = @('node', 'pnpm', 'rustc', 'cargo', 'rustup', 'git')
foreach ($taskTool in $taskTools) {
  $taskResolved = Get-Command $taskTool -ErrorAction SilentlyContinue
  if ($taskResolved) { & $taskTool --version } else { Write-Warning "Missing: $taskTool" }
}
$taskVswhere = 'C:\Program Files (x86)\Microsoft Visual Studio\Installer\vswhere.exe'
if (Test-Path -LiteralPath $taskVswhere) {
  & $taskVswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
} else { Write-Warning 'Microsoft C++ Build Tools not detected' }
