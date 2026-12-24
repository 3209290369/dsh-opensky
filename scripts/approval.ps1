# dsh-opensky approval panel: Opensky-style local confirmation dialog.
#   powershell -File approval.ps1 -Payload <base64 json>
# Payload: { title, summary, details: string[], note, timeoutMs, selftest? }
# Exit codes: 0 = Allow once, 1 = Cancel, 2 = timed out, 3 = error.
# Cancel is the default button and Esc cancels, so a stray Enter never approves.
# NOTE: keep this file UTF-8 with BOM (Windows PowerShell 5.1 reads BOM-less scripts as ANSI).
param([Parameter(Mandatory = $true)][string]$Payload)
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

$cs = @'
using System;
using System.Runtime.InteropServices;
public static class AP {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
'@
. (Join-Path $PSScriptRoot 'powershell-type-cache.ps1')
Add-CachedType -Source $cs -Name 'approval'
[void][AP]::SetProcessDPIAware()

$data = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Payload)) | ConvertFrom-Json
$title = [string]$data.title
if (-not $title) { $title = '允许这次桌面操作吗？' }
$summary = [string]$data.summary
$details = @($data.details | Where-Object { $_ })
$note = [string]$data.note
$timeoutMs = 24000
if ($data.timeoutMs) { $timeoutMs = [int]$data.timeoutMs }
$accent = [System.Drawing.Color]::FromArgb(23, 99, 230)
$ink = [System.Drawing.Color]::FromArgb(24, 24, 27)
$muted = [System.Drawing.Color]::FromArgb(110, 110, 118)
$panelBg = [System.Drawing.Color]::FromArgb(244, 245, 247)
$w = 520; $h = 340
$mx = 24; $cw = $w - 2 * $mx

# Selftest: render the panel to a PNG (no window shown).
if ($data.selftest) {
  $bmp = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.Clear([System.Drawing.Color]::White)
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $fTitle = New-Object System.Drawing.Font('Microsoft YaHei UI', 15, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  $fBody = New-Object System.Drawing.Font('Microsoft YaHei UI', 14, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
  $fSmall = New-Object System.Drawing.Font('Microsoft YaHei UI', 12, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
  $fBtn = New-Object System.Drawing.Font('Microsoft YaHei UI', 13, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
  $dark = New-Object System.Drawing.SolidBrush($ink)
  $grey = New-Object System.Drawing.SolidBrush($muted)
  $fmt = New-Object System.Drawing.StringFormat
  $fmt.Trimming = [System.Drawing.StringTrimming]::EllipsisCharacter

  $y = 18
  $g.DrawString($title, $fTitle, $dark, [single]$mx, [single]$y, $fmt)
  $y += 40

  $sumSize = $g.MeasureString($summary, $fBody, [int]$cw, $fmt)
  $sumH = [single][Math]::Min(48, [Math]::Ceiling($sumSize.Height) + 2)
  $g.DrawString($summary, $fBody, $dark, (New-Object System.Drawing.RectangleF($mx, $y, $cw, $sumH)), $fmt)
  $y += $sumH + 10

  # Details box (light grey rounded panel), sized to fit but capped at 130px.
  $lineH = 21
  $detH = [single]([Math]::Min(130, [Math]::Max($lineH + 12, $details.Count * $lineH + 12)))
  $bgBrush = New-Object System.Drawing.SolidBrush($panelBg)
  $g.FillRectangle($bgBrush, $mx, $y, $cw, $detH)
  $bgBrush.Dispose()
  $dy = $y + 6
  foreach ($d in $details) {
    if ($dy + $lineH -gt $y + $detH + 2) { break }
    $g.DrawString([string]$d, $fBody, $dark, (New-Object System.Drawing.RectangleF(($mx + 10), $dy, ($cw - 20), $lineH)), $fmt)
    $dy += $lineH
  }
  $y += $detH + 10

  $noteSize = $g.MeasureString($note, $fSmall, [int]$cw, $fmt)
  $noteH = [single][Math]::Min(34, [Math]::Ceiling($noteSize.Height) + 2)
  $g.DrawString($note, $fSmall, $grey, (New-Object System.Drawing.RectangleF($mx, $y, $cw, $noteH)), $fmt)

  # Buttons + countdown pinned to the bottom.
  $by = $h - 48
  $g.DrawString('24 秒后自动取消', $fSmall, $grey, [single]$mx, [single]($by + 10))
  $cancelX = $w - $mx - 116
  $allowX = $cancelX - 10 - 164
  $bAllow = New-Object System.Drawing.SolidBrush($accent)
  $g.FillRectangle($bAllow, $allowX, $by, 164, 34)
  $bAllow.Dispose()
  $whiteB = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
  $g.DrawString('允许一次 (Allow once)', $fBtn, $whiteB, [single]($allowX + 16), [single]($by + 8))
  $whiteB.Dispose()
  $border = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(200, 200, 205), 1)
  $g.FillRectangle([System.Drawing.Brushes]::White, $cancelX, $by, 116, 34)
  $g.DrawRectangle($border, $cancelX, $by, 116, 34)
  $g.DrawString('取消 (Cancel)', $fBtn, $dark, [single]($cancelX + 18), [single]($by + 8))
  $border.Dispose()
  $g.Dispose()
  $bmp.Save([string]$data.selftest, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  exit 0
}

$script:decision = 1
$started = [DateTime]::UtcNow

$form = New-Object System.Windows.Forms.Form
$form.Text = 'dsh-opensky'
$form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedDialog
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.ShowInTaskbar = $false
$form.TopMost = $true
$form.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual
$form.ClientSize = New-Object System.Drawing.Size($w, $h)
$form.BackColor = [System.Drawing.Color]::White
$form.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 9.5)

$cur = [System.Windows.Forms.Cursor]::Position
$area = [System.Windows.Forms.Screen]::FromPoint($cur).WorkingArea
$px = [Math]::Min([Math]::Max($area.X + 12, $cur.X - 260), $area.X + $area.Width - $w - 12)
$py = [Math]::Min([Math]::Max($area.Y + 12, $cur.Y + 24), $area.Y + $area.Height - $h - 12)
$form.Location = New-Object System.Drawing.Point($px, $py)

$lblTitle = New-Object System.Windows.Forms.Label
$lblTitle.Text = $title
$lblTitle.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 14, [System.Drawing.FontStyle]::Bold)
$lblTitle.ForeColor = $ink
$lblTitle.AutoSize = $false
$lblTitle.Location = New-Object System.Drawing.Point($mx, 16)
$lblTitle.Size = New-Object System.Drawing.Size($cw, 34)
$form.Controls.Add($lblTitle)

$lblSummary = New-Object System.Windows.Forms.Label
$lblSummary.Text = $summary
$lblSummary.ForeColor = $ink
$lblSummary.AutoEllipsis = $true
$lblSummary.Location = New-Object System.Drawing.Point($mx, 56)
$lblSummary.Size = New-Object System.Drawing.Size($cw, 46)
$form.Controls.Add($lblSummary)

$txtDetails = New-Object System.Windows.Forms.TextBox
$txtDetails.Multiline = $true
$txtDetails.ReadOnly = $true
$txtDetails.BorderStyle = [System.Windows.Forms.BorderStyle]::None
$txtDetails.BackColor = $panelBg
$txtDetails.ForeColor = $ink
$txtDetails.ScrollBars = [System.Windows.Forms.ScrollBars]::Vertical
$txtDetails.Text = ($details -join "`r`n")
$txtDetails.Location = New-Object System.Drawing.Point($mx, 108)
$txtDetails.Size = New-Object System.Drawing.Size($cw, 122)
$form.Controls.Add($txtDetails)

$lblNote = New-Object System.Windows.Forms.Label
$lblNote.Text = $note
$lblNote.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 8)
$lblNote.ForeColor = $muted
$lblNote.AutoEllipsis = $true
$lblNote.Location = New-Object System.Drawing.Point($mx, 238)
$lblNote.Size = New-Object System.Drawing.Size($cw, 34)
$form.Controls.Add($lblNote)

$lblCount = New-Object System.Windows.Forms.Label
$lblCount.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.5)
$lblCount.ForeColor = $muted
$lblCount.Location = New-Object System.Drawing.Point($mx, 298)
$lblCount.Size = New-Object System.Drawing.Size(220, 22)
$form.Controls.Add($lblCount)

