//! Bounded desktop state, focused-field, app-window/focus and in-memory
//! before/after mark-diff actions. These mirror the PowerShell host's
//! `state`, `focus`, `appwindows`, `focusapp`, `mark`, `diffmark` and
//! `diffmark2` handlers so the native sidecar can drive the live loop.

use crate::capture::capture_rect;
use crate::win::{
    clamp_to_virtual, foreground_hwnd, foreground_info_current, is_cloaked_of, primary_rect,
    resolve_monitor, window_class_of, window_exe_name, window_pid, window_rect_of, Rect,
};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use windows::core::VARIANT;
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::System::Ole::{
    SafeArrayDestroy, SafeArrayGetElement, SafeArrayGetLBound, SafeArrayGetUBound,
};
use windows::Win32::UI::Accessibility::{
    IUIAutomationCacheRequest, IUIAutomationElement, TreeScope_Descendants, TreeScope_Element,
    UIA_AutomationIdPropertyId, UIA_BoundingRectanglePropertyId, UIA_ClassNamePropertyId,
    UIA_ControlTypePropertyId, UIA_HasKeyboardFocusPropertyId, UIA_IsKeyboardFocusablePropertyId,
    UIA_IsPasswordPropertyId, UIA_NamePropertyId, UIA_NativeWindowHandlePropertyId,
};

type BOOL = i32;
type LPARAM = isize;
type HwndRaw = *mut c_void;

type EnumProc = unsafe extern "system" fn(HwndRaw, LPARAM) -> BOOL;

#[link(name = "user32")]
extern "system" {
    fn GetWindowThreadProcessId(h_wnd: HwndRaw, lpdw_process_id: *mut u32) -> u32;
    fn IsWindowVisible(h_wnd: HwndRaw) -> BOOL;
    fn EnumWindows(lp_enum_func: EnumProc, l_param: LPARAM) -> BOOL;
    fn EnumChildWindows(hwnd_parent: HwndRaw, lp_enum_func: EnumProc, l_param: LPARAM) -> BOOL;
}

fn request_i64(req: &Value, key: &str) -> i64 {
    match req.get(key) {
        Some(Value::String(s)) => s.trim().parse::<i64>().unwrap_or(0),
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0),
        _ => 0,
    }
}

fn request_bool(req: &Value, key: &str, default: bool) -> bool {
    req.get(key).and_then(Value::as_bool).unwrap_or(default)
}

fn request_rect(req: &Value, key: &str) -> Option<[i32; 4]> {
    let arr = req.get(key)?.as_array()?;
    if arr.len() < 4 {
        return None;
    }
    let v = |i: usize| -> i32 {
        arr.get(i)
            .and_then(|x| x.as_i64())
            .map(|n| n.clamp(i32::MIN as i64, i32::MAX as i64) as i32)
            .unwrap_or(0)
    };
    Some([v(0), v(1), v(2), v(3)])
}

// ---------------------------------------------------------------------------
// In-memory screen mark + diff
// ---------------------------------------------------------------------------

struct MarkFrame {
    rect: Rect,
    width: usize,
    height: usize,
    rgb: Arc<Vec<u8>>,
}

struct PendingMark {
    rect: Rect,
    rx: Receiver<Result<crate::capture::CaptureFrame, String>>,
    started: Instant,
}

#[derive(Default)]
struct MarkStore {
    frame: Option<Arc<MarkFrame>>,
    // Pre-action batch mark; settle baselines may overwrite `frame` in place.
    before: Option<Arc<MarkFrame>>,
    pending: Option<PendingMark>,
}

fn mark_store() -> &'static Mutex<MarkStore> {
    static STORE: OnceLock<Mutex<MarkStore>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(MarkStore::default()))
}

fn clamped_rect(x: i32, y: i32, w: i32, h: i32) -> Rect {
    clamp_to_virtual(x, y, w.max(1), h.max(1))
}

fn mark_from_frame(rect: Rect, frame: crate::capture::CaptureFrame) -> MarkFrame {
    MarkFrame {
        rect,
        width: frame.width,
        height: frame.height,
        rgb: frame.rgb,
    }
}

fn mark_info(rect: Rect) -> Value {
    json!({
        "left": rect.left,
        "top": rect.top,
        "width": rect.width,
        "height": rect.height,
    })
}

fn mark_start(rect: Rect) {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(capture_rect(rect));
    });
    if let Ok(mut store) = mark_store().lock() {
        store.pending = Some(PendingMark {
            rect,
            rx,
            started: Instant::now(),
        });
    }
}

fn mark_finish() -> Option<Value> {
    let pending = {
        let mut store = mark_store().lock().ok()?;
        store.pending.take()?
    };
    let elapsed = pending.started.elapsed();
    let left = Duration::from_millis(8000).saturating_sub(elapsed);
    let result = pending.rx.recv_timeout(left).ok()?.ok()?;
    if result.width != pending.rect.width as usize || result.height != pending.rect.height as usize {
        // A clamped rectangle always matches the captured size; keep the
        // check to avoid publishing a corrupt mark on a capture race.
        if result.width == 0 || result.height == 0 {
            return None;
        }
    }
    let info = mark_info(pending.rect);
    if let Ok(mut store) = mark_store().lock() {
        replace_mark_frame(&mut store, Some(Arc::new(mark_from_frame(pending.rect, result))));
    }
    Some(info)
}

fn mark_screen(rect: Rect) -> Option<Value> {
    let frame = capture_rect(rect).ok()?;
    let info = mark_info(rect);
    if let Ok(mut store) = mark_store().lock() {
        replace_mark_frame(&mut store, Some(Arc::new(mark_from_frame(rect, frame))));
    }
    Some(info)
}

fn save_before_mark(store: &mut MarkStore) {
    store.before = store.frame.clone();
}

fn remember_before_mark() {
    if let Ok(mut store) = mark_store().lock() {
        save_before_mark(&mut store);
    }
}

