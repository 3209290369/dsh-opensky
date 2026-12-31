# Shortcut discovery, UIA menu scanning, and numbered-item helpers.
function Test-SensitiveField([string]$aid, [string]$label) {
  try { return [OSK]::IsSensitiveField($aid, $label) } catch { return $false }
}

# Scan warming/budget, handle cleanup/registration and the cached-walk fallback
# all run in C# OSK.ScanUiaItems; PowerShell only forwards the arguments.
function Uia-Items([int]$maxNodes, [int]$maxItems, [long]$hwnd, [switch]$NoCache, [int]$BudgetMs = 100, [switch]$Prewarm) {
  return [OSK]::ScanUiaItems([long]$hwnd, $maxNodes, $maxItems, $BudgetMs, [bool](-not $NoCache), [bool]$Prewarm)
}

function Normalize-AccelText([string]$raw) {
  if (-not $raw) { return '' }
  $s = ($raw -replace '\s+', ' ').Trim().Trim('(', ')')
  $s = $s -replace '\s*\+\s*', '+'
  if ($s.EndsWith('++')) { $s = $s.Substring(0, $s.Length - 1) + 'plus' }
  if ($s.Length -lt 1 -or $s.Length -gt 48) { return '' }
  if ($s -notmatch '(?i)^(?:(?:ctrl|control|alt|shift|win|windows|meta)\+)*(?:[a-z0-9,./=\[\]\-;''`\\<>]|f(?:[1-9]|1[0-9]|2[0-4])|delete|enter|escape|tab|space|backspace|home|end|pageup|pagedown|left|right|up|down|insert|printscreen|capslock|numlock|scrolllock|pause|menu|plus|minus)$') { return '' }
  $s = $s -replace '(?i)\b(?:control|ctrl)\b', 'Ctrl'
  $s = $s -replace '(?i)\bwindows\b', 'Win'
  $s = $s -replace '(?i)\bwin\b', 'Win'
  $s = $s -replace '(?i)\balt\b', 'Alt'
  $s = $s -replace '(?i)\bshift\b', 'Shift'
  $s = $s -replace '(?i)\bmeta\b', 'Meta'
  return $s
}

function Get-OpenMenuElements([object]$rootEl, [int]$procId, [long]$fgHwnd, [hashtable]$known) {
  $menus = New-Object System.Collections.ArrayList
  try {
    $cond = New-Object System.Windows.Automation.PropertyCondition(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.ControlType]::Menu)
    $addRoot = {
      param($scopeEl)
      try {
        $first = $scopeEl.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
        if ($null -eq $first) { return }
        $firstOff = $false
        try { $firstOff = [bool]$first.Current.IsOffscreen } catch {}
        $frid = ''
        try { $frid = ($first.GetRuntimeId() -join '.') } catch {}
        if ((-not $firstOff) -and $frid -and (-not $known.ContainsKey($frid))) {
          $known[$frid] = $true
          [void]$menus.Add($first)
          return
        }
        # First match is hidden/known (e.g. a parent menu): look for an onscreen
        # newly opened nested submenu as well.
        foreach ($m in $scopeEl.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)) {
          $off = $false
          try { $off = [bool]$m.Current.IsOffscreen } catch {}
          if ($off) { continue }
          $rid = ''
          try { $rid = ($m.GetRuntimeId() -join '.') } catch {}
          if ($rid -and $known.ContainsKey($rid)) { continue }
          if ($rid) { $known[$rid] = $true }
          [void]$menus.Add($m)
        }
      } catch {}
    }
    & $addRoot $rootEl
    try {
      $pc = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ProcessIdProperty, $procId)
      foreach ($w in [System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $pc)) {
        $wh = 0
        try { $wh = [long]$w.Current.NativeWindowHandle } catch {}
        if ($wh -eq $fgHwnd) { continue }
        try {
          $wr = ($w.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '').ToLower()
          if ($wr -eq 'menu') {
            $off = $false
            try { $off = [bool]$w.Current.IsOffscreen } catch {}
            if (-not $off) {
              $rid = ''
              try { $rid = ($w.GetRuntimeId() -join '.') } catch {}
              if ((-not $rid) -or (-not $known.ContainsKey($rid))) {
                if ($rid) { $known[$rid] = $true }
                [void]$menus.Add($w)
              }
            }
          } else {
            & $addRoot $w
          }
        } catch {}
      }
    } catch {}
  } catch {}
  return $menus
}

