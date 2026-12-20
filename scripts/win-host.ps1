# dsh-opensky Windows host process.
# Long-lived PowerShell (5.1+) helper driven by driver.js over stdin/stdout JSON lines.
# Provides: DPI-aware screen capture, JPEG resize, pixel diff, mouse/keyboard input,
# foreground-window info, clipboard image copy and a UI Automation control snapshot.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$cs = @'
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;

public static class OSK {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct HARDWAREINPUT { public uint uMsg; public ushort wParamL, wParamH; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; [FieldOffset(0)] public HARDWAREINPUT hi; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION u; }

  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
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

  public static void Init() { try { SetProcessDPIAware(); } catch {} }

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
      int n = 0;
      for (int i = 0; i < vks.Length; i++) { KeyEvent((ushort)vks[i], true); n++; System.Threading.Thread.Sleep(8); }
      if (holdMs > 0) System.Threading.Thread.Sleep(holdMs);
      for (int i = n - 1; i >= 0; i--) { KeyEvent((ushort)vks[i], false); System.Threading.Thread.Sleep(8); }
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

  static Bitmap CapturePrimary(out Rectangle r) {
    var b = System.Windows.Forms.Screen.PrimaryScreen.Bounds;
    r = new Rectangle(b.X, b.Y, b.Width, b.Height);
    var bmp = new Bitmap(b.Width, b.Height, PixelFormat.Format24bppRgb);
    using (var g = Graphics.FromImage(bmp)) g.CopyFromScreen(b.Location, Point.Empty, b.Size);
    return bmp;
  }

