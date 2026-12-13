param(
  [string]$InstallerPath = '',
  [switch]$SkipLaunch
)
$ErrorActionPreference = 'Stop'
$env:PSModulePath = (Join-Path $PSHOME 'Modules') + [IO.Path]::PathSeparator + $env:PSModulePath
foreach ($taskModule in @('Utility', 'Security')) {
  Import-Module (Join-Path $PSHOME "Modules/Microsoft.PowerShell.$taskModule/Microsoft.PowerShell.$taskModule.psd1") -Force
}
$taskRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$taskConfig = Get-Content -LiteralPath (Join-Path $taskRoot 'apps/desktop/src-tauri/tauri.conf.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$taskProduct = [string]$taskConfig.productName
$taskIdentifier = [string]$taskConfig.identifier

# Run the entire installer / WebDriver chain at the same normal user integrity.
# This is de-escalation only, never a request for administrator privileges.
$taskElevated = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if ($taskElevated) {
  $taskArchitecture = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
  $taskGsudo = Join-Path $taskRoot ".tools/gsudo/$taskArchitecture/gsudo.exe"
  $taskExpectedHash = if ($taskArchitecture -eq 'arm64') { 'ce3c046b52a8a9c244bb4a7c9714c51aad8cf98e9c638c35e9b4a2a8fc874833' } else { '80429dbaf959263030c87fc610c2f1052b08c63575e1dad56cac5e502eecb414' }
  if (!(Test-Path -LiteralPath $taskGsudo -PathType Leaf) -or (Get-FileHash -LiteralPath $taskGsudo -Algorithm SHA256).Hash.ToLowerInvariant() -ne $taskExpectedHash) {
    throw 'Verified portable gsudo v2.6.1 is required. Prepare it with tests/e2e/native/run-windows.ps1 -WdioArgs --help first.'
  }
  $taskSignature = Get-AuthenticodeSignature -LiteralPath $taskGsudo
  if ($taskSignature.Status -ne 'Valid' -or $taskSignature.SignerCertificate.Subject -notmatch 'CN=Gerardo Grignoli') { throw 'Portable gsudo signature validation failed' }
  $taskShell = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
  $taskForward = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $PSCommandPath)
  if ($InstallerPath) { $taskForward += @('-InstallerPath', [IO.Path]::GetFullPath($InstallerPath)) }
  if ($SkipLaunch) { $taskForward += '-SkipLaunch' }
  $ErrorActionPreference = 'Continue'
  & $taskGsudo --integrity Medium --wait --direct $taskShell @taskForward 2>&1 | ForEach-Object { Write-Output $_.ToString() }
  exit $LASTEXITCODE
}

