# Default-browser, foreground/focus, and capture-settle helpers.
function Get-DefaultBrowserExe {
  $now = [DateTime]::UtcNow
  $known = $script:defaultBrowserExe
  if ($null -ne $known) {
    $elapsed = ($now - $script:defaultBrowserReadAt).TotalMilliseconds
    $ttl = $script:defaultBrowserRetryMs
    if ($known) { $ttl = $script:defaultBrowserTtlMs }
    # A changed default browser must reach URL policy promptly. A failed or
    # unknown lookup is retried after a short delay instead of being cached for
    # the whole helper lifetime.
    if ($elapsed -ge 0 -and $elapsed -lt $ttl) { return $known }
  }
  $exe = ''
  try {
    $prog = ''
    # http and https normally share a ProgId; prefer http and fall back to
    # https so a missing or per-scheme association does not hide the browser.
    foreach ($scheme in @('http', 'https')) {
      try {
        $choice = Get-ItemProperty -LiteralPath "HKCU:\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\$scheme\UserChoice" -ErrorAction Stop
        if ($choice.ProgId) { $prog = [string]$choice.ProgId; break }
      } catch {}
    }
    if ($prog) {
      $keys = @(
        "Registry::HKEY_CLASSES_ROOT\$prog\shell\open\command",
        "Registry::HKEY_LOCAL_MACHINE\SOFTWARE\Classes\$prog\shell\open\command",
        "Registry::HKEY_CURRENT_USER\Software\Classes\$prog\shell\open\command"
      )
      foreach ($k in $keys) {
        try {
          $rk = Get-Item -LiteralPath $k -ErrorAction Stop
          $cmd = [string]$rk.GetValue('')
          if (-not $cmd) { continue }
          if ($cmd -match '"([^"]+\.exe)"') { $exe = [System.IO.Path]::GetFileName($Matches[1]) }
          elseif ($cmd -match '([^\s"]+\.exe)') { $exe = [System.IO.Path]::GetFileName($Matches[1]) }
          if ($exe) { break }
        } catch {}
      }
      if (-not $exe) {
        if ($prog -match '(?i)ChromeHTML') { $exe = 'chrome.exe' }
        elseif ($prog -match '(?i)MSEdgeHTM') { $exe = 'msedge.exe' }
        elseif ($prog -match '(?i)FirefoxURL') { $exe = 'firefox.exe' }
        elseif ($prog -match '(?i)BraveHTML') { $exe = 'brave.exe' }
        elseif ($prog -match '(?i)Vivaldi') { $exe = 'vivaldi.exe' }
        elseif ($prog -match '(?i)Opera') { $exe = 'opera.exe' }
        elseif ($prog -match '(?i)Chromium') { $exe = 'chromium.exe' }
      }
    }
  } catch {}
  $script:defaultBrowserExe = $exe
  $script:defaultBrowserReadAt = $now
  return $exe
}

function Get-ForegroundInfo {
  # The TTL check mirrors Get-DefaultBrowserExe, but stays inline on this hot
  # path so a warm cache avoids paying a PowerShell function call per snapshot.
  $br = $script:defaultBrowserExe
  $refresh = $null -eq $br
  if (-not $refresh) {
    $elapsed = ([DateTime]::UtcNow - $script:defaultBrowserReadAt).TotalMilliseconds
    $ttl = $script:defaultBrowserRetryMs
    if ($br) { $ttl = $script:defaultBrowserTtlMs }
    if ($elapsed -lt 0 -or $elapsed -ge $ttl) { $refresh = $true }
  }
  if ($refresh) { $br = Get-DefaultBrowserExe }
  return [OSK]::GetForegroundInfo([string]$br)
}

$script:focusCache = $null
function Get-FocusCache {
  if ($null -eq $script:focusCache) {
    $cr = New-Object System.Windows.Automation.CacheRequest
    $ae = [System.Windows.Automation.AutomationElement]
    $cr.Add($ae::BoundingRectangleProperty)
    $cr.Add($ae::NameProperty)
    $cr.Add($ae::ControlTypeProperty)
    $cr.Add($ae::ClassNameProperty)
    $cr.Add($ae::AutomationIdProperty)
    $cr.Add($ae::IsKeyboardFocusableProperty)
    $cr.Add($ae::HasKeyboardFocusProperty)
    $cr.Add($ae::NativeWindowHandleProperty)
    $cr.Add($ae::IsPasswordProperty)
    $script:focusCache = $cr
  }
  return $script:focusCache
}

