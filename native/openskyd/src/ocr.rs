//! Native Windows.Media.Ocr support for the `ocr` action.
//!
//! Matches `Ocr-Screen` from scripts/host/capture.ps1: capture the requested
//! desktop rect (or primary screen), downscale to `maxEdge`, decode with
//! BitmapDecoder, recognize with OcrEngine, and map line bounding boxes back to
//! desktop coordinates.

use crate::capture::{capture_rect, resize_rgb, save_png_rgb};
use crate::win::{foreground_info_current, primary_rect, resolve_monitor, Rect};
use serde_json::{json, Value};
use std::cell::RefCell;
use windows::core::HSTRING;
use windows::Globalization::Language;
use windows::Graphics::Imaging::BitmapDecoder;
use windows::Media::Ocr::{OcrEngine, OcrResult};
use windows::Storage::{FileAccessMode, StorageFile};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct OcrRect {
    left: i32,
    top: i32,
    width: i32,
    height: i32,
}

fn value_to_i32(v: &Value) -> i32 {
    match v {
        Value::Number(n) => n
            .as_i64()
            .or_else(|| n.as_f64().map(|f| f.round() as i64))
            .map(|x| x.clamp(i32::MIN as i64, i32::MAX as i64) as i32)
            .unwrap_or(0),
        Value::String(s) => s.trim().parse::<i32>().unwrap_or(0),
        Value::Bool(b) => i32::from(*b),
        _ => 0,
    }
}

fn parse_rect_value(v: &Value) -> Option<OcrRect> {
    if let Some(arr) = v.as_array() {
        if arr.len() < 4 {
            return None;
        }
        return Some(OcrRect {
            left: value_to_i32(&arr[0]),
            top: value_to_i32(&arr[1]),
            width: value_to_i32(&arr[2]),
            height: value_to_i32(&arr[3]),
        });
    }
    if let Some(obj) = v.as_object() {
        let left = obj.get("left").filter(|x| !x.is_null());
        let top = obj.get("top").filter(|x| !x.is_null());
        let x = obj.get("x").filter(|x| !x.is_null());
        let y = obj.get("y").filter(|x| !x.is_null());
        if let (Some(l), Some(t)) = (left, top) {
            return Some(OcrRect {
                left: value_to_i32(l),
                top: value_to_i32(t),
                width: obj.get("width").map(value_to_i32).unwrap_or(0),
                height: obj.get("height").map(value_to_i32).unwrap_or(0),
            });
        }
        if let (Some(x), Some(y)) = (x, y) {
            return Some(OcrRect {
                left: value_to_i32(x),
                top: value_to_i32(y),
                width: obj.get("width").map(value_to_i32).unwrap_or(0),
                height: obj.get("height").map(value_to_i32).unwrap_or(0),
            });
        }
    }
    None
}

fn parse_ocr_rect(req: &Value) -> Option<OcrRect> {
    if let Some(rect) = req.get("rect").filter(|v| !v.is_null()) {
        if let Some(parsed) = parse_rect_value(rect) {
            return Some(parsed);
        }
        return None;
    }
    if let Some(mon) = req.get("monitor").filter(|v| !v.is_null()) {
        let raw = match mon {
            Value::String(s) => Some(s.clone()),
            Value::Number(n) => Some(n.to_string()),
            _ => None,
        };
        let fg = foreground_info_current();
        if let Ok(sel) = resolve_monitor(raw.as_deref(), &fg) {
            return Some(OcrRect {
                left: sel.rect.left,
                top: sel.rect.top,
                width: sel.rect.width,
                height: sel.rect.height,
            });
        }
    }
    None
}

fn normalize_max_edge(raw: i32) -> i32 {
    raw.clamp(320, 2000)
}

fn scaled_size(bw: i32, bh: i32, max_edge: i32) -> (i32, i32) {
    let bw = bw.max(1);
    let bh = bh.max(1);
    let scale = (max_edge as f64 / bw.max(bh) as f64).min(1.0);
    let nw = ((bw as f64 * scale).round_ties_even() as i32).max(2);
    let nh = ((bh as f64 * scale).round_ties_even() as i32).max(2);
    (nw, nh)
}

fn is_single_cjk(s: &str) -> bool {
    let mut chars = s.chars();
    matches!((chars.next(), chars.next()), (Some(c), None) if ('\u{4e00}'..='\u{9fff}').contains(&c))
}

fn normalize_line_text(parts: &[String]) -> String {
    let mut txt = parts.join(" ");
    if parts.len() > 1 && parts.iter().all(|p| is_single_cjk(p)) {
        txt = parts.concat();
    }
    txt.trim().to_string()
}

