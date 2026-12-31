//! Minimal Win32 bindings for the first native host slice.
//!
//! This module only uses raw `extern "system"` declarations so the binary stays
//! free of generated binding crates. The response shapes mirror the PowerShell
//! host's `info`, `cursor`, `foreground`, `windowat`, and `activity` actions.

use serde_json::{json, Value};
use std::ffi::c_void;
use std::mem::size_of;
use std::ptr;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

type BOOL = i32;
type DWORD = u32;
type UINT = u32;
type LONG = i32;
type LPARAM = isize;

type HWND = *mut c_void;
type HDC = *mut c_void;
type HMONITOR = *mut c_void;
type HANDLE = *mut c_void;
type HDESK = *mut c_void;
type HMODULE = *mut c_void;
type FARPROC = *mut c_void;

const GA_ROOT: u32 = 2;
const GWL_EXSTYLE: i32 = -20;
const WS_EX_TRANSPARENT: i32 = 0x20;
const WS_EX_LAYERED: i32 = 0x80000;
const DWMWA_CLOAKED: u32 = 14;
const MONITORINFOF_PRIMARY: u32 = 1;
const LWA_COLORKEY: u32 = 1;
const LWA_ALPHA: u32 = 2;
const UI_NAME: i32 = 2;
const DESKTOP_READOBJECTS: u32 = 0x0001;
const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct POINT {
    x: i32,
    y: i32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct RECT {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[repr(C)]
struct MONITORINFOEXW {
    cb_size: u32,
    rc_monitor: RECT,
    rc_work: RECT,
    dw_flags: u32,
    sz_device: [u16; 32],
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct LASTINPUTINFO {
    cb_size: u32,
    dw_time: u32,
}

type EnumWindowsProc = unsafe extern "system" fn(HWND, LPARAM) -> BOOL;
type MonitorEnumProc = unsafe extern "system" fn(HMONITOR, HDC, *mut RECT, LPARAM) -> BOOL;

#[repr(C)]
struct GUITHREADINFO {
    cb_size: u32,
    flags: u32,
    hwnd_active: HWND,
    hwnd_focus: HWND,
    hwnd_capture: HWND,
    hwnd_menu_owner: HWND,
    hwnd_move_size: HWND,
    hwnd_caret: HWND,
    rc_caret: RECT,
}

#[link(name = "user32")]
extern "system" {
    fn GetSystemMetrics(n_index: i32) -> i32;
    fn GetCursorPos(lp_point: *mut POINT) -> BOOL;
    fn GetForegroundWindow() -> HWND;
    fn GetWindowTextW(h_wnd: HWND, lp_string: *mut u16, n_max_count: i32) -> i32;
    fn GetClassNameW(h_wnd: HWND, lp_class_name: *mut u16, n_max_count: i32) -> i32;
    fn GetWindowThreadProcessId(h_wnd: HWND, lpdw_process_id: *mut DWORD) -> DWORD;
    fn GetWindowRect(h_wnd: HWND, lp_rect: *mut RECT) -> BOOL;
    fn GetDpiForWindow(hwnd: HWND) -> UINT;
    fn IsWindow(h_wnd: HWND) -> BOOL;
    fn IsWindowVisible(h_wnd: HWND) -> BOOL;
    fn IsIconic(h_wnd: HWND) -> BOOL;
    fn WindowFromPoint(point: POINT) -> HWND;
    fn GetAncestor(h_wnd: HWND, ga_flags: UINT) -> HWND;
    fn GetWindowLongW(h_wnd: HWND, n_index: i32) -> LONG;
    fn GetLayeredWindowAttributes(hwnd: HWND, pcr_key: *mut u32, pb_alpha: *mut u8, pdw_flags: *mut u32) -> BOOL;
    fn EnumWindows(lp_enum_func: EnumWindowsProc, l_param: LPARAM) -> BOOL;
    fn GetLastInputInfo(plii: *mut LASTINPUTINFO) -> BOOL;
    fn OpenInputDesktop(dw_flags: DWORD, f_inherit: BOOL, dw_desired_access: DWORD) -> HDESK;
    fn CloseDesktop(h_desktop: HDESK) -> BOOL;
    fn GetUserObjectInformationW(
        h_obj: HANDLE,
        n_index: i32,
        pv_info: *mut c_void,
        n_length: DWORD,
        lpn_length_needed: *mut DWORD,
    ) -> BOOL;
    fn EnumDisplayMonitors(
        hdc: HDC,
        lprc_clip: *const RECT,
        lpfn_enum: MonitorEnumProc,
        dw_data: LPARAM,
    ) -> BOOL;
    fn GetMonitorInfoW(h_monitor: HMONITOR, lpmi: *mut MONITORINFOEXW) -> BOOL;
    fn GetGUIThreadInfo(id_thread: DWORD, pgui: *mut GUITHREADINFO) -> BOOL;
    fn SetProcessDPIAware() -> BOOL;
}

type HKEY = *mut c_void;

#[link(name = "advapi32")]
extern "system" {
    fn RegOpenKeyExW(
        hkey: HKEY,
        lp_sub_key: *const u16,
        ul_options: u32,
        sam_desired: u32,
        phk_result: *mut HKEY,
    ) -> i32;
    fn RegQueryValueExW(
        hkey: HKEY,
        lp_value_name: *const u16,
        lp_reserved: *mut u32,
        lp_type: *mut u32,
        lp_data: *mut u8,
        lpcb_data: *mut u32,
    ) -> i32;
    fn RegCloseKey(hkey: HKEY) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn OpenProcess(dw_desired_access: DWORD, b_inherit_handle: BOOL, dw_process_id: DWORD) -> HANDLE;
    fn QueryFullProcessImageNameW(h_process: HANDLE, dw_flags: DWORD, lp_exe_name: *mut u16, lpdw_size: *mut DWORD) -> BOOL;
    fn CloseHandle(h_object: HANDLE) -> BOOL;
    fn GetTickCount() -> DWORD;
    fn LoadLibraryW(lp_lib_file_name: *const u16) -> HMODULE;
    fn GetProcAddress(h_module: HMODULE, lp_proc_name: *const u8) -> FARPROC;
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn from_wide(buf: &[u16]) -> String {
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..len])
}

/// Per-monitor DPI aware v2, matching the PowerShell host's startup contract.
pub fn init_dpi_awareness() {
    unsafe {
        let user32 = LoadLibraryW(wide("user32.dll").as_ptr());
        if !user32.is_null() {
            let name = b"SetProcessDpiAwarenessContext\0";
            let proc = GetProcAddress(user32, name.as_ptr());
            if !proc.is_null() {
                let set_context: unsafe extern "system" fn(isize) -> BOOL = std::mem::transmute(proc);
                if set_context(-4) != 0 {
                    return;
                }
            }
        }
        let shcore = LoadLibraryW(wide("shcore.dll").as_ptr());
        if !shcore.is_null() {
            let name = b"SetProcessDpiAwareness\0";
            let proc = GetProcAddress(shcore, name.as_ptr());
            if !proc.is_null() {
                let set_awareness: unsafe extern "system" fn(i32) -> i32 = std::mem::transmute(proc);
                if set_awareness(2) == 0 {
                    return;
                }
            }
        }
        SetProcessDPIAware();
    }
}

fn window_title(hwnd: HWND) -> String {
    let mut buf = [0u16; 512];
    let len = unsafe { GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
    if len <= 0 {
        return String::new();
    }
    from_wide(&buf[..(len as usize).min(buf.len())])
}

fn window_class(hwnd: HWND) -> String {
    let mut buf = [0u16; 256];
    let len = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
    if len <= 0 {
        return String::new();
    }
    from_wide(&buf[..(len as usize).min(buf.len())])
}

fn process_path(pid: u32) -> String {
    if pid == 0 {
        return String::new();
    }
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return String::new();
        }
        let mut buf = vec![0u16; 1024];
        let mut cap = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut cap);
        CloseHandle(h);
        if ok == 0 {
            return String::new();
        }
        from_wide(&buf[..(cap as usize).min(buf.len())])
    }
}

