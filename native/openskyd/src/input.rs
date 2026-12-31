//! Native mouse/keyboard input and low-disruption borrow state, ported from the
//! PowerShell host's OSK input methods. UIA invoke/setvalue live in `uia.rs` but
//! share the borrow helpers below.

use serde_json::{json, Value};
use std::cell::RefCell;
use std::ffi::c_void;
use std::mem::size_of;
use std::thread::sleep;
use std::time::Duration;

type BOOL = i32;
type DWORD = u32;
type UINT = u32;
#[allow(non_camel_case_types)]
type ULONG_PTR = usize;
type LONG = i32;
type HWND = *mut c_void;

const INPUT_MOUSE: DWORD = 0;
const INPUT_KEYBOARD: DWORD = 1;

const MOUSEEVENTF_LEFTDOWN: DWORD = 0x0002;
const MOUSEEVENTF_LEFTUP: DWORD = 0x0004;
const MOUSEEVENTF_RIGHTDOWN: DWORD = 0x0008;
const MOUSEEVENTF_RIGHTUP: DWORD = 0x0010;
const MOUSEEVENTF_WHEEL: DWORD = 0x0800;

const KEYEVENTF_EXTENDEDKEY: DWORD = 0x0001;
const KEYEVENTF_KEYUP: DWORD = 0x0002;
const KEYEVENTF_UNICODE: DWORD = 0x0004;

const VK_RETURN: u16 = 0x0D;
const VK_MENU: u16 = 0x12;
// Send 64 UTF-16 units (128 key events) per call, with robust retry of only
// the unsent tail if the foreground thread's input queue is temporarily full.
// Two batches per 1 ms still types far faster than the old 2 ms per character.
// A/B probes: 128 inputs ~161 ms for 348 chars, 64 ~180-238 ms, 256 ~187-196 ms.
const TYPE_CHUNK_INPUTS: usize = 128;

