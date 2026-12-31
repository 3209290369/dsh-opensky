//! Native window actions: find / inspect, list visible top-level windows and
//! control them (activate, minimize, maximize, restore, move, close).

use crate::win;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::ffi::c_void;
use std::ptr;
use std::thread;
use std::time::Duration;

type BOOL = i32;
type DWORD = u32;
type LPARAM = isize;
type HWND = *mut c_void;

const SW_MINIMIZE: i32 = 6;
const SW_MAXIMIZE: i32 = 3;
const SW_RESTORE: i32 = 9;
const SWP_NOZORDER: u32 = 0x0004;
const SWP_NOACTIVATE: u32 = 0x0010;
const WM_CLOSE: u32 = 0x0010;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct RECT {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

type EnumWindowsProc = unsafe extern "system" fn(HWND, LPARAM) -> BOOL;

#[link(name = "user32")]
extern "system" {
    fn EnumWindows(lp_enum_func: EnumWindowsProc, l_param: LPARAM) -> BOOL;
    fn GetWindowTextW(h_wnd: HWND, lp_string: *mut u16, n_max_count: i32) -> i32;
    fn GetWindowThreadProcessId(h_wnd: HWND, lpdw_process_id: *mut DWORD) -> DWORD;
    fn GetWindowRect(h_wnd: HWND, lp_rect: *mut RECT) -> BOOL;
    fn ShowWindow(h_wnd: HWND, n_cmd: i32) -> BOOL;
    fn SetWindowPos(h_wnd: HWND, h_wnd_insert_after: HWND, x: i32, y: i32, cx: i32, cy: i32, u_flags: u32) -> BOOL;
    fn PostMessageW(h_wnd: HWND, msg: u32, w_param: usize, l_param: isize) -> BOOL;
}

fn from_wide(buf: &[u16]) -> String {
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..len])
}

struct FindCtx {
    pid: i32,
    title_sub: String,
    fg: i64,
    best: i64,
    best_score: i64,
}

unsafe extern "system" fn enum_find(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let ctx = &mut *(lparam as *mut FindCtx);
    if win::window_visible_raw(hwnd as i64) == false {
        return 1;
    }
    let mut buf = [0u16; 512];
    let len = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
    if len <= 0 {
        return 1;
    }
    let title = from_wide(&buf[..(len as usize).min(buf.len())]);
    if title.is_empty() {
        return 1;
    }
    let mut wpid = 0u32;
    GetWindowThreadProcessId(hwnd, &mut wpid);
    if ctx.pid > 0 && wpid as i32 != ctx.pid {
        return 1;
    }
    if !ctx.title_sub.is_empty() {
        let hay = title.to_lowercase();
        let needle = ctx.title_sub.to_lowercase();
        if !hay.contains(&needle) {
            return 1;
        }
    }
    let mut rect = RECT::default();
    let mut area = 0i64;
    if GetWindowRect(hwnd, &mut rect) != 0 {
        let w = (rect.right - rect.left).max(0) as i64;
        let h = (rect.bottom - rect.top).max(0) as i64;
        area = w * h;
    }
    let mut score = area;
    let hval = hwnd as i64;
    if hval == ctx.fg {
        score += 1i64 << 40;
    }
    if win::window_iconic_raw(hval) {
        score -= 1i64 << 30;
    }
    if score > ctx.best_score {
        ctx.best_score = score;
        ctx.best = hval;
    }
    1
}

pub fn find_window(pid: i32, title_sub: &str) -> i64 {
    let mut ctx = FindCtx {
        pid,
        title_sub: title_sub.to_string(),
        fg: win::foreground_hwnd(),
        best: 0,
        best_score: -1,
    };
    unsafe {
        EnumWindows(enum_find, &mut ctx as *mut FindCtx as LPARAM);
    }
    ctx.best
}