$cancelX = $w - $mx - 116
$allowX = $cancelX - 10 - 164

$btnCancel = New-Object System.Windows.Forms.Button
$btnCancel.Text = '取消 (Cancel)'
$btnCancel.Location = New-Object System.Drawing.Point($cancelX, ($h - 48))
$btnCancel.Size = New-Object System.Drawing.Size(116, 34)
$btnCancel.Add_Click({ $script:decision = 1; $form.Close() })
$form.Controls.Add($btnCancel)

$btnAllow = New-Object System.Windows.Forms.Button
$btnAllow.Text = '允许一次 (Allow once)'
$btnAllow.Location = New-Object System.Drawing.Point($allowX, ($h - 48))
$btnAllow.Size = New-Object System.Drawing.Size(164, 34)
$btnAllow.BackColor = $accent
$btnAllow.ForeColor = [System.Drawing.Color]::White
$btnAllow.FlatStyle = [System.Windows.Forms.FlatStyle]::Flat
$btnAllow.FlatAppearance.BorderSize = 0
$btnAllow.Add_Click({ $script:decision = 0; $form.Close() })
$form.Controls.Add($btnAllow)

# Enter activates Cancel, Esc cancels: Allow once needs a deliberate click.
$form.AcceptButton = $btnCancel
$form.CancelButton = $btnCancel

$script:shownSeconds = -1
function Update-Countdown {
  $leftMs = $timeoutMs - ([DateTime]::UtcNow - $started).TotalMilliseconds
  if ($leftMs -le 0) {
    $script:decision = 2
    try { $form.Close() } catch {}
    return
  }
  $sec = [Math]::Ceiling($leftMs / 1000)
  if ($sec -ne $script:shownSeconds) {
    $script:shownSeconds = $sec
    $lblCount.Text = ("{0} 秒后自动取消" -f $sec)
  }
}
Update-Countdown
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 250
$timer.Add_Tick({ Update-Countdown })
$form.Add_Shown({ $timer.Start(); $form.Activate() })
$form.Add_FormClosed({ $timer.Stop() })

[System.Windows.Forms.Application]::Run($form)
exit $script:decision