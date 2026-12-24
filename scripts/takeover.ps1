# dsh-opensky independent takeover / HUD helper.
# Runs in its own PowerShell + WinForms process so Esc / Ctrl+Alt+Shift+F12
# still stop the agent even when win-host.ps1 is stuck inside an RPC.
#
#   powershell -File takeover.ps1 -Payload <base64 json>
#
# Payload:
#   dataDir, stateFile, stopFile, closeFile, resolutionFile, parentPid, escStops
#   selftest: { hud: "hud.png", panel: "panel.png" }   (render only, no window)
#   hookTest: { stopFile, resolutionFile, resultFile, readyFile, closeFile, allowInjected, escStops, durationMs }
#              installs only the keyboard hook and writes observed hook state (for automated tests)
#
# Files are small JSON documents shared with takeover.js:
#   stateFile      plugin -> helper  { active, phase, round, thought, action, startedAt, elapsedMs, message }
#   stopFile       helper -> plugin  { reason, source, takeover, at }        written instantly by hotkey / buttons
#   resolutionFile helper -> plugin  { action: "message"|"resume", text?, source, at }
#   closeFile      plugin -> helper  exists => exit
param([Parameter(Mandatory = $true)][string]$Payload)
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

$cs = @'
using System;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;

public static class TK {
  [StructLayout(LayoutKind.Sequential)]
  public struct KBDLLHOOKSTRUCT { public uint vkCode, scanCode, flags, time; public IntPtr dwExtraInfo; }

  public delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);

  [DllImport("user32.dll", SetLastError = true)]
  static extern IntPtr SetWindowsHookEx(int idHook, HookProc lpfn, IntPtr hMod, uint dwThreadId);
  [DllImport("user32.dll", SetLastError = true)]
  static extern bool UnhookWindowsHookEx(IntPtr hhk);
  [DllImport("user32.dll")]
  static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  static extern IntPtr GetModuleHandle(string lpModuleName);
  [DllImport("user32.dll")]
  static extern short GetAsyncKeyState(int vKey);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int idx);
  [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr h, int idx, int val);
  [DllImport("user32.dll")] static extern bool SetWindowDisplayAffinity(IntPtr hwnd, uint affinity);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

  static IntPtr hook = IntPtr.Zero;
  static HookProc proc;
  static long lastStopTick = 0;
  static long lastToggleTick = 0;

  public static volatile bool StopRequested = false;
  public static volatile bool TakeoverRequested = false;
  public static volatile bool ResumeRequested = false;
  public static string StopReason = "";
  public static string StopSource = "";
  public static string StopFile = "";
  public static string ResolutionFile = "";
  public static bool EscEnabled = true;
  public static bool AllowInjected = false;

  public static void Init() { try { SetProcessDPIAware(); } catch {} }

  public static void MakeHud(IntPtr h) {
    try {
      int ex = GetWindowLong(h, -20);
      // tool window (hide from Alt-Tab) + no activate (clicking HUD never steals focus)
      SetWindowLong(h, -20, ex | 0x80 | 0x08000000);
    } catch {}
  }

  public static void MakeClickThrough(IntPtr h) {
    try {
      int ex = GetWindowLong(h, -20);
      SetWindowLong(h, -20, ex | 0x20 | 0x80000 | 0x80 | 0x08000000);
    } catch {}
  }

  public static void ExcludeFromCapture(IntPtr h) {
    try {
      // WDA_EXCLUDEFROMCAPTURE (Win10 2004+); fallback WDA_MONITOR on older builds.
      if (!SetWindowDisplayAffinity(h, 0x11)) SetWindowDisplayAffinity(h, 0x1);
    } catch {}
  }

  static string Esc(string s) {
    if (s == null) return "";
    return s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", " ").Replace("\n", " ");
  }

  static void WriteStop(string reason, string source, bool takeover) {
    StopReason = reason;
    StopSource = source;
    TakeoverRequested = takeover;
    StopRequested = true;
    try {
      long at = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds;
      string json = "{\"reason\":\"" + Esc(reason) + "\",\"source\":\"" + Esc(source) +
        "\",\"takeover\":" + (takeover ? "true" : "false") + ",\"at\":" + at + "}";
      File.WriteAllText(StopFile, json, new UTF8Encoding(false));
    } catch {}
  }

  static IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam) {
    try {
      if (nCode >= 0) {
        int msg = wParam.ToInt32();
        if (msg == 0x100 || msg == 0x104) { // WM_KEYDOWN / WM_SYSKEYDOWN
          KBDLLHOOKSTRUCT k = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
          bool injected = (k.flags & 0x10) != 0 || (k.flags & 0x02) != 0;
          if (!injected || AllowInjected) {
            long now = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds;
            bool ctrl = (GetAsyncKeyState(0x11) & 0x8000) != 0;
            bool alt = (GetAsyncKeyState(0x12) & 0x8000) != 0;
            bool shift = (GetAsyncKeyState(0x10) & 0x8000) != 0;
            if (k.vkCode == 0x7B && ctrl && alt && shift) { // F12 emergency hotkey
              if (now - lastToggleTick > 650) {
                lastToggleTick = now;
                if (!StopRequested) WriteStop("Stopped \u00b7 Emergency stop (Ctrl+Alt+Shift+F12)", "hotkey", true);
                else ResumeRequested = true; // press hotkey again => explicit resume / close mask
              }
            } else if (k.vkCode == 0x1B && EscEnabled) { // Esc
              if (!StopRequested && now - lastStopTick > 400) {
                lastStopTick = now;
                WriteStop("Paused \u00b7 You took control (Esc)", "esc", true);
              }
            }
          }
        }
      }
    } catch {}
    return CallNextHookEx(hook, nCode, wParam, lParam);
  }

  public static bool InstallHook(string stopFile, string resolutionFile, bool escEnabled, bool allowInjected) {
    StopFile = stopFile;
    ResolutionFile = resolutionFile;
    EscEnabled = escEnabled;
    AllowInjected = allowInjected;
    try {
      proc = new HookProc(HookCallback);
      IntPtr mod = GetModuleHandle(null);
      hook = SetWindowsHookEx(13, proc, mod, 0);
      return hook != IntPtr.Zero;
    } catch { return false; }
  }

  public static void UninstallHook() {
    try { if (hook != IntPtr.Zero) UnhookWindowsHookEx(hook); } catch {}
    hook = IntPtr.Zero;
    proc = null;
  }
}
'@
. (Join-Path $PSScriptRoot 'powershell-type-cache.ps1')
Add-CachedType -Source $cs -Name 'takeover'
[TK]::Init()

