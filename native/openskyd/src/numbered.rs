//! Numbered Set-of-Mark snapshots (`snap` with `numbers: true`): native UIA
//! scan, visibility filtering, stable id assignment, image hashing, optional
//! reuse check, and badge rendering before JPEG encoding.

use crate::capture::{base64_encode, capture_rect_hashed, compute_hashes, encode_jpeg_in_place, resize_rgb, CaptureFrame};
use crate::uia::{scan_uia, UiaItem};
use crate::win::{
    frame_rect, point_visible_from_window, windows_in_rect, MonitorSelection, Rect,
};
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use std::cell::RefCell;
use std::collections::HashMap;
use std::time::{Duration, Instant};

fn fg_hwnd(fg: &Value) -> i64 {
    match fg.get("hwnd") {
        Some(Value::String(s)) => s.trim().parse::<i64>().unwrap_or(0),
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0),
        _ => 0,
    }
}

fn fg_title(fg: &Value) -> String {
    fg.get("title").and_then(Value::as_str).unwrap_or("").to_string()
}

fn value_text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        _ => String::new(),
    }
}

fn rect_from_mon(mon: &MonitorSelection) -> Rect {
    mon.rect
}

pub(crate) fn get_capture_rect(fg: &Value, mode: &str, area: Rect) -> (Rect, &'static str) {
    let ax = area.left;
    let ay = area.top;
    let aw = area.width.max(1);
    let ah = area.height.max(1);
    let full = Rect {
        left: ax,
        top: ay,
        width: aw,
        height: ah,
    };
    let md = mode.to_ascii_lowercase();
    if md != "window" && md != "auto" {
        return (full, "full");
    }
    let hw = fg_hwnd(fg);
    if hw == 0 {
        return (full, "full");
    }
    let fr = frame_rect(hw);
    if fr[2] <= 0 || fr[3] <= 0 {
        return (full, "full");
    }
    let x0 = ax.max(fr[0]);
    let y0 = ay.max(fr[1]);
    let x1 = (ax + aw).min(fr[0] + fr[2]);
    let y1 = (ay + ah).min(fr[1] + fr[3]);
    if (x1 - x0) < 64 || (y1 - y0) < 64 {
        return (full, "full");
    }
    let ratio = f64::from(x1 - x0) * f64::from(y1 - y0) / (f64::from(aw) * f64::from(ah));
    if md == "auto" && (ratio >= 0.78 || ratio < 0.06) {
        return (full, "full");
    }
    (
        Rect {
            left: x0,
            top: y0,
            width: x1 - x0,
            height: y1 - y0,
        },
        "window",
    )
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

fn center_filter(x: i32, y: i32, w: i32, h: i32) -> (i32, i32) {
    let cx = (f64::from(x) + f64::from(w) / 2.0).round_ties_even() as i32;
    let cy = (f64::from(y) + f64::from(h) / 2.0).round_ties_even() as i32;
    (cx, cy)
}

fn center_build(x: i32, y: i32, w: i32, h: i32) -> (i32, i32) {
    let cx = x + (f64::from(w) / 2.0).round_ties_even() as i32;
    let cy = y + (f64::from(h) / 2.0).round_ties_even() as i32;
    (cx, cy)
}

fn filter_visible_items(
    raw: Vec<UiaItem>,
    cap: Rect,
    hwnd: i64,
    multi_owner: bool,
) -> Vec<UiaItem> {
    let mut out = Vec::new();
    let cap_area = f64::from(cap.width) * f64::from(cap.height);
    for mut it in raw {
        if !multi_owner && hwnd != 0 {
            let nlen = utf16_len(&it.name);
            if nlen == 0 || nlen > 48 {
                continue;
            }
            if it.w < 8 || it.h < 8 {
                continue;
            }
            if f64::from(it.w) * f64::from(it.h) > cap_area * 0.8 {
                continue;
            }
            let (cx, cy) = center_filter(it.x, it.y, it.w, it.h);
            if cx < cap.left || cy < cap.top || cx > cap.left + cap.width || cy > cap.top + cap.height {
                continue;
            }
        }
        if hwnd != 0 {
            let (cx, cy) = center_filter(it.x, it.y, it.w, it.h);
            if !point_visible_from_window(hwnd, cx, cy) {
                continue;
            }
        }
        if multi_owner {
            it.window = hwnd;
        }
        out.push(it);
    }
    out
}

fn build_numbered(
    raw: Vec<UiaItem>,
    max_items: usize,
    cap: Rect,
    hwnd: i64,
    prefiltered: bool,
) -> Vec<UiaItem> {
    let mut out: Vec<UiaItem> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    let cap_area = f64::from(cap.width) * f64::from(cap.height);
    for it in raw {
        let name = it.name.clone();
        let (cx, cy) = center_build(it.x, it.y, it.w, it.h);
        if !prefiltered {
            let nlen = utf16_len(&name);
            if nlen == 0 || nlen > 48 {
                continue;
            }
            if it.w < 8 || it.h < 8 {
                continue;
            }
            if f64::from(it.w) * f64::from(it.h) > cap_area * 0.8 {
                continue;
            }
            if cx < cap.left || cy < cap.top || cx > cap.left + cap.width || cy > cap.top + cap.height {
                continue;
            }
        }
        let key = format!(
            "{}@{}:{}",
            name.to_lowercase(),
            (f64::from(cx) / 28.0).round_ties_even() as i64,
            (f64::from(cy) / 28.0).round_ties_even() as i64
        );
        if let Some(&at) = index.get(&key) {
            if !out[at].invoke && it.invoke {
                out[at] = it;
            }
            continue;
        }
        if out.len() >= max_items {
            continue;
        }
        index.insert(key, out.len());
        out.push(it);
    }
    for (ci, it) in out.iter_mut().enumerate() {
        it.id = (ci + 1) as i32;
        if it.window == 0 {
            it.window = hwnd;
        }
    }
    out
}

fn scan_numbered_single(hwnd: i64, max_items: usize, cap: Rect) -> Vec<UiaItem> {
    let mut scan_cap = 64usize.min((max_items + 10).max(12));
    for pass in 0..2 {
        let raw = scan_uia(hwnd, 300, scan_cap, 100);
        let hit_cap = raw.len() >= scan_cap;
        let filtered = filter_visible_items(raw, cap, hwnd, false);
        let res = build_numbered(filtered, max_items, cap, hwnd, true);
        if pass == 1 || res.len() >= max_items || !hit_cap || scan_cap >= 64 {
            return res;
        }
        scan_cap = 64;
    }
    Vec::new()
}

fn scan_multi(fg: i64, extras: &[i64], max_items: usize, cap: Rect) -> Vec<UiaItem> {
    let mut owners: Vec<i64> = vec![fg];
    for h in extras {
        if !owners.contains(h) {
            owners.push(*h);
        }
    }
    let mut groups: Vec<Vec<UiaItem>> = Vec::new();
    for owner in &owners {
        let raw = scan_uia(*owner, 300, 64, 100);
        let filtered = filter_visible_items(raw, cap, *owner, true);
        groups.push(filtered);
    }
    let mut interleaved = Vec::new();
    let mut idx = 0usize;
    loop {
        let mut any = false;
        for g in &groups {
            if idx < g.len() {
                interleaved.push(g[idx].clone());
                any = true;
            }
        }
        if !any {
            break;
        }
        idx += 1;
    }
    build_numbered(interleaved, max_items, cap, fg, false)
}

fn scan_numbered(fg_hw: i64, extra: &[i64], cap: Rect) -> Vec<UiaItem> {
    if extra.is_empty() {
        scan_numbered_single(fg_hw, 30, cap)
    } else {
        scan_multi(fg_hw, extra, 30, cap)
    }
}

fn fg_pid(fg: &Value) -> i64 {
    match fg.get("pid") {
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0),
        Some(Value::String(s)) => s.trim().parse::<i64>().unwrap_or(0),
        _ => 0,
    }
}