fn diff_source(store: &MarkStore, both: bool) -> Option<&MarkFrame> {
    if both {
        store
            .before
            .as_ref()
            .or(store.frame.as_ref())
            .map(|frame| frame.as_ref())
    } else {
        store.frame.as_ref().map(|frame| frame.as_ref())
    }
}

fn monitor_mark_rect(req: &Value, fg: &Value) -> Rect {
    let raw = match req.get("monitor") {
        Some(Value::String(s)) if !s.trim().is_empty() => Some(s.trim().to_string()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    };
    if let Ok(mon) = resolve_monitor(raw.as_deref(), fg) {
        return clamped_rect(mon.rect.left, mon.rect.top, mon.rect.width, mon.rect.height);
    }
    let p = primary_rect();
    clamped_rect(p.left, p.top, p.width, p.height)
}

pub(crate) fn publish_mark(rect: Rect, frame: crate::capture::CaptureFrame) -> Value {
    let info = mark_info(rect);
    if let Ok(mut store) = mark_store().lock() {
        replace_mark_frame(&mut store, Some(Arc::new(mark_from_frame(rect, frame))));
    }
    info
}

fn replace_mark_frame(store: &mut MarkStore, next: Option<Arc<MarkFrame>>) {
    let old = std::mem::replace(&mut store.frame, next);
    if let Some(old) = old {
        if let Ok(frame) = Arc::try_unwrap(old) {
            let MarkFrame { rgb, .. } = frame;
            crate::dxgi::recycle_full_frame(rgb);
        }
    }
}

pub fn mark_action(req: &Value) -> Result<Value, String> {
    let fg = foreground_info_current();
    let rect = if let Some(r) = request_rect(req, "rect") {
        clamped_rect(r[0], r[1], r[2], r[3])
    } else {
        monitor_mark_rect(req, &fg)
    };
    let out = mark_screen(rect).ok_or_else(|| "mark capture failed".to_string())?;
    if request_bool(req, "before", false) {
        remember_before_mark();
    }
    Ok(out)
}

#[cfg(any(test, not(target_arch = "x86_64")))]
fn diff_pixels_scalar(
    cap: &crate::capture::CaptureFrame,
    mark: &MarkFrame,
    x0: usize,
    y0: usize,
    rw: usize,
    rh: usize,
) -> u64 {
    let mut changed: u64 = 0;
    for y in y0..(y0 + rh) {
        let row = y * mark.width;
        for x in x0..(x0 + rw) {
            let idx = (row + x) * 3;
            let d0 = (i32::from(cap.rgb[idx]) - i32::from(mark.rgb[idx])).abs();
            if d0 > 12 {
                changed += 1;
                continue;
            }
            let d1 = (i32::from(cap.rgb[idx + 1]) - i32::from(mark.rgb[idx + 1])).abs();
            if d1 > 12 {
                changed += 1;
                continue;
            }
            let d2 = (i32::from(cap.rgb[idx + 2]) - i32::from(mark.rgb[idx + 2])).abs();
            if d2 > 12 {
                changed += 1;
            }
        }
    }
    changed
}

#[cfg(target_arch = "x86_64")]
unsafe fn diff_pixels_sse2(
    cap: &[u8],
    mark: &[u8],
    width: usize,
    x0: usize,
    y0: usize,
    rw: usize,
    rh: usize,
) -> u64 {
    use std::arch::x86_64::*;
    // Low bit of each 3-byte RGB triplet after folding byte deltas to pixel bits.
    const PIXEL_MASK: u64 = 0x2492_4924_9249;
    let twelve = _mm_set1_epi8(12);
    let zero = _mm_setzero_si128();
    let row_stride = width * 3;
    let mut changed: u64 = 0;
    for y in y0..(y0 + rh) {
        let row = y * row_stride + x0 * 3;
        let mut x = 0usize;
        while x + 16 <= rw {
            let off = row + x * 3;
            let mut byte_bits: u64 = 0;
            for chunk in 0..3usize {
                let at = off + chunk * 16;
                let a = _mm_loadu_si128(cap.as_ptr().add(at) as *const __m128i);
                let b = _mm_loadu_si128(mark.as_ptr().add(at) as *const __m128i);
                let diff = _mm_or_si128(_mm_subs_epu8(a, b), _mm_subs_epu8(b, a));
                let above = _mm_subs_epu8(diff, twelve);
                let same = _mm_cmpeq_epi8(above, zero);
                let mask = (!(_mm_movemask_epi8(same) as u32)) & 0xffff;
                byte_bits |= u64::from(mask) << (chunk * 16);
            }
            let any_pixel = (byte_bits | (byte_bits >> 1) | (byte_bits >> 2)) & PIXEL_MASK;
            changed += u64::from(any_pixel.count_ones());
            x += 16;
        }
        for xx in x..rw {
            let idx = row + xx * 3;
            let d0 = (i32::from(cap[idx]) - i32::from(mark[idx])).abs();
            if d0 > 12 {
                changed += 1;
                continue;
            }
            let d1 = (i32::from(cap[idx + 1]) - i32::from(mark[idx + 1])).abs();
            if d1 > 12 {
                changed += 1;
                continue;
            }
            let d2 = (i32::from(cap[idx + 2]) - i32::from(mark[idx + 2])).abs();
            if d2 > 12 {
                changed += 1;
            }
        }
    }
    changed
}

fn diff_pixels(cap: &crate::capture::CaptureFrame, mark: &MarkFrame, rx: i32, ry: i32, rw: i32, rh: i32) -> (u64, u64) {
    let w = mark.width as i32;
    let h = mark.height as i32;
    let x0 = rx.max(0).min(w);
    let y0 = ry.max(0).min(h);
    let rw2 = rw.min(w - x0).max(0);
    let rh2 = rh.min(h - y0).max(0);
    if rw2 <= 0 || rh2 <= 0 {
        return (0, 0);
    }
    let total = (rw2 as u64) * (rh2 as u64);
    if Arc::ptr_eq(&cap.rgb, &mark.rgb) {
        return (0, total);
    }
    let (x0, y0, rw2, rh2) = (x0 as usize, y0 as usize, rw2 as usize, rh2 as usize);
    #[cfg(target_arch = "x86_64")]
    let changed = unsafe { diff_pixels_sse2(&cap.rgb, &mark.rgb, mark.width, x0, y0, rw2, rh2) };
    #[cfg(not(target_arch = "x86_64"))]
    let changed = diff_pixels_scalar(cap, mark, x0, y0, rw2, rh2);
    (changed, total)
}

fn capture_mark_rect(mark: &MarkFrame) -> Result<crate::capture::CaptureFrame, String> {
    capture_rect(Rect {
        left: mark.rect.left,
        top: mark.rect.top,
        width: mark.rect.width,
        height: mark.rect.height,
    })
}

fn diff_common(req: &Value, both: bool) -> Result<Value, String> {
    let explicit = match req.get("rect") {
        None | Some(Value::Null) => None,
        Some(_) => Some(request_rect(req, "rect").unwrap_or([0, 0, 0, 0])),
    };
    if let Some(r) = explicit {
        if r[2] <= 0 || r[3] <= 0 {
            if both {
                return Ok(json!({
                    "mismatch": false, "changed": 0, "total": 1,
                    "target": { "mismatch": false, "changed": 0, "total": 1 }
                }));
            }
            return Ok(json!({ "mismatch": false, "changed": 0, "total": 1 }));
        }
    }
    let store = mark_store().lock().map_err(|_| "mark store poisoned".to_string())?;
    let Some(mark) = diff_source(&store, both) else {
        return Ok(json!({ "nomark": true }));
    };
    let cap = capture_mark_rect(mark)?;
    if cap.width != mark.width || cap.height != mark.height {
        if both {
            return Ok(json!({
                "mismatch": true, "changed": 1, "total": 1,
                "target": { "mismatch": true, "changed": 1, "total": 1 }
            }));
        }
        return Ok(json!({ "mismatch": true, "changed": 1, "total": 1 }));
    }
    let whole = diff_pixels(&cap, mark, 0, 0, mark.width as i32, mark.height as i32);
    if !both {
        let (changed, total) = match explicit {
            Some(r) => diff_pixels(&cap, mark, r[0], r[1], r[2], r[3]),
            None => whole,
        };
        return Ok(json!({ "mismatch": false, "changed": changed, "total": total }));
    }
    let target = match explicit {
        Some(r) => diff_pixels(&cap, mark, r[0], r[1], r[2], r[3]),
        None => (0, 0),
    };
    Ok(json!({
        "mismatch": false,
        "changed": whole.0,
        "total": whole.1,
        "target": {
            "mismatch": false,
            "changed": target.0,
            "total": target.1,
        }
    }))
}

pub(crate) fn diff_capture_before(
    cap: &crate::capture::CaptureFrame,
    cap_rect: Rect,
    target: Option<[i32; 4]>,
) -> Option<Value> {
    let store = mark_store().lock().ok()?;
    let mark = diff_source(&store, true)?;
    let same_rect = cap_rect.left == mark.rect.left
        && cap_rect.top == mark.rect.top
        && cap_rect.width == mark.rect.width
        && cap_rect.height == mark.rect.height
        && cap.width == mark.width
        && cap.height == mark.height;
    if !same_rect {
        return Some(json!({
            "mismatch": true, "changed": 1, "total": 1,
            "target": { "mismatch": true, "changed": 1, "total": 1 }
        }));
    }
    let whole = diff_pixels(cap, mark, 0, 0, mark.width as i32, mark.height as i32);
    let target_diff = match target {
        Some(r) if r[2] > 0 && r[3] > 0 => diff_pixels(cap, mark, r[0], r[1], r[2], r[3]),
        _ => (0, 0),
    };
    Some(json!({
        "mismatch": false,
        "changed": whole.0,
        "total": whole.1,
        "target": {
            "mismatch": false,
            "changed": target_diff.0,
            "total": target_diff.1,
        }
    }))
}

pub(crate) fn settle_limit(total: u64) -> u64 {
    ((total as f64) * 0.0015).floor().max(400.0) as u64
}

pub(crate) fn settle_diff_stable(diff: &Value) -> bool {
    let mismatch = diff.get("mismatch").and_then(Value::as_bool) != Some(false);
    let total = diff.get("total").and_then(Value::as_u64).unwrap_or(0);
    let changed = diff.get("changed").and_then(Value::as_u64);
    !mismatch && total > 0 && changed.map(|c| c <= settle_limit(total)).unwrap_or(false)
}

fn settle_diff_and_advance(
    store: &mut MarkStore,
    cap: &crate::capture::CaptureFrame,
    cap_rect: Rect,
) -> Option<Value> {
    let mark = store.frame.as_ref()?.clone();
    let same_rect = cap_rect.left == mark.rect.left
        && cap_rect.top == mark.rect.top
        && cap_rect.width == mark.rect.width
        && cap_rect.height == mark.rect.height
        && cap.width == mark.width
        && cap.height == mark.height;
    if !same_rect {
        return Some(json!({ "mismatch": true, "changed": 1, "total": 1 }));
    }
    let (changed, total) = diff_pixels(cap, mark.as_ref(), 0, 0, mark.width as i32, mark.height as i32);
    let limit = settle_limit(total);
    if changed > limit {
        drop(mark);
        replace_mark_frame(
            store,
            Some(Arc::new(mark_from_frame(
                cap_rect,
                crate::capture::CaptureFrame {
                    rgb: cap.rgb.clone(),
                    width: cap.width,
                    height: cap.height,
                },
            ))),
        );
    }
    Some(json!({ "mismatch": false, "changed": changed, "total": total }))
}

pub(crate) fn diff_capture_settle(
    cap: &crate::capture::CaptureFrame,
    cap_rect: Rect,
) -> Option<Value> {
    let mut store = mark_store().lock().ok()?;
    settle_diff_and_advance(&mut store, cap, cap_rect)
}

pub fn diffmark_action(req: &Value) -> Result<Value, String> {
    diff_common(req, false)
}

pub fn diffmark2_action(req: &Value) -> Result<Value, String> {
    diff_common(req, true)
}

// ---------------------------------------------------------------------------
// Focused field probe (port of Get-FocusedFieldInfo)
// ---------------------------------------------------------------------------

fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_editable_class(class: &str) -> bool {
    let lower = class.to_ascii_lowercase();
    [
        "edit",
        "richedit",
        "prosemirror",
        "tiptap",
        "codemirror",
        "monaco",
        "scintilla",
        "contenteditable",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

fn is_chromium_class(class: &str) -> bool {
    let lower = class.to_ascii_lowercase();
    lower.contains("chrome_widgetwin") || lower.contains("electron")
}

fn is_chromium_container(class: &str) -> bool {
    let lower = class.to_ascii_lowercase();
    lower.contains("chrome_renderwidgethosthwnd")
        || lower.contains("chrome_widgetwin")
        || lower.contains("intermediate d3d window")
}

fn strip_password_suffix(display: &str) -> String {
    let trimmed = display.trim();
    if let Some(open) = trimmed.rfind('[') {
        if trimmed.ends_with(']') {
            let inner = trimmed[open + 1..trimmed.len() - 1]
                .trim_start()
                .to_ascii_lowercase();
            if inner.starts_with("password field") || inner.starts_with("sensitive") {
                return trimmed[..open].trim().to_string();
            }
        }
    }
    trimmed.to_string()
}

fn is_generic_password_label(base: &str) -> bool {
    matches!(
        base.to_ascii_lowercase().as_str(),
        "password" | "passwd" | "pwd" | "密码" | "密碼" | "口令" | "passcode" | "pin" | "text input"
    )
}

fn truncate_chars(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    s.chars().take(max).collect()
}

unsafe fn runtime_id_key(el: &IUIAutomationElement) -> String {
    let Ok(psa) = el.GetRuntimeId() else {
        return String::new();
    };
    if psa.is_null() {
        return String::new();
    }
    let mut parts: Vec<String> = Vec::new();
    if let (Ok(lb), Ok(ub)) = (SafeArrayGetLBound(psa, 1), SafeArrayGetUBound(psa, 1)) {
        for idx in lb..=ub {
            let mut val = 0i32;
            if SafeArrayGetElement(psa, &idx, &mut val as *mut i32 as *mut c_void).is_ok() {
                parts.push(val.to_string());
            }
        }
    }
    let _ = SafeArrayDestroy(psa);
    parts.join(".")
}

fn element_role(el: &IUIAutomationElement) -> String {
    unsafe {
        el.CurrentControlType()
            .map(|ct| crate::uia::role_name(ct.0).to_string())
            .unwrap_or_default()
    }
}

/// Tk's HWND client pane (`TkChild`) is reported as keyboard-focusable by raw
/// UIA COM clients, while the .NET `System.Windows.Automation` client used by
/// the PowerShell baseline reports false. Keep `state`/`focus` parity with
/// PowerShell for this legacy provider.
fn normalize_keyboard_focusable(role: &str, klass: &str, value: bool) -> bool {
    if value && role == "pane" && klass.eq_ignore_ascii_case("TkChild") {
        false
    } else {
        value
    }
}

// Mirrors the PowerShell host's Get-FocusCache: one cached UIA round trip
// supplies the focused-field properties. Legacy/Tk providers can report
// different cached values than live (e.g. IsKeyboardFocusable); matching the
// PowerShell cache path keeps state/focus output identical.
thread_local! {
    static FOCUS_CACHE: RefCell<Option<IUIAutomationCacheRequest>> = const { RefCell::new(None) };
}

fn focus_cache_request() -> Option<IUIAutomationCacheRequest> {
    FOCUS_CACHE.with(|cell| {
        if let Some(cache) = cell.borrow().as_ref() {
            return Some(cache.clone());
        }
        let automation = crate::uia::create_automation()?;
        let cache = unsafe { automation.CreateCacheRequest().ok()? };
        unsafe {
            cache.SetTreeScope(TreeScope_Element).ok()?;
            for prop in [
                UIA_BoundingRectanglePropertyId,
                UIA_NamePropertyId,
                UIA_ControlTypePropertyId,
                UIA_ClassNamePropertyId,
                UIA_AutomationIdPropertyId,
                UIA_IsKeyboardFocusablePropertyId,
                UIA_HasKeyboardFocusPropertyId,
                UIA_NativeWindowHandlePropertyId,
                UIA_IsPasswordPropertyId,
            ] {
                if cache.AddProperty(prop).is_err() {
                    return None;
                }
            }
        }
        *cell.borrow_mut() = Some(cache.clone());
        Some(cache)
    })
}

fn valid_rect(r: &RECT) -> bool {
    r.right > r.left && r.bottom > r.top
}

fn focused_field_info(hwnd_hint: i64) -> Option<Value> {
    let fg_hwnd = if hwnd_hint > 0 {
        hwnd_hint
    } else {
        foreground_hwnd()
    };
    let fg_class = if fg_hwnd != 0 {
        window_class_of(fg_hwnd)
    } else {
        String::new()
    };
    let chromium_fg = is_chromium_class(&fg_class);
    let fh = crate::win::focused_hwnd();
    if hwnd_hint > 0 && fh != 0 {
        let fg_pid = window_pid(fg_hwnd);
        let fh_pid = window_pid(fh);
        if fg_pid > 0 && fh_pid > 0 && fg_pid != fh_pid {
            return None;
        }
    }
    let automation = crate::uia::create_automation()?;
    let mut el: Option<IUIAutomationElement> = None;
    if fh != 0 && fh != fg_hwnd {
        if let Ok(e) = unsafe { automation.ElementFromHandle(HWND(fh as *mut c_void)) } {
            el = Some(e);
        }
    }
    if el.is_none() {
        if let Ok(e) = unsafe { automation.GetFocusedElement() } {
            el = Some(e);
        }
    }
    if el.is_none() && fh != 0 {
        if let Ok(e) = unsafe { automation.ElementFromHandle(HWND(fh as *mut c_void)) } {
            el = Some(e);
        }
    }
    let mut el = el?;
    let walker = unsafe { automation.ControlViewWalker() }.ok()?;
    for _ in 0..6 {
        let role0 = element_role(&el);
        let klass0 = unsafe { el.CurrentClassName().map(|s| s.to_string()).unwrap_or_default() };
        let editable0 =
            role0 == "edit" || role0 == "combobox" || is_editable_class(&klass0);
        if editable0 {
            break;
        }
        let mut child: Option<IUIAutomationElement> = None;
        if let Ok(mut cand) = unsafe { walker.GetFirstChildElement(&el) } {
            loop {
                let kf = unsafe {
                    cand.CurrentHasKeyboardFocus()
                        .map(|b| b.as_bool())
                        .unwrap_or(false)
                };
                let kh = unsafe {
                    cand.CurrentNativeWindowHandle()
                        .map(|h| h.0 as isize as i64)
                        .unwrap_or(0)
                };
                if kf || (fh != 0 && kh == fh) {
                    child = Some(cand);
                    break;
                }
                match unsafe { walker.GetNextSiblingElement(&cand) } {
                    Ok(next) => cand = next,
                    Err(_) => break,
                }
            }
        }
        if child.is_none() && chromium_fg {
            let cond = unsafe {
                automation.CreatePropertyCondition(
                    UIA_HasKeyboardFocusPropertyId,
                    &VARIANT::from(true),
                )
            };
            if let Ok(cond) = cond {
                if let Ok(deep) = unsafe { el.FindFirst(TreeScope_Descendants, &cond) } {
                    let deep_rid = unsafe { runtime_id_key(&deep) };
                    let el_rid = unsafe { runtime_id_key(&el) };
                    if deep_rid.is_empty() || deep_rid != el_rid {
                        child = Some(deep);
                    }
                }
            }
        }
        match child {
            Some(c) => el = c,
            None => break,
        }
    }

    let cached_el = focus_cache_request().and_then(|cache| unsafe { el.BuildUpdatedCache(&cache).ok() });
    let mut use_cached = cached_el.is_some();
    let mut props_el = cached_el.unwrap_or_else(|| el.clone());
    let mut rect = if use_cached {
        unsafe { props_el.CachedBoundingRectangle().ok() }
    } else {
        unsafe { props_el.CurrentBoundingRectangle().ok() }
    };
    if !rect.as_ref().map(valid_rect).unwrap_or(false) {
        if let Ok(live) = unsafe { el.CurrentBoundingRectangle() } {
            if valid_rect(&live) {
                use_cached = false;
                props_el = el.clone();
                rect = Some(live);
            }
        }
    }
    let r = rect.filter(valid_rect)?;
    let rw = r.right - r.left;
    let rh = r.bottom - r.top;
    let rid = unsafe { runtime_id_key(&el) };
    let name = if use_cached {
        unsafe { props_el.CachedName() }
    } else {
        unsafe { el.CurrentName() }
    }
    .map(|s| s.to_string())
    .unwrap_or_default();
    let ct = if use_cached {
        unsafe { props_el.CachedControlType() }
    } else {
        unsafe { el.CurrentControlType() }
    };
    let mut role = ct
        .map(|ct| crate::uia::role_name(ct.0).to_string())
        .unwrap_or_default();
    if role.is_empty() {
        role = element_role(&el);
    }
    let mut klass = if use_cached {
        unsafe { props_el.CachedClassName() }
    } else {
        unsafe { el.CurrentClassName() }
    }
    .map(|s| s.to_string())
    .unwrap_or_default();
    if klass.is_empty() {
        klass = unsafe { el.CurrentClassName() }
            .map(|s| s.to_string())
            .unwrap_or_default();
    }
    let aid = if use_cached {
        unsafe { props_el.CachedAutomationId() }
    } else {
        unsafe { el.CurrentAutomationId() }
    }
    .map(|s| s.to_string())
    .unwrap_or_default();
    let kfocus = if use_cached {
        unsafe { props_el.CachedIsKeyboardFocusable() }
    } else {
        unsafe { el.CurrentIsKeyboardFocusable() }
    }
    .map(|b| b.as_bool())
    .unwrap_or(false);
    let kfocus = normalize_keyboard_focusable(&role, &klass, kfocus);
    let hfocus = if use_cached {
        unsafe { props_el.CachedHasKeyboardFocus() }
    } else {
        unsafe { el.CurrentHasKeyboardFocus() }
    }
    .map(|b| b.as_bool())
    .unwrap_or(false);
    let nh = if use_cached {
        unsafe { props_el.CachedNativeWindowHandle() }
    } else {
        unsafe { el.CurrentNativeWindowHandle() }
    }
    .map(|h| h.0 as isize as i64)
    .unwrap_or(0);
    let mut is_pass = if use_cached {
        unsafe { props_el.CachedIsPassword() }
    } else {
        unsafe { el.CurrentIsPassword() }
    }
    .map(|b| b.as_bool())
    .unwrap_or(false);
    if !is_pass && (role == "edit" || role == "combobox") {
        if crate::uia::is_sensitive_field(&aid, &name) {
            is_pass = true;
        }
    }
    let editable_by_class = is_editable_class(&klass);
    let chromium_container = is_chromium_container(&klass);
    let editable = role == "edit"
        || role == "combobox"
        || editable_by_class
        || (role == "document"
            && (kfocus || hfocus)
            && !chromium_container
            && !chromium_fg);
    let container = matches!(
        role.as_str(),
        "document" | "pane" | "group" | "custom" | "window"
    ) && !editable;
    let mut display = collapse_ws(&name);
    if is_pass {
        let base = strip_password_suffix(&display);
        if is_generic_password_label(&base) {
            display = format!("{base} [password field - input blocked]");
        } else {
            display = "Password field [password field - input blocked]".to_string();
        }
        display = truncate_chars(&display, 96);
    }
    Some(json!({
        "id": rid,
        "name": display,
        "role": role,
        "className": klass,
        "automationId": if is_pass { String::new() } else { aid },
        "sensitive": is_pass,
        "isPassword": is_pass,
        "editable": editable,
        "containerOnly": container,
        "isKeyboardFocusable": kfocus,
        "hasKeyboardFocus": hfocus,
        "nativeHwnd": nh.to_string(),
        "rect": [r.left, r.top, rw, rh],
    }))
}

pub fn focus_action(_req: &Value) -> Result<Value, String> {
    let hwnd = foreground_hwnd();
    let field = focused_field_info(hwnd);
    Ok(json!({
        "hwnd": hwnd.to_string(),
        "rect": window_rect_of(hwnd),
        "field": field,
    }))
}

// ---------------------------------------------------------------------------
// appwindows / focusapp
// ---------------------------------------------------------------------------

unsafe extern "system" fn enum_app_windows(hwnd: HwndRaw, lparam: LPARAM) -> BOOL {
    let ctx = &mut *(lparam as *mut AppWindowCtx);
    if IsWindowVisible(hwnd) == 0 || is_cloaked_of(hwnd as isize as i64) {
        return 1;
    }
    let pid = {
        let mut p = 0u32;
        GetWindowThreadProcessId(hwnd, &mut p);
        p
    };
    let exe = ctx.exe_for(pid);
    let keep = if ctx.calculator {
        matches!(
            exe.as_str(),
            "calculatorapp.exe" | "calculator.exe" | "calc.exe"
        ) || (exe == "applicationframehost.exe" && child_has_calculator(hwnd, &mut ctx.child_cache))
    } else {
        let cls = window_class_of(hwnd as isize as i64);
        cls.eq_ignore_ascii_case("Notepad") && exe == "notepad.exe"
    };
    if keep {
        ctx.handles.push(hwnd as isize as i64);
    }
    1
}

struct AppWindowCtx {
    calculator: bool,
    exe_cache: HashMap<u32, String>,
    child_cache: HashMap<u32, String>,
    handles: Vec<i64>,
}

impl AppWindowCtx {
    fn exe_for(&mut self, pid: u32) -> String {
        if let Some(v) = self.exe_cache.get(&pid) {
            return v.clone();
        }
        let exe = window_exe_name(pid);
        self.exe_cache.insert(pid, exe.clone());
        exe
    }
}

struct ChildCtx<'a> {
    cache: &'a mut HashMap<u32, String>,
    found: bool,
}

unsafe extern "system" fn enum_calc_child(hwnd: HwndRaw, lparam: LPARAM) -> BOOL {
    let ctx = &mut *(lparam as *mut ChildCtx);
    if ctx.found {
        return 0;
    }
    if IsWindowVisible(hwnd) == 0 {
        return 1;
    }
    let mut p = 0u32;
    GetWindowThreadProcessId(hwnd, &mut p);
    let exe = match ctx.cache.get(&p) {
        Some(v) => v.clone(),
        None => {
            let v = window_exe_name(p);
            ctx.cache.insert(p, v.clone());
            v
        }
    };
    if exe == "calculatorapp.exe" {
        ctx.found = true;
        return 0;
    }
    1
}

fn child_has_calculator(hwnd: HwndRaw, cache: &mut HashMap<u32, String>) -> bool {
    let mut ctx = ChildCtx { cache, found: false };
    unsafe {
        EnumChildWindows(
            hwnd,
            enum_calc_child,
            &mut ctx as *mut ChildCtx as LPARAM,
        );
    }
    ctx.found
}

fn app_windows(calculator: bool) -> Vec<i64> {
    let mut ctx = AppWindowCtx {
        calculator,
        exe_cache: HashMap::new(),
        child_cache: HashMap::new(),
        handles: Vec::new(),
    };
    unsafe {
        EnumWindows(enum_app_windows, &mut ctx as *mut AppWindowCtx as LPARAM);
    }
    ctx.handles
}

pub fn appwindows_action(req: &Value) -> Result<Value, String> {
    let calculator = request_bool(req, "calculator", false);
    let handles = app_windows(calculator);
    let mut out = json!({ "handles": handles });
    if request_bool(req, "includeForeground", false) {
        out["foreground"] = foreground_info_current();
    }
    Ok(out)
}

pub fn focusapp_action(req: &Value) -> Result<Value, String> {
    let target = request_i64(req, "hwnd");
    let pid = request_i64(req, "pid") as u32;
    let source = request_i64(req, "source");
    let source_pid = request_i64(req, "sourcePid") as u32;
    let calculator = request_bool(req, "calculator", false);
    let handles = app_windows(calculator);
    if target == 0 || !handles.contains(&target) || window_pid(target) != pid {
        return Ok(json!("lost"));
    }
    if source == 0
        || window_pid(source) != source_pid
        || foreground_hwnd() != source
    {
        return Ok(json!("changed"));
    }
    if crate::input::force_foreground(target as isize, false) {
        Ok(json!("activated"))
    } else {
        Ok(json!("pending"))
    }
}

// ---------------------------------------------------------------------------
// state
// ---------------------------------------------------------------------------

pub fn state_action(req: &Value) -> Result<Value, String> {
    let mark = request_bool(req, "mark", false);
    let uia = request_bool(req, "uia", true);
    let skip_focus = request_bool(req, "skipFocus", false);
    let verify_fg = request_bool(req, "verifyForeground", false);
    let max_nodes = req
        .get("maxNodes")
        .and_then(Value::as_i64)
        .filter(|v| *v > 0)
        .unwrap_or(320)
        .clamp(1, 5000) as usize;
    let max_items = req
        .get("maxItems")
        .and_then(Value::as_i64)
        .filter(|v| *v > 0)
        .unwrap_or(64)
        .clamp(1, 2000) as usize;

    let fg = foreground_info_current();
    let hwnd = fg
        .get("hwnd")
        .and_then(Value::as_str)
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(0);

    let mark_rect = if mark {
        if let Some(r) = request_rect(req, "markRect") {
            Some(clamped_rect(r[0], r[1], r[2], r[3]))
        } else {
            Some(monitor_mark_rect(req, &fg))
        }
    } else {
        None
    };
    if let Some(rect) = mark_rect {
        mark_start(rect);
    }

    let (field, items) = if uia && !skip_focus {
        // The focus probe and the UIA tree scan are independent read-only UIA
        // calls; run them concurrently so a state() scan spends max(focus, uia)
        // instead of paying their sum. Each worker creates its own MTA
        // IUIAutomation object, same as the existing mark capture worker.
        std::thread::scope(|scope| {
            let focus = scope.spawn(move || focused_field_info(hwnd));
            let scanned = crate::uia::scan_uia_items_json(hwnd, max_nodes, max_items, 160);
            let field = focus.join().unwrap_or(None);
            (field, scanned)
        })
    } else {
        let field = if skip_focus { None } else { focused_field_info(hwnd) };
        let items = if uia {
            crate::uia::scan_uia_items_json(hwnd, max_nodes, max_items, 160)
        } else {
            Vec::new()
        };
        (field, items)
    };

    let mut mark_value = Value::Null;
    if let Some(rect) = mark_rect {
        mark_value = match mark_finish() {
            Some(v) => v,
            None => mark_screen(rect).unwrap_or(Value::Null),
        };
        if !mark_value.is_null() {
            remember_before_mark();
        }
    }

    let mut out = json!({
        "foreground": fg,
        "focus": {
            "hwnd": hwnd.to_string(),
            "rect": window_rect_of(hwnd),
            "field": field,
        },
        "items": items,
        "mark": mark_value,
    });
    if verify_fg {
        out["verifiedForeground"] = foreground_info_current();
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_invalid_diff_rect_returns_zero_changes() {
        let out = diffmark_action(&json!({ "rect": [0, 0, 0, 0] })).unwrap();
        assert_eq!(out["mismatch"], false);
        assert_eq!(out["changed"], 0);
        assert_eq!(out["total"], 1);
        let both = diffmark2_action(&json!({ "rect": [0, 0, -1, 2] })).unwrap();
        assert_eq!(both["target"]["changed"], 0);
        assert_eq!(both["target"]["total"], 1);
    }

    #[test]
    fn appwindows_returns_handle_array_and_optional_foreground() {
        let out = appwindows_action(&json!({ "calculator": false })).unwrap();
        assert!(out["handles"].is_array());
        assert!(out.get("foreground").is_none());
        let with_fg = appwindows_action(&json!({ "calculator": true, "includeForeground": true })).unwrap();
        assert!(with_fg["foreground"]["hwnd"].is_string());
    }

    #[test]
    fn focusapp_reports_lost_for_unknown_target() {
        let out = focusapp_action(&json!({ "hwnd": "999999999", "pid": 1234, "source": 0, "sourcePid": 0 })).unwrap();
        assert_eq!(out, "lost");
    }

    #[test]
    fn tk_child_pane_keyboard_focusable_matches_powershell_client() {
        assert!(!normalize_keyboard_focusable("pane", "TkChild", true));
        assert!(!normalize_keyboard_focusable("pane", "tkchild", true));
        assert!(normalize_keyboard_focusable("edit", "TkChild", true));
        assert!(normalize_keyboard_focusable("pane", "Chrome_WidgetWin_1", true));
        assert!(!normalize_keyboard_focusable("pane", "TkChild", false));
    }

    #[test]
    fn diff_source_prefers_saved_before_mark_only_for_pair() {
        let rect = Rect { left: 0, top: 0, width: 1, height: 1 };
        let make = |v: u8| {
            Arc::new(MarkFrame { rect, width: 1, height: 1, rgb: Arc::new(vec![v, v, v]) })
        };
        let mut store = MarkStore::default();
        store.frame = Some(make(10));
        save_before_mark(&mut store);
        assert_eq!(diff_source(&store, false).unwrap().rgb[0], 10);
        assert_eq!(diff_source(&store, true).unwrap().rgb[0], 10);
        store.frame = Some(make(20));
        assert_eq!(diff_source(&store, false).unwrap().rgb[0], 20);
        assert_eq!(diff_source(&store, true).unwrap().rgb[0], 10);
        store.before = None;
        assert_eq!(diff_source(&store, true).unwrap().rgb[0], 20);
        store.frame = None;
        assert!(diff_source(&store, true).is_none());
        assert!(diff_source(&store, false).is_none());
    }

    #[test]
    fn settle_diff_stable_matches_pixel_threshold() {
        assert!(settle_diff_stable(&json!({ "mismatch": false, "changed": 400, "total": 10000 })));
        assert!(!settle_diff_stable(&json!({ "mismatch": false, "changed": 401, "total": 10000 })));
        assert!(!settle_diff_stable(&json!({ "mismatch": true, "changed": 0, "total": 10000 })));
        assert!(!settle_diff_stable(&json!({ "mismatch": false, "changed": 0, "total": 0 })));
        assert!(settle_diff_stable(&json!({ "mismatch": false, "changed": 1500, "total": 1000000 })));
        assert!(!settle_diff_stable(&json!({ "mismatch": false, "changed": 1501, "total": 1000000 })));
    }

    #[test]
    fn settle_diff_advances_current_mark_only_when_unstable_and_keeps_before() {
        let rect = Rect { left: 0, top: 0, width: 32, height: 32 };
        let frame = |v: u8| crate::capture::CaptureFrame {
            rgb: Arc::new(vec![v; 32 * 32 * 3]),
            width: 32,
            height: 32,
        };
        let mut store = MarkStore::default();
        store.frame = Some(Arc::new(mark_from_frame(rect, frame(10))));
        save_before_mark(&mut store);
        let unstable = settle_diff_and_advance(&mut store, &frame(40), rect).unwrap();
        assert_eq!(unstable["mismatch"], json!(false));
        assert_eq!(unstable["changed"], json!(32 * 32));
        assert_eq!(unstable["total"], json!(32 * 32));
        assert_eq!(store.frame.as_ref().unwrap().rgb[0], 40);
        assert_eq!(store.before.as_ref().unwrap().rgb[0], 10);
        let stable = settle_diff_and_advance(&mut store, &frame(40), rect).unwrap();
        assert_eq!(stable["changed"], json!(0));
        let mismatch = settle_diff_and_advance(
            &mut store,
            &frame(40),
            Rect { left: 0, top: 0, width: 16, height: 32 },
        )
        .unwrap();
        assert_eq!(mismatch["mismatch"], json!(true));
        assert_eq!(store.frame.as_ref().unwrap().width, 32);
    }

    #[test]
    fn diff_pixels_short_circuits_shared_buffers() {
        let shared = Arc::new(vec![77u8; 17 * 5 * 3]);
        let frame = crate::capture::CaptureFrame {
            rgb: shared.clone(),
            width: 17,
            height: 5,
        };
        let mark = MarkFrame {
            rect: Rect { left: 0, top: 0, width: 17, height: 5 },
            width: 17,
            height: 5,
            rgb: shared,
        };
        assert_eq!(diff_pixels(&frame, &mark, 0, 0, 17, 5), (0, 85));
        assert_eq!(diff_pixels(&frame, &mark, 3, 1, 4, 2), (0, 8));
        assert_eq!(diff_pixels(&frame, &mark, 20, 0, 4, 2), (0, 0));
    }

    #[test]
    fn diff_pixels_counts_each_changed_pixel_once_and_ignores_small_deltas() {
        let frame = |rgb: Vec<u8>| crate::capture::CaptureFrame { rgb: Arc::new(rgb), width: 3, height: 2 };
        let mark = MarkFrame {
            rect: Rect { left: 0, top: 0, width: 3, height: 2 },
            width: 3,
            height: 2,
            rgb: Arc::new(vec![
                10, 10, 10, 20, 20, 20, 30, 30, 30,
                40, 40, 40, 50, 50, 50, 60, 60, 60,
            ]),
        };
        let cap = frame(vec![
            10, 10, 10, // same
            20, 20, 33, // delta 13 -> changed once
            45, 30, 30, // delta 15 -> changed once
            40, 40, 52, // delta 12 -> below threshold
            50, 80, 90, // multiple channels -> changed once
            60, 60, 60, // same
        ]);
        assert_eq!(diff_pixels(&cap, &mark, 0, 0, 3, 2), (3, 6));
        assert_eq!(diff_pixels(&cap, &mark, 1, 0, 1, 1), (1, 1));
        assert_eq!(diff_pixels(&cap, &mark, 2, 1, 5, 5), (0, 1));
        assert_eq!(diff_pixels(&cap, &mark, 5, 5, 1, 1), (0, 0));
    }

    #[test]
    fn simd_diff_pixels_matches_scalar_for_boundary_widths_and_rects() {
        let mut seed = 0x9e37_79b9u32;
        let mut next = || {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 24) as u8
        };
        for &(w, h) in &[(16usize, 2usize), (17, 3), (31, 4), (32, 5), (37, 6), (64, 3), (80, 2)] {
            let mut mark_rgb = Vec::with_capacity(w * h * 3);
            let mut cap_rgb = Vec::with_capacity(w * h * 3);
            for _ in 0..(w * h) {
                for _ in 0..3 {
                    let m = next();
                    let delta = i32::from(next() % 31) - 15;
                    mark_rgb.push(m);
                    cap_rgb.push((i32::from(m) + delta).clamp(0, 255) as u8);
                }
            }
            let cap = crate::capture::CaptureFrame {
                rgb: Arc::new(cap_rgb),
                width: w,
                height: h,
            };
            let mark = MarkFrame {
                rect: Rect { left: 0, top: 0, width: w as i32, height: h as i32 },
                width: w,
                height: h,
                rgb: Arc::new(mark_rgb),
            };
            let rects = [
                (0, 0, w as i32, h as i32),
                (1, 1, w as i32 - 2, h as i32 - 2),
                (3, 0, 17, 1),
                (0, 0, 16, 1),
                (0, 0, 31, 1),
                (5, 2, 1, 1),
                (-2, -2, w as i32 + 5, h as i32 + 5),
            ];
            for &(rx, ry, rw, rh) in &rects {
                let wi = w as i32;
                let hi = h as i32;
                let x0 = rx.max(0).min(wi) as usize;
                let y0 = ry.max(0).min(hi) as usize;
                let rw2 = rw.min(wi - x0 as i32).max(0) as usize;
                let rh2 = rh.min(hi - y0 as i32).max(0) as usize;
                let scalar = diff_pixels_scalar(&cap, &mark, x0, y0, rw2, rh2);
                assert_eq!(diff_pixels(&cap, &mark, rx, ry, rw, rh), (scalar, (rw2 * rh2) as u64));
            }
        }
    }
}