fn empty_info(hwnd: &str, reason: &str) -> Value {
    json!({
        "exists": false,
        "visible": false,
        "iconic": false,
        "foreground": false,
        "hwnd": hwnd,
        "title": "",
        "pid": 0,
        "process": "",
        "exe": "",
        "exePath": "",
        "rect": [0, 0, 0, 0],
        "dpi": 0,
        "reason": reason,
    })
}

pub fn window_info_json(hwnd: i64) -> Value {
    if hwnd == 0 || !win::window_exists_raw(hwnd) {
        return empty_info(&hwnd.to_string(), "not-found");
    }
    let pid = win::window_pid(hwnd);
    let exe_path = win::process_path_of(pid);
    let exe = win::exe_name_of(&exe_path);
    let rect = win::window_rect_of(hwnd);
    let visible = win::window_visible_raw(hwnd);
    let iconic = win::window_iconic_raw(hwnd);
    let foreground = win::foreground_hwnd() == hwnd;
    json!({
        "exists": true,
        "visible": visible,
        "iconic": iconic,
        "foreground": foreground,
        "hwnd": hwnd.to_string(),
        "title": win::window_title_of(hwnd),
        "pid": pid,
        "process": win::window_class_of(hwnd),
        "exe": exe,
        "exePath": exe_path,
        "rect": rect,
        "dpi": win::window_dpi(hwnd),
    })
}

fn mismatch_info(base: &Value, reason: &str) -> Value {
    json!({
        "exists": false,
        "visible": false,
        "iconic": base["iconic"].as_bool().unwrap_or(false),
        "foreground": false,
        "hwnd": base["hwnd"].clone(),
        "title": base["title"].clone(),
        "pid": base["pid"].clone(),
        "process": base["process"].clone(),
        "exe": base["exe"].clone(),
        "exePath": base["exePath"].clone(),
        "rect": base["rect"].clone(),
        "dpi": base["dpi"].clone(),
        "reason": reason,
    })
}

fn scalar_text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        _ => v.to_string(),
    }
}

pub fn window_action(req: &Value) -> Result<Value, String> {
    let mut hw: i64 = 0;
    let mut hw_specified = false;
    let raw_hw = if let Some(v) = req.get("hwnd").filter(|v| !v.is_null()) {
        let raw = scalar_text(v);
        if !raw.trim().is_empty() {
            hw_specified = true;
            let trimmed = raw.trim();
            if let Ok(n) = trimmed.parse::<i64>() {
                if n > 0 {
                    hw = n;
                }
            }
        }
        raw
    } else {
        String::new()
    };
    let want_pid = req
        .get("pid")
        .filter(|v| !v.is_null())
        .and_then(|v| match v {
            Value::Number(n) => n.as_i64().map(|x| x as i32),
            Value::String(s) => s.trim().parse::<i32>().ok(),
            Value::Bool(b) => Some(if *b { 1 } else { 0 }),
            _ => None,
        })
        .unwrap_or(0);
    let want_title = req
        .get("title")
        .filter(|v| !v.is_null())
        .map(|v| scalar_text(v).trim().to_string())
        .unwrap_or_default();
    if !hw_specified && want_pid <= 0 && want_title.is_empty() {
        return Ok(empty_info("0", "empty-target"));
    }
    if hw_specified && hw <= 0 {
        return Ok(empty_info(&raw_hw, "invalid-hwnd"));
    }
    if hw == 0 {
        hw = find_window(want_pid, &want_title);
    }
    if hw == 0 {
        return Ok(empty_info("0", "not-found"));
    }
    let info = window_info_json(hw);
    if !info["exists"].as_bool().unwrap_or(false) {
        return Ok(info);
    }
    if want_pid > 0 && info["pid"].as_i64().unwrap_or(0) as i32 != want_pid {
        return Ok(mismatch_info(&info, "pid-mismatch"));
    }
    if !want_title.is_empty() {
        let title = info["title"].as_str().unwrap_or("");
        if !title.to_lowercase().contains(&want_title.to_lowercase()) {
            return Ok(mismatch_info(&info, "title-mismatch"));
        }
    }
    Ok(info)
}