fn fg_rect(fg: &Value) -> [i64; 4] {
    let mut out = [0i64; 4];
    if let Some(a) = fg.get("rect").and_then(Value::as_array) {
        for (i, slot) in out.iter_mut().enumerate() {
            *slot = a.get(i).and_then(Value::as_i64).unwrap_or(0);
        }
    }
    out
}

struct PrefetchedUia {
    hwnd: i64,
    pid: i64,
    title: String,
    rect: [i64; 4],
    cap: Rect,
    items: Vec<UiaItem>,
    at: Instant,
}

thread_local! {
    static PREFETCH_UIA: RefCell<Option<PrefetchedUia>> = const { RefCell::new(None) };
}

fn prefetched_matches(p: &PrefetchedUia, fg: &Value, cap: Rect) -> bool {
    p.at.elapsed() <= Duration::from_secs(2)
        && p.hwnd == fg_hwnd(fg)
        && p.pid == fg_pid(fg)
        && p.title == fg_title(fg)
        && p.rect == fg_rect(fg)
        && p.cap == cap
}

fn take_prefetch(fg: &Value, cap: Rect) -> Option<Vec<UiaItem>> {
    PREFETCH_UIA.with(|cell| {
        let mut slot = cell.borrow_mut();
        let fits = slot.as_ref().map(|p| prefetched_matches(p, fg, cap)).unwrap_or(false);
        if fits {
            slot.take().map(|p| p.items)
        } else {
            *slot = None;
            None
        }
    })
}

