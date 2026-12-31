[CmdletBinding()]
param(
    [ValidateSet('Prepare', 'Start', 'Stop', 'Run', 'Native', 'Onboarding')]
    [string]$Action = 'Run',
    [switch]$KeepRunning,
    [ValidateRange(1, 65534)]
    [int]$Port = 9000
)

$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$toolsRoot = Join-Path $projectRoot '.tools'
$consolePort = $Port + 1
$instance = if ($Port -eq 9000) { 'minio' } else { "minio-$Port" }
$runtimeRoot = Join-Path $projectRoot ".test-runtime/$instance"
$sourceRoot = Join-Path $toolsRoot 'minio-source'
$serverPath = Join-Path $toolsRoot 'minio.exe'
$serverStatePath = Join-Path $runtimeRoot 'server.json'
$buildStatePath = Join-Path $toolsRoot 'minio-build.json'
$goVersion = 'go1.24.2'
$sourceCommit = '0d7408fc9969caf07de6a8c3a84f9fbb10a6739e'
$testEndpoint = "http://127.0.0.1:$Port"
# Desktop enrollment starts with an empty bucket. Never share it with another vault.
$native = $Action -in @('Native', 'Onboarding')
$testBucket = if ($native) { 'islune-native-' + [Guid]::NewGuid().ToString('N') } else { 'islune-test' }

# Public, disposable credentials. This server binds to loopback only.
$environmentValues = @{
    MINIO_ROOT_USER = 'islune-test-access'
    MINIO_ROOT_PASSWORD = 'islune-test-secret-only'
    ISLUNE_TEST_S3_ACCESS_KEY = 'islune-test-access'
    ISLUNE_TEST_S3_SECRET_KEY = 'islune-test-secret-only'
    ISLUNE_TEST_S3_ENDPOINT = $testEndpoint
    ISLUNE_TEST_S3_BUCKET = $testBucket
    GOTOOLCHAIN = 'local'
    GOMAXPROCS = '2'
    GOPATH = (Join-Path $toolsRoot 'go-path')
    GOCACHE = (Join-Path $toolsRoot 'go-cache')
    CGO_ENABLED = '0'
    PATH = ((Join-Path $env:USERPROFILE '.cargo/bin') + [IO.Path]::PathSeparator + $env:PATH)
}
$savedEnvironment = @{}

function Invoke-CheckedNative {
    param([string]$Program, [string[]]$Arguments)
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$Program exited with code $LASTEXITCODE."
    }
}

function Assert-LocalDirectory {
    param([string]$Directory)
    $fullDirectory = [IO.Path]::GetFullPath($Directory)
    $projectPrefix = $projectRoot.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    if (-not $fullDirectory.StartsWith($projectPrefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Test path is outside this repository: $fullDirectory"
    }
    if (Test-Path -LiteralPath $fullDirectory) {
        $item = Get-Item -LiteralPath $fullDirectory -Force
        if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Test directory must be an ordinary directory: $fullDirectory"
        }
    } else {
        New-Item -ItemType Directory -Path $fullDirectory | Out-Null
    }
}