fn exe_name(path: &str) -> String {
    path.rsplit(['\\', '/']).next().unwrap_or("").to_string()
}

fn desktop_name() -> String {
    unsafe {
        let h = OpenInputDesktop(0, 0, DESKTOP_READOBJECTS);
        if h.is_null() {
            return String::new();
        }
        let mut buf = [0u16; 256];
        let mut needed = 0u32;
        let ok = GetUserObjectInformationW(
            h,
            UI_NAME,
            buf.as_mut_ptr() as *mut c_void,
            (buf.len() * size_of::<u16>()) as DWORD,
            &mut needed,
        );
        CloseDesktop(h);
        if ok == 0 {
            return String::new();
        }
        from_wide(&buf)
    }
}

fn window_rect(hwnd: HWND) -> [i32; 4] {
    let mut r = RECT::default();
    if unsafe { GetWindowRect(hwnd, &mut r) } == 0 {
        return [0, 0, 0, 0];
    }
    [r.left, r.top, r.right - r.left, r.bottom - r.top]
}

pub fn cursor_xy() -> (i32, i32) {
    let mut p = POINT::default();
    if unsafe { GetCursorPos(&mut p) } == 0 {
        return (0, 0);
    }
    (p.x, p.y)
}

pub fn foreground_hwnd() -> i64 {
    unsafe { GetForegroundWindow() as isize as i64 }
}

