param([string]$WebViewVersion)

$ErrorActionPreference = 'Stop'
$taskRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$taskTools = Join-Path $taskRoot '.tools'
$taskCargoBin = Join-Path $env:USERPROFILE '.cargo/bin'
$env:PATH = "$taskCargoBin;$env:PATH"
$taskDriverRoot = Join-Path $taskTools 'native-driver'
$taskDriver = Join-Path $taskDriverRoot 'bin/tauri-driver.exe'

$taskMetadata = Join-Path $taskDriverRoot '.crates2.json'
$taskPinned = $false
if (Test-Path -LiteralPath $taskMetadata) {
  $taskInstalled = Get-Content -LiteralPath $taskMetadata -Raw | ConvertFrom-Json
  $taskPinned = @($taskInstalled.installs.PSObject.Properties.Name | Where-Object { $_ -match '^tauri-driver 2\.1\.0 ' }).Count -gt 0
}
if (!(Test-Path -LiteralPath $taskDriver) -or !$taskPinned) {
  & cargo install tauri-driver --version 2.1.0 --locked --root $taskDriverRoot --target-dir (Join-Path $taskTools 'webdriver-build')
  if ($LASTEXITCODE -ne 0) { throw 'tauri-driver installation failed' }
}

if (!$WebViewVersion) {
  $taskCandidates = @(
    (Join-Path ${env:ProgramFiles(x86)} 'Microsoft/EdgeWebView/Application'),
    (Join-Path $env:LOCALAPPDATA 'Microsoft/EdgeWebView/Application')
  )
  $taskVersions = foreach ($taskDirectory in $taskCandidates) {
    if (Test-Path -LiteralPath $taskDirectory) {
      Get-ChildItem -LiteralPath $taskDirectory -Directory | ForEach-Object {
        $taskBinary = Join-Path $_.FullName 'msedgewebview2.exe'
        if ((Test-Path -LiteralPath $taskBinary) -and $_.Name -match '^\d+\.\d+\.\d+\.\d+$') { [version]$_.Name }
      }
    }
  }
  $taskLatest = $taskVersions | Sort-Object -Descending | Select-Object -First 1
  if (!$taskLatest) { throw 'WebView2 was not found; install its runtime first' }
  $WebViewVersion = $taskLatest.ToString()
}
if ($WebViewVersion -notmatch '^\d+\.\d+\.\d+\.\d+$') { throw 'WebView2 was not found; provide -WebViewVersion with its installed version' }

$taskEdgeRoot = Join-Path $taskTools 'webdriver'
$taskEdge = Join-Path $taskEdgeRoot 'msedgedriver.exe'
$taskDownload = $true
if (Test-Path -LiteralPath $taskEdge) {
  $taskDownload = ((& $taskEdge --version) -notmatch [regex]::Escape($WebViewVersion))
}
if ($taskDownload) {
  New-Item -ItemType Directory -Force -Path $taskEdgeRoot | Out-Null
  $taskArchive = Join-Path $taskEdgeRoot 'edgedriver_win64.zip'
  Invoke-WebRequest -Uri "https://msedgedriver.microsoft.com/$WebViewVersion/edgedriver_win64.zip" -OutFile $taskArchive
  Expand-Archive -LiteralPath $taskArchive -DestinationPath $taskEdgeRoot -Force
}
$taskSignature = Get-AuthenticodeSignature -LiteralPath $taskEdge
if ($taskSignature.Status -ne 'Valid' -or $taskSignature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation') {
  throw 'Microsoft Edge Driver signature validation failed'
}
& $taskEdge --version
if ($LASTEXITCODE -ne 0) { throw 'Microsoft Edge Driver could not start' }
Write-Output 'Native drivers are ready in .tools; no system PATH or browser installation was changed.'