function Get-FocusedFieldInfo([long]$HwndHint = 0) {
  $field = $null
  try {
    $el = $null
    $fh = 0
    $fgHwnd = 0
    $fgClass = ''
    if ($HwndHint -gt 0) { $fgHwnd = $HwndHint } else { try { $fgHwnd = [long][OSK]::ForegroundLong() } catch {} }
    try { if ($fgHwnd -ne 0) { $fgClass = [string][OSK]::WindowClass($fgHwnd) } } catch {}
    $chromiumFg = ($fgClass -match '(?i)Chrome_WidgetWin|Electron')
    try { $fh = [long][OSK]::FocusedHwnd() } catch {}
    if ($HwndHint -gt 0 -and $fh -ne 0) {
      # Focus is global, not scoped to the foreground window. If the caller
      # already measured the foreground and the keyboard focus now belongs to
      # another process, fail closed instead of reporting that other app's
      # (possibly non-password) field as this window's focus.
      $fgPid = 0; $fhPid = 0
      try { if ($fgHwnd -ne 0) { $fgPid = [OSK]::WindowPid($fgHwnd) } } catch {}
      try { $fhPid = [OSK]::WindowPid($fh) } catch {}
      if ($fgPid -gt 0 -and $fhPid -gt 0 -and $fgPid -ne $fhPid) { return $null }
    }
    # Prefer the Win32 focused HWND: when focus sits on a child control (the
    # common case for native apps and editors), FromHandle gives the same
    # element as AutomationElement.FocusedElement without paying for the
    # global cross-process FocusedElement lookup. Only fall back to the global
    # lookup when no distinct HWND is available or FromHandle fails.
    if ($fh -ne 0 -and $fh -ne $fgHwnd) {
      try {
        $fhEl = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$fh)
        if ($null -ne $fhEl) { $el = $fhEl }
      } catch {}
    }
    if ($null -eq $el) {
      try { $el = [System.Windows.Automation.AutomationElement]::FocusedElement } catch { $el = $null }
    }
    if ($null -eq $el -and $fh -ne 0) {
      try {
        $fhEl = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$fh)
        if ($null -ne $fhEl) { $el = $fhEl }
      } catch {}
    }
    if ($null -ne $el) {
      # Drill down from a document/pane container to the real focused control
      # (rich edit, contenteditable host, etc.) when Windows exposes it.
      $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
      for ($depth = 0; $depth -lt 6; $depth++) {
        $role0 = ''
        try { $role0 = ($el.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '').ToLower() } catch {}
        $klass0 = ''
        try { $klass0 = [string]$el.Current.ClassName } catch {}
        $editable0 = ($role0 -eq 'edit' -or $role0 -eq 'combobox') -or ($klass0 -match '(?i)Edit|RichEdit|ProseMirror|tiptap|CodeMirror|monaco|Scintilla|contenteditable')
        if ($editable0) { break }
        $child = $null
        try {
          $cand = $walker.GetFirstChild($el)
          while ($null -ne $cand) {
            $kf = $false
            try { $kf = [bool]$cand.Current.HasKeyboardFocus } catch {}
            $kh = 0
            try { $kh = [long]$cand.Current.NativeWindowHandle } catch {}
            if ($kf -or ($fh -ne 0 -and $kh -eq $fh)) { $child = $cand; break }
            $cand = $walker.GetNextSibling($cand)
          }
        } catch {}
        if ($null -eq $child -and $chromiumFg) {
          # Chromium/Electron exposes a very small UIA tree, so this descendant
          # probe is cheap there. Skip it for large document trees (Word/Office).
          try {
            $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::HasKeyboardFocusProperty, $true)
            $deep = $el.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
            if ($null -ne $deep -and -not $deep.Equals($el)) { $child = $deep }
          } catch {}
        }
        if ($null -eq $child) { break }
        $el = $child
      }
      # Pull all field properties in one cached UIA round trip instead of
      # ~10 separate live Current.* cross-process calls. Falls back to live
      # Current when GetUpdatedCache is unavailable.
      $props = $null
      try {
        $fEl = $el.GetUpdatedCache((Get-FocusCache))
        if ($null -ne $fEl) { $props = $fEl.Cached }
      } catch { $props = $null }
      if ($null -eq $props) { $props = $el.Current }
      $r = $props.BoundingRectangle
      if ($r.IsEmpty) {
        # A provider that does not populate cached geometry would otherwise hide
        # the focused field entirely; retry with a live read in that case.
        try {
          $liveProps = $el.Current
          if (-not $liveProps.BoundingRectangle.IsEmpty) { $props = $liveProps; $r = $liveProps.BoundingRectangle }
        } catch {}
      }
      if (-not $r.IsEmpty -and $r.Width -gt 0 -and $r.Height -gt 0 -and -not [double]::IsInfinity($r.Width)) {
        $rid = ''
        try { $rid = ($el.GetRuntimeId() -join '.') } catch {}
        $name = ''
        try { $name = [string]$props.Name } catch {}
        $role = ''
        try { $role = [string]($props.ControlType.ProgrammaticName -replace '^ControlType\.', '').ToLower() } catch {}
        if (-not $role) {
          # Cached ControlType missing (legacy provider): fall back to a live read.
          try { $role = [string]($el.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '').ToLower() } catch {}
        }
        $klass = ''
        try { $klass = [string]$props.ClassName } catch {}
        if (-not $klass) {
          try { $klass = [string]$el.Current.ClassName } catch {}
        }
        $aid = ''
        try { $aid = [string]$props.AutomationId } catch {}
        $kfocus = $false
        try { $kfocus = [bool]$props.IsKeyboardFocusable } catch {}
        $hfocus = $false
        try { $hfocus = [bool]$props.HasKeyboardFocus } catch {}
        $nh = 0
        try { $nh = [long]$props.NativeWindowHandle } catch {}
        $isPass = $false
        try { $isPass = [bool]$props.IsPassword } catch {}
        if (-not $isPass -and ($role -eq 'edit' -or $role -eq 'combobox')) {
          if (Test-SensitiveField $aid $name) { $isPass = $true }
        }
        $editableByClass = ($klass -match '(?i)Edit|RichEdit|ProseMirror|tiptap|CodeMirror|monaco|Scintilla|contenteditable')
        $chromiumContainer = ($klass -match '(?i)Chrome_RenderWidgetHostHWND|Chrome_WidgetWin|Intermediate D3D Window')
        $editable = ($role -eq 'edit' -or $role -eq 'combobox') -or $editableByClass -or ($role -eq 'document' -and ($kfocus -or $hfocus) -and (-not $chromiumContainer) -and (-not $chromiumFg))
        $container = ($role -eq 'document' -or $role -eq 'pane' -or $role -eq 'group' -or $role -eq 'custom' -or $role -eq 'window') -and (-not $editable)
        $display = ($name -replace '\s+', ' ').Trim()
        if ($isPass) {
          $base = ($display -replace '\s*\[(?:password field|sensitive)[^\]]*\]\s*$', '').Trim()
          if ($base -match '(?i)^(?:password|passwd|pwd|\u5bc6\u7801|\u5bc6\u78bc|\u53e3\u4ee4|passcode|pin|text input)$') {
            $display = "$base [password field - input blocked]"
          } else {
            $display = 'Password field [password field - input blocked]'
          }
          if ($display.Length -gt 96) { $display = $display.Substring(0, 96) }
        }
        $field = [pscustomobject]@{
          id = $rid; name = $display; role = $role; className = $klass; automationId = $(if ($isPass) { '' } else { $aid });
          sensitive = $isPass; isPassword = $isPass; editable = $editable; containerOnly = $container;
          isKeyboardFocusable = $kfocus; hasKeyboardFocus = $hfocus; nativeHwnd = "$nh";
          rect = @([int][Math]::Round($r.X), [int][Math]::Round($r.Y), [int][Math]::Round($r.Width), [int][Math]::Round($r.Height))
        }
      }
    }
  } catch {}
  return $field
}

