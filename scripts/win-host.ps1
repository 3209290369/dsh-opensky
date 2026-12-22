# dsh-opensky Windows host process.
# Long-lived PowerShell (5.1+) helper driven by driver.js over stdin/stdout JSON lines.
# Provides: DPI-aware screen capture, JPEG resize, pixel diff, mouse/keyboard input,
# foreground-window info, clipboard image copy and a UI Automation control snapshot.
param([switch]$Shortcuts)
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$cs = @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;

public static class OSK {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct GUITHREADINFO { public int cbSize; public uint flags; public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret; public RECT rcCaret; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct HARDWAREINPUT { public uint uMsg; public ushort wParamL, wParamH; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; [FieldOffset(0)] public HARDWAREINPUT hi; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION u; }

  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("shcore.dll")] static extern int SetProcessDpiAwareness(int value);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint idThread, ref GUITHREADINFO lpgui);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
  public static int Dpi(long h) { try { return (int)GetDpiForWindow(new IntPtr(h)); } catch { return 0; } }
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint mapType);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetLastActivePopup(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int nCmdShow);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO lii);
  [DllImport("kernel32.dll")] static extern uint GetTickCount();
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);
  [DllImport("user32.dll", SetLastError = true)] static extern bool CloseDesktop(IntPtr hDesktop);
  [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformationW(IntPtr hObj, int nIndex, StringBuilder pvInfo, int nLength, out int lpnLengthNeeded);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageNameW(IntPtr hProcess, uint dwFlags, StringBuilder lpExeName, ref int lpdwSize);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr hObject);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int index);
  [DllImport("user32.dll")] static extern bool GetLayeredWindowAttributes(IntPtr hwnd, out uint key, out byte alpha, out uint flags);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int value, int size);
  delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  // Per-monitor DPI aware (v2) so coordinates and UIA rects stay in physical
  // pixels on every monitor even when displays use different scaling factors.
  public static void Init() {
    try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch {}
    try { if (SetProcessDpiAwareness(2) == 0) return; } catch {}
    try { SetProcessDPIAware(); } catch {}
  }

  public static bool WindowExists(long h) { return h != 0 && IsWindow(new IntPtr(h)); }
  public static bool WindowVisible(long h) { return h != 0 && IsWindowVisible(new IntPtr(h)); }
  public static bool WindowIconic(long h) { return h != 0 && IsIconic(new IntPtr(h)); }

  // Find a visible top-level window matching process id and/or title substring.
  // Prefers the current foreground window, then the largest non-minimized one.
  public static long FindWindow(int pid, string titleSub) {
    long best = 0;
    long bestScore = -1;
    IntPtr fg = GetForegroundWindow();
    try {
      EnumWindows((h, l) => {
        if (!IsWindowVisible(h)) return true;
        var sb = new StringBuilder(512);
        GetWindowTextW(h, sb, sb.Capacity);
        string t = sb.ToString();
        if (string.IsNullOrEmpty(t)) return true;
        uint wpid = 0;
        GetWindowThreadProcessId(h, out wpid);
        if (pid > 0 && (int)wpid != pid) return true;
        if (!string.IsNullOrEmpty(titleSub) && t.IndexOf(titleSub, StringComparison.OrdinalIgnoreCase) < 0) return true;
        RECT r;
        long area = 0;
        if (GetWindowRect(h, out r)) {
          long w = Math.Max(0, r.Right - r.Left), hh = Math.Max(0, r.Bottom - r.Top);
          area = w * hh;
        }
        long score = area;
        if (h == fg) score += (1L << 40);
        if (IsIconic(h)) score -= (1L << 30);
        if (score > bestScore) { bestScore = score; best = h.ToInt64(); }
        return true;
      }, IntPtr.Zero);
    } catch {}
    return best;
  }

  public static bool IsCloakedWindow(IntPtr hwnd) {
    try {
      int cloaked = 0;
      if (DwmGetWindowAttribute(hwnd, 14, out cloaked, 4) == 0) return cloaked != 0;
    } catch {}
    return false;
  }
  // WS_EX_TRANSPARENT windows (our click-through overlay/HUD, annotation
  // layers, etc.) do not receive pointer input and must not occlude other
  // windows or be returned as hit-test targets.
  public static bool IsClickThrough(IntPtr hwnd) {
    try {
      int ex = GetWindowLong(hwnd, -20);
      return (ex & 0x20) != 0;
    } catch { return false; }
  }
  static bool IsLayeredWindow(IntPtr hwnd) {
    try { return (GetWindowLong(hwnd, -20) & 0x80000) != 0; } catch { return false; }
  }
  // Layered windows that may be visually transparent (color key, alpha 0 or
  // UpdateLayeredWindow per-pixel alpha) cannot be trusted as opaque targets
  // from their rectangle alone in the EnumWindows fallback. Opaque layered
  // windows (LWA_ALPHA with alpha > 0) stay eligible.
  static bool IsFallbackTransparent(IntPtr hwnd) {
    try {
      if (!IsLayeredWindow(hwnd)) return false;
      uint key; byte alpha; uint flags;
      if (!GetLayeredWindowAttributes(hwnd, out key, out alpha, out flags)) return true;
      const uint LWA_COLORKEY = 1, LWA_ALPHA = 2;
      if ((flags & LWA_COLORKEY) != 0) return true;
      if ((flags & LWA_ALPHA) != 0 && alpha == 0) return true;
      return false;
    } catch { return false; }
  }
  static bool RectEmpty(RECT r) { return r.Right <= r.Left || r.Bottom <= r.Top; }
  static RECT IntersectRects(RECT a, RECT b) {
    RECT o;
    o.Left = Math.Max(a.Left, b.Left);
    o.Top = Math.Max(a.Top, b.Top);
    o.Right = Math.Min(a.Right, b.Right);
    o.Bottom = Math.Min(a.Bottom, b.Bottom);
    return o;
  }
  static long RectArea(RECT r) { return RectEmpty(r) ? 0 : (long)(r.Right - r.Left) * (long)(r.Bottom - r.Top); }
  static void SubtractRect(List<RECT> pieces, RECT cut) {
    if (RectEmpty(cut)) return;
    var next = new List<RECT>();
    for (int i = 0; i < pieces.Count; i++) {
      RECT r = pieces[i];
      RECT ov = IntersectRects(r, cut);
      if (RectEmpty(ov)) { next.Add(r); continue; }
      RECT top; top.Left = r.Left; top.Top = r.Top; top.Right = r.Right; top.Bottom = ov.Top;
      if (!RectEmpty(top)) next.Add(top);
      RECT bottom; bottom.Left = r.Left; bottom.Top = ov.Bottom; bottom.Right = r.Right; bottom.Bottom = r.Bottom;
      if (!RectEmpty(bottom)) next.Add(bottom);
      RECT left; left.Left = r.Left; left.Top = ov.Top; left.Right = ov.Left; left.Bottom = ov.Bottom;
      if (!RectEmpty(left)) next.Add(left);
      RECT right; right.Left = ov.Right; right.Top = ov.Top; right.Right = r.Right; right.Bottom = ov.Bottom;
      if (!RectEmpty(right)) next.Add(right);
    }
    pieces.Clear();
    pieces.AddRange(next);
  }

  // Top-level root window under (x,y). WindowFromPoint may still return a
  // click-through overlay on some Windows builds, so fall back to a Z-order
  // EnumWindows scan that skips transparent/cloaked/iconic windows.
  public static long WindowAt(int x, int y) {
    try {
      POINT p;
      p.X = x;
      p.Y = y;
      IntPtr hit = WindowFromPoint(p);
      if (hit != IntPtr.Zero) {
        IntPtr root = GetAncestor(hit, 2);
        if (root == IntPtr.Zero) root = hit;
        if (IsWindowVisible(root) && !IsIconic(root) && !IsCloakedWindow(root) && !IsClickThrough(root)) {
          return root.ToInt64();
        }
      }
    } catch {}
    long found = 0;
    try {
      EnumWindows((hw, l) => {
        if (found != 0) return false;
        if (!IsWindowVisible(hw) || IsIconic(hw) || IsCloakedWindow(hw) || IsClickThrough(hw) || IsFallbackTransparent(hw)) return true;
        RECT r;
        if (!GetWindowRect(hw, out r)) return true;
        if (x < r.Left || x >= r.Right || y < r.Top || y >= r.Bottom) return true;
        var sb = new StringBuilder(128);
        GetClassNameW(hw, sb, sb.Capacity);
        string cls = sb.ToString();
        if (cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd") { found = hw.ToInt64(); return false; }
        found = hw.ToInt64();
        return false;
      }, IntPtr.Zero);
    } catch { return 0; }
    return found;
  }

  // True when (px,py) currently hit-tests to the given top-level window (a
  // child control resolves to its root). This filters UIA controls hidden by
  // occlusion, DWM cloaking, or another window on the same monitor.
  public static bool PointVisibleFromWindow(long hwnd, int px, int py) {
    if (hwnd == 0) return true;
    try {
      return WindowAt(px, py) == hwnd;
    } catch { return false; }
  }

  // Top-level visible windows other than the foreground window that intersect
  // the given capture rectangle and have a non-occluded visible area. Used
  // when a snapshot explicitly targets a monitor/virtual desktop so UIA
  // numbering is not limited to the foreground window's own controls.
  public static long[] WindowsInRect(int x, int y, int w, int h) {
    var hwnds = new List<long>();
    var rects = new List<RECT>();
    IntPtr fg = GetForegroundWindow();
    RECT cap;
    cap.Left = x; cap.Top = y; cap.Right = x + w; cap.Bottom = y + h;
    try {
      EnumWindows((hw, l) => {
        if (!IsWindowVisible(hw) || IsIconic(hw) || IsCloakedWindow(hw) || IsClickThrough(hw)) return true;
        RECT r;
        if (!GetWindowRect(hw, out r)) return true;
        if (RectEmpty(r)) return true;
        RECT ov = IntersectRects(r, cap);
        if (RectEmpty(ov)) return true;
        var sb = new StringBuilder(128);
        GetClassNameW(hw, sb, sb.Capacity);
        string cls = sb.ToString();
        if (cls == "Progman" || cls == "WorkerW") return true;
        hwnds.Add(hw.ToInt64());
        rects.Add(r);
        return true;
      }, IntPtr.Zero);
    } catch {}
    var outH = new List<long>();
    var outA = new List<long>();
    for (int i = 0; i < hwnds.Count; i++) {
      long hwnd = hwnds[i];
      if (hwnd == fg.ToInt64()) continue;
      var sb = new StringBuilder(128);
      GetClassNameW(new IntPtr(hwnd), sb, sb.Capacity);
      string cls = sb.ToString();
      if (cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd") continue;
      // Z-order precedence: EnumWindows returns top-level windows top-to-bottom,
      // so subtract every earlier window's clip from this window's visible area.
      var pieces = new List<RECT>();
      pieces.Add(IntersectRects(rects[i], cap));
      for (int j = 0; j < i && pieces.Count > 0; j++) {
        SubtractRect(pieces, IntersectRects(rects[j], cap));
      }
      long area = 0;
      for (int k = 0; k < pieces.Count; k++) area += RectArea(pieces[k]);
      if (area >= 64) { outH.Add(hwnd); outA.Add(area); }
    }
    for (int i = 0; i < outH.Count; i++) {
      for (int j = i + 1; j < outH.Count; j++) {
        if (outA[j] > outA[i]) {
          long th = outH[i]; outH[i] = outH[j]; outH[j] = th;
          long ta = outA[i]; outA[i] = outA[j]; outA[j] = ta;
        }
      }
    }
    // Bound the number of extra UIA scans per snapshot to the largest visible
    // helper windows; this keeps multi-monitor/all captures from scaling with
    // every tiny always-on-top window on the desktop.
    if (outH.Count > 8) {
      outH.RemoveRange(8, outH.Count - 8);
      outA.RemoveRange(8, outA.Count - 8);
    }
    return outH.ToArray();
  }

  // Milliseconds since the last mouse/keyboard input in this desktop session (ours included).
  public static uint IdleMs() {
    LASTINPUTINFO lii = new LASTINPUTINFO();
    lii.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
    if (!GetLastInputInfo(ref lii)) return 0;
    return GetTickCount() - lii.dwTime;
  }
  public static bool Activate(long h) { return SetForegroundWindow(new IntPtr(h)); }

  // Press at (x1,y1), glide to (x2,y2) with the primary button held, release.
  public static void DragPath(int x1, int y1, int x2, int y2) {
    SetCursorPos(x1, y1); System.Threading.Thread.Sleep(25);
    mouse_event(0x0002u, 0, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(40);
    for (int i = 1; i <= 14; i++) {
      SetCursorPos(x1 + (x2 - x1) * i / 14, y1 + (y2 - y1) * i / 14);
      System.Threading.Thread.Sleep(12);
    }
    System.Threading.Thread.Sleep(40);
    mouse_event(0x0004u, 0, 0, 0, UIntPtr.Zero);
    RememberCursor();
  }
  public static void KeyChordEx(int[] vks, int repeat, int holdMs) {
    if (repeat < 1) repeat = 1;
    for (int r = 0; r < repeat; r++) {
      int down = 0;
      try {
        while (down < vks.Length) {
          KeyEvent((ushort)vks[down], true);
          down++;
          System.Threading.Thread.Sleep(8);
        }
        if (holdMs > 0) System.Threading.Thread.Sleep(holdMs);
      } finally {
        // Always send key-up for anything already pressed (including when an
        // exception interrupts the hold/loop) so modifiers cannot stay stuck.
        for (int i = down - 1; i >= 0; i--) {
          try { KeyEvent((ushort)vks[i], false); } catch {}
          System.Threading.Thread.Sleep(8);
        }
      }
      if (r + 1 < repeat) System.Threading.Thread.Sleep(50);
    }
  }
  public static string CropPng(string png, string outp, int rx, int ry, int rw, int rh) {
    using (var src = new Bitmap(png)) {
      rx = Math.Max(0, Math.Min(rx, src.Width - 1)); ry = Math.Max(0, Math.Min(ry, src.Height - 1));
      rw = Math.Max(1, Math.Min(rw, src.Width - rx)); rh = Math.Max(1, Math.Min(rh, src.Height - ry));
      using (var crop = src.Clone(new Rectangle(rx, ry, rw, rh), PixelFormat.Format24bppRgb)) {
        crop.Save(outp, ImageFormat.Png);
      }
      return rw + "x" + rh;
    }
  }
  // Silent screen recording: capture `seconds * fps` frames and save an animated GIF.
  public static string RecordGif(string outPath, int seconds, int fps, int maxEdge) {
    if (seconds < 1) seconds = 1;
    if (fps < 1) fps = 1;
    if (fps > 10) fps = 10;
    var b = System.Windows.Forms.Screen.PrimaryScreen.Bounds;
    int frames = seconds * fps;
    int nw = b.Width, nh = b.Height;
    if (Math.Max(b.Width, b.Height) > maxEdge) {
      double s = (double)maxEdge / Math.Max(b.Width, b.Height);
      nw = Math.Max(2, (int)Math.Round(b.Width * s));
      nh = Math.Max(2, (int)Math.Round(b.Height * s));
    }
    var images = new System.Collections.Generic.List<Bitmap>();
    var sw = System.Diagnostics.Stopwatch.StartNew();
    for (int i = 0; i < frames; i++) {
      long due = (long)(i * 1000.0 / fps);
      int wait = (int)(due - sw.ElapsedMilliseconds);
      if (wait > 0) System.Threading.Thread.Sleep(wait);
      using (var full = new Bitmap(b.Width, b.Height, PixelFormat.Format24bppRgb)) {
        using (var g = Graphics.FromImage(full)) g.CopyFromScreen(b.Location, Point.Empty, b.Size);
        var small = new Bitmap(nw, nh, PixelFormat.Format24bppRgb);
        using (var g2 = Graphics.FromImage(small)) {
          g2.InterpolationMode = InterpolationMode.HighQualityBicubic;
          g2.DrawImage(full, 0, 0, nw, nh);
        }
        images.Add(small);
      }
    }
    // Self-contained GIF89a writer (216-colour cube + 40-step grey ramp, LZW):
    // GDI+ SaveAdd cannot set per-frame delays without an undocumented GUID.
    int delayCs = Math.Max(2, (int)Math.Round(100.0 / fps));
    byte[] pal = BuildGifPalette();
    using (var fs = new System.IO.FileStream(outPath, System.IO.FileMode.Create, System.IO.FileAccess.Write)) {
      WriteAscii(fs, "GIF89a");
      WriteShort(fs, nw); WriteShort(fs, nh);
      fs.WriteByte(0xF7); // global colour table, 256 entries
      fs.WriteByte(0); fs.WriteByte(0);
      fs.Write(pal, 0, pal.Length);
      fs.WriteByte(0x21); fs.WriteByte(0xFF); fs.WriteByte(11);
      WriteAscii(fs, "NETSCAPE2.0");
      fs.WriteByte(3); fs.WriteByte(1); WriteShort(fs, 0); fs.WriteByte(0);
      foreach (var im in images) {
        byte[] idx = QuantizeFrame(im);
        fs.WriteByte(0x21); fs.WriteByte(0xF9); fs.WriteByte(4);
        fs.WriteByte(0x04); // disposal = leave in place, no transparency
        WriteShort(fs, delayCs);
        fs.WriteByte(0); fs.WriteByte(0);
        fs.WriteByte(0x2C);
        WriteShort(fs, 0); WriteShort(fs, 0); WriteShort(fs, nw); WriteShort(fs, nh);
        fs.WriteByte(0);
        WriteLzw(fs, idx, nw * nh);
      }
      fs.WriteByte(0x3B);
    }
    foreach (var im in images) im.Dispose();
    return images.Count + " frames " + nw + "x" + nh;
  }

  static void WriteAscii(System.IO.Stream s, string t) { foreach (char c in t) s.WriteByte((byte)c); }
  static void WriteShort(System.IO.Stream s, int v) { s.WriteByte((byte)(v & 0xFF)); s.WriteByte((byte)((v >> 8) & 0xFF)); }

  static byte[] BuildGifPalette() {
    byte[] pal = new byte[768];
    for (int r = 0; r < 6; r++) for (int g = 0; g < 6; g++) for (int b = 0; b < 6; b++) {
      int i = (r * 6 + g) * 6 + b;
      pal[i * 3] = (byte)(r * 51); pal[i * 3 + 1] = (byte)(g * 51); pal[i * 3 + 2] = (byte)(b * 51);
    }
    for (int i = 0; i < 40; i++) {
      byte v = (byte)(i * 255 / 39);
      int j = (216 + i) * 3; pal[j] = v; pal[j + 1] = v; pal[j + 2] = v;
    }
    return pal;
  }

  static byte[] QuantizeFrame(Bitmap bmp) {
    int w = bmp.Width, h = bmp.Height;
    var data = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
    byte[] buf = new byte[data.Stride * h];
    Marshal.Copy(data.Scan0, buf, 0, buf.Length);
    int stride = data.Stride;
    bmp.UnlockBits(data);
    byte[] idx = new byte[w * h];
    int[] lv = new int[256];
    for (int v = 0; v < 256; v++) lv[v] = (v * 5 + 127) / 255;
    int p = 0;
    for (int y = 0; y < h; y++) {
      int row = y * stride;
      for (int x = 0; x < w; x++) {
        int b = buf[row + x * 3], g = buf[row + x * 3 + 1], r = buf[row + x * 3 + 2];
        if (r == g && g == b) idx[p++] = (byte)(216 + (r * 39 + 127) / 255);
        else idx[p++] = (byte)(lv[r] * 36 + lv[g] * 6 + lv[b]);
      }
    }
    return idx;
  }

  sealed class GifBits {
    readonly System.IO.Stream fs;
    readonly byte[] blk = new byte[255];
    int buf, cnt, blen;
    public GifBits(System.IO.Stream s) { fs = s; }
    public void Put(int code, int width) {
      buf |= code << cnt; cnt += width;
      while (cnt >= 8) { Add((byte)(buf & 0xFF)); buf >>= 8; cnt -= 8; }
    }
    void Add(byte b) { blk[blen++] = b; if (blen == 255) Flush(); }
    public void Flush() { if (blen > 0) { fs.WriteByte((byte)blen); fs.Write(blk, 0, blen); blen = 0; } }
    public void Finish() { if (cnt > 0) { Add((byte)(buf & 0xFF)); buf = 0; cnt = 0; } Flush(); fs.WriteByte(0); }
  }

  static void WriteLzw(System.IO.Stream fs, byte[] px, int count) {
    fs.WriteByte(8); // LZW minimum code size
    var bo = new GifBits(fs);
    var dict = new System.Collections.Generic.Dictionary<int, int>(4096);
    int clear = 256, eoi = 257, width = 9, next = 258;
    bo.Put(clear, width);
    if (count > 0) {
      int cur = px[0];
      for (int i = 1; i < count; i++) {
        int k = px[i];
        int key = (cur << 8) | k;
        int found;
        if (dict.TryGetValue(key, out found)) { cur = found; continue; }
        bo.Put(cur, width);
        if (next < 4096) {
          dict[key] = next++;
          if (next > (1 << width) && width < 12) width++;
        } else {
          bo.Put(clear, width);
          dict.Clear(); next = 258; width = 9;
        }
        cur = k;
      }
      bo.Put(cur, width);
    }
    bo.Put(eoi, width);
    bo.Finish();
  }

  // In-memory before/after frames for fast verification: no PNG encode, no disk.
  static byte[] markBuf; static int markW, markH, markStride;

  static Rectangle ClampToVirtual(int x, int y, int w, int h) {
    var v = System.Windows.Forms.SystemInformation.VirtualScreen;
    int x1 = Math.Max(v.Left, x), y1 = Math.Max(v.Top, y);
    int x2 = Math.Min(v.Right, x + Math.Max(1, w)), y2 = Math.Min(v.Bottom, y + Math.Max(1, h));
    if (x2 <= x1) x2 = Math.Min(v.Right, x1 + 1);
    if (y2 <= y1) y2 = Math.Min(v.Bottom, y1 + 1);
    return new Rectangle(x1, y1, Math.Max(1, x2 - x1), Math.Max(1, y2 - y1));
  }

  public static int[] ClampRect(int x, int y, int w, int h) {
    var r = ClampToVirtual(x, y, w, h);
    return new int[] { r.X, r.Y, r.Width, r.Height };
  }

  static Bitmap CapturePrimary(out Rectangle r) {
    var b = System.Windows.Forms.Screen.PrimaryScreen.Bounds;
    r = new Rectangle(b.X, b.Y, b.Width, b.Height);
    return CaptureRect(r);
  }

  static int markX = 0, markY = 0;

  // Capture a desktop rectangle into the reusable in-memory buffer (before reference).
  public static int[] MarkScreenRect(int x, int y, int w, int h) {
    Rectangle r = ClampToVirtual(x, y, w, h);
    using (var bmp = CaptureRect(r)) {
      var data = bmp.LockBits(new Rectangle(0, 0, bmp.Width, bmp.Height), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
      try {
        markStride = data.Stride; markW = bmp.Width; markH = bmp.Height;
        markX = r.X; markY = r.Y;
        markBuf = new byte[markStride * markH];
        Marshal.Copy(data.Scan0, markBuf, 0, markBuf.Length);
      } finally { bmp.UnlockBits(data); }
      return new int[] { r.X, r.Y, bmp.Width, bmp.Height };
    }
  }

  public static int[] MarkScreen() {
    var b = System.Windows.Forms.Screen.PrimaryScreen.Bounds;
    return MarkScreenRect(b.X, b.Y, b.Width, b.Height);
  }

  // Async mark capture: the worker captures while the host scans focus/UIA,
  // then MarkFinish() publishes the buffer used by DiffMark* and returns the rect.
  static byte[] amBuf = null; static int amStride = 0, amW = 0, amH = 0, amX = 0, amY = 0;
  static string amErr = null; static System.Threading.Thread amThread = null;
  static System.Threading.ManualResetEvent amDone = null; static int amGen = 0;
  public static void MarkStart(int x, int y, int w, int h) {
    int gen = ++amGen;
    amBuf = null; amErr = null;
    // Each capture keeps its own completion event: a delayed worker from an
    // earlier call must never signal (or overwrite) the newer capture.
    var done = new System.Threading.ManualResetEvent(false);
    var prev = amDone;
    amDone = done;
    if (prev != null) { try { prev.Close(); } catch {} }
    try {
      Rectangle r = ClampToVirtual(x, y, w, h);
      int rx = r.X, ry = r.Y, rw = r.Width, rh = r.Height;
      amThread = new System.Threading.Thread(() => {
        try {
          using (var bmp = CaptureRect(new Rectangle(rx, ry, rw, rh))) {
            var data = bmp.LockBits(new Rectangle(0, 0, bmp.Width, bmp.Height), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
            try {
              byte[] buf = new byte[data.Stride * bmp.Height];
              Marshal.Copy(data.Scan0, buf, 0, buf.Length);
              // Drop the result when a newer MarkStart has superseded this capture.
              if (gen == amGen) { amStride = data.Stride; amW = bmp.Width; amH = bmp.Height; amX = rx; amY = ry; amBuf = buf; }
            } finally { bmp.UnlockBits(data); }
          }
        } catch (Exception e) { if (gen == amGen) amErr = e.Message; }
        finally { try { done.Set(); } catch {} }
      });
      amThread.IsBackground = true;
      amThread.Start();
    } catch (Exception e) {
      if (gen == amGen) amErr = e.Message;
      try { done.Set(); } catch {}
    }
  }
  public static int[] MarkFinish() {
    bool ok = false;
    try { ok = amDone != null && amDone.WaitOne(8000); } catch {}
    if (!ok || amBuf == null || amErr != null) return null;
    markBuf = amBuf; markStride = amStride; markW = amW; markH = amH; markX = amX; markY = amY;
    return new int[] { markX, markY, markW, markH };
  }

  // Diff one locked mark-sized capture against the mark inside (rx,ry,rw,rh).
  static string DiffBmpRegion(Bitmap bmp, int rx, int ry, int rw, int rh) {
    if (rw <= 0 || rh <= 0) { rx = 0; ry = 0; rw = markW; rh = markH; }
    rx = Math.Max(0, Math.Min(rx, markW)); ry = Math.Max(0, Math.Min(ry, markH));
    rw = Math.Min(rw, markW - rx); rh = Math.Min(rh, markH - ry);
    if (rw <= 0 || rh <= 0) return "0,0";
    var rect = new Rectangle(rx, ry, rw, rh);
    var data = bmp.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
    try {
      int stride = data.Stride;
      byte[] row = new byte[stride];
      long changed = 0, total = (long)rw * rh;
      for (int y = 0; y < rh; y++) {
        Marshal.Copy(IntPtr.Add(data.Scan0, y * stride), row, 0, stride);
        int rowStart = (ry + y) * markStride + rx * 3;
        for (int x = 0; x < rw; x++) {
          int i = x * 3;
          int d0 = Math.Abs(row[i] - markBuf[rowStart + i]);
          int d1 = Math.Abs(row[i + 1] - markBuf[rowStart + i + 1]);
          int d2 = Math.Abs(row[i + 2] - markBuf[rowStart + i + 2]);
          if (Math.Max(d0, Math.Max(d1, d2)) > 12) changed++;
        }
      }
      return changed + "," + total;
    } finally { bmp.UnlockBits(data); }
  }

  // Capture the same rectangle again and diff it against the mark inside (rx,ry,rw,rh).
  public static string DiffMarkRegion(int rx, int ry, int rw, int rh) {
    if (markBuf == null) return "nomark";
    using (var bmp = CaptureRect(new Rectangle(markX, markY, markW, markH))) {
      if (bmp.Width != markW || bmp.Height != markH) return "size-mismatch";
      return DiffBmpRegion(bmp, rx, ry, rw, rh);
    }
  }

  // Whole view + target region from ONE capture: "changed,total,regionChanged,regionTotal".
  public static string DiffMarkBoth(int rx, int ry, int rw, int rh) {
    if (markBuf == null) return "nomark";
    using (var bmp = CaptureRect(new Rectangle(markX, markY, markW, markH))) {
      if (bmp.Width != markW || bmp.Height != markH) return "size-mismatch";
      string whole = DiffBmpRegion(bmp, 0, 0, 0, 0);
      string region = (rw <= 0 || rh <= 0) ? "0,0" : DiffBmpRegion(bmp, rx, ry, rw, rh);
      return whole + "," + region;
    }
  }

  // Live-mode snapshot: capture a desktop rectangle and return a downscaled JPEG in memory.
  // Cache the JPEG encoder lookup (GetImageEncoders is a GDI+ enumeration).
  static ImageCodecInfo jpegCodec = null;
  public static ImageCodecInfo JpegCodec() {
    if (jpegCodec == null) {
      foreach (var c in ImageCodecInfo.GetImageEncoders()) if (c.MimeType == "image/jpeg") { jpegCodec = c; break; }
    }
    return jpegCodec;
  }

  // No PNG, no disk write - one call ~130-160 ms at 2880x1920 -> 1024 wide.
  public static byte[] SnapJpegRect(int rx, int ry, int rw, int rh, int maxEdge, int quality) {
    Rectangle b = ClampToVirtual(rx, ry, rw, rh);
    using (var full = CaptureRect(b)) {
      int nw = b.Width, nh = b.Height;
      if (Math.Max(nw, nh) > maxEdge) {
        double s = (double)maxEdge / Math.Max(nw, nh);
        nw = Math.Max(2, (int)Math.Round(b.Width * s)); nh = Math.Max(2, (int)Math.Round(b.Height * s));
      }
      using (var small = new Bitmap(nw, nh, PixelFormat.Format24bppRgb)) {
        using (var g2 = Graphics.FromImage(small)) {
          g2.InterpolationMode = InterpolationMode.Bilinear;
          g2.DrawImage(full, 0, 0, nw, nh);
        }
        ImageCodecInfo jpg = JpegCodec();
        using (var ms = new System.IO.MemoryStream()) {
          var ep = new EncoderParameters(1);
          ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
          small.Save(ms, jpg, ep);
          return ms.ToArray();
        }
      }
    }
  }

  public static byte[] SnapJpeg(int maxEdge, int quality) {
    var b = System.Windows.Forms.Screen.PrimaryScreen.Bounds;
    return SnapJpegRect(b.X, b.Y, b.Width, b.Height, maxEdge, quality);
  }

  // Zoom/read-only crop: capture the requested ABSOLUTE desktop rectangle and
  // return an enlarged JPEG (fit inside maxEdge, up to 4x for very small regions).
  // Works on any monitor of the virtual desktop. Returns "outW,outH,<base64 jpeg>".
  public static string ZoomJpeg(int ax, int ay, int aw, int ah, int maxEdge, int quality) {
    var v = System.Windows.Forms.SystemInformation.VirtualScreen;
    if (aw <= 0) aw = Math.Max(1, v.Width);
    if (ah <= 0) ah = Math.Max(1, v.Height);
    Rectangle src = ClampToVirtual(ax, ay, aw, ah);
    int w0 = src.Width, h0 = src.Height;
    if (maxEdge < 64) maxEdge = 64;
    using (var full = CaptureRect(src)) {
      int maxDim = Math.Max(w0, h0);
      double scale = (double)maxEdge / maxDim;
      if (scale > 4.0) scale = 4.0;
      int nw = Math.Max(2, (int)Math.Round(w0 * scale));
      int nh = Math.Max(2, (int)Math.Round(h0 * scale));
      if (Math.Max(nw, nh) > maxEdge) {
        double s2 = (double)maxEdge / Math.Max(nw, nh);
        nw = Math.Max(2, (int)Math.Round(nw * s2));
        nh = Math.Max(2, (int)Math.Round(nh * s2));
      }
      using (var crop = new Bitmap(nw, nh, PixelFormat.Format24bppRgb)) {
        using (var g2 = Graphics.FromImage(crop)) {
          g2.InterpolationMode = InterpolationMode.HighQualityBicubic;
          g2.PixelOffsetMode = PixelOffsetMode.HighQuality;
          g2.DrawImage(full, new Rectangle(0, 0, nw, nh), new Rectangle(0, 0, w0, h0), GraphicsUnit.Pixel);
        }
        ImageCodecInfo jpg = JpegCodec();
        using (var ms = new System.IO.MemoryStream()) {
          var ep = new EncoderParameters(1);
          ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
          crop.Save(ms, jpg, ep);
          return nw + "," + nh + "," + Convert.ToBase64String(ms.ToArray());
        }
      }
    }
  }

  public static int[] Cursor() {
    POINT p; GetCursorPos(out p); return new int[] { p.X, p.Y };
  }
  public static void MoveTo(int x, int y) { SetCursorPos(x, y); RememberCursor(); }

  public static void Click(int x, int y, bool right, int count) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(12);
    for (int i = 0; i < count; i++) {
      mouse_event(right ? 0x0008u : 0x0002u, 0, 0, 0, UIntPtr.Zero);
      System.Threading.Thread.Sleep(10);
      mouse_event(right ? 0x0010u : 0x0004u, 0, 0, 0, UIntPtr.Zero);
      if (i + 1 < count) System.Threading.Thread.Sleep(45);
    }
    RememberCursor();
  }

  // Low-disruption borrow support: save the user's foreground window and
  // cursor before physical input, then restore them if the action did not
  // open a menu, dialog, or new window.
  static IntPtr bUserFg = IntPtr.Zero, bTargetFg = IntPtr.Zero, bInvokeFg = IntPtr.Zero;
  static bool bActive = false, bHaveOrigCursor = false, bHaveInvokeFg = false, bHoldRestore = false;
  static int bOrigX = 0, bOrigY = 0, bLastX = 0, bLastY = 0;

  static bool SameProcess(IntPtr a, IntPtr b) {
    if (a == IntPtr.Zero || b == IntPtr.Zero) return false;
    uint pa = 0, pb = 0;
    GetWindowThreadProcessId(a, out pa);
    GetWindowThreadProcessId(b, out pb);
    return pa != 0 && pa == pb;
  }

  static bool HasOpenPopup(IntPtr h) {
    try {
      if (h != IntPtr.Zero) {
        IntPtr p = GetLastActivePopup(h);
        if (p != IntPtr.Zero && p != h && IsWindowVisible(p)) return true;
      }
      IntPtr cur = GetForegroundWindow();
      if (cur != IntPtr.Zero) {
        var sb = new StringBuilder(128);
        GetClassNameW(cur, sb, sb.Capacity);
        string cls = sb.ToString();
        if (cls == "#32768" || cls == "ComboLBox" || cls == "DropDown" || cls.EndsWith("Popup")) return true;
      }
    } catch {}
    return false;
  }

  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumWindowsProc cb, IntPtr lParam);
  // Keep this lookup local to one enumeration: PIDs can be reused between calls.
  static string WindowExe(IntPtr h, System.Collections.Generic.Dictionary<int,string> names) {
    int pid = WindowPid(h.ToInt64());
    string exe;
    if (!names.TryGetValue(pid, out exe)) {
      exe = System.IO.Path.GetFileName(ProcessPath(pid)).ToLowerInvariant();
      names[pid] = exe;
    }
    return exe;
  }
  static bool CalculatorFrame(IntPtr parent, System.Collections.Generic.Dictionary<int,string> names) {
    bool found = false;
    EnumChildWindows(parent, (child, unused) => {
      if (!IsWindowVisible(child)) return true;
      try { found = WindowExe(child, names) == "calculatorapp.exe"; } catch {}
      return !found;
    }, IntPtr.Zero);
    return found;
  }
  public static long[] AppWindows(bool calculator) {
    var result = new System.Collections.Generic.List<long>();
    var names = new System.Collections.Generic.Dictionary<int,string>();
    EnumWindows((hw, l) => {
      if (!IsWindowVisible(hw) || IsCloakedWindow(hw)) return true;
      if (!calculator && !String.Equals(WindowClass(hw.ToInt64()), "Notepad", StringComparison.OrdinalIgnoreCase)) return true;
      try {
        string exe = WindowExe(hw, names);
        bool match = calculator ? (exe == "calculatorapp.exe" || exe == "calculator.exe" || exe == "calc.exe" ||
          (exe == "applicationframehost.exe" && CalculatorFrame(hw, names))) : exe == "notepad.exe";
        if (match) result.Add(hw.ToInt64());
      } catch {}
      return true;
    }, IntPtr.Zero);
    return result.ToArray();
  }

  public static bool ForceForeground(long h, bool allowAlt = true) {
    IntPtr target = new IntPtr(h);
    if (target == IntPtr.Zero) return false;
    if (GetForegroundWindow() == target) return true;
    try {
      if (IsIconic(target)) ShowWindow(target, 9);
      IntPtr fg = GetForegroundWindow();
      uint pid = 0;
      uint fgThread = fg == IntPtr.Zero ? 0 : GetWindowThreadProcessId(fg, out pid);
      uint curThread = GetCurrentThreadId();
      bool attached = false;
      if (fgThread != 0 && fgThread != curThread) {
        try { attached = AttachThreadInput(curThread, fgThread, true); } catch {}
      }
      try {
        BringWindowToTop(target);
        SetForegroundWindow(target);
        if (allowAlt && GetForegroundWindow() != target) {
          keybd_event(0x12, 0, 0, UIntPtr.Zero);
          keybd_event(0x12, 0, 2, UIntPtr.Zero);
          SetForegroundWindow(target);
        }
      } finally {
        if (attached) { try { AttachThreadInput(curThread, fgThread, false); } catch {} }
      }
    } catch {}
    return GetForegroundWindow() == target;
  }

  static void RememberCursor() {
    POINT p;
    if (GetCursorPos(out p)) { bLastX = p.X; bLastY = p.Y; }
  }

  public static bool BorrowBegin(long targetHwnd) {
    if (bActive) return true;
    IntPtr curFg = GetForegroundWindow();
    IntPtr target = new IntPtr(targetHwnd != 0 ? targetHwnd : curFg.ToInt64());
    if (bUserFg == IntPtr.Zero) bUserFg = curFg;
    bTargetFg = target != IntPtr.Zero ? target : curFg;
    POINT p;
    if (GetCursorPos(out p)) {
      if (!bHaveOrigCursor) { bOrigX = p.X; bOrigY = p.Y; bHaveOrigCursor = true; }
      bLastX = p.X; bLastY = p.Y;
    }
    bActive = true;
    IntPtr nowFg = GetForegroundWindow();
    if (bTargetFg != IntPtr.Zero && nowFg != bTargetFg) {
      // If the foreground is already a popup/dialog of the target process, keep it.
      if (!SameProcess(nowFg, bTargetFg)) ForceForeground(bTargetFg.ToInt64());
    }
    nowFg = GetForegroundWindow();
    bool ok = bTargetFg == IntPtr.Zero || nowFg == bTargetFg || SameProcess(nowFg, bTargetFg);
    if (!ok) {
      // Failed activation must not leave a cached user foreground/cursor for
      // the next borrow or for borrow_release to restore to the wrong window.
      bActive = false;
      bUserFg = IntPtr.Zero;
      bTargetFg = IntPtr.Zero;
      bHaveOrigCursor = false;
      bHoldRestore = false;
    }
    return ok;
  }

  // Bit flags: 1 = foreground restored, 2 = cursor restored, 4 = kept foreground (popup/new window).
  public static int BorrowEnd() {
    if (!bActive) return 0;
    bActive = false;
    // Keep bLastX/bLastY from our last input action on purpose: if the user
    // moved the pointer while we borrowed it, cur != bLast and we must leave
    // their cursor where they put it instead of snapping it back.
    POINT cur;
    GetCursorPos(out cur);
    IntPtr fg = GetForegroundWindow();
    bool popup = HasOpenPopup(bTargetFg) || HasOpenPopup(fg);
    bool newWindow = fg != IntPtr.Zero && fg != bTargetFg && fg != bUserFg && !popup;
    int flags = 0;
    if (popup || newWindow) {
      // Keep this menu/dialog/new window in front and remember it: later
      // steps in the same tool call are operating in the new foreground and
      // must not be snapped back to the user's original window after each one.
      bHoldRestore = true;
      flags |= 4;
      return flags;
    }
    if (bHoldRestore) {
      if (bUserFg != IntPtr.Zero && fg == bUserFg) {
        // The agent/user returned to the original foreground window.
        flags |= 1;
        bUserFg = IntPtr.Zero;
        bHoldRestore = false;
      } else {
        // Still working in a window kept foreground by an earlier step;
        // restore the user's original window only at BorrowRelease (end of call).
        flags |= 4;
      }
    } else if (bUserFg != IntPtr.Zero) {
      if (fg == bUserFg) { flags |= 1; bUserFg = IntPtr.Zero; }
      else if (fg == bTargetFg || fg == IntPtr.Zero) {
        if (ForceForeground(bUserFg.ToInt64())) { flags |= 1; bUserFg = IntPtr.Zero; }
      }
    }
    if (bHaveOrigCursor) {
      if (cur.X == bLastX && cur.Y == bLastY) {
        SetCursorPos(bOrigX, bOrigY);
        flags |= 2;
      }
      bHaveOrigCursor = false;
    }
    return flags;
  }

  // End of a tool call: put the user back if we still hold their foreground/cursor,
  // but never steal focus from an unrelated window the user switched to.
  public static int BorrowRelease() {
    int flags = 0;
    bActive = false;
    POINT cur;
    GetCursorPos(out cur);
    if (bUserFg != IntPtr.Zero) {
      IntPtr fg = GetForegroundWindow();
      if (fg == bUserFg) flags |= 1;
      else if (fg == IntPtr.Zero || (bTargetFg != IntPtr.Zero && (fg == bTargetFg || SameProcess(fg, bTargetFg)))) {
        if (ForceForeground(bUserFg.ToInt64())) flags |= 1;
      }
      bUserFg = IntPtr.Zero;
    }
    if (bHaveOrigCursor) {
      if (cur.X == bLastX && cur.Y == bLastY) {
        SetCursorPos(bOrigX, bOrigY);
        flags |= 2;
      }
      bHaveOrigCursor = false;
    }
    bTargetFg = IntPtr.Zero;
    bHoldRestore = false;
    return flags;
  }

  // Cancellation / user takeover cleanup: forget any held foreground/cursor
  // state WITHOUT restoring it (restoring would steal focus from the user who
  // just took control). Next BorrowBegin starts from a clean slate.
  public static void BorrowReset() {
    bActive = false;
    bUserFg = IntPtr.Zero;
    bTargetFg = IntPtr.Zero;
    bHaveOrigCursor = false;
    bHoldRestore = false;
    bLastX = 0;
    bLastY = 0;
  }

  // Background InvokePattern / ValuePattern helpers: restore the user's
  // foreground only if the framework raised the target window and no popup opened.
  public static void RememberInvokeForeground() {
    bInvokeFg = GetForegroundWindow();
    bHaveInvokeFg = true;
  }

  public static void RestoreAfterBackground(long targetHwnd) {
    if (!bHaveInvokeFg) return;
    bHaveInvokeFg = false;
    IntPtr orig = bInvokeFg;
    IntPtr target = new IntPtr(targetHwnd);
    IntPtr cur = GetForegroundWindow();
    if (orig == IntPtr.Zero || cur == orig) return;
    if (HasOpenPopup(target)) return;
    bool isTarget = target != IntPtr.Zero && (cur == target || SameProcess(cur, target));
    if (isTarget && !HasOpenPopup(cur)) ForceForeground(orig.ToInt64());
  }

  // Opensky: mouse_event(MOUSEEVENTF_WHEEL, 0, 0, -dy). Positive dy scrolls down.
  public static void Scroll(int dy) {
    int left = Math.Abs(dy), sign = dy < 0 ? -1 : 1;
    while (left > 0) {
      int step = Math.Min(left, 120);
      mouse_event(0x0800u, 0, 0, unchecked((uint)(-sign * step)), UIntPtr.Zero);
      left -= step;
      System.Threading.Thread.Sleep(8);
    }
  }

  static bool Extended(ushort vk) {
    return (vk >= 0x21 && vk <= 0x28) || vk == 0x2C || vk == 0x2D || vk == 0x2E || vk == 0x90 || (vk >= 0x5B && vk <= 0x5D);
  }
  static void KeyEvent(ushort vk, bool down) {
    INPUT[] a = new INPUT[1];
    a[0].type = 1;
    a[0].u.ki = new KEYBDINPUT {
      wVk = vk,
      wScan = (ushort)MapVirtualKey(vk, 0),
      dwFlags = (down ? 0u : 2u) | (Extended(vk) ? 1u : 0u),
      time = 0,
      dwExtraInfo = IntPtr.Zero
    };
    SendInput(1, a, Marshal.SizeOf(typeof(INPUT)));
  }
  public static void KeyChord(int[] vks) {
    int n = 0;
    for (int i = 0; i < vks.Length; i++) { KeyEvent((ushort)vks[i], true); n++; System.Threading.Thread.Sleep(8); }
    for (int i = n - 1; i >= 0; i--) { KeyEvent((ushort)vks[i], false); System.Threading.Thread.Sleep(8); }
  }
  static void UnicodeChar(ushort scan, bool down) {
    INPUT[] a = new INPUT[1];
    a[0].type = 1;
    a[0].u.ki = new KEYBDINPUT { wVk = 0, wScan = scan, dwFlags = 4u | (down ? 0u : 2u), time = 0, dwExtraInfo = IntPtr.Zero };
    SendInput(1, a, Marshal.SizeOf(typeof(INPUT)));
  }
  public static void TypeText(string s) {
    for (int i = 0; i < s.Length; i++) {
      char c = s[i];
      if (c == '\r') {
        // CRLF is one newline; a lone CR (common in Windows clipboard text)
        // must still produce Enter instead of being silently dropped.
        if (i + 1 < s.Length && s[i + 1] == '\n') i++;
        KeyEvent(0x0D, true); KeyEvent(0x0D, false);
      } else if (c == '\n') {
        KeyEvent(0x0D, true); KeyEvent(0x0D, false);
      } else {
        UnicodeChar((ushort)c, true); UnicodeChar((ushort)c, false);
      }
      System.Threading.Thread.Sleep(2);
    }
  }

  public static int ForegroundHandle() { return IntPtr.Size == 8 ? (int)GetForegroundWindow().ToInt64() : (int)GetForegroundWindow(); }
  public static long ForegroundLong() { return GetForegroundWindow().ToInt64(); }
  public static long FocusedHwnd() {
    try {
      IntPtr fg = GetForegroundWindow();
      if (fg == IntPtr.Zero) return 0;
      uint pid = 0;
      uint tid = GetWindowThreadProcessId(fg, out pid);
      if (tid == 0) return 0;
      GUITHREADINFO g = new GUITHREADINFO();
      g.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
      if (GetGUIThreadInfo(tid, ref g) && g.hwndFocus != IntPtr.Zero) return g.hwndFocus.ToInt64();
    } catch {}
    return 0;
  }
  public static string WindowTitle(long h) {
    var sb = new StringBuilder(512); GetWindowTextW(new IntPtr(h), sb, sb.Capacity); return sb.ToString();
  }
  public static string WindowClass(long h) {
    var sb = new StringBuilder(256); GetClassNameW(new IntPtr(h), sb, sb.Capacity); return sb.ToString();
  }
  public static int WindowPid(long h) { uint pid = 0; GetWindowThreadProcessId(new IntPtr(h), out pid); return (int)pid; }
  public static int[] WindowRect(long h) {
    RECT r; if (!GetWindowRect(new IntPtr(h), out r)) return new int[] { 0, 0, 0, 0 };
    return new int[] { r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top };
  }
  public static string InputDesktopName() {
    IntPtr h = OpenInputDesktop(0, false, 0x0001);
    if (h == IntPtr.Zero) return "";
    try {
      var sb = new StringBuilder(256);
      int need;
      if (!GetUserObjectInformationW(h, 2, sb, sb.Capacity, out need)) return "";
      return sb.ToString();
    } catch { return ""; } finally { CloseDesktop(h); }
  }
  public static string ProcessPath(int pid) {
    if (pid <= 0) return "";
    IntPtr h = OpenProcess(0x1000, false, (uint)pid);
    if (h == IntPtr.Zero) return "";
    try {
      var sb = new StringBuilder(1024);
      int cap = sb.Capacity;
      if (!QueryFullProcessImageNameW(h, 0, sb, ref cap)) return "";
      return sb.ToString();
    } catch { return ""; } finally { CloseHandle(h); }
  }

  public static string DiffPng(string a, string b, int rx, int ry, int rw, int rh) {
    using (var A = new Bitmap(a))
    using (var B = new Bitmap(b)) {
      if (A.Width != B.Width || A.Height != B.Height) return "size-mismatch";
      if (rw <= 0 || rh <= 0) { rx = 0; ry = 0; rw = A.Width; rh = A.Height; }
      rx = Math.Max(0, Math.Min(rx, A.Width)); ry = Math.Max(0, Math.Min(ry, A.Height));
      rw = Math.Min(rw, A.Width - rx); rh = Math.Min(rh, A.Height - ry);
      if (rw <= 0 || rh <= 0) return "0,0";
      var rect = new Rectangle(rx, ry, rw, rh);
      var da = A.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
      var db = B.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
      try {
        byte[] rowA = new byte[da.Stride], rowB = new byte[db.Stride];
        long changed = 0, total = (long)rw * rh;
        for (int y = 0; y < rh; y++) {
          Marshal.Copy(IntPtr.Add(da.Scan0, y * da.Stride), rowA, 0, da.Stride);
          Marshal.Copy(IntPtr.Add(db.Scan0, y * db.Stride), rowB, 0, db.Stride);
          for (int x = 0; x < rw; x++) {
            int i = x * 3;
            int d0 = Math.Abs(rowA[i] - rowB[i]);
            int d1 = Math.Abs(rowA[i + 1] - rowB[i + 1]);
            int d2 = Math.Abs(rowA[i + 2] - rowB[i + 2]);
            if (Math.Max(d0, Math.Max(d1, d2)) > 12) changed++;
          }
        }
        return changed + "," + total;
      } finally { A.UnlockBits(da); B.UnlockBits(db); }
    }
  }

  public static string SaveJpeg(string png, string outp, int maxEdge, long quality) {
    using (var src = new Bitmap(png)) {
      int w = src.Width, h = src.Height;
      double scale = Math.Min(1.0, (double)maxEdge / Math.Max(w, h));
      int nw = Math.Max(1, (int)Math.Round(w * scale)), nh = Math.Max(1, (int)Math.Round(h * scale));
      using (var dst = new Bitmap(nw, nh, PixelFormat.Format24bppRgb))
      using (var g = Graphics.FromImage(dst)) {
        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
        g.DrawImage(src, 0, 0, nw, nh);
        ImageCodecInfo jpg = JpegCodec();
        var ep = new EncoderParameters(1);
        ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
        dst.Save(outp, jpg, ep);
        return nw + "x" + nh;
      }
    }
  }

  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out RECT r, int size);
  public static int[] FrameRect(long h) {
    IntPtr w = new IntPtr(h);
    RECT r;
    try {
      if (DwmGetWindowAttribute(w, 9, out r, Marshal.SizeOf(typeof(RECT))) == 0 && r.Right > r.Left && r.Bottom > r.Top) {
        return new int[] { r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top };
      }
    } catch {}
    return WindowRect(h);
  }

  // Background screen capture for the live snapshot pipeline: the capture
  // thread starts CopyFromScreen while PowerShell scans UIA on the main thread.
  static Bitmap pBmp = null;
  static string pErr = null;
  static System.Threading.Thread pThread = null;
  static System.Threading.ManualResetEvent pDone = null;
  static Rectangle pRect = Rectangle.Empty;
  static int snapGen = 0;

  static Bitmap CaptureRect(Rectangle r) {
    var bmp = new Bitmap(r.Width, r.Height, PixelFormat.Format24bppRgb);
    try {
      using (var g = Graphics.FromImage(bmp)) g.CopyFromScreen(r.X, r.Y, 0, 0, new Size(r.Width, r.Height), CopyPixelOperation.SourceCopy);
      return bmp;
    } catch { bmp.Dispose(); throw; }
  }

  // Timing hint only: never used for image reuse or authorization. Sample
  // the display locally, avoiding full-size 24-bit conversion and JPEG / IPC.
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hwnd);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hwnd, IntPtr dc);
  [DllImport("gdi32.dll")] static extern bool StretchBlt(IntPtr dest, int x, int y, int w, int h, IntPtr src, int sx, int sy, int sw, int sh, uint mode);
  public static string SettleSample(int x, int y, int w, int h) {
    var rect = ClampToVirtual(x, y, w, h);
    int width = Math.Min(480, rect.Width), height = Math.Min(320, rect.Height);
    using (var bmp = new Bitmap(width, height, PixelFormat.Format32bppRgb)) {
      using (var g = Graphics.FromImage(bmp)) {
        IntPtr src = GetDC(IntPtr.Zero);
        if (src == IntPtr.Zero) throw new InvalidOperationException("Display unavailable");
        try {
          IntPtr dest = g.GetHdc();
          try {
            if (!StretchBlt(dest, 0, 0, width, height, src, rect.X, rect.Y, rect.Width, rect.Height, 0x00CC0020))
              throw new InvalidOperationException("Display sampling failed");
          } finally { g.ReleaseHdc(dest); }
        } finally { ReleaseDC(IntPtr.Zero, src); }
      }
      var bits = bmp.LockBits(new Rectangle(0, 0, width, height), ImageLockMode.ReadOnly, bmp.PixelFormat);
      try {
        int[] row = new int[width];
        ulong v = 1469598103934665603UL;
        for (int j = 0; j < height; j++) {
          Marshal.Copy(IntPtr.Add(bits.Scan0, j * bits.Stride), row, 0, row.Length);
          for (int i = 0; i < row.Length; i++) {
            v ^= (uint)(row[i] & 0x00ffffff); v *= 1099511628211UL;
          }
        }
        return rect.ToString() + ":" + v.ToString("x16");
      } finally { bmp.UnlockBits(bits); }
    }
  }

  public static void SnapStart(int x, int y, int w, int h) {
    int gen = ++snapGen;
    try {
      Rectangle b = ClampToVirtual(x, y, w, h);
      int x0 = b.X, y0 = b.Y;
      int x1 = b.Right, y1 = b.Bottom;
      pRect = new Rectangle(x0, y0, x1 - x0, y1 - y0);
      try { if (pBmp != null) pBmp.Dispose(); } catch {}
      pBmp = null; pErr = null;
      if (pDone != null) { try { pDone.Close(); } catch {} }
      // Own completion event per capture: a delayed worker from an earlier
      // SnapStart must not signal or publish into the newer capture.
      var done = new System.Threading.ManualResetEvent(false);
      pDone = done;
      var capRect = pRect;
      pThread = new System.Threading.Thread(() => {
        try {
          var bmp = CaptureRect(capRect);
          if (gen == snapGen) pBmp = bmp;
          else { try { bmp.Dispose(); } catch {} }
        }
        catch (Exception e) { if (gen == snapGen) pErr = e.Message; }
        finally { try { done.Set(); } catch {} }
      });
      pThread.IsBackground = true;
      pThread.Start();
    } catch (Exception e) {
      if (gen == snapGen) pErr = e.Message;
      try { if (pDone != null) pDone.Set(); } catch {}
    }
  }

  static bool SnapWait() {
    try { if (pDone != null) pDone.WaitOne(8000); } catch {}
    return pBmp != null && pErr == null;
  }

  // Wait up to ms for the capture worker to finish. Used to skip the expensive
  // UIA scan when the pixels (and window/capture rect) are unchanged.
  public static bool SnapPendingReady(int ms) {
    try { return pDone != null && pDone.WaitOne(ms); } catch { return false; }
  }

  // Coarse 48x27 visual fingerprint used to reuse the previous screenshot when
  // the window and UIA tree did not change at all. Tiny caret changes do not
  // flip a cell because cell averages are quantized.
  // Combined visual + exact fingerprint over one LockBits pass over the rows.
  // The coarse 48x27 grid/quantization is identical to the old GetPixel loop,
  // but reads sampled rows via LockBits instead of ~46k GDI+ GetPixel calls.
  // Returns "visual|exact|WxH" (exact without the "-WxH" suffix) or "err:...".
  public static string SnapPendingHashes() {
    if (!SnapWait()) return "err:" + (pErr ?? "capture failed");
    try {
      var bmp = pBmp;
      int w = bmp.Width, h = bmp.Height;
      int bpp = Math.Max(1, Image.GetPixelFormatSize(bmp.PixelFormat) / 8);
      if (bpp != 3) return "err:unsupported format";
      var rect = new Rectangle(0, 0, w, h);
      var data = bmp.LockBits(rect, ImageLockMode.ReadOnly, bmp.PixelFormat);
      try {
        int rowBytes = w * bpp;
        if (data.Stride < rowBytes) return "err:unsupported stride";
        int words = rowBytes / 8;
        byte[] row = new byte[rowBytes];
        ulong[] wbuf = new ulong[words];
        // Exact and coarse fingerprints share ONE row pass: every row is copied
        // once (exact hash) and the coarse 48x27 grid samples the same buffer
        // on its sample rows, so the image is never read twice. Per-cell
        // accumulators keep the original cell order (and therefore the exact
        // same visual hash) even when h < 27 and several cells share a row.
        ulong eh = 1469598103934665603UL;
        const ulong P = 1099511628211UL;
        int gw = 48, gh = 27;
        ulong vh = 1469598103934665603UL;
        long[] sums = new long[gh * gw];
        int[] ns = new int[gh * gw];
        int[] gyY0 = new int[gh], gyY1 = new int[gh], gyStep = new int[gh];
        for (int gy = 0; gy < gh; gy++) {
          gyY0[gy] = gy * h / gh;
          gyY1[gy] = Math.Max(gyY0[gy] + 1, (gy + 1) * h / gh);
          gyStep[gy] = Math.Max(1, (gyY1[gy] - gyY0[gy]) / 6);
        }
        int flushGy = 0;
        for (int y = 0; y < h; y++) {
          Marshal.Copy(IntPtr.Add(data.Scan0, y * data.Stride), row, 0, rowBytes);
          // Exact fingerprint: one ulong per FNV mix -- any changed byte
          // changes the word at its position, so stale-frame detection stays exact.
          if (words > 0) {
            Buffer.BlockCopy(row, 0, wbuf, 0, words * 8);
            for (int k = 0; k < words; k++) { eh ^= wbuf[k]; eh *= P; }
          }
          for (int i = words * 8; i < rowBytes; i++) { eh ^= row[i]; eh *= P; }
          for (int gy = 0; gy < gh; gy++) {
            if (y < gyY0[gy] || y >= gyY1[gy]) continue;
            if ((y - gyY0[gy]) % gyStep[gy] != 0) continue;
            int baseIdx = gy * gw;
            for (int gx = 0; gx < gw; gx++) {
              int x0 = gx * w / gw, x1 = Math.Max(x0 + 1, (gx + 1) * w / gw);
              int stepX = Math.Max(1, (x1 - x0) / 6);
              long s = sums[baseIdx + gx]; int n = ns[baseIdx + gx];
              for (int xx = x0; xx < x1; xx += stepX) {
                int i = xx * 3;
                s += row[i + 2] * 3 + row[i + 1] * 6 + row[i]; n++;
              }
              sums[baseIdx + gx] = s; ns[baseIdx + gx] = n;
            }
          }
          while (flushGy < gh && gyY1[flushGy] - 1 <= y) {
            int baseIdx = flushGy * gw;
            for (int gx = 0; gx < gw; gx++) {
              int q = ns[baseIdx + gx] > 0 ? (int)(sums[baseIdx + gx] / ns[baseIdx + gx] / 24) : 0;
              vh ^= (ulong)(q & 0xff); vh *= 1099511628211UL;
            }
            flushGy++;
          }
        }
        return vh.ToString("x16") + "|" + eh.ToString("x16") + "|" + w + "x" + h;
      } finally { try { bmp.UnlockBits(data); } catch {} }
    } catch (Exception e) { return "err:" + e.Message; }
  }

  public static string SnapPendingHash() {
    string all = SnapPendingHashes();
    if (all.StartsWith("err:")) return all;
    return all.Split('|')[0];
  }

  // Exact fingerprint of every pixel in the pending capture (via LockBits, so
  // it is fast). Screenshot reuse requires this to match: the coarse visual
  // hash alone can miss small typed text, caret/focus rings or disabled states,
  // which would show the model a stale screenshot.
  public static string SnapPendingExactHash() {
    string all = SnapPendingHashes();
    if (all.StartsWith("err:")) return all;
    string[] p = all.Split('|');
    return p.Length >= 3 ? p[1] + "-" + p[2] : "err:bad hash";
  }

  public static void SnapPendingClear() {
    try { if (pDone != null) pDone.WaitOne(2000); } catch {}
    try { if (pBmp != null) pBmp.Dispose(); } catch {}
    pBmp = null;
  }

  // Render the pending capture (cropped or full screen), draw numbered badges
  // using capture-relative offsets, and return "outW,outH,<base64 jpeg>".
  public static string SnapPendingJpeg(int maxEdge, int quality, int[] xs, int[] ys, int[] ws, int[] hs, int[] ids) {
    if (!SnapWait()) return "ERR:" + (pErr ?? "capture failed");
    try {
      int sw = pBmp.Width, sh = pBmp.Height;
      int nw = sw, nh = sh;
      if (Math.Max(nw, nh) > maxEdge) {
        double s = (double)maxEdge / Math.Max(nw, nh);
        nw = Math.Max(2, (int)Math.Round(sw * s)); nh = Math.Max(2, (int)Math.Round(sh * s));
      }
      using (var small = new Bitmap(nw, nh, PixelFormat.Format24bppRgb)) {
        using (var g2 = Graphics.FromImage(small)) {
          g2.InterpolationMode = InterpolationMode.Bilinear;
          g2.DrawImage(pBmp, 0, 0, nw, nh);
          if (xs != null && ids != null && xs.Length > 0) {
            g2.SmoothingMode = SmoothingMode.AntiAlias;
            g2.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
            double sx = (double)nw / sw, sy = (double)nh / sh;
            int count = Math.Min(ids.Length, Math.Min(xs.Length, Math.Min(ys.Length, Math.Min(ws.Length, hs.Length))));
            float fontSize = Math.Max(9f, Math.Min(15f, nw / 78f));
            using (var font = new Font("Segoe UI", fontSize, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var boxPen = new Pen(Color.FromArgb(235, 23, 99, 230), 2f))
            using (var badgeBrush = new SolidBrush(Color.FromArgb(250, 23, 99, 230)))
            using (var borderPen = new Pen(Color.White, 1f))
            using (var labelBrush = new SolidBrush(Color.White))
            using (var sf = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center }) {
              for (int i = 0; i < count; i++) {
                int rx = (int)Math.Round((xs[i] - pRect.X) * sx);
                int ry = (int)Math.Round((ys[i] - pRect.Y) * sy);
                int rw = Math.Max(2, (int)Math.Round(ws[i] * sx));
                int rh = Math.Max(2, (int)Math.Round(hs[i] * sy));
                rx = Math.Max(0, Math.Min(nw - 2, rx)); ry = Math.Max(0, Math.Min(nh - 2, ry));
                rw = Math.Max(2, Math.Min(rw, nw - rx)); rh = Math.Max(2, Math.Min(rh, nh - ry));
                g2.DrawRectangle(boxPen, rx, ry, rw, rh);
                string txt = ids[i].ToString();
                int bw = (int)Math.Ceiling(g2.MeasureString(txt, font).Width) + 6;
                int bh = (int)Math.Ceiling((double)font.Height) + 2;
                int bx = Math.Max(0, Math.Min(nw - bw, rx));
                int by = ry - bh >= 0 ? ry - bh : ry;
                g2.FillRectangle(badgeBrush, bx, by, bw, bh);
                g2.DrawRectangle(borderPen, bx, by, bw, bh);
                g2.DrawString(txt, font, labelBrush, new RectangleF(bx, by, bw, bh), sf);
              }
            }
          }
        }
        ImageCodecInfo jpg = JpegCodec();
        using (var ms = new System.IO.MemoryStream()) {
          var ep = new EncoderParameters(1);
          ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
          small.Save(ms, jpg, ep);
          return nw + "," + nh + "," + Convert.ToBase64String(ms.ToArray());
        }
      }
    } catch (Exception e) { return "ERR:" + e.Message; }
    finally { SnapPendingClear(); }
  }

  // Capture the primary screen, downscale, draw numbered boxes/badges, return JPEG bytes.
  public static byte[] SnapJpegMarked(int cx, int cy, int cw, int ch, int maxEdge, int quality, int[] xs, int[] ys, int[] ws, int[] hs, int[] ids) {
    Rectangle b = ClampToVirtual(cx, cy, cw, ch);
    using (var full = CaptureRect(b)) {
      int nw = b.Width, nh = b.Height;
      if (Math.Max(nw, nh) > maxEdge) {
        double s = (double)maxEdge / Math.Max(nw, nh);
        nw = Math.Max(2, (int)Math.Round(b.Width * s)); nh = Math.Max(2, (int)Math.Round(b.Height * s));
      }
      using (var small = new Bitmap(nw, nh, PixelFormat.Format24bppRgb))
      using (var g2 = Graphics.FromImage(small)) {
        g2.InterpolationMode = InterpolationMode.Bilinear;
        g2.DrawImage(full, 0, 0, nw, nh);
        if (xs != null && ids != null && xs.Length > 0) {
          g2.SmoothingMode = SmoothingMode.AntiAlias;
          g2.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
          double sx = (double)nw / b.Width, sy = (double)nh / b.Height;
          int count = Math.Min(ids.Length, Math.Min(xs.Length, Math.Min(ys.Length, Math.Min(ws.Length, hs.Length))));
          float fontSize = Math.Max(9f, Math.Min(15f, nw / 78f));
          using (var font = new Font("Segoe UI", fontSize, FontStyle.Bold, GraphicsUnit.Pixel))
          using (var boxPen = new Pen(Color.FromArgb(235, 23, 99, 230), 2f))
          using (var badgeBrush = new SolidBrush(Color.FromArgb(250, 23, 99, 230)))
          using (var borderPen = new Pen(Color.White, 1f))
          using (var labelBrush = new SolidBrush(Color.White))
          using (var sf = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center }) {
            for (int i = 0; i < count; i++) {
              int crx = (int)Math.Round((xs[i] - b.X) * sx);
              int cry = (int)Math.Round((ys[i] - b.Y) * sy);
              int crw = Math.Max(2, (int)Math.Round(ws[i] * sx));
              int crh = Math.Max(2, (int)Math.Round(hs[i] * sy));
              crx = Math.Max(0, Math.Min(nw - 2, crx)); cry = Math.Max(0, Math.Min(nh - 2, cry));
              crw = Math.Max(2, Math.Min(crw, nw - crx)); crh = Math.Max(2, Math.Min(crh, nh - cry));
              g2.DrawRectangle(boxPen, crx, cry, crw, crh);
              string txt = ids[i].ToString();
              int bw = (int)Math.Ceiling(g2.MeasureString(txt, font).Width) + 6;
              int bh = (int)Math.Ceiling((double)font.Height) + 2;
              int bx = Math.Max(0, Math.Min(nw - bw, crx));
              int by = cry - bh >= 0 ? cry - bh : cry;
              g2.FillRectangle(badgeBrush, bx, by, bw, bh);
              g2.DrawRectangle(borderPen, bx, by, bw, bh);
              g2.DrawString(txt, font, labelBrush, new RectangleF(bx, by, bw, bh), sf);
            }
          }
        }
        ImageCodecInfo jpg = JpegCodec();
        using (var ms = new System.IO.MemoryStream()) {
          var ep = new EncoderParameters(1);
          ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
          small.Save(ms, jpg, ep);
          return ms.ToArray();
        }
      }
    }
  }
}
'@
Add-Type -TypeDefinition $cs -ReferencedAssemblies System.Drawing, System.Windows.Forms
[void][OSK]::Init()