#[repr(C)]
#[derive(Clone, Copy)]
struct MOUSEINPUT {
    dx: LONG,
    dy: LONG,
    mouse_data: DWORD,
    dw_flags: DWORD,
    time: DWORD,
    dw_extra_info: ULONG_PTR,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct KEYBDINPUT {
    w_vk: u16,
    w_scan: u16,
    dw_flags: DWORD,
    time: DWORD,
    dw_extra_info: ULONG_PTR,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct HARDWAREINPUT {
    u_msg: DWORD,
    w_param_l: u16,
    w_param_h: u16,
}

#[repr(C)]
#[derive(Clone, Copy)]
union INPUTUNION {
    mi: MOUSEINPUT,
    ki: KEYBDINPUT,
    hi: HARDWAREINPUT,
}

#[repr(C)]
struct INPUT {
    r#type: DWORD,
    u: INPUTUNION,
}

#[repr(C)]
struct CURSOR_POINT {
    x: i32,
    y: i32,
}

#[link(name = "user32")]
extern "system" {
    fn SendInput(c_inputs: UINT, p_inputs: *const INPUT, cb_size: i32) -> UINT;
    fn SetCursorPos(x: i32, y: i32) -> BOOL;
    fn GetCursorPos(p: *mut CURSOR_POINT) -> BOOL;
    fn MapVirtualKeyW(code: UINT, map_type: UINT) -> UINT;
    fn GetForegroundWindow() -> HWND;
    fn SetForegroundWindow(hwnd: HWND) -> BOOL;
    fn BringWindowToTop(hwnd: HWND) -> BOOL;
    fn ShowWindow(hwnd: HWND, cmd: i32) -> BOOL;
    fn IsIconic(hwnd: HWND) -> BOOL;
    fn AttachThreadInput(id_attach: u32, id_attach_to: u32, attach: BOOL) -> BOOL;
    fn GetWindowThreadProcessId(hwnd: HWND, pid: *mut u32) -> u32;
    fn GetLastActivePopup(hwnd: HWND) -> HWND;
    fn IsWindowVisible(hwnd: HWND) -> BOOL;
    fn GetClassNameW(hwnd: HWND, buf: *mut u16, cap: i32) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn GetCurrentThreadId() -> u32;
}

fn send_input(input: INPUT) -> bool {
    unsafe { SendInput(1, &input, size_of::<INPUT>() as i32) == 1 }
}

fn mouse_event(flags: DWORD, data: DWORD) -> bool {
    send_input(INPUT {
        r#type: INPUT_MOUSE,
        u: INPUTUNION {
            mi: MOUSEINPUT {
                dx: 0,
                dy: 0,
                mouse_data: data,
                dw_flags: flags,
                time: 0,
                dw_extra_info: 0,
            },
        },
    })
}

fn is_extended(vk: u16) -> bool {
    (0x21..=0x28).contains(&vk)
        || vk == 0x2C
        || vk == 0x2D
        || vk == 0x2E
        || vk == 0x90
        || (0x5B..=0x5D).contains(&vk)
}

fn key_input(vk: u16, down: bool) -> INPUT {
    let scan = unsafe { MapVirtualKeyW(u32::from(vk), 0) } as u16;
    let flags = (if down { 0 } else { KEYEVENTF_KEYUP })
        | (if is_extended(vk) { KEYEVENTF_EXTENDEDKEY } else { 0 });
    INPUT {
        r#type: INPUT_KEYBOARD,
        u: INPUTUNION {
            ki: KEYBDINPUT {
                w_vk: vk,
                w_scan: scan,
                dw_flags: flags,
                time: 0,
                dw_extra_info: 0,
            },
        },
    }
}

fn key_event(vk: u16, down: bool) -> bool {
    send_input(key_input(vk, down))
}

fn unicode_input(unit: u16, down: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        u: INPUTUNION {
            ki: KEYBDINPUT {
                w_vk: 0,
                w_scan: unit,
                dw_flags: KEYEVENTF_UNICODE | (if down { 0 } else { KEYEVENTF_KEYUP }),
                time: 0,
                dw_extra_info: 0,
            },
        },
    }
}

fn cursor_pos() -> (i32, i32) {
    let mut p = CURSOR_POINT { x: 0, y: 0 };
    if unsafe { GetCursorPos(&mut p) } == 0 {
        (0, 0)
    } else {
        (p.x, p.y)
    }
}

fn foreground_raw() -> isize {
    unsafe { GetForegroundWindow() as isize }
}

fn same_process(a: isize, b: isize) -> bool {
    if a == 0 || b == 0 {
        return false;
    }
    unsafe {
        let mut pa = 0u32;
        let mut pb = 0u32;
        GetWindowThreadProcessId(a as HWND, &mut pa);
        GetWindowThreadProcessId(b as HWND, &mut pb);
        pa != 0 && pa == pb
    }
}

fn window_class(hwnd: isize) -> String {
    let mut buf = [0u16; 128];
    let n = unsafe { GetClassNameW(hwnd as HWND, buf.as_mut_ptr(), buf.len() as i32) };
    if n <= 0 {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..n as usize])
}

fn has_open_popup(hwnd: isize) -> bool {
    if hwnd != 0 {
        let p = unsafe { GetLastActivePopup(hwnd as HWND) } as isize;
        if p != 0 && p != hwnd && unsafe { IsWindowVisible(p as HWND) } != 0 {
            return true;
        }
    }
    let cur = foreground_raw();
    if cur != 0 {
        let cls = window_class(cur);
        if cls == "#32768" || cls == "ComboLBox" || cls == "DropDown" || cls.ends_with("Popup") {
            return true;
        }
    }
    false
}

pub(crate) fn force_foreground(target: isize, allow_alt: bool) -> bool {
    if target == 0 {
        return false;
    }
    if foreground_raw() == target {
        return true;
    }
    let t = target as HWND;
    unsafe {
        if IsIconic(t) != 0 {
            ShowWindow(t, 9);
        }
    }
    let fg = foreground_raw();
    let mut pid = 0u32;
    let fg_thread = if fg == 0 {
        0
    } else {
        unsafe { GetWindowThreadProcessId(fg as HWND, &mut pid) }
    };
    let cur_thread = unsafe { GetCurrentThreadId() };
    let mut attached = false;
    if fg_thread != 0 && fg_thread != cur_thread {
        attached = unsafe { AttachThreadInput(cur_thread, fg_thread, 1) } != 0;
    }
    unsafe {
        BringWindowToTop(t);
        SetForegroundWindow(t);
    }
    if allow_alt && foreground_raw() != target {
        key_event(VK_MENU, true);
        key_event(VK_MENU, false);
        unsafe {
            SetForegroundWindow(t);
        }
    }
    if attached {
        unsafe {
            AttachThreadInput(cur_thread, fg_thread, 0);
        }
    }
    foreground_raw() == target
}