$data = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Payload)) | ConvertFrom-Json
$stateFile = [string]$data.stateFile
$stopFile = [string]$data.stopFile
$closeFile = [string]$data.closeFile
$resolutionFile = [string]$data.resolutionFile
$pidFile = [string]$data.pidFile
$readyFile = [string]$data.readyFile
if ($stateFile) {
  if (-not $pidFile) { $pidFile = Join-Path ([System.IO.Path]::GetDirectoryName($stateFile)) 'hud.pid' }
  if (-not $readyFile) { $readyFile = Join-Path ([System.IO.Path]::GetDirectoryName($stateFile)) 'hud.ready' }
}
$parentPid = 0
if ($data.parentPid) { $parentPid = [int]$data.parentPid }
$escStops = $true
if ($null -ne $data.escStops) { $escStops = [bool]$data.escStops }

# Automated hook self-test: install only the low-level keyboard hook, pump
# messages, and report which hotkey flags were raised. Production helpers keep
# AllowInjected=false, so synthetic input can never trigger stop/takeover.
if ($data.hookTest) {
  $htStop = [string]$data.stopFile
  $htResolution = [string]$data.resolutionFile
  $htResult = [string]$data.resultFile
  $htReady = [string]$data.readyFile
  $htClose = [string]$data.closeFile
  $htAllow = $false
  if ($null -ne $data.allowInjected) { $htAllow = [bool]$data.allowInjected }
  $htEsc = $true
  if ($null -ne $data.escStops) { $htEsc = [bool]$data.escStops }
  $htMaxMs = 8000
  if ($data.durationMs) { $htMaxMs = [Math]::Max(800, [int]$data.durationMs) }
  $htHook = $false
  try { $htHook = [bool][TK]::InstallHook($htStop, $htResolution, $htEsc, $htAllow) } catch {}
  $htForm = New-Object System.Windows.Forms.Form
  $htForm.ShowInTaskbar = $false
  $htForm.FormBorderStyle = 'None'
  $htForm.StartPosition = 'Manual'
  $htForm.Location = New-Object System.Drawing.Point(-30000, -30000)
  $htForm.Size = New-Object System.Drawing.Size(1, 1)
  $htForm.Opacity = 0.01
  $htStart = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $htTimer = New-Object System.Windows.Forms.Timer
  $htTimer.Interval = 100
  $htTimer.Add_Tick({
    $elapsed = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $htStart
    $closed = $false
    try { if ($htClose -and (Test-Path -LiteralPath $htClose)) { $closed = $true } } catch {}
    if ($closed -or $elapsed -ge $htMaxMs) {
      $htTimer.Stop()
      try { [TK]::UninstallHook() } catch {}
      try {
        $resObj = [ordered]@{
          pid = $PID
          hook = $htHook
          allowInjected = $htAllow
          closed = $closed
          elapsedMs = $elapsed
          stopRequested = [bool][TK]::StopRequested
          takeover = [bool][TK]::TakeoverRequested
          resumeRequested = [bool][TK]::ResumeRequested
          source = [string][TK]::StopSource
          reason = [string][TK]::StopReason
        }
        [System.IO.File]::WriteAllText($htResult, ($resObj | ConvertTo-Json -Compress), (New-Object System.Text.UTF8Encoding($false)))
      } catch {}
      try { $htForm.Close() } catch {}
    }
  })
  $htForm.Add_Shown({
    # Signal readiness only once the WinForms message pump is running: a
    # low-level keyboard hook is dispatched through the installing thread's
    # queue, so writing ready earlier lets a test inject keys before the hook
    # can observe the modifier state.
    $htTimer.Start()
    try {
      $readyObj = [ordered]@{
        pid = $PID
        hook = $htHook
        allowInjected = $htAllow
        at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
      }
      [System.IO.File]::WriteAllText($htReady, ($readyObj | ConvertTo-Json -Compress), (New-Object System.Text.UTF8Encoding($false)))
    } catch {}
  })
  [System.Windows.Forms.Application]::Run($htForm)
  exit 0
}

