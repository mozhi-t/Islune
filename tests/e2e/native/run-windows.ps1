param(
  [string]$Spec = '',
  [Parameter(ValueFromRemainingArguments = $true)][string[]]$WdioArgs = @()
)
$ErrorActionPreference = 'Stop'
# Package-manager shells can inherit PowerShell 7's PSModulePath when launching
# Windows PowerShell 5. Prefer this shell's own inbox modules for hashing/signing.
$env:PSModulePath = (Join-Path $PSHOME 'Modules') + [IO.Path]::PathSeparator + $env:PSModulePath
foreach ($taskModule in @('Utility', 'Security', 'Archive')) {
  Import-Module (Join-Path $PSHOME "Modules/Microsoft.PowerShell.$taskModule/Microsoft.PowerShell.$taskModule.psd1") -Force
}
$taskRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$taskNode = (Get-Command node -ErrorAction Stop).Source
$taskCli = Join-Path $taskRoot 'node_modules/@wdio/cli/bin/wdio.js'
$taskArguments = @($taskCli, 'run', 'tests/e2e/wdio.conf.mjs')
$taskArguments += $WdioArgs
if ($Spec) {
  $taskSpec = [IO.Path]::GetFullPath((Join-Path $taskRoot $Spec))
  $taskTestRoot = Join-Path $taskRoot 'tests/e2e/native/'
  if (!$taskSpec.StartsWith($taskTestRoot, [StringComparison]::OrdinalIgnoreCase) -or !(Test-Path -LiteralPath $taskSpec -PathType Leaf)) {
    throw 'Spec must identify an existing file inside tests/e2e/native'
  }
  $taskArguments += @('--spec', $taskSpec)
}
Set-Location -LiteralPath $taskRoot
$taskElevated = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if ($taskElevated) {
  # WebView2 150+ ignores EdgeDriver's environment flags in elevated hosts. Run the
  # entire chain at Medium integrity rather than changing browser policy or the app.
  $taskArchitecture = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
  $taskToolRoot = Join-Path $taskRoot '.tools/gsudo'
  $taskGsudo = Join-Path $taskToolRoot "$taskArchitecture/gsudo.exe"
  # https://github.com/gerardog/gsudo/releases/tag/v2.6.1
  # Archive digest comes from that release's GitHub asset digest; binary hashes are
  # extracted from the same verified archive. No global installation or registry edits.
  $taskArchiveHash = '21130bf178d7b9891207f00bff56f05b6b363ce9cec7b2d084e45fb12ee51f44'
  $taskBinaryHash = if ($taskArchitecture -eq 'arm64') { 'ce3c046b52a8a9c244bb4a7c9714c51aad8cf98e9c638c35e9b4a2a8fc874833' } else { '80429dbaf959263030c87fc610c2f1052b08c63575e1dad56cac5e502eecb414' }
  if (!(Test-Path -LiteralPath $taskGsudo -PathType Leaf) -or (Get-FileHash -LiteralPath $taskGsudo -Algorithm SHA256).Hash.ToLowerInvariant() -ne $taskBinaryHash) {
    New-Item -ItemType Directory -Force -Path $taskToolRoot | Out-Null
    $taskArchive = Join-Path $taskToolRoot 'gsudo.portable.zip'
    if (!(Test-Path -LiteralPath $taskArchive -PathType Leaf) -or (Get-FileHash -LiteralPath $taskArchive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $taskArchiveHash) {
      Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/gerardog/gsudo/releases/download/v2.6.1/gsudo.portable.zip' -OutFile $taskArchive
    }
    if ((Get-FileHash -LiteralPath $taskArchive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $taskArchiveHash) { throw 'Portable gsudo archive checksum mismatch' }
    Expand-Archive -LiteralPath $taskArchive -DestinationPath $taskToolRoot -Force
  }
  if ((Get-FileHash -LiteralPath $taskGsudo -Algorithm SHA256).Hash.ToLowerInvariant() -ne $taskBinaryHash) { throw 'Portable gsudo executable checksum mismatch' }
  $taskSignature = Get-AuthenticodeSignature -LiteralPath $taskGsudo
  if ($taskSignature.Status -ne 'Valid' -or $taskSignature.SignerCertificate.Subject -notmatch 'CN=Gerardo Grignoli') {
    throw 'Portable gsudo signature validation failed'
  }
  $ErrorActionPreference = 'Continue'
  & $taskGsudo --integrity Medium --wait --direct $taskNode @taskArguments 2>&1 | ForEach-Object { Write-Output $_.ToString() }
} else {
  $ErrorActionPreference = 'Continue'
  & $taskNode @taskArguments 2>&1 | ForEach-Object { Write-Output $_.ToString() }
}
exit $LASTEXITCODE