/// Keyboard-focus window of the foreground window's UI thread, matching
/// `[OSK]::FocusedHwnd()`.
pub(crate) fn focused_hwnd() -> i64 {
    let fg = unsafe { GetForegroundWindow() };
    if fg.is_null() {
        return 0;
    }
    let tid = unsafe { GetWindowThreadProcessId(fg, std::ptr::null_mut()) };
    if tid == 0 {
        return 0;
    }
    let mut info = GUITHREADINFO {
        cb_size: size_of::<GUITHREADINFO>() as u32,
        flags: 0,
        hwnd_active: ptr::null_mut(),
        hwnd_focus: ptr::null_mut(),
        hwnd_capture: ptr::null_mut(),
        hwnd_menu_owner: ptr::null_mut(),
        hwnd_move_size: ptr::null_mut(),
        hwnd_caret: ptr::null_mut(),
        rc_caret: RECT::default(),
    };
    if unsafe { GetGUIThreadInfo(tid, &mut info) } != 0 && !info.hwnd_focus.is_null() {
        info.hwnd_focus as isize as i64
    } else {
        0
    }
}

pub(crate) fn window_class_of(hwnd: i64) -> String {
    if hwnd == 0 {
        return String::new();
    }
    window_class(hwnd as HWND)
}

pub(crate) fn window_rect_of(hwnd: i64) -> [i32; 4] {
    if hwnd == 0 {
        return [0, 0, 0, 0];
    }
    window_rect(hwnd as HWND)
}

pub(crate) fn is_cloaked_of(hwnd: i64) -> bool {
    hwnd != 0 && is_cloaked(hwnd as HWND)
}

pub(crate) fn window_exe_name(pid: u32) -> String {
    exe_name(&process_path(pid)).to_ascii_lowercase()
}

pub fn window_pid(hwnd: i64) -> u32 {
    if hwnd == 0 {
        return 0;
    }
    let mut pid = 0u32;
    unsafe {
        GetWindowThreadProcessId(hwnd as HWND, &mut pid);
    }
    pid
}

pub fn point_visible_from_window(hwnd: i64, x: i32, y: i32) -> bool {
    hwnd == 0 || window_at(x, y) == hwnd
}

/// DWM extended frame bounds when available, otherwise the raw window rect.
pub fn frame_rect(hwnd: i64) -> [i32; 4] {
    let h = hwnd as HWND;
    if let Some(f) = dwm_get_window_attribute() {
        let mut r = RECT::default();
        let rc = unsafe {
            f(
                h,
                9,
                &mut r as *mut RECT as *mut c_void,
                size_of::<RECT>() as DWORD,
            )
        };
        if rc == 0 && r.right > r.left && r.bottom > r.top {
            return [r.left, r.top, r.right - r.left, r.bottom - r.top];
        }
    }
    window_rect(h)
}

fn rect_empty(r: [i32; 4]) -> bool {
    r[2] <= 0 || r[3] <= 0
}

fn intersect_rects(a: [i32; 4], b: [i32; 4]) -> [i32; 4] {
    let x0 = a[0].max(b[0]);
    let y0 = a[1].max(b[1]);
    let x1 = (a[0] + a[2]).min(b[0] + b[2]);
    let y1 = (a[1] + a[3]).min(b[1] + b[3]);
    let x1 = if x1 > x0 { x1 } else { x0 };
    let y1 = if y1 > y0 { y1 } else { y0 };
    [x0, y0, x1 - x0, y1 - y0]
}

fn subtract_rect(pieces: &mut Vec<[i32; 4]>, cut: [i32; 4]) {
    if rect_empty(cut) {
        return;
    }
    let mut next = Vec::new();
    for r in pieces.drain(..) {
        let ov = intersect_rects(r, cut);
        if rect_empty(ov) {
            next.push(r);
            continue;
        }
        let top = [r[0], r[1], r[2], ov[1] - r[1]];
        if !rect_empty(top) {
            next.push(top);
        }
        let bottom = [r[0], ov[1] + ov[3], r[2], r[1] + r[3] - (ov[1] + ov[3])];
        if !rect_empty(bottom) {
            next.push(bottom);
        }
        let left = [r[0], ov[1], ov[0] - r[0], ov[3]];
        if !rect_empty(left) {
            next.push(left);
        }
        let right = [ov[0] + ov[2], ov[1], r[0] + r[2] - (ov[0] + ov[2]), ov[3]];
        if !rect_empty(right) {
            next.push(right);
        }
    }
    *pieces = next;
}

struct TopWindow {
    hwnd: i64,
    rect: [i32; 4],
    class: String,
}