function Assert-NoReparseAncestor([string]$Path) {
  $taskCursor = [IO.Path]::GetFullPath($Path)
  while ($taskCursor) {
    if (Test-Path -LiteralPath $taskCursor) {
      $taskItem = Get-Item -LiteralPath $taskCursor -Force
      if (($taskItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "Refusing reparse point ancestor: $taskCursor" }
    }
    $taskParent = [IO.Path]::GetDirectoryName($taskCursor)
    if ($taskParent -eq $taskCursor) { break }
    $taskCursor = $taskParent
  }
}

function Get-ProductRegistrations {
  $taskPattern = '(?i)islune|' + [regex]::Escape($taskProduct.Replace('Islune - ', ''))
  foreach ($taskHive in @([Microsoft.Win32.RegistryHive]::CurrentUser, [Microsoft.Win32.RegistryHive]::LocalMachine)) {
    foreach ($taskView in @([Microsoft.Win32.RegistryView]::Registry64, [Microsoft.Win32.RegistryView]::Registry32)) {
      $taskBase = [Microsoft.Win32.RegistryKey]::OpenBaseKey($taskHive, $taskView)
      try {
        $taskUninstall = $taskBase.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Uninstall')
        if ($null -eq $taskUninstall) { continue }
        try {
          foreach ($taskName in $taskUninstall.GetSubKeyNames()) {
            $taskKey = $taskUninstall.OpenSubKey($taskName)
            try {
              $taskEntry = [ordered]@{ hive = "$taskHive"; view = "$taskView"; key = "Software\Microsoft\Windows\CurrentVersion\Uninstall\$taskName" }
              foreach ($taskField in @('DisplayName', 'Publisher', 'InstallLocation', 'UninstallString', 'DisplayIcon', 'MainBinaryName')) { $taskEntry[$taskField] = [string]$taskKey.GetValue($taskField, '') }
              if (($taskName + ' ' + ($taskEntry.Values -join ' ')) -match $taskPattern) { [pscustomobject]$taskEntry }
            } finally { if ($taskKey) { $taskKey.Dispose() } }
          }
        } finally { $taskUninstall.Dispose() }
      } finally { $taskBase.Dispose() }
    }
  }
}

function Get-ProductMemoryKeys {
  # NSIS remembers InstallLocation outside the Uninstall registry key. Refuse even
  # a stale pre-existing memory key; never redirect or remove an older install.
  foreach ($taskHive in @([Microsoft.Win32.RegistryHive]::CurrentUser, [Microsoft.Win32.RegistryHive]::LocalMachine)) {
    foreach ($taskView in @([Microsoft.Win32.RegistryView]::Registry64, [Microsoft.Win32.RegistryView]::Registry32)) {
      $taskBase = [Microsoft.Win32.RegistryKey]::OpenBaseKey($taskHive, $taskView)
      try {
        $taskSoftware = $taskBase.OpenSubKey('Software')
        try {
          foreach ($taskManufacturer in $taskSoftware.GetSubKeyNames()) {
            $taskRemembered = $taskSoftware.OpenSubKey("$taskManufacturer\$taskProduct")
            if ($taskRemembered) {
              try {
                if ($taskRemembered.GetValueNames().Count -gt 0) {
                  [pscustomobject]@{ hive = "$taskHive"; view = "$taskView"; key = "Software\$taskManufacturer\$taskProduct"; location = [string]$taskRemembered.GetValue('', ''); valueNames = @($taskRemembered.GetValueNames()) }
                }
              }
              finally { $taskRemembered.Dispose() }
            }
          }
        } finally { $taskSoftware.Dispose() }
      } finally { $taskBase.Dispose() }
    }
  }
}

function Remove-TestInstallMemory {
  $taskCreatedKeys = @(Get-ProductMemoryKeys)
  # Validate every entry before touching one. Preflight required these values to
  # be absent, and uninstall registration has already been removed by NSIS.
  foreach ($taskCreatedKey in $taskCreatedKeys) {
    if ($taskCreatedKey.hive -ne 'CurrentUser' -or $taskCreatedKey.location -ne $taskInstallDirectory) { throw 'Install memory ownership is uncertain; no registry cleanup attempted' }
  }
  foreach ($taskCreatedKey in $taskCreatedKeys) {
    $taskHive = [Microsoft.Win32.RegistryHive][Enum]::Parse([Microsoft.Win32.RegistryHive], $taskCreatedKey.hive)
    $taskView = [Microsoft.Win32.RegistryView][Enum]::Parse([Microsoft.Win32.RegistryView], $taskCreatedKey.view)
    $taskBase = [Microsoft.Win32.RegistryKey]::OpenBaseKey($taskHive, $taskView)
    try {
      $taskKey = $taskBase.OpenSubKey($taskCreatedKey.key, $true)
      try {
        $taskValue = $taskKey.GetValue('', $null)
        # HKCU 32/64 views may refer to one shared key. The second view can already
        # be absent after deleting the first, and does not require another edit.
        if ($null -ne $taskValue) {
          if ([string]$taskValue -ne $taskInstallDirectory) { throw 'Install memory changed during cleanup; original data is preserved' }
          $taskKey.DeleteValue('', $false) # NSIS stores InstallLocation in the default value.
          [pscustomobject]@{ hive = $taskCreatedKey.hive; view = $taskCreatedKey.view; key = $taskCreatedKey.key; valueName = ''; beforeExisted = $false; installedValue = $taskValue; action = 'removed only this test-created default InstallLocation value'; valueExistsAfter = $taskKey.GetValueNames() -contains '' }
        }
      } finally { if ($taskKey) { $taskKey.Dispose() } }
    } finally { $taskBase.Dispose() }
  }
}

function Get-IsluneProcesses { @(Get-CimInstance Win32_Process -Filter "Name='islune.exe'" | Select-Object ProcessId, ExecutablePath) }
function Get-DefaultDataReasons {
  $taskReasons = @()
  if (Test-Path -LiteralPath $taskDefaultData) {
    if (@(Get-ChildItem -LiteralPath $taskDefaultData -Force).Count -gt 0) { $taskReasons += 'Default Roaming app data already exists' }
  }
  if (Test-Path -LiteralPath $taskLocalData) {
    # Debug logging uses LocalAppData too. Logs alone do not contain the dataset.
    if (@(Get-ChildItem -LiteralPath $taskLocalData -Force | Where-Object Name -ne 'logs').Count -gt 0) { $taskReasons += 'Default Local app data other than logs already exists' }
  }
  $taskReasons
}

Set-Location -LiteralPath $taskRoot
$taskRelease = Join-Path $taskRoot 'target/release/islune.exe'
$taskBundle = Join-Path $taskRoot 'dist'
$taskLegacyBundle = Join-Path $taskRoot 'target/release/bundle/nsis'
if (!$InstallerPath) {
  $taskCandidates = @(Get-ChildItem -LiteralPath $taskBundle -Filter '*-setup.exe' -File)
  if ($taskCandidates.Count -ne 1) { throw 'Specify exactly one current NSIS bundle using -InstallerPath' }
  $InstallerPath = $taskCandidates[0].FullName
}
$InstallerPath = [IO.Path]::GetFullPath($InstallerPath)
$taskInstallerParent = Split-Path -LiteralPath $InstallerPath
if ($taskInstallerParent -notin @($taskBundle, $taskLegacyBundle) -or
    [IO.Path]::GetFileName($InstallerPath) -notlike '*-setup.exe' -or
    !(Test-Path -LiteralPath $InstallerPath -PathType Leaf)) {
  throw 'Installer must be an existing NSIS setup executable in dist or target/release/bundle/nsis'
}
if (!(Test-Path -LiteralPath $taskRelease -PathType Leaf)) { throw 'target/release/islune.exe is missing' }
Assert-NoReparseAncestor $InstallerPath
Assert-NoReparseAncestor $taskRelease
$taskOldRegistrations = @(Get-ProductRegistrations)
if ($taskOldRegistrations.Count -gt 0) { throw ('Existing product uninstall registration found; no installation attempted: ' + ($taskOldRegistrations | ConvertTo-Json -Compress)) }
$taskOldMemory = @(Get-ProductMemoryKeys)
if ($taskOldMemory.Count -gt 0) { throw ('Existing product install memory found; no installation attempted: ' + ($taskOldMemory | ConvertTo-Json -Compress)) }
$taskDefaultData = Join-Path ([Environment]::GetFolderPath('ApplicationData')) $taskIdentifier
$taskLocalData = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) $taskIdentifier
Assert-NoReparseAncestor $taskDefaultData
Assert-NoReparseAncestor $taskLocalData
$taskKnownInstallPaths = @(
  (Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) $taskProduct),
  (Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) "Programs/$taskProduct"),
  (Join-Path ([Environment]::GetFolderPath('ProgramFiles')) $taskProduct),
  (Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) $taskProduct),
  (Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) "$taskProduct.lnk"),
  (Join-Path ([Environment]::GetFolderPath('CommonDesktopDirectory')) "$taskProduct.lnk"),
  (Join-Path ([Environment]::GetFolderPath('Programs')) "$taskProduct.lnk"),
  (Join-Path ([Environment]::GetFolderPath('Programs')) $taskProduct),
  (Join-Path ([Environment]::GetFolderPath('CommonPrograms')) "$taskProduct.lnk"),
  (Join-Path ([Environment]::GetFolderPath('CommonPrograms')) $taskProduct)
)
foreach ($taskKnownPath in $taskKnownInstallPaths) { if (Test-Path -LiteralPath $taskKnownPath) { throw "Possible existing installation found; no installation attempted: $taskKnownPath" } }