struct WindowEntry {
    hwnd: i64,
    title: String,
    pid: u32,
    process: String,
    exe: String,
    rect: [i32; 4],
    iconic: bool,
    foreground: bool,
    dpi: u32,
    order: usize,
}

struct ListCtx {
    fg: i64,
    own_pid: u32,
    exe_cache: HashMap<u32, String>,
    entries: Vec<WindowEntry>,
    order: usize,
}

unsafe extern "system" fn enum_list(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let ctx = &mut *(lparam as *mut ListCtx);
    let hval = hwnd as isize as i64;
    if !win::window_visible_raw(hval) || win::is_cloaked_of(hval) {
        return 1;
    }
    let title = win::window_title_of(hval);
    if title.trim().is_empty() {
        return 1;
    }
    let pid = win::window_pid(hval);
    if pid == 0 || pid == ctx.own_pid {
        return 1;
    }
    let exe = ctx
        .exe_cache
        .entry(pid)
        .or_insert_with(|| win::exe_name_of(&win::process_path_of(pid)))
        .clone();
    if exe.eq_ignore_ascii_case("openskyd.exe") {
        return 1;
    }
    let process = win::window_class_of(hval);
    if matches!(
        process.to_ascii_lowercase().as_str(),
        "progman" | "workerw" | "shell_traywnd" | "shell_secondarytraywnd"
    ) {
        return 1;
    }
    let rect = win::window_rect_of(hval);
    if rect[2] <= 0 || rect[3] <= 0 {
        return 1;
    }
    ctx.order += 1;
    ctx.entries.push(WindowEntry {
        hwnd: hval,
        title,
        pid,
        process,
        exe,
        rect,
        iconic: win::window_iconic_raw(hval),
        foreground: hval == ctx.fg,
        dpi: win::window_dpi(hval),
        order: ctx.order,
    });
    1
}

pub fn list_windows_action(req: &Value) -> Result<Value, String> {
    let filter = req
        .get("text")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_default();
    let limit = req
        .get("limit")
        .and_then(Value::as_i64)
        .filter(|v| *v > 0)
        .unwrap_or(40)
        .clamp(1, 80) as usize;
    let fg = win::foreground_hwnd();
    let mut ctx = ListCtx {
        fg,
        own_pid: std::process::id(),
        exe_cache: HashMap::new(),
        entries: Vec::new(),
        order: 0,
    };
    unsafe {
        EnumWindows(enum_list, &mut ctx as *mut ListCtx as LPARAM);
    }
    let mut entries: Vec<WindowEntry> = ctx
        .entries
        .into_iter()
        .filter(|e| {
            if filter.is_empty() {
                return true;
            }
            e.title.to_lowercase().contains(&filter)
                || e.exe.to_lowercase().contains(&filter)
                || e.process.to_lowercase().contains(&filter)
        })
        .collect();
    entries.sort_by_key(|e| (!e.foreground, e.iconic, e.order));
    let count = entries.len();
    let truncated = count > limit;
    let windows: Vec<Value> = entries
        .into_iter()
        .take(limit)
        .map(|e| {
            json!({
                "hwnd": e.hwnd.to_string(),
                "title": e.title,
                "pid": e.pid,
                "process": e.process,
                "exe": e.exe,
                "rect": e.rect,
                "iconic": e.iconic,
                "minimized": e.iconic,
                "foreground": e.foreground,
                "dpi": e.dpi,
            })
        })
        .collect();
    Ok(json!({
        "foreground": fg.to_string(),
        "count": count,
        "shown": windows.len(),
        "truncated": truncated,
        "windows": windows,
    }))
}