struct EnumTopCtx {
    windows: Vec<TopWindow>,
}

unsafe extern "system" fn enum_top_window(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let ctx = &mut *(lparam as *mut EnumTopCtx);
    if IsWindowVisible(hwnd) == 0
        || IsIconic(hwnd) != 0
        || is_cloaked(hwnd)
        || is_click_through(hwnd)
    {
        return 1;
    }
    let r = window_rect(hwnd);
    if r[2] <= 0 || r[3] <= 0 {
        return 1;
    }
    let class = window_class(hwnd);
    if class == "Progman" || class == "WorkerW" {
        return 1;
    }
    ctx.windows.push(TopWindow {
        hwnd: hwnd as isize as i64,
        rect: r,
        class,
    });
    1
}

/// Top-level visible windows other than the foreground window that intersect
/// the capture rect and are not completely covered by higher Z-order windows;
/// capped to the 8 largest, matching the PowerShell host's `WindowsInRect`.
pub fn windows_in_rect(x: i32, y: i32, w: i32, h: i32) -> Vec<i64> {
    let cap = [x, y, w.max(0), h.max(0)];
    let fg = foreground_hwnd();
    let mut ctx = EnumTopCtx { windows: Vec::new() };
    unsafe {
        EnumWindows(enum_top_window, &mut ctx as *mut EnumTopCtx as LPARAM);
    }
    let mut out: Vec<(i64, i64)> = Vec::new();
    for (i, win) in ctx.windows.iter().enumerate() {
        if win.hwnd == fg {
            continue;
        }
        if win.class == "Shell_TrayWnd" || win.class == "Shell_SecondaryTrayWnd" {
            continue;
        }
        let mut pieces = vec![intersect_rects(win.rect, cap)];
        for prev in ctx.windows.iter().take(i) {
            subtract_rect(&mut pieces, intersect_rects(prev.rect, cap));
            if pieces.is_empty() {
                break;
            }
        }
        let area: i64 = pieces
            .iter()
            .map(|r| i64::from(r[2]) * i64::from(r[3]))
            .sum();
        if area >= 64 {
            out.push((area, win.hwnd));
        }
    }
    out.sort_by(|a, b| b.0.cmp(&a.0));
    out.truncate(8);
    out.into_iter().map(|(_, h)| h).collect()
}

pub fn cursor_json() -> Value {
    let (x, y) = cursor_xy();
    json!({ "x": x, "y": y })
}

const HKEY_CLASSES_ROOT: HKEY = 0x8000_0000usize as HKEY;
const HKEY_CURRENT_USER: HKEY = 0x8000_0001usize as HKEY;
const HKEY_LOCAL_MACHINE: HKEY = 0x8000_0002usize as HKEY;
const KEY_QUERY_VALUE: u32 = 0x0001;

fn reg_read_string(root: HKEY, subkey: &str, value_name: Option<&str>) -> Option<String> {
    unsafe {
        let mut key: HKEY = ptr::null_mut();
        if RegOpenKeyExW(root, wide(subkey).as_ptr(), 0, KEY_QUERY_VALUE, &mut key) != 0 {
            return None;
        }
        let name_w = value_name.map(wide);
        let name_ptr = name_w.as_ref().map_or(ptr::null(), |v| v.as_ptr());
        let mut typ = 0u32;
        let mut size = 0u32;
        let mut status = RegQueryValueExW(key, name_ptr, ptr::null_mut(), &mut typ, ptr::null_mut(), &mut size);
        if status != 0 || size == 0 || size > 1024 * 1024 {
            RegCloseKey(key);
            return None;
        }
        let mut buf = vec![0u16; (size as usize).div_ceil(2) + 1];
        let mut got = (buf.len() * 2) as u32;
        status = RegQueryValueExW(
            key,
            name_ptr,
            ptr::null_mut(),
            &mut typ,
            buf.as_mut_ptr() as *mut u8,
            &mut got,
        );
        RegCloseKey(key);
        if status != 0 || (typ != 1 && typ != 2) {
            return None;
        }
        let words = (got as usize / 2).min(buf.len());
        let text = from_wide(&buf[..words]);
        if text.is_empty() { None } else { Some(text) }
    }
}

fn command_exe_name(cmd: &str) -> Option<String> {
    let lower = cmd.to_ascii_lowercase();
    let mut candidate: Option<&str> = None;
    if let Some(q1) = cmd.find('"') {
        if let Some(rel) = cmd[q1 + 1..].find('"') {
            let inside = &cmd[q1 + 1..q1 + 1 + rel];
            let il = inside.to_ascii_lowercase();
            if let Some(pos) = il.find(".exe") {
                candidate = Some(&inside[..pos + 4]);
            }
        }
    }
    if candidate.is_none() {
        for token in cmd.split(|c: char| c.is_whitespace() || c == '"') {
            let tl = token.to_ascii_lowercase();
            if let Some(pos) = tl.find(".exe") {
                candidate = Some(&token[..pos + 4]);
                break;
            }
        }
    }
    let _ = lower;
    candidate.map(|s| exe_name(s))
}