$accent = [System.Drawing.Color]::FromArgb(23, 99, 230)
$bgDark = [System.Drawing.Color]::FromArgb(22, 25, 33)
$bgLine = [System.Drawing.Color]::FromArgb(55, 61, 76)
$white = [System.Drawing.Color]::White
$muted = [System.Drawing.Color]::FromArgb(168, 176, 194)
$green = [System.Drawing.Color]::FromArgb(46, 204, 113)
$amber = [System.Drawing.Color]::FromArgb(245, 166, 35)
$red = [System.Drawing.Color]::FromArgb(255, 92, 92)
$blue = [System.Drawing.Color]::FromArgb(79, 140, 255)

$hudW = 448
$hudH = 154
$pauseW = 72
$takeW = 84
$panelW = 580
$panelH = 372

# Reuse GDI+ drawing objects across HUD paints (the timer repaints whenever
# the visible state or elapsed second changes). Single UI thread, process-lifetime.
$hudFontTitle = New-Object System.Drawing.Font('Microsoft YaHei UI', [single]13.5, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$hudFontSmall = New-Object System.Drawing.Font('Microsoft YaHei UI', [single]11.5, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
$hudFontBody = New-Object System.Drawing.Font('Microsoft YaHei UI', [single]13.0, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
$hudFontTag = New-Object System.Drawing.Font('Microsoft YaHei UI', [single]11.0, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$btnFont = New-Object System.Drawing.Font('Microsoft YaHei UI', [single]12.5, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$hudBrushBg = New-Object System.Drawing.SolidBrush($bgDark)
$hudBrushWhite = New-Object System.Drawing.SolidBrush($white)
$hudBrushMuted = New-Object System.Drawing.SolidBrush($muted)
$hudBrushAccent = New-Object System.Drawing.SolidBrush($accent)
$hudBrushBlue = New-Object System.Drawing.SolidBrush($blue)
$hudBrushGreen = New-Object System.Drawing.SolidBrush($green)
$hudBrushAmber = New-Object System.Drawing.SolidBrush($amber)
$hudBrushRed = New-Object System.Drawing.SolidBrush($red)
$hudPenLine = New-Object System.Drawing.Pen($bgLine, 1)
$hudFmtLeft = New-Object System.Drawing.StringFormat
$hudFmtLeft.Trimming = [System.Drawing.StringTrimming]::EllipsisCharacter
$hudFmtRight = New-Object System.Drawing.StringFormat
$hudFmtRight.Alignment = [System.Drawing.StringAlignment]::Far
$hudFmtRight.Trimming = [System.Drawing.StringTrimming]::EllipsisCharacter
$btnFmt = New-Object System.Drawing.StringFormat
$btnFmt.Alignment = [System.Drawing.StringAlignment]::Center
$btnFmt.LineAlignment = [System.Drawing.StringAlignment]::Center

# WinForms paints the HUD at a high rate while state/streaming updates arrive.
# Without double buffering, every Invalidate erases the background first and
# then redraws, which shows up as visible flicker on the top-right layered
# window. Control.SetStyle/DoubleBuffered are protected, so call them via
# reflection once before the handle is created.
function Enable-DoubleBuffered($control) {
  try {
    $bf = [System.Reflection.BindingFlags]'Instance,NonPublic'
    $flags = [System.Windows.Forms.ControlStyles]::OptimizedDoubleBuffer -bor
             [System.Windows.Forms.ControlStyles]::AllPaintingInWmPaint
    $setStyle = [System.Windows.Forms.Control].GetMethod('SetStyle', $bf)
    if ($setStyle) { $setStyle.Invoke($control, @($flags, $true)) | Out-Null }
    $prop = [System.Windows.Forms.Control].GetProperty('DoubleBuffered', $bf)
    if ($prop) { $prop.SetValue($control, $true, $null) }
    $updateStyles = [System.Windows.Forms.Control].GetMethod('UpdateStyles', $bf)
    if ($updateStyles) { $updateStyles.Invoke($control, @()) | Out-Null }
  } catch {}
}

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

function Get-StateString($obj, [string]$name, [string]$fallback = '') {
  if ($null -eq $obj) { return $fallback }
  $p = $obj.PSObject.Properties[$name]
  if ($null -eq $p -or $null -eq $p.Value) { return $fallback }
  return [string]$p.Value
}

function Get-StateNumber($obj, [string]$name, [double]$fallback = 0) {
  if ($null -eq $obj) { return $fallback }
  $p = $obj.PSObject.Properties[$name]
  if ($null -eq $p -or $null -eq $p.Value) { return $fallback }
  try { return [double]$p.Value } catch { return $fallback }
}

function Get-StateBool($obj, [string]$name, [bool]$fallback = $false) {
  if ($null -eq $obj) { return $fallback }
  $p = $obj.PSObject.Properties[$name]
  if ($null -eq $p -or $null -eq $p.Value) { return $fallback }
  try { return [bool]$p.Value } catch { return $fallback }
}

function Get-HudSignature($state) {
  if ($null -eq $state) { return '' }
  $parts = @(
    (Get-StateBool $state 'active' $false),
    (Get-StateString $state 'phase' ''),
    [int](Get-StateNumber $state 'round' 0),
    (Get-StateString $state 'thought' ''),
    (Get-StateString $state 'action' ''),
    (Get-StateString $state 'message' ''),
    [string](Get-StateNumber $state 'startedAt' 0),
    [int][Math]::Floor((Get-ElapsedSeconds $state))
  )
  return ($parts -join [string][char]31)
}

function Get-ElapsedSeconds($state) {
  if ($null -eq $state) { return 0 }
  $active = Get-StateBool $state 'active' $false
  $startedAt = Get-StateNumber $state 'startedAt' 0
  if ($active -and $startedAt -gt 0) {
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    return [Math]::Max(0, ($now - $startedAt) / 1000.0)
  }
  return [Math]::Max(0, (Get-StateNumber $state 'elapsedMs' 0) / 1000.0)
}

function Format-Elapsed([double]$sec) {
  $s = [int][Math]::Floor([Math]::Max(0, $sec))
  $ts = [TimeSpan]::FromSeconds($s)
  return $ts.ToString('mm\:ss')
}

function Get-Truncated([string]$text, [int]$max) {
  $t = ([string]$text).Replace("`r", ' ').Replace("`n", ' ').Trim()
  if ($t.Length -le $max) { return $t }
  return $t.Substring(0, [Math]::Max(0, $max - 1)).TrimEnd() + [char]0x2026
}

function Draw-RoundRect($g, [System.Drawing.Brush]$brush, [single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
  $p = New-RoundPath $x $y $w $h $r
  $g.FillPath($brush, $p)
  $p.Dispose()
}

function Draw-Button($g, [single]$x, [single]$y, [single]$w, [single]$h, [string]$label, [System.Drawing.Color]$fill, [System.Drawing.Color]$fg, [bool]$disabled = $false) {
  $r = 7
  $p = New-RoundPath $x $y $w $h $r
  $b = New-Object System.Drawing.SolidBrush($fill)
  $g.FillPath($b, $p)
  $b.Dispose()
  $p.Dispose()
  $tb = New-Object System.Drawing.SolidBrush($fg)
  $g.DrawString($label, $btnFont, $tb, (New-Object System.Drawing.RectangleF($x, $y, $w, $h)), $btnFmt)
  $tb.Dispose()
}

function Draw-Hud($g, [single]$w, [single]$h, $state) {
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit
  $g.FillRectangle($hudBrushBg, 0, 0, $w, $h)

  $phase = Get-StateString $state 'phase' 'thinking'
  $active = Get-StateBool $state 'active' $true
  $message = Get-StateString $state 'message' ''
  $round = [int](Get-StateNumber $state 'round' 0)
  $thought = Get-StateString $state 'thought' ''
  $action = Get-StateString $state 'action' ''
  $elapsed = Get-ElapsedSeconds $state

  $dotBrush = $hudBrushBlue
  if ($phase -eq 'acting' -or $phase -eq 'done') { $dotBrush = $hudBrushGreen }
  elseif ($phase -eq 'paused') { $dotBrush = $hudBrushAmber }
  elseif ($phase -eq 'error') { $dotBrush = $hudBrushRed }
  $g.FillEllipse($dotBrush, 16, 16, 9, 9)

  $g.DrawString('DSH Opensky', $hudFontTitle, $hudBrushWhite, [single]32, [single]11, $hudFmtLeft)
  $right = if ($round -gt 0) { "步骤 $round  ·  " + (Format-Elapsed $elapsed) } else { Format-Elapsed $elapsed }
  $g.DrawString($right, $hudFontSmall, $hudBrushMuted, (New-Object System.Drawing.RectangleF(220, 14, ($w - 236), 18)), $hudFmtRight)

  $g.DrawLine($hudPenLine, 16, 36, $w - 16, 36)

  $g.DrawString('思考', $hudFontTag, $hudBrushAccent, [single]16, [single]46)
  $thoughtText = if ($thought) { Get-Truncated $thought 74 } elseif ($phase -eq 'paused' -and $message) { Get-Truncated $message 74 } else { '正在观察屏幕…' }
  $g.DrawString($thoughtText, $hudFontBody, $hudBrushWhite, (New-Object System.Drawing.RectangleF(56, 43, ($w - 72), 36)), $hudFmtLeft)

  $g.DrawString('动作', $hudFontTag, $hudBrushAccent, [single]16, [single]84)
  $actionText = if ($action) { Get-Truncated $action 78 } elseif ($phase -eq 'thinking') { '思考中…' } else { '—' }
  if ($phase -eq 'paused' -and $message) { $actionText = Get-Truncated $message 78 }
  $g.DrawString($actionText, $hudFontBody, $hudBrushMuted, (New-Object System.Drawing.RectangleF(56, 81, ($w - 72), 22)), $hudFmtLeft)

  $by = $h - 38
  $takeX = $w - 16 - $takeW
  $pauseX = $takeX - 8 - $pauseW
  $paused = ($phase -eq 'paused') -or (-not $active)
  if ($paused) {
    $pauseFill = [System.Drawing.Color]::FromArgb(60, 66, 82)
    $pauseFg = [System.Drawing.Color]::FromArgb(150, 155, 170)
    $pauseLabel = '已暂停'
  } else {
    $pauseFill = [System.Drawing.Color]::FromArgb(55, 61, 76)
    $pauseFg = $white
    $pauseLabel = '暂停'
  }
  Draw-Button $g $pauseX $by $pauseW 27 $pauseLabel $pauseFill $pauseFg
  Draw-Button $g $takeX $by $takeW 27 '接管' $accent $white
}

function Draw-PanelMock($g, [single]$w, [single]$h) {
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit
  $g.Clear([System.Drawing.Color]::White)
  $ink = [System.Drawing.Color]::FromArgb(24, 24, 27)
  $mutedC = [System.Drawing.Color]::FromArgb(105, 105, 115)
  $fTitle = New-Object System.Drawing.Font('Microsoft YaHei UI', [single]20, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  $fBody = New-Object System.Drawing.Font('Microsoft YaHei UI', [single]13.5, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
  $fSmall = New-Object System.Drawing.Font('Microsoft YaHei UI', [single]12, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
  $fBtn = New-Object System.Drawing.Font('Microsoft YaHei UI', [single]13, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  $inkB = New-Object System.Drawing.SolidBrush($ink)
  $mutB = New-Object System.Drawing.SolidBrush($mutedC)
  $g.DrawString('你已接管电脑', $fTitle, $inkB, 24, 20)
  $g.DrawString('AI 已暂停。你可以继续使用电脑；给 AI 留一句话，或结束接管。', $fBody, $mutB, 24, 56)
  $box = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(246, 247, 249))
  $g.FillRectangle($box, 24, 92, ($w - 48), 148)
  $box.Dispose()
  $border = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(205, 209, 218), 1)
  $g.DrawRectangle($border, 24, 92, ($w - 48), 148)
  $border.Dispose()
  $g.DrawString('给 AI 发一条消息…（Ctrl+Enter 发送）', $fBody, $mutB, 36, 104)
  $g.DrawString('按 Ctrl+Enter 发送 · 再按一次 Ctrl+Alt+Shift+F12 或点“结束接管”返回控制。', $fSmall, $mutB, 24, 252)
  $by = $h - 62
  $sendW = 148; $endW = 148
  $endX = $w - 24 - $endW
  $sendX = $endX - 12 - $sendW
  Draw-Button $g $sendX $by $sendW 38 '发送消息' $accent $white
  $endFill = [System.Drawing.Color]::FromArgb(238, 240, 244)
  Draw-Button $g $endX $by $endW 38 '结束接管' $endFill $ink
  $inkB.Dispose(); $mutB.Dispose(); $fTitle.Dispose(); $fBody.Dispose(); $fSmall.Dispose(); $fBtn.Dispose()
}

# Selftest: render HUD and takeover panel to PNGs without showing a window.
if ($data.selftest) {
  $hudPng = [string]$data.selftest.hud
  $panelPng = [string]$data.selftest.panel
  if ($hudPng) {
    $bmp = New-Object System.Drawing.Bitmap($hudW, $hudH, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $mockState = [pscustomobject]@{
      active = $true; phase = 'acting'; round = 3; startedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - 14300;
      thought = '已打开豆包，正在输入今天的三条待办，然后按 Enter 发送。';
      action = 'press enter · 发送消息'; message = ''
    }
    Draw-Hud $g $hudW $hudH $mockState
    $g.Dispose()
    $bmp.Save($hudPng, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
  }
  if ($panelPng) {
    $bmp = New-Object System.Drawing.Bitmap($panelW, $panelH, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    Draw-PanelMock $g $panelW $panelH
    $g.Dispose()
    $bmp.Save($panelPng, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
  }
  exit 0
}

# Replace any previous helper of ours recorded in this scope's pid file.
if (Test-Path -LiteralPath $pidFile) {
  try {
    $old = [int](Get-Content -LiteralPath $pidFile -Raw -ErrorAction SilentlyContinue)
    if ($old -gt 0 -and $old -ne $PID) {
      # Only replace a process that is still this takeover helper: a stale pid
      # file after a crash may point at an unrelated recycled PID.
      $oldProc = Get-CimInstance Win32_Process -Filter "ProcessId=$old" -ErrorAction SilentlyContinue
      if ($oldProc -and ([string]$oldProc.CommandLine -match 'takeover\.ps1')) {
        Stop-Process -Id $old -Force -ErrorAction SilentlyContinue
      }
    }
  } catch {}
}
[System.IO.File]::WriteAllText($pidFile, [string]$PID, (New-Object System.Text.UTF8Encoding($false)))

$script:state = $null
$script:parsedState = $null
$script:stateStamp = ''
$script:pausedShown = $false
$script:panelVisible = $false
$script:closing = $false
$script:tick = 0
$script:lastPaintSig = ''
$script:pauseRect = New-Object System.Drawing.RectangleF(0, 0, 0, 0)
$script:takeRect = New-Object System.Drawing.RectangleF(0, 0, 0, 0)

$screen = [System.Windows.Forms.Screen]::PrimaryScreen
$work = $screen.WorkingArea
$hudX = $work.Right - $hudW - 16
$hudY = $work.Top + 16
if ($hudX -lt $work.Left + 8) { $hudX = $work.Left + 8 }
if ($hudY -lt $work.Top + 8) { $hudY = $work.Top + 8 }

# ---- HUD window ----------------------------------------------------------
$hud = New-Object System.Windows.Forms.Form
Enable-DoubleBuffered $hud
$hud.Text = 'dsh-opensky HUD'
$hud.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
$hud.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual
$hud.Location = New-Object System.Drawing.Point($hudX, $hudY)
$hud.ClientSize = New-Object System.Drawing.Size($hudW, $hudH)
$hud.TopMost = $true
$hud.ShowInTaskbar = $false
$hud.BackColor = $bgDark
$hud.Opacity = 0.92
$hud.Add_HandleCreated({
  try {
    $rp = New-RoundPath 0 0 $hudW $hudH 12
    $hud.Region = New-Object System.Drawing.Region($rp)
    $rp.Dispose()
    [TK]::MakeHud($hud.Handle)
    [TK]::ExcludeFromCapture($hud.Handle)
  } catch {}
})
$hud.Add_Paint({
  param($s, $e)
  Draw-Hud $e.Graphics ([single]$hud.ClientSize.Width) ([single]$hud.ClientSize.Height) $script:state
  $by = $hud.ClientSize.Height - 38
  $takeX = $hud.ClientSize.Width - 16 - $takeW
  $pauseX = $takeX - 8 - $pauseW
  $script:pauseRect = New-Object System.Drawing.RectangleF($pauseX, $by, $pauseW, 27)
  $script:takeRect = New-Object System.Drawing.RectangleF($takeX, $by, $takeW, 27)
})
$hud.Add_MouseMove({
  param($s, $e)
  if ($script:pauseRect.Contains($e.X, $e.Y) -or $script:takeRect.Contains($e.X, $e.Y)) {
    $hud.Cursor = [System.Windows.Forms.Cursors]::Hand
  } else {
    $hud.Cursor = [System.Windows.Forms.Cursors]::Default
  }
})

function Write-Resolution([string]$action, [string]$text, [string]$source) {
  try {
    $at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $obj = [ordered]@{ action = $action; text = $text; source = $source; at = $at }
    $json = $obj | ConvertTo-Json -Compress
    [System.IO.File]::WriteAllText($resolutionFile, $json, (New-Object System.Text.UTF8Encoding($false)))
  } catch {}
}

# ---- take-over mask (dim, click-through) ---------------------------------
$mask = New-Object System.Windows.Forms.Form
$mask.Text = 'dsh-opensky takeover mask'
$mask.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
$mask.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual
$mask.Bounds = $screen.Bounds
$mask.BackColor = [System.Drawing.Color]::Black
$mask.Opacity = 0.30
$mask.TopMost = $true
$mask.ShowInTaskbar = $false
$mask.Add_HandleCreated({
  try { [TK]::MakeClickThrough($mask.Handle); [TK]::ExcludeFromCapture($mask.Handle) } catch {}
})

# ---- take-over panel (interactive: send message / end takeover) ----------
$panel = New-Object System.Windows.Forms.Form
$panel.Text = 'dsh-opensky · 接管'
$panel.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedDialog
$panel.MaximizeBox = $false
$panel.MinimizeBox = $false
$panel.ShowInTaskbar = $false
$panel.TopMost = $true
$panel.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual
$panel.ClientSize = New-Object System.Drawing.Size($panelW, $panelH)
$panel.BackColor = [System.Drawing.Color]::White
$panel.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 9.5)
$pArea = $work
$panel.Location = New-Object System.Drawing.Point(
  ($pArea.Left + [Math]::Max(0, [int](($pArea.Width - $panelW) / 2))),
  ($pArea.Top + [Math]::Max(0, [int](($pArea.Height - $panelH) / 2)))
)
$panel.Add_HandleCreated({ try { [TK]::ExcludeFromCapture($panel.Handle) } catch {} })

$lblTitle = New-Object System.Windows.Forms.Label
$lblTitle.Text = '你已接管电脑'
$lblTitle.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 15, [System.Drawing.FontStyle]::Bold)
$lblTitle.ForeColor = [System.Drawing.Color]::FromArgb(24, 24, 27)
$lblTitle.Location = New-Object System.Drawing.Point(24, 18)
$lblTitle.Size = New-Object System.Drawing.Size(($panelW - 48), 32)
$panel.Controls.Add($lblTitle)

$lblSub = New-Object System.Windows.Forms.Label
$lblSub.Text = 'AI 已暂停。你可以继续使用电脑；给 AI 留一句话，或结束接管。'
$lblSub.ForeColor = [System.Drawing.Color]::FromArgb(105, 105, 115)
$lblSub.Location = New-Object System.Drawing.Point(24, 54)
$lblSub.Size = New-Object System.Drawing.Size(($panelW - 48), 24)
$panel.Controls.Add($lblSub)

$txtMessage = New-Object System.Windows.Forms.TextBox
$txtMessage.Multiline = $true
$txtMessage.AcceptsReturn = $true
$txtMessage.ScrollBars = [System.Windows.Forms.ScrollBars]::Vertical
$txtMessage.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 10.5)
$txtMessage.Location = New-Object System.Drawing.Point(24, 90)
$txtMessage.Size = New-Object System.Drawing.Size(($panelW - 48), 150)
$panel.Controls.Add($txtMessage)

$lblHint = New-Object System.Windows.Forms.Label
$lblHint.Text = 'Ctrl+Enter 发送 · 再按一次 Ctrl+Alt+Shift+F12 或点“结束接管”返回控制'
$lblHint.ForeColor = [System.Drawing.Color]::FromArgb(120, 120, 130)
$lblHint.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 8)
$lblHint.Location = New-Object System.Drawing.Point(24, 248)
$lblHint.Size = New-Object System.Drawing.Size(($panelW - 48), 20)
$panel.Controls.Add($lblHint)

$endW2 = 148
$sendW2 = 148
$btnY2 = $panelH - 60
$btnEnd = New-Object System.Windows.Forms.Button
$btnEnd.Text = '结束接管'
$btnEnd.Location = New-Object System.Drawing.Point(($panelW - 24 - $endW2), $btnY2)
$btnEnd.Size = New-Object System.Drawing.Size($endW2, 36)
$btnEnd.BackColor = [System.Drawing.Color]::FromArgb(238, 240, 244)
$btnEnd.FlatStyle = [System.Windows.Forms.FlatStyle]::Flat
$btnEnd.FlatAppearance.BorderSize = 0
$panel.Controls.Add($btnEnd)

$btnSend = New-Object System.Windows.Forms.Button
$btnSend.Text = '发送消息'
$btnSend.Location = New-Object System.Drawing.Point(($panelW - 24 - $endW2 - 12 - $sendW2), $btnY2)
$btnSend.Size = New-Object System.Drawing.Size($sendW2, 36)
$btnSend.BackColor = $accent
$btnSend.ForeColor = $white
$btnSend.FlatStyle = [System.Windows.Forms.FlatStyle]::Flat
$btnSend.FlatAppearance.BorderSize = 0
$panel.Controls.Add($btnSend)

$script:panelComplete = $false
function Complete-Takeover([string]$action, [string]$source) {
  if ($script:panelComplete) { return }
  $script:panelComplete = $true
  if ($action -eq 'message') {
    $text = ([string]$txtMessage.Text).Trim()
    Write-Resolution 'message' $text $source
    if ($script:state -and $script:state.PSObject.Properties['message']) {
      try { $script:state.message = '已发送给 AI' } catch {}
    }
  } else {
    Write-Resolution 'resume' '' $source
    if ($script:state -and $script:state.PSObject.Properties['message']) {
      try { $script:state.message = '已结束接管，由你继续操作' } catch {}
    }
  }
  try { $panel.Hide() } catch {}
  try { $mask.Hide() } catch {}
  $script:panelVisible = $false
  $script:pausedShown = $false
  try { $txtMessage.Text = ''; $hud.Show(); $hud.TopMost = $true; $hud.Invalidate() } catch {}
}

$btnSend.Add_Click({
  if (-not ([string]$txtMessage.Text).Trim()) {
    $lblHint.Text = '请先输入要发给 AI 的消息。'
    $lblHint.ForeColor = [System.Drawing.Color]::FromArgb(200, 60, 60)
    return
  }
  Complete-Takeover 'message' 'button'
})
$btnEnd.Add_Click({ Complete-Takeover 'resume' 'button' })
$txtMessage.Add_KeyDown({
  param($s, $e)
  if ($e.Control -and $e.KeyCode -eq [System.Windows.Forms.Keys]::Enter) {
    $e.SuppressKeyPress = $true
    if (([string]$txtMessage.Text).Trim()) { Complete-Takeover 'message' 'ctrl-enter' }
  }
})
$panel.Add_FormClosing({
  param($s, $e)
  if (-not $script:closing -and $script:panelVisible) {
    $e.Cancel = $true
    Complete-Takeover 'resume' 'close'
  }
})

function Show-TakeoverOverlay {
  if ($script:panelVisible) { return }
  $script:panelComplete = $false
  $script:panelVisible = $true
  $script:pausedShown = $true
  $lblHint.Text = 'Ctrl+Enter 发送 · 再按一次 Ctrl+Alt+Shift+F12 或点“结束接管”返回控制'
  $lblHint.ForeColor = [System.Drawing.Color]::FromArgb(120, 120, 130)
  try {
    $mask.Show()
    $panel.Show()
    $panel.TopMost = $true
    $panel.BringToFront()
    $txtMessage.Focus()
  } catch {}
}

$hud.Add_MouseClick({
  param($s, $e)
  if ($script:pauseRect.Contains($e.X, $e.Y)) {
    if (-not [TK]::StopRequested) {
      try {
        $at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $json = '{"reason":"Paused \u00b7 Paused by user (HUD)","source":"hud-pause","takeover":false,"at":' + $at + '}'
        [System.IO.File]::WriteAllText($stopFile, $json, (New-Object System.Text.UTF8Encoding($false)))
        [TK]::StopRequested = $true
      } catch {}
      if ($script:state) {
        try { $script:state.phase = 'paused'; $script:state.message = '已暂停（HUD）'; $script:state.active = $false } catch {}
      }
      $hud.Invalidate()
    }
  } elseif ($script:takeRect.Contains($e.X, $e.Y)) {
    if (-not [TK]::StopRequested) {
      try {
        $at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $json = '{"reason":"Paused \u00b7 You took control (HUD)","source":"hud-takeover","takeover":true,"at":' + $at + '}'
        [System.IO.File]::WriteAllText($stopFile, $json, (New-Object System.Text.UTF8Encoding($false)))
        [TK]::StopRequested = $true
      } catch {}
      if ($script:state) {
        try { $script:state.phase = 'paused'; $script:state.message = '你已接管电脑'; $script:state.active = $false } catch {}
      }
    }
    Show-TakeoverOverlay
  }
})

function Close-All {
  if ($script:closing) { return }
  $script:closing = $true
  try { $timer.Stop() } catch {}
  try { [TK]::UninstallHook() } catch {}
  try { if ($panel.Visible) { $script:panelVisible = $false; $panel.Hide() } } catch {}
  try { $mask.Close() } catch {}
  try { $panel.Close() } catch {}
  try { $hud.Close() } catch {}
}

$hud.Add_FormClosed({
  try { $timer.Stop() } catch {}
  try { [TK]::UninstallHook() } catch {}
  try { if ($mask.Visible) { $mask.Close() } } catch {}
  try { if ($panel.Visible) { $script:panelVisible = $false; $panel.Close() } } catch {}
  try {
    $cur = Get-Content -LiteralPath $pidFile -Raw -ErrorAction SilentlyContinue
    if ("$cur".Trim() -eq "$PID") { Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue }
  } catch {}
})

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 110
$timer.Add_Tick({
  $script:tick++
  if (Test-Path -LiteralPath $closeFile) { Close-All; return }

  # Hotkey flags set by the low-level hook (runs on this UI thread's message pump).
  if ([TK]::StopRequested) {
    $sr = [string][TK]::StopReason
    if ($sr) {
      if ($script:state) {
        try {
          $script:state.phase = 'paused'
          $script:state.message = $sr
          $script:state.active = $false
        } catch {}
      } else {
        $script:state = [pscustomobject]@{ active = $false; phase = 'paused'; round = 0; thought = ''; action = ''; startedAt = 0; elapsedMs = 0; message = $sr }
      }
      if ([TK]::TakeoverRequested) { Show-TakeoverOverlay }
      [TK]::TakeoverRequested = $false
      [TK]::StopReason = ''
      $hud.Invalidate()
    }
    if ([TK]::ResumeRequested) {
      [TK]::ResumeRequested = $false
      if ($script:panelVisible) { Complete-Takeover 'resume' 'hotkey' }
    }
  }

  # Refresh lightweight state written atomically by takeover.js. Reparse the
  # file only when its timestamp/size changes; Get-HudSignature still runs on
  # the cached object every tick so the elapsed-second counter keeps ticking.
  try {
    if (Test-Path -LiteralPath $stateFile) {
      $fi = New-Object System.IO.FileInfo($stateFile)
      $stamp = [string]$fi.LastWriteTimeUtc.Ticks + ':' + [string]$fi.Length
      if ($stamp -ne $script:stateStamp) {
        $raw = [System.IO.File]::ReadAllText($stateFile, [System.Text.Encoding]::UTF8)
        if ($raw) {
          $parsedNew = $raw | ConvertFrom-Json
          if ($null -ne $parsedNew) {
            $script:parsedState = $parsedNew
            $script:stateStamp = $stamp
          }
        }
      }
      $parsed = $script:parsedState
      if ($null -ne $parsed) {
        # Do not let a slightly stale state file flip the HUD back to active
        # after the hook/button already paused the session.
        if ([TK]::StopRequested -and $parsed.PSObject.Properties['active'] -and [bool]$parsed.active) {
          try {
            $parsed.active = $false
            $parsed.phase = 'paused'
            if (-not [string]$parsed.message -and $script:state) { $parsed.message = [string]$script:state.message }
          } catch {}
        }
        # Repaint only when something visible changed (or the elapsed
        # second ticked). Previously every 110ms poll invalidated the whole
        # window even when the state file was identical, which combined with
        # rebinding paints made the top-right HUD visibly flicker.
        $sig = Get-HudSignature $parsed
        if ($sig -ne $script:lastPaintSig) {
          $script:lastPaintSig = $sig
          $script:state = $parsed
          if ($hud.Visible) { $hud.Invalidate() }
        }
      }
    }
  } catch {}

  # Exit if DSH (parent) disappeared, or after a generous max lifetime.
  if ($script:tick % 10 -eq 0) {
    if ($parentPid -gt 0) {
      try { $null = Get-Process -Id $parentPid -ErrorAction Stop } catch { Close-All; return }
    }
  }
  if ($script:tick -gt 10800) { Close-All; return } # ~20 minutes
})

$hud.Add_Shown({
  try { [TK]::ExcludeFromCapture($hud.Handle) } catch {}
  $hookOk = $false
  try { $hookOk = [bool][TK]::InstallHook($stopFile, $resolutionFile, $escStops, $false) } catch {}
  try {
    $okText = 'false'
    if ($hookOk) { $okText = 'true' }
    $readyJson = '{"pid":' + $PID + ',"hook":' + $okText + ',"at":' + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + '}'
    [System.IO.File]::WriteAllText($readyFile, $readyJson, (New-Object System.Text.UTF8Encoding($false)))
  } catch {}
  $timer.Start()
})

[System.Windows.Forms.Application]::Run($hud)