//! Native `settleSample` action and settle-frame handoff for numbered snapshots.
//!
//! Mirrors the PowerShell host's `SettleSample` FNV sample plus the
//! `SnapAdoptSample` reuse path (5s TTL, foreground-owner validation, crop
//! containment).

use crate::capture::{capture_rect, capture_rect_warm_cache, CaptureFrame};
use crate::win::{
    clamp_to_virtual, foreground_info_current, resolve_monitor, Rect,
};
use serde_json::{json, Value};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

struct Owner {
    hwnd: String,
    pid: i64,
    process: String,
    rect: String,
    dpi: i64,
}

struct SettleStore {
    owner: Option<Owner>,
    rect: Option<Rect>,
    frame: Option<CaptureFrame>,
    at: Option<Instant>,
    valid: bool,
}

static STORE: OnceLock<Mutex<SettleStore>> = OnceLock::new();

fn store() -> &'static Mutex<SettleStore> {
    STORE.get_or_init(|| {
        Mutex::new(SettleStore {
            owner: None,
            rect: None,
            frame: None,
            at: None,
            valid: false,
        })
    })
}

fn value_i64(v: &Value) -> i64 {
    match v {
        Value::Number(n) => n.as_i64().unwrap_or(0),
        Value::String(s) => s.trim().parse::<i64>().unwrap_or(0),
        Value::Bool(b) => {
            if *b {
                1
            } else {
                0
            }
        }
        _ => 0,
    }
}

fn owner_from_fg(fg: &Value) -> Owner {
    let hwnd = match fg.get("hwnd") {
        Some(Value::String(s)) => s.clone(),
        Some(v) => value_i64(v).to_string(),
        None => "0".to_string(),
    };
    let rect = fg
        .get("rect")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .map(|v| value_i64(v).to_string())
                .collect::<Vec<_>>()
                .join(",")
        })
        .unwrap_or_else(|| "0,0,0,0".to_string());
    Owner {
        hwnd,
        pid: value_i64(fg.get("pid").unwrap_or(&Value::Null)),
        process: fg
            .get("process")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        rect,
        dpi: value_i64(fg.get("dpi").unwrap_or(&Value::Null)),
    }
}

fn owner_matches(owner: &Owner, fg: &Value) -> bool {
    let cur = owner_from_fg(fg);
    cur.hwnd == owner.hwnd
        && cur.pid == owner.pid
        && cur.process == owner.process
        && cur.rect == owner.rect
        && cur.dpi == owner.dpi
}

fn rect_string(rect: &Rect) -> String {
    format!(
        "{{X={},Y={},Width={},Height={}}}",
        rect.left, rect.top, rect.width, rect.height
    )
}

fn fnv_sample(frame: &CaptureFrame) -> u64 {
    let w = frame.width;
    let h = frame.height;
    let gw = w.min(480);
    let gh = h.min(320);
    if gw == 0 || gh == 0 {
        return 1469598103934665603u64;
    }
    let mut v: u64 = 1_469_598_103_934_665_603;
    const P: u64 = 1_099_511_628_211;
    let cols: Vec<usize> = (0..gw)
        .map(|i| ((i as u64 * w as u64 / gw as u64) as usize) * 3)
        .collect();
    let row_bytes = w * 3;
    for j in 0..gh {
        let sy = (j as u64 * h as u64 / gh as u64) as usize;
        let row = sy * row_bytes;
        for &col in &cols {
            let off = row + col;
            // DIB order is B,G,R; capture_rect stores R,G,B.
            v ^= frame.rgb[off + 2] as u64;
            v = v.wrapping_mul(P);
            v ^= frame.rgb[off + 1] as u64;
            v = v.wrapping_mul(P);
            v ^= frame.rgb[off] as u64;
            v = v.wrapping_mul(P);
        }
    }
    v
}