fn remember_cursor() {
    let (x, y) = cursor_pos();
    BORROW.with(|cell| {
        let mut s = cell.borrow_mut();
        s.last_x = x;
        s.last_y = y;
    });
}

fn move_to(x: i32, y: i32) {
    unsafe {
        SetCursorPos(x, y);
    }
    remember_cursor();
}

#[derive(Default)]
struct BorrowState {
    user_fg: isize,
    target_fg: isize,
    invoke_fg: isize,
    active: bool,
    have_orig_cursor: bool,
    have_invoke_fg: bool,
    hold_restore: bool,
    orig_x: i32,
    orig_y: i32,
    last_x: i32,
    last_y: i32,
}

thread_local! {
    static BORROW: RefCell<BorrowState> = RefCell::new(BorrowState::default());
}

pub fn borrow_begin(target_hwnd: i64) -> bool {
    let already = BORROW.with(|c| c.borrow().active);
    if already {
        return true;
    }
    let cur_fg = foreground_raw();
    let target = if target_hwnd != 0 { target_hwnd as isize } else { cur_fg };
    let (cx, cy) = cursor_pos();
    let (user_fg, target_fg) = BORROW.with(|cell| {
        let mut s = cell.borrow_mut();
        if s.user_fg == 0 {
            s.user_fg = cur_fg;
        }
        s.target_fg = if target != 0 { target } else { cur_fg };
        if !s.have_orig_cursor {
            s.orig_x = cx;
            s.orig_y = cy;
            s.have_orig_cursor = true;
        }
        s.last_x = cx;
        s.last_y = cy;
        s.active = true;
        (s.user_fg, s.target_fg)
    });
    let now = foreground_raw();
    if target_fg != 0 && now != target_fg && !same_process(now, target_fg) {
        force_foreground(target_fg, false);
    }
    let now = foreground_raw();
    let ok = target_fg == 0 || now == target_fg || same_process(now, target_fg);
    if !ok {
        BORROW.with(|cell| {
            let mut s = cell.borrow_mut();
            s.active = false;
            s.user_fg = 0;
            s.target_fg = 0;
            s.have_orig_cursor = false;
            s.hold_restore = false;
        });
    }
    let _ = user_fg;
    ok
}

pub fn borrow_end() -> i32 {
    let active = BORROW.with(|c| c.borrow().active);
    if !active {
        return 0;
    }
    BORROW.with(|c| c.borrow_mut().active = false);
    let (cur_x, cur_y) = cursor_pos();
    let fg = foreground_raw();
    let (target_fg, user_fg, hold_restore, have_orig, orig_x, orig_y, last_x, last_y) =
        BORROW.with(|cell| {
            let s = cell.borrow();
            (
                s.target_fg,
                s.user_fg,
                s.hold_restore,
                s.have_orig_cursor,
                s.orig_x,
                s.orig_y,
                s.last_x,
                s.last_y,
            )
        });
    let popup = has_open_popup(target_fg) || has_open_popup(fg);
    let new_window = fg != 0 && fg != target_fg && fg != user_fg && !popup;
    let mut flags = 0;
    if popup || new_window {
        BORROW.with(|c| c.borrow_mut().hold_restore = true);
        flags |= 4;
        return flags;
    }
    if hold_restore {
        if user_fg != 0 && fg == user_fg {
            flags |= 1;
            BORROW.with(|c| {
                let mut s = c.borrow_mut();
                s.user_fg = 0;
                s.hold_restore = false;
            });
        } else {
            flags |= 4;
        }
    } else if user_fg != 0 {
        if fg == user_fg {
            flags |= 1;
            BORROW.with(|c| c.borrow_mut().user_fg = 0);
        } else if fg == target_fg || fg == 0 {
            if force_foreground(user_fg, true) {
                flags |= 1;
                BORROW.with(|c| c.borrow_mut().user_fg = 0);
            }
        }
    }
    if have_orig {
        if cur_x == last_x && cur_y == last_y {
            unsafe {
                SetCursorPos(orig_x, orig_y);
            }
            flags |= 2;
        }
        BORROW.with(|c| c.borrow_mut().have_orig_cursor = false);
    }
    flags
}

