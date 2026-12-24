# dsh-opensky screen overlay: draws Opensky-style marks above other apps.
# Click-through, never activates, auto-closes. Launched by ui.js:
#   powershell -File overlay.ps1 -Payload <base64 json>
# Payload: { marks: [{action, x, y, w, h, text} | {action:'numbers', points:[{x,y}]}], durationMs, selftest? }
# Coordinates are absolute virtual-desktop pixels (already converted from the
# 0-1000 grid by the plugin), so marks on any monitor land on that monitor.
param([Parameter(Mandatory = $true)][string]$Payload)
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

$cs = @'
using System;
using System.Runtime.InteropServices;
public static class OV {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int idx);
  [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr h, int idx, int val);
  public static void ClickThrough(IntPtr h) {
    int ex = GetWindowLong(h, -20);
    SetWindowLong(h, -20, ex | 0x80000 | 0x20 | 0x80 | 0x08000000);
  }
}
'@
. (Join-Path $PSScriptRoot 'powershell-type-cache.ps1')
Add-CachedType -Source $cs -Name 'overlay'
[void][OV]::SetProcessDPIAware()

$data = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Payload)) | ConvertFrom-Json
$script:marks = @($data.marks)
$accent = [System.Drawing.Color]::FromArgb(23, 99, 230)
$white = [System.Drawing.Color]::White
$shadow = [System.Drawing.Color]::FromArgb(70, 0, 0, 0)