function Get-WindowInfoForHandle([long]$hwnd) {
  if ($hwnd -eq 0 -or -not [OSK]::WindowExists($hwnd)) {
    return [pscustomobject]@{
      exists = $false; visible = $false; iconic = $false; foreground = $false
      hwnd = "$hwnd"; title = ''; pid = 0; process = ''; exe = ''; exePath = ''
      rect = @(0, 0, 0, 0); dpi = 0; reason = 'not-found'
    }
  }
  $procId = 0
  try { $procId = [OSK]::WindowPid($hwnd) } catch {}
  $exePath = ''
  try { $exePath = [OSK]::ProcessPath($procId) } catch {}
  $exe = ''
  if ($exePath) { try { $exe = [System.IO.Path]::GetFileName($exePath) } catch {} }
  $fgHwnd = 0
  try { $fgHwnd = [OSK]::ForegroundLong() } catch {}
  $rect = @(0, 0, 0, 0)
  try { $rect = [OSK]::WindowRect($hwnd) } catch {}
  $dpi = 0
  try { $dpi = [OSK]::Dpi($hwnd) } catch {}
  $title = ''
  try { $title = [OSK]::WindowTitle($hwnd) } catch {}
  $klass = ''
  try { $klass = [OSK]::WindowClass($hwnd) } catch {}
  return [pscustomobject]@{
    exists = $true
    visible = [bool][OSK]::WindowVisible($hwnd)
    iconic = [bool][OSK]::WindowIconic($hwnd)
    foreground = ($fgHwnd -eq $hwnd)
    hwnd = "$hwnd"; title = $title; pid = [int]$procId; process = $klass
    exe = $exe; exePath = $exePath; rect = $rect; dpi = [int]$dpi
  }
}

