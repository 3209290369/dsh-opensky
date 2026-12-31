//! Native clipboard image copy for the `clipboard` action.
//!
//! Loads the captured PNG, crops the requested rectangle (clamped to at least
//! 1x1 like the PowerShell host), and publishes it as CF_DIB (24bpp BI_RGB,
//! bottom-up rows padded to 4 bytes) so pasting works in standard Windows apps.

use crate::capture::{int_value, load_image_rgb};
use serde_json::Value;
use std::ffi::c_void;
use windows::Win32::Foundation::HANDLE;
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
};

const CF_DIB: u32 = 8;
const GMEM_MOVEABLE: u32 = 2;

#[link(name = "kernel32")]
extern "system" {
    fn GlobalAlloc(uflags: u32, bytes: usize) -> *mut c_void;
    fn GlobalLock(hmem: *mut c_void) -> *mut c_void;
    fn GlobalUnlock(hmem: *mut c_void) -> i32;
    fn GlobalFree(hmem: *mut c_void) -> *mut c_void;
}

struct ClipRect {
    x: usize,
    y: usize,
    w: usize,
    h: usize,
}

fn validate_crop(img_w: usize, img_h: usize, x: i32, y: i32, w: i32, h: i32) -> Result<ClipRect, String> {
    let rw = w.max(1);
    let rh = h.max(1);
    if x < 0 || y < 0 {
        return Err("clipboard crop rectangle is outside the image".to_string());
    }
    let x_end = x as i64 + rw as i64;
    let y_end = y as i64 + rh as i64;
    if x_end > img_w as i64 || y_end > img_h as i64 {
        return Err("clipboard crop rectangle is outside the image".to_string());
    }
    Ok(ClipRect {
        x: x as usize,
        y: y as usize,
        w: rw as usize,
        h: rh as usize,
    })
}

fn build_dib(rgb: &[u8], img_w: usize, rect: &ClipRect) -> Vec<u8> {
    let stride = ((rect.w * 3 + 3) / 4) * 4;
    let pixels_size = stride * rect.h;
    let mut out = vec![0u8; 40 + pixels_size];
    out[0..4].copy_from_slice(&40u32.to_le_bytes());
    out[4..8].copy_from_slice(&(rect.w as i32).to_le_bytes());
    out[8..12].copy_from_slice(&(rect.h as i32).to_le_bytes()); // positive: bottom-up
    out[12..14].copy_from_slice(&1u16.to_le_bytes());
    out[14..16].copy_from_slice(&24u16.to_le_bytes());
    out[16..20].copy_from_slice(&0u32.to_le_bytes()); // BI_RGB
    out[20..24].copy_from_slice(&(pixels_size as u32).to_le_bytes());
    for row in 0..rect.h {
        // DIB rows are stored bottom-up; the RGB source is top-down.
        let src_y = rect.y + (rect.h - 1 - row);
        let dst_row = 40 + row * stride;
        for col in 0..rect.w {
            let src = (src_y * img_w + rect.x + col) * 3;
            let dst = dst_row + col * 3;
            out[dst] = rgb[src + 2];
            out[dst + 1] = rgb[src + 1];
            out[dst + 2] = rgb[src];
        }
    }
    out
}

fn publish_dib(dib: &[u8]) -> Result<(), String> {
    let mut opened = false;
    let mut last_error = String::new();
    for attempt in 0..8 {
        match unsafe { OpenClipboard(None) } {
            Ok(()) => {
                opened = true;
                break;
            }
            Err(e) => {
                last_error = e.to_string();
                if attempt < 7 {
                    std::thread::sleep(std::time::Duration::from_millis(15));
                }
            }
        }
    }
    if !opened {
        return Err(format!("could not open clipboard: {last_error}"));
    }
    struct CloseGuard;
    impl Drop for CloseGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseClipboard();
            }
        }
    }
    let _guard = CloseGuard;
    unsafe {
        EmptyClipboard().map_err(|e| format!("could not clear clipboard: {e}"))?;
    }
    let hmem = unsafe { GlobalAlloc(GMEM_MOVEABLE, dib.len()) };
    if hmem.is_null() {
        return Err("could not allocate clipboard memory".to_string());
    }
    let locked = unsafe { GlobalLock(hmem) };
    if locked.is_null() {
        unsafe {
            GlobalFree(hmem);
        }
        return Err("could not lock clipboard memory".to_string());
    }
    unsafe {
        std::ptr::copy_nonoverlapping(dib.as_ptr(), locked as *mut u8, dib.len());
        GlobalUnlock(hmem);
    }
    let published = unsafe { SetClipboardData(CF_DIB, HANDLE(hmem)) };
    if let Err(e) = published {
        unsafe {
            GlobalFree(hmem);
        }
        return Err(format!("could not set clipboard image: {e}"));
    }
    Ok(())
}