function Prepare-TestTools {
    $goPath = Join-Path $toolsRoot 'go/bin/go.exe'
    if (-not (Test-Path -LiteralPath $goPath)) {
        $releases = Invoke-RestMethod 'https://go.dev/dl/?mode=json&include=all'
        $archive = ($releases | Where-Object version -EQ $goVersion).files |
            Where-Object filename -EQ "$goVersion.windows-amd64.zip"
        if (-not $archive -or $archive.sha256 -notmatch '^[a-f0-9]{64}$') {
            throw 'Official Go download metadata is missing or invalid.'
        }
        $archivePath = Join-Path $toolsRoot $archive.filename
        if (-not (Test-Path -LiteralPath $archivePath)) {
            Invoke-WebRequest ("https://go.dev/dl/" + $archive.filename) -OutFile $archivePath
        }
        if ((Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant() -ne $archive.sha256) {
            throw 'Official Go archive SHA-256 verification failed.'
        }
        Expand-Archive -LiteralPath $archivePath -DestinationPath $toolsRoot -Force
    }
    $installedGo = & $goPath version
    if ($LASTEXITCODE -ne 0 -or $installedGo -notmatch 'go1\.24\.2 windows/amd64') {
        throw 'This test requires the pinned portable Go 1.24.2 Windows AMD64 toolchain.'
    }
    $createdCheckout = $false
    if (-not (Test-Path -LiteralPath $sourceRoot)) {
        Invoke-CheckedNative git @('clone', '--filter=blob:none', '--no-checkout', 'https://github.com/minio/minio.git', $sourceRoot)
        $createdCheckout = $true
    }
    $origin = & git -C $sourceRoot remote get-url origin
    if ($LASTEXITCODE -ne 0 -or $origin -ne 'https://github.com/minio/minio.git') {
        throw 'The MinIO tool checkout must use its official repository.'
    }
    $headCommit = & git -C $sourceRoot rev-parse HEAD
    if ($LASTEXITCODE -ne 0 -or $headCommit -ne $sourceCommit) {
        $localChanges = & git -C $sourceRoot status --porcelain
        if ($localChanges -and -not $createdCheckout) { throw 'The MinIO tool checkout has local changes; it will not be reset.' }
        Invoke-CheckedNative git @('-C', $sourceRoot, 'fetch', '--depth', '1', 'origin', $sourceCommit)
        Invoke-CheckedNative git @('-C', $sourceRoot, 'checkout', '--detach', $sourceCommit)
    }
    if (& git -C $sourceRoot status --porcelain) {
        throw 'The pinned MinIO tool source has local changes; it will not be built.'
    }
    $buildState = if (Test-Path -LiteralPath $buildStatePath) { Get-Content -LiteralPath $buildStatePath -Raw | ConvertFrom-Json }
    $validBuild = $buildState -and (Test-Path -LiteralPath $serverPath) -and
        $buildState.sourceCommit -eq $sourceCommit -and $buildState.goVersion -eq $goVersion -and
        (Get-FileHash -LiteralPath $serverPath -Algorithm SHA256).Hash -eq $buildState.sha256
    if (-not $validBuild) {
        Invoke-CheckedNative $goPath @('-C', $sourceRoot, 'build', '-trimpath', '-p', '2', '-o', $serverPath, '.')
        @{
            sourceCommit = $sourceCommit
            goVersion = $goVersion
            sha256 = (Get-FileHash -LiteralPath $serverPath -Algorithm SHA256).Hash
        } | ConvertTo-Json | Set-Content -LiteralPath $buildStatePath -Encoding UTF8
    }
    $pythonPath = Join-Path $toolsRoot 'sync-python/Scripts/python.exe'
    if (-not (Test-Path -LiteralPath $pythonPath)) {
        Invoke-CheckedNative python @('-m', 'venv', (Join-Path $toolsRoot 'sync-python'))
    }
    $installedBoto3 = & $pythonPath -c 'import boto3; print(boto3.__version__)' 2>$null
    if ($LASTEXITCODE -ne 0 -or $installedBoto3 -ne '1.43.118') {
        Invoke-CheckedNative $pythonPath @('-m', 'pip', 'install', '--disable-pip-version-check', '--index-url', 'https://pypi.org/simple', 'boto3==1.43.118')
    }
}

function Get-OwnedServer {
    if (-not (Test-Path -LiteralPath $serverStatePath)) { return $null }
    $state = Get-Content -LiteralPath $serverStatePath -Raw | ConvertFrom-Json
    $serverProcess = Get-Process -Id $state.processId -ErrorAction SilentlyContinue
    if (-not $serverProcess) { return $null }
    if ($serverProcess.Path -ne $serverPath -or $serverProcess.StartTime.ToUniversalTime().Ticks -ne $state.startedAtTicks) {
        throw 'Saved MinIO process identity does not match. No process was stopped.'
    }
    return $serverProcess
}

function Stop-TestServer {
    $serverProcess = Get-OwnedServer
    if ($serverProcess) {
        Stop-Process -Id $serverProcess.Id
        $serverProcess.WaitForExit(10000) | Out-Null
        Write-Host 'Stopped the isolated MinIO process; disposable data is retained.'
    }
    if (Test-Path -LiteralPath $serverStatePath) { Remove-Item -LiteralPath $serverStatePath }
}

function Start-TestServer {
    $startedHere = $false
    try {
        $serverProcess = Get-OwnedServer
        if (-not $serverProcess) {
            $listeners = Get-NetTCPConnection -LocalPort $Port, $consolePort -State Listen -ErrorAction SilentlyContinue
            if ($listeners) { throw "Port $Port or $consolePort is in use. No existing process will be stopped." }
            $dataDirectory = Join-Path $runtimeRoot 'data'
            Assert-LocalDirectory $dataDirectory
            $serverProcess = Start-Process -FilePath $serverPath -WindowStyle Hidden -PassThru -WorkingDirectory $projectRoot `
                -ArgumentList @('server', ('"' + $dataDirectory + '"'), '--address', "127.0.0.1:$Port", '--console-address', "127.0.0.1:$consolePort") `
                -RedirectStandardOutput (Join-Path $runtimeRoot 'stdout.log') -RedirectStandardError (Join-Path $runtimeRoot 'stderr.log')
            @{
                processId = $serverProcess.Id
                startedAtTicks = $serverProcess.StartTime.ToUniversalTime().Ticks
            } | ConvertTo-Json | Set-Content -LiteralPath $serverStatePath -Encoding UTF8
            $startedHere = $true
            $ready = $false
            for ($attempt = 0; $attempt -lt 60; $attempt++) {
                if ($serverProcess.HasExited) { throw "MinIO exited; inspect .test-runtime/$instance/stderr.log." }
                try {
                    $response = Invoke-WebRequest "$testEndpoint/minio/health/ready" -UseBasicParsing -TimeoutSec 1
                    if ($response.StatusCode -eq 200) { $ready = $true; break }
                } catch { }
                Start-Sleep -Milliseconds 500
            }
            if (-not $ready) { throw 'The isolated MinIO server did not become ready.' }
        }
        Invoke-CheckedNative (Join-Path $toolsRoot 'sync-python/Scripts/python.exe') @((Join-Path $projectRoot 'tests/e2e/minio/create_bucket.py'))
        Write-Host "MinIO is ready at $testEndpoint, bucket $testBucket, process $($serverProcess.Id)."
        Write-Host "Stop with: .\scripts\test-sync.ps1 -Port $Port -Action Stop"
    } catch {
        if ($startedHere) { Stop-TestServer }
        throw
    }
}

try {
    foreach ($name in $environmentValues.Keys) {
        $savedEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
        [Environment]::SetEnvironmentVariable($name, $environmentValues[$name], 'Process')
    }
    Assert-LocalDirectory $toolsRoot
    Assert-LocalDirectory (Join-Path $projectRoot '.test-runtime')
    Assert-LocalDirectory $runtimeRoot
    if ($Action -eq 'Stop') { Stop-TestServer; return }
    Prepare-TestTools
    if ($Action -eq 'Prepare') { Write-Host 'Pinned MinIO and Python test tools are ready.'; return }
    Start-TestServer
    if ($Action -eq 'Start') { return }
    try {
        Push-Location $projectRoot
        try {
            if ($native) {
                $spec = if ($Action -eq 'Onboarding') { 'onboarding-source' } else { 'sync-core' }
                Invoke-CheckedNative pnpm @('test:desktop:windows', '-Spec', "tests/e2e/native/$spec.e2e.mjs")
            } else {
                Invoke-CheckedNative node @('scripts/rust.mjs', 'test', '-p', 'islune', 'minio_', '--locked', '--', '--ignored', '--nocapture')
            }
        } finally { Pop-Location }
    } finally {
        if (-not $KeepRunning) { Stop-TestServer }
    }
} finally {
    foreach ($name in $savedEnvironment.Keys) {
        [Environment]::SetEnvironmentVariable($name, $savedEnvironment[$name], 'Process')
    }
}