fn lookup_default_browser() -> String {
    let mut prog = String::new();
    for scheme in ["http", "https"] {
        let sub = format!(
            "Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\{}\\UserChoice",
            scheme
        );
        if let Some(p) = reg_read_string(HKEY_CURRENT_USER, &sub, Some("ProgId")) {
            prog = p;
            break;
        }
    }
    if prog.is_empty() {
        return String::new();
    }
    let suffixes = [
        (HKEY_CLASSES_ROOT, format!("{}\\shell\\open\\command", prog)),
        (
            HKEY_LOCAL_MACHINE,
            format!("SOFTWARE\\Classes\\{}\\shell\\open\\command", prog),
        ),
        (
            HKEY_CURRENT_USER,
            format!("Software\\Classes\\{}\\shell\\open\\command", prog),
        ),
    ];
    for (root, sub) in suffixes {
        if let Some(cmd) = reg_read_string(root, &sub, None) {
            if let Some(exe) = command_exe_name(&cmd) {
                if !exe.is_empty() {
                    return exe;
                }
            }
        }
    }
    let pl = prog.to_ascii_lowercase();
    let fallbacks = [
        ("chromehtml", "chrome.exe"),
        ("msedgehtm", "msedge.exe"),
        ("firefoxurl", "firefox.exe"),
        ("bravehtml", "brave.exe"),
        ("vivaldi", "vivaldi.exe"),
        ("opera", "opera.exe"),
        ("chromium", "chromium.exe"),
    ];
    for (needle, exe) in fallbacks {
        if pl.contains(needle) {
            return exe.to_string();
        }
    }
    String::new()
}

struct BrowserCache {
    exe: String,
    at: Option<Instant>,
}

static BROWSER_CACHE: OnceLock<Mutex<BrowserCache>> = OnceLock::new();

/// Cached default browser lookup mirroring the PowerShell host's 5s success /
/// 1s failure TTL.
pub fn default_browser_exe() -> String {
    let cache = BROWSER_CACHE.get_or_init(|| {
        Mutex::new(BrowserCache {
            exe: String::new(),
            at: None,
        })
    });
    if let Ok(guard) = cache.lock() {
        if let Some(at) = guard.at {
            let ttl = if guard.exe.is_empty() { 1000 } else { 5000 };
            if at.elapsed() < Duration::from_millis(ttl) {
                return guard.exe.clone();
            }
        }
    }
    let exe = lookup_default_browser();
    if let Ok(mut guard) = cache.lock() {
        guard.exe = exe.clone();
        guard.at = Some(Instant::now());
    }
    exe
}

pub fn foreground_info_current() -> Value {
    foreground_info(&default_browser_exe())
}

pub fn foreground_info(default_browser: &str) -> Value {
    let hwnd = unsafe { GetForegroundWindow() };
    let mut pid = 0u32;
    let mut title = String::new();
    let mut class = String::new();
    let mut rect = [0, 0, 0, 0];
    let mut dpi = 0u32;
    let mut path = String::new();
    if !hwnd.is_null() {
        title = window_title(hwnd);
        class = window_class(hwnd);
        unsafe {
            GetWindowThreadProcessId(hwnd, &mut pid);
        }
        path = process_path(pid);
        rect = window_rect(hwnd);
        dpi = unsafe { GetDpiForWindow(hwnd) };
    }
    let desk = desktop_name();
    let secure = !desk.is_empty() && !desk.eq_ignore_ascii_case("Default");
    let exe = exe_name(&path);
    json!({
        "hwnd": (hwnd as usize).to_string(),
        "title": title,
        "process": class,
        "exe": exe,
        "exePath": path,
        "pid": pid,
        "rect": rect,
        "dpi": dpi,
        "desktopName": desk,
        "secureDesktop": secure,
        "defaultBrowser": default_browser,
    })
}

pub(crate) fn window_exists_raw(hwnd: i64) -> bool {
    hwnd != 0 && unsafe { IsWindow(hwnd as HWND) != 0 }
}

pub(crate) fn window_visible_raw(hwnd: i64) -> bool {
    hwnd != 0 && unsafe { IsWindowVisible(hwnd as HWND) != 0 }
}

pub(crate) fn window_iconic_raw(hwnd: i64) -> bool {
    hwnd != 0 && unsafe { IsIconic(hwnd as HWND) != 0 }
}