pub fn borrow_release() -> i32 {
    BORROW.with(|c| c.borrow_mut().active = false);
    let (cur_x, cur_y) = cursor_pos();
    let (user_fg, target_fg, have_orig, orig_x, orig_y, last_x, last_y) = BORROW.with(|cell| {
        let s = cell.borrow();
        (
            s.user_fg,
            s.target_fg,
            s.have_orig_cursor,
            s.orig_x,
            s.orig_y,
            s.last_x,
            s.last_y,
        )
    });
    let mut flags = 0;
    if user_fg != 0 {
        let fg = foreground_raw();
        if fg == user_fg {
            flags |= 1;
        } else if fg == 0 || (target_fg != 0 && (fg == target_fg || same_process(fg, target_fg))) {
            if force_foreground(user_fg, true) {
                flags |= 1;
            }
        }
        BORROW.with(|c| c.borrow_mut().user_fg = 0);
    }
    if have_orig {
        if cur_x == last_x && cur_y == last_y {
            unsafe {
                SetCursorPos(orig_x, orig_y);
            }
            flags |= 2;
        }
        BORROW.with(|c| c.borrow_mut().have_orig_cursor = false);
    }
    BORROW.with(|c| {
        let mut s = c.borrow_mut();
        s.target_fg = 0;
        s.hold_restore = false;
    });
    flags
}

pub fn borrow_reset() {
    BORROW.with(|c| {
        *c.borrow_mut() = BorrowState::default();
    });
}

pub fn remember_invoke_foreground() {
    let fg = foreground_raw();
    BORROW.with(|c| {
        let mut s = c.borrow_mut();
        s.invoke_fg = fg;
        s.have_invoke_fg = true;
    });
}

pub fn restore_after_background(target_hwnd: i64) -> bool {
    let (have, orig) = BORROW.with(|c| {
        let mut s = c.borrow_mut();
        if !s.have_invoke_fg {
            return (false, 0);
        }
        s.have_invoke_fg = false;
        (true, s.invoke_fg)
    });
    if !have {
        return false;
    }
    let target = target_hwnd as isize;
    let cur = foreground_raw();
    if orig == 0 || cur == orig {
        return false;
    }
    if has_open_popup(target) {
        return false;
    }
    let is_target = target != 0 && (cur == target || same_process(cur, target));
    if is_target && !has_open_popup(cur) {
        return force_foreground(orig, true);
    }
    false
}

const CLICK_SETTLE_MS: u64 = 4;
const CLICK_HOLD_MS: u64 = 4;
const CLICK_REPEAT_MS: u64 = 20;
const DRAG_SETTLE_MS: u64 = 6;
const DRAG_HOLD_MS: u64 = 8;
const DRAG_STEP_MS: u64 = 4;
const SCROLL_STEP_MS: u64 = 2;

fn click(x: i32, y: i32, right: bool, count: i32) {
    unsafe {
        SetCursorPos(x, y);
    }
    sleep(Duration::from_millis(CLICK_SETTLE_MS));
    let (down, up) = if right {
        (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP)
    } else {
        (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP)
    };
    let count = count.max(1);
    for i in 0..count {
        mouse_event(down, 0);
        sleep(Duration::from_millis(CLICK_HOLD_MS));
        mouse_event(up, 0);
        if i + 1 < count {
            sleep(Duration::from_millis(CLICK_REPEAT_MS));
        }
    }
    remember_cursor();
}

fn drag_path(x1: i32, y1: i32, x2: i32, y2: i32) {
    unsafe {
        SetCursorPos(x1, y1);
    }
    sleep(Duration::from_millis(DRAG_SETTLE_MS));
    mouse_event(MOUSEEVENTF_LEFTDOWN, 0);
    sleep(Duration::from_millis(DRAG_HOLD_MS));
    for i in 1..=14 {
        let x = x1 + (x2 - x1) * i / 14;
        let y = y1 + (y2 - y1) * i / 14;
        unsafe {
            SetCursorPos(x, y);
        }
        sleep(Duration::from_millis(DRAG_STEP_MS));
    }
    sleep(Duration::from_millis(DRAG_HOLD_MS));
    mouse_event(MOUSEEVENTF_LEFTUP, 0);
    remember_cursor();
}

const KEY_CHORD_GAP_MS: u64 = 2;
const KEY_CHORD_REPEAT_MS: u64 = 10;