fn truncate_utf16(s: &str, max_units: usize) -> String {
    let mut units = 0usize;
    let mut out = String::new();
    for ch in s.chars() {
        let n = ch.len_utf16();
        if units + n > max_units {
            break;
        }
        out.push(ch);
        units += n;
    }
    out
}

fn line_json(
    bx: i32,
    by: i32,
    sx: f64,
    sy: f64,
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
    parts: &[String],
) -> Option<Value> {
    if parts.is_empty() || max_x <= min_x {
        return None;
    }
    let mut txt = normalize_line_text(parts);
    if txt.is_empty() {
        return None;
    }
    if txt.encode_utf16().count() > 80 {
        txt = truncate_utf16(&txt, 80);
    }
    Some(json!({
        "text": txt,
        "x": (bx as f64 + min_x * sx).round_ties_even() as i64 as i32,
        "y": (by as f64 + min_y * sy).round_ties_even() as i64 as i32,
        "w": ((max_x - min_x) * sx).round_ties_even() as i64 as i32,
        "h": ((max_y - min_y) * sy).round_ties_even() as i64 as i32,
    }))
}

thread_local! {
    static OCR_ENGINE: RefCell<Option<Option<OcrEngine>>> = const { RefCell::new(None) };
}

fn create_engine() -> Option<OcrEngine> {
    if let Ok(engine) = OcrEngine::TryCreateFromUserProfileLanguages() {
        return Some(engine);
    }
    for tag in ["zh-Hans-CN", "en-US"] {
        let tag = HSTRING::from(tag);
        if let Ok(lang) = Language::CreateLanguage(&tag) {
            if let Ok(engine) = OcrEngine::TryCreateFromLanguage(&lang) {
                return Some(engine);
            }
        }
    }
    None
}

fn ocr_engine() -> Result<OcrEngine, String> {
    OCR_ENGINE.with(|cell| {
        let mut slot = cell.borrow_mut();
        if slot.is_none() {
            *slot = Some(create_engine());
        }
        slot.as_ref()
            .and_then(|e| e.clone())
            .ok_or_else(|| "Screen OCR is not available on this system.".to_string())
    })
}

fn recognize_file(path: &str, engine: &OcrEngine) -> Result<OcrResult, String> {
    let err = |e: windows::core::Error| format!("Screen OCR failed: {e}");
    let path_h = HSTRING::from(path);
    let file = StorageFile::GetFileFromPathAsync(&path_h)
        .map_err(err)?
        .get()
        .map_err(err)?;
    let stream = file
        .OpenAsync(FileAccessMode::Read)
        .map_err(err)?
        .get()
        .map_err(err)?;
    let decoder = BitmapDecoder::CreateAsync(&stream)
        .map_err(err)?
        .get()
        .map_err(err)?;
    let bitmap = decoder.GetSoftwareBitmapAsync().map_err(err)?.get().map_err(err)?;
    engine.RecognizeAsync(&bitmap).map_err(err)?.get().map_err(err)
}

