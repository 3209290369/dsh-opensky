# Capture, OCR, and monitor helper functions.
function Get-NumberedItems([int]$maxItems, $cap = $null, [long]$hwnd = 0, [long[]]$extraHwnds = @(), [switch]$Prewarm, [int]$ScanCap = 0) {
  # Snapshot lists only use the first $maxItems entries, so start with a small
  # UIA cap (target + buffer) to avoid walking dozens of surplus native list
  # items. If the filtered result still falls short and the first scan hit its
  # cap, rescan once with the full historical cap so completeness is kept.
  $autoCap = ($ScanCap -le 0)
  $scanCapLimit = 64
  if ($ScanCap -le 0) { $ScanCap = [Math]::Min($scanCapLimit, [Math]::Max(12, $maxItems + 10)) }
  if ($ScanCap -gt $scanCapLimit) { $ScanCap = $scanCapLimit }
  $hitCap = $false
  # Bind the UIA scan to the same foreground window that produced the capture
  # rect; resolving the foreground again here could mix another window's items
  # into this screenshot if focus changes between measurement and scan.
  $extraList = @($extraHwnds)
  $multiOwner = ($extraList.Count -gt 0)
  $prefiltered = (-not $multiOwner -and [long]$hwnd -ne 0)
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bx = [int]$b.X; $by = [int]$b.Y; $bw = [int]$b.Width; $bh = [int]$b.Height
  if ($null -ne $cap) { $bx = [int]$cap.x; $by = [int]$cap.y; $bw = [int]$cap.w; $bh = [int]$cap.h }
  if ($autoCap -and -not $multiOwner) {
    $budgetMs = 100
    if ($Prewarm) { $budgetMs = 900 }
    return [OSK]::ScanNumberedItemsSingle([long]$hwnd, $maxItems, $bx, $by, $bw, $bh, $budgetMs, [bool]$Prewarm)
  }
  $raw = [System.Collections.ArrayList]::new()
  foreach ($h in @($hwnd) + $extraList) {
    $lh = [long]$h
    if ($lh -eq 0 -and $raw.Count -gt 0) { continue }
    $scan = if ($Prewarm) { Uia-Items 300 $ScanCap $lh -Prewarm -BudgetMs 900 } else { Uia-Items 300 $ScanCap $lh }
    $scanItems = @($scan)
    if ($scanItems.Count -ge $ScanCap) { $hitCap = $true }
    $filtered = [OSK]::FilterVisibleItems($scanItems, $bx, $by, $bw, $bh, $lh, [bool]$multiOwner)
    if ($filtered.Count -gt 0) { $raw.AddRange($filtered) }
  }
  # When extra windows are scanned, interleave their raw rows with the
  # foreground window's rows before applying the global maxItems cap so a
  # foreground app with many controls cannot starve controls visible on
  # another monitor.
  if ($multiOwner -and $raw.Count -gt 0) {
    $owners = New-Object System.Collections.ArrayList
    foreach ($h in @($hwnd) + @($extraHwnds)) {
      $oh = [long]$h
      if (-not $owners.Contains($oh)) { [void]$owners.Add($oh) }
    }
    $groups = @{}
    foreach ($ow in $owners) { $groups["$ow"] = New-Object System.Collections.ArrayList }
    foreach ($it in $raw) {
      $ow = $it.TargetWindowOr([long]$hwnd)
      $gk = "$ow"
      if ($groups.ContainsKey($gk)) { [void]$groups[$gk].Add($it) } else { [void]$groups[[string]([long]$hwnd)].Add($it) }
    }
    $inter = New-Object System.Collections.ArrayList
    $ix = 0
    while ($true) {
      $any = $false
      foreach ($ow in $owners) {
        $arr = $groups["$ow"]
        if ($ix -lt $arr.Count) { [void]$inter.Add($arr[$ix]); $any = $true }
      }
      if (-not $any) { break }
      $ix++
    }
    if ($inter.Count -gt 0) { $raw = $inter }
  }

  # Single-owner scans already dropped empty, oversized, out-of-bounds and
  # occluded controls in FilterVisibleItems; only multi-owner/interleaved rows
  # still need the same checks, which BuildNumberedItems applies in C# along
  # with de-duplication and output-field assembly.
  $out = [OSK]::BuildNumberedItems($raw, $maxItems, $bx, $by, $bw, $bh, [long]$hwnd, [bool]$prefiltered)
  if (-not $Prewarm -and $ScanCap -lt $scanCapLimit -and $out.Count -lt $maxItems -and $hitCap) {
    return (Get-NumberedItems $maxItems $cap $hwnd $extraHwnds -ScanCap $scanCapLimit)
  }
  return $out
}