$script:settleOwner = $null
function Test-SettleOwner($fg) {
  $so = $script:settleOwner
  if ($null -eq $so -or $null -eq $fg) { return $false }
  if ([string]$fg.hwnd -ne [string]$so.hwnd) { return $false }
  if ([int]$fg.pid -ne [int]$so.pid) { return $false }
  if ([string]$fg.process -ne [string]$so.process) { return $false }
  if ([int]$fg.dpi -ne [int]$so.dpi) { return $false }
  return ((@($fg.rect) -join ',') -eq [string]$so.rect)
}

function Get-VisibleWindowList([string]$Text = '', [int]$Limit = 40) {
  if ($Limit -le 0) { $Limit = 40 }
  if ($Limit -gt 80) { $Limit = 80 }
  $needle = ''
  if ($null -ne $Text) { $needle = ([string]$Text).Trim().ToLowerInvariant() }
  $fg = [long][OSK]::ForegroundLong()
  $rows = @()
  foreach ($w in @([OSK]::ListVisibleWindows($PID))) {
    if ($needle) {
      $title = ([string]$w.title).ToLowerInvariant()
      $exe = ([string]$w.exe).ToLowerInvariant()
      $proc = ([string]$w.process).ToLowerInvariant()
      if ($title.IndexOf($needle) -lt 0 -and $exe.IndexOf($needle) -lt 0 -and $proc.IndexOf($needle) -lt 0) { continue }
    }
    $rows += $w
  }
  $sorted = @($rows | Sort-Object @{ Expression = { if ($_.foreground) { 0 } else { 1 } } }, @{ Expression = { if ($_.iconic) { 1 } else { 0 } } }, @{ Expression = { $_.order } })
  $count = $sorted.Count
  $take = @($sorted | Select-Object -First $Limit)
  $windows = @()
  foreach ($w in $take) {
    $windows += [pscustomobject]@{
      hwnd = [string]$w.hwnd; title = [string]$w.title; pid = [int]$w.pid
      process = [string]$w.process; exe = [string]$w.exe
      rect = @($w.rect | ForEach-Object { [int]$_ }); iconic = [bool]$w.iconic
      minimized = [bool]$w.iconic; foreground = [bool]$w.foreground; dpi = [int]$w.dpi
    }
  }
  return [pscustomobject]@{
    foreground = [string]$fg; count = [int]$count; shown = [int]$windows.Count
    truncated = ($count -gt $Limit); windows = @($windows)
  }
}

