$ErrorActionPreference = 'Stop'
$taskRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$toolsRoot = Join-Path $taskRoot '.tools'
New-Item -ItemType Directory -Force -Path $toolsRoot | Out-Null
function Get-VerifiedAsset([string]$Uri,[string]$Destination) {
  Invoke-WebRequest -Uri $Uri -OutFile $Destination
  $expected = ((Invoke-RestMethod ($Uri + '.sha256')).Trim() -split '\s+')[0]
  if ((Get-FileHash -LiteralPath $Destination -Algorithm SHA256).Hash -ne $expected) { throw "Checksum mismatch: $Uri" }
}
$compilerArchive = Join-Path $toolsRoot 'extism-js.gz'
Get-VerifiedAsset 'https://github.com/extism/js-pdk/releases/download/v1.7.0/extism-js-x86_64-windows-v1.7.0.gz' $compilerArchive
$compressed = [IO.File]::OpenRead($compilerArchive)
try {
  $gzip = [IO.Compression.GzipStream]::new($compressed,[IO.Compression.CompressionMode]::Decompress)
  try { $output = [IO.File]::Create((Join-Path $toolsRoot 'extism-js.exe')); try { $gzip.CopyTo($output) } finally { $output.Dispose() } }
  finally { $gzip.Dispose() }
} finally { $compressed.Dispose() }
$binaryenArchive = Join-Path $toolsRoot 'binaryen.tar.gz'
Get-VerifiedAsset 'https://github.com/WebAssembly/binaryen/releases/download/version_133/binaryen-version_133-x86_64-windows.tar.gz' $binaryenArchive
tar -xzf $binaryenArchive -C $toolsRoot
if ($LASTEXITCODE -ne 0) { throw 'Binaryen extraction failed' }
& (Join-Path $toolsRoot 'extism-js.exe') --help
& (Join-Path $toolsRoot 'binaryen-version_133/bin/wasm-opt.exe') --version