# ---- Multi-monitor geometry ----
function Get-VirtualScreenRect {
  $v = [System.Windows.Forms.SystemInformation]::VirtualScreen
  return [pscustomobject]@{ left = [int]$v.X; top = [int]$v.Y; width = [int]$v.Width; height = [int]$v.Height }
}

function Get-MonitorList {
  return [OSK]::MonitorList()
}

# Resolve a monitor spec: auto/foreground (default) = monitor holding the
# foreground window; primary; all/virtual/desktop = whole virtual desktop;
# 1..N or \\.\DISPLAYn = one monitor. Explicit unknown values are rejected;
# only auto/foreground falls back to primary if the foreground monitor cannot
# be determined.
function Resolve-MonitorSpec($spec, $fg) {
  try {
    return [OSK]::ResolveMonitorSpec($spec, $fg)
  } catch [System.Management.Automation.MethodInvocationException] {
    $inner = $_.Exception.InnerException
    if ($null -ne $inner -and $inner.Message) { throw $inner.Message }
    throw
  }
}

# Decide the capture rectangle for the live snapshot. "full" keeps the whole
# selected monitor area; "window" tightens to the foreground window; "auto"
# crops to the foreground window only when it covers a meaningful part of that
# area but clearly is not a maximized/full-screen window.
function Get-CaptureRect($fg, [string]$mode, $area = $null) {
  return [OSK]::GetCaptureRect($fg, $mode, $area)
}

# Shared crop/monitor normalization for settleSample and snap so both always
# capture the same rectangle. Explicit monitor requests keep "auto" crop
# disabled (show the requested whole monitor instead of the foreground window).
function Resolve-CaptureRequest($req) {
  $cropMode = 'auto'
  if ($req.crop -eq 'full' -or $req.crop -eq $false) { $cropMode = 'full' }
  elseif ($req.crop -eq 'window') { $cropMode = 'window' }
  $mraw = ''
  $explicitMon = $false
  if ($null -ne $req.monitor) {
    $mraw = ([string]$req.monitor).Trim().ToLowerInvariant()
    if ($mraw -ne '' -and $mraw -ne 'auto' -and $mraw -ne 'foreground' -and $mraw -ne 'fg') { $explicitMon = $true }
  }
  if ($explicitMon -and $cropMode -eq 'auto') { $cropMode = 'full' }
  return [pscustomobject]@{ mode = $cropMode; explicitMon = $explicitMon; mraw = $mraw }
}

# Keep Set-of-Mark ids stable across observations: controls that still exist
# at the same place keep their old number; new controls take the lowest free
# id. The matching loop runs in C#; prevItems JSON objects are read through
# PSObject so the snapshot path does not allocate typed arrays in PowerShell.
function Assign-StableIds($items, $prev) {
  return [OSK]::AssignStableIds($items, $prev)
}

function Get-ItemsSignature($items) {
  return [OSK]::ItemSignature($items)
}

# ---- Windows built-in OCR (Windows.Media.Ocr, WinRT) ----
# Loaded lazily on the first OCR request so helper startup stays fast and a
# machine without the OCR feature never breaks the other actions.
$script:ocrTried = $false
$script:ocrReady = $false
$script:ocrEngine = $null
$script:ocrTaskGeneric = $null

function Initialize-Ocr {
  if ($script:ocrTried) { return $script:ocrReady }
  $script:ocrTried = $true
  try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
    $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
    $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType=WindowsRuntime]
    $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
    $null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]
    $null = [Windows.Globalization.Language, Windows.Foundation, ContentType=WindowsRuntime]
    $generic = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]
    if ($null -eq $generic) { return $false }
    $script:ocrTaskGeneric = $generic
    $e = $null
    try { $e = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() } catch {}
    if ($null -eq $e) {
      foreach ($tag in @('zh-Hans-CN', 'en-US')) {
        try {
          $e = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage((New-Object Windows.Globalization.Language($tag)))
          if ($null -ne $e) { break }
        } catch {}
      }
    }
    $script:ocrEngine = $e
    $script:ocrReady = ($null -ne $e)
  } catch {
    $script:ocrReady = $false
  }
  return $script:ocrReady
}

function Await-WinRt($op, $type) {
  $asTask = $script:ocrTaskGeneric.MakeGenericMethod($type)
  $netTask = $asTask.Invoke($null, @($op))
  [void]$netTask.Wait(-1)
  return $netTask.Result
}