$taskRuntime = Join-Path $taskRoot '.test-runtime'
Assert-NoReparseAncestor $taskRuntime
$taskRunId = [guid]::NewGuid().ToString('D')
$taskRunDirectory = Join-Path $taskRuntime "installer-$taskRunId"
$taskInstallDirectory = [IO.Path]::GetFullPath((Join-Path $taskRunDirectory 'app'))
if (!$taskInstallDirectory.StartsWith($taskRuntime + '\installer-', [StringComparison]::OrdinalIgnoreCase) -or (Test-Path -LiteralPath $taskRunDirectory)) { throw 'Invalid or already existing private installer test target' }
New-Item -ItemType Directory -Path $taskRunDirectory -Force | Out-Null
Assert-NoReparseAncestor $taskInstallDirectory
$taskSentinel = Join-Path $taskDefaultData "installer-sentinel-$taskRunId.txt"
$taskSentinelContent = "Islune installer preserve-data check $taskRunId"
$taskReportPath = Join-Path $taskRunDirectory 'installer-report.json'
$taskReport = [ordered]@{
  runId = $taskRunId; startedAt = [DateTime]::UtcNow.ToString('o'); installerPath = $InstallerPath;
  installerSha256 = (Get-FileHash -LiteralPath $InstallerPath -Algorithm SHA256).Hash.ToLowerInvariant();
  installDirectory = $taskInstallDirectory; releaseSha256 = (Get-FileHash -LiteralPath $taskRelease -Algorithm SHA256).Hash.ToLowerInvariant();
  initialProcesses = @(Get-IsluneProcesses); launchSkippedReasons = @(Get-DefaultDataReasons);
  installMemoryBefore = $taskOldMemory;
  sentinelPath = $taskSentinel; launchStatus = 'not attempted'; installStatus = 'not attempted'; uninstallStatus = 'not attempted';
  sentinelPreserved = $false; passed = $false
}
if ($SkipLaunch) { $taskReport.launchSkippedReasons += 'Explicit -SkipLaunch' }
if ($taskReport.initialProcesses.Count -gt 0) { $taskReport.launchSkippedReasons += 'Another islune.exe process was already running' }
$taskInstalled = $false
$taskValidated = $false
$taskFailure = $null
$taskEnvNames = @('ISLUNE_DATA_DIR', 'ISLUNE_E2E_BINARY', 'ISLUNE_RELEASE_EXE', 'ISLUNE_RELEASE_REPORT_DIR', 'ISLUNE_RELEASE_SENTINEL')
$taskPreviousEnv = @{}
foreach ($taskName in $taskEnvNames) { $taskPreviousEnv[$taskName] = [Environment]::GetEnvironmentVariable($taskName, 'Process') }
try {
  # Create only our UUID sentinel. No existing personal files are edited.
  New-Item -ItemType Directory -Path $taskDefaultData -Force | Out-Null
  $taskStream = [IO.File]::Open($taskSentinel, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
  try { $taskBytes = [Text.Encoding]::UTF8.GetBytes($taskSentinelContent); $taskStream.Write($taskBytes, 0, $taskBytes.Length) }
  finally { $taskStream.Dispose() }
  # /D must be the final NSIS argument. /NS suppresses test shortcuts.
  $taskInstallProcess = Start-Process -FilePath $InstallerPath -ArgumentList @('/S', '/NS', "/D=$taskInstallDirectory") -WindowStyle Hidden -Wait -PassThru
  if ($taskInstallProcess.ExitCode -ne 0) { throw "NSIS install failed with exit code $($taskInstallProcess.ExitCode)" }
  $taskInstalled = $true
  $taskInstalledExe = Join-Path $taskInstallDirectory 'islune.exe'
  $taskUninstaller = Join-Path $taskInstallDirectory 'uninstall.exe'
  Assert-NoReparseAncestor $taskInstalledExe
  Assert-NoReparseAncestor $taskUninstaller
  if (!(Test-Path -LiteralPath $taskInstalledExe -PathType Leaf) -or !(Test-Path -LiteralPath $taskUninstaller -PathType Leaf)) { throw 'Private installation is missing its application or uninstaller' }
  $taskLibraries = @('islune_core.dll', 'sqlcipher.dll', 'libcrypto-3-x64.dll')
  foreach ($library in $taskLibraries) {
    if (!(Test-Path -LiteralPath (Join-Path $taskInstallDirectory $library) -PathType Leaf)) { throw "Private installation is missing $library" }
  }
  foreach ($resource in @('app/index.html', 'app/islune-host/fonts/harmonyos-sans.css')) {
    if (!(Test-Path -LiteralPath (Join-Path $taskInstallDirectory $resource) -PathType Leaf)) { throw "Installed frontend is missing $resource" }
  }
  if (Test-Path -LiteralPath (Join-Path $taskInstallDirectory 'licenses')) { throw 'Private installation included the legacy licenses directory' }
  foreach ($folder in @('user_data', 'attachments', 'plugins', 'sync', 'backups')) {
    if (!(Test-Path -LiteralPath (Join-Path $taskInstallDirectory "data/$folder") -PathType Container)) { throw "Missing initial data folder: $folder" }
    if (@(Get-ChildItem -LiteralPath (Join-Path $taskInstallDirectory "data/$folder") -Force).Count -ne 0) { throw "Expected an empty initial data folder: $folder" }
  }
  $taskReport.installedSha256 = (Get-FileHash -LiteralPath $taskInstalledExe -Algorithm SHA256).Hash.ToLowerInvariant()
  $taskNode = (Get-Command node -ErrorAction Stop).Source
  $taskVerification = & $taskNode (Join-Path $PSScriptRoot 'verify-binary.mjs') $taskRelease $taskInstalledExe
  if ($LASTEXITCODE -ne 0) { throw 'Installed binary differs outside the one official Tauri UNK-to-NSS marker' }
  $taskReport.binaryVerification = $taskVerification | ConvertFrom-Json
  if ($taskReport.binaryVerification.sourceSha256 -ne $taskReport.releaseSha256 -or $taskReport.binaryVerification.installedSha256 -ne $taskReport.installedSha256) { throw 'Executable changed while verifying the installation' }
  $taskRegistrations = @(Get-ProductRegistrations)
  if ($taskRegistrations.Count -eq 0) { throw 'NSIS did not create an uninstall registration' }
  foreach ($taskRegistration in $taskRegistrations) {
    if ($taskRegistration.Publisher -ne $taskConfig.bundle.publisher) { throw 'Installed publisher does not match the bundle publisher' }
    if ($taskRegistration.DisplayName -ne $taskProduct -or [IO.Path]::GetFullPath($taskRegistration.InstallLocation.Trim('"')) -ne $taskInstallDirectory -or $taskRegistration.UninstallString.Trim('"') -ne $taskUninstaller) { throw 'Uninstall registry entry is not confined to this test installation' }
  }
  $taskValidated = $true
  $taskReport.installStatus = 'passed'
  $taskReport.uninstallRegistrations = $taskRegistrations
  if (@(Get-IsluneProcesses).Count -gt 0) { $taskReport.launchSkippedReasons += 'An islune.exe process is running before launch' }
  if ($taskReport.launchSkippedReasons.Count -eq 0) {
    $env:ISLUNE_DATA_DIR = $null
    $env:ISLUNE_E2E_BINARY = $null
    $env:ISLUNE_RELEASE_EXE = $taskInstalledExe
    $env:ISLUNE_RELEASE_REPORT_DIR = $taskRunDirectory
    $env:ISLUNE_RELEASE_SENTINEL = $taskSentinel
    $taskNode = (Get-Command node -ErrorAction Stop).Source
    $taskCli = Join-Path $taskRoot 'node_modules/@wdio/cli/bin/wdio.js'
    $ErrorActionPreference = 'Continue'
    & $taskNode $taskCli run tests/e2e/release/wdio.conf.mjs 2>&1 | ForEach-Object { Write-Output $_.ToString() }
    $taskWdioExit = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    if ($taskWdioExit -ne 0) { throw "Read-only Release smoke failed with exit code $taskWdioExit" }
    $taskReport.launchStatus = 'passed'
  } else { $taskReport.launchStatus = 'skipped to protect existing state' }
} catch {
  $taskFailure = $_
  $taskReport.failure = $_.Exception.Message
} finally {
  foreach ($taskName in $taskEnvNames) { [Environment]::SetEnvironmentVariable($taskName, $taskPreviousEnv[$taskName], 'Process') }
  if ($taskInstalled -and $taskValidated) {
    try {
      # Do not uninstall while an app still uses this exact installation. The
      # installer must never prompt to kill an unrelated or leftover process.
      $taskOwnedApps = @(Get-IsluneProcesses | Where-Object { $_.ExecutablePath -eq (Join-Path $taskInstallDirectory 'islune.exe') })
      if ($taskOwnedApps.Count -gt 0) { throw 'Installed app is still running; leave the private installation for inspection' }
      Assert-NoReparseAncestor $taskUninstaller
      $taskUninstallProcess = Start-Process -FilePath $taskUninstaller -ArgumentList '/S' -WindowStyle Hidden -Wait -PassThru
      if ($taskUninstallProcess.ExitCode -ne 0) { throw "NSIS uninstall failed with exit code $($taskUninstallProcess.ExitCode)" }
      # NSIS may move its uninstaller to TEMP; wait for the owned installation to
      # disappear rather than deleting files or registry keys ourselves.
      $taskDeadline = [DateTime]::UtcNow.AddSeconds(30)
      do {
        $taskRemaining = @(Get-ProductRegistrations)
        if (!(Test-Path -LiteralPath $taskInstalledExe) -and $taskRemaining.Count -eq 0) { break }
        Start-Sleep -Milliseconds 200
      } while ([DateTime]::UtcNow -lt $taskDeadline)
      if ((Test-Path -LiteralPath $taskInstalledExe) -or $taskRemaining.Count -gt 0) { throw 'Uninstall left the application binary or uninstall registration' }
      foreach ($library in $taskLibraries) {
        if (Test-Path -LiteralPath (Join-Path $taskInstallDirectory $library)) { throw "Uninstall left $library" }
      }
      $taskReport.uninstallStatus = 'passed'
      $taskReport.installMemoryCleanup = @(Remove-TestInstallMemory)
      $taskReport.remainingInstallMemory = @(Get-ProductMemoryKeys)
      $taskReport.sentinelPreserved = (Test-Path -LiteralPath $taskSentinel -PathType Leaf) -and ([IO.File]::ReadAllText($taskSentinel) -eq $taskSentinelContent)
      if (!$taskReport.sentinelPreserved) { throw 'Silent uninstall did not preserve the exact appData sentinel' }
    } catch {
      $taskReport.uninstallFailure = $_.Exception.Message
      if (!$taskFailure) { $taskFailure = $_ }
    }
  }
  # The only manual deletion is the exact UUID sentinel created above. Keep all
  # app data, registry keys, reports and private test directory for inspection.
  if (Test-Path -LiteralPath $taskSentinel -PathType Leaf) {
    Assert-NoReparseAncestor $taskSentinel
    if ([IO.File]::ReadAllText($taskSentinel) -eq $taskSentinelContent) { Remove-Item -LiteralPath $taskSentinel }
  }
  $taskReport.passed = !$taskFailure -and $taskReport.installStatus -eq 'passed' -and $taskReport.uninstallStatus -eq 'passed' -and $taskReport.sentinelPreserved
  $taskReport.finishedAt = [DateTime]::UtcNow.ToString('o')
  $taskReport | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $taskReportPath -Encoding UTF8
  Write-Output "Installer evidence: $taskReportPath"
}
if ($taskFailure) { throw $taskFailure }