function New-RoundPath([single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  if ($w -le 0 -or $h -le 0) { return $p }
  $r = [Math]::Min($r, [Math]::Min($w, $h) / 2)
  $d = $r * 2
  $p.AddArc($x, $y, $d, $d, 180, 90)
  $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  return $p
}

function Draw-Marks($g, $marks, [single]$left, [single]$top, [single]$w, [single]$h) {
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  # Opensky sizes are CSS px; scale them up on high-DPI / 4K screens.
  $fs = [single]([Math]::Max(1.0, ([System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Width) / 1920.0))
  $boundRight = [single]($left + $w)
  $boundBottom = [single]($top + $h)
  $labelFont = New-Object System.Drawing.Font('Segoe UI', [single](15 * $fs), [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  $numFont = New-Object System.Drawing.Font('Segoe UI', [single](14 * $fs), [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  foreach ($m in $marks) {
    if ($m.action -eq 'numbers') {
      $size = [single](27 * $fs)
      foreach ($pt in @($m.points)) {
        $bx = [single]$pt.x - $size / 2; $by = [single]$pt.y - $size / 2
        $outer = New-RoundPath ($bx - 2) ($by - 2) ($size + 4) ($size + 4) (8 * $fs)
        $fill = New-RoundPath $bx $by $size $size (6 * $fs)
        $t = New-Object System.Drawing.SolidBrush $white
        $g.FillPath($t, $outer); $t.Dispose()
        $ab = New-Object System.Drawing.SolidBrush $accent
        $g.FillPath($ab, $fill); $ab.Dispose()
        $tb = New-Object System.Drawing.SolidBrush $white
        $sf = New-Object System.Drawing.StringFormat
        $sf.Alignment = [System.Drawing.StringAlignment]::Center
        $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
        $g.DrawString([string]$pt.n, $numFont, $tb, (New-Object System.Drawing.RectangleF($bx, $by, $size, $size)), $sf)
        $tb.Dispose()
        $sf.Dispose()
      }
      continue
    }
    if ($m.action -eq 'label') {
      $text = [string]$m.text
      if (-not $text) { continue }
      $fmt = New-Object System.Drawing.StringFormat
      $fmt.Trimming = [System.Drawing.StringTrimming]::EllipsisCharacter
      $maxW = [single](280 * $fs)
      $size = $g.MeasureString($text, $labelFont, [int]$maxW, $fmt)
      $padX = [single](13 * $fs); $padY = [single](7 * $fs)
      $pw = [single][Math]::Min($maxW, [Math]::Ceiling($size.Width) + 2 * $padX)
      $ph = [single]([Math]::Ceiling($size.Height) + 2 * $padY)
      $lx = [single]$m.x; $ly = [single]$m.y
      # Keep the pill inside the overlay (virtual desktop) bounds.
      if ($lx + $pw + 4 -gt $boundRight) { $lx = $boundRight - $pw - 4 }
      if ($ly + $ph + 4 -gt $boundBottom) { $ly = $boundBottom - $ph - 4 }
      if ($lx -lt $left + 4) { $lx = $left + 4 }
      if ($ly -lt $top + 4) { $ly = $top + 4 }
      $outer = New-RoundPath ($lx - 2) ($ly - 2) ($pw + 4) ($ph + 4) (12 * $fs)
      $fill = New-RoundPath $lx $ly $pw $ph (10 * $fs)
      $t = New-Object System.Drawing.SolidBrush $white
      $g.FillPath($t, $outer); $t.Dispose()
      $ab = New-Object System.Drawing.SolidBrush $accent
      $g.FillPath($ab, $fill); $ab.Dispose()
      $tb = New-Object System.Drawing.SolidBrush $white
      $rect = New-Object System.Drawing.RectangleF(($lx + $padX), ($ly + $padY), ($pw - 2 * $padX), ($ph - 2 * $padY))
      $g.DrawString($text, $labelFont, $tb, $rect, $fmt)
      $tb.Dispose()
      $fmt.Dispose()
      continue
    }
    $x = [single]$m.x; $y = [single]$m.y; $mw = [single]$m.w; $mh = [single]$m.h
    if ($m.action -eq 'box') {
      $edge = 4
      $grow = [single](10 * $fs)
      $leftEdge = [Math]::Max($left + $edge, $x - $grow); $topEdge = [Math]::Max($top + $edge, $y - $grow)
      $rightEdge = [Math]::Min($boundRight - $edge, $x + $mw + $grow); $bottomEdge = [Math]::Min($boundBottom - $edge, $y + $mh + $grow)
      $bw = $rightEdge - $leftEdge; $bh = $bottomEdge - $topEdge
      if ($bw -le 0 -or $bh -le 0) { continue }
      $r = 10 * $fs
      $penW = New-Object System.Drawing.Pen($white, [single](7 * $fs))
      $penW.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
      $g.DrawPath($penW, (New-RoundPath $leftEdge $topEdge $bw $bh $r)); $penW.Dispose()
      $penB = New-Object System.Drawing.Pen($accent, [single](3 * $fs))
      $penB.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
      $g.DrawPath($penB, (New-RoundPath $leftEdge $topEdge $bw $bh $r)); $penB.Dispose()
    }
    elseif ($m.action -eq 'line') {
      $x1 = $x; $y1 = $y; $x2 = $x + $mw; $y2 = $y + $mh
      $penW = New-Object System.Drawing.Pen($white, [single](7 * $fs))
      $penW.StartCap = [System.Drawing.Drawing2D.LineCap]::Round; $penW.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
      $g.DrawLine($penW, $x1, $y1, $x2, $y2); $penW.Dispose()
      $penB = New-Object System.Drawing.Pen($accent, [single](4 * $fs))
      $penB.StartCap = [System.Drawing.Drawing2D.LineCap]::Round; $penB.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
      $g.DrawLine($penB, $x1, $y1, $x2, $y2); $penB.Dispose()
    }
  }
  $labelFont.Dispose(); $numFont.Dispose()
}

$vs = [System.Windows.Forms.SystemInformation]::VirtualScreen

# Selftest: paint the marks onto a PNG instead of showing a window.
if ($data.selftest) {
  $scale = [single][Math]::Min(1440.0 / $vs.Width, 960.0 / $vs.Height)
  $bmp = New-Object System.Drawing.Bitmap(1440, 960, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.Clear([System.Drawing.Color]::FromArgb(32, 33, 36))
  $g.TranslateTransform(-$vs.Left, -$vs.Top)
  $g.ScaleTransform($scale, $scale)
  Draw-Marks $g @($script:marks) ([single]$vs.Left) ([single]$vs.Top) ([single]$vs.Width) ([single]$vs.Height)
  $g.Dispose()
  $bmp.Save([string]$data.selftest, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  exit 0
}

# Replace any previous overlay of ours.
$pidFile = Join-Path $env:TEMP 'dsh-opensky-overlay.pid'
if (Test-Path $pidFile) {
  try {
    $old = [int](Get-Content -LiteralPath $pidFile -ErrorAction SilentlyContinue)
    if ($old -gt 0 -and $old -ne $PID) {
      $oldProc = Get-CimInstance Win32_Process -Filter "ProcessId=$old" -ErrorAction SilentlyContinue
      if ($oldProc -and ([string]$oldProc.CommandLine -match 'overlay\.ps1')) {
        Stop-Process -Id $old -Force -ErrorAction SilentlyContinue
      }
    }
  } catch {}
}
Set-Content -Path $pidFile -Value $PID -ErrorAction SilentlyContinue

$duration = 7000
if ($data.durationMs) { $duration = [int]$data.durationMs }

$form = New-Object System.Windows.Forms.Form
$form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
$form.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual
$form.Bounds = $vs
$form.TopMost = $true
$form.ShowInTaskbar = $false
$form.BackColor = [System.Drawing.Color]::FromArgb(255, 0, 255)
$form.TransparencyKey = [System.Drawing.Color]::FromArgb(255, 0, 255)
$form.Add_HandleCreated({ try { [OV]::ClickThrough($form.Handle) } catch {} })
$form.Add_Paint({
  param($s, $e)
  $e.Graphics.TranslateTransform(-$vs.Left, -$vs.Top)
  Draw-Marks $e.Graphics $script:marks ([single]$vs.Left) ([single]$vs.Top) ([single]$vs.Width) ([single]$vs.Height)
})

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = [Math]::Max(200, $duration)
$timer.Add_Tick({
  $timer.Stop()
  try { $form.Close() } catch {}
})
$form.Add_Shown({ $timer.Start() })
$form.Add_FormClosed({
  try {
    $cur = Get-Content $pidFile -ErrorAction SilentlyContinue
    if ("$cur" -eq "$PID") { Remove-Item $pidFile -Force -ErrorAction SilentlyContinue }
  } catch {}
})
[System.Windows.Forms.Application]::Run($form)