# JSON-line request dispatcher, one-shot shortcut mode, and main loop.
function Handle-Request($req) {
  switch ($req.action) {
    'info' {
      $fg = Get-ForegroundInfo
      $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $c = [OSK]::Cursor()
      $mon = @(Get-MonitorList)
      return [pscustomobject]@{
        screen = [pscustomobject]@{ left = $b.X; top = $b.Y; width = $b.Width; height = $b.Height }
        primary = [pscustomobject]@{ left = $b.X; top = $b.Y; width = $b.Width; height = $b.Height }
        virtualScreen = (Get-VirtualScreenRect)
        monitors = $mon
        cursor = [pscustomobject]@{ x = $c[0]; y = $c[1] }
        foreground = $fg
      }
    }
    'window' {
      $hw = [long]0
      $hwSpecified = $false
      if ($null -ne $req.hwnd) {
        $rawHw = ([string]$req.hwnd).Trim()
        if ($rawHw -ne '') {
          $hwSpecified = $true
          $tmp = [long]0
          if ([long]::TryParse($rawHw, [ref]$tmp) -and $tmp -gt 0) { $hw = $tmp }
        }
      }
      $wantPid = 0
      if ($null -ne $req.pid) { try { $wantPid = [int]$req.pid } catch { $wantPid = 0 } }
      $wantTitle = ''
      if ($null -ne $req.title) { $wantTitle = ([string]$req.title).Trim() }
      if (-not $hwSpecified -and $wantPid -le 0 -and -not $wantTitle) {
        return [pscustomobject]@{
          exists = $false; visible = $false; iconic = $false; foreground = $false
          hwnd = '0'; title = ''; pid = 0; process = ''; exe = ''; exePath = ''
          rect = @(0, 0, 0, 0); dpi = 0; reason = 'empty-target'
        }
      }
      if ($hwSpecified -and $hw -le 0) {
        return [pscustomobject]@{
          exists = $false; visible = $false; iconic = $false; foreground = $false
          hwnd = ([string]$req.hwnd); title = ''; pid = 0; process = ''; exe = ''; exePath = ''
          rect = @(0, 0, 0, 0); dpi = 0; reason = 'invalid-hwnd'
        }
      }
      if ($hw -eq 0) {
        try { $hw = [OSK]::FindWindow($wantPid, $wantTitle) } catch { $hw = 0 }
      }
      if ($hw -eq 0) {
        return [pscustomobject]@{
          exists = $false; visible = $false; iconic = $false; foreground = $false
          hwnd = '0'; title = ''; pid = 0; process = ''; exe = ''; exePath = ''
          rect = @(0, 0, 0, 0); dpi = 0; reason = 'not-found'
        }
      }
      $info = Get-WindowInfoForHandle $hw
      if (-not $info.exists) { return $info }
      if ($wantPid -gt 0 -and [int]$info.pid -ne $wantPid) {
        return [pscustomobject]@{
          exists = $false; visible = $false; iconic = [bool]$info.iconic; foreground = $false
          hwnd = "$hw"; title = [string]$info.title; pid = [int]$info.pid; process = [string]$info.process
          exe = [string]$info.exe; exePath = [string]$info.exePath; rect = $info.rect; dpi = [int]$info.dpi
          reason = 'pid-mismatch'
        }
      }
      if ($wantTitle) {
        $okTitle = $false
        try { $okTitle = ([string]$info.title).IndexOf($wantTitle, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 } catch {}
        if (-not $okTitle) {
          return [pscustomobject]@{
            exists = $false; visible = $false; iconic = [bool]$info.iconic; foreground = $false
            hwnd = "$hw"; title = [string]$info.title; pid = [int]$info.pid; process = [string]$info.process
            exe = [string]$info.exe; exePath = [string]$info.exePath; rect = $info.rect; dpi = [int]$info.dpi
            reason = 'title-mismatch'
          }
        }
      }
      return $info
    }
    'listwindows' {
      $text = ''
      if ($null -ne $req.text) { $text = [string]$req.text }
      $limit = 40
      if ($null -ne $req.limit) { try { $limit = [int]$req.limit } catch { $limit = 40 } }
      return Get-VisibleWindowList $text $limit
    }
    'windowctl' { return Invoke-WindowControl $req }
    'cursor' { $c = [OSK]::Cursor(); return [pscustomobject]@{ x = $c[0]; y = $c[1] } }
    'windowat' {
      $wx = [int]$req.x; $wy = [int]$req.y
      $wh = [long][OSK]::WindowAt($wx, $wy)
      return [pscustomobject]@{ hwnd = "$wh"; x = $wx; y = $wy }
    }
    'move' { if ($req.dry) { return $true }; [OSK]::MoveTo([int]$req.x, [int]$req.y); return $true }
    'click' {
      $right = [bool]$req.right; if ($null -eq $req.right) { $right = $false }
      $count = 1; if ($req.count) { $count = [int]$req.count }
      if ($req.dry) { return $true }
      if ($null -ne $req.x -and $null -ne $req.y) { [OSK]::Click([int]$req.x, [int]$req.y, $right, $count) }
      else { $c = [OSK]::Cursor(); [OSK]::Click($c[0], $c[1], $right, $count) }
      return $true
    }
    'scroll' {
      if ($req.dry) { return $true }
      # The wheel is delivered to whatever is under the pointer. Move to the
      # requested (x,y) first so a scroll aimed at the message area never ends
      # up scrolling the sidebar / conversation history list.
      if ($null -ne $req.x -and $null -ne $req.y) { [OSK]::MoveTo([int]$req.x, [int]$req.y) }
      [OSK]::Scroll([int]$req.dy); return $true
    }
    'press' {
      $vks = New-Object 'System.Collections.Generic.List[int]'
      foreach ($part in @($req.vks)) { $vks.Add([int]$part) }
      if ($req.dry) { return $true }
      $repeat = 1; if ($req.repeat) { $repeat = [int]$req.repeat }
      $hold = 0; if ($req.hold) { $hold = [int]$req.hold }
      [OSK]::KeyChordEx($vks.ToArray(), $repeat, $hold); return $true
    }
    'drag' { if ($req.dry) { return $true }; [OSK]::DragPath([int]$req.x1, [int]$req.y1, [int]$req.x2, [int]$req.y2); return $true }
    'activity' {
      $c = [OSK]::Cursor()
      return [pscustomobject]@{ cursor = [pscustomobject]@{ x = $c[0]; y = $c[1] }; idle = [long][OSK]::IdleMs() }
    }
    'appwindows' {
      $handles = @([OSK]::AppWindows([bool]$req.calculator))
      $result = @{ handles = $handles }
      if ($req.includeForeground) { $result.foreground = Get-ForegroundInfo }
      return $result
    }
    'focusapp' {
      $target = [long]$req.hwnd
      $source = [long]$req.source
      if ([OSK]::AppWindows([bool]$req.calculator) -notcontains $target -or [OSK]::WindowPid($target) -ne [int]$req.pid) { return 'lost' }
      if (!$source -or [OSK]::WindowPid($source) -ne [int]$req.sourcePid -or [OSK]::ForegroundLong() -ne $source) { return 'changed' }
      if ([OSK]::ForceForeground($target, $false)) { return 'activated' }
      return 'pending'
    }
    'activate' { return [OSK]::Activate([long]$req.hwnd) }
    'crop' {
      $size = [OSK]::CropPng([string]$req.png, [string]$req.out, [int]$req.x, [int]$req.y, [int]$req.w, [int]$req.h)
      return [pscustomobject]@{ size = $size }
    }
    'record' {
      $info = [OSK]::RecordGif([string]$req.out, [int]$req.seconds, [int]$req.fps, [int]$req.maxEdge)
      return [pscustomobject]@{ info = $info }
    }
    'type' { if ($req.dry) { return $true }; [OSK]::TypeText([string]$req.text); return $true }
    'foreground' {
      return (Get-ForegroundInfo)
    }
    'state' {
      $withMark = [bool]$req.mark
      $withUia = $true
      if ($null -ne $req.uia) { $withUia = [bool]$req.uia }
      # Read the foreground once and scan UIA against that exact HWND: reading
      # fg and then scanning the unnamed foreground could pair one window's
      # geometry/title with another window's controls if focus changes between
      # the two calls.
      $fg = Get-ForegroundInfo
      $hwnd = 0
      try { $hwnd = [long]$fg.hwnd } catch {}
      $mk = $null
      $markArgs = $null
      $markStarted = $false
      $markDone = $false
      if ($withMark) {
        if ($null -ne $req.markRect -and @($req.markRect).Count -ge 4) {
          $markArgs = @([int]$req.markRect[0], [int]$req.markRect[1], [int]$req.markRect[2], [int]$req.markRect[3])
        } elseif ($null -ne $req.monitor) {
          $mon = Resolve-MonitorSpec $req.monitor $fg
          $markArgs = @([int]$mon.left, [int]$mon.top, [int]$mon.width, [int]$mon.height)
        } else {
          $mb = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
          $markArgs = @([int]$mb.X, [int]$mb.Y, [int]$mb.Width, [int]$mb.Height)
        }
        # Capture on a worker thread while focus/UIA are scanned below.
        try { [OSK]::MarkStart($markArgs[0], $markArgs[1], $markArgs[2], $markArgs[3]); $markStarted = $true } catch {}
      }
      try {
        $field = Get-FocusedFieldInfo $hwnd
        $maxNodes = 320; if ($req.maxNodes) { $maxNodes = [int]$req.maxNodes }
        $maxItems = 64; if ($req.maxItems) { $maxItems = [int]$req.maxItems }
        $items = @()
        if ($withUia) { $items = @(Uia-Items $maxNodes $maxItems $hwnd -BudgetMs 160) }
        if ($markArgs) {
          $markDone = $true
          $m = $null
          try { $m = [OSK]::MarkFinish() } catch {}
          if ($null -eq $m) {
            try { $m = [OSK]::MarkScreenRect($markArgs[0], $markArgs[1], $markArgs[2], $markArgs[3]) } catch {}
          }
          if ($null -ne $m) {
            $mk = [pscustomobject]@{ left = $m[0]; top = $m[1]; width = $m[2]; height = $m[3] }
            try { [OSK]::SaveBeforeMark() } catch {}
          }
        }
        $result = @{
          foreground = $fg
          focus = [pscustomobject]@{ hwnd = "$hwnd"; rect = [OSK]::WindowRect($hwnd); field = $field }
          items = $items
          mark = $mk
        }
        if ($req.verifyForeground) { $result['verifiedForeground'] = Get-ForegroundInfo }
        return [pscustomobject]$result
      } finally {
        if ($markStarted -and -not $markDone) {
          $markDone = $true
          try { [void][OSK]::MarkFinish() } catch {}
        }
      }
    }
    'capture' {
      if ($null -ne $req.rect -and @($req.rect).Count -ge 4) {
        $cx = [int]$req.rect[0]; $cy = [int]$req.rect[1]; $cw = [int]$req.rect[2]; $ch = [int]$req.rect[3]
      } elseif ($null -ne $req.monitor) {
        $mon = Resolve-MonitorSpec $req.monitor (Get-ForegroundInfo)
        $cx = [int]$mon.left; $cy = [int]$mon.top; $cw = [int]$mon.width; $ch = [int]$mon.height
      } else {
        $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
        $cx = [int]$b.X; $cy = [int]$b.Y; $cw = [int]$b.Width; $ch = [int]$b.Height
      }
      [OSK]::SaveCapturePng($cx, $cy, $cw, $ch, $cw, $ch, [string]$req.file)
      return [pscustomobject]@{ left = $cx; top = $cy; width = $cw; height = $ch }
    }
    'mark' {
      $r = $null
      if ($null -ne $req.rect -and @($req.rect).Count -ge 4) {
        $r = [OSK]::MarkScreenRect([int]$req.rect[0], [int]$req.rect[1], [int]$req.rect[2], [int]$req.rect[3])
      } elseif ($null -ne $req.monitor) {
        $mon = Resolve-MonitorSpec $req.monitor (Get-ForegroundInfo)
        $r = [OSK]::MarkScreenRect($mon.left, $mon.top, $mon.width, $mon.height)
      } else {
        $r = [OSK]::MarkScreen()
      }
      if ($req.before) { try { [OSK]::SaveBeforeMark() } catch {} }
      return [pscustomobject]@{ left = $r[0]; top = $r[1]; width = $r[2]; height = $r[3] }
    }
    'diffmark' {
      $rx = 0; $ry = 0; $rw = 0; $rh = 0
      if ($null -ne $req.rect) {
        $rx = [int]$req.rect[0]; $ry = [int]$req.rect[1]; $rw = [int]$req.rect[2]; $rh = [int]$req.rect[3]
        # An explicit empty/invalid rect is not a request for the whole mark.
        if ($rw -le 0 -or $rh -le 0) { return [pscustomobject]@{ mismatch = $false; changed = 0; total = 1 } }
      }
      $r = [OSK]::DiffMarkRegion($rx, $ry, $rw, $rh)
      if ($r -eq 'nomark') { return [pscustomobject]@{ nomark = $true } }
      if ($r -eq 'size-mismatch') { return [pscustomobject]@{ mismatch = $true; changed = 1; total = 1 } }
      $parts = $r.Split(',')
      return [pscustomobject]@{ mismatch = $false; changed = [long]$parts[0]; total = [long]$parts[1] }
    }
    'diffmark2' {
      $rx = 0; $ry = 0; $rw = 0; $rh = 0
      if ($null -ne $req.rect) {
        $rx = [int]$req.rect[0]; $ry = [int]$req.rect[1]; $rw = [int]$req.rect[2]; $rh = [int]$req.rect[3]
        # Same rule as 'diffmark': an explicit empty/invalid rect must not be
        # treated as a whole-mark request for the target region.
        if ($rw -le 0 -or $rh -le 0) {
          return [pscustomobject]@{ mismatch = $false; changed = 0; total = 1; target = [pscustomobject]@{ mismatch = $false; changed = 0; total = 1 } }
        }
      }
      $r = [OSK]::DiffMarkBoth($rx, $ry, $rw, $rh)
      if ($r -eq 'nomark') { return [pscustomobject]@{ nomark = $true } }
      if ($r -eq 'size-mismatch') {
        return [pscustomobject]@{ mismatch = $true; changed = 1; total = 1; target = [pscustomobject]@{ mismatch = $true; changed = 1; total = 1 } }
      }
      $parts = $r.Split(',')
      return [pscustomobject]@{
        mismatch = $false; changed = [long]$parts[0]; total = [long]$parts[1];
        target = [pscustomobject]@{ mismatch = $false; changed = [long]$parts[2]; total = [long]$parts[3] }
      }
    }
    'zoom' {
      $rx = 0; $ry = 0; $rw = 0; $rh = 0
      if ($null -ne $req.rect) { $rx = [int]$req.rect[0]; $ry = [int]$req.rect[1]; $rw = [int]$req.rect[2]; $rh = [int]$req.rect[3] }
      $zMax = 1024; if ($req.maxEdge) { $zMax = [int]$req.maxEdge }
      $zQ = 88; if ($req.quality) { $zQ = [int]$req.quality }
      $s = [OSK]::ZoomJpeg($rx, $ry, $rw, $rh, $zMax, $zQ)
      $p = $s.Split(',', 3)
      return [pscustomobject]@{ jpeg = $p[2]; width = [int]$p[0]; height = [int]$p[1]; bytes = $p[2].Length }
    }
    'settleSample' {
      $fg = Get-ForegroundInfo
      $mon = Resolve-MonitorSpec $req.monitor $fg
      $sx = [int]$mon.left; $sy = [int]$mon.top; $sw = [int]$mon.width; $sh = [int]$mon.height
      # Optional crop mirrors snap's capture-rect choice so windowed-app
      # settling samples (and can hand off) the exact region the next
      # snapshot will show instead of the entire monitor.
      if ($req.crop) {
        $cropReq = Resolve-CaptureRequest $req
        $cropMode = $cropReq.mode
        $cap = Get-CaptureRect $fg $cropMode $mon
        $sx = [int]$cap.x; $sy = [int]$cap.y; $sw = [int]$cap.w; $sh = [int]$cap.h
      }
      $sample = [OSK]::SettleSample($sx, $sy, $sw, $sh)
      $script:settleOwner = [pscustomobject]@{
        hwnd = [string]$fg.hwnd; pid = [int]$fg.pid; process = [string]$fg.process
        rect = (@($fg.rect) -join ','); dpi = [int]$fg.dpi
      }
      return ([string]$fg.hwnd + ':' + $sample)
    }
    'snap' {
      $tm = $null
      if ($req.timings) { $tm = [System.Diagnostics.Stopwatch]::StartNew() }
      $maxEdge = 1024; if ($req.maxEdge) { $maxEdge = [int]$req.maxEdge }
      $quality = 68; if ($req.quality) { $quality = [int]$req.quality }
      $fgSnap = Get-ForegroundInfo
      $mon = Resolve-MonitorSpec $req.monitor $fgSnap
      if ($tm) { $tm.Stop(); $tms = @{ prep = $tm.ElapsedMilliseconds }; $tm.Restart() }
      $mons = @($mon.monitors)
      $monOut = [pscustomobject]@{
        index = [int]$mon.index; name = [string]$mon.name; primary = [bool]$mon.primary; mode = [string]$mon.mode
        left = [int]$mon.left; top = [int]$mon.top; width = [int]$mon.width; height = [int]$mon.height
      }
      if ($req.numbers) {
        $cropReq = Resolve-CaptureRequest $req
        $cropMode = $cropReq.mode
        # "auto" crop follows the implicit foreground monitor. When the caller
        # explicitly asks for a monitor (primary/all/1..N), show that whole
        # region instead of silently cropping it to the foreground window.
        $explicitMon = $cropReq.explicitMon
        $mraw = $cropReq.mraw
        $cap = Get-CaptureRect $fgSnap $cropMode $mon
        # Capture on a worker thread; UIA scan below runs concurrently on this thread.
        $adopted = $false
        $wantBD = [bool]$req.beforeDiff
        $wantSettle = [bool]$req.settleCheck
        $brx = 0; $bry = 0; $brw = 0; $brh = 0
        if ($wantBD -and $null -ne $req.beforeTarget -and @($req.beforeTarget).Count -ge 4) {
          $brx = [int]$req.beforeTarget[0]; $bry = [int]$req.beforeTarget[1]
          $brw = [int]$req.beforeTarget[2]; $brh = [int]$req.beforeTarget[3]
        }
        if ($req.reuseSample) {
          if (Test-SettleOwner $fgSnap) {
            try { $adopted = [OSK]::SnapAdoptSample([int]$cap.x, [int]$cap.y, [int]$cap.w, [int]$cap.h, $maxEdge, $wantBD, $brx, $bry, $brw, $brh, $wantSettle) } catch { $adopted = $false }
          }
        }
        if (-not $adopted) { [OSK]::SnapStart([int]$cap.x, [int]$cap.y, [int]$cap.w, [int]$cap.h, $maxEdge, $wantBD, $brx, $bry, $brw, $brh, $wantSettle) }
        if ($tm) { $tm.Stop(); $tms.start = $tm.ElapsedMilliseconds; $tm.Restart() }
        $prevList = @()
        if ($null -ne $req.prevItems) { $prevList = @($req.prevItems) }
        $reuse = $req.reuse
        # Always rescan UIA so focus/name/enabled changes are not missed by the
        # screenshot reuse check; reuse now only skips JPEG rendering/attachment.
        # Explicit monitor/all captures also scan visible windows intersecting
        # the capture rect, so controls on another monitor are numbered too.
        # "primary"/"main" skips the extra UIA pass only when the foreground
        # window already lives on that same primary monitor; if the foreground
        # window is on a secondary display the primary capture still needs
        # controls from the windows visible there.
        $skipPrimaryExtras = $false
        if ($explicitMon -and ($mraw -eq 'primary' -or $mraw -eq 'main')) {
          try {
            $fgMon = Resolve-MonitorSpec 'fg' $fgSnap
            if ([int]$fgMon.index -eq [int]$mon.index) { $skipPrimaryExtras = $true }
          } catch {}
        }
        $extraHwnds = @()
        if ($explicitMon -and -not $skipPrimaryExtras) {
          try {
            $extraHwnds = @([OSK]::WindowsInRect([int]$cap.x, [int]$cap.y, [int]$cap.w, [int]$cap.h) |
              Where-Object { $_ -and ([long]$_) -ne [long]$fgSnap.hwnd })
          } catch { $extraHwnds = @() }
        }
        if (@($extraHwnds).Count -eq 0) {
          $items = @([OSK]::ScanNumberedItemsSingle([long]$fgSnap.hwnd, 30, [int]$cap.x, [int]$cap.y, [int]$cap.w, [int]$cap.h, 100, $false))
        } else {
          $items = @(Get-NumberedItems 30 $cap ([long]$fgSnap.hwnd) $extraHwnds)
        }
        $items = @([OSK]::AssignStableIds($items, $prevList))
        if ($tm) { $tm.Stop(); $tms.uia = $tm.ElapsedMilliseconds; $tm.Restart() }
        $vis = ''
        $pixelHash = ''
        try {
          $hashes = [OSK]::SnapPendingHashes()
          if ($hashes.StartsWith('err:')) { $vis = $hashes; $pixelHash = $hashes }
          else {
            $hp = $hashes.Split('|')
            if ($hp.Length -ge 3) { $vis = $hp[0]; $pixelHash = $hp[1] + '-' + $hp[2] }
          }
        } catch {}
        $beforeDiffOut = $null
        if ($wantBD) {
          $bd = ''
          try { $bd = [string][OSK]::SnapPendingBeforeDiff() } catch { $bd = 'nomark' }
          if ($bd -eq 'mismatch') {
            $beforeDiffOut = [pscustomobject]@{ mismatch = $true; changed = 1; total = 1; target = [pscustomobject]@{ mismatch = $true; changed = 1; total = 1 } }
          } elseif ($bd -and $bd -ne 'nomark') {
            $bp = $bd.Split(',')
            if ($bp.Length -ge 4) {
              $beforeDiffOut = [pscustomobject]@{
                mismatch = $false; changed = [long]$bp[0]; total = [long]$bp[1]
                target = [pscustomobject]@{ mismatch = $false; changed = [long]$bp[2]; total = [long]$bp[3] }
              }
            }
          }
        }
        $itemsSig = [OSK]::ItemSignature($items)
        $settleDiffOut = $null
        if ($wantSettle) {
          $sd = ''
          try { $sd = [string][OSK]::SnapPendingSettleDiff() } catch { $sd = 'nomark' }
          if ($sd -eq 'mismatch') {
            $settleDiffOut = [pscustomobject]@{ mismatch = $true; changed = 1; total = 1 }
          } elseif ($sd -and $sd -ne 'nomark') {
            $sp = $sd.Split(',')
            if ($sp.Length -ge 2) {
              $settleDiffOut = [pscustomobject]@{ mismatch = $false; changed = [long]$sp[0]; total = [long]$sp[1] }
            }
          }
        }
        if ($tm) { $tm.Stop(); $tms.hash = $tm.ElapsedMilliseconds; $tm.Restart() }
        $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
        $nw = [int]$cap.w; $nh = [int]$cap.h
        if ([Math]::Max($nw, $nh) -gt $maxEdge) {
          $sc = [double]$maxEdge / [Math]::Max($nw, $nh)
          $nw = [Math]::Max(2, [int][Math]::Round([int]$cap.w * $sc))
          $nh = [Math]::Max(2, [int][Math]::Round([int]$cap.h * $sc))
        }
        $unchanged = $false
        if ($null -ne $reuse -and $reuse) {
          $rc = $reuse.capture
          if ($null -ne $rc -and [int]$rc.x -eq [int]$cap.x -and [int]$rc.y -eq [int]$cap.y -and [int]$rc.w -eq [int]$cap.w -and [int]$rc.h -eq [int]$cap.h -and
              $pixelHash -and (-not $pixelHash.StartsWith('err:')) -and [string]$reuse.pixelHash -eq $pixelHash -and
              [string]$reuse.visualHash -eq $vis -and [string]$reuse.itemsSig -eq $itemsSig -and
              ([string]$reuse.maxEdge -eq "$maxEdge") -and ([string]$reuse.quality -eq "$quality") -and
              [string]$reuse.hwnd -eq "$($fgSnap.hwnd)" -and [string]$reuse.title -eq [string]$fgSnap.title -and
              ([string]$reuse.monitorIndex -eq '' -or [int]$reuse.monitorIndex -eq [int]$mon.index)) {
            $unchanged = $true
          }
        }
        $jpeg = ''; $bytes = 0
        if ($unchanged) {
          [OSK]::SnapPendingClear()
        } else {
          $rendered = [OSK]::SnapPendingJpegOut($maxEdge, $quality, $items)
          if ($null -ne $rendered.error) {
            $fb = [OSK]::SnapJpegMarkedOut([int]$cap.x, [int]$cap.y, [int]$cap.w, [int]$cap.h, $maxEdge, $quality, $items)
            $jpeg = [string]$fb.jpeg; $bytes = [int]$fb.bytes
          } else {
            $nw = [int]$rendered.width; $nh = [int]$rendered.height
            $jpeg = [string]$rendered.jpeg; $bytes = [int]$rendered.bytes
          }
        }
        $out = [pscustomobject]@{
          jpeg = $jpeg; bytes = $bytes; unchanged = $unchanged;
          items = @($items); itemsSig = $itemsSig; visualHash = $vis; pixelHash = $pixelHash;
          capture = $cap;
          screen = [pscustomobject]@{ left = $b.X; top = $b.Y; width = $b.Width; height = $b.Height };
          monitor = $monOut; monitors = $mons; virtualScreen = (Get-VirtualScreenRect);
          scaled = [pscustomobject]@{ width = $nw; height = $nh };
          foreground = $fgSnap
        }
        if ($null -ne $beforeDiffOut) { $out | Add-Member -NotePropertyName beforeDiff -NotePropertyValue $beforeDiffOut }
        if ($null -ne $settleDiffOut) { $out | Add-Member -NotePropertyName settleDiff -NotePropertyValue $settleDiffOut }
        if ($tm) {
          $tm.Stop(); $tms.render = $tm.ElapsedMilliseconds
          $out | Add-Member -NotePropertyName timings -NotePropertyValue $tms
        }
        return $out
      }
      if (@($req.rect).Count -ge 4) {
        $cr = [OSK]::ClampRect([int]$req.rect[0], [int]$req.rect[1], [int]$req.rect[2], [int]$req.rect[3])
        $cx = [int]$cr[0]; $cy = [int]$cr[1]
        $cw = [Math]::Max(1, [int]$cr[2]); $ch = [Math]::Max(1, [int]$cr[3])
        $bytes = [OSK]::SnapJpegRect($cx, $cy, $cw, $ch, $maxEdge, $quality)
        $cap = [pscustomobject]@{ x = $cx; y = $cy; w = $cw; h = $ch; mode = 'rect' }
        $nw = $cw; $nh = $ch
      } else {
        $bytes = [OSK]::SnapJpegRect([int]$mon.left, [int]$mon.top, [int]$mon.width, [int]$mon.height, $maxEdge, $quality)
        $cap = [pscustomobject]@{ x = [int]$mon.left; y = [int]$mon.top; w = [int]$mon.width; h = [int]$mon.height; mode = 'full' }
        $nw = [int]$mon.width; $nh = [int]$mon.height
      }
      $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      if ([Math]::Max($nw, $nh) -gt $maxEdge) {
        $sc = [double]$maxEdge / [Math]::Max($nw, $nh)
        $nw = [Math]::Max(2, [int][Math]::Round($nw * $sc))
        $nh = [Math]::Max(2, [int][Math]::Round($nh * $sc))
      }
      return [pscustomobject]@{
        jpeg = [Convert]::ToBase64String($bytes); bytes = $bytes.Length;
        capture = $cap;
        screen = [pscustomobject]@{ left = $b.X; top = $b.Y; width = $b.Width; height = $b.Height };
        monitor = $monOut; monitors = $mons; virtualScreen = (Get-VirtualScreenRect);
        scaled = [pscustomobject]@{ width = $nw; height = $nh };
        foreground = $fgSnap
      }
    }
    'jpeg' {
      $size = [OSK]::SaveJpeg([string]$req.png, [string]$req.out, [int]$req.maxEdge, [long]$req.quality)
      return [pscustomobject]@{ size = $size }
    }
    'compare' {
      $rx = 0; $ry = 0; $rw = 0; $rh = 0
      if ($null -ne $req.rect) { $rx = [int]$req.rect[0]; $ry = [int]$req.rect[1]; $rw = [int]$req.rect[2]; $rh = [int]$req.rect[3] }
      $r = [OSK]::DiffPng([string]$req.a, [string]$req.b, $rx, $ry, $rw, $rh)
      if ($r -eq 'size-mismatch') { return [pscustomobject]@{ mismatch = $true; changed = 1; total = 1 } }
      $parts = $r.Split(',')
      return [pscustomobject]@{ mismatch = $false; changed = [long]$parts[0]; total = [long]$parts[1] }
    }
    'warm' {
      # Start the throwaway full-screen capture first so its worker thread
      # (capture + hashes) overlaps with UIA/numbered-item warming below.
      $warmRect = $null
      try {
        $warmRect = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
        [OSK]::SnapStart([int]$warmRect.X, [int]$warmRect.Y, [int]$warmRect.Width, [int]$warmRect.Height)
      } catch { $warmRect = $null }
      # Pre-initialize foreground/monitor resolution, UIAutomation, numbered
      # item filtering and signature hashing in the background so the first
      # live snapshot avoids the ~300 ms cold code paths while keeping its
      # unbudgeted first-scan allowance.
      try {
        $fg = Get-ForegroundInfo
        [void](Resolve-MonitorSpec 'auto' $fg)
        $warmItems = @(Get-NumberedItems 30 $null ([long]$fg.hwnd) @() -Prewarm)
        [void][OSK]::AssignStableIds($warmItems, $null)
        [void][OSK]::ItemSignature($warmItems)
      } catch {}
      # Finish the throwaway render so the first real snapshot skips GDI+,
      # JPEG codec and badge font cold starts too.
      if ($null -ne $warmRect) {
        try {
          [void][OSK]::SnapPendingHashes()
          [void][OSK]::SnapPendingJpeg(900, 68, [int[]]@([int]$warmRect.X), [int[]]@([int]$warmRect.Y), [int[]]@(100), [int[]]@(60), [int[]]@(1))
        } catch {}
      }
      # Warm the settle-sample path on the foreground's auto crop so the first
      # live action does not pay DIB allocation and first-capture cold costs.
      try {
        $sfg = Get-ForegroundInfo
        $smon = Resolve-MonitorSpec 'auto' $sfg
        $scap = Get-CaptureRect $sfg 'auto' $smon
        [OSK]::WarmSettleSample([int]$scap.x, [int]$scap.y, [int]$scap.w, [int]$scap.h)
      } catch {}
      return $true
    }
    'uia' {
      $maxNodes = 400; if ($req.maxNodes) { $maxNodes = [int]$req.maxNodes }
      $maxItems = 48; if ($req.maxItems) { $maxItems = [int]$req.maxItems }
      $hwnd = [long]0; if ($req.hwnd) { $hwnd = [long]$req.hwnd }
      $budgetMs = 350; if ($req.budgetMs) { $budgetMs = [int]$req.budgetMs }
      if ($budgetMs -lt 1) { $budgetMs = 1 }; if ($budgetMs -gt 5000) { $budgetMs = 5000 }
      $items = Uia-Items $maxNodes $maxItems $hwnd -NoCache:([bool]$req.nocache) -BudgetMs $budgetMs
      return [pscustomobject]@{ items = @($items) }
    }
    'shortcuts' {
      $maxNodes = 600; if ($req.maxNodes) { $maxNodes = [int]$req.maxNodes }
      $maxItems = 160; if ($req.maxItems) { $maxItems = [int]$req.maxItems }
      $maxMs = 1500; if ($req.maxMs) { $maxMs = [int]$req.maxMs }
      if ($maxNodes -lt 20) { $maxNodes = 20 }; if ($maxNodes -gt 2000) { $maxNodes = 2000 }
      if ($maxItems -lt 1) { $maxItems = 1 }; if ($maxItems -gt 500) { $maxItems = 500 }
      if ($maxMs -lt 100) { $maxMs = 100 }; if ($maxMs -gt 5000) { $maxMs = 5000 }
      $hwnd = [long]0; if ($req.hwnd) { $hwnd = [long]$req.hwnd }
      return (Shortcut-Scan $maxNodes $maxItems $maxMs $hwnd)
    }
    'invoke' {
      if ($req.dry) { return $true }
      $iid = [string]$req.iid
      $entry = [OSK]::FindUiaHandle($iid)
      if ($null -eq $entry) { throw 'That control handle is stale.' }
      $borrow = [bool]$req.borrow
      $target = [long]0; if ($req.targetHwnd) { $target = [long]$req.targetHwnd }
      if ($borrow) { [OSK]::RememberInvokeForeground() }
      try {
        $pat = $null
        try {
          $pat = $entry.el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
        } catch [System.InvalidOperationException] {
          # .NET throws localizable "element does not support the requested
          # pattern" text; normalize it so engine fallback never depends on OS locale.
          throw 'Control has no InvokePattern.'
        }
        if ($null -eq $pat) { throw 'Control has no InvokePattern.' }
        $pat.Invoke()
        # Invoke already succeeded: a failed foreground restore must never turn
        # this into an ambiguous error (the caller could retry and double-click).
        if ($borrow) { try { Start-Sleep -Milliseconds 60; [OSK]::RestoreAfterBackground($target) } catch {} }
        return $true
      } catch {
        if ($borrow) { try { [OSK]::RestoreAfterBackground($target) } catch {} }
        try { [OSK]::RemoveUiaHandle($iid) } catch {}
        throw
      }
    }
    'setvalue' {
      if ($req.dry) { return $true }
      $iid = [string]$req.iid
      $entry = [OSK]::FindUiaHandle($iid)
      if ($null -eq $entry) { throw 'That control handle is stale.' }
      $isPass = [bool]$entry.sensitive
      if (-not $isPass) { try { $isPass = [bool]$entry.el.Current.IsPassword } catch {} }
      if ($isPass) { throw 'SensitiveFieldRefused: Refusing to set a password or sensitive field.' }
      $borrow = [bool]$req.borrow
      $target = [long]0; if ($req.targetHwnd) { $target = [long]$req.targetHwnd }
      if ($borrow) { [OSK]::RememberInvokeForeground() }
      try {
        $pat = $entry.el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
        if ($null -eq $pat) { if ($borrow) { [OSK]::RestoreAfterBackground($target) }; return $false }
        $pat.SetValue([string]$req.text)
        # Restore failures happen after SetValue already succeeded; they must
        # never fall into the catch below and return $false ("did not work"),
        # which would invite the engine/model to click + type over the new value.
        if ($borrow) {
          try { Start-Sleep -Milliseconds 40; [OSK]::RestoreAfterBackground($target) } catch {}
        }
        return $true
      } catch {
        if ($borrow) { try { [OSK]::RestoreAfterBackground($target) } catch {} }
        $msg = [string]$_.Exception.Message
        if ($msg -match 'password|sensitive') { throw }
        return $false
      }
    }
    'borrow_begin' {
      $target = [long]0; if ($req.targetHwnd) { $target = [long]$req.targetHwnd }
      $ok = [OSK]::BorrowBegin($target)
      return [pscustomobject]@{ ok = [bool]$ok; foreground = [OSK]::ForegroundLong() }
    }
    'borrow_end' {
      $flags = [OSK]::BorrowEnd()
      return [pscustomobject]@{
        flags = $flags;
        restoredForeground = (($flags -band 1) -ne 0);
        restoredCursor = (($flags -band 2) -ne 0);
        keptForeground = (($flags -band 4) -ne 0)
      }
    }
    'borrow_release' {
      $flags = [OSK]::BorrowRelease()
      return [pscustomobject]@{
        restoredForeground = (($flags -band 1) -ne 0);
        restoredCursor = (($flags -band 2) -ne 0)
      }
    }
    'borrow_reset' {
      [OSK]::BorrowReset()
      return [pscustomobject]@{ reset = $true }
    }
    'ocr' {
      $maxEdge = 1024; if ($req.maxEdge) { $maxEdge = [int]$req.maxEdge }
      $ocrRect = $null
      if ($null -ne $req.rect) { $ocrRect = $req.rect }
      elseif ($null -ne $req.monitor) {
        $mon = Resolve-MonitorSpec $req.monitor (Get-ForegroundInfo)
        $ocrRect = @($mon.left, $mon.top, $mon.width, $mon.height)
      }
      return (Ocr-Screen $maxEdge $ocrRect)
    }
    'focus' {
      $fg = Get-ForegroundInfo
      $hwnd = [long]$fg.hwnd
      return [pscustomobject]@{ hwnd = "$hwnd"; rect = [OSK]::WindowRect($hwnd); field = (Get-FocusedFieldInfo $hwnd) }
    }
    'clipboard' {
      $src = New-Object System.Drawing.Bitmap([string]$req.png)
      $rect = New-Object System.Drawing.Rectangle([int]$req.x, [int]$req.y, [math]::Max(1, [int]$req.w), [math]::Max(1, [int]$req.h))
      $crop = $src.Clone($rect, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
      [System.Windows.Forms.Clipboard]::SetImage($crop)
      $crop.Dispose(); $src.Dispose()
      return $true
    }
    default { throw "Unknown action: $($req.action)" }
  }
}

# Dedicated one-shot shortcut scan mode: separate process so menu expansion
# never blocks the long-lived RPC host used for snapshots/input.
if ($Shortcuts) {
  try {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { throw 'missing shortcut scan payload' }
    $spec = $line | ConvertFrom-Json
    $h = [long]0
    if ($null -ne $spec.hwnd) { $h = [long]$spec.hwnd }
    $res = Shortcut-Scan ([int]$spec.maxNodes) ([int]$spec.maxItems) ([int]$spec.maxMs) $h
    [Console]::Out.WriteLine(($res | ConvertTo-Json -Depth 8 -Compress))
    [Console]::Out.Flush()
  } catch {
    [Console]::Error.WriteLine("$($_.Exception.Message)")
    exit 1
  }
  exit 0
}

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if (-not $line.Trim()) { continue }
  $id = $null
  try {
    $req = $line | ConvertFrom-Json
    $id = $req.id
    $res = Handle-Request $req
    # Snapshot and zoom responses carry a large base64 JPEG string. Swap it
    # for a placeholder during ConvertTo-Json and splice it back afterwards;
    # base64 only uses [A-Za-z0-9+/=], so the placeholder cannot collide and
    # needs no JSON escaping itself.
    $jpeg = $null
    if ($null -ne $res -and $res.PSObject.Properties['jpeg']) {
      $jv = $res.jpeg
      if ($jv -is [string] -and $jv.Length -gt 2048) {
        $jpeg = $jv
        $res.jpeg = '__OSK_JPEG__'
      }
    }
    try {
      $serialized = [pscustomobject]@{ id = $id; ok = $true; result = $res } | ConvertTo-Json -Depth 8 -Compress
    } finally {
      if ($null -ne $jpeg) { $res.jpeg = $jpeg }
    }
    if ($null -ne $jpeg) { $serialized = $serialized.Replace('__OSK_JPEG__', $jpeg) }
    [Console]::Out.WriteLine($serialized)
  } catch {
    $msg = "$($_.Exception.Message)"
    [Console]::Out.WriteLine(([pscustomobject]@{ id = $id; ok = $false; error = $msg } | ConvertTo-Json -Depth 4 -Compress))
  }
}