function Ocr-Screen([int]$maxEdge, $rect = $null) {
  if (-not (Initialize-Ocr)) { throw 'Screen OCR is not available on this system.' }
  if ($maxEdge -lt 320) { $maxEdge = 320 }
  if ($maxEdge -gt 2000) { $maxEdge = 2000 }
  $pb = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bx = [int]$pb.X; $by = [int]$pb.Y; $bw = [int]$pb.Width; $bh = [int]$pb.Height
  if ($null -ne $rect) {
    try {
      if ($rect -is [array] -and @($rect).Count -ge 4) {
        $bx = [int]$rect[0]; $by = [int]$rect[1]; $bw = [int]$rect[2]; $bh = [int]$rect[3]
      } elseif ($null -ne $rect.left -and $null -ne $rect.top) {
        $bx = [int]$rect.left; $by = [int]$rect.top; $bw = [int]$rect.width; $bh = [int]$rect.height
      } elseif ($null -ne $rect.x -and $null -ne $rect.y) {
        $bx = [int]$rect.x; $by = [int]$rect.y; $bw = [int]$rect.width; $bh = [int]$rect.height
      }
    } catch {}
  }
  if ($bw -lt 1) { $bw = 1 }
  if ($bh -lt 1) { $bh = 1 }
  $scale = [Math]::Min(1.0, ($maxEdge / [double][Math]::Max($bw, $bh)))
  $nw = [Math]::Max(2, [int][Math]::Round($bw * $scale))
  $nh = [Math]::Max(2, [int][Math]::Round($bh * $scale))
  $file = Join-Path $env:TEMP ("dsh-opensky-ocr-$PID.png")
  [OSK]::SaveCapturePng($bx, $by, $bw, $bh, $nw, $nh, $file)

  $out = New-Object System.Collections.ArrayList
  $stream = $null
  try {
    $sf = Await-WinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync($file)) ([Windows.Storage.StorageFile])
    $stream = Await-WinRt ($sf.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $decoder = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $sb = Await-WinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $res = Await-WinRt ($script:ocrEngine.RecognizeAsync($sb)) ([Windows.Media.Ocr.OcrResult])
    $sx = $bw / [double]$nw
    $sy = $bh / [double]$nh
    foreach ($line in $res.Lines) {
      $minX = 1e9; $minY = 1e9; $maxX = -1.0; $maxY = -1.0
      $parts = New-Object System.Collections.ArrayList
      foreach ($word in $line.Words) {
        $r = $word.BoundingRect
        if ($r.X -lt $minX) { $minX = $r.X }
        if ($r.Y -lt $minY) { $minY = $r.Y }
        if (($r.X + $r.Width) -gt $maxX) { $maxX = $r.X + $r.Width }
        if (($r.Y + $r.Height) -gt $maxY) { $maxY = $r.Y + $r.Height }
        [void]$parts.Add([string]$word.Text)
      }
      if ($parts.Count -eq 0 -or $maxX -le $minX) { continue }
      $txt = ($parts -join ' ')
      if ($parts.Count -gt 1) {
        $allSingle = $true
        foreach ($p in $parts) {
          if ($p.Length -ne 1 -or $p -notmatch '^[\u4e00-\u9fff]$') { $allSingle = $false; break }
        }
        if ($allSingle) { $txt = ($parts -join '') }
      }
      $txt = $txt.Trim()
      if (-not $txt) { continue }
      if ($txt.Length -gt 80) { $txt = $txt.Substring(0, 80) }
      [void]$out.Add([pscustomobject]@{
        text = $txt
        x = [int][Math]::Round($bx + $minX * $sx)
        y = [int][Math]::Round($by + $minY * $sy)
        w = [int][Math]::Round(($maxX - $minX) * $sx)
        h = [int][Math]::Round(($maxY - $minY) * $sy)
      })
      if ($out.Count -ge 80) { break }
    }
  } finally {
    if ($null -ne $stream) { try { $stream.Dispose() } catch {} }
    try { Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue } catch {}
  }
  return [pscustomobject]@{
    lines = @($out)
    screen = [pscustomobject]@{ left = $bx; top = $by; width = $bw; height = $bh }
    scaled = [pscustomobject]@{ width = $nw; height = $nh }
  }
}

$script:defaultBrowserExe = $null
$script:defaultBrowserReadAt = [DateTime]::MinValue
$script:defaultBrowserTtlMs = 5000
$script:defaultBrowserRetryMs = 1000
