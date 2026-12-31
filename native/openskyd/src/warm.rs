//! Native `warm` action: pays the first-call costs for foreground/monitor
//! resolution, screen capture, UIA scanning and settle sampling without
//! leaving an adoptable settle frame behind.

use crate::win::{clamp_to_virtual, foreground_info_current, primary_rect, resolve_monitor};
use serde_json::{json, Value};

pub fn warm_action() -> Result<Value, String> {
    let _ = (|| -> Result<(), String> {
        let fg = foreground_info_current();
        let _ = resolve_monitor(Some("auto"), &fg)?;
        let primary = primary_rect();
        let rect = clamp_to_virtual(primary.left, primary.top, primary.width, primary.height);
        let _ = crate::capture::capture_rect(rect)?;
        let _ = crate::uia::uia_action_json(&json!({
            "maxNodes": 120,
            "maxItems": 8,
            "budgetMs": 100,
        }))?;
        let _ = crate::settle::settle_sample_action(&json!({
            "monitor": "auto",
            "crop": "auto",
        }))?;
        Ok(())
    })();
    crate::settle::invalidate();
    Ok(json!(true))
}