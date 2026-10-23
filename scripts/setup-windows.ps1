# Run in a normal PowerShell terminal. The official installer may request elevation.
$ErrorActionPreference = 'Stop'
winget install --id Microsoft.VisualStudio.2022.BuildTools --exact --source winget --accept-source-agreements --accept-package-agreements --override '--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended'
if ($LASTEXITCODE -notin @(0, 3010)) { throw 'Build Tools installation failed. Install Desktop development with C++ using https://visualstudio.microsoft.com/visual-cpp-build-tools/' }
Write-Output 'Reopen PowerShell after setup, then run pnpm run doctor and pnpm dev.'