fn key_chord_ex(vks: &[u16], repeat: i32, hold_ms: i32) {
    let repeat = repeat.max(1);
    for r in 0..repeat {
        let mut pressed: Vec<u16> = Vec::new();
        for vk in vks {
            if key_event(*vk, true) {
                pressed.push(*vk);
            } else {
                break;
            }
            sleep(Duration::from_millis(KEY_CHORD_GAP_MS));
        }
        if hold_ms > 0 {
            sleep(Duration::from_millis(hold_ms as u64));
        }
        // Always release everything already pressed, even if a key-down failed
        // part-way through, so modifiers cannot stay stuck.
        for vk in pressed.iter().rev() {
            let _ = key_event(*vk, false);
            sleep(Duration::from_millis(KEY_CHORD_GAP_MS));
        }
        if r + 1 < repeat {
            sleep(Duration::from_millis(KEY_CHORD_REPEAT_MS));
        }
    }
}

fn next_text_inputs(units: &[u16], cursor: &mut usize, limit: usize) -> Vec<INPUT> {
    let mut inputs = Vec::with_capacity(limit);
    while *cursor < units.len() && inputs.len() + 2 <= limit {
        let c = units[*cursor];
        if c == b'\r' as u16 {
            if *cursor + 1 < units.len() && units[*cursor + 1] == b'\n' as u16 {
                *cursor += 1;
            }
            inputs.push(key_input(VK_RETURN, true));
            inputs.push(key_input(VK_RETURN, false));
        } else if c == b'\n' as u16 {
            inputs.push(key_input(VK_RETURN, true));
            inputs.push(key_input(VK_RETURN, false));
        } else {
            inputs.push(unicode_input(c, true));
            inputs.push(unicode_input(c, false));
        }
        *cursor += 1;
    }
    inputs
}

fn type_text(s: &str) {
    let units: Vec<u16> = s.encode_utf16().collect();
    let mut i = 0usize;
    while i < units.len() {
        let inputs = next_text_inputs(&units, &mut i, TYPE_CHUNK_INPUTS);
        let mut offset = 0usize;
        let mut failures = 0u32;
        while offset < inputs.len() {
            let pending = &inputs[offset..];
            let sent = unsafe {
                SendInput(
                    pending.len() as UINT,
                    pending.as_ptr(),
                    size_of::<INPUT>() as i32,
                )
            } as usize;
            if sent > 0 {
                offset += sent;
                failures = 0;
                continue;
            }
            // SendInput fails when the foreground thread's queue is full or
            // blocks input. Retry just the unsent tail; never resend the
            // successful prefix (that would duplicate text) and never drop
            // the tail while the target is merely slow to drain its queue.
            failures += 1;
            if failures > 100 {
                break;
            }
            sleep(Duration::from_millis(if failures > 20 { 5 } else { 1 }));
        }
        if i < units.len() {
            sleep(Duration::from_millis(1));
        }
    }
}

fn dry(req: &Value) -> bool {
    req.get("dry").and_then(Value::as_bool).unwrap_or(false)
}

fn int_req(req: &Value, key: &str, default: i32) -> i32 {
    req.get(key)
        .and_then(|v| match v {
            Value::Number(n) => n.as_i64(),
            Value::String(s) => s.trim().parse::<i64>().ok(),
            _ => None,
        })
        .map(|n| n.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32)
        .unwrap_or(default)
}

fn has_xy(req: &Value) -> bool {
    req.get("x").map(|v| !v.is_null()).unwrap_or(false)
        && req.get("y").map(|v| !v.is_null()).unwrap_or(false)
}

pub fn move_action(req: &Value) -> Result<Value, String> {
    if dry(req) {
        return Ok(json!(true));
    }
    move_to(int_req(req, "x", 0), int_req(req, "y", 0));
    Ok(json!(true))
}

pub fn click_action(req: &Value) -> Result<Value, String> {
    if dry(req) {
        return Ok(json!(true));
    }
    let right = req.get("right").and_then(Value::as_bool).unwrap_or(false);
    let count = int_req(req, "count", 0);
    let count = if count == 0 { 1 } else { count };
    let (x, y) = if has_xy(req) {
        (int_req(req, "x", 0), int_req(req, "y", 0))
    } else {
        cursor_pos()
    };
    click(x, y, right, count);
    Ok(json!(true))
}