pub fn ocr_action(req: &Value) -> Result<Value, String> {
    let max_edge_raw = req
        .get("maxEdge")
        .filter(|v| !v.is_null() && value_to_i32(v) != 0)
        .map(value_to_i32)
        .unwrap_or(1024);
    let max_edge = normalize_max_edge(max_edge_raw);
    let parsed = parse_ocr_rect(req);
    let primary = primary_rect();
    let (bx, bw, bh, by) = match parsed {
        Some(r) => (r.left, r.width, r.height, r.top),
        None => (primary.left, primary.width, primary.height, primary.top),
    };
    let bw = bw.max(1);
    let bh = bh.max(1);
    let (nw, nh) = scaled_size(bw, bh, max_edge);

    let full = capture_rect(Rect {
        left: bx,
        top: by,
        width: bw,
        height: bh,
    })?;
    let rgb = if full.width == nw as usize && full.height == nh as usize {
        full.rgb
    } else {
        std::sync::Arc::new(resize_rgb(&full.rgb, full.width, full.height, nw as usize, nh as usize))
    };
    let file = std::env::temp_dir().join(format!("dsh-opensky-ocr-{}.png", std::process::id()));
    let file_str = file.to_string_lossy().to_string();
    let _ = std::fs::remove_file(&file);
    save_png_rgb(&rgb, nw as usize, nh as usize, &file_str)?;

    let result = (|| -> Result<Value, String> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
        let engine = ocr_engine()?;
        let res = recognize_file(&file_str, &engine)?;
        let sx = bw as f64 / nw as f64;
        let sy = bh as f64 / nh as f64;
        let lines_v = res
            .Lines()
            .map_err(|e| format!("Screen OCR failed: {e}"))?;
        let line_count = lines_v
            .Size()
            .map_err(|e| format!("Screen OCR failed: {e}"))?;
        let mut out: Vec<Value> = Vec::new();
        for li in 0..line_count {
            let line = lines_v
                .GetAt(li)
                .map_err(|e| format!("Screen OCR failed: {e}"))?;
            let words_v = line
                .Words()
                .map_err(|e| format!("Screen OCR failed: {e}"))?;
            let word_count = words_v
                .Size()
                .map_err(|e| format!("Screen OCR failed: {e}"))?;
            let mut min_x = 1e9f64;
            let mut min_y = 1e9f64;
            let mut max_x = -1.0f64;
            let mut max_y = -1.0f64;
            let mut parts: Vec<String> = Vec::new();
            for wi in 0..word_count {
                let word = words_v
                    .GetAt(wi)
                    .map_err(|e| format!("Screen OCR failed: {e}"))?;
                let r = word
                    .BoundingRect()
                    .map_err(|e| format!("Screen OCR failed: {e}"))?;
                let rx = f64::from(r.X);
                let ry = f64::from(r.Y);
                let rw = f64::from(r.Width);
                let rh = f64::from(r.Height);
                if rx < min_x {
                    min_x = rx;
                }
                if ry < min_y {
                    min_y = ry;
                }
                if rx + rw > max_x {
                    max_x = rx + rw;
                }
                if ry + rh > max_y {
                    max_y = ry + rh;
                }
                let text = word
                    .Text()
                    .map_err(|e| format!("Screen OCR failed: {e}"))?;
                parts.push(text.to_string_lossy());
            }
            if let Some(item) = line_json(bx, by, sx, sy, min_x, min_y, max_x, max_y, &parts) {
                out.push(item);
                if out.len() >= 80 {
                    break;
                }
            }
        }
        Ok(json!({
            "lines": out,
            "screen": { "left": bx, "top": by, "width": bw, "height": bh },
            "scaled": { "width": nw, "height": nh },
        }))
    })();
    let _ = std::fs::remove_file(&file);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rect_parsing_and_clamping_match_powershell_rules() {
        let v: Value = serde_json::from_str(r#"[10,20,300,400]"#).unwrap();
        assert_eq!(
            parse_rect_value(&v),
            Some(OcrRect { left: 10, top: 20, width: 300, height: 400 })
        );
        let v: Value = serde_json::from_str(r#"{"left":1,"top":2,"width":3,"height":4}"#).unwrap();
        assert_eq!(
            parse_rect_value(&v),
            Some(OcrRect { left: 1, top: 2, width: 3, height: 4 })
        );
        let v: Value = serde_json::from_str(r#"{"x":5,"y":6,"width":7,"height":8}"#).unwrap();
        assert_eq!(
            parse_rect_value(&v),
            Some(OcrRect { left: 5, top: 6, width: 7, height: 8 })
        );
        let v: Value = serde_json::from_str(r#"[1,2,3]"#).unwrap();
        assert_eq!(parse_rect_value(&v), None);
        assert_eq!(normalize_max_edge(100), 320);
        assert_eq!(normalize_max_edge(2001), 2000);
        assert_eq!(normalize_max_edge(1024), 1024);
        assert_eq!(scaled_size(1920, 1080, 1024), (1024, 576));
        assert_eq!(scaled_size(3, 3, 1024), (3, 3));
        assert_eq!(scaled_size(1, 1000, 320), (2, 320));
    }

    #[test]
    fn line_join_truncation_and_coordinates_match_powershell() {
        let parts = vec!["你".to_string(), "好".to_string()];
        assert_eq!(normalize_line_text(&parts), "你好");
        let parts = vec!["Hello".to_string(), "world".to_string()];
        assert_eq!(normalize_line_text(&parts), "Hello world");
        let long = "a".repeat(90);
        assert_eq!(truncate_utf16(&long, 80).chars().count(), 80);
        let emoji = "😀".repeat(50);
        assert_eq!(truncate_utf16(&emoji, 80).encode_utf16().count(), 80);

        let line = line_json(
            100,
            200,
            2.0,
            0.5,
            10.0,
            4.0,
            30.0,
            12.0,
            &["Hello".to_string(), "OCR".to_string()],
        )
        .unwrap();
        assert_eq!(line["text"], "Hello OCR");
        assert_eq!(line["x"], 120);
        assert_eq!(line["y"], 202);
        assert_eq!(line["w"], 40);
        assert_eq!(line["h"], 4);
        assert!(line_json(0, 0, 1.0, 1.0, 5.0, 0.0, 5.0, 1.0, &["x".to_string()]).is_none());
        assert!(line_json(0, 0, 1.0, 1.0, 0.0, 0.0, 1.0, 1.0, &[]).is_none());
        assert!(line_json(0, 0, 1.0, 1.0, 0.0, 0.0, 1.0, 1.0, &["   ".to_string()]).is_none());
    }
}