function Walk-UiaShortcuts([object]$el, [int]$depth, [hashtable]$ctx) {
  if ($depth -gt 8) { return }
  $child = $null
  try { $child = $ctx.walker.GetFirstChild($el) } catch {}
  while ($null -ne $child) {
    if ($ctx.scanned -ge $ctx.maxNodes -or $ctx.sw.ElapsedMilliseconds -ge $ctx.maxMs) { $ctx.truncated = $true; return }
    if ([long][OSK]::ForegroundLong() -ne $ctx.fgHwnd) { $ctx.truncated = $true; $ctx.stale = $true; return }
    $rid = ''
    try { $rid = ($child.GetRuntimeId() -join '.') } catch {}
    if ($rid -and $ctx.visited.ContainsKey($rid)) {
      try { $child = $ctx.walker.GetNextSibling($child) } catch { $child = $null }
      continue
    }
    if ($rid) { $ctx.visited[$rid] = $true }
    $ctx.scanned = $ctx.scanned + 1
    $role = ''
    $expandedHere = $false
    try {
      $cur = $child.Current
      try { $role = ($cur.ControlType.ProgrammaticName -replace '^ControlType\.', '').ToLower() } catch {}
      $name = ''
      try { $name = [string]$cur.Name } catch {}
      $help = ''
      try { $help = [string]$cur.HelpText } catch {}
      $accel = ''
      try { $accel = [string]$cur.AcceleratorKey } catch {}
      $access = ''
      try { $access = [string]$cur.AccessKey } catch {}
      $display = ($name -replace '\s+', ' ').Trim()
      $keys = Normalize-AccelText $accel
      if (-not $keys -and $name) {
        $rawName = $name
        if ($rawName -match '^(.*?)\t+([^\t]+)$') {
          $k = Normalize-AccelText $Matches[2]
          if ($k) { $keys = $k; $display = ($Matches[1] -replace '\s+', ' ').Trim() }
        }
        if (-not $keys -and $rawName -match '^(.*?)\s*\(([^()]{2,40})\)\s*$') {
          $k = Normalize-AccelText $Matches[2]
          if ($k) { $keys = $k; $display = ($Matches[1] -replace '\s+', ' ').Trim() }
        }
      }
      if (-not $keys -and $help) {
        $h = ($help -replace '\s+', ' ').Trim()
        if ($h -match '^(?:[A-Za-z0-9]+\+)+[A-Za-z0-9]+$|^F(?:[1-9]|1[0-9]|2[0-4])$') { $keys = Normalize-AccelText $h }
      }
      if ($keys -and $role -match '^(menuitem|button|splitbutton|tabitem|listitem)$') {
        $use = $display
        if (-not $use) { $use = ($help -replace '\s+', ' ').Trim() }
        if (-not $use -and $access) { $use = 'menu ' + $access }
        if ($use) {
          if ($use.Length -gt 72) { $use = $use.Substring(0, 72) }
          if ($keys.Length -gt 36) { $keys = $keys.Substring(0, 36) }
          $dedupe = ($keys.ToLowerInvariant() + '|' + $use.ToLowerInvariant())
          if (-not $ctx.seen.ContainsKey($dedupe) -and $ctx.out.Count -lt $ctx.maxItems) {
            $ctx.seen[$dedupe] = $true
            [void]$ctx.out.Add([pscustomobject]@{ keys = $keys; use = $use; role = $role; source = 'uia' })
          } elseif ($ctx.out.Count -ge $ctx.maxItems) {
            $ctx.truncated = $true
          }
        }
      }
      $canExpand = ($role -eq 'menuitem' -or $role -eq 'splitbutton' -or ($role -eq 'button' -and $depth -le 2 -and $access))
      if ($canExpand -and $depth -lt 7 -and $ctx.expanded.Count -lt 24) {
        try {
          $ecp = $child.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
          if ($null -ne $ecp) {
            $st = [string]$ecp.Current.ExpandCollapseState
            if ($st -eq 'Collapsed') {
              $ecp.Expand()
              [void]$ctx.expanded.Add($child)
              $expandedHere = $true
              try {
                Start-Sleep -Milliseconds 50
                # Popup menus may be attached outside the expanded item's subtree
                # (e.g. XAML flyouts); scan every newly opened menu right now,
                # while it is still open, then collapse this item again. Also
                # check the item's own subtree while open for providers that
                # attach submenu children directly to the MenuItem.
                foreach ($m in (Get-OpenMenuElements $ctx.rootEl $ctx.fgPid $ctx.fgHwnd $ctx.menus)) {
                  if ($ctx.sw.ElapsedMilliseconds -lt $ctx.maxMs -and $ctx.scanned -lt $ctx.maxNodes) {
                    Walk-UiaShortcuts $m 0 $ctx
                  }
                }
                if ($ctx.sw.ElapsedMilliseconds -lt $ctx.maxMs -and $ctx.scanned -lt $ctx.maxNodes) {
                  Walk-UiaShortcuts $child 0 $ctx
                }
              } finally {
                try { $ecp.Collapse() } catch {}
              }
            }
          }
        } catch {}
      }
    } catch {}
    $recurse = ($role -match '^(menu|menubar|toolbar|ribbon|tab|tabitem|splitbutton)$') -or
               (($depth -le 2) -and ($role -match '^(pane|group|window|custom)$'))
    if (-not $expandedHere -and $recurse) {
      if ($ctx.sw.ElapsedMilliseconds -lt $ctx.maxMs -and $ctx.scanned -lt $ctx.maxNodes) {
        Walk-UiaShortcuts $child ($depth + 1) $ctx
      }
    }
    try { $child = $ctx.walker.GetNextSibling($child) } catch { $child = $null }
  }
}