pub fn scroll_action(req: &Value) -> Result<Value, String> {
    if dry(req) {
        return Ok(json!(true));
    }
    if has_xy(req) {
        move_to(int_req(req, "x", 0), int_req(req, "y", 0));
    }
    let dy = int_req(req, "dy", 0);
    let mut left = dy.abs();
    let sign = if dy < 0 { -1i64 } else { 1i64 };
    while left > 0 {
        let step = left.min(120);
        let delta = (-(sign * i64::from(step))) as i32 as u32;
        mouse_event(MOUSEEVENTF_WHEEL, delta);
        left -= step;
        if left > 0 {
            sleep(Duration::from_millis(SCROLL_STEP_MS));
        }
    }
    Ok(json!(true))
}

pub fn press_action(req: &Value) -> Result<Value, String> {
    let mut vks: Vec<u16> = Vec::new();
    if let Some(arr) = req.get("vks").and_then(Value::as_array) {
        for v in arr {
            let n = v.as_i64().unwrap_or(0);
            vks.push((n & 0xFFFF) as u16);
        }
    } else if let Some(n) = req.get("vks").and_then(Value::as_i64) {
        vks.push((n & 0xFFFF) as u16);
    }
    if dry(req) {
        return Ok(json!(true));
    }
    let repeat = int_req(req, "repeat", 0);
    let repeat = if repeat == 0 { 1 } else { repeat };
    let hold = int_req(req, "hold", 0);
    key_chord_ex(&vks, repeat, hold);
    Ok(json!(true))
}

pub fn drag_action(req: &Value) -> Result<Value, String> {
    if dry(req) {
        return Ok(json!(true));
    }
    drag_path(
        int_req(req, "x1", 0),
        int_req(req, "y1", 0),
        int_req(req, "x2", 0),
        int_req(req, "y2", 0),
    );
    Ok(json!(true))
}

pub fn type_action(req: &Value) -> Result<Value, String> {
    if dry(req) {
        return Ok(json!(true));
    }
    let text = req.get("text").and_then(Value::as_str).unwrap_or("");
    type_text(text);
    Ok(json!(true))
}

pub fn activate_action(req: &Value) -> Result<Value, String> {
    let hwnd = req
        .get("hwnd")
        .and_then(|v| match v {
            Value::String(s) => s.trim().parse::<i64>().ok(),
            Value::Number(n) => n.as_i64(),
            _ => None,
        })
        .unwrap_or(0);
    if hwnd == 0 {
        return Ok(json!(false));
    }
    let ok = unsafe { SetForegroundWindow(hwnd as isize as HWND) } != 0;
    Ok(json!(ok))
}

pub fn borrow_begin_action(req: &Value) -> Result<Value, String> {
    let target = req
        .get("targetHwnd")
        .and_then(|v| match v {
            Value::String(s) => s.trim().parse::<i64>().ok(),
            Value::Number(n) => n.as_i64(),
            _ => None,
        })
        .unwrap_or(0);
    let ok = borrow_begin(target);
    Ok(json!({ "ok": ok, "foreground": foreground_raw() as i64 }))
}

pub fn borrow_end_action() -> Result<Value, String> {
    let flags = borrow_end();
    Ok(json!({
        "flags": flags,
        "restoredForeground": (flags & 1) != 0,
        "restoredCursor": (flags & 2) != 0,
        "keptForeground": (flags & 4) != 0,
    }))
}

pub fn borrow_release_action() -> Result<Value, String> {
    let flags = borrow_release();
    Ok(json!({
        "restoredForeground": (flags & 1) != 0,
        "restoredCursor": (flags & 2) != 0,
    }))
}

