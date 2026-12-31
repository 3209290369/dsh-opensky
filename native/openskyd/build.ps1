param(
  [string]$TargetDir = (Join-Path $env:TEMP 'openskyd-target')
)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$repo = Split-Path -Parent (Split-Path -Parent $root)
$sysroot = (rustc --print sysroot).Trim()
$lld = Join-Path $sysroot 'lib\rustlib\x86_64-pc-windows-gnu\bin\rust-lld.exe'
if (-not (Test-Path -LiteralPath $lld)) { throw "rust-lld not found: $lld" }
$env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER = $lld
cargo build --manifest-path (Join-Path $root 'Cargo.toml') --release --target-dir $TargetDir
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$built = Join-Path $TargetDir 'release\openskyd.exe'
if (-not (Test-Path -LiteralPath $built)) { $built = Join-Path $TargetDir 'x86_64-pc-windows-gnu\release\openskyd.exe' }
if (-not (Test-Path -LiteralPath $built)) { throw "built binary not found under $TargetDir" }
$binDir = Join-Path $repo 'scripts\bin'
New-Item -ItemType Directory -Force -Path $binDir | Out-Null
$dest = Join-Path $binDir 'openskyd.exe'
Copy-Item -LiteralPath $built -Destination $dest -Force
Write-Output "openskyd.exe -> $dest ($((Get-Item -LiteralPath $dest).Length) bytes)"