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
Add-Type -AssemblyName Accessibility
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$cs = @'
using System;
using Accessibility;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.Management.Automation;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Automation;

public class UiaOutItem {
  public string name { get; set; }
  public string role { get; set; }
  public bool focused { get; set; }
  public int x { get; set; }
  public int y { get; set; }
  public int w { get; set; }
  public int h { get; set; }
  public bool invoke { get; set; }
  public bool settable { get; set; }
  public bool sensitive { get; set; }
  public bool isPassword { get; set; }
  public string iid { get; set; }
  public string automationId { get; set; }
  private object elementHandle;
  private long targetWindow;
  private bool hasTargetWindow;
  public void SetElement(object el) { elementHandle = el; }
  public object GetElement() { return elementHandle; }
  public void SetTargetWindow(long hwnd) { targetWindow = hwnd; hasTargetWindow = true; }
  public long TargetWindowOr(long fallback) { return hasTargetWindow ? targetWindow : fallback; }
}
public class UiaScanResult {
  public List<UiaOutItem> items = new List<UiaOutItem>();
  public bool cacheAvailable;
}
public class UiaHandleEntry {
  public object el { get; set; }
  public DateTime at { get; set; }
  public bool sensitive { get; set; }
}
public class NumberedOutItem {
  public int id { get; set; }
  public string name { get; set; }
  public string role { get; set; }
  public bool focused { get; set; }
  public int x { get; set; }
  public int y { get; set; }
  public int w { get; set; }
  public int h { get; set; }
  public bool invoke { get; set; }
  public bool settable { get; set; }
  public bool sensitive { get; set; }
  public bool isPassword { get; set; }
  public string automationId { get; set; }
  public string iid { get; set; }
  public string source { get; set; }
  public long window { get; set; }
}
public class ForegroundInfo {
  public string hwnd { get; set; }
  public string title { get; set; }
  public string process { get; set; }
  public string exe { get; set; }
  public string exePath { get; set; }
  public int pid { get; set; }
  public int[] rect { get; set; }
  public int dpi { get; set; }
  public string desktopName { get; set; }
  public bool secureDesktop { get; set; }
  public string defaultBrowser { get; set; }
}
public class VisibleWindowInfo {
  public string hwnd { get; set; }
  public string title { get; set; }
  public int pid { get; set; }
  public string process { get; set; }
  public string exe { get; set; }
  public int[] rect { get; set; }
  public bool iconic { get; set; }
  public bool foreground { get; set; }
  public int dpi { get; set; }
  public int order { get; set; }
}
public class MonitorRect {
  public int left { get; set; }
  public int top { get; set; }
  public int width { get; set; }
  public int height { get; set; }
}
public class MonitorInfo {
  public int index { get; set; }
  public string name { get; set; }
  public bool primary { get; set; }
  public MonitorRect bounds { get; set; }
  public MonitorRect workArea { get; set; }
}
public class MonitorSelection {
  public int left { get; set; }
  public int top { get; set; }
  public int width { get; set; }
  public int height { get; set; }
  public int index { get; set; }
  public string name { get; set; }
  public bool primary { get; set; }
  public string mode { get; set; }
  public List<MonitorInfo> monitors { get; set; }
}
public class CaptureRectInfo {
  public int x { get; set; }
  public int y { get; set; }
  public int w { get; set; }
  public int h { get; set; }
  public string mode { get; set; }
}
public class SnapJpegResult {
  public int width { get; set; }
  public int height { get; set; }
  public string jpeg { get; set; }
  public int bytes { get; set; }
  public string error { get; set; }
}
public class MsaaShortcutItem {
  public string keys { get; set; }
  public string use { get; set; }
  public string role { get; set; }
  public string source { get; set; }
}
public class MsaaScanResult {
  public List<MsaaShortcutItem> shortcuts = new List<MsaaShortcutItem>();
  public int scanned;
  public bool truncated;
  public bool stale;
}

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
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hwnd);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hwnd, IntPtr dc);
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
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool PostMessageW(IntPtr h, uint msg, IntPtr wParam, IntPtr lParam);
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
  [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr hdc);
  [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr hdc);
  [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr hdc, IntPtr obj);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
  [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr dest, int x, int y, int w, int h, IntPtr src, int sx, int sy, uint rop);
  [StructLayout(LayoutKind.Sequential)] struct BITMAPINFOHEADER { public uint biSize; public int biWidth, biHeight; public ushort biPlanes, biBitCount; public uint biCompression, biSizeImage; public int biXPelsPerMeter, biYPelsPerMeter; public uint biClrUsed, biClrImportant; }
  [StructLayout(LayoutKind.Sequential)] struct BITMAPINFO { public BITMAPINFOHEADER bmiHeader; public uint bmiColors; }
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr hdc, ref BITMAPINFO bmi, uint usage, out IntPtr bits, IntPtr hSection, uint offset);

  // Per-monitor DPI aware (v2) so coordinates and UIA rects stay in physical
  // pixels on every monitor even when displays use different scaling factors.
  public static void Init() {
    try {
      bool ok = false;
      try { ok = SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch {}
      if (!ok) {
        try { ok = SetProcessDpiAwareness(2) == 0; } catch {}
        if (!ok) { try { SetProcessDPIAware(); } catch {} }
      }
    } catch {}
    // Warm the thread pool / Parallel machinery during host startup so the
    // first diff or downscale does not pay a multi-hundred-ms cold-start.
    try {
      int n = Math.Min(Environment.ProcessorCount, 8);
      if (n < 2) n = 2;
      System.Threading.ThreadPool.SetMinThreads(n, n);
      Parallel.For(0, n, i => { try { System.Threading.Thread.Sleep(2); } catch {} });
    } catch {}
  }

  public static bool WindowExists(long h) { return h != 0 && IsWindow(new IntPtr(h)); }
  public static bool WindowVisible(long h) { return h != 0 && IsWindowVisible(new IntPtr(h)); }
  public static bool WindowIconic(long h) { return h != 0 && IsIconic(new IntPtr(h)); }
  public static bool WindowShow(long h, int cmd) { try { return ShowWindow(new IntPtr(h), cmd); } catch { return false; } }
  public static bool WindowMove(long h, int x, int y, int w, int hh) {
    try { return SetWindowPos(new IntPtr(h), IntPtr.Zero, x, y, w, hh, 0x0004 | 0x0010); } catch { return false; }
  }
  public static bool WindowClose(long h) {
    try { return PostMessageW(new IntPtr(h), 0x0010, IntPtr.Zero, IntPtr.Zero); } catch { return false; }
  }

  // Visible top-level windows for listwindows; mirrors native window_ops.rs
  // (visible + non-cloaked + titled + valid rect; excludes own process, helper
  // and shell surfaces). Filtering/ordering/limit are applied by the PowerShell
  // wrapper so both hosts return the same JSON shape.
  public static List<VisibleWindowInfo> ListVisibleWindows(int ownPid) {
    var res = new List<VisibleWindowInfo>();
    long fg = ForegroundLong();
    var exeCache = new Dictionary<int, string>();
    int order = 0;
    try {
      EnumWindows((h, l) => {
        if (!IsWindowVisible(h) || IsCloakedWindow(h)) return true;
        long hv = h.ToInt64();
        string title = WindowTitle(hv);
        if (string.IsNullOrWhiteSpace(title)) return true;
        int pid = WindowPid(hv);
        if (pid <= 0 || pid == ownPid) return true;
        string exe;
        if (!exeCache.TryGetValue(pid, out exe)) {
          string path = "";
          try { path = ProcessPath(pid) ?? ""; } catch {}
          try { exe = path.Length > 0 ? (System.IO.Path.GetFileName(path) ?? "") : ""; } catch { exe = ""; }
          exeCache[pid] = exe;
        }
        if (string.Equals(exe, "openskyd.exe", StringComparison.OrdinalIgnoreCase)) return true;
        string cls = WindowClass(hv);
        string lc = (cls ?? "").ToLowerInvariant();
        if (lc == "progman" || lc == "workerw" || lc == "shell_traywnd" || lc == "shell_secondarytraywnd") return true;
        int[] rect = WindowRect(hv);
        if (rect == null || rect.Length < 4 || rect[2] <= 0 || rect[3] <= 0) return true;
        order++;
        res.Add(new VisibleWindowInfo {
          hwnd = hv.ToString(CultureInfo.InvariantCulture), title = title, pid = pid,
          process = cls ?? "", exe = exe ?? "", rect = rect, iconic = IsIconic(h),
          foreground = hv == fg, dpi = Dpi(hv), order = order
        });
        return true;
      }, IntPtr.Zero);
    } catch {}
    return res;
  }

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
      using (var full = CaptureRect(new Rectangle(b.X, b.Y, b.Width, b.Height))) {
        using (var small = MakeScaled(full, nw, nh))
          images.Add(small.Clone(new Rectangle(0, 0, nw, nh), PixelFormat.Format24bppRgb));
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
  // The before reference is kept as a DIB capture: no full-frame Marshal.Copy
  // on mark; diff chunks copy the mark rows they need in parallel.
  static DibFrame markFrame; static int markW, markH;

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

  // Optional DXGI Desktop Duplication path for the primary display and any
  // crop fully inside it. The duplication frame stays on the GPU until
  // CopyResource into a reusable primary-sized staging texture; CPU reads only
  // the requested rows of the latest desktop frame. Any init or acquire
  // failure falls back to the GDI BitBlt path in DibFrame.Refresh.
  static class DxgiGrabber {
    [StructLayout(LayoutKind.Sequential)] struct D3D11_TEXTURE2D_DESC {
      public uint Width, Height, MipLevels, ArraySize, Format, SampleCount, SampleQuality, Usage, BindFlags, CPUAccessFlags, MiscFlags;
    }
    [StructLayout(LayoutKind.Sequential)] struct D3D11_MAPPED_SUBRESOURCE {
      public IntPtr pData;
      public uint RowPitch, DepthPitch;
    }
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int ReleaseFn(IntPtr p);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int QIFn(IntPtr p, ref Guid riid, out IntPtr ppv);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int GetAdapterFn(IntPtr p, out IntPtr adapter);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int EnumOutputsFn(IntPtr p, uint index, out IntPtr output);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int OutputDescFn(IntPtr p, IntPtr desc);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int DuplicateOutputFn(IntPtr p, IntPtr device, out IntPtr dup);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int AcquireNextFrameFn(IntPtr p, uint timeout, IntPtr frameInfo, out IntPtr resource);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int ReleaseFrameFn(IntPtr p);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int CreateTexture2DFn(IntPtr p, ref D3D11_TEXTURE2D_DESC desc, IntPtr init, out IntPtr tex);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int MapFn(IntPtr p, IntPtr res, uint sub, uint mapType, uint flags, out D3D11_MAPPED_SUBRESOURCE mapped);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void UnmapFn(IntPtr p, IntPtr res, uint sub);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void CopyResourceFn(IntPtr p, IntPtr dst, IntPtr src);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate void TexDescFn(IntPtr p, out D3D11_TEXTURE2D_DESC desc);
    [DllImport("d3d11.dll")] static extern int D3D11CreateDevice(IntPtr adapter, int driverType, IntPtr software, uint flags, IntPtr featureLevels, uint featureLevelsCount, uint sdkVersion, out IntPtr device, out int featureLevel, out IntPtr context);

    static readonly object dxSync = new object();
    static IntPtr dxDevice = IntPtr.Zero, dxContext = IntPtr.Zero, dxDup = IntPtr.Zero, dxStaging = IntPtr.Zero, dxInfo = IntPtr.Zero;
    static bool dxHasFrame = false;
    static long dxNextTry = 0;
    static int dxW = 0, dxH = 0;
    // Cache the last staging frame copied into a read-only capture buffer.
    // AcquireNextFrame returning WAIT_TIMEOUT means the desktop did not change,
    // so a repeated read-only capture into the same DIB can skip Map/Copy.
    static long dxStagingSeq = 0;
    static DibFrame dxCopiedDst = null;
    static long dxCopiedSeq = -1;
    static int dxCopiedX = 0, dxCopiedY = 0, dxCopiedW = 0, dxCopiedH = 0;
    static int[] dxSrcWords = null, dxDstWords = null;
    static byte[] dxTailBuf = null;
    static readonly Guid IID_IDXGIDevice = new Guid("54ec77fa-1377-44e6-8c32-88fd5f44c84c");
    static readonly Guid IID_IDXGIOutput1 = new Guid("00cddea8-939b-4b83-a340-a685226666cc");
    static readonly Guid IID_ID3D11Texture2D = new Guid("6f15aaf2-d208-4e89-9ab4-489535d34f9c");
    const int DXGI_ERROR_WAIT_TIMEOUT = unchecked((int)0x887A0027);
    const int DXGI_ERROR_ACCESS_LOST = unchecked((int)0x887A0026);
    const int DXGI_FORMAT_B8G8R8A8_UNORM = 87;

    // COM vtable entries live for the process lifetime, so cache the marshalled
// delegates by function pointer instead of allocating new delegates on every
// capture (Acquire/Release/Copy/Map/Unmap all run through Fn<T>).
    static class VtCache<T> where T : class {
      static readonly Dictionary<IntPtr, T> map = new Dictionary<IntPtr, T>();
      public static T Get(IntPtr fp) {
        T d;
        if (!map.TryGetValue(fp, out d)) {
          d = (T)(object)Marshal.GetDelegateForFunctionPointer(fp, typeof(T));
          map[fp] = d;
        }
        return d;
      }
    }
    // All callers run under dxSync, so the vtable cache needs no extra lock.
    static T Fn<T>(IntPtr p, int slot) where T : class {
      IntPtr vt = Marshal.ReadIntPtr(p);
      return VtCache<T>.Get(Marshal.ReadIntPtr(vt, slot * IntPtr.Size));
    }
    static int Rel(IntPtr p) {
      if (p == IntPtr.Zero) return 0;
      try { return Fn<ReleaseFn>(p, 2)(p); } catch { return -1; }
    }
    static void ResetLocked() {
      dxHasFrame = false;
      dxCopiedDst = null; dxCopiedSeq = -1;
      try { if (dxStaging != IntPtr.Zero) Rel(dxStaging); } catch {}
      dxStaging = IntPtr.Zero;
      try { if (dxDup != IntPtr.Zero) Rel(dxDup); } catch {}
      dxDup = IntPtr.Zero;
      try { if (dxContext != IntPtr.Zero) Rel(dxContext); } catch {}
      dxContext = IntPtr.Zero;
      try { if (dxDevice != IntPtr.Zero) Rel(dxDevice); } catch {}
      dxDevice = IntPtr.Zero;
      if (dxInfo != IntPtr.Zero) { try { Marshal.FreeHGlobal(dxInfo); } catch {} dxInfo = IntPtr.Zero; }
      dxW = 0; dxH = 0;
    }
    static bool InitLocked(Rectangle primary) {
      ResetLocked();
      IntPtr dxgiDev = IntPtr.Zero, adapter = IntPtr.Zero, out1 = IntPtr.Zero, outDesc = IntPtr.Zero;
      bool ok = false;
      try {
        int level;
        int hr = D3D11CreateDevice(IntPtr.Zero, 1, IntPtr.Zero, 0x20, IntPtr.Zero, 0, 7, out dxDevice, out level, out dxContext);
        if (hr != 0 || dxDevice == IntPtr.Zero || dxContext == IntPtr.Zero) return false;
        Guid iid = IID_IDXGIDevice;
        hr = Fn<QIFn>(dxDevice, 0)(dxDevice, ref iid, out dxgiDev);
        if (hr != 0 || dxgiDev == IntPtr.Zero) return false;
        hr = Fn<GetAdapterFn>(dxgiDev, 7)(dxgiDev, out adapter);
        if (hr != 0 || adapter == IntPtr.Zero) return false;
        outDesc = Marshal.AllocHGlobal(96);
        for (uint i = 0; i < 16; i++) {
          IntPtr output = IntPtr.Zero;
          hr = Fn<EnumOutputsFn>(adapter, 7)(adapter, i, out output);
          if (hr != 0 || output == IntPtr.Zero) break;
          for (int z = 0; z < 96; z++) Marshal.WriteByte(outDesc, z, 0);
          int hd = Fn<OutputDescFn>(output, 7)(output, outDesc);
          // DXGI_OUTPUT_DESC is read from a raw buffer: marshalling its
          // inline WCHAR[32] DeviceName through a delegate leaves zeroed
          // fields on some .NET Framework builds. Offsets: RECT at 64,
          // AttachedToDesktop at 80.
          int dl = Marshal.ReadInt32(outDesc, 64), dt = Marshal.ReadInt32(outDesc, 68);
          int dr = Marshal.ReadInt32(outDesc, 72), db = Marshal.ReadInt32(outDesc, 76);
          int att = Marshal.ReadInt32(outDesc, 80);
          bool match = hd == 0 && att != 0 && dl == primary.X && dt == primary.Y && dr == primary.X + primary.Width && db == primary.Y + primary.Height;
          if (!match) { Rel(output); continue; }
          Guid iidOut = IID_IDXGIOutput1;
          hr = Fn<QIFn>(output, 0)(output, ref iidOut, out out1);
          Rel(output);
          if (hr == 0 && out1 != IntPtr.Zero) break;
          out1 = IntPtr.Zero;
        }
        if (out1 == IntPtr.Zero) return false;
        IntPtr dup = IntPtr.Zero;
        // IDXGIOutput1::DuplicateOutput is vtable slot 22 (after GetDisplayModeList1,
        // FindClosestMatchingMode1 and GetDisplaySurfaceData1).
        hr = Fn<DuplicateOutputFn>(out1, 22)(out1, dxDevice, out dup);
        if (hr != 0 || dup == IntPtr.Zero) return false;
        dxDup = dup;
        D3D11_TEXTURE2D_DESC sd = new D3D11_TEXTURE2D_DESC();
        sd.Width = (uint)primary.Width; sd.Height = (uint)primary.Height; sd.MipLevels = 1; sd.ArraySize = 1;
        sd.Format = DXGI_FORMAT_B8G8R8A8_UNORM; sd.SampleCount = 1; sd.Usage = 3; sd.CPUAccessFlags = 0x20000;
        hr = Fn<CreateTexture2DFn>(dxDevice, 5)(dxDevice, ref sd, IntPtr.Zero, out dxStaging);
        if (hr != 0 || dxStaging == IntPtr.Zero) return false;
        dxInfo = Marshal.AllocHGlobal(64);
        if (dxInfo == IntPtr.Zero) return false;
        dxW = primary.Width; dxH = primary.Height; dxHasFrame = false;
        ok = true;
        return true;
      } catch { return false; }
      finally {
        try { if (out1 != IntPtr.Zero) Rel(out1); } catch {}
        try { if (outDesc != IntPtr.Zero) Marshal.FreeHGlobal(outDesc); } catch {}
        try { if (adapter != IntPtr.Zero) Rel(adapter); } catch {}
        try { if (dxgiDev != IntPtr.Zero) Rel(dxgiDev); } catch {}
        if (!ok) ResetLocked();
      }
    }
    // Returns true when dxStaging holds a desktop frame (fresh or cached).
    static bool AcquireIntoStagingLocked(out bool reset) {
      reset = false;
      int attempts = dxHasFrame ? 2 : 3;
      for (int attempt = 0; attempt < attempts; attempt++) {
        uint timeout = dxHasFrame ? 0u : 20u;
        IntPtr res = IntPtr.Zero;
        int hr = Fn<AcquireNextFrameFn>(dxDup, 8)(dxDup, timeout, dxInfo, out res);
        if (hr == DXGI_ERROR_WAIT_TIMEOUT) break;
        if (hr != 0) {
          if (res != IntPtr.Zero) { try { Rel(res); } catch {} }
          reset = true;
          return false;
        }
        bool got = false;
        try {
          long lastPresent = Marshal.ReadInt64(dxInfo, 0);
          // Pointer-only updates report LastPresentTime == 0 and may leave the
          // desktop surface empty; release and look for a desktop frame.
          if (lastPresent != 0) {
            IntPtr frameTex = IntPtr.Zero;
            Guid iidTex = IID_ID3D11Texture2D;
            int qhr = Fn<QIFn>(res, 0)(res, ref iidTex, out frameTex);
            if (qhr == 0 && frameTex != IntPtr.Zero) {
              D3D11_TEXTURE2D_DESC fd;
              Fn<TexDescFn>(frameTex, 10)(frameTex, out fd);
              if (fd.Width == (uint)dxW && fd.Height == (uint)dxH && fd.Format == DXGI_FORMAT_B8G8R8A8_UNORM) {
                Fn<CopyResourceFn>(dxContext, 47)(dxContext, dxStaging, frameTex);
                got = true;
              }
              Rel(frameTex);
            }
          }
        } finally {
          try { if (Fn<ReleaseFrameFn>(dxDup, 14)(dxDup) != 0) reset = true; } catch { reset = true; }
          if (res != IntPtr.Zero) { try { Rel(res); } catch {} }
        }
        if (reset) return false;
        if (got) { dxHasFrame = true; dxStagingSeq++; return true; }
      }
      return dxHasFrame;
    }
    #if UNSAFE
    static unsafe void CopyStagingTo(DibFrame dst, D3D11_MAPPED_SUBRESOURCE mapped, int offX, int offY) {
      int w = dst.Width, h = dst.Height;
      IntPtr pData = mapped.pData;
      int pitch = (int)mapped.RowPitch;
      // Large frames are converted in parallel row bands; each band writes
      // disjoint destination rows while reading the immutable mapped staging
      // texture. Small crops stay on the current thread to avoid Parallel.For
      // overhead dominating short captures.
      if ((long)w * h >= 262144 && h >= 64) {
        int chunks = Math.Min(8, Math.Max(2, Environment.ProcessorCount / 2));
        Parallel.For(0, chunks, c => {
          int y0 = (c * h) / chunks, y1 = ((c + 1) * h) / chunks;
          if (y1 > y0) CopyStagingRows(pData, pitch, dst, offX, offY, y0, y1);
        });
      } else {
        CopyStagingRows(pData, pitch, dst, offX, offY, 0, h);
      }
    }
    static unsafe void CopyStagingRows(IntPtr pData, int pitch, DibFrame dst, int offX, int offY, int y0, int y1) {
      int w = dst.Width;
      int groups = w >> 2, rem = w - (groups << 2), end = groups << 2;
      byte* sb = (byte*)pData.ToPointer();
      byte* db = (byte*)dst.Bits.ToPointer();
      int dstride = dst.Stride;
      for (int y = y0; y < y1; y++) {
        byte* sp = sb + (offY + y) * pitch + offX * 4;
        byte* dp = db + y * dstride;
        for (int x = 0; x < end; x += 4) {
          uint s0 = *(uint*)(sp + x * 4);
          uint s1 = *(uint*)(sp + x * 4 + 4);
          uint s2 = *(uint*)(sp + x * 4 + 8);
          uint s3 = *(uint*)(sp + x * 4 + 12);
          uint* o = (uint*)(dp + (x >> 2) * 12);
          o[0] = (s0 & 0x00FFFFFFu) | ((s1 & 0xFFu) << 24);
          o[1] = ((s1 >> 8) & 0xFFFFu) | ((s2 & 0xFFFFu) << 16);
          o[2] = ((s2 >> 16) & 0xFFu) | ((s3 & 0xFFFFFFu) << 8);
        }
        if (rem > 0) {
          byte* tp = dp + groups * 12;
          for (int x = end; x < w; x++) {
            uint s = *(uint*)(sp + x * 4);
            *tp++ = (byte)s; *tp++ = (byte)(s >> 8); *tp++ = (byte)(s >> 16);
          }
        }
      }
    }
#else
    static void CopyStagingTo(DibFrame dst, D3D11_MAPPED_SUBRESOURCE mapped, int offX, int offY) {
      int w = dst.Width, h = dst.Height;
      int groups = w >> 2, rem = w - (groups << 2), end = groups << 2;
      int fullWords = groups * 3;
      if (dxSrcWords == null || dxSrcWords.Length < w) dxSrcWords = new int[w];
      int wordCap = fullWords + 3;
      if (dxDstWords == null || dxDstWords.Length < wordCap) dxDstWords = new int[wordCap];
      if (rem > 0 && (dxTailBuf == null || dxTailBuf.Length < 12)) dxTailBuf = new byte[12];
      int[] src = dxSrcWords, outw = dxDstWords;
      byte[] tail = dxTailBuf;
      IntPtr bits = dst.Bits;
      int pitch = (int)mapped.RowPitch, dstride = dst.Stride;
      for (int y = 0; y < h; y++) {
        // One row of BGRA pixels into managed ints, then pack four pixels
        // (16 bytes) into three BGR words (12 bytes) so the inner loop does
        // 3 writes per 4 pixels instead of 12 per-pixel byte accesses.
        Marshal.Copy(IntPtr.Add(mapped.pData, (offY + y) * pitch + offX * 4), src, 0, w);
        int di = 0;
        for (int x = 0; x < end; x += 4) {
          uint s0 = (uint)src[x], s1 = (uint)src[x + 1], s2 = (uint)src[x + 2], s3 = (uint)src[x + 3];
          outw[di++] = (int)((s0 & 0x00FFFFFFu) | ((s1 & 0xFFu) << 24));
          outw[di++] = (int)(((s1 >> 8) & 0xFFFFu) | ((s2 & 0xFFFFu) << 16));
          outw[di++] = (int)(((s2 >> 16) & 0xFFu) | ((s3 & 0xFFFFFFu) << 8));
        }
        IntPtr dstRow = IntPtr.Add(bits, y * dstride);
        if (fullWords > 0) Marshal.Copy(outw, 0, dstRow, fullWords);
        if (rem > 0) {
          int ti = 0;
          for (int x = end; x < w; x++) {
            uint s = (uint)src[x];
            tail[ti++] = (byte)s; tail[ti++] = (byte)(s >> 8); tail[ti++] = (byte)(s >> 16);
          }
          Marshal.Copy(tail, 0, IntPtr.Add(dstRow, fullWords * 4), ti);
        }
      }
    }
#endif
    // Read-only downscale straight from the mapped staging frame into a
    // caller-provided 24bpp buffer; avoids copying the full frame into a DIB
    // for snap/zoom paths that only encode a scaled JPEG. Returns false so
    // callers fall back to the existing DIB/GDI path when DXGI cannot serve
    // the rect or the build has no unsafe scaler.
    public static bool TryCaptureScaled(Rectangle r, int nw, int nh, byte[] dst, int dstride) {
#if UNSAFE
      if (dst == null || r.Width <= 0 || r.Height <= 0 || nw < 2 || nh < 2) return false;
      if (nw >= r.Width && nh >= r.Height) return false;
      int pw = GetSystemMetrics(0), ph = GetSystemMetrics(1);
      if (pw < 64 || ph < 64) return false;
      if (r.X < 0 || r.Y < 0 || r.Width < 1 || r.Height < 1 || r.X > pw - r.Width || r.Y > ph - r.Height) return false;
      lock (dxSync) {
        long now = DateTime.UtcNow.Ticks;
        if (dxDup != IntPtr.Zero && (pw != dxW || ph != dxH)) ResetLocked();
        if (dxDup == IntPtr.Zero) {
          if (now < dxNextTry) return false;
          if (!InitLocked(new Rectangle(0, 0, pw, ph))) { dxNextTry = now + 50L * 1000L * 1000L; return false; }
        }
        if (dxW != pw || dxH != ph) return false;
        bool reset = false;
        if (!AcquireIntoStagingLocked(out reset)) {
          if (reset) { ResetLocked(); dxNextTry = DateTime.UtcNow.Ticks + 50L * 1000L * 1000L; }
          return false;
        }
        D3D11_MAPPED_SUBRESOURCE mapped;
        int hr = Fn<MapFn>(dxContext, 14)(dxContext, dxStaging, 0, 1, 0, out mapped);
        if (hr != 0) { ResetLocked(); dxNextTry = DateTime.UtcNow.Ticks + 50L * 1000L * 1000L; return false; }
        bool ok = mapped.pData != IntPtr.Zero;
        try {
          if (ok) {
            int pitch = (int)mapped.RowPitch;
            IntPtr sbase = IntPtr.Add(mapped.pData, (int)((long)r.Y * pitch + (long)r.X * 4));
            BoxScaleBgra24(sbase, pitch, r.Width, r.Height, dst, dstride, nw, nh);
          }
        } catch { ok = false; }
        finally { try { Fn<UnmapFn>(dxContext, 15)(dxContext, dxStaging, 0); } catch { ok = false; } }
        if (!ok) { ResetLocked(); dxNextTry = DateTime.UtcNow.Ticks + 50L * 1000L * 1000L; return false; }
        return true;
      }
#else
      return false;
#endif
    }
    public static void ForgetCopied(DibFrame dst) {
      lock (dxSync) {
        if (ReferenceEquals(dxCopiedDst, dst)) { dxCopiedDst = null; dxCopiedSeq = -1; }
      }
    }
    public static bool TryRefresh(DibFrame dst, Rectangle r, bool allowCachedFrame, out bool reused) {
      reused = false;
      if (dst == null || dst.Width < 64 || dst.Height < 64) return false;
      if (dst.Width != r.Width || dst.Height != r.Height) return false;
      int pw = GetSystemMetrics(0), ph = GetSystemMetrics(1);
      if (pw < 64 || ph < 64) return false;
      // Any crop fully inside the primary display can be sliced out of the
      // duplicated primary frame; multi-monitor/off-primary rects use GDI.
      if (r.X < 0 || r.Y < 0 || r.Width < 1 || r.Height < 1 || r.X > pw - r.Width || r.Y > ph - r.Height) return false;
      lock (dxSync) {
        long now = DateTime.UtcNow.Ticks;
        // Primary resolution changes invalidate the duplication/staging pair.
        if (dxDup != IntPtr.Zero && (pw != dxW || ph != dxH)) ResetLocked();
        if (dxDup == IntPtr.Zero) {
          if (now < dxNextTry) return false;
          if (!InitLocked(new Rectangle(0, 0, pw, ph))) { dxNextTry = now + 50L * 1000L * 1000L; return false; }
        }
        if (dxW != pw || dxH != ph) return false;
        bool reset = false;
        if (!AcquireIntoStagingLocked(out reset)) {
          if (reset) { ResetLocked(); dxNextTry = DateTime.UtcNow.Ticks + 50L * 1000L * 1000L; }
          return false;
        }
        if (allowCachedFrame && ReferenceEquals(dxCopiedDst, dst) && dxCopiedSeq == dxStagingSeq &&
            dxCopiedX == r.X && dxCopiedY == r.Y && dxCopiedW == r.Width && dxCopiedH == r.Height) { reused = true; return true; }
        D3D11_MAPPED_SUBRESOURCE mapped;
        int hr = Fn<MapFn>(dxContext, 14)(dxContext, dxStaging, 0, 1, 0, out mapped);
        if (hr != 0) { ResetLocked(); dxNextTry = DateTime.UtcNow.Ticks + 50L * 1000L * 1000L; return false; }
        bool ok = true;
        try { CopyStagingTo(dst, mapped, r.X, r.Y); }
        catch { ok = false; }
        finally { try { Fn<UnmapFn>(dxContext, 15)(dxContext, dxStaging, 0); } catch { ok = false; } }
        if (!ok) { ResetLocked(); dxNextTry = DateTime.UtcNow.Ticks + 50L * 1000L * 1000L; return false; }
        if (allowCachedFrame) {
          dxCopiedDst = dst; dxCopiedSeq = dxStagingSeq;
          dxCopiedX = r.X; dxCopiedY = r.Y; dxCopiedW = r.Width; dxCopiedH = r.Height;
        } else if (ReferenceEquals(dxCopiedDst, dst)) {
          dxCopiedDst = null; dxCopiedSeq = -1;
        }
        return true;
      }
    }
  }

  // Direct 24bpp DIB screen capture: BitBlt straight into a top-down DIB
  // section (no GDI+ CopyFromScreen overhead and no intermediate bitmap).
  // The Bitmap wrapper is created lazily only for paths that need GDI+
  // drawing/JPEG encoding; hashing and diffing read Bits directly.
  sealed class DibFrame : IDisposable {
    public readonly int Width, Height, Stride;
    public readonly IntPtr Bits;
    Bitmap bmp;
    IntPtr hbmp;
    bool disposed;
    public Bitmap Bmp {
      get {
        if (bmp == null) bmp = new Bitmap(Width, Height, Stride, PixelFormat.Format24bppRgb, Bits);
        return bmp;
      }
    }
    public DibFrame(Rectangle r) : this(r.Width, r.Height) {
      try { Refresh(r); }
      catch {
        if (hbmp != IntPtr.Zero) { try { DeleteObject(hbmp); } catch {} hbmp = IntPtr.Zero; }
        throw;
      }
    }
    public DibFrame(int width, int height) {
      if (width < 1) width = 1;
      if (height < 1) height = 1;
      Width = width; Height = height;
      Stride = ((Width * 24 + 31) / 32) * 4;
      var bi = new BITMAPINFO();
      bi.bmiHeader.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
      bi.bmiHeader.biWidth = Width;
      bi.bmiHeader.biHeight = -Height;
      bi.bmiHeader.biPlanes = 1;
      bi.bmiHeader.biBitCount = 24;
      bi.bmiHeader.biCompression = 0;
      IntPtr sdc = GetDC(IntPtr.Zero);
      if (sdc == IntPtr.Zero) throw new InvalidOperationException("Display unavailable");
      try {
        IntPtr bits;
        hbmp = CreateDIBSection(sdc, ref bi, 0, out bits, IntPtr.Zero, 0);
        if (hbmp == IntPtr.Zero || bits == IntPtr.Zero) throw new InvalidOperationException("Screen buffer unavailable");
        Bits = bits;
      } catch {
        if (hbmp != IntPtr.Zero) { try { DeleteObject(hbmp); } catch {} hbmp = IntPtr.Zero; }
        throw;
      } finally {
        try { ReleaseDC(IntPtr.Zero, sdc); } catch {}
      }
    }
    public bool Disposed { get { return disposed; } }
    // Reuse the existing DIB allocation for a new capture of the same size
    // (skips CreateDIBSection / 16 MB kernel allocation churn).
    public void Refresh(Rectangle r, bool allowCachedFrame = false) {
      bool reused;
      Refresh(r, allowCachedFrame, out reused);
    }
    public void Refresh(Rectangle r, bool allowCachedFrame, out bool reused) {
      reused = false;
      if (disposed) throw new ObjectDisposedException("DibFrame");
      try { if (DxgiGrabber.TryRefresh(this, r, allowCachedFrame, out reused)) return; } catch { reused = false; }
      DxgiGrabber.ForgetCopied(this);
      IntPtr sdc = GetDC(IntPtr.Zero);
      if (sdc == IntPtr.Zero) throw new InvalidOperationException("Display unavailable");
      IntPtr mdc = IntPtr.Zero, old = IntPtr.Zero;
      try {
        mdc = CreateCompatibleDC(sdc);
        if (mdc == IntPtr.Zero) throw new InvalidOperationException("Display capture unavailable");
        old = SelectObject(mdc, hbmp);
        if (!BitBlt(mdc, 0, 0, Width, Height, sdc, r.X, r.Y, 0x40CC0020))
          throw new InvalidOperationException("Screen capture failed");
      } finally {
        if (mdc != IntPtr.Zero) {
          if (old != IntPtr.Zero) { try { SelectObject(mdc, old); } catch {} }
          try { DeleteDC(mdc); } catch {}
        }
        try { ReleaseDC(IntPtr.Zero, sdc); } catch {}
      }
    }
    // Copy a same-size sub-rectangle from another DIB (memory-to-memory, no
    // screen read). Lets a settled-screen sample double as the next snapshot.
    public void CopyFrom(DibFrame src, int sx, int sy) {
      if (disposed) throw new ObjectDisposedException("DibFrame");
      if (src == null || src.disposed) throw new ArgumentException("source frame unavailable");
      if (sx < 0 || sy < 0 || sx + Width > src.Width || sy + Height > src.Height) throw new ArgumentOutOfRangeException("sx");
      DxgiGrabber.ForgetCopied(this);
      IntPtr sdc = GetDC(IntPtr.Zero);
      if (sdc == IntPtr.Zero) throw new InvalidOperationException("Display unavailable");
      IntPtr ddc = IntPtr.Zero, cdc = IntPtr.Zero, oldD = IntPtr.Zero, oldS = IntPtr.Zero;
      try {
        ddc = CreateCompatibleDC(sdc);
        cdc = CreateCompatibleDC(sdc);
        if (ddc == IntPtr.Zero || cdc == IntPtr.Zero) throw new InvalidOperationException("Screen buffer unavailable");
        oldD = SelectObject(ddc, hbmp);
        oldS = SelectObject(cdc, src.hbmp);
        if (!BitBlt(ddc, 0, 0, Width, Height, cdc, sx, sy, 0x00CC0020))
          throw new InvalidOperationException("Screen buffer copy failed");
      } finally {
        if (ddc != IntPtr.Zero) {
          if (oldD != IntPtr.Zero) { try { SelectObject(ddc, oldD); } catch {} }
          try { DeleteDC(ddc); } catch {}
        }
        if (cdc != IntPtr.Zero) {
          if (oldS != IntPtr.Zero) { try { SelectObject(cdc, oldS); } catch {} }
          try { DeleteDC(cdc); } catch {}
        }
        try { ReleaseDC(IntPtr.Zero, sdc); } catch {}
      }
    }
    public void Dispose() {
      if (disposed) return;
      disposed = true;
      DxgiGrabber.ForgetCopied(this);
      if (bmp != null) { try { bmp.Dispose(); } catch {} bmp = null; }
      if (hbmp != IntPtr.Zero) { try { DeleteObject(hbmp); } catch {} hbmp = IntPtr.Zero; }
    }
  }

  
  static int markX = 0, markY = 0;
  // Pre-action batch mark copy. Settle/verify mark captures refresh markFrame
  // in place, so DiffMarkBoth reads this saved batch baseline instead.
  static DibFrame beforeMarkFrame = null;
  static int beforeMarkX = 0, beforeMarkY = 0;

  // Capture a desktop rectangle into the reusable in-memory buffer (before reference).
  public static int[] MarkScreenRect(int x, int y, int w, int h) {
    Rectangle r = ClampToVirtual(x, y, w, h);
    var prev = markFrame;
    if (prev != null && !prev.Disposed && prev.Width == r.Width && prev.Height == r.Height) {
      prev.Refresh(r);
      markX = r.X; markY = r.Y;
      return new int[] { r.X, r.Y, prev.Width, prev.Height };
    }
    var frame = CaptureRect(r);
    markW = frame.Width; markH = frame.Height;
    markX = r.X; markY = r.Y;
    markFrame = frame;
    if (prev != null) { try { prev.Dispose(); } catch {} }
    return new int[] { r.X, r.Y, frame.Width, frame.Height };
  }

  public static int[] MarkScreen() {
    var b = System.Windows.Forms.Screen.PrimaryScreen.Bounds;
    return MarkScreenRect(b.X, b.Y, b.Width, b.Height);
  }

  // Save a private copy of the current mark as the batch before-mark.
  public static void SaveBeforeMark() {
    var src = markFrame;
    if (src == null || src.Disposed) return;
    DibFrame copy = null;
    try {
      copy = new DibFrame(src.Width, src.Height);
      copy.CopyFrom(src, 0, 0);
      var prev = beforeMarkFrame;
      beforeMarkFrame = copy; beforeMarkX = markX; beforeMarkY = markY;
      copy = null;
      if (prev != null) { try { prev.Dispose(); } catch {} }
    } catch {
      if (copy != null) { try { copy.Dispose(); } catch {} }
    }
  }

  // Async mark capture: the worker captures while the host scans focus/UIA,
  // then MarkFinish() publishes the frame used by DiffMark* and returns the rect.
  static DibFrame amFrame = null; static int amW = 0, amH = 0, amX = 0, amY = 0;
  static string amErr = null;
  static readonly object amSync = new object();
  static bool amFinished = true;
  static int amGen = 0;
  public static void MarkStart(int x, int y, int w, int h) {
    lock (amSync) {
      int gen = ++amGen;
      var staleAm = amFrame; amFrame = null; if (staleAm != null) { try { staleAm.Dispose(); } catch {} }
      amErr = null;
      amFinished = false;
      try {
        Rectangle r = ClampToVirtual(x, y, w, h);
        int rx = r.X, ry = r.Y, rw = r.Width, rh = r.Height;
        bool queued = System.Threading.ThreadPool.QueueUserWorkItem(delegate(object state) {
          try {
            var frame = CaptureRect(new Rectangle(rx, ry, rw, rh));
            // Drop the result when a newer MarkStart has superseded this capture.
            lock (amSync) {
              if (gen == amGen) { amW = frame.Width; amH = frame.Height; amX = rx; amY = ry; amFrame = frame; }
              else { try { frame.Dispose(); } catch {} }
            }
          } catch (Exception e) {
            lock (amSync) { if (gen == amGen) amErr = e.Message; }
          } finally {
            lock (amSync) {
              if (gen == amGen) { amFinished = true; Monitor.PulseAll(amSync); }
            }
          }
        });
        if (!queued && gen == amGen) {
          amErr = "screen capture worker queue unavailable";
          amFinished = true;
          Monitor.PulseAll(amSync);
        }
      } catch (Exception e) {
        if (gen == amGen) { amErr = e.Message; amFinished = true; Monitor.PulseAll(amSync); }
      }
    }
  }
  public static int[] MarkFinish() {
    DibFrame frame = null;
    bool ok = false;
    lock (amSync) {
      DateTime deadline = DateTime.UtcNow.AddMilliseconds(8000);
      while (!amFinished) {
        int left = (int)(deadline - DateTime.UtcNow).TotalMilliseconds;
        if (left <= 0) break;
        Monitor.Wait(amSync, left);
      }
      bool timedOut = !amFinished;
      if (timedOut) { amGen++; amFinished = true; }
      frame = amFrame; amFrame = null;
      ok = !timedOut && frame != null && amErr == null;
    }
    if (!ok || frame == null) {
      if (frame != null) { try { frame.Dispose(); } catch {} }
      return null;
    }
    var prev = markFrame;
    markFrame = frame; markW = frame.Width; markH = frame.Height; markX = amX; markY = amY;
    if (prev != null) { try { prev.Dispose(); } catch {} }
    return new int[] { markX, markY, markW, markH };
  }

  // Diff one raw 24bpp capture against the mark inside (rx,ry,rw,rh).
  // Rows are independent: large regions are split into chunks across cores.
  // Row scratch buffers are thread-local so repeated change polls keep GC quiet.
  [ThreadStatic] static byte[] diffRowBuf = null;
  [ThreadStatic] static byte[] diffMarkRowBuf = null;
  static long DiffRows(IntPtr bits, int stride, IntPtr mbits, int mstride, int rx, int baseY, int y0, int y1, int rowBytes) {
    byte[] row = diffRowBuf;
    if (row == null || row.Length < rowBytes) { row = new byte[rowBytes]; diffRowBuf = row; }
    byte[] mrow = diffMarkRowBuf;
    if (mrow == null || mrow.Length < rowBytes) { mrow = new byte[rowBytes]; diffMarkRowBuf = mrow; }
    long local = 0;
    for (int y = y0; y < y1; y++) {
      Marshal.Copy(IntPtr.Add(bits, (baseY + y) * stride + rx * 3), row, 0, rowBytes);
      Marshal.Copy(IntPtr.Add(mbits, (baseY + y) * mstride + rx * 3), mrow, 0, rowBytes);
      for (int i = 0; i < rowBytes; i += 3) {
        int d0 = row[i] - mrow[i]; if (d0 < 0) d0 = -d0; if (d0 > 12) { local++; continue; }
        int d1 = row[i + 1] - mrow[i + 1]; if (d1 < 0) d1 = -d1; if (d1 > 12) { local++; continue; }
        int d2 = row[i + 2] - mrow[i + 2]; if (d2 < 0) d2 = -d2; if (d2 > 12) local++;
      }
    }
    return local;
  }
  static string DiffBmpRegion(IntPtr bits, int stride, DibFrame mark, int markW, int markH, int rx, int ry, int rw, int rh) {
    if (mark == null) return "0,0";
    if (rw <= 0 || rh <= 0) { rx = 0; ry = 0; rw = markW; rh = markH; }
    rx = Math.Max(0, Math.Min(rx, markW)); ry = Math.Max(0, Math.Min(ry, markH));
    rw = Math.Min(rw, markW - rx); rh = Math.Min(rh, markH - ry);
    if (rw <= 0 || rh <= 0) return "0,0";
    int rowBytes = rw * 3;
    long total = (long)rw * rh;
    long changed = 0;
    IntPtr mbits = mark.Bits;
    int mstride = mark.Stride;
    if (total <= 200000) {
      changed = DiffRows(bits, stride, mbits, mstride, rx, ry, 0, rh, rowBytes);
    } else {
      const int CHUNK = 48;
      int chunks = (rh + CHUNK - 1) / CHUNK;
      Parallel.For(0, chunks, c => {
        int y0 = c * CHUNK, y1 = Math.Min(rh, y0 + CHUNK);
        long local = DiffRows(bits, stride, mbits, mstride, rx, ry, y0, y1, rowBytes);
        if (local > 0) Interlocked.Add(ref changed, local);
      });
    }
    return changed + "," + total;
  }

  // Capture the same rectangle again and diff it against the mark inside (rx,ry,rw,rh).
  // Reusable scratch frame for diff captures (same size reuses the DIB).
  static DibFrame diffFrame = null;
  public static string DiffMarkRegion(int rx, int ry, int rw, int rh) {
    if (markFrame == null) return "nomark";
    Rectangle r = new Rectangle(markX, markY, markW, markH);
    if (diffFrame == null || diffFrame.Disposed || diffFrame.Width != r.Width || diffFrame.Height != r.Height) {
      if (diffFrame != null) { try { diffFrame.Dispose(); } catch {} }
      diffFrame = new DibFrame(r);
    } else {
      diffFrame.Refresh(r);
    }
    if (diffFrame.Width != markW || diffFrame.Height != markH) return "size-mismatch";
    return DiffBmpRegion(diffFrame.Bits, diffFrame.Stride, markFrame, markW, markH, rx, ry, rw, rh);
  }

  // Diff an already-captured snapshot frame against the saved batch before-mark
  // (or the current mark) without another GDI capture.
  static string BeforeDiffFrame(DibFrame frame, Rectangle capRect, int rx, int ry, int rw, int rh) {
    DibFrame src = beforeMarkFrame;
    int sx = beforeMarkX, sy = beforeMarkY;
    if (src == null || src.Disposed) { src = markFrame; sx = markX; sy = markY; }
    if (src == null || src.Disposed || frame == null) return "nomark";
    if (capRect.X != sx || capRect.Y != sy || frame.Width != src.Width || frame.Height != src.Height) return "mismatch";
    string whole = DiffBmpRegion(frame.Bits, frame.Stride, src, src.Width, src.Height, 0, 0, 0, 0);
    string region = (rw <= 0 || rh <= 0) ? "0,0" : DiffBmpRegion(frame.Bits, frame.Stride, src, src.Width, src.Height, rx, ry, rw, rh);
    return whole + "," + region;
  }

  // Snapshot worker computed before-mark diff: "changed,total,regionChanged,regionTotal",
  // "mismatch", or "nomark".
  public static string SnapPendingBeforeDiff() {
    if (!SnapWait()) return "nomark";
    lock (pSync) { return (pBeforeDiffGen == snapGen && pBeforeDiff != null) ? pBeforeDiff : "nomark"; }
  }

  // Snapshot worker settle check against the current mark. An unstable frame
  // becomes the next settle baseline; beforeMarkFrame is never touched.
  static void PublishMarkFrame(DibFrame frame, Rectangle capRect) {
    if (frame == null) return;
    if (markFrame == null || markFrame.Disposed || markFrame.Width != frame.Width || markFrame.Height != frame.Height) {
      var prev = markFrame;
      markFrame = new DibFrame(frame.Width, frame.Height);
      if (prev != null) { try { prev.Dispose(); } catch {} }
    }
    markW = frame.Width; markH = frame.Height; markX = capRect.X; markY = capRect.Y;
    markFrame.CopyFrom(frame, 0, 0);
  }
  static string SettleDiffFrame(DibFrame frame, Rectangle capRect) {
    if (frame == null || markFrame == null || markFrame.Disposed) return "nomark";
    if (capRect.X != markX || capRect.Y != markY || frame.Width != markW || frame.Height != markH) return "mismatch";
    string whole = DiffBmpRegion(frame.Bits, frame.Stride, markFrame, markW, markH, 0, 0, 0, 0);
    var parts = whole.Split(',');
    long changed = 0, total = 0;
    if (parts.Length < 2 || !long.TryParse(parts[0], out changed) || !long.TryParse(parts[1], out total)) return "nomark";
    if (changed > Math.Max(400, Math.Floor(total * 0.0015))) {
      try { PublishMarkFrame(frame, capRect); } catch { return "nomark"; }
    }
    return whole;
  }
  public static string SnapPendingSettleDiff() {
    if (!SnapWait()) return "nomark";
    lock (pSync) { return (pSettleDiffGen == snapGen && pSettleDiff != null) ? pSettleDiff : "nomark"; }
  }

  // Whole view + target region from ONE capture against the saved batch
  // before-mark (or the current mark when no batch mark was saved).
  public static string DiffMarkBoth(int rx, int ry, int rw, int rh) {
    DibFrame src = beforeMarkFrame;
    int sx = beforeMarkX, sy = beforeMarkY;
    if (src == null || src.Disposed) { src = markFrame; sx = markX; sy = markY; }
    if (src == null) return "nomark";
    int mw = src.Width, mh = src.Height;
    Rectangle r = new Rectangle(sx, sy, mw, mh);
    if (diffFrame == null || diffFrame.Disposed || diffFrame.Width != r.Width || diffFrame.Height != r.Height) {
      if (diffFrame != null) { try { diffFrame.Dispose(); } catch {} }
      diffFrame = new DibFrame(r);
    } else {
      diffFrame.Refresh(r);
    }
    if (diffFrame.Width != mw || diffFrame.Height != mh) return "size-mismatch";
    string whole = DiffBmpRegion(diffFrame.Bits, diffFrame.Stride, src, mw, mh, 0, 0, 0, 0);
    string region = (rw <= 0 || rh <= 0) ? "0,0" : DiffBmpRegion(diffFrame.Bits, diffFrame.Stride, src, mw, mh, rx, ry, rw, rh);
    return whole + "," + region;
  }

  // Live-mode snapshot: capture a desktop rectangle and return a downscaled JPEG in memory.
  // Cache the JPEG encoder lookup (GetImageEncoders is a GDI+ enumeration).
  static ImageCodecInfo jpegCodec = null;
  static float markerCachePx = -1f;
  static Dictionary<string, int> markerWidths = new Dictionary<string, int>();
  static Font markerFont = null; static float markerFontPx = -1f;
  static Pen markerBoxPen = null, markerBorderPen = null;
  static SolidBrush markerBadgeBrush = null, markerLabelBrush = null;
  static StringFormat markerFormat = null;
  static void EnsureMarkerStyle(float px) {
    if (markerFont == null || markerFontPx != px) {
      if (markerFont != null) { try { markerFont.Dispose(); } catch {} }
      markerFont = new Font("Segoe UI", px, FontStyle.Bold, GraphicsUnit.Pixel);
      markerFontPx = px;
    }
    if (markerBoxPen == null) {
      markerBoxPen = new Pen(Color.FromArgb(235, 23, 99, 230), 2f);
      markerBorderPen = new Pen(Color.White, 1f);
      markerBadgeBrush = new SolidBrush(Color.FromArgb(250, 23, 99, 230));
      markerLabelBrush = new SolidBrush(Color.White);
      markerFormat = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
    }
  }
  static int MarkerBadgeWidth(Graphics g2, Font font, float px, string txt) {
    if (px != markerCachePx) { markerWidths.Clear(); markerCachePx = px; }
    int bw;
    if (!markerWidths.TryGetValue(txt, out bw)) {
      bw = (int)Math.Ceiling(g2.MeasureString(txt, font).Width) + 6;
      if (markerWidths.Count > 512) markerWidths.Clear();
      markerWidths[txt] = bw;
    }
    return bw;
  }
  public static ImageCodecInfo JpegCodec() {
    if (jpegCodec == null) {
      foreach (var c in ImageCodecInfo.GetImageEncoders()) if (c.MimeType == "image/jpeg") { jpegCodec = c; break; }
    }
    return jpegCodec;
  }
  static Dictionary<long, EncoderParameters> jpegParamCache = new Dictionary<long, EncoderParameters>();
  static EncoderParameters JpegParams(long quality) {
    EncoderParameters ep;
    if (!jpegParamCache.TryGetValue(quality, out ep)) {
      if (jpegParamCache.Count >= 16) jpegParamCache.Clear();
      ep = new EncoderParameters(1);
      ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
      jpegParamCache[quality] = ep;
    }
    return ep;
  }
  static System.IO.MemoryStream jpegStreamBuf = null;
  static System.IO.MemoryStream JpegStream(int w, int h) {
    long est = ((long)w * h) / 8;
    int cap = est < 16384 ? 16384 : (est > 1048576 ? 1048576 : (int)est);
    // Reuse one encode stream across snapshots to avoid a ~87 KB LOH stream
    // allocation (and occasional growth copy) on every JPEG render.
    if (jpegStreamBuf == null) jpegStreamBuf = new System.IO.MemoryStream(cap);
    else {
      jpegStreamBuf.SetLength(0);
      jpegStreamBuf.Position = 0;
      if (jpegStreamBuf.Capacity < cap) jpegStreamBuf.Capacity = cap;
    }
    return jpegStreamBuf;
  }

  // No PNG, no disk write - one call ~130-160 ms at 2880x1920 -> 1024 wide.
  public static byte[] SnapJpegRect(int rx, int ry, int rw, int rh, int maxEdge, int quality) {
    Rectangle b = ClampToVirtual(rx, ry, rw, rh);
    int nw = b.Width, nh = b.Height;
    if (Math.Max(nw, nh) > maxEdge) {
      double s = (double)maxEdge / Math.Max(nw, nh);
      nw = Math.Max(2, (int)Math.Round(b.Width * s)); nh = Math.Max(2, (int)Math.Round(b.Height * s));
    }
    if (nw != b.Width || nh != b.Height) {
      int dstride = ((nw * 24 + 31) / 32) * 4;
      EnsureScaleDst(dstride * nh);
      if (DxgiGrabber.TryCaptureScaled(b, nw, nh, scaleDstBuf, dstride)) {
        using (var small = WrapScaled(nw, nh)) {
          var ms = JpegStream(nw, nh);
          small.Save(ms, JpegCodec(), JpegParams(quality));
          return ms.ToArray();
        }
      }
    }
    var full = CaptureSync(b, true);
    using (var small = MakeScaled(full, nw, nh)) {
      ImageCodecInfo jpg = JpegCodec();
      var ms = JpegStream(nw, nh);
      small.Save(ms, jpg, JpegParams(quality));
      return ms.ToArray();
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
    bool downscale = w0 >= nw && h0 >= nh;
    if (downscale && (nw != w0 || nh != h0)) {
      int dstride = ((nw * 24 + 31) / 32) * 4;
      EnsureScaleDst(dstride * nh);
      if (DxgiGrabber.TryCaptureScaled(src, nw, nh, scaleDstBuf, dstride)) {
        using (var scaled = WrapScaled(nw, nh)) {
          var ms = JpegStream(nw, nh);
          scaled.Save(ms, JpegCodec(), JpegParams(quality));
          return nw + "," + nh + "," + Convert.ToBase64String(ms.GetBuffer(), 0, (int)ms.Length);
        }
      }
    }
    var full = CaptureSync(src, true);
    if (downscale) {
      // Downscale or 1:1: reusable DIB area-average path avoids GDI+
      // HighQualityBicubic cost on large zoom regions.
      using (var scaled = MakeScaled(full, nw, nh)) {
        var ms = JpegStream(nw, nh);
        scaled.Save(ms, JpegCodec(), JpegParams(quality));
        return nw + "," + nh + "," + Convert.ToBase64String(ms.GetBuffer(), 0, (int)ms.Length);
      }
    }
    using (var crop = new Bitmap(nw, nh, PixelFormat.Format24bppRgb)) {
      using (var g2 = Graphics.FromImage(crop)) {
        g2.InterpolationMode = InterpolationMode.HighQualityBicubic;
        g2.PixelOffsetMode = PixelOffsetMode.HighQuality;
        g2.DrawImage(full.Bmp, new Rectangle(0, 0, nw, nh), new Rectangle(0, 0, w0, h0), GraphicsUnit.Pixel);
      }
      ImageCodecInfo jpg = JpegCodec();
      var ms = JpegStream(nw, nh);
      crop.Save(ms, jpg, JpegParams(quality));
      return nw + "," + nh + "," + Convert.ToBase64String(ms.GetBuffer(), 0, (int)ms.Length);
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
  public static ForegroundInfo GetForegroundInfo(string defaultBrowser) {
    long hwnd = ForegroundLong();
    string title = "", cls = "", exePath = "", exe = "", desk = "";
    int pid = 0, dpi = 0;
    int[] rect = new int[] { 0, 0, 0, 0 };
    try { title = WindowTitle(hwnd) ?? ""; } catch {}
    try { cls = WindowClass(hwnd) ?? ""; } catch {}
    try { pid = WindowPid(hwnd); } catch {}
    try { exePath = ProcessPath(pid) ?? ""; } catch {}
    if (exePath.Length > 0) { try { exe = System.IO.Path.GetFileName(exePath) ?? ""; } catch {} }
    try { desk = InputDesktopName() ?? ""; } catch {}
    try { rect = WindowRect(hwnd) ?? new int[] { 0, 0, 0, 0 }; } catch {}
    try { dpi = Dpi(hwnd); } catch {}
    bool secure = desk.Length > 0 && !string.Equals(desk, "Default", StringComparison.OrdinalIgnoreCase);
    return new ForegroundInfo {
      hwnd = hwnd.ToString(CultureInfo.InvariantCulture), title = title, process = cls,
      exe = exe, exePath = exePath, pid = pid, rect = rect, dpi = dpi,
      desktopName = desk, secureDesktop = secure, defaultBrowser = defaultBrowser ?? ""
    };
  }
  public static List<MonitorInfo> MonitorList() {
    var res = new List<MonitorInfo>();
    var screens = System.Windows.Forms.Screen.AllScreens;
    int i = 0;
    foreach (var s in screens) {
      i++;
      var b = s.Bounds;
      var w = s.WorkingArea;
      res.Add(new MonitorInfo {
        index = i, name = s.DeviceName ?? "", primary = s.Primary,
        bounds = new MonitorRect { left = b.X, top = b.Y, width = b.Width, height = b.Height },
        workArea = new MonitorRect { left = w.X, top = w.Y, width = w.Width, height = w.Height }
      });
    }
    return res;
  }
  public static MonitorSelection ResolveMonitorSpec(object specArg, object fgArg) {
    List<MonitorInfo> mons = MonitorList();
    string raw = "";
    if (specArg != null) {
      object sv = specArg;
      PSObject pso = specArg as PSObject;
      if (pso != null) sv = pso.BaseObject;
      raw = (sv == null ? "" : (Convert.ToString(sv, CultureInfo.InvariantCulture) ?? "")).Trim().ToLowerInvariant();
    }
    if (raw == "all" || raw == "virtual" || raw == "desktop") {
      Rectangle v = System.Windows.Forms.SystemInformation.VirtualScreen;
      return new MonitorSelection {
        left = v.X, top = v.Y, width = v.Width, height = v.Height,
        index = 0, name = "virtual", primary = false, mode = "all", monitors = mons
      };
    }
    bool isAuto = raw == "" || raw == "auto" || raw == "foreground" || raw == "fg";
    MonitorInfo picked = null;
    if (!isAuto) {
      if (raw == "primary" || raw == "main") {
        for (int i = 0; i < mons.Count; i++) { if (mons[i].primary) { picked = mons[i]; break; } }
      } else {
        int n;
        if (int.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out n)) {
          for (int i = 0; i < mons.Count; i++) { if (mons[i].index == n) { picked = mons[i]; break; } }
        } else {
          for (int i = 0; i < mons.Count; i++) {
            if ((mons[i].name ?? "").ToLowerInvariant() == raw) { picked = mons[i]; break; }
          }
          if (picked == null) {
            Match md = Regex.Match(raw, "^display(\\d+)$");
            if (md.Success) {
              int dn;
              int.TryParse(md.Groups[1].Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out dn);
              string pat = "\\\\display" + dn.ToString(CultureInfo.InvariantCulture) + "$";
              for (int i = 0; i < mons.Count; i++) {
                if (Regex.IsMatch((mons[i].name ?? "").ToLowerInvariant(), pat)) { picked = mons[i]; break; }
              }
              if (picked == null) {
                for (int i = 0; i < mons.Count; i++) { if (mons[i].index == dn) { picked = mons[i]; break; } }
              }
            }
          }
        }
      }
    }
    if (!isAuto && picked == null) {
      int cnt = mons.Count;
      string word = cnt == 1 ? "monitor" : "monitors";
      throw new Exception("Invalid monitor '" + raw + "': this PC has " + cnt + " " + word + "; use 1-" + cnt + ", 'primary', 'all' or 'auto'.");
    }
    if (picked == null && isAuto && fgArg != null) {
      try {
        int[] rect = null;
        ForegroundInfo fi = fgArg as ForegroundInfo;
        if (fi != null) rect = fi.rect;
        else {
          object rv = StableProp(fgArg, "rect");
          if (rv is int[]) rect = (int[])rv;
          else if (rv != null && !(rv is string)) {
            System.Collections.IEnumerable seq = rv as System.Collections.IEnumerable;
            if (seq != null) {
              var vals = new List<int>();
              foreach (object o in seq) { try { vals.Add(Convert.ToInt32(o, CultureInfo.CurrentCulture)); } catch { vals.Add(0); } }
              rect = vals.ToArray();
            }
          }
        }
        if (rect != null && rect.Length >= 4) {
          int fx = rect[0], fy = rect[1], fw = rect[2], fh = rect[3];
          int cx = fx + (int)Math.Round(fw / 2.0);
          int cy = fy + (int)Math.Round(fh / 2.0);
          double bestScore = -1.0;
          for (int i = 0; i < mons.Count; i++) {
            MonitorInfo m = mons[i];
            MonitorRect mb = m.bounds;
            int ix0 = Math.Max(fx, mb.left), iy0 = Math.Max(fy, mb.top);
            int ix1 = Math.Min(fx + fw, mb.left + mb.width), iy1 = Math.Min(fy + fh, mb.top + mb.height);
            double score = 0.0;
            if (ix1 > ix0 && iy1 > iy0) score = (double)(ix1 - ix0) * (double)(iy1 - iy0);
            if (cx >= mb.left && cx < mb.left + mb.width && cy >= mb.top && cy < mb.top + mb.height) score += 1e15;
            if (score > bestScore) { bestScore = score; picked = m; }
          }
        }
      } catch {}
    }
    if (picked == null) { for (int i = 0; i < mons.Count; i++) { if (mons[i].primary) { picked = mons[i]; break; } } }
    if (picked == null && mons.Count > 0) picked = mons[0];
    if (picked == null) {
      Rectangle b = System.Windows.Forms.Screen.PrimaryScreen.Bounds;
      return new MonitorSelection {
        left = b.X, top = b.Y, width = b.Width, height = b.Height,
        index = 1, name = System.Windows.Forms.Screen.PrimaryScreen.DeviceName ?? "", primary = true, mode = "monitor", monitors = mons
      };
    }
    MonitorRect pb = picked.bounds;
    return new MonitorSelection {
      left = pb.left, top = pb.top, width = pb.width, height = pb.height,
      index = picked.index, name = picked.name ?? "", primary = picked.primary, mode = "monitor", monitors = mons
    };
  }
  public static CaptureRectInfo GetCaptureRect(object fgArg, string mode, object areaArg) {
    int ax, ay, aw, ah;
    if (areaArg != null) {
      MonitorSelection ms = areaArg as MonitorSelection;
      if (ms != null) { ax = ms.left; ay = ms.top; aw = ms.width; ah = ms.height; }
      else {
        MonitorInfo mi = areaArg as MonitorInfo;
        if (mi != null && mi.bounds != null) { ax = mi.bounds.left; ay = mi.bounds.top; aw = mi.bounds.width; ah = mi.bounds.height; }
        else { ax = StableInt(areaArg, "left"); ay = StableInt(areaArg, "top"); aw = StableInt(areaArg, "width"); ah = StableInt(areaArg, "height"); }
      }
    } else {
      Rectangle b = System.Windows.Forms.Screen.PrimaryScreen.Bounds;
      ax = b.X; ay = b.Y; aw = b.Width; ah = b.Height;
    }
    if (aw < 1) aw = 1;
    if (ah < 1) ah = 1;
    var full = new CaptureRectInfo { x = ax, y = ay, w = aw, h = ah, mode = "full" };
    string md = (mode ?? "").ToLowerInvariant();
    if (md != "window" && md != "auto") return full;
    if (fgArg == null) return full;
    string hstr = "";
    ForegroundInfo fi = fgArg as ForegroundInfo;
    if (fi != null) hstr = fi.hwnd ?? "";
    else {
      object hv = StableProp(fgArg, "hwnd");
      if (hv != null) hstr = Convert.ToString(hv, CultureInfo.InvariantCulture) ?? "";
    }
    if (hstr.Length == 0) return full;
    long hw;
    if (!long.TryParse(hstr, NumberStyles.Integer, CultureInfo.InvariantCulture, out hw)) return full;
    if (hw == 0) return full;
    int[] fr = null;
    try { fr = FrameRect(hw); } catch { return full; }
    if (fr == null || fr.Length < 4) return full;
    int x0 = Math.Max(ax, fr[0]), y0 = Math.Max(ay, fr[1]);
    int x1 = Math.Min(ax + aw, fr[0] + fr[2]), y1 = Math.Min(ay + ah, fr[1] + fr[3]);
    if ((x1 - x0) < 64 || (y1 - y0) < 64) return full;
    double ratio = ((double)(x1 - x0) * (double)(y1 - y0)) / ((double)aw * (double)ah);
    if (md == "auto" && (ratio >= 0.78 || ratio < 0.06)) return full;
    return new CaptureRectInfo { x = x0, y = y0, w = (x1 - x0), h = (y1 - y0), mode = "window" };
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
        dst.Save(outp, jpg, JpegParams(quality));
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
  static DibFrame pBmp = null;
  static string pHash = null; static int pHashGen = -1;
  static string pBeforeDiff = null; static int pBeforeDiffGen = -1;
  static string pSettleDiff = null; static int pSettleDiffGen = -1;
  static string pErr = null;
  static readonly object pSync = new object();
  static bool pFinished = true;
  static bool pTimedOut = false;
  static bool pWorkerBusy = false;
  static Rectangle pRect = Rectangle.Empty;
  static int snapGen = 0;
  // Reuse one DIB section across snapshots of the same size. Creating and
  // deleting a multi-MB DIBSection on every capture adds kernel churn and
  // latency even when the window/monitor size never changes.
  static DibFrame snapBuf = null;

  static DibFrame CaptureRect(Rectangle r) {
    return new DibFrame(r);
  }

  // Reusable capture frame for synchronous RPC paths (plain snap, zoom, OCR
  // capture, fallback marked capture). Host RPCs are serialized, so one frame
  // is safe and avoids allocating/deleting a multi-MB DIB per call.
  static DibFrame syncCapBuf = null;
  static DibFrame CaptureSync(Rectangle r, bool allowCachedFrame = false) {
    if (syncCapBuf != null && !syncCapBuf.Disposed && syncCapBuf.Width == r.Width && syncCapBuf.Height == r.Height) {
      if (allowCachedFrame) syncCapBuf.Refresh(r, true); else syncCapBuf.Refresh(r);
      return syncCapBuf;
    }
    if (syncCapBuf != null) { try { syncCapBuf.Dispose(); } catch {} }
    syncCapBuf = null;
    syncCapBuf = new DibFrame(r);
    return syncCapBuf;
  }

  // Settle timing hint only: never used for image reuse/authorization. Keep
  // the full-resolution monitor frame so the following snapshot can crop its
  // capture straight out of it instead of paying a second full-screen BitBlt.
  static DibFrame settleFrame = null;
  static byte[] settleRow = null;
  static int[] settleCols = null;
  static int settleColsW = 0;
  static int settleX = 0, settleY = 0;
  static long settleAt = 0;
  static bool settleValid = false;
  static bool settleHashValid = false;
  static string settleHashLine = null;
  static int settleHashX = 0, settleHashY = 0, settleHashW = 0, settleHashH = 0;
  public static string SettleSample(int x, int y, int w, int h) {
    var rect = ClampToVirtual(x, y, w, h);
    // Invalidate before touching the frame: if allocation or Refresh throws,
    // a previous sample must not remain adoptable for the rest of its 5 s TTL.
    settleValid = false;
    if (settleFrame == null || settleFrame.Disposed || settleFrame.Width != rect.Width || settleFrame.Height != rect.Height) {
      try { if (settleFrame != null && !settleFrame.Disposed) settleFrame.Dispose(); } catch {}
      settleFrame = null;
      settleHashValid = false;
      settleFrame = new DibFrame(rect.Width, rect.Height);
    }
    bool reused;
    try { settleFrame.Refresh(rect, true, out reused); } catch { settleHashValid = false; throw; }
    if (reused && settleHashValid && settleHashX == rect.X && settleHashY == rect.Y &&
        settleHashW == rect.Width && settleHashH == rect.Height) {
      settleX = rect.X; settleY = rect.Y;
      settleAt = DateTime.UtcNow.Ticks;
      settleValid = true;
      return settleHashLine;
    }
    int W = rect.Width, H = rect.Height, stride = settleFrame.Stride;
    int gw = Math.Min(480, W), gh = Math.Min(320, H);
    if (settleCols == null || settleColsW != W || settleCols.Length < gw) {
      settleColsW = W;
      settleCols = new int[gw];
      for (int i = 0; i < gw; i++) settleCols[i] = (int)((long)i * W / gw) * 3;
    }
    int[] cols = settleCols;
    ulong v = 1469598103934665603UL;
    const ulong P = 1099511628211UL;
#if UNSAFE
    // Read the sampled pixels straight from the DIB pointer. The previous path
    // copied every sampled row into a managed byte buffer first, which copied
    // ~2.7 MB per full-screen sample just to touch 153k pixels.
    unsafe {
      byte* basePtr = (byte*)settleFrame.Bits.ToPointer();
      for (int j = 0; j < gh; j++) {
        int sy = (int)((long)j * H / gh);
        byte* rp = basePtr + sy * stride;
        for (int i = 0; i < gw; i++) {
          int off = cols[i];
          v ^= rp[off]; v *= P;
          v ^= rp[off + 1]; v *= P;
          v ^= rp[off + 2]; v *= P;
        }
      }
    }
#else
    int rowBytes = W * 3;
    if (settleRow == null || settleRow.Length < rowBytes) settleRow = new byte[rowBytes];
    byte[] row = settleRow;
    for (int j = 0; j < gh; j++) {
      int sy = (int)((long)j * H / gh);
      Marshal.Copy(IntPtr.Add(settleFrame.Bits, sy * stride), row, 0, rowBytes);
      for (int i = 0; i < gw; i++) {
        int off = cols[i];
        v ^= row[off]; v *= P;
        v ^= row[off + 1]; v *= P;
        v ^= row[off + 2]; v *= P;
      }
    }
#endif
    string line = rect.ToString() + ":" + v.ToString("x16");
    settleHashLine = line;
    settleHashValid = true;
    settleHashX = rect.X; settleHashY = rect.Y; settleHashW = rect.Width; settleHashH = rect.Height;
    settleX = rect.X; settleY = rect.Y;
    settleAt = DateTime.UtcNow.Ticks;
    settleValid = true;
    return line;
  }

  // Background warm-up for the settle path: allocate the DIB/grid buffers and
  // JIT the sampling loops on the foreground crop that the first live action
  // will most likely use, then invalidate the sample so it can never be adopted
  // as a real post-action frame.
  public static void WarmSettleSample(int x, int y, int w, int h) {
    try { SettleSample(x, y, w, h); } catch {} finally { settleValid = false; }
  }

  public static void SnapStart(int x, int y, int w, int h, int maxEdge = 0, bool beforeDiff = false, int brx = 0, int bry = 0, int brw = 0, int brh = 0, bool settleCheck = false) {
    int gen;
    lock (pSync) {
      gen = ++snapGen;
      try {
        Rectangle b = ClampToVirtual(x, y, w, h);
        pRect = new Rectangle(b.X, b.Y, b.Width, b.Height);
        try { if (pBmp != null && !ReferenceEquals(pBmp, snapBuf) && !ReferenceEquals(pBmp, settleFrame)) pBmp.Dispose(); } catch {}
        pBmp = null; pErr = null; pHash = null; pHashGen = -1;
        pBeforeDiff = null; pBeforeDiffGen = -1; pSettleDiff = null; pSettleDiffGen = -1;
        preScaledGen = -1; preScaledW = 0; preScaledH = 0;
        pFinished = false;
        pTimedOut = false;
        if (pWorkerBusy) {
          // The previous capture worker is still blocked inside GDI. Never
          // queue another full-screen capture on top of it.
          pErr = "previous screen capture is still running";
          pFinished = true;
          Monitor.PulseAll(pSync);
          return;
        }
        pWorkerBusy = true;
      } catch (Exception e) {
        if (gen == snapGen) { pErr = e.Message; pFinished = true; Monitor.PulseAll(pSync); }
        return;
      }
      Rectangle capRect = pRect;
      int localGen = gen;
      bool wantBefore = beforeDiff; int rx = brx, ry = bry, rw = brw, rh = brh; bool wantSettle = settleCheck;
      try {
        // Use the thread pool instead of allocating a Thread + ManualResetEvent
        // per snapshot. Completion and publication are serialized by pSync, and
        // the generation check keeps a timed-out old worker from publishing
        // into a newer capture.
        bool queued = System.Threading.ThreadPool.QueueUserWorkItem(delegate(object state) {
          try {
            DibFrame bmp;
            if (snapBuf != null && !snapBuf.Disposed && snapBuf.Width == capRect.Width && snapBuf.Height == capRect.Height) {
              bmp = snapBuf;
              bmp.Refresh(capRect, true);
            } else {
              if (snapBuf != null) { try { snapBuf.Dispose(); } catch {} snapBuf = null; }
              bmp = CaptureRect(capRect);
              snapBuf = bmp;
            }
            // Run hashing and pre-scaling concurrently on the capture worker:
            // both only read the captured frame, and pre-scaling writes its
            // own dedicated buffer, so the worker finishes in the slower of
            // the two instead of running them back-to-back.
            Task preTask = maxEdge > 0 ? Task.Run(() => TryPreScaleForGen(bmp, maxEdge, localGen)) : null;
            string hs = null;
            try { hs = ComputeHashes(bmp); } catch {}
            if (preTask != null) { try { preTask.Wait(); } catch {} }
            string bd = wantBefore ? BeforeDiffFrame(bmp, capRect, rx, ry, rw, rh) : null;
            string sd = wantSettle ? SettleDiffFrame(bmp, capRect) : null;
            lock (pSync) {
              if (localGen == snapGen) { pBmp = bmp; pHash = hs; pHashGen = localGen; pBeforeDiff = bd; pBeforeDiffGen = wantBefore ? localGen : -1; pSettleDiff = sd; pSettleDiffGen = wantSettle ? localGen : -1; }
              else if (!ReferenceEquals(bmp, snapBuf)) { try { bmp.Dispose(); } catch {} }
            }
          } catch (Exception e) {
            lock (pSync) { if (localGen == snapGen) pErr = e.Message; }
          } finally {
            lock (pSync) {
              pWorkerBusy = false;
              if (localGen == snapGen) { pFinished = true; Monitor.PulseAll(pSync); }
            }
          }
        });
        if (!queued) {
          // QueueUserWorkItem can return false instead of throwing when the
          // thread pool refuses work. Release the busy flag or every later
          // capture would fail with "previous screen capture is still running".
          lock (pSync) {
            pWorkerBusy = false;
            if (localGen == snapGen) {
              pErr = "screen capture worker queue unavailable";
              pFinished = true;
              Monitor.PulseAll(pSync);
            }
          }
        }
      } catch (Exception e) {
        lock (pSync) {
          pWorkerBusy = false;
          if (localGen == snapGen) { pErr = e.Message; pFinished = true; Monitor.PulseAll(pSync); }
        }
      }
    }
  }

  // Reuse the freshly settled screen sample as this snapshot's capture: crop
  // the requested rect out of the monitor frame in memory instead of asking
  // GDI for another full-screen BitBlt, then hash it on the worker while the
  // UIA scan runs on the host thread. Returns false when the sample cannot
  // cover the crop so the caller falls back to a normal SnapStart capture.
  public static bool SnapAdoptSample(int x, int y, int w, int h, int maxEdge = 0, bool beforeDiff = false, int brx = 0, int bry = 0, int brw = 0, int brh = 0, bool settleCheck = false) {
    if (!settleValid || settleFrame == null || settleFrame.Disposed) return false;
    long age = DateTime.UtcNow.Ticks - settleAt;
    if (age < 0 || age > 50000000L) { settleValid = false; return false; }
    Rectangle rect = ClampToVirtual(x, y, w, h);
    if (rect.Width < 1 || rect.Height < 1) return false;
    if (rect.X < settleX || rect.Y < settleY ||
        rect.X + rect.Width > settleX + settleFrame.Width ||
        rect.Y + rect.Height > settleY + settleFrame.Height) return false;
    lock (pSync) { if (pWorkerBusy) return false; }
    DibFrame bmp;
    bool direct = rect.X == settleX && rect.Y == settleY &&
      rect.Width == settleFrame.Width && rect.Height == settleFrame.Height;
    if (direct) {
      // Same rect as the settled sample: adopt the frame itself (SnapPendingClear
      // and SnapStart never dispose settleFrame) instead of copying it.
      bmp = settleFrame;
    } else {
      try {
        if (snapBuf != null && !snapBuf.Disposed && snapBuf.Width == rect.Width && snapBuf.Height == rect.Height) {
          bmp = snapBuf;
        } else {
          if (snapBuf != null) { try { snapBuf.Dispose(); } catch {} snapBuf = null; }
          bmp = new DibFrame(rect.Width, rect.Height);
          snapBuf = bmp;
        }
        bmp.CopyFrom(settleFrame, rect.X - settleX, rect.Y - settleY);
      } catch {
        settleValid = false;
        return false;
      }
    }
    int gen;
    lock (pSync) {
      gen = ++snapGen;
      pRect = new Rectangle(rect.X, rect.Y, rect.Width, rect.Height);
      try { if (pBmp != null && !ReferenceEquals(pBmp, snapBuf) && !ReferenceEquals(pBmp, settleFrame)) pBmp.Dispose(); } catch {}
      pBmp = null; pErr = null; pHash = null; pHashGen = -1;
      pBeforeDiff = null; pBeforeDiffGen = -1; pSettleDiff = null; pSettleDiffGen = -1;
      preScaledGen = -1; preScaledW = 0; preScaledH = 0;
      pFinished = false; pTimedOut = false;
      if (pWorkerBusy) {
        pErr = "previous screen capture is still running";
        pFinished = true;
        Monitor.PulseAll(pSync);
        return true;
      }
      pWorkerBusy = true;
      settleValid = false;
    }
    int localGen = gen;
    bool wantBefore = beforeDiff; int rx = brx, ry = bry, rw = brw, rh = brh; bool wantSettle = settleCheck;
    try {
      bool queued = System.Threading.ThreadPool.QueueUserWorkItem(delegate(object state) {
        try {
          Task preTask = maxEdge > 0 ? Task.Run(() => TryPreScaleForGen(bmp, maxEdge, localGen)) : null;
          string hs = null;
          try { hs = ComputeHashes(bmp); } catch {}
          // Pre-scale runs concurrently with hashing while the host thread
          // scans UIA; wait so pFinished only publishes a complete result.
          if (preTask != null) { try { preTask.Wait(); } catch {} }
          string bd = wantBefore ? BeforeDiffFrame(bmp, rect, rx, ry, rw, rh) : null;
          string sd = wantSettle ? SettleDiffFrame(bmp, rect) : null;
          lock (pSync) {
            if (localGen == snapGen) { pBmp = bmp; pHash = hs; pHashGen = localGen; pBeforeDiff = bd; pBeforeDiffGen = wantBefore ? localGen : -1; pSettleDiff = sd; pSettleDiffGen = wantSettle ? localGen : -1; }
          }
        } catch (Exception e) {
          lock (pSync) { if (localGen == snapGen) pErr = e.Message; }
        } finally {
          lock (pSync) {
            pWorkerBusy = false;
            if (localGen == snapGen) { pFinished = true; Monitor.PulseAll(pSync); }
          }
        }
      });
      if (!queued) {
        lock (pSync) {
          pWorkerBusy = false;
          if (localGen == snapGen) {
            pErr = "screen capture worker queue unavailable";
            pFinished = true;
            Monitor.PulseAll(pSync);
          }
        }
      }
    } catch (Exception e) {
      lock (pSync) {
        pWorkerBusy = false;
        if (localGen == snapGen) { pErr = e.Message; pFinished = true; Monitor.PulseAll(pSync); }
      }
    }
    return true;
  }

  static bool SnapWait() {
    lock (pSync) {
      if (pTimedOut) return false;
      DateTime deadline = DateTime.UtcNow.AddMilliseconds(8000);
      while (!pFinished) {
        int left = (int)(deadline - DateTime.UtcNow).TotalMilliseconds;
        if (left <= 0) { pTimedOut = true; break; }
        Monitor.Wait(pSync, left);
      }
      return pBmp != null && pErr == null;
    }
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
    if (pHash != null && pHashGen == snapGen) return pHash;
    string h = ComputeHashes(pBmp);
    pHash = h; pHashGen = snapGen;
    return h;
  }

  // Per-thread scratch buffers for snapshot hashing (capture worker and the
  // fallback host-thread path can hash concurrently). Reusing them avoids
  // rebuilding row/grid arrays on every live snapshot; values are always
  // overwritten before use, so the hash output is unchanged.
  [ThreadStatic] static long[] hashWords = null;
  [ThreadStatic] static byte[] hashRow = null;
  [ThreadStatic] static long[] hashSums = null;
  [ThreadStatic] static int[] hashNs = null;
  [ThreadStatic] static int[] hashGx0 = null, hashGx1 = null, hashGsx = null;
  static string ComputeHashes(DibFrame frame) {
    try {
      int w = frame.Width, h = frame.Height, stride = frame.Stride;
      int rowBytes = w * 3;
      if (stride < rowBytes) return "err:unsupported stride";
      int words = rowBytes / 8;
      const ulong P = 1099511628211UL;
      const ulong FNV0 = 1469598103934665603UL;
      // Exact fingerprint: one sequential FNV pass over the rows. A full HD
      // frame is only ~6 MB here, so this stays in the low milliseconds and
      // avoids Parallel.For thread-pool overhead/contention with the UIA scan
      // that runs on this same helper at the same time.
      ulong eh = FNV0;
      long[] wb = hashWords;
      if (wb == null || wb.Length < words) { wb = new long[words]; hashWords = wb; }
      for (int y = 0; y < h; y++) {
        IntPtr rp = IntPtr.Add(frame.Bits, y * stride);
        if (words > 0) {
          Marshal.Copy(rp, wb, 0, words);
          for (int k = 0; k < words; k++) { eh ^= (ulong)wb[k]; eh *= P; }
        }
        for (int i = words * 8; i < rowBytes; i++) { eh ^= Marshal.ReadByte(rp, i); eh *= P; }
      }

      // Coarse 48x27 visual fingerprint: samples only the grid rows from the
      // same DIB. Grid/math matches the original GetPixel implementation.
      int gw = 48, gh = 27;
      ulong vh = FNV0;
      byte[] row = hashRow;
      if (row == null || row.Length < rowBytes) { row = new byte[rowBytes]; hashRow = row; }
      long[] sums = hashSums;
      if (sums == null) { sums = new long[gw]; hashSums = sums; }
      int[] ns = hashNs;
      if (ns == null) { ns = new int[gw]; hashNs = ns; }
      int[] gx0 = hashGx0, gx1 = hashGx1, gsx = hashGsx;
      if (gx0 == null) { gx0 = new int[gw]; gx1 = new int[gw]; gsx = new int[gw]; hashGx0 = gx0; hashGx1 = gx1; hashGsx = gsx; }
      for (int gx = 0; gx < gw; gx++) {
        int x0 = gx * w / gw, x1 = Math.Max(x0 + 1, (gx + 1) * w / gw);
        gx0[gx] = x0; gx1[gx] = x1; gsx[gx] = Math.Max(1, (x1 - x0) / 6);
      }
      for (int gy = 0; gy < gh; gy++) {
        int y0 = gy * h / gh;
        int y1 = Math.Max(y0 + 1, (gy + 1) * h / gh);
        int step = Math.Max(1, (y1 - y0) / 6);
        for (int gx = 0; gx < gw; gx++) { sums[gx] = 0; ns[gx] = 0; }
        for (int y = y0; y < y1; y += step) {
          Marshal.Copy(IntPtr.Add(frame.Bits, y * stride), row, 0, rowBytes);
          for (int gx = 0; gx < gw; gx++) {
            int x0 = gx0[gx], x1 = gx1[gx], stepX = gsx[gx];
            long s = sums[gx]; int n = ns[gx];
            for (int xx = x0; xx < x1; xx += stepX) {
              int i = xx * 3;
              s += row[i + 2] * 3 + row[i + 1] * 6 + row[i]; n++;
            }
            sums[gx] = s; ns[gx] = n;
          }
        }
        for (int gx = 0; gx < gw; gx++) {
          int q = ns[gx] > 0 ? (int)(sums[gx] / ns[gx] / 24) : 0;
          vh ^= (ulong)(q & 0xff); vh *= P;
        }
      }
      return vh.ToString("x16") + "|" + eh.ToString("x16") + "|" + w + "x" + h;
    } catch (Exception e) { return "err:" + e.Message; }
  }

  
  public static void SnapPendingClear() {
    lock (pSync) {
      if (!pFinished) {
        DateTime deadline = DateTime.UtcNow.AddMilliseconds(2000);
        while (!pFinished) {
          int left = (int)(deadline - DateTime.UtcNow).TotalMilliseconds;
          if (left <= 0) break;
          Monitor.Wait(pSync, left);
        }
      }
      // Invalidate the current generation before releasing pBmp: a timed-out
      // worker that finishes later must not publish its capture after the
      // caller already received an error. The reusable snapBuf stays alive for
      // the next capture; only non-reusable frames are disposed.
      snapGen++;
      pFinished = true;
      pTimedOut = false;
      try { if (pBmp != null && !ReferenceEquals(pBmp, snapBuf) && !ReferenceEquals(pBmp, settleFrame)) pBmp.Dispose(); } catch {}
      pBmp = null; pHash = null; pHashGen = -1; pBeforeDiff = null; pBeforeDiffGen = -1; pSettleDiff = null; pSettleDiffGen = -1; pErr = null;
      preScaledGen = -1; preScaledW = 0; preScaledH = 0;
    }
  }

  // Parallel area-average downscale of a top-down 24bpp DIB into a packed
// 24bpp byte buffer. Work is split into row chunks; each worker copies only
// its slab of source rows from the DIB into a reusable buffer, so copying and
// scaling happen concurrently (~3x faster than GDI+ DrawImage Bilinear).
  static byte[][] boxChunks = new byte[8][];
  static int[] boxX0 = null;
  static int[] boxX1 = null;
#if UNSAFE
  static unsafe void BoxScaleChunk(IntPtr sbits, int sstride, int sw, int sh, byte[] dst, int dstride, int nw, int nh, int[] x0, int[] x1, int c, int cc) {
    int yo0 = (c * nh) / cc, yo1 = ((c + 1) * nh) / cc;
    if (yo1 <= yo0) return;
    byte* srcBase = (byte*)sbits.ToPointer();
    fixed (byte* dstBase = dst) {
      for (int y = yo0; y < yo1; y++) {
        int y0 = (int)(((long)y * sh) / nh);
        int y1 = (int)(((long)(y + 1) * sh) / nh);
        if (y1 <= y0) y1 = y0 + 1; if (y1 > sh) y1 = sh;
        byte* dp = dstBase + y * dstride;
        for (int x = 0; x < nw; x++) {
          int a = x0[x], b = x1[x];
          int sb = 0, sg = 0, sr = 0;
          for (int yy = y0; yy < y1; yy++) {
            byte* sp = srcBase + yy * sstride + a * 3;
            for (int xx = a; xx < b; xx++) { sb += sp[0]; sg += sp[1]; sr += sp[2]; sp += 3; }
          }
          int cnt = (b - a) * (y1 - y0);
          byte* op = dp + x * 3;
          op[0] = (byte)(sb / cnt); op[1] = (byte)(sg / cnt); op[2] = (byte)(sr / cnt);
        }
      }
    }
  }
  // Parallel area-average downscale of a top-down 24bpp DIB into a packed
  // 24bpp byte buffer. Work is split into row chunks; workers read their
  // source pixels directly from the DIB instead of copying each slab into a
  // managed scratch buffer first, so no extra allocation or copy is needed.
  static unsafe void BoxScale24(IntPtr sbits, int sstride, int sw, int sh, byte[] dst, int dstride, int nw, int nh) {
    int cc = Math.Min(boxChunks.Length, Math.Max(1, nh / 32));
    if (boxX0 == null || boxX0.Length < nw) { boxX0 = new int[nw]; boxX1 = new int[nw]; }
    int[] x0 = boxX0, x1 = boxX1;
    for (int x = 0; x < nw; x++) {
      int a = (int)(((long)x * sw) / nw);
      int b = (int)(((long)(x + 1) * sw) / nw);
      if (b <= a) b = a + 1; if (b > sw) b = sw;
      x0[x] = a; x1[x] = b;
    }
    Parallel.For(0, cc, c => BoxScaleChunk(sbits, sstride, sw, sh, dst, dstride, nw, nh, x0, x1, c, cc));
  }
#else
  static void BoxScale24(IntPtr sbits, int sstride, int sw, int sh, byte[] dst, int dstride, int nw, int nh) {
    int cc = Math.Min(boxChunks.Length, Math.Max(1, nh / 32));
    if (boxX0 == null || boxX0.Length < nw) { boxX0 = new int[nw]; boxX1 = new int[nw]; }
    int[] x0 = boxX0, x1 = boxX1;
    for (int x = 0; x < nw; x++) {
      int a = (int)(((long)x * sw) / nw);
      int b = (int)(((long)(x + 1) * sw) / nw);
      if (b <= a) b = a + 1; if (b > sw) b = sw;
      x0[x] = a; x1[x] = b;
    }
    Parallel.For(0, cc, c => {
      int yo0 = (c * nh) / cc, yo1 = ((c + 1) * nh) / cc;
      if (yo1 <= yo0) return;
      int ys0 = (int)(((long)yo0 * sh) / nh);
      int ys1 = (int)(((long)yo1 * sh) / nh);
      if (ys1 <= ys0) ys1 = Math.Min(sh, ys0 + 1);
      int need = (ys1 - ys0) * sstride;
      if (boxChunks[c] == null || boxChunks[c].Length < need) boxChunks[c] = new byte[need];
      byte[] src = boxChunks[c];
      Marshal.Copy(IntPtr.Add(sbits, ys0 * sstride), src, 0, need);
      for (int y = yo0; y < yo1; y++) {
        int y0 = (int)(((long)y * sh) / nh);
        int y1 = (int)(((long)(y + 1) * sh) / nh);
        if (y1 <= y0) y1 = y0 + 1; if (y1 > sh) y1 = sh;
        int dy = y * dstride;
        for (int x = 0; x < nw; x++) {
          int a = x0[x], b = x1[x];
          int sb = 0, sg = 0, sr = 0;
          for (int yy = y0; yy < y1; yy++) {
            int off = (yy - ys0) * sstride + a * 3;
            for (int xx = a; xx < b; xx++) { sb += src[off]; sg += src[off + 1]; sr += src[off + 2]; off += 3; }
          }
          int cnt = (b - a) * (y1 - y0); int p = dy + x * 3;
          dst[p] = (byte)(sb / cnt); dst[p + 1] = (byte)(sg / cnt); dst[p + 2] = (byte)(sr / cnt);
        }
      }
    });
  }
#endif
#if UNSAFE
  // Direct area-average downscale from a mapped DXGI staging frame (BGRA,
  // 4 bytes per pixel) so read-only snap/zoom output skips the full-screen
  // 24bpp DIB copy. Output pixels match the BoxScale24 DIB path.
  static unsafe void BoxScaleBgraChunk(IntPtr sbits, int sstride, int sw, int sh, byte[] dst, int dstride, int nw, int nh, int[] x0, int[] x1, int c, int cc) {
    int yo0 = (c * nh) / cc, yo1 = ((c + 1) * nh) / cc;
    if (yo1 <= yo0) return;
    byte* srcBase = (byte*)sbits.ToPointer();
    fixed (byte* dstBase = dst) {
      for (int y = yo0; y < yo1; y++) {
        int y0 = (int)(((long)y * sh) / nh);
        int y1 = (int)(((long)(y + 1) * sh) / nh);
        if (y1 <= y0) y1 = y0 + 1; if (y1 > sh) y1 = sh;
        byte* dp = dstBase + y * dstride;
        for (int x = 0; x < nw; x++) {
          int a = x0[x], b = x1[x];
          int sb = 0, sg = 0, sr = 0;
          for (int yy = y0; yy < y1; yy++) {
            byte* sp = srcBase + yy * sstride + a * 4;
            for (int xx = a; xx < b; xx++) { sb += sp[0]; sg += sp[1]; sr += sp[2]; sp += 4; }
          }
          int cnt = (b - a) * (y1 - y0);
          byte* op = dp + x * 3;
          op[0] = (byte)(sb / cnt); op[1] = (byte)(sg / cnt); op[2] = (byte)(sr / cnt);
        }
      }
    }
  }
  static unsafe void BoxScaleBgra24(IntPtr sbits, int sstride, int sw, int sh, byte[] dst, int dstride, int nw, int nh) {
    int cc = Math.Min(boxChunks.Length, Math.Max(1, nh / 32));
    if (boxX0 == null || boxX0.Length < nw) { boxX0 = new int[nw]; boxX1 = new int[nw]; }
    int[] x0 = boxX0, x1 = boxX1;
    for (int x = 0; x < nw; x++) {
      int a = (int)(((long)x * sw) / nw);
      int b = (int)(((long)(x + 1) * sw) / nw);
      if (b <= a) b = a + 1; if (b > sw) b = sw;
      x0[x] = a; x1[x] = b;
    }
    Parallel.For(0, cc, c => BoxScaleBgraChunk(sbits, sstride, sw, sh, dst, dstride, nw, nh, x0, x1, c, cc));
  }
#endif

  // Reusable scale buffers: avoid allocating ~17 MB on the LOH for every
// snapshot (which caused periodic multi-ms GC pauses during live loops).
// Host RPCs are serialized, so one pinned destination buffer is safe.
  static byte[] scaleDstBuf = null;
  static GCHandle scaleDstPin = default(GCHandle);
  // Pre-scaled worker output lives in its own buffer so a timed-out capture
  // worker finishing late cannot overwrite the shared synchronous scale buffer
  // used by SnapJpegMarked fallback rendering.
  static byte[] preScaleBuf = null;
  static GCHandle preScalePin = default(GCHandle);
  // Set by the capture worker when it downscaled the frame ahead of time
  // while the host thread was scanning UIA. SnapPendingJpeg consumes the
  // buffer without running BoxScale24 again.
  static int preScaledGen = -1;
  static int preScaledW = 0, preScaledH = 0;
  static void EnsureScaleDst(int dstLen) {
    if (scaleDstBuf == null || scaleDstBuf.Length < dstLen) {
      if (scaleDstPin.IsAllocated) scaleDstPin.Free();
      scaleDstBuf = new byte[dstLen];
      scaleDstPin = GCHandle.Alloc(scaleDstBuf, GCHandleType.Pinned);
    }
  }
  static void EnsurePreScale(int dstLen) {
    if (preScaleBuf == null || preScaleBuf.Length < dstLen) {
      if (preScalePin.IsAllocated) preScalePin.Free();
      preScaleBuf = new byte[dstLen];
      preScalePin = GCHandle.Alloc(preScaleBuf, GCHandleType.Pinned);
    }
  }
  static Bitmap WrapScaled(int nw, int nh) {
    int dstride = ((nw * 24 + 31) / 32) * 4;
    return new Bitmap(nw, nh, dstride, PixelFormat.Format24bppRgb, scaleDstPin.AddrOfPinnedObject());
  }
  static Bitmap WrapPreScaled(int nw, int nh) {
    int dstride = ((nw * 24 + 31) / 32) * 4;
    return new Bitmap(nw, nh, dstride, PixelFormat.Format24bppRgb, preScalePin.AddrOfPinnedObject());
  }
  static void PreScaleInto(DibFrame full, int nw, int nh) {
    int dstride = ((nw * 24 + 31) / 32) * 4;
    EnsurePreScale(dstride * nh);
    BoxScale24(full.Bits, full.Stride, full.Width, full.Height, preScaleBuf, dstride, nw, nh);
  }
  static void TryPreScaleForGen(DibFrame bmp, int maxEdge, int localGen) {
    if (maxEdge <= 0) return;
    try {
      int sw = bmp.Width, sh = bmp.Height, nw, nh;
      FitScaled(sw, sh, maxEdge, out nw, out nh);
      if (nw == sw && nh == sh) return;
      // Skip pre-scaling when a timed-out/cleared generation has already
      // superseded this capture.
      bool current;
      lock (pSync) { current = localGen == snapGen; }
      if (!current) return;
      PreScaleInto(bmp, nw, nh);
      lock (pSync) {
        if (localGen == snapGen) { preScaledGen = localGen; preScaledW = nw; preScaledH = nh; }
      }
    } catch {}
  }
  static void FitScaled(int sw, int sh, int maxEdge, out int nw, out int nh) {
    nw = sw; nh = sh;
    if (maxEdge > 0 && Math.Max(nw, nh) > maxEdge) {
      double s = (double)maxEdge / Math.Max(nw, nh);
      nw = Math.Max(2, (int)Math.Round(sw * s)); nh = Math.Max(2, (int)Math.Round(sh * s));
    }
  }
  // Wrap a downscaled copy of a captured DIB as a Bitmap backed by the pinned
  // reusable buffer (or draw it unscaled when no resize is needed). The
  // returned Bitmap must be disposed before the next MakeScaled call.
  static Bitmap MakeScaled(DibFrame full, int nw, int nh) {
    if (nw == full.Width && nh == full.Height) {
      // Wrap the captured DIB directly instead of copying it through GDI+.
      return new Bitmap(full.Width, full.Height, full.Stride, PixelFormat.Format24bppRgb, full.Bits);
    }
    int dstride = ((nw * 24 + 31) / 32) * 4;
    EnsureScaleDst(dstride * nh);
    BoxScale24(full.Bits, full.Stride, full.Width, full.Height, scaleDstBuf, dstride, nw, nh);
    return WrapScaled(nw, nh);
  }

  // Capture a screen rect and save a scaled PNG without intermediate GDI+
  // CopyFromScreen/Bilinear passes (used by the OCR helper path).
  public static void SaveCapturePng(int x, int y, int w, int h, int nw, int nh, string path) {
    var full = CaptureSync(new Rectangle(x, y, w, h), true);
    using (var small = MakeScaled(full, nw, nh))
      small.Save(path, ImageFormat.Png);
  }

  // Draw numbered boxes/badges on a scaled snapshot using absolute desktop
  // coordinates; shared by the pending-capture and fallback paths.
  static void DrawNumbered(Image img, int nw, int nh, double sx, double sy, int ox, int oy, int[] xs, int[] ys, int[] ws, int[] hs, int[] ids) {
    if (xs == null || ids == null || xs.Length == 0) return;
    using (var g2 = Graphics.FromImage(img)) {
      g2.SmoothingMode = SmoothingMode.AntiAlias;
      g2.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
      int count = Math.Min(ids.Length, Math.Min(xs.Length, Math.Min(ys.Length, Math.Min(ws.Length, hs.Length))));
      float fontSize = Math.Max(9f, Math.Min(15f, nw / 78f));
      EnsureMarkerStyle(fontSize);
      Font font = markerFont;
      Pen boxPen = markerBoxPen; SolidBrush badgeBrush = markerBadgeBrush;
      Pen borderPen = markerBorderPen; SolidBrush labelBrush = markerLabelBrush;
      StringFormat sf = markerFormat;
      for (int i = 0; i < count; i++) {
        int rx = (int)Math.Round((xs[i] - ox) * sx);
        int ry = (int)Math.Round((ys[i] - oy) * sy);
        int rw = Math.Max(2, (int)Math.Round(ws[i] * sx));
        int rh = Math.Max(2, (int)Math.Round(hs[i] * sy));
        rx = Math.Max(0, Math.Min(nw - 2, rx)); ry = Math.Max(0, Math.Min(nh - 2, ry));
        rw = Math.Max(2, Math.Min(rw, nw - rx)); rh = Math.Max(2, Math.Min(rh, nh - ry));
        g2.DrawRectangle(boxPen, rx, ry, rw, rh);
        string txt = ids[i].ToString();
        int bw = MarkerBadgeWidth(g2, font, fontSize, txt);
        int bh = (int)Math.Ceiling((double)font.Height) + 2;
        int bx = Math.Max(0, Math.Min(nw - bw, rx));
        int by = ry - bh >= 0 ? ry - bh : ry;
        g2.FillRectangle(badgeBrush, bx, by, bw, bh);
        g2.DrawRectangle(borderPen, bx, by, bw, bh);
        g2.DrawString(txt, font, labelBrush, new RectangleF(bx, by, bw, bh), sf);
      }
    }
  }

  static void ReadNumberedItemArrays(object itemsArg, out int[] xs, out int[] ys, out int[] ws, out int[] hs, out int[] ids) {
    var lx = new List<int>(); var ly = new List<int>(); var lw = new List<int>(); var lh = new List<int>(); var li = new List<int>();
    System.Collections.IEnumerable seq = StableSeq(itemsArg);
    if (seq != null) {
      foreach (object obj in seq) {
        NumberedOutItem it = obj as NumberedOutItem;
        if (it != null) { lx.Add(it.x); ly.Add(it.y); lw.Add(it.w); lh.Add(it.h); li.Add(it.id); }
        else {
          lx.Add(Convert.ToInt32(StableProp(obj, "x"), CultureInfo.CurrentCulture)); ly.Add(Convert.ToInt32(StableProp(obj, "y"), CultureInfo.CurrentCulture));
          lw.Add(Convert.ToInt32(StableProp(obj, "w"), CultureInfo.CurrentCulture)); lh.Add(Convert.ToInt32(StableProp(obj, "h"), CultureInfo.CurrentCulture));
          li.Add(Convert.ToInt32(StableProp(obj, "id"), CultureInfo.CurrentCulture));
        }
      }
    }
    xs = lx.ToArray(); ys = ly.ToArray(); ws = lw.ToArray(); hs = lh.ToArray(); ids = li.ToArray();
  }
  static SnapJpegResult SnapPendingJpegCore(int maxEdge, int quality, int[] xs, int[] ys, int[] ws, int[] hs, int[] ids) {
    if (!SnapWait()) return new SnapJpegResult { error = pErr ?? "capture failed" };
    try {
      int sw = pBmp.Width, sh = pBmp.Height, nw, nh;
      FitScaled(sw, sh, maxEdge, out nw, out nh);
      bool pre = preScaledGen == snapGen && preScaledW == nw && preScaledH == nh &&
        preScaleBuf != null && preScalePin.IsAllocated;
      bool directWrap = !pre && nw == sw && nh == sh;
      // Drawing badges directly onto an unscaled capture frame mutates its
      // pixels, so drop any DXGI unchanged-frame cache entry for it.
      if (directWrap) DxgiGrabber.ForgetCopied(pBmp);
      using (var small = pre ? WrapPreScaled(nw, nh) : MakeScaled(pBmp, nw, nh)) {
        DrawNumbered(small, nw, nh, (double)nw / sw, (double)nh / sh, pRect.X, pRect.Y, xs, ys, ws, hs, ids);
        ImageCodecInfo jpg = JpegCodec();
        var ms = JpegStream(nw, nh);
        small.Save(ms, jpg, JpegParams(quality));
        int rawLen = (int)ms.Length;
        string b64 = Convert.ToBase64String(ms.GetBuffer(), 0, rawLen);
        return new SnapJpegResult { width = nw, height = nh, jpeg = b64, bytes = rawLen };
      }
    } catch (Exception e) { return new SnapJpegResult { error = e.Message }; }
    finally { SnapPendingClear(); }
  }

  // Render the pending capture from numbered items directly in C# so the
  // snapshot path neither allocates five int[] arrays in PowerShell nor splits
  // the returned "w,h,base64" string into another large copy.
  public static SnapJpegResult SnapPendingJpegOut(int maxEdge, int quality, object itemsArg) {
    int[] xs, ys, ws, hs, ids;
    ReadNumberedItemArrays(itemsArg, out xs, out ys, out ws, out hs, out ids);
    return SnapPendingJpegCore(maxEdge, quality, xs, ys, ws, hs, ids);
  }
  public static SnapJpegResult SnapJpegMarkedOut(int cx, int cy, int cw, int ch, int maxEdge, int quality, object itemsArg) {
    int[] xs, ys, ws, hs, ids;
    ReadNumberedItemArrays(itemsArg, out xs, out ys, out ws, out hs, out ids);
    byte[] fb = SnapJpegMarked(cx, cy, cw, ch, maxEdge, quality, xs, ys, ws, hs, ids);
    string b64 = Convert.ToBase64String(fb);
    return new SnapJpegResult { jpeg = b64, bytes = fb.Length };
  }
  // Render the pending capture (cropped or full screen), draw numbered badges
  // using capture-relative offsets, and return "outW,outH,<base64 jpeg>".
  public static string SnapPendingJpeg(int maxEdge, int quality, int[] xs, int[] ys, int[] ws, int[] hs, int[] ids) {
    SnapJpegResult r = SnapPendingJpegCore(maxEdge, quality, xs, ys, ws, hs, ids);
    if (r.error != null) return "ERR:" + r.error;
    return r.width + "," + r.height + "," + r.jpeg;
  }

  // Capture the primary screen, downscale, draw numbered boxes/badges, return JPEG bytes.
  public static byte[] SnapJpegMarked(int cx, int cy, int cw, int ch, int maxEdge, int quality, int[] xs, int[] ys, int[] ws, int[] hs, int[] ids) {
    Rectangle b = ClampToVirtual(cx, cy, cw, ch);
    var full = CaptureSync(b);
    int nw = b.Width, nh = b.Height;
    if (Math.Max(nw, nh) > maxEdge) {
      double s = (double)maxEdge / Math.Max(nw, nh);
      nw = Math.Max(2, (int)Math.Round(b.Width * s)); nh = Math.Max(2, (int)Math.Round(b.Height * s));
    }
    using (var small = MakeScaled(full, nw, nh)) {
      DrawNumbered(small, nw, nh, (double)nw / b.Width, (double)nh / b.Height, b.X, b.Y, xs, ys, ws, hs, ids);
      ImageCodecInfo jpg = JpegCodec();
      var ms = JpegStream(nw, nh);
      small.Save(ms, jpg, JpegParams(quality));
      return ms.ToArray();
    }
  }

  // Cached UIA tree walk shared by all snapshot/uia scans. Property and
  // pattern queries happen in C# so the PowerShell layer only formats the
  // small set of visible candidates that survive filtering.
  static CacheRequest uiaCacheRequest = null;
  static CacheRequest GetUiaCacheRequest() {
    if (uiaCacheRequest != null) return uiaCacheRequest;
    var c = new CacheRequest();
    c.TreeScope = TreeScope.Element;
    c.Add(AutomationElement.NameProperty);
    c.Add(AutomationElement.ControlTypeProperty);
    c.Add(AutomationElement.BoundingRectangleProperty);
    c.Add(AutomationElement.IsOffscreenProperty);
    c.Add(AutomationElement.AutomationIdProperty);
    c.Add(AutomationElement.IsPasswordProperty);
    c.Add(AutomationElement.HasKeyboardFocusProperty);
    c.Add(InvokePattern.Pattern);
    c.Add(ValuePattern.Pattern);
    uiaCacheRequest = c;
    return c;
  }

  static CacheRequest uiaChildrenCacheRequest = null;
  static CacheRequest GetUiaChildrenCacheRequest() {
    if (uiaChildrenCacheRequest != null) return uiaChildrenCacheRequest;
    var c = new CacheRequest();
    c.TreeScope = TreeScope.Children;
    c.Add(AutomationElement.NameProperty);
    c.Add(AutomationElement.ControlTypeProperty);
    c.Add(AutomationElement.BoundingRectangleProperty);
    c.Add(AutomationElement.IsOffscreenProperty);
    c.Add(AutomationElement.AutomationIdProperty);
    c.Add(AutomationElement.IsPasswordProperty);
    c.Add(AutomationElement.HasKeyboardFocusProperty);
    c.Add(InvokePattern.Pattern);
    c.Add(ValuePattern.Pattern);
    uiaChildrenCacheRequest = c;
    return c;
  }

  // Chromium/Electron pane and window nodes can expose unnamed children whose
  // only label is HelpText. Asking for HelpText only for those cached-children
  // requests avoids a live round trip per unnamed control, while native
  // desktop/taskbar scans keep the leaner request above.
  static CacheRequest uiaChildrenHelpCacheRequest = null;
  static CacheRequest GetUiaChildrenHelpCacheRequest() {
    if (uiaChildrenHelpCacheRequest != null) return uiaChildrenHelpCacheRequest;
    var c = new CacheRequest();
    c.TreeScope = TreeScope.Children;
    c.Add(AutomationElement.NameProperty);
    c.Add(AutomationElement.HelpTextProperty);
    c.Add(AutomationElement.ControlTypeProperty);
    c.Add(AutomationElement.BoundingRectangleProperty);
    c.Add(AutomationElement.IsOffscreenProperty);
    c.Add(AutomationElement.AutomationIdProperty);
    c.Add(AutomationElement.IsPasswordProperty);
    c.Add(AutomationElement.HasKeyboardFocusProperty);
    c.Add(InvokePattern.Pattern);
    c.Add(ValuePattern.Pattern);
    uiaChildrenHelpCacheRequest = c;
    return c;
  }

  // Chromium/Electron windows expose compact UIA trees where one cached
  // Children request beats repeated GetFirstChild/GetNextSibling round trips.
  // Native list/tree providers can have thousands of children, so their
  // container roles keep the bounded walker path while small container roles
  // use the same cached-children shortcut.
  static bool IsSmallUiaTree(long hwnd) {
    try {
      string cls = WindowClass(hwnd) ?? "";
      return cls.IndexOf("Chrome_WidgetWin", StringComparison.OrdinalIgnoreCase) >= 0 ||
        cls.IndexOf("Chrome_RenderWidgetHost", StringComparison.OrdinalIgnoreCase) >= 0 ||
        cls.IndexOf("Electron", StringComparison.OrdinalIgnoreCase) >= 0;
    } catch { return false; }
  }

  static bool IsBigUiaRole(string role) {
    return role == "list" || role == "tree" || role == "table" || role == "document" || role == "datagrid" ||
      role == "listitem" || role == "treeitem" || role == "dataitem" || role == "menu" || role == "menubar" || role == "toolbar";
  }

  // Leaf controls usually have few or no children. Fetching their children
  // with a per-node cached-children request costs more than walking the
  // ControlView children directly, so keep the bulk cache shortcut for
  // containers only. Children are still visited (nothing is dropped).
  static bool UiaPreferBulkChildren(string role) {
    return !(role == "button" || role == "checkbox" || role == "radiobutton" || role == "edit" ||
      role == "hyperlink" || role == "image" || role == "progressbar" || role == "scrollbar" || role == "separator");
  }

  static bool IsInvokeRole(string role) {
    return role == "button" || role == "checkbox" || role == "radiobutton" || role == "menuitem" || role == "tabitem" ||
      role == "splitbutton" || role == "hyperlink" || role == "listitem" || role == "treeitem" || role == "dataitem" ||
      role == "togglebutton" || role == "pane" || role == "custom";
  }

  static bool HasUiaPattern(AutomationElement el, AutomationPattern pattern, bool cached) {
    if (el == null) return false;
    object p = null;
    try {
      if (cached) return el.TryGetCachedPattern(pattern, out p) && p != null;
      return el.TryGetCurrentPattern(pattern, out p) && p != null;
    } catch { return false; }
  }

  static readonly Regex SensitiveIdRe = new Regex(@"(?i)pass(?:word|wd|code)|\bpwd\b|\u5bc6\u7801|\u5bc6\u78bc|otp|onetime|one[- ]?time|verification|securitycode|cvv|cvc|cardnum|cardnumber|creditcard|\u9a8c\u8bc1\u7801", RegexOptions.Compiled | RegexOptions.CultureInvariant);
  static readonly Regex SensitiveLabelRe = new Regex(@"(?i)password|passwd|\bpwd\b|passcode|\bpin\b|\u5bc6\u7801|\u5bc6\u78bc|\u53e3\u4ee4|\u9a8c\u8bc1\u7801|\u6821\u9a8c\u7801|\u52a8\u6001\u7801|\u5b89\u5168\u7801|\botp\b|\bcvv\b|\bcvc\b|one[- ]?time|(?:verification|security)[- ]?code|card\s*number|credit\s*card|\u94f6\u884c\u5361|\u4fe1\u7528\u5361|\u5361\u53f7", RegexOptions.Compiled | RegexOptions.CultureInvariant);
  static readonly Regex WhitespaceRe = new Regex(@"\s+", RegexOptions.Compiled | RegexOptions.CultureInvariant);
  static readonly Regex SensitiveSuffixRe = new Regex(@"\s*\[(?:password field|sensitive)[^\]]*\]\s*$", RegexOptions.Compiled | RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
  static readonly Regex SensitiveBaseRe = new Regex(@"^(?:password|passwd|pwd|\u5bc6\u7801|\u5bc6\u78bc|\u53e3\u4ee4|passcode|pin|text input)$", RegexOptions.Compiled | RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

  public static bool IsSensitiveField(string aid, string label) {
    try {
      if (!string.IsNullOrEmpty(aid) && SensitiveIdRe.IsMatch(aid)) return true;
      if (!string.IsNullOrEmpty(label) && SensitiveLabelRe.IsMatch(label)) return true;
    } catch {}
    return false;
  }

  static string UiaDisplayName(string name, string autoId, bool editable, bool sensitive) {
    string displayName = name ?? "";
    if (displayName.Trim().Length == 0) {
      if (editable) displayName = sensitive ? "Password field" : "Text input";
      else displayName = autoId ?? "";
    }
    if (displayName.Length == 0 || displayName.Trim().Length == 0) return "";
    displayName = WhitespaceRe.Replace(displayName, " ").Trim();
    if (sensitive) {
      string baseName = SensitiveSuffixRe.Replace(displayName, "").Trim();
      if (SensitiveBaseRe.IsMatch(baseName)) displayName = baseName + " [password field - input blocked]";
      else displayName = "Password field [password field - input blocked]";
      if (displayName.Length > 96) displayName = displayName.Substring(0, 96);
    } else if (displayName.Length > 96) {
      displayName = displayName.Substring(0, 96);
    }
    return displayName;
  }

  struct UiaScanNode {
    public AutomationElement el;
    public int depth;
    public bool cacheKids;
    public bool helpKids;
    public UiaScanNode(AutomationElement e, int d, bool c, bool h) { el = e; depth = d; cacheKids = c; helpKids = h; }
  }

  public static UiaScanResult ScanUia(long hwnd, int maxNodes, int maxItems, int budgetMs, bool useCache) {
    var res = new UiaScanResult();
    if (hwnd == 0 || maxNodes <= 0 || maxItems <= 0) return res;
    AutomationElement root;
    try { root = AutomationElement.FromHandle(new IntPtr(hwnd)); } catch { return res; }
    if (root == null) return res;
    TreeWalker walker = TreeWalker.ControlViewWalker;
    CacheRequest cache = null;
    if (useCache) { try { cache = GetUiaCacheRequest(); } catch { cache = null; } }
    res.cacheAvailable = cache != null;
    bool smallTree = IsSmallUiaTree(hwnd);
    CacheRequest childCache = null;
    CacheRequest helpCache = null;
    if (cache != null) { try { childCache = GetUiaChildrenCacheRequest(); } catch { childCache = null; } }
    if (smallTree && childCache != null) { try { helpCache = GetUiaChildrenHelpCacheRequest(); } catch { helpCache = null; } }
    Stopwatch sw = budgetMs > 0 ? Stopwatch.StartNew() : null;
    var queue = new Queue<UiaScanNode>();
    queue.Enqueue(new UiaScanNode(root, 0, childCache != null, smallTree && helpCache != null));
    int visited = 0;
    while (queue.Count > 0 && res.items.Count < maxItems && visited < maxNodes && (sw == null || sw.ElapsedMilliseconds < budgetMs)) {
      UiaScanNode node = queue.Dequeue();
      AutomationElement el = node.el;
      int depth = node.depth;
      bool kidsHaveHelp = false;
      AutomationElement child = null;
      AutomationElement[] cachedKids = null;
      int kidIdx = 0;
      if (cache != null && childCache != null) {
        if (node.cacheKids) {
          bool useHelp = node.helpKids && helpCache != null;
          try {
            AutomationElement updated = el.GetUpdatedCache(useHelp ? helpCache : childCache);
            AutomationElementCollection cc = updated != null ? updated.CachedChildren : null;
            if (cc != null) {
              kidsHaveHelp = useHelp;
              cachedKids = new AutomationElement[cc.Count];
              for (int i = 0; i < cc.Count; i++) cachedKids[i] = cc[i];
            }
          } catch {}
          if (cachedKids == null) { cache = null; childCache = null; res.cacheAvailable = false; }
        }
      }
      if (cachedKids != null) {
        while (kidIdx < cachedKids.Length && cachedKids[kidIdx] == null) kidIdx++;
        if (kidIdx < cachedKids.Length) child = cachedKids[kidIdx++];
      } else if (cache != null) {
        try { child = walker.GetFirstChild(el, cache); }
        catch { cache = null; childCache = null; res.cacheAvailable = false; try { child = walker.GetFirstChild(el); } catch {} }
      } else {
        try { child = walker.GetFirstChild(el); } catch {}
      }
      while (child != null && res.items.Count < maxItems && visited < maxNodes && (sw == null || sw.ElapsedMilliseconds < budgetMs)) {
        visited++;
        try {
          bool itemCached = cache != null;
          AutomationElement.AutomationElementInformation info;
          if (itemCached) {
            try { info = child.Cached; }
            catch { cache = null; childCache = null; res.cacheAvailable = false; itemCached = false; info = child.Current; }
          } else {
            info = child.Current;
          }
          var r = info.BoundingRectangle;
          bool visible = !info.IsOffscreen && !r.IsEmpty && r.Width > 2 && r.Height > 2 && !double.IsInfinity(r.Width);
          string role = "";
          try {
            var ct = info.ControlType;
            if (ct != null) role = ct.ProgrammaticName.Replace("ControlType.", "").ToLowerInvariant();
          } catch {}
          if (role.Length == 0 && itemCached && visible) {
            // Legacy providers may not populate cached ControlType; read
            // it live so the element (and its subtree) is not lost.
            try { var liveCt = child.Current.ControlType; if (liveCt != null) role = liveCt.ProgrammaticName.Replace("ControlType.", "").ToLowerInvariant(); } catch {}
          }
          if (visible) {
            string autoId = "";
            try { autoId = info.AutomationId ?? ""; } catch {}
            string name = "";
            try { name = info.Name ?? ""; } catch {}
            if (string.IsNullOrWhiteSpace(name)) {
              // HelpText is not part of the base cached property set (fetching
              // it for every node is expensive on some providers). Chromium/
              // Electron pane/window children carry it in the help cache above;
              // everything else reads it live only when the fallback is needed.
              try {
                if (itemCached && cachedKids != null && kidsHaveHelp) name = info.HelpText ?? "";
                else name = (itemCached ? child.Current.HelpText : info.HelpText) ?? "";
              } catch {}
            }
            bool isPassword = false;
            try { isPassword = info.IsPassword; } catch {}
            bool editable = role == "edit" || role == "document" || role == "combobox";
            // Unnamed, non-editable controls without an automationId produce
            // an empty display name and are dropped, so they neither count
            // toward maxItems nor get emitted.
            if (!(string.IsNullOrWhiteSpace(name) && !editable && string.IsNullOrWhiteSpace(autoId))) {
              bool sensitive = isPassword;
              if (!sensitive && (role == "edit" || role == "combobox")) sensitive = IsSensitiveField(autoId, name);
              string displayName = UiaDisplayName(name, autoId, editable, sensitive);
              if (displayName.Length > 0) {
                bool focused = false;
                try { focused = info.HasKeyboardFocus; } catch {}
                var item = new UiaOutItem();
                item.name = displayName;
                item.role = role;
                item.focused = focused;
                item.x = (int)Math.Round(r.X);
                item.y = (int)Math.Round(r.Y);
                item.w = (int)Math.Round(r.Width);
                item.h = (int)Math.Round(r.Height);
                item.invoke = IsInvokeRole(role) && HasUiaPattern(child, InvokePattern.Pattern, itemCached);
                item.settable = editable && !sensitive && HasUiaPattern(child, ValuePattern.Pattern, itemCached);
                item.sensitive = sensitive;
                item.isPassword = sensitive;
                item.automationId = sensitive ? "" : autoId;
                item.SetElement(child);
                res.items.Add(item);
              }
            }
          }
          if (depth < 6) {
            bool cacheKids = childCache != null && UiaPreferBulkChildren(role) && (smallTree || (role.Length > 0 && !IsBigUiaRole(role)));
            bool helpKids = cacheKids && smallTree && helpCache != null && (role == "pane" || role == "window");
            queue.Enqueue(new UiaScanNode(child, depth + 1, cacheKids, helpKids));
          }
        } catch {}
        AutomationElement next = null;
        if (cachedKids != null) {
          while (kidIdx < cachedKids.Length) {
            AutomationElement cand = cachedKids[kidIdx++];
            if (cand != null) { next = cand; break; }
          }
        } else if (cache != null) {
          try { next = walker.GetNextSibling(child, cache); }
          catch { cache = null; childCache = null; res.cacheAvailable = false; try { next = walker.GetNextSibling(child); } catch {} }
        } else {
          try { next = walker.GetNextSibling(child); } catch {}
        }
        child = next;
      }
    }
    return res;
  }

  static object StableProp(object o, string name) {
    if (o == null) return null;
    NumberedOutItem ni = o as NumberedOutItem;
    if (ni != null) {
      if (name == "id") return ni.id;
      if (name == "name") return ni.name;
      if (name == "role") return ni.role;
      if (name == "x") return ni.x;
      if (name == "y") return ni.y;
      if (name == "w") return ni.w;
      if (name == "h") return ni.h;
      return null;
    }
    System.Collections.IDictionary dict = o as System.Collections.IDictionary;
    if (dict != null) return dict.Contains(name) ? dict[name] : null;
    PSObject ps = o as PSObject;
    if (ps == null) ps = PSObject.AsPSObject(o);
    PSPropertyInfo p = ps.Properties[name];
    return p != null ? p.Value : null;
  }
  static string StableStr(object o, string name) {
    object v = StableProp(o, name);
    if (v == null) return "";
    string s = v as string;
    return s != null ? s : Convert.ToString(v, CultureInfo.CurrentCulture);
  }
  static int StableInt(object o, string name) {
    object v = StableProp(o, name);
    if (v == null) return 0;
    try { return Convert.ToInt32(v, CultureInfo.CurrentCulture); } catch { return 0; }
  }
  static System.Collections.IEnumerable StableSeq(object value) {
    if (value == null) return null;
    if (value is string || value is System.Collections.IDictionary) return new object[] { value };
    System.Collections.IEnumerable seq = value as System.Collections.IEnumerable;
    if (seq != null) return seq;
    PSObject ps = value as PSObject;
    if (ps != null && ps.BaseObject is System.Collections.IEnumerable && !(ps.BaseObject is string) && !(ps.BaseObject is System.Collections.IDictionary)) {
      return (System.Collections.IEnumerable)ps.BaseObject;
    }
    return new object[] { value };
  }
  // Keep Set-of-Mark ids stable across snapshots. prevItems arrives from the
  // JSON request as PSObject/PSCustomObject entries, while current items are
  // NumberedOutItem instances; both are read without a PowerShell per-item loop.
  public static List<NumberedOutItem> AssignStableIds(object itemsArg, object prevArg) {
    System.Collections.IEnumerable items = StableSeq(itemsArg);
    System.Collections.IEnumerable prev = StableSeq(prevArg);
    var list = new List<NumberedOutItem>();
    if (items != null) {
      foreach (object o in items) {
        NumberedOutItem it = o as NumberedOutItem;
        if (it != null) list.Add(it);
      }
    }
    var prevList = new List<object>();
    if (prev != null) { foreach (object p in prev) prevList.Add(p); }
    int m = list.Count;
    if (m == 0) return list;
    int n = prevList.Count;
    if (n == 0) {
      int next0 = 1;
      for (int ii = 0; ii < m; ii++) {
        if (next0 <= 60) { list[ii].id = next0; next0++; }
      }
      return list;
    }
    string[] pn = new string[n];
    string[] pr = new string[n];
    int[] pid2 = new int[n];
    double[] pcx = new double[n];
    double[] pcy = new double[n];
    int[] nxt = new int[n];
    var head = new Dictionary<string, int>();
    var tail = new Dictionary<string, int>();
    var byNameRole = new Dictionary<string, List<int>>();
    for (int i = 0; i < n; i++) {
      object pv = prevList[i];
      pn[i] = StableStr(pv, "name").ToLowerInvariant();
      pr[i] = StableStr(pv, "role");
      pcx[i] = (double)StableInt(pv, "x") + (double)StableInt(pv, "w") / 2.0;
      pcy[i] = (double)StableInt(pv, "y") + (double)StableInt(pv, "h") / 2.0;
      pid2[i] = StableInt(pv, "id");
      nxt[i] = -1;
      string key = string.Format(CultureInfo.CurrentCulture, "{0}|{1}|{2}|{3}", pn[i], pr[i], Math.Round(pcx[i] / 8.0), Math.Round(pcy[i] / 8.0));
      if (head.ContainsKey(key)) { nxt[tail[key]] = i; tail[key] = i; }
      else { head[key] = i; tail[key] = i; }
      string nr = pn[i].Length.ToString(CultureInfo.CurrentCulture) + ":" + pn[i] + "|" + pr[i];
      List<int> arr;
      if (byNameRole.TryGetValue(nr, out arr)) arr.Add(i);
      else { arr = new List<int>(); arr.Add(i); byNameRole[nr] = arr; }
    }
    bool[] taken = new bool[n];
    bool[] used = new bool[61];
    bool[] assigned = new bool[m];
    for (int ii = 0; ii < m; ii++) {
      NumberedOutItem it = list[ii];
      int best = -1; double bestD = 1e9;
      string iname = (it.name ?? "").ToLowerInvariant();
      string irole = it.role ?? "";
      double icx = (double)it.x + (double)it.w / 2.0;
      double icy = (double)it.y + (double)it.h / 2.0;
      string ik = string.Format(CultureInfo.CurrentCulture, "{0}|{1}|{2}|{3}", iname, irole, Math.Round(icx / 8.0), Math.Round(icy / 8.0));
      int idx;
      if (head.TryGetValue(ik, out idx)) {
        while (idx >= 0) {
          if (!taken[idx]) { best = idx; bestD = 0; break; }
          idx = nxt[idx];
        }
      }
      if (best < 0) {
        string nr = iname.Length.ToString(CultureInfo.CurrentCulture) + ":" + iname + "|" + irole;
        List<int> arr;
        if (byNameRole.TryGetValue(nr, out arr)) {
          for (int j = 0; j < arr.Count; j++) {
            idx = arr[j];
            if (taken[idx]) continue;
            double d = Math.Abs(pcx[idx] - icx) + Math.Abs(pcy[idx] - icy);
            if (d <= 32.0 && d < bestD) { best = idx; bestD = d; }
          }
        }
      }
      if (best >= 0) {
        int prevId = pid2[best];
        if (prevId >= 1 && prevId <= 60 && !used[prevId]) {
          taken[best] = true; used[prevId] = true; it.id = prevId; assigned[ii] = true;
        }
      }
    }
    int next = 1;
    for (int ii = 0; ii < m; ii++) {
      if (assigned[ii]) continue;
      while (next <= 60 && used[next]) next++;
      if (next <= 60) { list[ii].id = next; used[next] = true; next++; }
    }
    return list;
  }

  // Apply the single-owner pre-filter, per-window visibility check and
  // multi-owner target-window tagging in C# so Get-NumberedItems does not run
  // a PowerShell loop and P/Invoke wrapper for every scanned control.
  public static List<UiaOutItem> FilterVisibleItems(System.Collections.IEnumerable scan, int bx, int by, int bw, int bh, long hwnd, bool multiOwner) {
    var res = new List<UiaOutItem>();
    if (scan == null) return res;
    foreach (object obj in scan) {
      UiaOutItem it = obj as UiaOutItem;
      if (it == null) continue;
      if (!multiOwner && hwnd != 0) {
        string qn = it.name ?? "";
        if (qn.Length == 0 || qn.Length > 48) continue;
        int qw = it.w, qh = it.h;
        if (qw < 8 || qh < 8) continue;
        if ((double)qw * qh > (double)bw * bh * 0.8) continue;
        int qcx = it.x + (int)Math.Round(qw / 2.0);
        int qcy = it.y + (int)Math.Round(qh / 2.0);
        if (qcx < bx || qcy < by || qcx > bx + bw || qcy > by + bh) continue;
      }
      if (hwnd != 0) {
        int cx = (int)Math.Round((double)it.x + (double)it.w / 2.0);
        int cy = (int)Math.Round((double)it.y + (double)it.h / 2.0);
        bool visible = true;
        try { visible = PointVisibleFromWindow(hwnd, cx, cy); } catch { visible = false; }
        if (!visible) continue;
      }
      if (multiOwner) it.SetTargetWindow(hwnd);
      res.Add(it);
    }
    return res;
  }

  static readonly Dictionary<string, UiaHandleEntry> uiaEls = new Dictionary<string, UiaHandleEntry>();
  static long uiaSeq = 0;
  static bool uiaWarmed = false;
  static DateTime uiaCleanupAt = DateTime.UtcNow;
  static readonly object uiaStoreLock = new object();
  public static void PruneUiaHandles() {
    lock (uiaStoreLock) {
      DateTime now = DateTime.UtcNow;
      if (uiaEls.Count > 512) {
        long keepAfter = uiaSeq - 512;
        List<string> old = null;
        foreach (var kv in uiaEls) {
          long id;
          if (long.TryParse(kv.Key, NumberStyles.Integer, CultureInfo.InvariantCulture, out id) && id <= keepAfter) {
            if (old == null) old = new List<string>();
            old.Add(kv.Key);
          }
        }
        if (old != null) { for (int i = 0; i < old.Count; i++) uiaEls.Remove(old[i]); }
      }
      if ((now - uiaCleanupAt).TotalSeconds >= 1.0) {
        DateTime cutoff = now.AddSeconds(-60);
        List<string> aged = null;
        foreach (var kv in uiaEls) {
          if (kv.Value.at < cutoff) {
            if (aged == null) aged = new List<string>();
            aged.Add(kv.Key);
          }
        }
        if (aged != null) { for (int i = 0; i < aged.Count; i++) uiaEls.Remove(aged[i]); }
        uiaCleanupAt = now;
      }
    }
  }
  public static List<UiaOutItem> RegisterUiaItems(UiaScanResult scan) {
    var res = new List<UiaOutItem>();
    if (scan == null || scan.items == null) return res;
    lock (uiaStoreLock) {
      DateTime now = DateTime.UtcNow;
      for (int i = 0; i < scan.items.Count; i++) {
        UiaOutItem it = scan.items[i];
        if (it == null) continue;
        if (it.invoke || it.settable) {
          uiaSeq++;
          string iid = uiaSeq.ToString(CultureInfo.InvariantCulture);
          uiaEls[iid] = new UiaHandleEntry { el = it.GetElement(), at = now, sensitive = it.sensitive };
          it.iid = iid;
        }
        res.Add(it);
      }
    }
    return res;
  }
  public static UiaHandleEntry FindUiaHandle(string iid) {
    if (string.IsNullOrEmpty(iid)) return null;
    lock (uiaStoreLock) {
      UiaHandleEntry entry;
      return uiaEls.TryGetValue(iid, out entry) ? entry : null;
    }
  }
  public static void RemoveUiaHandle(string iid) {
    if (string.IsNullOrEmpty(iid)) return;
    lock (uiaStoreLock) { uiaEls.Remove(iid); }
  }
  public static List<UiaOutItem> ScanUiaItems(long hwnd, int maxNodes, int maxItems, int budgetMs, bool useCache, bool prewarm) {
    int budget = 0;
    if (uiaWarmed || prewarm) budget = budgetMs; else uiaWarmed = true;
    Stopwatch sw = null;
    if (budget > 0) sw = Stopwatch.StartNew();
    try { PruneUiaHandles(); } catch {}
    if (hwnd == 0) hwnd = ForegroundLong();
    if (hwnd == 0) return new List<UiaOutItem>();
    UiaScanResult scan = null;
    try { scan = ScanUia(hwnd, maxNodes, maxItems, budget, useCache); } catch { scan = null; }
    if (scan == null || scan.items == null) return new List<UiaOutItem>();
    List<UiaOutItem> result = RegisterUiaItems(scan);
    if (result.Count == 0 && scan.cacheAvailable && (sw == null || sw.ElapsedMilliseconds < budget)) {
      int left = 0;
      if (budget > 0) left = Math.Max(1, budget - (int)sw.ElapsedMilliseconds);
      return ScanUiaItems(hwnd, maxNodes, maxItems, left, false, false);
    }
    return result;
  }

  static System.Security.Cryptography.SHA1 itemSigSha = null;
  public static string ItemSignature(System.Collections.IEnumerable items) {
    try {
      var sb = new StringBuilder();
      if (items != null) {
        foreach (object obj in items) {
          NumberedOutItem it = obj as NumberedOutItem;
          if (it == null) continue;
          sb.Append(it.id).Append('|').Append((it.name ?? "").ToLowerInvariant()).Append('|').Append(it.role ?? "").Append('|');
          sb.Append(it.x).Append(',').Append(it.y).Append(',').Append(it.w).Append(',').Append(it.h).Append('|');
          sb.Append(it.focused ? '1' : '0').Append(it.invoke ? '1' : '0').Append(it.settable ? '1' : '0').Append(it.sensitive ? '1' : '0').Append('|');
          sb.Append(it.automationId ?? "").Append(';');
        }
      }
      if (itemSigSha == null) itemSigSha = System.Security.Cryptography.SHA1.Create();
      byte[] hash = itemSigSha.ComputeHash(Encoding.UTF8.GetBytes(sb.ToString()));
      var hex = new StringBuilder(hash.Length * 2);
      for (int i = 0; i < hash.Length; i++) hex.Append(hash[i].ToString("x2", CultureInfo.InvariantCulture));
      return hex.ToString();
    } catch {
      return "err:" + Guid.NewGuid().ToString("N");
    }
  }

  // Filtering, label/position de-duplication and numbered-item object assembly
  // for snapshots run here instead of allocating one PowerShell object with
  // 16 properties per control on every scan.
  public static List<NumberedOutItem> BuildNumberedItems(System.Collections.IEnumerable raw, int maxItems, int bx, int by, int bw, int bh, long hwnd, bool prefiltered) {
    var res = new List<NumberedOutItem>();
    if (raw == null || maxItems <= 0) return res;
    var cand = new List<UiaOutItem>();
    var names = new List<string>();
    var index = new Dictionary<string, int>();
    foreach (object obj in raw) {
      UiaOutItem it = obj as UiaOutItem;
      if (it == null) continue;
      string name = it.name ?? "";
      int w = it.w, h = it.h;
      int cx = it.x + (int)Math.Round(w / 2.0);
      int cy = it.y + (int)Math.Round(h / 2.0);
      if (!prefiltered) {
        if (name.Length == 0 || name.Length > 48) continue;
        if (w < 8 || h < 8) continue;
        if ((double)w * h > (double)bw * bh * 0.8) continue;
        if (cx < bx || cy < by || cx > bx + bw || cy > by + bh) continue;
      }
      string key = name.ToLowerInvariant() + "@" +
        ((long)Math.Round(cx / 28.0)).ToString(CultureInfo.InvariantCulture) + ":" +
        ((long)Math.Round(cy / 28.0)).ToString(CultureInfo.InvariantCulture);
      int at;
      if (index.TryGetValue(key, out at)) {
        if (!cand[at].invoke && it.invoke) { cand[at] = it; names[at] = name; }
        continue;
      }
      if (cand.Count >= maxItems) continue;
      index[key] = cand.Count;
      cand.Add(it);
      names.Add(name);
    }
    for (int ci = 0; ci < cand.Count; ci++) {
      UiaOutItem it = cand[ci];
      var o = new NumberedOutItem();
      o.id = ci + 1;
      o.name = names[ci];
      o.role = it.role;
      o.focused = it.focused;
      o.x = it.x; o.y = it.y; o.w = it.w; o.h = it.h;
      o.invoke = it.invoke;
      o.settable = it.settable;
      o.sensitive = it.sensitive;
      o.isPassword = it.isPassword;
      o.automationId = it.automationId ?? "";
      o.iid = it.iid;
      o.source = "uia";
      o.window = it.TargetWindowOr(hwnd);
      res.Add(o);
    }
    return res;
  }

  // Single-owner numbered-item path: scan, handle registration, visibility
  // filtering, dedupe/numbering and the capped-walk retry stay in C# so a
  // common snapshot does not round-trip through PowerShell between stages.
  public static List<NumberedOutItem> ScanNumberedItemsSingle(long hwnd, int maxItems, int bx, int by, int bw, int bh, int budgetMs, bool prewarm) {
    int scanCapLimit = 64;
    int scanCap = Math.Min(scanCapLimit, Math.Max(12, maxItems + 10));
    bool prefiltered = hwnd != 0;
    List<NumberedOutItem> res = null;
    for (int pass = 0; pass < 2; pass++) {
      List<UiaOutItem> raw = ScanUiaItems(hwnd, 300, scanCap, budgetMs, true, prewarm);
      int count = raw != null ? raw.Count : 0;
      bool hitCap = count >= scanCap;
      List<UiaOutItem> filtered = FilterVisibleItems(raw, bx, by, bw, bh, hwnd, false);
      res = BuildNumberedItems(filtered, maxItems, bx, by, bw, bh, hwnd, prefiltered);
      if (prewarm || scanCap >= scanCapLimit || res.Count >= maxItems || !hitCap) break;
      scanCap = scanCapLimit;
    }
    return res ?? new List<NumberedOutItem>();
  }

  // MSAA (IAccessible/oleacc) shortcut lane. Legacy Win32/WinForms apps often
  // expose menu/toolbar accelerators only through IAccessible.accKeyboardShortcut.
  // The walk is bounded by nodes/deadline, never expands UI, and only reads
  // already-exposed menu/button/tab accessible nodes of the foreground window.
  [DllImport("oleacc.dll")]
  static extern int AccessibleObjectFromWindow(IntPtr hwnd, uint dwId, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out object ppvObject);
  [DllImport("oleacc.dll")]
  static extern int AccessibleChildren([MarshalAs(UnmanagedType.Interface)] IAccessible paccContainer, int iChildStart, int cChildren, [Out, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 2)] object[] rgvarChildren, out int pcObtained);

  struct MsaaNode {
    public IAccessible acc;
    public int childId;
    public int depth;
  }

  static IAccessible MsaaRoot(long hwnd) {
    Guid iid = new Guid("618736e0-3c3d-11cf-810c-00aa00389b71");
    uint[] objIds = new uint[] { 0xFFFFFFFCu, 0u };
    for (int i = 0; i < objIds.Length; i++) {
      object obj = null;
      int hr = -1;
      try { hr = AccessibleObjectFromWindow(new IntPtr(hwnd), objIds[i], ref iid, out obj); } catch { obj = null; }
      if (hr == 0 && obj != null) {
        IAccessible acc = obj as IAccessible;
        if (acc != null) return acc;
      }
    }
    return null;
  }

  static string MsaaRoleName(int roleInt) {
    try {
      System.Windows.Forms.AccessibleRole role = (System.Windows.Forms.AccessibleRole)roleInt;
      if (role == System.Windows.Forms.AccessibleRole.MenuItem) return "menuitem";
      if (role == System.Windows.Forms.AccessibleRole.PushButton) return "button";
      if (role == System.Windows.Forms.AccessibleRole.SplitButton ||
          role == System.Windows.Forms.AccessibleRole.ButtonDropDown ||
          role == System.Windows.Forms.AccessibleRole.ButtonMenu) return "splitbutton";
      if (role == System.Windows.Forms.AccessibleRole.PageTab) return "tabitem";
      if (role == System.Windows.Forms.AccessibleRole.ListItem) return "listitem";
    } catch {}
    return "";
  }

  static string CleanMsaaName(string raw, out string tabKeys) {
    tabKeys = null;
    if (string.IsNullOrEmpty(raw)) return "";
    int tab = raw.IndexOf('\t');
    if (tab >= 0) {
      string suffix = raw.Substring(tab + 1).Trim();
      if (suffix.Length > 0 && suffix.Length <= 24) tabKeys = suffix;
      raw = raw.Substring(0, tab);
    }
    string s = Regex.Replace(raw, "\\s+", " ").Trim();
    if (s.Length > 72) s = s.Substring(0, 72);
    return s;
  }

  public static MsaaScanResult ScanMsaaShortcuts(long hwnd, int maxNodes, int maxItems, int maxMs) {
    MsaaScanResult result = new MsaaScanResult();
    if (hwnd == 0 || maxNodes <= 0 || maxItems <= 0 || maxMs <= 0) return result;
    IntPtr h = new IntPtr(hwnd);
    if (GetForegroundWindow() != h) { result.stale = true; return result; }
    IAccessible root = null;
    try { root = MsaaRoot(hwnd); } catch { root = null; }
    if (root == null) return result;
    Stopwatch sw = Stopwatch.StartNew();
    Stack<MsaaNode> stack = new Stack<MsaaNode>();
    stack.Push(new MsaaNode { acc = root, childId = 0, depth = 0 });
    int scanned = 0;
    while (stack.Count > 0) {
      if (scanned >= maxNodes || sw.ElapsedMilliseconds >= maxMs) { result.truncated = true; break; }
      if (GetForegroundWindow() != h) { result.stale = true; break; }
      MsaaNode node = stack.Pop();
      if (node.acc == null || node.depth > 8) continue;
      scanned++;
      IAccessible acc = node.acc;
      int id = node.childId;
      object roleObj = null;
      try { roleObj = acc.get_accRole(id); } catch {}
      int roleInt = -2;
      try { if (roleObj != null) roleInt = Convert.ToInt32(roleObj); } catch {}
      string role = MsaaRoleName(roleInt);
      object stateObj = null;
      try { stateObj = acc.get_accState(id); } catch {}
      int state = 0;
      try { if (stateObj != null) state = Convert.ToInt32(stateObj); } catch {}
      // Closed MSAA menus often report INVISIBLE/OFFSCREEN; keep their shortcuts
      // (UIA still owns live expansion) while skipping hidden non-menu controls.
      bool hidden = (state & 0x00000001) != 0 ||
        (role != "menuitem" && ((state & 0x00008000) != 0 || (state & 0x00010000) != 0));
      if (role.Length > 0 && !hidden) {
        string keys = "";
        try { object ko = acc.get_accKeyboardShortcut(id); keys = ko as string; } catch {}
        if (keys == null) keys = "";
        string rawName = "";
        try { object no = acc.get_accName(id); rawName = no as string; } catch {}
        if (rawName == null) rawName = "";
        string tabKeys = null;
        string use = CleanMsaaName(rawName, out tabKeys);
        if (string.IsNullOrWhiteSpace(keys) && !string.IsNullOrEmpty(tabKeys)) keys = tabKeys;
        keys = keys.Trim();
        if (keys.Length > 0 && keys.Length <= 48 && keys.IndexOf('\n') < 0 && keys.IndexOf('\r') < 0) {
          if (use.Length == 0) use = "keyboard shortcut";
          result.shortcuts.Add(new MsaaShortcutItem { keys = keys, use = use, role = role, source = "msaa" });
          if (result.shortcuts.Count >= maxItems) { result.truncated = true; break; }
        }
      }
      if (node.depth < 8 && scanned < maxNodes) {
        int childCount = 0;
        try { childCount = acc.accChildCount; } catch { childCount = 0; }
        if (childCount > 0) {
          int childStart = 0;
          int guard = 0;
          List<MsaaNode> children = new List<MsaaNode>();
          while (childStart < childCount && guard < 12) {
            guard++;
            int batch = Math.Min(64, childCount - childStart);
            object[] arr = new object[batch];
            int obtained = 0;
            int hr = -1;
            try { hr = AccessibleChildren(acc, childStart, batch, arr, out obtained); } catch { break; }
            if ((hr != 0 && hr != 1) || obtained <= 0) break;
            for (int i = 0; i < obtained; i++) {
              object c = arr[i];
              if (c == null) continue;
              if (c is int) {
                children.Add(new MsaaNode { acc = acc, childId = (int)c, depth = node.depth + 1 });
              } else {
                IAccessible ca = c as IAccessible;
                if (ca != null) children.Add(new MsaaNode { acc = ca, childId = 0, depth = node.depth + 1 });
              }
            }
            childStart += obtained;
            if (obtained < batch) break;
            if (sw.ElapsedMilliseconds >= maxMs || scanned + children.Count >= maxNodes) {
              result.truncated = true;
              break;
            }
          }
          for (int i = children.Count - 1; i >= 0; i--) stack.Push(children[i]);
        }
      }
    }
    result.scanned = scanned;
    return result;
  }
}
'@
. (Join-Path $PSScriptRoot 'powershell-type-cache.ps1')
Add-CachedType -Source $cs -Name 'osk' -ReferencedAssemblies System.Core, System.Drawing, System.Windows.Forms, Accessibility, UIAutomationClient, UIAutomationTypes, System.Management.Automation, WindowsBase -Unsafe
[void][OSK]::Init()

# Shared sensitive-field heuristic for UIA items and focused-field reports.

# PowerShell orchestration lives in scripts/host/*; the native C# core stays in OSK above.
foreach ($hostModule in @('shortcuts', 'capture', 'windows', 'rpc')) {
  . (Join-Path $PSScriptRoot "host\$hostModule.ps1")
}