pub fn borrow_reset_action() -> Result<Value, String> {
    borrow_reset();
    Ok(json!({ "reset": true }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn input_struct_matches_win64_sendinput_size() {
        assert_eq!(size_of::<INPUT>(), 40);
        assert_eq!(size_of::<KEYBDINPUT>(), 24);
        assert_eq!(size_of::<MOUSEINPUT>(), 32);
    }

    #[test]
    fn dry_input_actions_are_noops_and_return_true() {
        for (name, req) in [
            ("move", json!({"dry": true, "x": 1, "y": 2})),
            ("click", json!({"dry": true, "x": 1, "y": 2})),
            ("scroll", json!({"dry": true, "dy": 120})),
            ("press", json!({"dry": true, "vks": [17, 65]})),
            ("drag", json!({"dry": true, "x1": 0, "y1": 0, "x2": 1, "y2": 1})),
            ("type", json!({"dry": true, "text": "hi"})),
        ] {
            let out = match name {
                "move" => move_action(&req).unwrap(),
                "click" => click_action(&req).unwrap(),
                "scroll" => scroll_action(&req).unwrap(),
                "press" => press_action(&req).unwrap(),
                "drag" => drag_action(&req).unwrap(),
                _ => type_action(&req).unwrap(),
            };
            assert_eq!(out, json!(true), "{name}");
        }
    }

    #[test]
    fn text_input_batches_pair_unicode_and_newlines_without_per_char_sleeps() {
        let units: Vec<u16> = "a\r\nb\n\u{1F600}".encode_utf16().collect();
        let mut cursor = 0usize;
        let inputs = next_text_inputs(&units, &mut cursor, TYPE_CHUNK_INPUTS);
        assert_eq!(cursor, units.len());
        assert_eq!(inputs.len(), 12);
        assert_eq!(inputs[0].r#type, INPUT_KEYBOARD);
        let (vk, scan, flags) = unsafe { (inputs[0].u.ki.w_vk, inputs[0].u.ki.w_scan, inputs[0].u.ki.dw_flags) };
        assert_eq!((vk, scan, flags), (0, b'a' as u16, KEYEVENTF_UNICODE));
        let flags = unsafe { inputs[1].u.ki.dw_flags };
        assert_eq!(flags, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP);
        let vk = unsafe { inputs[2].u.ki.w_vk };
        let flags = unsafe { inputs[2].u.ki.dw_flags };
        assert_eq!((vk, flags), (VK_RETURN, 0));
        let flags = unsafe { inputs[3].u.ki.dw_flags };
        assert_eq!(flags, KEYEVENTF_KEYUP);
        let unit = unsafe { inputs[8].u.ki.w_scan };
        assert_eq!(unit, 0xD83D);
    }

    #[test]
    fn text_input_chunks_stop_at_the_event_limit_and_advance_once() {
        let units: Vec<u16> = "x".repeat(200).encode_utf16().collect();
        let mut cursor = 0usize;
        let mut sizes = Vec::new();
        while cursor < units.len() {
            let inputs = next_text_inputs(&units, &mut cursor, TYPE_CHUNK_INPUTS);
            sizes.push(inputs.len());
        }
        assert_eq!(sizes, [vec![128; 3], vec![16]].concat());
        assert_eq!(cursor, 200);
    }

    #[test]
    fn key_chord_timing_stays_fast_but_not_zero() {
        assert!((1..=3).contains(&KEY_CHORD_GAP_MS));
        assert!((5..=15).contains(&KEY_CHORD_REPEAT_MS));
        let worst_repeat = 20u64;
        let keys = 3u64;
        let budget = worst_repeat * (keys * 2 * KEY_CHORD_GAP_MS) + (worst_repeat - 1) * KEY_CHORD_REPEAT_MS;
        assert!(budget <= 450, "repeat=20 chord=3 should stay under 450ms, got {budget}ms");
    }

    #[test]
    fn mouse_timing_stays_fast_but_not_zero() {
        assert!((2..=6).contains(&CLICK_SETTLE_MS));
        assert!((2..=6).contains(&CLICK_HOLD_MS));
        assert!((10..=25).contains(&CLICK_REPEAT_MS));
        let single = CLICK_SETTLE_MS + CLICK_HOLD_MS;
        let triple = CLICK_SETTLE_MS + 3 * CLICK_HOLD_MS + 2 * CLICK_REPEAT_MS;
        assert!(single <= 10, "single click body should stay <= 10ms, got {single}ms");
        assert!(triple <= 80, "triple click body should stay <= 80ms, got {triple}ms");
        assert!((2..=8).contains(&DRAG_SETTLE_MS));
        assert!((4..=12).contains(&DRAG_HOLD_MS));
        assert!((2..=6).contains(&DRAG_STEP_MS));
        let drag = DRAG_SETTLE_MS + 2 * DRAG_HOLD_MS + 14 * DRAG_STEP_MS;
        assert!(drag <= 120, "drag path should stay <= 120ms, got {drag}ms");
        assert!((1..=4).contains(&SCROLL_STEP_MS));
        assert!(4 * SCROLL_STEP_MS <= 16, "5-notch scroll gaps should stay <= 16ms");
    }

    #[test]
    fn borrow_reset_clears_state() {
        borrow_reset();
        assert_eq!(borrow_end(), 0);
        assert_eq!(borrow_release(), 0);
        borrow_reset_action().unwrap();
    }
}