pub(crate) fn window_dpi(hwnd: i64) -> u32 {
    if hwnd == 0 {
        return 0;
    }
    unsafe { GetDpiForWindow(hwnd as HWND) }
}

pub(crate) fn window_title_of(hwnd: i64) -> String {
    if hwnd == 0 {
        String::new()
    } else {
        window_title(hwnd as HWND)
    }
}

pub(crate) fn process_path_of(pid: u32) -> String {
    process_path(pid)
}

pub(crate) fn exe_name_of(path: &str) -> String {
    exe_name(path)
}

type DwmGetWindowAttributeFn = unsafe extern "system" fn(HWND, DWORD, *mut c_void, DWORD) -> i32;

fn dwm_get_window_attribute() -> Option<DwmGetWindowAttributeFn> {
    static FN: OnceLock<Option<DwmGetWindowAttributeFn>> = OnceLock::new();
    *FN.get_or_init(|| unsafe {
        let lib = LoadLibraryW(wide("dwmapi.dll").as_ptr());
        if lib.is_null() {
            return None;
        }
        let proc = GetProcAddress(lib, b"DwmGetWindowAttribute\0".as_ptr());
        if proc.is_null() {
            return None;
        }
        Some(std::mem::transmute(proc))
    })
}

fn is_cloaked(hwnd: HWND) -> bool {
    let mut cloaked: i32 = 0;
    let Some(f) = dwm_get_window_attribute() else {
        return false;
    };
    let rc = unsafe {
        f(
            hwnd,
            DWMWA_CLOAKED,
            &mut cloaked as *mut i32 as *mut c_void,
            size_of::<i32>() as DWORD,
        )
    };
    rc == 0 && cloaked != 0
}

fn is_click_through(hwnd: HWND) -> bool {
    (unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) } & WS_EX_TRANSPARENT) != 0
}

fn is_fallback_transparent(hwnd: HWND) -> bool {
    let ex = unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) };
    if (ex & WS_EX_LAYERED) == 0 {
        return false;
    }
    let mut key: u32 = 0;
    let mut alpha: u8 = 0;
    let mut flags: u32 = 0;
    let ok = unsafe { GetLayeredWindowAttributes(hwnd, &mut key, &mut alpha, &mut flags) };
    if ok == 0 {
        return true;
    }
    if (flags & LWA_COLORKEY) != 0 {
        return true;
    }
    (flags & LWA_ALPHA) != 0 && alpha == 0
}

struct WindowAtSearch {
    x: i32,
    y: i32,
    found: i64,
}

unsafe extern "system" fn window_at_enum(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let search = &mut *(lparam as *mut WindowAtSearch);
    if search.found != 0 {
        return 0;
    }
    if IsWindowVisible(hwnd) == 0
        || IsIconic(hwnd) != 0
        || is_cloaked(hwnd)
        || is_click_through(hwnd)
        || is_fallback_transparent(hwnd)
    {
        return 1;
    }
    let mut r = RECT::default();
    if GetWindowRect(hwnd, &mut r) == 0 {
        return 1;
    }
    if search.x < r.left || search.x >= r.right || search.y < r.top || search.y >= r.bottom {
        return 1;
    }
    let cls = window_class(hwnd);
    search.found = hwnd as isize as i64;
    if cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd" {
        return 0;
    }
    0
}

pub fn window_at(x: i32, y: i32) -> i64 {
    unsafe {
        let hit = WindowFromPoint(POINT { x, y });
        if !hit.is_null() {
            let mut root = GetAncestor(hit, GA_ROOT);
            if root.is_null() {
                root = hit;
            }
            if IsWindowVisible(root) != 0
                && IsIconic(root) == 0
                && !is_cloaked(root)
                && !is_click_through(root)
            {
                return root as isize as i64;
            }
        }
        let mut search = WindowAtSearch { x, y, found: 0 };
        EnumWindows(window_at_enum, &mut search as *mut WindowAtSearch as LPARAM);
        search.found
    }
}

pub fn idle_ms() -> u64 {
    let mut info = LASTINPUTINFO {
        cb_size: size_of::<LASTINPUTINFO>() as u32,
        dw_time: 0,
    };
    let ok = unsafe { GetLastInputInfo(&mut info) };
    if ok == 0 {
        return 0;
    }
    let tick = unsafe { GetTickCount() };
    u64::from(tick.wrapping_sub(info.dw_time))
}

pub fn activity_json() -> Value {
    json!({ "cursor": cursor_json(), "idle": idle_ms() })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub width: i32,
    pub height: i32,
}

impl Rect {
    pub fn json(&self) -> Value {
        json!({
            "left": self.left,
            "top": self.top,
            "width": self.width,
            "height": self.height,
        })
    }
}