# Enumerate visible UIA menu/ribbon accelerators for the foreground (or given)
# window. Collapsed menu items are expanded via ExpandCollapsePattern (never
# via mouse/keyboard) and collapsed again promptly and in finally, under strict
# node/time caps so it cannot stall the live loop.
function Uia-MenuShortcuts([int]$maxNodes, [int]$maxItems, [int]$maxMs, [long]$hwnd) {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $empty = [pscustomobject]@{ shortcuts = @(); scanned = 0; expanded = 0; truncated = $false; stale = $false; ms = 0; _menus = 0 }
  $fgNow = [long]0
  try { $fgNow = [long][OSK]::ForegroundLong() } catch {}
  if ($hwnd -eq 0) { $hwnd = $fgNow }
  if ($hwnd -eq 0) { return $empty }
  if ($fgNow -ne $hwnd) {
    # Only scan the foreground window; expanding menus of another app in the
    # background could mix its accelerators into the requested app's card.
    $empty.stale = $true
    $empty.truncated = $true
    $empty.ms = [int]$sw.ElapsedMilliseconds
    return $empty
  }
  $fgHwnd = $hwnd
  $fgPid = 0
  try { $fgPid = [OSK]::WindowPid($fgHwnd) } catch {}
  $rootEl = $null
  try { $rootEl = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$hwnd) } catch {}
  if ($null -eq $rootEl) { $empty.ms = [int]$sw.ElapsedMilliseconds; return $empty }
  if ($fgPid -le 0) { try { $fgPid = [int]$rootEl.Current.ProcessId } catch {} }
  $ctx = @{
    out = (New-Object System.Collections.ArrayList); seen = @{}; visited = @{}; menus = @{};
    expanded = (New-Object System.Collections.ArrayList);
    scanned = 0; truncated = $false; stale = $false; sw = $sw;
    maxNodes = $maxNodes; maxItems = $maxItems; maxMs = $maxMs;
    fgHwnd = $fgHwnd; fgPid = $fgPid; rootEl = $rootEl;
    walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  }
  try {
    Walk-UiaShortcuts $rootEl 0 $ctx
  } finally {
    for ($i = $ctx.expanded.Count - 1; $i -ge 0; $i--) {
      try {
        $e = $ctx.expanded[$i]
        $p = $e.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
        if ($null -ne $p -and [string]$p.Current.ExpandCollapseState -ne 'Collapsed') { $p.Collapse() }
      } catch {}
    }
  }
  return [pscustomobject]@{
    shortcuts = @($ctx.out); scanned = $ctx.scanned; expanded = $ctx.expanded.Count;
    truncated = $ctx.truncated; stale = $ctx.stale; ms = [int]$sw.ElapsedMilliseconds
  }
}

function Shortcut-Identity([string]$keys) {
  if (-not $keys) { return '' }
  $parts = @($keys -split '\+')
  $mods = @(); $rest = @()
  foreach ($p in $parts) {
    if (-not $p) { return ($keys.ToLowerInvariant()) }
    if ($p -match '^(?i:ctrl|alt|shift|win|meta)$') { $mods += $p.ToLowerInvariant() }
    else { $rest += $p.ToLowerInvariant() }
  }
  if ($rest.Count -eq 0) { return ($keys.ToLowerInvariant()) }
  $ordered = @()
  foreach ($m in @('ctrl', 'alt', 'shift', 'win', 'meta')) {
    if ($mods -contains $m) { $ordered += $m }
  }
  return ((@($ordered) + @($rest)) -join '+')
}