fn snapshot_plan(req: &Value, fg: &Value, mon: &MonitorSelection) -> (Rect, &'static str, i64, Vec<i64>) {
    let crop_raw = req.get("crop");
    let mut crop_mode = match crop_raw {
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
    let explicit_mon = !mraw.is_empty()
        && !matches!(mraw.as_str(), "auto" | "foreground" | "fg");
    if explicit_mon && crop_mode == "auto" {
        crop_mode = "full";
    }
    let (cap, cap_mode) = get_capture_rect(fg, crop_mode, rect_from_mon(mon));
    let fg_hw = fg_hwnd(fg);
    let skip_primary_extras = if explicit_mon && (mraw == "primary" || mraw == "main") {
        crate::win::resolve_monitor(Some("fg"), fg)
            .map(|m| m.index == mon.index)
            .unwrap_or(false)
    } else {
        false
    };
    let extra: Vec<i64> = if explicit_mon && !skip_primary_extras {
        windows_in_rect(cap.left, cap.top, cap.width, cap.height)
            .into_iter()
            .filter(|h| *h != fg_hw)
            .collect()
    } else {
        Vec::new()
    };
    (cap, cap_mode, fg_hw, extra)
}

pub fn prefetch_uia_action(req: &Value) -> Result<Value, String> {
    let fg = crate::win::foreground_info_current();
    let monitor_raw = match req.get("monitor") {
        Some(Value::String(s)) if !s.trim().is_empty() => Some(s.trim().to_string()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    };
    let mon = crate::win::resolve_monitor(monitor_raw.as_deref(), &fg)?;
    let (cap, _, fg_hw, extra) = snapshot_plan(req, &fg, &mon);
    let items = scan_numbered(fg_hw, &extra, cap);
    let count = items.len();
    PREFETCH_UIA.with(|cell| {
        *cell.borrow_mut() = Some(PrefetchedUia {
            hwnd: fg_hw,
            pid: fg_pid(&fg),
            title: fg_title(&fg),
            rect: fg_rect(&fg),
            cap,
            items,
            at: Instant::now(),
        });
    });
    Ok(json!({ "ok": true, "items": count }))
}

struct PrevItem {
    name: String,
    role: String,
    cx: f64,
    cy: f64,
    id: i32,
}

fn round_key(v: f64, div: f64) -> i64 {
    (v / div).round_ties_even() as i64
}

fn assign_stable_ids(items: &mut [UiaItem], prev: &[Value]) {
    if items.is_empty() {
        return;
    }
    let prev_list: Vec<PrevItem> = prev
        .iter()
        .map(|pv| {
            let name = pv.get("name").and_then(Value::as_str).unwrap_or("").to_lowercase();
            let role = pv.get("role").and_then(Value::as_str).unwrap_or("").to_string();
            let geti = |k: &str| pv.get(k).and_then(Value::as_i64).unwrap_or(0) as i32;
            let x = geti("x");
            let y = geti("y");
            let w = geti("w");
            let h = geti("h");
            PrevItem {
                name,
                role,
                cx: f64::from(x) + f64::from(w) / 2.0,
                cy: f64::from(y) + f64::from(h) / 2.0,
                id: geti("id"),
            }
        })
        .collect();
    if prev_list.is_empty() {
        for (i, it) in items.iter_mut().enumerate() {
            if i < 60 {
                it.id = (i + 1) as i32;
            }
        }
        return;
    }
    let mut by_key: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, p) in prev_list.iter().enumerate() {
        let key = format!(
            "{}|{}|{}|{}",
            p.name,
            p.role,
            round_key(p.cx, 8.0),
            round_key(p.cy, 8.0)
        );
        by_key.entry(key).or_default().push(i);
    }
    let mut name_role: HashMap<(String, String), Vec<usize>> = HashMap::new();
    for (i, p) in prev_list.iter().enumerate() {
        name_role
            .entry((p.name.clone(), p.role.clone()))
            .or_default()
            .push(i);
    }
    let mut taken = vec![false; prev_list.len()];
    let mut used = [false; 61];
    let mut assigned = vec![false; items.len()];
    for (ii, it) in items.iter_mut().enumerate() {
        let iname = it.name.to_lowercase();
        let irole = it.role.clone();
        let icx = f64::from(it.x) + f64::from(it.w) / 2.0;
        let icy = f64::from(it.y) + f64::from(it.h) / 2.0;
        let ik = format!(
            "{}|{}|{}|{}",
            iname,
            irole,
            round_key(icx, 8.0),
            round_key(icy, 8.0)
        );
        let mut best: Option<usize> = None;
        let mut best_d = 1e9f64;
        if let Some(list) = by_key.get(&ik) {
            for &idx in list {
                if !taken[idx] {
                    best = Some(idx);
                    best_d = 0.0;
                    break;
                }
            }
        }
        if best.is_none() {
            if let Some(list) = name_role.get(&(iname, irole)) {
                for &idx in list {
                    if taken[idx] {
                        continue;
                    }
                    let d = (prev_list[idx].cx - icx).abs() + (prev_list[idx].cy - icy).abs();
                    if d <= 32.0 && d < best_d {
                        best = Some(idx);
                        best_d = d;
                    }
                }
            }
        }
        if let Some(b) = best {
            let pid = prev_list[b].id;
            if (1..=60).contains(&pid) && !used[pid as usize] {
                taken[b] = true;
                used[pid as usize] = true;
                it.id = pid;
                assigned[ii] = true;
            }
        }
    }
    let mut next = 1;
    for (ii, it) in items.iter_mut().enumerate() {
        if assigned[ii] {
            continue;
        }
        while next <= 60 && used[next] {
            next += 1;
        }
        if next <= 60 {
            it.id = next as i32;
            used[next] = true;
            next += 1;
        }
    }
}

fn item_signature(items: &[UiaItem]) -> String {
    let mut s = String::new();
    for it in items {
        let flags = format!(
            "{}{}{}{}",
            if it.focused { '1' } else { '0' },
            if it.invoke { '1' } else { '0' },
            if it.settable { '1' } else { '0' },
            if it.sensitive { '1' } else { '0' }
        );
        s.push_str(&format!(
            "{}|{}|{}|{},{},{},{}|{}|{};",
            it.id,
            it.name.to_lowercase(),
            it.role,
            it.x,
            it.y,
            it.w,
            it.h,
            flags,
            it.automation_id
        ));
    }
    let digest = Sha1::digest(s.as_bytes());
    let mut hex = String::with_capacity(40);
    for b in digest {
        hex.push_str(&format!("{b:02x}"));
    }
    hex
}

fn reuse_matches(req: &Value, fg: &Value, mon: &MonitorSelection, cap: Rect, visual: &str, pixel: &str, items_sig: &str, max_edge: i32, quality: u8) -> bool {
    let Some(reuse) = req.get("reuse").filter(|v| v.is_object()) else {
        return false;
    };
    let rc = reuse.get("capture");
    let matches_cap = rc
        .and_then(|c| {
            Some((
                c.get("x")?.as_i64()?,
                c.get("y")?.as_i64()?,
                c.get("w")?.as_i64()?,
                c.get("h")?.as_i64()?,
            ))
        })
        .map(|(x, y, w, h)| {
            x == i64::from(cap.left)
                && y == i64::from(cap.top)
                && w == i64::from(cap.width)
                && h == i64::from(cap.height)
        })
        .unwrap_or(false);
    if !matches_cap {
        return false;
    }
    if pixel.is_empty() || pixel.starts_with("err:") {
        return false;
    }
    let eq = |key: &str, expected: &str| {
        reuse
            .get(key)
            .map(value_text)
            .map(|v| v == expected)
            .unwrap_or(false)
    };
    if !eq("pixelHash", pixel) || !eq("visualHash", visual) || !eq("itemsSig", items_sig) {
        return false;
    }
    if !eq("maxEdge", &max_edge.to_string()) || !eq("quality", &quality.to_string()) {
        return false;
    }
    if !eq("hwnd", &value_text(fg.get("hwnd").unwrap_or(&Value::Null))) {
        return false;
    }
    if !eq("title", &fg_title(fg)) {
        return false;
    }
    let mi = reuse.get("monitorIndex").map(value_text).unwrap_or_default();
    if !mi.is_empty() && mi != mon.index.to_string() {
        return false;
    }
    true
}

const DIGITS: [[u8; 7]; 10] = [
    [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110],
    [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
    [0b01110, 0b10001, 0b00001, 0b00010, 0b00100, 0b01000, 0b11111],
    [0b11110, 0b00001, 0b00001, 0b01110, 0b00001, 0b00001, 0b11110],
    [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010],
    [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110],
    [0b00110, 0b01000, 0b10000, 0b11110, 0b10001, 0b10001, 0b01110],
    [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000],
    [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110],
    [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00010, 0b01100],
];

fn blend_px(rgb: &mut [u8], w: i32, h: i32, x: i32, y: i32, c: [u8; 3], a: f32) {
    if x < 0 || y < 0 || x >= w || y >= h {
        return;
    }
    let i = ((y * w + x) * 3) as usize;
    for k in 0..3 {
        let dst = f32::from(rgb[i + k]);
        rgb[i + k] = (dst * (1.0 - a) + f32::from(c[k]) * a).round().clamp(0.0, 255.0) as u8;
    }
}

fn fill_rect(rgb: &mut [u8], w: i32, h: i32, x: i32, y: i32, rw: i32, rh: i32, c: [u8; 3], a: f32) {
    for yy in y..y + rh {
        for xx in x..x + rw {
            blend_px(rgb, w, h, xx, yy, c, a);
        }
    }
}

fn stroke_rect(rgb: &mut [u8], w: i32, h: i32, x: i32, y: i32, rw: i32, rh: i32, c: [u8; 3], a: f32, thick: i32) {
    fill_rect(rgb, w, h, x, y, rw, thick, c, a);
    fill_rect(rgb, w, h, x, y + rh - thick, rw, thick, c, a);
    fill_rect(rgb, w, h, x, y, thick, rh, c, a);
    fill_rect(rgb, w, h, x + rw - thick, y, thick, rh, c, a);
}

#[derive(Clone, Copy)]
struct Badge {
    id: i32,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}

fn badges_of(items: &[UiaItem]) -> Vec<Badge> {
    items.iter().map(|it| Badge { id: it.id, x: it.x, y: it.y, w: it.w, h: it.h }).collect()
}

fn draw_numbered(rgb: &mut [u8], nw: i32, nh: i32, sx: f64, sy: f64, ox: i32, oy: i32, items: &[Badge]) {
    if items.is_empty() {
        return;
    }
    let font_size = ((nw as f32) / 78.0).clamp(9.0, 15.0);
    let cell = ((font_size / 7.0).round() as i32).max(2);
    let glyph_h = 7 * cell;
    let glyph_w = 5 * cell;
    let box_color = [23u8, 99, 230];
    let white = [255u8, 255, 255];
    for it in items {
        let mut rx = ((f64::from(it.x - ox)) * sx).round_ties_even() as i32;
        let mut ry = ((f64::from(it.y - oy)) * sy).round_ties_even() as i32;
        let mut rw = ((f64::from(it.w) * sx).round_ties_even() as i32).max(2);
        let mut rh = ((f64::from(it.h) * sy).round_ties_even() as i32).max(2);
        rx = rx.clamp(0, (nw - 2).max(0));
        ry = ry.clamp(0, (nh - 2).max(0));
        rw = rw.max(2).min(nw - rx);
        rh = rh.max(2).min(nh - ry);
        stroke_rect(rgb, nw, nh, rx, ry, rw, rh, box_color, 235.0 / 255.0, 2);
        let txt = it.id.to_string();
        let chars: Vec<u32> = txt.chars().filter_map(|c| c.to_digit(10)).collect();
        let gap = cell;
        let digits_w = chars.len() as i32 * glyph_w + (chars.len().saturating_sub(1) as i32) * gap;
        let bw = digits_w + 6;
        let bh = glyph_h + 4;
        let bx = rx.clamp(0, (nw - bw).max(0));
        let by = if ry - bh >= 0 { ry - bh } else { ry };
        fill_rect(rgb, nw, nh, bx, by, bw, bh, box_color, 250.0 / 255.0);
        stroke_rect(rgb, nw, nh, bx, by, bw, bh, white, 1.0, 1);
        let mut dx = bx + 3;
        let dy = by + 2;
        for d in chars {
            let glyph = DIGITS[d as usize];
            for row in 0..7 {
                for col in 0..5 {
                    if (glyph[row] >> (4 - col)) & 1 != 0 {
                        fill_rect(
                            rgb,
                            nw,
                            nh,
                            dx + col as i32 * cell,
                            dy + row as i32 * cell,
                            cell,
                            cell,
                            white,
                            1.0,
                        );
                    }
                }
            }
            dx += glyph_w + gap;
        }
    }
}

fn unstable_probe_requested(defer_unstable: bool, settle_check: bool, settle_diff: Option<&Value>) -> bool {
    defer_unstable
        && settle_check
        && settle_diff
            .map(|diff| !crate::focus_state::settle_diff_stable(diff))
            .unwrap_or(false)
}

pub fn snap_json(
    req: &Value,
    max_edge: i32,
    quality: u8,
    fg: &Value,
    mon: &MonitorSelection,
    prep_ms: u64,
) -> Result<Value, String> {
    let (cap, cap_mode, fg_hw, extra) = snapshot_plan(req, fg, mon);
    // Capture/hash/scale and UIA scanning are independent: the capture worker
    // blocks on DXGI/GDI while the main thread waits on the app's UIA provider,
    // so run them concurrently and join before rendering.
    let (nw, nh) = crate::capture::scaled_size(cap.width.max(1), cap.height.max(1), max_edge);
    let compare_before = req.get("beforeDiff").and_then(Value::as_bool).unwrap_or(false);
    let before_target = if compare_before {
        req.get("beforeTarget").and_then(Value::as_array).filter(|a| a.len() >= 4).map(|a| {
            let val = |i: usize| a.get(i).and_then(Value::as_i64).unwrap_or(0).clamp(i32::MIN as i64, i32::MAX as i64) as i32;
            [val(0), val(1), val(2), val(3)]
        })
    } else {
        None
    };
    let settle_check = req.get("settleCheck").and_then(Value::as_bool).unwrap_or(false);
    let use_prefetch = req.get("usePrefetch").and_then(Value::as_bool).unwrap_or(false);
    let defer_unstable = req.get("deferUnstable").and_then(Value::as_bool).unwrap_or(false);
    let prefetched = if use_prefetch { take_prefetch(fg, cap) } else { None };
    let prefetch_ready = prefetched.is_some();
    struct CapturedSnapshot {
        scaled_rgb: Vec<u8>,
        deferred_frame: Option<CaptureFrame>,
        visual_hash: String,
        pixel_hash: String,
        before_diff: Option<Value>,
        settle_diff: Option<Value>,
        hash_ms: u64,
        capture_ms: u64,
        settle_ms: u64,
        hash_compute_ms: u64,
        scale_ms: u64,
        worker_ms: u64,
        probe: bool,
    }
    let (items, uia_ms, uia_prefetched, captured) = std::thread::scope(|scope| -> Result<(Vec<UiaItem>, u64, bool, CapturedSnapshot), String> {
        let capture_worker = scope.spawn(|| -> Result<CapturedSnapshot, String> {
            let worker_start = Instant::now();
            let hash_start = Instant::now();
            let capture_start = Instant::now();
            let adopted = if req
                .get("reuseSample")
                .and_then(Value::as_bool)
                .unwrap_or(false)
                && crate::settle::owner_matches_current(fg)
            {
                crate::settle::adopt_frame(cap)
            } else {
                None
            };
            let (frame, mut pre_hashes) = match adopted {
                Some(frame) => (frame, None),
                None => {
                    let (frame, hashes) = capture_rect_hashed(cap)?;
                    (frame, Some(hashes))
                }
            };
            let capture_ms = capture_start.elapsed().as_millis() as u64;
            let cap_rect = Rect { left: cap.left, top: cap.top, width: cap.width, height: cap.height };
            let settle_start = Instant::now();
            let settle_diff = if settle_check {
                crate::focus_state::diff_capture_settle(&frame, cap_rect)
            } else {
                None
            };
            let settle_ms = settle_start.elapsed().as_millis() as u64;
            if unstable_probe_requested(defer_unstable, settle_check, settle_diff.as_ref()) {
                let worker_ms = worker_start.elapsed().as_millis() as u64;
                return Ok(CapturedSnapshot {
                    scaled_rgb: Vec::new(),
                    deferred_frame: None,
                    visual_hash: String::new(),
                    pixel_hash: String::new(),
                    before_diff: None,
                    settle_diff,
                    hash_ms: 0,
                    capture_ms,
                    settle_ms,
                    hash_compute_ms: 0,
                    scale_ms: 0,
                    worker_ms,
                    probe: true,
                });
            }
            let pre_stable = prefetch_ready
                && settle_diff.as_ref().map(crate::focus_state::settle_diff_stable).unwrap_or(false);
            if pre_stable {
                // Prefetch may be used together with a matching `reuse` request;
                // defer the scale/render work until after the caller has checked
                // `unchanged` so stable frames skip both passes.
                let hash_compute_start = Instant::now();
                let (visual_hash, pixel_hash) = match pre_hashes.take() {
                    Some(hashes) => hashes,
                    None => compute_hashes(&frame),
                };
                let before_diff = if compare_before {
                    crate::focus_state::diff_capture_before(&frame, cap_rect, before_target)
                } else {
                    None
                };
                let hash_compute_ms = hash_compute_start.elapsed().as_millis() as u64;
                let hash_ms = hash_start.elapsed().as_millis() as u64;
                let worker_ms = worker_start.elapsed().as_millis() as u64;
                return Ok(CapturedSnapshot {
                    scaled_rgb: Vec::new(),
                    deferred_frame: Some(frame),
                    visual_hash,
                    pixel_hash,
                    before_diff,
                    settle_diff,
                    hash_ms,
                    capture_ms,
                    settle_ms,
                    hash_compute_ms,
                    scale_ms: 0,
                    worker_ms,
                    probe: false,
                });
            }
            let hash_compute_start = Instant::now();
            let (visual_hash, pixel_hash) = match pre_hashes.take() {
                Some(hashes) => hashes,
                None => compute_hashes(&frame),
            };
            let before_diff = if compare_before {
                crate::focus_state::diff_capture_before(&frame, cap_rect, before_target)
            } else {
                None
            };
            let hash_compute_ms = hash_compute_start.elapsed().as_millis() as u64;
            let hash_ms = hash_start.elapsed().as_millis() as u64;
            let resize_start = Instant::now();
            let scaled_rgb = resize_rgb(
                &frame.rgb,
                frame.width,
                frame.height,
                nw as usize,
                nh as usize,
            );
            let scale_ms = resize_start.elapsed().as_millis() as u64;
            let worker_ms = worker_start.elapsed().as_millis() as u64;
            Ok(CapturedSnapshot {
                scaled_rgb,
                deferred_frame: None,
                visual_hash,
                pixel_hash,
                before_diff,
                settle_diff,
                hash_ms,
                capture_ms,
                settle_ms,
                hash_compute_ms,
                scale_ms,
                worker_ms,
                probe: false,
            })
        });
        let uia_start = Instant::now();
        let prev: Vec<Value> = req
            .get("prevItems")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if let Some(items) = prefetched {
            let captured = capture_worker
                .join()
                .map_err(|_| "capture worker panicked".to_string())??;
            if captured.probe {
                return Ok((Vec::new(), 0, false, captured));
            }
            let stable = captured
                .settle_diff
                .as_ref()
                .map(crate::focus_state::settle_diff_stable)
                .unwrap_or(false);
            let uia_start = Instant::now();
            let (mut items, used_prefetch) = if stable {
                (items, true)
            } else {
                (scan_numbered(fg_hw, &extra, cap), false)
            };
            assign_stable_ids(&mut items, &prev);
            crate::uia::register_handles(&mut items);
            let uia_ms = uia_start.elapsed().as_millis() as u64;
            return Ok((items, uia_ms, used_prefetch, captured));
        }
        if defer_unstable {
            let captured = capture_worker
                .join()
                .map_err(|_| "capture worker panicked".to_string())??;
            if captured.probe {
                return Ok((Vec::new(), 0, false, captured));
            }
            let uia_start = Instant::now();
            let mut items = scan_numbered(fg_hw, &extra, cap);
            assign_stable_ids(&mut items, &prev);
            crate::uia::register_handles(&mut items);
            let uia_ms = uia_start.elapsed().as_millis() as u64;
            return Ok((items, uia_ms, false, captured));
        }
        let mut items = scan_numbered(fg_hw, &extra, cap);
        assign_stable_ids(&mut items, &prev);
        crate::uia::register_handles(&mut items);
        let uia_ms = uia_start.elapsed().as_millis() as u64;
        let captured = capture_worker
            .join()
            .map_err(|_| "capture worker panicked".to_string())??;
        Ok((items, uia_ms, false, captured))
    })?;
    let CapturedSnapshot {
        scaled_rgb,
        deferred_frame,
        visual_hash,
        pixel_hash,
        before_diff,
        settle_diff,
        hash_ms,
        capture_ms,
        settle_ms,
        hash_compute_ms,
        mut scale_ms,
        mut worker_ms,
        probe,
    } = captured;
    if probe {
        let mut out = json!({
            "settleProbe": true,
            "settleDiff": settle_diff.unwrap_or(Value::Null),
            "bytes": 0,
            "capture": {
                "x": cap.left,
                "y": cap.top,
                "w": cap.width,
                "h": cap.height,
                "mode": cap_mode,
            },
            "foreground": fg.clone(),
        });
        if req.get("timings").and_then(Value::as_bool).unwrap_or(false) {
            out["timings"] = json!({
                "prep": prep_ms,
                "uia": uia_ms,
                "uiaPrefetched": false,
                "hash": hash_ms,
                "capture": capture_ms,
                "settle": settle_ms,
                "hashCompute": hash_compute_ms,
                "scale": scale_ms,
                "worker": worker_ms,
                "render": 0,
                "probe": 1,
            });
        }
        return Ok(out);
    }
    let items_sig = item_signature(&items);

    let unchanged = reuse_matches(
        req,
        fg,
        mon,
        cap,
        &visual_hash,
        &pixel_hash,
        &items_sig,
        max_edge,
        quality,
    );
    let (jpeg_b64, jpeg_bytes, render_ms) = if unchanged {
        (String::new(), 0usize, 0u64)
    } else if let Some(frame) = deferred_frame {
        let resize_start = Instant::now();
        let mut rgb = resize_rgb(
            &frame.rgb,
            frame.width,
            frame.height,
            nw as usize,
            nh as usize,
        );
        scale_ms = resize_start.elapsed().as_millis() as u64;
        let render_start = Instant::now();
        let sx = f64::from(nw) / cap.width.max(1) as f64;
        let sy = f64::from(nh) / cap.height.max(1) as f64;
        draw_numbered(&mut rgb, nw, nh, sx, sy, cap.left, cap.top, &badges_of(&items));
        let jpeg = encode_jpeg_in_place(&mut rgb, nw as usize, nh as usize, quality)?;
        let b64 = base64_encode(&jpeg);
        let render_ms = render_start.elapsed().as_millis() as u64;
        worker_ms += scale_ms + render_ms;
        (b64, jpeg.len(), render_ms)
    } else {
        let render_start = Instant::now();
        let mut rgb = scaled_rgb;
        let sx = f64::from(nw) / cap.width.max(1) as f64;
        let sy = f64::from(nh) / cap.height.max(1) as f64;
        draw_numbered(&mut rgb, nw, nh, sx, sy, cap.left, cap.top, &badges_of(&items));
        let jpeg = encode_jpeg_in_place(&mut rgb, nw as usize, nh as usize, quality)?;
        let b64 = base64_encode(&jpeg);
        (b64, jpeg.len(), render_start.elapsed().as_millis() as u64)
    };

    let items_json: Vec<Value> = items.iter().map(UiaItem::to_numbered_json).collect();
    let mut out = json!({
        "jpeg": jpeg_b64,
        "bytes": jpeg_bytes,
        "unchanged": unchanged,
        "items": items_json,
        "itemsSig": items_sig,
        "visualHash": visual_hash,
        "pixelHash": pixel_hash,
        "capture": {
            "x": cap.left,
            "y": cap.top,
            "w": cap.width,
            "h": cap.height,
            "mode": cap_mode,
        },
        "screen": crate::win::primary_rect().json(),
        "monitor": mon.monitor_json(),
        "monitors": mon.monitors_json(),
        "virtualScreen": crate::win::virtual_screen_rect().json(),
        "scaled": { "width": nw, "height": nh },
        "foreground": fg.clone(),
    });
    if let Some(diff) = before_diff {
        out["beforeDiff"] = diff;
    }
    if let Some(diff) = settle_diff {
        out["settleDiff"] = diff;
    }
    if req.get("timings").and_then(Value::as_bool).unwrap_or(false) {
        out["timings"] = json!({
            "prep": prep_ms,
            "uia": uia_ms,
            "uiaPrefetched": uia_prefetched,
            "hash": hash_ms,
            "capture": capture_ms,
            "settle": settle_ms,
            "hashCompute": hash_compute_ms,
            "scale": scale_ms,
            "worker": worker_ms,
            "render": render_ms,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capture::{FNV0, FNV_P};

    fn mk(name: &str, role: &str, x: i32, y: i32) -> UiaItem {
        UiaItem {
            id: 0,
            iid: None,
            element: None,
            name: name.to_string(),
            role: role.to_string(),
            focused: false,
            x,
            y,
            w: 80,
            h: 30,
            invoke: true,
            settable: false,
            value_empty: false,
            action: "invoke",
            sensitive: false,
            is_password: false,
            automation_id: String::new(),
            window: 1,
        }
    }

    #[test]
    fn prefetched_uia_matches_only_same_foreground_rect_and_cap() {
        let fg = json!({ "hwnd": "100", "pid": 7, "title": "Doc", "rect": [0, 0, 100, 80] });
        let cap = Rect { left: 0, top: 0, width: 100, height: 80 };
        let p = PrefetchedUia {
            hwnd: 100, pid: 7, title: "Doc".to_string(), rect: [0, 0, 100, 80],
            cap, items: vec![mk("OK", "button", 10, 10)], at: Instant::now(),
        };
        assert!(prefetched_matches(&p, &fg, cap));
        assert!(!prefetched_matches(&p, &json!({ "hwnd": "100", "pid": 7, "title": "Other", "rect": [0, 0, 100, 80] }), cap));
        assert!(!prefetched_matches(&p, &json!({ "hwnd": "101", "pid": 7, "title": "Doc", "rect": [0, 0, 100, 80] }), cap));
        assert!(!prefetched_matches(&p, &json!({ "hwnd": "100", "pid": 7, "title": "Doc", "rect": [1, 0, 100, 80] }), cap));
        assert!(!prefetched_matches(&p, &fg, Rect { left: 0, top: 0, width: 101, height: 80 }));
    }

    #[test]
    fn stable_ids_keep_previous_numbers_and_assign_lowest_free() {
        let mut items = vec![mk("Send", "button", 100, 100), mk("Cancel", "button", 400, 300)];
        let prev = vec![json!({"id": 7, "name": "send", "role": "button", "x": 102, "y": 100, "w": 80, "h": 30})];
        assign_stable_ids(&mut items, &prev);
        assert_eq!(items[0].id, 7);
        assert_eq!(items[1].id, 1);
    }

    #[test]
    fn build_numbered_dedupes_by_label_and_cell() {
        let cap = Rect { left: 0, top: 0, width: 1000, height: 800 };
        let mut a = mk("OK", "button", 100, 100);
        a.invoke = false;
        let mut b = mk("ok", "button", 104, 104);
        b.invoke = true;
        let c = mk("Other", "button", 500, 500);
        let out = build_numbered(vec![a, b, c], 30, cap, 1, false);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].name, "ok");
        assert!(out[0].invoke);
        assert_eq!(out[1].id, 2);
    }

    #[test]
    fn signature_is_stable_sha1_hex() {
        let items = vec![mk("OK", "button", 10, 20)];
        let sig = item_signature(&items);
        assert_eq!(sig.len(), 40);
        assert!(sig.chars().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(sig, item_signature(&items));
    }

    #[test]
    fn reuse_matches_requires_all_snapshot_metadata() {
        let mon = MonitorSelection {
            rect: Rect { left: 0, top: 0, width: 800, height: 600 },
            index: 1,
            name: "\\\\.\\DISPLAY1".to_string(),
            primary: true,
            mode: "monitor",
            monitors: Vec::new(),
        };
        let fg = json!({ "hwnd": "123", "title": "Demo" });
        let cap = Rect { left: 0, top: 0, width: 800, height: 600 };
        let reuse = json!({
            "hwnd": "123",
            "title": "Demo",
            "capture": { "x": 0, "y": 0, "w": 800, "h": 600 },
            "visualHash": "v1",
            "pixelHash": "p1-800x600",
            "itemsSig": "s1",
            "maxEdge": 1024,
            "quality": 68,
            "monitorIndex": 1
        });
        let req = json!({ "reuse": reuse });
        assert!(reuse_matches(&req, &fg, &mon, cap, "v1", "p1-800x600", "s1", 1024, 68));
        assert!(!reuse_matches(&req, &fg, &mon, cap, "v2", "p1-800x600", "s1", 1024, 68));
        assert!(!reuse_matches(&req, &fg, &mon, cap, "v1", "p1-800x600", "s2", 1024, 68));
        assert!(!reuse_matches(&req, &fg, &mon, cap, "v1", "p1-800x600", "s1", 1024, 50));
    }

    #[test]
    fn hashes_are_deterministic_for_the_same_frame() {
        let frame = crate::capture::CaptureFrame {
            rgb: std::sync::Arc::new(vec![120u8; 64 * 48 * 3]),
            width: 64,
            height: 48,
        };
        let a = compute_hashes(&frame);
        let b = compute_hashes(&frame);
        assert_eq!(a, b);
        assert_eq!(a.1, format!("{}-64x48", a.1.split('-').next().unwrap()));
    }

    #[test]
    fn optimized_hashes_match_the_row_staged_reference_for_odd_widths() {
        fn reference(frame: &crate::capture::CaptureFrame) -> (String, String) {
            let w = frame.width;
            let h = frame.height;
            let mut eh = FNV0;
            let mut row = vec![0u8; w * 3];
            for y in 0..h {
                let src = &frame.rgb[y * w * 3..(y + 1) * w * 3];
                for x in 0..w {
                    row[x * 3] = src[x * 3 + 2];
                    row[x * 3 + 1] = src[x * 3 + 1];
                    row[x * 3 + 2] = src[x * 3];
                }
                let words = row.len() / 8;
                for k in 0..words {
                    let mut arr = [0u8; 8];
                    arr.copy_from_slice(&row[k * 8..k * 8 + 8]);
                    eh ^= u64::from_le_bytes(arr);
                    eh = eh.wrapping_mul(FNV_P);
                }
                for &b in &row[words * 8..] {
                    eh ^= u64::from(b);
                    eh = eh.wrapping_mul(FNV_P);
                }
            }
            let mut vh = FNV0;
            const GW: usize = 48;
            const GH: usize = 27;
            let mut sums = [0i64; GW];
            let mut ns = [0i64; GW];
            for gy in 0..GH {
                let y0 = gy * h / GH;
                let mut y1 = (gy + 1) * h / GH;
                if y1 <= y0 {
                    y1 = y0 + 1;
                }
                if y1 > h {
                    y1 = h;
                }
                let step_y = ((y1 - y0) / 6).max(1);
                sums.fill(0);
                ns.fill(0);
                let mut y = y0;
                while y < y1 {
                    for gx in 0..GW {
                        let x0 = gx * w / GW;
                        let mut x1 = (gx + 1) * w / GW;
                        if x1 <= x0 {
                            x1 = x0 + 1;
                        }
                        if x1 > w {
                            x1 = w;
                        }
                        let step_x = ((x1 - x0) / 6).max(1);
                        let mut xx = x0;
                        while xx < x1 {
                            let i = (y * w + xx) * 3;
                            let r = i64::from(frame.rgb[i]);
                            let g = i64::from(frame.rgb[i + 1]);
                            let b = i64::from(frame.rgb[i + 2]);
                            sums[gx] += r * 3 + g * 6 + b;
                            ns[gx] += 1;
                            xx += step_x;
                        }
                    }
                    y += step_y;
                }
                for gx in 0..GW {
                    let q = if ns[gx] > 0 { ((sums[gx] / ns[gx]) / 24) as u8 } else { 0 };
                    vh ^= u64::from(q);
                    vh = vh.wrapping_mul(FNV_P);
                }
            }
            (format!("{vh:016x}"), format!("{eh:016x}-{w}x{h}"))
        }
        for &(w, h) in &[(1, 1), (3, 2), (5, 7), (7, 3), (8, 4), (11, 5), (17, 9), (64, 48), (320, 5), (2880, 4)] {
            let rgb = (0..w * h * 3)
                .map(|i| ((i * 37 + (i / 3) * 11 + (i / 7) * 53) % 251) as u8)
                .collect();
            let frame = crate::capture::CaptureFrame { rgb: std::sync::Arc::new(rgb), width: w, height: h };
            assert_eq!(compute_hashes(&frame), reference(&frame), "hash mismatch at {w}x{h}");
        }
    }

    #[test]
    fn unstable_probe_requires_defer_check_and_unstable_diff() {
        let unstable = json!({ "mismatch": false, "changed": 5000, "total": 800000 });
        let stable = json!({ "mismatch": false, "changed": 10, "total": 800000 });
        let mismatch = json!({ "mismatch": true, "changed": 1, "total": 1 });
        assert!(unstable_probe_requested(true, true, Some(&unstable)));
        assert!(unstable_probe_requested(true, true, Some(&mismatch)));
        assert!(!unstable_probe_requested(false, true, Some(&unstable)));
        assert!(!unstable_probe_requested(true, false, Some(&unstable)));
        assert!(!unstable_probe_requested(true, true, Some(&stable)));
        assert!(!unstable_probe_requested(true, true, None));
    }

    #[test]
    fn numbered_snap_on_desktop_returns_uia_items_and_jpeg() {
        let fg = crate::win::foreground_info_current();
        let mon = crate::win::resolve_monitor(None, &fg).expect("monitor");
        let req = json!({ "numbers": true, "maxEdge": 160, "quality": 60, "crop": "full" });
        let out = snap_json(&req, 160, 60, &fg, &mon, 0).expect("numbered snapshot");
        assert!(out["items"].is_array());
        assert_eq!(out["itemsSig"].as_str().unwrap().len(), 40);
        assert_eq!(out["visualHash"].as_str().unwrap().len(), 16);
        assert!(out["pixelHash"].as_str().unwrap().contains("x"));
        assert_eq!(out["capture"]["mode"], "full");
        assert!(out["jpeg"].as_str().unwrap().starts_with("/9j/"));
        assert!(out["scaled"]["width"].as_i64().unwrap() <= 160);
    }
}