$script:uiaSeq = 0
$script:uiaEls = @{}

# Shared sensitive-field heuristic for UIA items and focused-field reports.
# Kept in sync with policy.js: passwords, PINs, OTP/verification codes, CVV and
# card numbers must never be returned as plain names, exposed as editable
# ValuePattern targets, or auto-filled by the host.
function Test-SensitiveField([string]$aid, [string]$label) {
  if ($aid -and $aid -match '(?i)pass(?:word|wd|code)|\bpwd\b|\u5bc6\u7801|\u5bc6\u78bc|otp|onetime|one[- ]?time|verification|securitycode|cvv|cvc|cardnum|cardnumber|creditcard|\u9a8c\u8bc1\u7801') { return $true }
  if ($label -and $label -match '(?i)password|passwd|\bpwd\b|passcode|\bpin\b|\u5bc6\u7801|\u5bc6\u78bc|\u53e3\u4ee4|\u9a8c\u8bc1\u7801|\u6821\u9a8c\u7801|\u52a8\u6001\u7801|\u5b89\u5168\u7801|\botp\b|\bcvv\b|\bcvc\b|one[- ]?time|(?:verification|security)[- ]?code|card\s*number|credit\s*card|\u94f6\u884c\u5361|\u4fe1\u7528\u5361|\u5361\u53f7') { return $true }
  return $false
}