# Combined shortcut discovery: UIA menu/ribbon walk plus the MSAA fallback
# lane for legacy Win32/WinForms apps. Both lanes are bounded (MSAA gets a
# short slice and never expands UI; UIA keeps its existing node/time budget).
# Duplicate chords keep the UIA record because it usually has a cleaner label.
function Shortcut-Scan([int]$maxNodes, [int]$maxItems, [int]$maxMs, [long]$hwnd) {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $empty = [pscustomobject]@{
    shortcuts = @(); scanned = 0; expanded = 0; truncated = $false; stale = $false;
    ms = 0; msaa = 0; sources = @()
  }
  $fgNow = [long]0
  try { $fgNow = [long][OSK]::ForegroundLong() } catch {}
  if ($hwnd -eq 0) { $hwnd = $fgNow }
  if ($hwnd -eq 0) { return $empty }
  if ($fgNow -ne $hwnd) {
    $empty.stale = $true
    $empty.truncated = $true
    $empty.ms = [int]$sw.ElapsedMilliseconds
    return $empty
  }
  $msaaItems = New-Object System.Collections.ArrayList
  $msaaSeen = @{}
  $msaa = $null
  $msaaMs = [Math]::Min(300, [Math]::Max(100, [int]($maxMs / 5)))
  $msaaNodes = [Math]::Min(400, $maxNodes)
  try { $msaa = [OSK]::ScanMsaaShortcuts([long]$hwnd, [int]$msaaNodes, [int]$maxItems, [int]$msaaMs) } catch {}
  if ($null -ne $msaa -and $msaa.stale) {
    $empty.stale = $true
    $empty.ms = [int]$sw.ElapsedMilliseconds
    return $empty
  }
  if ($null -ne $msaa -and $null -ne $msaa.shortcuts) {
    foreach ($s in @($msaa.shortcuts)) {
      if ($null -eq $s) { continue }
      $k = Normalize-AccelText ([string]$s.keys)
      if (-not $k) { continue }
      if ($k.Length -gt 36) { $k = $k.Substring(0, 36) }
      $use = ([string]$s.use -replace '\s+', ' ').Trim()
      if (-not $use) { $use = 'keyboard shortcut' }
      if ($use.Length -gt 72) { $use = $use.Substring(0, 72) }
      $id = Shortcut-Identity $k
      if (-not $id -or $msaaSeen.ContainsKey($id)) { continue }
      $msaaSeen[$id] = $true
      [void]$msaaItems.Add([pscustomobject]@{
        keys = $k; use = $use; role = [string]$s.role; source = 'msaa'
      })
      if ($msaaItems.Count -ge $maxItems) { break }
    }
  }
  $uia = Uia-MenuShortcuts $maxNodes $maxItems $maxMs $hwnd
  if ($uia.stale) {
    $empty.stale = $true
    $empty.truncated = $true
    $empty.scanned = [int]$uia.scanned + $(if ($msaa) { [int]$msaa.scanned } else { 0 })
    $empty.expanded = [int]$uia.expanded
    $empty.ms = [int]$sw.ElapsedMilliseconds
    return $empty
  }
  $out = New-Object System.Collections.ArrayList
  $seen = @{}
  foreach ($s in @($uia.shortcuts)) {
    if ($null -eq $s) { continue }
    $k = [string]$s.keys
    $id = Shortcut-Identity $k
    if (-not $id -or $seen.ContainsKey($id)) { continue }
    $seen[$id] = $true
    $src = [string]$s.source
    if (-not $src) { $src = 'uia' }
    [void]$out.Add([pscustomobject]@{ keys = $k; use = [string]$s.use; role = [string]$s.role; source = $src })
    if ($out.Count -ge $maxItems) { break }
  }
  $msaaAdded = 0
  foreach ($s in $msaaItems) {
    if ($out.Count -ge $maxItems) { break }
    $id = Shortcut-Identity ([string]$s.keys)
    if (-not $id -or $seen.ContainsKey($id)) { continue }
    $seen[$id] = $true
    [void]$out.Add($s)
    $msaaAdded++
  }
  $sources = @()
  if (@($uia.shortcuts).Count -gt 0) { $sources += 'uia' }
  if ($msaaAdded -gt 0) { $sources += 'msaa' }
  return [pscustomobject]@{
    shortcuts = @($out)
    scanned = [int]$uia.scanned + $(if ($msaa) { [int]$msaa.scanned } else { 0 })
    expanded = [int]$uia.expanded
    truncated = [bool]$uia.truncated -or [bool]$(if ($msaa) { [bool]$msaa.truncated } else { $false }) -or ($out.Count -ge $maxItems)
    stale = $false
    ms = [int]$sw.ElapsedMilliseconds
    msaa = $msaaAdded
    sources = @($sources)
  }
}

# Build the numbered Set-of-Mark list for a live snapshot: named, reasonable-size
# controls inside the captured area, de-duplicated by label + coarse position,
# preferring InvokePattern-capable controls.