fn parse_rect_req(req: &Value) -> Result<[i32; 4], String> {
    let raw = req
        .get("rect")
        .ok_or_else(|| "window_ctl: move requires rect [x,y,w,h] in screen pixels".to_string())?;
    let nums: Vec<f64> = match raw {
        Value::Array(a) if a.len() == 4 => a
            .iter()
            .map(|v| v.as_f64().ok_or_else(|| "window_ctl: rect values must be numbers".to_string()))
            .collect::<Result<_, _>>()?,
        Value::Object(o) => ["x", "y", "w", "h"]
            .iter()
            .map(|k| {
                o.get(*k)
                    .and_then(Value::as_f64)
                    .ok_or_else(|| "window_ctl: rect requires x, y, w and h numbers".to_string())
            })
            .collect::<Result<_, _>>()?,
        _ => return Err("window_ctl: rect must be [x,y,w,h] or {x,y,w,h}".to_string()),
    };
    if nums.iter().any(|n| !n.is_finite() || n.fract() != 0.0) {
        return Err("window_ctl: rect values must be finite integers".to_string());
    }
    let x = nums[0] as i32;
    let y = nums[1] as i32;
    let w = nums[2] as i32;
    let h = nums[3] as i32;
    if !(-30000..=30000).contains(&x) || !(-30000..=30000).contains(&y) {
        return Err("window_ctl: rect x/y out of range".to_string());
    }
    if !(1..=10000).contains(&w) || !(1..=10000).contains(&h) {
        return Err("window_ctl: rect width/height must be 1–10000".to_string());
    }
    Ok([x, y, w, h])
}

fn ctl_result(hwnd: i64, op: &str, ok: bool, reason: Option<&str>) -> Value {
    let mut out = window_info_json(hwnd);
    out["op"] = json!(op);
    out["ok"] = json!(ok);
    if let Some(r) = reason {
        out["reason"] = json!(r);
    }
    out
}