function Invoke-WindowControl($req) {
  $op = ''
  if ($null -ne $req.op) { $op = ([string]$req.op).Trim().ToLowerInvariant() }
  if (@('activate', 'minimize', 'maximize', 'restore', 'move', 'close') -notcontains $op) {
    throw 'window_ctl: op must be activate, minimize, maximize, restore, move or close'
  }
  $rawHw = ''
  if ($null -ne $req.hwnd) { $rawHw = ([string]$req.hwnd).Trim() }
  $hw = [long]0
  if ($rawHw -notmatch '^[1-9][0-9]*$' -or -not [long]::TryParse($rawHw, [ref]$hw) -or $hw -le 0) {
    throw 'window_ctl: hwnd must be a positive decimal window handle'
  }
  if (-not [OSK]::WindowExists($hw)) { throw "window_ctl: window $hw does not exist" }
  if (-not [OSK]::WindowVisible($hw)) { throw "window_ctl: window $hw is not visible" }
  $rect = @(0, 0, 0, 0)
  if ($op -eq 'move') {
    $raw = $req.rect
    $vals = $null
    if ($null -ne $raw) {
      if ($raw -is [System.Array]) {
        $vals = @($raw)
      } elseif ($raw -is [pscustomobject] -or $raw -is [hashtable]) {
        $rx = $raw.x; $ry = $raw.y
        $rw = $null; $rh = $null
        if ($null -ne $raw.w) { $rw = $raw.w } elseif ($null -ne $raw.width) { $rw = $raw.width }
        if ($null -ne $raw.h) { $rh = $raw.h } elseif ($null -ne $raw.height) { $rh = $raw.height }
        $vals = @($rx, $ry, $rw, $rh)
      }
    }
    if ($null -eq $vals -or $vals.Count -ne 4) {
      throw 'window_ctl: move rect must be [x,y,w,h] or {x,y,w,h}'
    }
    $nums = @()
    foreach ($v in $vals) {
      if ($null -eq $v -or $v -is [bool]) { throw 'window_ctl: rect values must be finite integers' }
      try { $d = [double]$v } catch { throw 'window_ctl: rect values must be finite integers' }
      if ([double]::IsNaN($d) -or [double]::IsInfinity($d) -or [Math]::Floor($d) -ne $d) {
        throw 'window_ctl: rect values must be finite integers'
      }
      $nums += [int]$d
    }
    $rect = @($nums[0], $nums[1], $nums[2], $nums[3])
    if ($rect[0] -lt -30000 -or $rect[0] -gt 30000 -or $rect[1] -lt -30000 -or $rect[1] -gt 30000) {
      throw 'window_ctl: rect x/y out of range'
    }
    if ($rect[2] -lt 1 -or $rect[2] -gt 10000 -or $rect[3] -lt 1 -or $rect[3] -gt 10000) {
      throw 'window_ctl: rect w/h out of range'
    }
  }
  $ok = $false
  $reason = ''
  if ($op -eq 'activate') {
    for ($i = 0; $i -lt 6; $i++) {
      if ([OSK]::ForceForeground($hw, $true)) { $ok = $true; break }
      if ($i -lt 5) { Start-Sleep -Milliseconds 40 }
    }
    if (-not $ok) { $reason = 'not-foreground' }
  } elseif ($op -eq 'minimize') {
    [void][OSK]::WindowShow($hw, 6)
    Start-Sleep -Milliseconds 25
    $ok = [bool][OSK]::WindowIconic($hw)
    if (-not $ok) { $reason = 'minimize-failed' }
  } elseif ($op -eq 'maximize' -or $op -eq 'restore') {
    $cmd = if ($op -eq 'maximize') { 3 } else { 9 }
    [void][OSK]::WindowShow($hw, $cmd)
    Start-Sleep -Milliseconds 25
    $ok = -not [bool][OSK]::WindowIconic($hw)
    if (-not $ok) { $reason = "$op-failed" }
  } elseif ($op -eq 'move') {
    $placed = [bool][OSK]::WindowMove($hw, $rect[0], $rect[1], $rect[2], $rect[3])
    Start-Sleep -Milliseconds 25
    $actual = @([OSK]::WindowRect($hw))
    $close = $actual.Count -ge 4
    if ($close) {
      for ($i = 0; $i -lt 4; $i++) {
        if ([Math]::Abs([int]$actual[$i] - [int]$rect[$i]) -gt 2) { $close = $false }
      }
    }
    $ok = $placed -and $close
    if (-not $ok) { $reason = if ($placed) { 'rect-adjusted' } else { 'move-failed' } }
  } else {
    $ok = [bool][OSK]::WindowClose($hw)
    if (-not $ok) { $reason = 'close-failed' }
  }
  $info = Get-WindowInfoForHandle $hw
  $out = [ordered]@{
    exists = [bool]$info.exists; visible = [bool]$info.visible; iconic = [bool]$info.iconic
    foreground = [bool]$info.foreground; hwnd = [string]$info.hwnd; title = [string]$info.title
    pid = [int]$info.pid; process = [string]$info.process; exe = [string]$info.exe
    exePath = [string]$info.exePath; rect = @($info.rect | ForEach-Object { [int]$_ }); dpi = [int]$info.dpi
    op = $op; ok = [bool]$ok
  }
  if ($reason) { $out['reason'] = $reason }
  return [pscustomobject]$out
}