function Uia-Items([int]$maxNodes, [int]$maxItems, [long]$hwnd, [switch]$NoCache) {
  $result = New-Object System.Collections.ArrayList
  # Drop handles older than 60 s so the helper never accumulates stale elements.
  try {
    $cutoff = [DateTime]::UtcNow.AddSeconds(-60)
    foreach ($k in @($script:uiaEls.Keys)) {
      if ($script:uiaEls[$k].at -lt $cutoff) { $script:uiaEls.Remove($k) }
    }
  } catch {}
  if ($hwnd -eq 0) { $hwnd = [OSK]::ForegroundLong() }
  if ($hwnd -eq 0) { return $result }
  try { $rootEl = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$hwnd) } catch { return $result }
  if ($null -eq $rootEl) { return $result }
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  # UIA CacheRequest fetches all properties/patterns for a child in one
  # cross-process call during the tree walk, instead of one RPC per property
  # (~40% faster scans). Falls back to live property reads when unavailable.
  $cache = $null
  if (-not $NoCache) {
    try {
      if ($null -eq $script:uiaCache) {
        $c = New-Object System.Windows.Automation.CacheRequest
        $c.TreeScope = [System.Windows.Automation.TreeScope]::Element
        foreach ($prop in @(
          [System.Windows.Automation.AutomationElement]::NameProperty,
          [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
          [System.Windows.Automation.AutomationElement]::BoundingRectangleProperty,
          [System.Windows.Automation.AutomationElement]::IsOffscreenProperty,
          [System.Windows.Automation.AutomationElement]::AutomationIdProperty,
          [System.Windows.Automation.AutomationElement]::HelpTextProperty,
          [System.Windows.Automation.AutomationElement]::IsPasswordProperty,
          [System.Windows.Automation.AutomationElement]::HasKeyboardFocusProperty
        )) { $c.Add($prop) }
        $c.Add([System.Windows.Automation.InvokePattern]::Pattern)
        $c.Add([System.Windows.Automation.ValuePattern]::Pattern)
        $script:uiaCache = $c
      }
      $cache = $script:uiaCache
    } catch { $cache = $null }
  }
  $queue = New-Object System.Collections.Queue
  $queue.Enqueue(@($rootEl, 0))
  $visited = 0
  while ($queue.Count -gt 0 -and $result.Count -lt $maxItems -and $visited -lt $maxNodes) {
    $pair = $queue.Dequeue()
    $el = $pair[0]; $depth = $pair[1]
    $child = $null
    if ($null -ne $cache) {
      try { $child = $walker.GetFirstChild($el, $cache) }
      catch { $cache = $null; try { $child = $walker.GetFirstChild($el) } catch {} }
    } else { try { $child = $walker.GetFirstChild($el) } catch {} }
    while ($null -ne $child -and $result.Count -lt $maxItems -and $visited -lt $maxNodes) {
      $visited++
      try {
        $cur = $null
        if ($null -ne $cache) {
          try { $cur = $child.Cached } catch { $cache = $null }
        }
        if ($null -eq $cur) { $cur = $child.Current }
        $r = $cur.BoundingRectangle
        if (-not $cur.IsOffscreen -and -not $r.IsEmpty -and $r.Width -gt 2 -and $r.Height -gt 2 -and -not [double]::IsInfinity($r.Width)) {
          $role = ''
          try { $role = [string]($cur.ControlType.ProgrammaticName -replace '^ControlType\.', '').ToLower() } catch {}
          if (-not $role -and $null -ne $cache) {
            # Legacy providers may not populate the cached ControlType; fall
            # back to a live read so the element (and its subtree) is not lost.
            try { $role = [string]($child.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '').ToLower() } catch {}
          }
          $autoId = ''
          try { $autoId = [string]$cur.AutomationId } catch {}
          $name = $cur.Name
          if (-not $name -or $name.Trim().Length -eq 0) { try { $name = $cur.HelpText } catch {} }
          $editable = ($role -eq 'edit' -or $role -eq 'document' -or $role -eq 'combobox')
          $sensitive = $false
          try { $sensitive = [bool]$cur.IsPassword } catch {}
          if (-not $sensitive -and ($role -eq 'edit' -or $role -eq 'combobox')) {
            if (Test-SensitiveField $autoId $name) { $sensitive = $true }
          }
          if (-not $name -or $name.Trim().Length -eq 0) {
            if ($editable) {
              if ($sensitive) { $name = 'Password field' } else { $name = 'Text input' }
            } else {
              try { $name = $autoId } catch {}
            }
          }
          $displayName = ''
          if ($name -and $name.Trim().Length -gt 0) {
            $displayName = ($name -replace '\s+', ' ').Trim()
            if ($sensitive) {
              $baseName = ($displayName -replace '\s*\[(?:password field|sensitive)[^\]]*\]\s*$', '').Trim()
              if ($baseName -match '(?i)^(?:password|passwd|pwd|\u5bc6\u7801|\u5bc6\u78bc|\u53e3\u4ee4|passcode|pin|text input)$') {
                $displayName = "$baseName [password field - input blocked]"
              } else {
                $displayName = 'Password field [password field - input blocked]'
              }
              if ($displayName.Length -gt 96) { $displayName = $displayName.Substring(0, 96) }
            } elseif ($displayName.Length -gt 96) {
              $displayName = $displayName.Substring(0, 96)
            }
          }
          if ($displayName.Length -gt 0) {
            $focused = $false
            try { $focused = [bool]$cur.HasKeyboardFocus } catch {}
            # Direct activation: remember InvokePattern-capable controls for an
            # "invoke" RPC, and ValuePattern-capable edits for background "setvalue".
            $canInvoke = $false
            $canSet = $false
            if ($role -match '^(button|checkbox|radiobutton|menuitem|tabitem|splitbutton|hyperlink|listitem|treeitem|dataitem|togglebutton|pane|custom)$') {
              try {
                $pat = if ($null -ne $cache) { $child.GetCachedPattern([System.Windows.Automation.InvokePattern]::Pattern) } else { $child.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern) }
                if ($null -ne $pat) { $canInvoke = $true }
              } catch {}
            }
            if ($editable -and -not $sensitive) {
              try {
                $vp = if ($null -ne $cache) { $child.GetCachedPattern([System.Windows.Automation.ValuePattern]::Pattern) } else { $child.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern) }
                if ($null -ne $vp) { $canSet = $true }
              } catch {}
            }
            $iid = $null
            if ($canInvoke -or $canSet) {
              $script:uiaSeq++
              $iid = "$($script:uiaSeq)"
              $script:uiaEls[$iid] = @{ el = $child; at = [DateTime]::UtcNow; sensitive = $sensitive }
            }
            [void]$result.Add([pscustomobject]@{
              name = $displayName; role = $role; focused = $focused;
              x = [int][Math]::Round($r.X); y = [int][Math]::Round($r.Y);
              w = [int][Math]::Round($r.Width); h = [int][Math]::Round($r.Height);
              invoke = $canInvoke; settable = $canSet; sensitive = $sensitive; isPassword = $sensitive; iid = $iid;
              automationId = $(if ($sensitive) { '' } else { $autoId })
            })
          }
        }
        if ($depth -lt 6) { $queue.Enqueue(@($child, ($depth + 1))) }
      } catch {}
      $next = $null
      if ($null -ne $cache) {
        try { $next = $walker.GetNextSibling($child, $cache) }
        catch { $cache = $null; try { $next = $walker.GetNextSibling($child) } catch {} }
      } else { try { $next = $walker.GetNextSibling($child) } catch {} }
      $child = $next
    }
  }
  if ($result.Count -eq 0 -and $null -ne $cache) {
    # Safety net: if the cached walk produced nothing (e.g. a legacy provider
    # that does not populate cached properties), rescan with live reads.
    return (Uia-Items $maxNodes $maxItems $hwnd -NoCache)
  }
  return $result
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