#[derive(Clone)]
pub struct Monitor {
    pub index: i32,
    pub name: String,
    pub primary: bool,
    pub bounds: Rect,
    pub work_area: Rect,
}

impl Monitor {
    pub fn json(&self) -> Value {
        json!({
            "index": self.index,
            "name": self.name,
            "primary": self.primary,
            "bounds": self.bounds.json(),
            "workArea": self.work_area.json(),
        })
    }
}

pub struct MonitorSelection {
    pub rect: Rect,
    pub index: i32,
    pub name: String,
    pub primary: bool,
    pub mode: &'static str,
    pub monitors: Vec<Monitor>,
}

impl MonitorSelection {
    pub fn monitor_json(&self) -> Value {
        json!({
            "index": self.index,
            "name": self.name,
            "primary": self.primary,
            "mode": self.mode,
            "left": self.rect.left,
            "top": self.rect.top,
            "width": self.rect.width,
            "height": self.rect.height,
        })
    }

    pub fn monitors_json(&self) -> Vec<Value> {
        self.monitors.iter().map(Monitor::json).collect()
    }
}

unsafe extern "system" fn monitor_enum(hmon: HMONITOR, _hdc: HDC, _rect: *mut RECT, lparam: LPARAM) -> BOOL {
    let out = &mut *(lparam as *mut Vec<Monitor>);
    let mut info: MONITORINFOEXW = std::mem::zeroed();
    info.cb_size = size_of::<MONITORINFOEXW>() as u32;
    if GetMonitorInfoW(hmon, &mut info) != 0 {
        out.push(Monitor {
            index: (out.len() + 1) as i32,
            name: from_wide(&info.sz_device),
            primary: (info.dw_flags & MONITORINFOF_PRIMARY) != 0,
            bounds: Rect {
                left: info.rc_monitor.left,
                top: info.rc_monitor.top,
                width: info.rc_monitor.right - info.rc_monitor.left,
                height: info.rc_monitor.bottom - info.rc_monitor.top,
            },
            work_area: Rect {
                left: info.rc_work.left,
                top: info.rc_work.top,
                width: info.rc_work.right - info.rc_work.left,
                height: info.rc_work.bottom - info.rc_work.top,
            },
        });
    }
    1
}

pub fn monitors() -> Vec<Monitor> {
    let mut out: Vec<Monitor> = Vec::new();
    unsafe {
        EnumDisplayMonitors(
            ptr::null_mut(),
            ptr::null(),
            monitor_enum,
            &mut out as *mut Vec<Monitor> as LPARAM,
        );
    }
    out
}

pub fn virtual_screen_rect() -> Rect {
    unsafe {
        Rect {
            left: GetSystemMetrics(76),
            top: GetSystemMetrics(77),
            width: GetSystemMetrics(78),
            height: GetSystemMetrics(79),
        }
    }
}

pub fn primary_rect() -> Rect {
    let mons = monitors();
    if let Some(primary) = mons.iter().find(|m| m.primary) {
        return primary.bounds;
    }
    Rect {
        left: 0,
        top: 0,
        width: unsafe { GetSystemMetrics(0) },
        height: unsafe { GetSystemMetrics(1) },
    }
}

fn auto_monitor(mons: &[Monitor], fg: &Value) -> Option<usize> {
    let rect = fg.get("rect").and_then(Value::as_array)?;
    if rect.len() < 4 {
        return None;
    }
    let fx = rect[0].as_i64()? as i32;
    let fy = rect[1].as_i64()? as i32;
    let fw = rect[2].as_i64()? as i32;
    let fh = rect[3].as_i64()? as i32;
    let cx = fx + (fw as f64 / 2.0).round() as i32;
    let cy = fy + (fh as f64 / 2.0).round() as i32;
    let mut best: Option<(usize, f64)> = None;
    for (i, m) in mons.iter().enumerate() {
        let b = &m.bounds;
        let ix0 = fx.max(b.left);
        let iy0 = fy.max(b.top);
        let ix1 = (fx + fw).min(b.left + b.width);
        let iy1 = (fy + fh).min(b.top + b.height);
        let mut score = 0.0;
        if ix1 > ix0 && iy1 > iy0 {
            score = f64::from(ix1 - ix0) * f64::from(iy1 - iy0);
        }
        if cx >= b.left && cx < b.left + b.width && cy >= b.top && cy < b.top + b.height {
            score += 1e15;
        }
        if best.map_or(true, |(_, s)| score > s) {
            best = Some((i, score));
        }
    }
    best.map(|(i, _)| i)
}