pub fn clipboard_action(req: &Value) -> Result<Value, String> {
    let png = req.get("png").and_then(Value::as_str).unwrap_or("");
    let img = load_image_rgb(png)?;
    let rect = validate_crop(
        img.width,
        img.height,
        int_value(req.get("x")),
        int_value(req.get("y")),
        int_value(req.get("w")),
        int_value(req.get("h")),
    )?;
    let dib = build_dib(&img.rgb, img.width, &rect);
    publish_dib(&dib)?;
    Ok(Value::Bool(true))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crop_validation_matches_powershell_max_one_and_bounds() {
        let r = validate_crop(16, 12, 2, 1, 6, 5).unwrap();
        assert_eq!((r.x, r.y, r.w, r.h), (2, 1, 6, 5));
        let r = validate_crop(16, 12, 15, 11, 0, 0).unwrap();
        assert_eq!((r.w, r.h), (1, 1));
        assert!(validate_crop(16, 12, -1, 0, 1, 1).is_err());
        assert!(validate_crop(16, 12, 0, -1, 1, 1).is_err());
        assert!(validate_crop(16, 12, 12, 0, 5, 1).is_err());
        assert!(validate_crop(16, 12, 0, 10, 1, 3).is_err());
    }

    #[test]
    fn dib_header_and_bottom_up_bgr_rows_are_packed_correctly() {
        // 3x2 RGB image with distinct pixels; top-down row 0 = red, green, blue.
        let rgb = [
            255, 0, 0, 0, 255, 0, 0, 0, 255,
            10, 20, 30, 40, 50, 60, 70, 80, 90,
        ];
        let rect = validate_crop(3, 2, 0, 0, 3, 2).unwrap();
        let dib = build_dib(&rgb, 3, &rect);
        assert_eq!(dib.len(), 40 + 12 * 2); // 9 bytes per row padded to 12
        assert_eq!(u32::from_le_bytes(dib[0..4].try_into().unwrap()), 40);
        assert_eq!(i32::from_le_bytes(dib[4..8].try_into().unwrap()), 3);
        assert_eq!(i32::from_le_bytes(dib[8..12].try_into().unwrap()), 2);
        assert_eq!(u16::from_le_bytes(dib[12..14].try_into().unwrap()), 1);
        assert_eq!(u16::from_le_bytes(dib[14..16].try_into().unwrap()), 24);
        assert_eq!(u32::from_le_bytes(dib[16..20].try_into().unwrap()), 0);
        assert_eq!(u32::from_le_bytes(dib[20..24].try_into().unwrap()), 24);
        // Bottom row first (BGR order), padding byte stays zero.
        assert_eq!(&dib[40..43], &[30, 20, 10]);
        assert_eq!(&dib[43..46], &[60, 50, 40]);
        assert_eq!(&dib[46..49], &[90, 80, 70]);
        assert_eq!(&dib[49..52], &[0, 0, 0]);
        // Top row second.
        assert_eq!(&dib[52..55], &[0, 0, 255]);
        assert_eq!(&dib[55..58], &[0, 255, 0]);
        assert_eq!(&dib[58..61], &[255, 0, 0]);
        assert_eq!(&dib[61..64], &[0, 0, 0]);

        // Cropping a 2x1 strip from the right edge.
        let rect = validate_crop(3, 2, 1, 0, 2, 1).unwrap();
        let dib = build_dib(&rgb, 3, &rect);
        assert_eq!(dib.len(), 40 + 8);
        assert_eq!(&dib[40..46], &[0, 255, 0, 255, 0, 0]);
        assert_eq!(&dib[46..48], &[0, 0]);
    }
}