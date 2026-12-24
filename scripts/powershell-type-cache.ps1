# Shared Add-Type cache for the short-lived PowerShell helpers.
# The Windows PowerShell 5.1 C# compiler costs several hundred ms per spawn;
# compile once into %LOCALAPPDATA%\dsh-opensky\host-cache\<name>-<hash>.dll and
# load that on later spawns. Any cache failure falls back to in-memory Add-Type.
# ASCII only: Windows PowerShell 5.1 reads BOM-less scripts as ANSI.
function Add-CachedType {
  param(
    [Parameter(Mandatory = $true)][string]$Source,
    [Parameter(Mandatory = $true)][string]$Name,
    [string[]]$ReferencedAssemblies = @(),
    [switch]$Unsafe
  )
  $loaded = $false
  try {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
      $hashInput = if ($Unsafe) { 'unsafe|' + $Source } else { $Source }
      $hash = ([BitConverter]::ToString($sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($hashInput)))).Replace('-', '').Substring(0, 16)
    } finally { $sha.Dispose() }
    $base = $env:LOCALAPPDATA
    if (-not $base) { $base = $env:TEMP }
    if (-not $base) { $base = [System.IO.Path]::GetTempPath() }
    $dir = Join-Path $base 'dsh-opensky\host-cache'
    $dll = Join-Path $dir "$Name-$hash.dll"
    if (Test-Path -LiteralPath $dll) {
      try { Add-Type -Path $dll; $loaded = $true } catch { try { Remove-Item -LiteralPath $dll -Force } catch {} }
    }
    if (-not $loaded) {
      if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
      $tmp = Join-Path $dir "$Name-$hash.$PID.tmp.dll"
      try {
        $built = $false
        if ($Unsafe) {
          # Windows PowerShell 5.1 Add-Type has no CompilerOptions switch, so
          # /unsafe builds go through CodeDom. #if UNSAFE selects the pointer
          # path; if CodeDom fails, plain Add-Type still compiles the #else
          # managed fallback below.
          try {
            Add-Type -AssemblyName Microsoft.CSharp
            $cp = New-Object System.CodeDom.Compiler.CompilerParameters
            $cp.GenerateInMemory = $false
            $cp.OutputAssembly = $tmp
            $cp.CompilerOptions = '/unsafe /define:UNSAFE'
            $refs = New-Object 'System.Collections.Generic.List[string]'
            foreach ($r in @('System.dll') + @($ReferencedAssemblies)) {
              $rn = [string]$r
              if (-not $rn) { continue }
              $path = $rn
              if (-not ($rn.EndsWith('.dll') -or $rn.EndsWith('.exe'))) {
                try {
                  $asm = [System.Reflection.Assembly]::LoadWithPartialName($rn)
                  if ($asm -and $asm.Location) { $path = $asm.Location }
                } catch {}
              }
              if (-not $refs.Contains($path)) { [void]$refs.Add($path) }
            }
            foreach ($p in $refs) { [void]$cp.ReferencedAssemblies.Add($p) }
            $provider = New-Object Microsoft.CSharp.CSharpCodeProvider
            $res = $provider.CompileAssemblyFromSource($cp, $Source)
            if (-not $res.Errors.HasErrors -and (Test-Path -LiteralPath $tmp)) { $built = $true }
            else { try { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue } catch {} }
          } catch { try { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue } catch {} }
        }
        if (-not $built) {
          if ($ReferencedAssemblies.Count -gt 0) {
            Add-Type -TypeDefinition $Source -ReferencedAssemblies $ReferencedAssemblies -OutputAssembly $tmp -OutputType Library
          } else {
            Add-Type -TypeDefinition $Source -OutputAssembly $tmp -OutputType Library
          }
        }
        try { [System.IO.File]::Move($tmp, $dll) } catch { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
        if (Test-Path -LiteralPath $dll) { Add-Type -Path $dll; $loaded = $true }
      } catch {
        try { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue } catch {}
      }
    }
    if ($loaded) {
      try {
        Get-ChildItem -LiteralPath $dir -Filter "$Name-*.dll" -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne "$Name-$hash.dll" } | ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue }
      } catch {}
    }
  } catch {}
  if (-not $loaded) {
    if ($ReferencedAssemblies.Count -gt 0) {
      Add-Type -TypeDefinition $Source -ReferencedAssemblies $ReferencedAssemblies
    } else {
      Add-Type -TypeDefinition $Source
    }
  }
}