  // Capture the screen into a reusable in-memory buffer (the "before" reference).
  public static int[] MarkScreen() {
    Rectangle r;
    using (var bmp = CapturePrimary(out r)) {
      var data = bmp.LockBits(new Rectangle(0, 0, bmp.Width, bmp.Height), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
      try {
        markStride = data.Stride; markW = bmp.Width; markH = bmp.Height;
        markBuf = new byte[markStride * markH];
        Marshal.Copy(data.Scan0, markBuf, 0, markBuf.Length);
      } finally { bmp.UnlockBits(data); }
      return new int[] { r.X, r.Y, bmp.Width, bmp.Height };
    }
  }

  // Capture the screen again and diff it against the mark inside (rx,ry,rw,rh).
  public static string DiffMarkRegion(int rx, int ry, int rw, int rh) {
    if (markBuf == null) return "nomark";
    Rectangle r;
    using (var bmp = CapturePrimary(out r)) {
      if (bmp.Width != markW || bmp.Height != markH) return "size-mismatch";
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
  }

  // Live-mode snapshot: capture the primary screen and return a downscaled JPEG in memory.
  // No PNG, no disk write - one call ~130-160 ms at 2880x1920 -> 1024 wide.
  public static byte[] SnapJpeg(int maxEdge, int quality) {
    var b = System.Windows.Forms.Screen.PrimaryScreen.Bounds;
    using (var full = new Bitmap(b.Width, b.Height, PixelFormat.Format24bppRgb)) {
      using (var g = Graphics.FromImage(full)) g.CopyFromScreen(b.Location, Point.Empty, b.Size);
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
        ImageCodecInfo jpg = null;
        foreach (var c in ImageCodecInfo.GetImageEncoders()) if (c.MimeType == "image/jpeg") jpg = c;
        using (var ms = new System.IO.MemoryStream()) {
          var ep = new EncoderParameters(1);
          ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
          small.Save(ms, jpg, ep);
          return ms.ToArray();
        }
      }
    }
  }

  // Zoom/read-only crop: capture the requested screen rectangle and return an
  // enlarged JPEG (fit inside maxEdge, up to 4x for very small regions). Used
  // when small text or dense controls need a closer look without another round.
  // Returns "outW,outH,<base64 jpeg>".
  public static string ZoomJpeg(int rx, int ry, int rw, int rh, int maxEdge, int quality) {
    var b = System.Windows.Forms.Screen.PrimaryScreen.Bounds;
    int x0 = Math.Max(0, Math.Min(b.Width - 1, rx));
    int y0 = Math.Max(0, Math.Min(b.Height - 1, ry));
    int w0 = rw > 0 ? rw : b.Width - x0;
    int h0 = rh > 0 ? rh : b.Height - y0;
    if (x0 + w0 > b.Width) w0 = b.Width - x0;
    if (y0 + h0 > b.Height) h0 = b.Height - y0;
    if (w0 < 1) w0 = 1;
    if (h0 < 1) h0 = 1;
    if (maxEdge < 64) maxEdge = 64;
    using (var full = new Bitmap(b.Width, b.Height, PixelFormat.Format24bppRgb)) {
      using (var g = Graphics.FromImage(full)) g.CopyFromScreen(b.Location, Point.Empty, b.Size);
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
          g2.DrawImage(full, new Rectangle(0, 0, nw, nh), new Rectangle(x0, y0, w0, h0), GraphicsUnit.Pixel);
        }
        ImageCodecInfo jpg = null;
        foreach (var c in ImageCodecInfo.GetImageEncoders()) if (c.MimeType == "image/jpeg") jpg = c;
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
  static bool bActive = false, bHaveOrigCursor = false, bHaveInvokeFg = false;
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

  public static bool ForceForeground(long h) {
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
        if (GetForegroundWindow() != target) {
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
    if (!ok) bActive = false;
    return ok;
  }

  // Bit flags: 1 = foreground restored, 2 = cursor restored, 4 = kept foreground (popup/new window).
  public static int BorrowEnd() {
    if (!bActive) return 0;
    bActive = false;
    RememberCursor();
    POINT cur;
    GetCursorPos(out cur);
    IntPtr fg = GetForegroundWindow();
    bool popup = HasOpenPopup(bTargetFg) || HasOpenPopup(fg);
    bool newWindow = fg != IntPtr.Zero && fg != bTargetFg && fg != bUserFg && !popup;
    int flags = 0;
    if (popup || newWindow) { flags |= 4; return flags; }
    if (bUserFg != IntPtr.Zero) {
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

  // End of a tool call: always put the user back if we still hold their foreground/cursor.
  public static int BorrowRelease() {
    int flags = 0;
    bActive = false;
    POINT cur;
    GetCursorPos(out cur);
    if (bUserFg != IntPtr.Zero) {
      if (GetForegroundWindow() == bUserFg || ForceForeground(bUserFg.ToInt64())) flags |= 1;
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
    return flags;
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
    return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || (vk >= 0x5B && vk <= 0x5D);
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
    foreach (char c in s) {
      if (c == '\r') continue;
      if (c == '\n') { KeyEvent(0x0D, true); KeyEvent(0x0D, false); }
      else { UnicodeChar((ushort)c, true); UnicodeChar((ushort)c, false); }
      System.Threading.Thread.Sleep(2);
    }
  }

  public static int ForegroundHandle() { return IntPtr.Size == 8 ? (int)GetForegroundWindow().ToInt64() : (int)GetForegroundWindow(); }
  public static long ForegroundLong() { return GetForegroundWindow().ToInt64(); }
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
        ImageCodecInfo jpg = null;
        foreach (var c in ImageCodecInfo.GetImageEncoders()) if (c.MimeType == "image/jpeg") jpg = c;
        var ep = new EncoderParameters(1);
        ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
        dst.Save(outp, jpg, ep);
        return nw + "x" + nh;
      }
    }
  }

  // Capture the primary screen, downscale, draw numbered boxes/badges, return JPEG bytes.
  public static byte[] SnapJpegMarked(int maxEdge, int quality, int[] xs, int[] ys, int[] ws, int[] hs, int[] ids) {
    var b = System.Windows.Forms.Screen.PrimaryScreen.Bounds;
    using (var full = new Bitmap(b.Width, b.Height, PixelFormat.Format24bppRgb)) {
      using (var g = Graphics.FromImage(full)) g.CopyFromScreen(b.Location, Point.Empty, b.Size);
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
              int rx = (int)Math.Round((xs[i] - b.X) * sx);
              int ry = (int)Math.Round((ys[i] - b.Y) * sy);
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
        ImageCodecInfo jpg = null;
        foreach (var c in ImageCodecInfo.GetImageEncoders()) if (c.MimeType == "image/jpeg") jpg = c;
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

function Uia-Items([int]$maxNodes, [int]$maxItems, [long]$hwnd) {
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
  $queue = New-Object System.Collections.Queue
  $queue.Enqueue(@($rootEl, 0))
  $visited = 0
  while ($queue.Count -gt 0 -and $result.Count -lt $maxItems -and $visited -lt $maxNodes) {
    $pair = $queue.Dequeue()
    $el = $pair[0]; $depth = $pair[1]
    $child = $null
    try { $child = $walker.GetFirstChild($el) } catch {}
    while ($null -ne $child -and $result.Count -lt $maxItems -and $visited -lt $maxNodes) {
      $visited++
      try {
        $cur = $child.Current
        $r = $cur.BoundingRectangle
        if (-not $cur.IsOffscreen -and -not $r.IsEmpty -and $r.Width -gt 2 -and $r.Height -gt 2 -and -not [double]::IsInfinity($r.Width)) {
          $role = ($cur.ControlType.ProgrammaticName -replace '^ControlType\.', '').ToLower()
          $name = $cur.Name
          if (-not $name -or $name.Trim().Length -eq 0) { try { $name = $cur.HelpText } catch {} }
          $editable = ($role -eq 'edit' -or $role -eq 'document' -or $role -eq 'combobox')
          $sensitive = $false
          try { $sensitive = [bool]$cur.IsPassword } catch {}
          if (-not $sensitive -and ($role -eq 'edit' -or $role -eq 'document')) {
            $aidProbe = ''
            try { $aidProbe = [string]$cur.AutomationId } catch {}
            if ($aidProbe -match '(?i)pass(?:word|wd|code)?|pwd|\u5bc6\u7801|\u5bc6\u78bc') { $sensitive = $true }
            elseif ($name -and $name -match '(?i)^\s*(?:password|passwd|pwd|\u5bc6\u7801|\u5bc6\u78bc|\u53e3\u4ee4|passcode|pin)\s*$') { $sensitive = $true }
          }
          if (-not $name -or $name.Trim().Length -eq 0) {
            if ($editable) {
              if ($sensitive) { $name = 'Password field' } else { $name = 'Text input' }
            } else {
              try { $name = $cur.AutomationId } catch {}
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
              $displayName = ''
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
                $pat = $child.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
                if ($null -ne $pat) { $canInvoke = $true }
              } catch {}
            }
            if ($editable -and -not $sensitive) {
              try {
                $vp = $child.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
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
              invoke = $canInvoke; settable = $canSet; sensitive = $sensitive; isPassword = $sensitive; iid = $iid
            })
          }
        }
        if ($depth -lt 6) { $queue.Enqueue(@($child, ($depth + 1))) }
      } catch {}
      try { $child = $walker.GetNextSibling($child) } catch { $child = $null }
    }
  }
  return $result
}

# Build the numbered Set-of-Mark list for a live snapshot: named, reasonable-size
# controls inside the primary screen, de-duplicated by label + coarse position,
# preferring InvokePattern-capable controls.
function Get-NumberedItems([int]$maxItems) {
  $raw = Uia-Items 300 64 0
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $cand = New-Object System.Collections.ArrayList
  $index = @{}
  foreach ($it in $raw) {
    $name = ([string]$it.name -replace '\s+', ' ').Trim()
    if (-not $name -or $name.Length -gt 48) { continue }
    $w = [int]$it.w; $h = [int]$it.h
    if ($w -lt 8 -or $h -lt 8) { continue }
    if (($w * $h) -gt ($b.Width * $b.Height * 0.8)) { continue }
    $cx = [int]$it.x + [int]($w / 2); $cy = [int]$it.y + [int]($h / 2)
    if ($cx -lt $b.X -or $cy -lt $b.Y -or $cx -gt ($b.X + $b.Width) -or $cy -gt ($b.Y + $b.Height)) { continue }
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
      iid = $it.iid; source = 'uia'
    })
  }
  return $out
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

function Ocr-Screen([int]$maxEdge) {
  if (-not (Initialize-Ocr)) { throw 'Screen OCR is not available on this system.' }
  if ($maxEdge -lt 320) { $maxEdge = 320 }
  if ($maxEdge -gt 2000) { $maxEdge = 2000 }
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $scale = [Math]::Min(1.0, ($maxEdge / [double][Math]::Max($b.Width, $b.Height)))
  $nw = [Math]::Max(2, [int][Math]::Round($b.Width * $scale))
  $nh = [Math]::Max(2, [int][Math]::Round($b.Height * $scale))
  $full = New-Object System.Drawing.Bitmap($b.Width, $b.Height, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $g = [System.Drawing.Graphics]::FromImage($full)
  try { $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size) } finally { $g.Dispose() }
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
    $sx = $b.Width / [double]$nw
    $sy = $b.Height / [double]$nh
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
        x = [int][Math]::Round($b.X + $minX * $sx)
        y = [int][Math]::Round($b.Y + $minY * $sy)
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
    screen = [pscustomobject]@{ left = $b.X; top = $b.Y; width = $b.Width; height = $b.Height }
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

function Get-FocusedFieldInfo {
  $field = $null
  try {
    $el = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -ne $el) {
      $r = $el.Current.BoundingRectangle
      if (-not $r.IsEmpty -and $r.Width -gt 0 -and $r.Height -gt 0 -and -not [double]::IsInfinity($r.Width)) {
        $rid = ''
        try { $rid = ($el.GetRuntimeId() -join '.') } catch {}
        $name = [string]$el.Current.Name
        $role = ''
        try { $role = ($el.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '').ToLower() } catch {}
        $isPass = $false
        try { $isPass = [bool]$el.Current.IsPassword } catch {}
        if (-not $isPass -and ($role -eq 'edit' -or $role -eq 'document')) {
          $aid = ''
          try { $aid = [string]$el.Current.AutomationId } catch {}
          if ($aid -match '(?i)pass(?:word|wd|code)?|pwd|\u5bc6\u7801|\u5bc6\u78bc') { $isPass = $true }
          elseif ($name -match '(?i)^\s*(?:password|passwd|pwd|\u5bc6\u7801|\u5bc6\u78bc|\u53e3\u4ee4|passcode|pin)\s*$') { $isPass = $true }
        }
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
          id = $rid; name = $display; role = $role; sensitive = $isPass; isPassword = $isPass;
          rect = @([int][Math]::Round($r.X), [int][Math]::Round($r.Y), [int][Math]::Round($r.Width), [int][Math]::Round($r.Height))
        }
      }
    }
  } catch {}
  return $field
}

function Handle-Request($req) {
  switch ($req.action) {
    'info' {
      $fg = Get-ForegroundInfo
      $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $c = [OSK]::Cursor()
      return [pscustomobject]@{
        screen = [pscustomobject]@{ left = $b.X; top = $b.Y; width = $b.Width; height = $b.Height }
        cursor = [pscustomobject]@{ x = $c[0]; y = $c[1] }
        foreground = $fg
      }
    }
    'cursor' { $c = [OSK]::Cursor(); return [pscustomobject]@{ x = $c[0]; y = $c[1] } }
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
      $mk = $null
      if ($withMark) {
        $m = [OSK]::MarkScreen()
        $mk = [pscustomobject]@{ left = $m[0]; top = $m[1]; width = $m[2]; height = $m[3] }
      }
      $hwnd = [OSK]::ForegroundLong()
      $fg = Get-ForegroundInfo
      $field = Get-FocusedFieldInfo
      $maxNodes = 320; if ($req.maxNodes) { $maxNodes = [int]$req.maxNodes }
      $maxItems = 64; if ($req.maxItems) { $maxItems = [int]$req.maxItems }
      $items = @()
      if ($withUia) { $items = @(Uia-Items $maxNodes $maxItems 0) }
      return [pscustomobject]@{
        foreground = $fg
        focus = [pscustomobject]@{ hwnd = "$hwnd"; rect = [OSK]::WindowRect($hwnd); field = $field }
        items = $items
        mark = $mk
      }
    }
    'capture' {
      $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
      $g.Dispose()
      $bmp.Save([string]$req.file, [System.Drawing.Imaging.ImageFormat]::Png)
      $bmp.Dispose()
      return [pscustomobject]@{ left = $b.X; top = $b.Y; width = $b.Width; height = $b.Height }
    }
    'mark' {
      $r = [OSK]::MarkScreen()
      return [pscustomobject]@{ left = $r[0]; top = $r[1]; width = $r[2]; height = $r[3] }
    }
    'diffmark' {
      $rx = 0; $ry = 0; $rw = 0; $rh = 0
      if ($null -ne $req.rect) { $rx = [int]$req.rect[0]; $ry = [int]$req.rect[1]; $rw = [int]$req.rect[2]; $rh = [int]$req.rect[3] }
      $r = [OSK]::DiffMarkRegion($rx, $ry, $rw, $rh)
      if ($r -eq 'nomark') { return [pscustomobject]@{ nomark = $true } }
      if ($r -eq 'size-mismatch') { return [pscustomobject]@{ mismatch = $true; changed = 1; total = 1 } }
      $parts = $r.Split(',')
      return [pscustomobject]@{ mismatch = $false; changed = [long]$parts[0]; total = [long]$parts[1] }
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
    'snap' {
      $maxEdge = 1024; if ($req.maxEdge) { $maxEdge = [int]$req.maxEdge }
      $quality = 68; if ($req.quality) { $quality = [int]$req.quality }
      if ($req.numbers) {
        $items = @(Get-NumberedItems 30)
        $xs = New-Object 'System.Collections.Generic.List[int]'
        $ys = New-Object 'System.Collections.Generic.List[int]'
        $ws = New-Object 'System.Collections.Generic.List[int]'
        $hs = New-Object 'System.Collections.Generic.List[int]'
        $ids = New-Object 'System.Collections.Generic.List[int]'
        foreach ($it in $items) {
          $xs.Add([int]$it.x); $ys.Add([int]$it.y); $ws.Add([int]$it.w); $hs.Add([int]$it.h); $ids.Add([int]$it.id)
        }
        $bytes = [OSK]::SnapJpegMarked($maxEdge, $quality, $xs.ToArray(), $ys.ToArray(), $ws.ToArray(), $hs.ToArray(), $ids.ToArray())
        $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
        $nw = $b.Width; $nh = $b.Height
        if ([Math]::Max($nw, $nh) -gt $maxEdge) {
          $sc = [double]$maxEdge / [Math]::Max($nw, $nh)
          $nw = [Math]::Max(2, [int][Math]::Round($b.Width * $sc))
          $nh = [Math]::Max(2, [int][Math]::Round($b.Height * $sc))
        }
        $fgSnap = Get-ForegroundInfo
        return [pscustomobject]@{
          jpeg = [Convert]::ToBase64String($bytes); bytes = $bytes.Length;
          items = @($items);
          screen = [pscustomobject]@{ left = $b.X; top = $b.Y; width = $b.Width; height = $b.Height };
          scaled = [pscustomobject]@{ width = $nw; height = $nh };
          foreground = $fgSnap
        }
      }
      $bytes = [OSK]::SnapJpeg($maxEdge, $quality)
      $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $nw = $b.Width; $nh = $b.Height
      if ([Math]::Max($nw, $nh) -gt $maxEdge) {
        $sc = [double]$maxEdge / [Math]::Max($nw, $nh)
        $nw = [Math]::Max(2, [int][Math]::Round($b.Width * $sc))
        $nh = [Math]::Max(2, [int][Math]::Round($b.Height * $sc))
      }
      $fgSnap = Get-ForegroundInfo
      return [pscustomobject]@{
        jpeg = [Convert]::ToBase64String($bytes); bytes = $bytes.Length;
        screen = [pscustomobject]@{ left = $b.X; top = $b.Y; width = $b.Width; height = $b.Height };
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
      $items = Uia-Items $maxNodes $maxItems $hwnd
      return [pscustomobject]@{ items = @($items) }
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
        $pat = $entry.el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
        if ($null -eq $pat) { throw 'Control has no InvokePattern.' }
        $pat.Invoke()
        if ($borrow) { Start-Sleep -Milliseconds 60; [OSK]::RestoreAfterBackground($target) }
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
        if ($borrow) { Start-Sleep -Milliseconds 40; [OSK]::RestoreAfterBackground($target) }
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
    'ocr' {
      $maxEdge = 1024; if ($req.maxEdge) { $maxEdge = [int]$req.maxEdge }
      return (Ocr-Screen $maxEdge)
    }
    'focus' {
      $hwnd = [OSK]::ForegroundLong()
      return [pscustomobject]@{ hwnd = "$hwnd"; rect = [OSK]::WindowRect($hwnd); field = (Get-FocusedFieldInfo) }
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