# Build the numbered Set-of-Mark list for a live snapshot: named, reasonable-size
# controls inside the captured area, de-duplicated by label + coarse position,
# preferring InvokePattern-capable controls.
function Get-NumberedItems([int]$maxItems, $cap = $null, [long]$hwnd = 0, [long[]]$extraHwnds = @()) {
  # Bind the UIA scan to the same foreground window that produced the capture
  # rect; resolving the foreground again here could mix another window's items
  # into this screenshot if focus changes between measurement and scan.
  $raw = New-Object System.Collections.ArrayList
  foreach ($h in @($hwnd) + @($extraHwnds)) {
    $lh = [long]$h
    if ($lh -eq 0 -and $raw.Count -gt 0) { continue }
    foreach ($it in (Uia-Items 300 64 $lh)) {
      if ($lh -ne 0) {
        # Skip controls whose centre is covered by another window or clipped
        # away from that window's non-occluded region.
        $cx = [int](([double]$it.x) + ([double]$it.w) / 2)
        $cy = [int](([double]$it.y) + ([double]$it.h) / 2)
        $isVisible = $true
        try { $isVisible = [OSK]::PointVisibleFromWindow($lh, $cx, $cy) } catch { $isVisible = $false }
        if (-not $isVisible) { continue }
      }
      try { $it | Add-Member -NotePropertyName targetWindow -NotePropertyValue ([long]$lh) -Force } catch {}
      [void]$raw.Add($it)
    }
  }
  # When extra windows are scanned, interleave their raw rows with the
  # foreground window's rows before applying the global maxItems cap so a
  # foreground app with many controls cannot starve controls visible on
  # another monitor.
  if (@($extraHwnds).Count -gt 0 -and $raw.Count -gt 0) {
    $owners = New-Object System.Collections.ArrayList
    foreach ($h in @($hwnd) + @($extraHwnds)) {
      $oh = [long]$h
      if (-not $owners.Contains($oh)) { [void]$owners.Add($oh) }
    }
    $groups = @{}
    foreach ($ow in $owners) { $groups["$ow"] = New-Object System.Collections.ArrayList }
    foreach ($it in $raw) {
      $ow = if ($null -ne $it.targetWindow) { [long]$it.targetWindow } else { [long]$hwnd }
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

  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bx = [int]$b.X; $by = [int]$b.Y; $bw = [int]$b.Width; $bh = [int]$b.Height
  if ($null -ne $cap) { $bx = [int]$cap.x; $by = [int]$cap.y; $bw = [int]$cap.w; $bh = [int]$cap.h }
  $cand = New-Object System.Collections.ArrayList
  $index = @{}
  foreach ($it in $raw) {
    $name = ([string]$it.name -replace '\s+', ' ').Trim()
    if (-not $name -or $name.Length -gt 48) { continue }
    $w = [int]$it.w; $h = [int]$it.h
    if ($w -lt 8 -or $h -lt 8) { continue }
    if (($w * $h) -gt ($bw * $bh * 0.8)) { continue }
    $cx = [int]$it.x + [int]($w / 2); $cy = [int]$it.y + [int]($h / 2)
    if ($cx -lt $bx -or $cy -lt $by -or $cx -gt ($bx + $bw) -or $cy -gt ($by + $bh)) { continue }
    $key = "$($name.ToLowerInvariant())@$([Math]::Round($cx / 28)):$([Math]::Round($cy / 28))"
    if ($index.ContainsKey($key)) {
      $at = [int]$index[$key]
      if ((-not [bool]$cand[$at].invoke) -and [bool]$it.invoke) { $cand[$at] = $it }
      continue
    }
    if ($cand.Count -ge $maxItems) { continue }
    $index[$key] = $cand.Count
    [void]$cand.Add($it)
  }
  $out = New-Object System.Collections.ArrayList
  $n = 0
  foreach ($it in $cand) {
    $n++
    [void]$out.Add([pscustomobject]@{
      id = $n; name = ([string]$it.name -replace '\s+', ' ').Trim(); role = $it.role; focused = [bool]$it.focused;
      x = [int]$it.x; y = [int]$it.y; w = [int]$it.w; h = [int]$it.h;
      invoke = [bool]$it.invoke; settable = [bool]$it.settable; sensitive = [bool]$it.sensitive; isPassword = [bool]$it.isPassword;
      automationId = [string]$it.automationId;
      iid = $it.iid; source = 'uia';
      window = if ($null -ne $it.targetWindow) { [long]$it.targetWindow } else { [long]$hwnd }
    })
  }
  return $out
}

# ---- Multi-monitor geometry ----
function Get-VirtualScreenRect {
  $v = [System.Windows.Forms.SystemInformation]::VirtualScreen
  return [pscustomobject]@{ left = [int]$v.X; top = [int]$v.Y; width = [int]$v.Width; height = [int]$v.Height }
}

function Get-MonitorList {
  $out = New-Object System.Collections.ArrayList
  $i = 0
  foreach ($s in [System.Windows.Forms.Screen]::AllScreens) {
    $i++
    $b = $s.Bounds
    $w = $s.WorkingArea
    [void]$out.Add([pscustomobject]@{
      index = $i; name = [string]$s.DeviceName; primary = [bool]$s.Primary
      bounds = [pscustomobject]@{ left = [int]$b.X; top = [int]$b.Y; width = [int]$b.Width; height = [int]$b.Height }
      workArea = [pscustomobject]@{ left = [int]$w.X; top = [int]$w.Y; width = [int]$w.Width; height = [int]$w.Height }
    })
  }
  return $out
}

# Resolve a monitor spec: auto/foreground (default) = monitor holding the
# foreground window; primary; all/virtual/desktop = whole virtual desktop;
# 1..N or \\.\DISPLAYn = one monitor. Explicit unknown values are rejected;
# only auto/foreground falls back to primary if the foreground monitor cannot
# be determined.
function Resolve-MonitorSpec($spec, $fg) {
  $mons = @(Get-MonitorList)
  $raw = ''
  if ($null -ne $spec) { $raw = ([string]$spec).Trim().ToLowerInvariant() }
  if ($raw -eq 'all' -or $raw -eq 'virtual' -or $raw -eq 'desktop') {
    $v = Get-VirtualScreenRect
    return [pscustomobject]@{
      left = [int]$v.left; top = [int]$v.top; width = [int]$v.width; height = [int]$v.height
      index = 0; name = 'virtual'; primary = $false; mode = 'all'; monitors = $mons
    }
  }
  $isAuto = ($raw -eq '' -or $raw -eq 'auto' -or $raw -eq 'foreground' -or $raw -eq 'fg')
  $picked = $null
  if (-not $isAuto) {
    if ($raw -eq 'primary' -or $raw -eq 'main') {
      foreach ($m in $mons) { if ($m.primary) { $picked = $m; break } }
    } else {
      $n = 0
      if ([int]::TryParse($raw, [ref]$n)) {
        foreach ($m in $mons) { if ($m.index -eq $n) { $picked = $m; break } }
      } else {
        foreach ($m in $mons) { if ($m.name.ToLowerInvariant() -eq $raw) { $picked = $m; break } }
        if ($null -eq $picked -and $raw -match '^display(\d+)$') {
          $n = [int]$Matches[1]
          foreach ($m in $mons) { if ($m.name.ToLowerInvariant() -match ("\\display$n$")) { $picked = $m; break } }
          if ($null -eq $picked) { foreach ($m in $mons) { if ($m.index -eq $n) { $picked = $m; break } } }
        }
      }
    }
  }
  if (-not $isAuto -and $null -eq $picked) {
    $cnt = @($mons).Count
    $word = if ($cnt -eq 1) { 'monitor' } else { 'monitors' }
    throw "Invalid monitor '$raw': this PC has $cnt $word; use 1-$cnt, 'primary', 'all' or 'auto'."
  }
  if ($null -eq $picked -and $isAuto -and $null -ne $fg -and $null -ne $fg.rect -and @($fg.rect).Count -ge 4) {
    try {
      $fx = [int]$fg.rect[0]; $fy = [int]$fg.rect[1]; $fw = [int]$fg.rect[2]; $fh = [int]$fg.rect[3]
      $cx = $fx + [int]($fw / 2); $cy = $fy + [int]($fh / 2)
      $bestScore = -1.0
      foreach ($m in $mons) {
        $mb = $m.bounds
        $ix0 = [Math]::Max($fx, [int]$mb.left); $iy0 = [Math]::Max($fy, [int]$mb.top)
        $ix1 = [Math]::Min($fx + $fw, [int]$mb.left + [int]$mb.width); $iy1 = [Math]::Min($fy + $fh, [int]$mb.top + [int]$mb.height)
        $score = 0.0
        if ($ix1 -gt $ix0 -and $iy1 -gt $iy0) { $score = [double]($ix1 - $ix0) * [double]($iy1 - $iy0) }
        if ($cx -ge [int]$mb.left -and $cx -lt ([int]$mb.left + [int]$mb.width) -and $cy -ge [int]$mb.top -and $cy -lt ([int]$mb.top + [int]$mb.height)) { $score += 1e15 }
        if ($score -gt $bestScore) { $bestScore = $score; $picked = $m }
      }
    } catch {}
  }
  if ($null -eq $picked) { foreach ($m in $mons) { if ($m.primary) { $picked = $m; break } } }
  if ($null -eq $picked -and $mons.Count -gt 0) { $picked = $mons[0] }
  if ($null -eq $picked) {
    $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    return [pscustomobject]@{
      left = [int]$b.X; top = [int]$b.Y; width = [int]$b.Width; height = [int]$b.Height
      index = 1; name = [string]$b.DeviceName; primary = $true; mode = 'monitor'; monitors = $mons
    }
  }
  $b2 = $picked.bounds
  return [pscustomobject]@{
    left = [int]$b2.left; top = [int]$b2.top; width = [int]$b2.width; height = [int]$b2.height
    index = [int]$picked.index; name = [string]$picked.name; primary = [bool]$picked.primary; mode = 'monitor'; monitors = $mons
  }
}

# Decide the capture rectangle for the live snapshot. "full" keeps the whole
# selected monitor area; "window" tightens to the foreground window; "auto"
# crops to the foreground window only when it covers a meaningful part of that
# area but clearly is not a maximized/full-screen window.
function Get-CaptureRect($fg, [string]$mode, $area = $null) {
  if ($null -ne $area) {
    $ax = [int]$area.left; $ay = [int]$area.top; $aw = [int]$area.width; $ah = [int]$area.height
  } else {
    $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $ax = [int]$b.X; $ay = [int]$b.Y; $aw = [int]$b.Width; $ah = [int]$b.Height
  }
  if ($aw -lt 1) { $aw = 1 }
  if ($ah -lt 1) { $ah = 1 }
  $full = [pscustomobject]@{ x = $ax; y = $ay; w = $aw; h = $ah; mode = 'full' }
  if ($mode -ne 'window' -and $mode -ne 'auto') { return $full }
  if ($null -eq $fg -or -not $fg.hwnd) { return $full }
  $hw = [long]$fg.hwnd
  if ($hw -eq 0) { return $full }
  $fr = $null
  try { $fr = [OSK]::FrameRect($hw) } catch { return $full }
  if ($null -eq $fr -or $fr.Length -lt 4) { return $full }
  $x0 = [Math]::Max($ax, [int]$fr[0]); $y0 = [Math]::Max($ay, [int]$fr[1])
  $x1 = [Math]::Min($ax + $aw, [int]$fr[0] + [int]$fr[2]); $y1 = [Math]::Min($ay + $ah, [int]$fr[1] + [int]$fr[3])
  if (($x1 - $x0) -lt 64 -or ($y1 - $y0) -lt 64) { return $full }
  $ratio = ([double]($x1 - $x0) * [double]($y1 - $y0)) / ([double]$aw * [double]$ah)
  if ($mode -eq 'auto' -and ($ratio -ge 0.78 -or $ratio -lt 0.06)) { return $full }
  return [pscustomobject]@{ x = $x0; y = $y0; w = ($x1 - $x0); h = ($y1 - $y0); mode = 'window' }
}

# Keep Set-of-Mark ids stable across observations: controls that still exist
# at the same place keep their old number; new controls take the lowest free
# id. Frees the model from re-reading a reshuffled numbering every round.
function Assign-StableIds($items, $prev) {
  $list = @($items)
  $prevList = @()
  if ($null -ne $prev) { $prevList = @($prev) }
  $taken = @{}
  $used = @{}
  $assigned = @{}
  for ($ii = 0; $ii -lt $list.Count; $ii++) {
    $it = $list[$ii]
    $best = -1; $bestD = 1e9
    $ik = ("{0}|{1}|{2}|{3}" -f ([string]$it.name).ToLowerInvariant(), [string]$it.role, [Math]::Round(([int]$it.x + [int]$it.w / 2) / 8), [Math]::Round(([int]$it.y + [int]$it.h / 2) / 8))
    for ($pi = 0; $pi -lt $prevList.Count; $pi++) {
      if ($taken.ContainsKey($pi)) { continue }
      $pv = $prevList[$pi]
      $pk = ("{0}|{1}|{2}|{3}" -f ([string]$pv.name).ToLowerInvariant(), [string]$pv.role, [Math]::Round(([int]$pv.x + [int]$pv.w / 2) / 8), [Math]::Round(([int]$pv.y + [int]$pv.h / 2) / 8))
      if ($pk -eq $ik) { $best = $pi; $bestD = 0; break }
      if (([string]$pv.name).ToLowerInvariant() -eq ([string]$it.name).ToLowerInvariant() -and [string]$pv.role -eq [string]$it.role) {
        $dx = [Math]::Abs(([int]$pv.x + [int]$pv.w / 2) - ([int]$it.x + [int]$it.w / 2))
        $dy = [Math]::Abs(([int]$pv.y + [int]$pv.h / 2) - ([int]$it.y + [int]$it.h / 2))
        $d = $dx + $dy
        if ($d -le 32 -and $d -lt $bestD) { $best = $pi; $bestD = $d }
      }
    }
    if ($best -ge 0) {
      $prevId = [int]$prevList[$best].id
      if ($prevId -ge 1 -and $prevId -le 60 -and -not $used.ContainsKey($prevId)) {
        $taken[$best] = $true; $used[$prevId] = $true; $it.id = $prevId; $assigned[$ii] = $true
      }
    }
  }
  $next = 1
  for ($ii = 0; $ii -lt $list.Count; $ii++) {
    if ($assigned.ContainsKey($ii)) { continue }
    while ($next -le 60 -and $used.ContainsKey($next)) { $next++ }
    if ($next -le 60) { $list[$ii].id = $next; $used[$next] = $true; $next++ }
  }
  return $list
}

function Get-ItemsSignature($items) {
  $sb = New-Object System.Text.StringBuilder
  foreach ($it in @($items)) {
    [void]$sb.Append([int]$it.id).Append('|').Append(([string]$it.name).ToLowerInvariant()).Append('|').Append([string]$it.role).Append('|')
    [void]$sb.Append([int]$it.x).Append(',').Append([int]$it.y).Append(',').Append([int]$it.w).Append(',').Append([int]$it.h).Append('|')
    [void]$sb.Append([int][bool]$it.focused).Append([int][bool]$it.invoke).Append([int][bool]$it.settable).Append([int][bool]$it.sensitive).Append('|')
    [void]$sb.Append([string]$it.automationId).Append(';')
  }
  try {
    $sha = [System.Security.Cryptography.SHA1]::Create()
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($sb.ToString())
    return ([BitConverter]::ToString($sha.ComputeHash($bytes)) -replace '-', '').ToLowerInvariant()
  } catch { return [string]$sb.Length }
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
  $full = New-Object System.Drawing.Bitmap($bw, $bh, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $g = [System.Drawing.Graphics]::FromImage($full)
  try { $g.CopyFromScreen($bx, $by, 0, 0, (New-Object System.Drawing.Size($bw, $bh))) } finally { $g.Dispose() }
  $small = New-Object System.Drawing.Bitmap($nw, $nh, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $g2 = [System.Drawing.Graphics]::FromImage($small)
  try {
    $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::Bilinear
    $g2.DrawImage($full, 0, 0, $nw, $nh)
  } finally { $g2.Dispose(); $full.Dispose() }
  $file = Join-Path $env:TEMP ("dsh-opensky-ocr-$PID.png")
  try { $small.Save($file, [System.Drawing.Imaging.ImageFormat]::Png) } finally { $small.Dispose() }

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

function Get-ForegroundInfo {
  $hwnd = [OSK]::ForegroundLong()
  $procId = [OSK]::WindowPid($hwnd)
  $exePath = ''
  try { $exePath = [OSK]::ProcessPath($procId) } catch {}
  $exe = ''
  if ($exePath) { try { $exe = [System.IO.Path]::GetFileName($exePath) } catch {} }
  $desk = ''
  try { $desk = [OSK]::InputDesktopName() } catch {}
  $secure = $false
  if ($desk -and ($desk -ne 'Default')) { $secure = $true }
  return [pscustomobject]@{
    hwnd = "$hwnd"; title = [OSK]::WindowTitle($hwnd); process = [OSK]::WindowClass($hwnd);
    exe = $exe; exePath = $exePath; pid = $procId; rect = [OSK]::WindowRect($hwnd); dpi = [OSK]::Dpi($hwnd);
    desktopName = $desk; secureDesktop = $secure
  }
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
    try { $el = [System.Windows.Automation.AutomationElement]::FocusedElement } catch { $el = $null }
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
    if ($fh -ne 0) {
      $useHandle = ($null -eq $el) -or ($fh -ne $fgHwnd)
      if ($useHandle) {
        try {
          $fhEl = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$fh)
          if ($null -ne $fhEl) { $el = $fhEl }
        } catch {}
      }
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
        try { [OSK]::MarkStart($markArgs[0], $markArgs[1], $markArgs[2], $markArgs[3]) } catch {}
      }
      $field = Get-FocusedFieldInfo $hwnd
      $maxNodes = 320; if ($req.maxNodes) { $maxNodes = [int]$req.maxNodes }
      $maxItems = 64; if ($req.maxItems) { $maxItems = [int]$req.maxItems }
      $items = @()
      if ($withUia) { $items = @(Uia-Items $maxNodes $maxItems $hwnd) }
      if ($markArgs) {
        $m = $null
        try { $m = [OSK]::MarkFinish() } catch {}
        if ($null -eq $m) {
          try { $m = [OSK]::MarkScreenRect($markArgs[0], $markArgs[1], $markArgs[2], $markArgs[3]) } catch {}
        }
        if ($null -ne $m) { $mk = [pscustomobject]@{ left = $m[0]; top = $m[1]; width = $m[2]; height = $m[3] } }
      }
      $result = @{
        foreground = $fg
        focus = [pscustomobject]@{ hwnd = "$hwnd"; rect = [OSK]::WindowRect($hwnd); field = $field }
        items = $items
        mark = $mk
      }
      if ($req.verifyForeground) { $result['verifiedForeground'] = Get-ForegroundInfo }
      return [pscustomobject]$result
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
      $bmp = New-Object System.Drawing.Bitmap($cw, $ch, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $g.CopyFromScreen($cx, $cy, 0, 0, (New-Object System.Drawing.Size($cw, $ch)))
      $g.Dispose()
      $bmp.Save([string]$req.file, [System.Drawing.Imaging.ImageFormat]::Png)
      $bmp.Dispose()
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
      $sample = [OSK]::SettleSample($mon.left, $mon.top, $mon.width, $mon.height)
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
        $cropMode = 'auto'
        if ($req.crop -eq 'full' -or $req.crop -eq $false) { $cropMode = 'full' }
        elseif ($req.crop -eq 'window') { $cropMode = 'window' }
        # "auto" crop follows the implicit foreground monitor. When the caller
        # explicitly asks for a monitor (primary/all/1..N), show that whole
        # region instead of silently cropping it to the foreground window.
        $explicitMon = $false
        $mraw = ''
        if ($null -ne $req.monitor) {
          $mraw = ([string]$req.monitor).Trim().ToLowerInvariant()
          if ($mraw -ne '' -and $mraw -ne 'auto' -and $mraw -ne 'foreground' -and $mraw -ne 'fg') { $explicitMon = $true }
        }
        if ($explicitMon -and $cropMode -eq 'auto') { $cropMode = 'full' }
        $cap = Get-CaptureRect $fgSnap $cropMode $mon
        # Capture on a worker thread; UIA scan below runs concurrently on this thread.
        [OSK]::SnapStart([int]$cap.x, [int]$cap.y, [int]$cap.w, [int]$cap.h)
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
        $items = @(Get-NumberedItems 30 $cap ([long]$fgSnap.hwnd) $extraHwnds)
        $items = @(Assign-StableIds $items $prevList)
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
        $itemsSig = Get-ItemsSignature $items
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
          $xs = New-Object 'System.Collections.Generic.List[int]'
          $ys = New-Object 'System.Collections.Generic.List[int]'
          $ws = New-Object 'System.Collections.Generic.List[int]'
          $hs = New-Object 'System.Collections.Generic.List[int]'
          $ids = New-Object 'System.Collections.Generic.List[int]'
          foreach ($it in $items) {
            $xs.Add([int]$it.x); $ys.Add([int]$it.y); $ws.Add([int]$it.w); $hs.Add([int]$it.h); $ids.Add([int]$it.id)
          }
          $rendered = [OSK]::SnapPendingJpeg($maxEdge, $quality, $xs.ToArray(), $ys.ToArray(), $ws.ToArray(), $hs.ToArray(), $ids.ToArray())
          if ($rendered -and $rendered.StartsWith('ERR:')) {
            $fb = [OSK]::SnapJpegMarked([int]$cap.x, [int]$cap.y, [int]$cap.w, [int]$cap.h, $maxEdge, $quality, $xs.ToArray(), $ys.ToArray(), $ws.ToArray(), $hs.ToArray(), $ids.ToArray())
            $jpeg = [Convert]::ToBase64String($fb); $bytes = $fb.Length
          } else {
            $rp = $rendered.Split(',', 3)
            $nw = [int]$rp[0]; $nh = [int]$rp[1]; $jpeg = $rp[2]; $bytes = $jpeg.Length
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
    'uia' {
      $maxNodes = 400; if ($req.maxNodes) { $maxNodes = [int]$req.maxNodes }
      $maxItems = 48; if ($req.maxItems) { $maxItems = [int]$req.maxItems }
      $hwnd = [long]0; if ($req.hwnd) { $hwnd = [long]$req.hwnd }
      $items = Uia-Items $maxNodes $maxItems $hwnd -NoCache:([bool]$req.nocache)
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
      return (Uia-MenuShortcuts $maxNodes $maxItems $maxMs $hwnd)
    }
    'invoke' {
      if ($req.dry) { return $true }
      $iid = [string]$req.iid
      $entry = $null
      if ($iid -and $script:uiaEls.ContainsKey($iid)) { $entry = $script:uiaEls[$iid] }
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
        try { $script:uiaEls.Remove($iid) } catch {}
        throw
      }
    }
    'setvalue' {
      if ($req.dry) { return $true }
      $iid = [string]$req.iid
      $entry = $null
      if ($iid -and $script:uiaEls.ContainsKey($iid)) { $entry = $script:uiaEls[$iid] }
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
    $res = Uia-MenuShortcuts ([int]$spec.maxNodes) ([int]$spec.maxItems) ([int]$spec.maxMs) $h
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
    [Console]::Out.WriteLine(([pscustomobject]@{ id = $id; ok = $true; result = $res } | ConvertTo-Json -Depth 8 -Compress))
  } catch {
    $msg = "$($_.Exception.Message)"
    [Console]::Out.WriteLine(([pscustomobject]@{ id = $id; ok = $false; error = $msg } | ConvertTo-Json -Depth 4 -Compress))
  }
}