/// Resolves the same monitor keywords/indices as the PowerShell host's
/// Resolve-MonitorSpec. Null/empty/"auto"/"fg" pick the monitor containing the
/// foreground window's center, matching the real host behavior.
pub fn resolve_monitor(raw: Option<&str>, fg: &Value) -> Result<MonitorSelection, String> {
    let mons = monitors();
    let raw = raw.unwrap_or("").trim();
    let lower = raw.to_ascii_lowercase();
    let is_auto = lower.is_empty() || lower == "auto" || lower == "foreground" || lower == "fg";
    if !is_auto {
        if lower == "all" || lower == "virtual" || lower == "desktop" {
            return Ok(MonitorSelection {
                rect: virtual_screen_rect(),
                index: 0,
                name: "virtual".to_string(),
                primary: false,
                mode: "all",
                monitors: mons,
            });
        }
        let picked: Option<usize> = if lower == "primary" || lower == "main" {
            mons.iter().position(|m| m.primary)
        } else if let Ok(n) = lower.parse::<i32>() {
            mons.iter().position(|m| m.index == n)
        } else {
            let mut found = mons
                .iter()
                .position(|m| m.name.to_ascii_lowercase() == lower);
            if found.is_none() {
                if let Some(rest) = lower.strip_prefix("display") {
                    if let Ok(dn) = rest.parse::<i32>() {
                        let suffix = format!("\\display{dn}");
                        found = mons
                            .iter()
                            .position(|m| m.name.to_ascii_lowercase().ends_with(&suffix));
                        if found.is_none() {
                            found = mons.iter().position(|m| m.index == dn);
                        }
                    }
                }
            }
            found
        };
        if picked.is_none() {
            let word = if mons.len() == 1 { "monitor" } else { "monitors" };
            return Err(format!(
                "Invalid monitor '{}': this PC has {} {}; use 1-{}, 'primary', 'all' or 'auto'.",
                raw,
                mons.len(),
                word,
                mons.len()
            ));
        }
        let p = &mons[picked.unwrap()];
        return Ok(MonitorSelection {
            rect: p.bounds,
            index: p.index,
            name: p.name.clone(),
            primary: p.primary,
            mode: "monitor",
            monitors: mons,
        });
    }
    let picked = auto_monitor(&mons, fg)
        .or_else(|| mons.iter().position(|m| m.primary))
        .or_else(|| if mons.is_empty() { None } else { Some(0) });
    if let Some(i) = picked {
        let p = &mons[i];
        return Ok(MonitorSelection {
            rect: p.bounds,
            index: p.index,
            name: p.name.clone(),
            primary: p.primary,
            mode: "monitor",
            monitors: mons,
        });
    }
    let fallback = Rect {
        left: 0,
        top: 0,
        width: unsafe { GetSystemMetrics(0) },
        height: unsafe { GetSystemMetrics(1) },
    };
    Ok(MonitorSelection {
        rect: fallback,
        index: 1,
        name: String::new(),
        primary: true,
        mode: "monitor",
        monitors: mons,
    })
}

pub fn clamp_to_virtual(x: i32, y: i32, w: i32, h: i32) -> Rect {
    let v = virtual_screen_rect();
    let x1 = v.left.max(x);
    let y1 = v.top.max(y);
    let mut x2 = (v.left + v.width).min(x + w.max(1));
    let mut y2 = (v.top + v.height).min(y + h.max(1));
    if x2 <= x1 {
        x2 = (v.left + v.width).min(x1 + 1);
    }
    if y2 <= y1 {
        y2 = (v.top + v.height).min(y1 + 1);
    }
    Rect {
        left: x1,
        top: y1,
        width: (x2 - x1).max(1),
        height: (y2 - y1).max(1),
    }
}

pub fn info_json() -> Value {
    let mons = monitors();
    let primary = mons
        .iter()
        .find(|m| m.primary)
        .map(|m| m.bounds)
        .unwrap_or_else(primary_rect);
    let virtual_screen = virtual_screen_rect();
    let monitor_json: Vec<Value> = mons.iter().map(Monitor::json).collect();
    json!({
        "screen": primary.json(),
        "primary": primary.json(),
        "virtualScreen": virtual_screen.json(),
        "monitors": monitor_json,
        "cursor": cursor_json(),
        "foreground": foreground_info_current(),
    })
}

/// Returns a numeric handle for `windowat` responses, matching the PowerShell
/// host's `{ hwnd: "<decimal>", x, y }` shape.
pub fn window_at_json(x: i32, y: i32) -> Value {
    json!({
        "hwnd": window_at(x, y).to_string(),
        "x": x,
        "y": y,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn info_returns_primary_and_monitor_arrays() {
        let info = info_json();
        assert!(info["screen"]["width"].as_i64().unwrap_or(0) > 0);
        assert!(info["monitors"].is_array());
        assert!(info["cursor"]["x"].is_i64());
    }
}