pub fn window_ctl_action(req: &Value) -> Result<Value, String> {
    let op = req
        .get("op")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "window_ctl: missing op".to_string())?;
    const OPS: &[&str] = &["activate", "minimize", "maximize", "restore", "move", "close"];
    if !OPS.contains(&op.as_str()) {
        return Err(format!(
            "window_ctl: unsupported op \"{op}\" (use activate, minimize, maximize, restore, move or close)"
        ));
    }
    let move_rect = if op == "move" {
        Some(parse_rect_req(req)?)
    } else {
        None
    };
    let hwnd = req
        .get("hwnd")
        .filter(|v| !v.is_null())
        .map(scalar_text)
        .and_then(|s| s.trim().parse::<i64>().ok())
        .filter(|n| *n > 0)
        .ok_or_else(|| "window_ctl: hwnd must be a positive decimal window handle".to_string())?;
    if !win::window_exists_raw(hwnd) {
        return Err(format!("window_ctl: window {hwnd} does not exist"));
    }
    if !win::window_visible_raw(hwnd) {
        return Err(format!("window_ctl: window {hwnd} is not visible"));
    }
    match op.as_str() {
        "activate" => {
            let mut ok = false;
            for attempt in 0..6 {
                if crate::input::force_foreground(hwnd as isize, true) {
                    ok = true;
                    break;
                }
                if attempt < 5 {
                    thread::sleep(Duration::from_millis(40));
                }
            }
            let reason = if ok { None } else { Some("not-foreground") };
            Ok(ctl_result(hwnd, &op, ok, reason))
        }
        "minimize" => {
            unsafe {
                ShowWindow(hwnd as HWND, SW_MINIMIZE);
            }
            thread::sleep(Duration::from_millis(25));
            let ok = win::window_iconic_raw(hwnd);
            Ok(ctl_result(hwnd, &op, ok, if ok { None } else { Some("not-minimized") }))
        }
        "maximize" => {
            unsafe {
                ShowWindow(hwnd as HWND, SW_MAXIMIZE);
            }
            thread::sleep(Duration::from_millis(25));
            let ok = !win::window_iconic_raw(hwnd);
            Ok(ctl_result(hwnd, &op, ok, if ok { None } else { Some("not-maximized") }))
        }
        "restore" => {
            unsafe {
                ShowWindow(hwnd as HWND, SW_RESTORE);
            }
            thread::sleep(Duration::from_millis(25));
            let ok = !win::window_iconic_raw(hwnd);
            Ok(ctl_result(hwnd, &op, ok, if ok { None } else { Some("not-restored") }))
        }
        "move" => {
            let r = move_rect.unwrap_or([0, 0, 0, 0]);
            let placed = unsafe {
                SetWindowPos(
                    hwnd as HWND,
                    ptr::null_mut(),
                    r[0],
                    r[1],
                    r[2],
                    r[3],
                    SWP_NOZORDER | SWP_NOACTIVATE,
                )
            } != 0;
            thread::sleep(Duration::from_millis(25));
            let actual = win::window_rect_of(hwnd);
            let close = (0..4).all(|i| (actual[i] - r[i]).abs() <= 2);
            let ok = placed && close;
            let reason = if ok {
                None
            } else if placed {
                Some("rect-adjusted")
            } else {
                Some("move-failed")
            };
            Ok(ctl_result(hwnd, &op, ok, reason))
        }
        "close" => {
            let ok = unsafe { PostMessageW(hwnd as HWND, WM_CLOSE, 0, 0) } != 0;
            let reason = if ok { None } else { Some("close-failed") };
            Ok(ctl_result(hwnd, &op, ok, reason))
        }
        _ => unreachable!(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_windows_returns_filterable_entries() {
        let all = list_windows_action(&json!({ "limit": 5 })).unwrap();
        assert!(all["windows"].is_array());
        assert!(all["windows"].as_array().unwrap().len() <= 5);
        assert!(all["foreground"].is_string());
        let none = list_windows_action(&json!({ "text": "__no_such_window_xyz__" })).unwrap();
        assert_eq!(none["count"], 0);
        assert_eq!(none["windows"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn window_ctl_rejects_bad_requests_before_touching_windows() {
        let no_op = window_ctl_action(&json!({ "hwnd": "999999999" })).unwrap_err();
        assert!(no_op.contains("missing op"));
        let bad_op = window_ctl_action(&json!({ "hwnd": "999999999", "op": "explode" })).unwrap_err();
        assert!(bad_op.contains("unsupported op"));
        let no_rect = window_ctl_action(&json!({ "hwnd": "999999999", "op": "move" })).unwrap_err();
        assert!(no_rect.contains("requires rect"));
        let bad_rect = window_ctl_action(&json!({ "hwnd": "999999999", "op": "move", "rect": [1, 2, 0, 4] })).unwrap_err();
        assert!(bad_rect.contains("1–10000"));
        let no_hwnd = window_ctl_action(&json!({ "op": "minimize" })).unwrap_err();
        assert!(no_hwnd.contains("hwnd must be"));
        let missing = window_ctl_action(&json!({ "hwnd": "999999999", "op": "minimize" })).unwrap_err();
        assert!(missing.contains("does not exist"));
    }

    #[test]
    fn empty_and_invalid_targets_match_host_shape() {
        let empty = window_action(&json!({})).unwrap();
        assert_eq!(empty["exists"], false);
        assert_eq!(empty["reason"], "empty-target");
        assert_eq!(empty["hwnd"], "0");
        let invalid = window_action(&json!({ "hwnd": "abc" })).unwrap();
        assert_eq!(invalid["reason"], "invalid-hwnd");
        assert_eq!(invalid["hwnd"], "abc");
        let missing = window_action(&json!({ "hwnd": "999999999" })).unwrap();
        assert_eq!(missing["reason"], "not-found");
        assert_eq!(missing["hwnd"], "999999999");
        let no_match = window_action(&json!({ "title": "__no_such_window_title__" })).unwrap();
        assert_eq!(no_match["reason"], "not-found");
        assert_eq!(no_match["hwnd"], "0");
    }
}