fn crop_mode(req: &Value) -> (&'static str, bool, String) {
    let mut mode = match req.get("crop") {
        Some(Value::String(s)) if s == "full" => "full",
        Some(Value::Bool(false)) => "full",
        Some(Value::String(s)) if s == "window" => "window",
        _ => "auto",
    };
    let mraw = match req.get("monitor") {
        Some(Value::String(s)) => s.trim().to_ascii_lowercase(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    };
    let explicit_mon = !mraw.is_empty() && !matches!(mraw.as_str(), "auto" | "foreground" | "fg");
    if explicit_mon && mode == "auto" {
        mode = "full";
    }
    (mode, explicit_mon, mraw)
}

fn capture_sample(req: &Value, warm_cache: bool) -> Result<(Value, Rect, CaptureFrame), String> {
    let fg = foreground_info_current();
    let mon_raw = match req.get("monitor") {
        Some(Value::String(s)) if !s.trim().is_empty() => Some(s.trim().to_string()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    };
    let mon = resolve_monitor(mon_raw.as_deref(), &fg)?;
    let mut area = mon.rect;
    let crop_truthy = match req.get("crop") {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0) != 0,
        _ => false,
    };
    if crop_truthy {
        let (mode, _, _) = crop_mode(req);
        let (cap, _) = crate::numbered::get_capture_rect(&fg, mode, mon.rect);
        area = cap;
    }
    let rect = clamp_to_virtual(area.left, area.top, area.width, area.height);
    let frame = if warm_cache {
        capture_rect_warm_cache(rect)?
    } else {
        capture_rect(rect)?
    };
    Ok((fg, rect, frame))
}

fn sample_line(fg: &Value, rect: &Rect, frame: &CaptureFrame) -> String {
    let hash = fnv_sample(frame);
    let line = format!("{}:{:016x}", rect_string(rect), hash);
    format!("{}:{}", value_i64(fg.get("hwnd").unwrap_or(&Value::Null)), line)
}

pub fn settle_sample_action(req: &Value) -> Result<Value, String> {
    let (fg, rect, frame) = capture_sample(req, false)?;
    let out = sample_line(&fg, &rect, &frame);
    if let Ok(mut guard) = store().lock() {
        guard.owner = Some(owner_from_fg(&fg));
        guard.rect = Some(rect);
        guard.frame = Some(frame);
        guard.at = Some(Instant::now());
        guard.valid = true;
    }
    Ok(json!(out))
}

/// Native-only baseline for the tolerance settle path: capture the sample rect
/// once and publish it as the pixel mark instead of capturing it twice
/// (settleSample + markScreen). Does not touch the settle sample store.
/// Warms the DXGI full-frame cache so a static post-settle snapshot shares the
/// mark's exact buffer and skips both repacking and the settle pixel diff.
pub fn mark_sample_action(req: &Value) -> Result<Value, String> {
    let (fg, rect, frame) = capture_sample(req, true)?;
    let out = sample_line(&fg, &rect, &frame);
    crate::focus_state::publish_mark(rect, frame);
    Ok(json!(out))
}

pub fn invalidate() {
    if let Ok(mut guard) = store().lock() {
        guard.valid = false;
    }
}

pub fn owner_matches_current(fg: &Value) -> bool {
    match store().lock() {
        Ok(guard) => guard
            .owner
            .as_ref()
            .map(|o| owner_matches(o, fg))
            .unwrap_or(false),
        Err(_) => false,
    }
}

/// Adopts the last settle frame when it still covers `cap` and is within the
/// 5s TTL. A successful adoption invalidates the sample, matching
/// `SnapAdoptSample`.
pub fn adopt_frame(cap: Rect) -> Option<CaptureFrame> {
    let mut guard = store().lock().ok()?;
    if !guard.valid {
        return None;
    }
    let frame = guard.frame.as_ref()?;
    let base = guard.rect?;
    let at = guard.at?;
    let age = at.elapsed();
    if age > Duration::from_secs(5) {
        guard.valid = false;
        return None;
    }
    let r = clamp_to_virtual(cap.left, cap.top, cap.width, cap.height);
    if r.width < 1 || r.height < 1 {
        return None;
    }
    if r.left < base.left
        || r.top < base.top
        || r.left + r.width > base.left + base.width as i32
        || r.top + r.height > base.top + base.height as i32
    {
        return None;
    }
    let out = if r.left == base.left
        && r.top == base.top
        && r.width == base.width
        && r.height == base.height
    {
        CaptureFrame {
            rgb: frame.rgb.clone(),
            width: frame.width,
            height: frame.height,
        }
    } else {
        let w = r.width as usize;
        let h = r.height as usize;
        let base_w = frame.width;
        let dx = (r.left - base.left) as usize;
        let dy = (r.top - base.top) as usize;
        let mut rgb = vec![0u8; w * h * 3];
        for row in 0..h {
            let src = ((dy + row) * base_w + dx) * 3;
            let dst = row * w * 3;
            rgb[dst..dst + w * 3].copy_from_slice(&frame.rgb[src..src + w * 3]);
        }
        CaptureFrame {
            rgb: std::sync::Arc::new(rgb),
            width: w,
            height: h,
        }
    };
    guard.valid = false;
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fnv_sample_is_deterministic_bgr_order() {
        let frame = CaptureFrame {
            rgb: std::sync::Arc::new(vec![10, 20, 30]),
            width: 1,
            height: 1,
        };
        let v = fnv_sample(&frame);
        let mut expect: u64 = 1_469_598_103_934_665_603;
        for b in [30u8, 20, 10] {
            expect ^= b as u64;
            expect = expect.wrapping_mul(1_099_511_628_211);
        }
        assert_eq!(v, expect);
        assert_eq!(rect_string(&Rect { left: 1, top: 2, width: 3, height: 4 }), "{X=1,Y=2,Width=3,Height=4}");
    }
}