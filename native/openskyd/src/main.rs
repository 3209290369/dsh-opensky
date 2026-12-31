//! openskyd: native Windows sidecar for dsh-opensky.
//!
//! Speaks the same JSON-lines RPC protocol as scripts/win-host.ps1. This first
//! slice implements the process handshake and read-only desktop actions so the
//! Rust core can be verified against the PowerShell host before more actions
//! are migrated.

mod capture;
mod clipboard;
mod dxgi;
mod focus_state;
mod input;
mod numbered;
mod ocr;
mod record;
mod settle;
mod shortcuts;
mod uia;
mod warm;
mod win;
mod window_ops;

use serde_json::{json, Value};
use std::io::{self, BufRead, BufWriter, Write};

const ACTIONS: &[&str] = &[
    "capabilities",
    "info",
    "cursor",
    "foreground",
    "window",
    "listwindows",
    "windowctl",
    "windowat",
    "capture",
    "crop",
    "jpeg",
    "compare",
    "record",
    "ocr",
    "clipboard",
    "warm",
    "settleSample",
    "markSample",
    "prefetchUia",
    "activity",
    "snap",
    "zoom",
    "uia",
    "shortcuts",
    "state",
    "focus",
    "appwindows",
    "focusapp",
    "mark",
    "diffmark",
    "diffmark2",
    "invoke",
    "setvalue",
    "move",
    "click",
    "scroll",
    "press",
    "drag",
    "type",
    "activate",
    "borrow_begin",
    "borrow_end",
    "borrow_release",
    "borrow_reset",
];

fn capabilities() -> Value {
    json!({
        "protocol": 1,
        "native": true,
        "version": env!("CARGO_PKG_VERSION"),
        "actions": ACTIONS,
    })
}

fn require_xy(req: &Value) -> Result<(i32, i32), String> {
    let x = req
        .get("x")
        .and_then(Value::as_i64)
        .ok_or_else(|| "windowat requires integer x and y".to_string())?;
    let y = req
        .get("y")
        .and_then(Value::as_i64)
        .ok_or_else(|| "windowat requires integer x and y".to_string())?;
    let x = i32::try_from(x).map_err(|_| "x is out of range".to_string())?;
    let y = i32::try_from(y).map_err(|_| "y is out of range".to_string())?;
    Ok((x, y))
}

fn handle_request(req: &Value) -> Result<Value, String> {
    let action = req
        .get("action")
        .and_then(Value::as_str)
        .ok_or_else(|| "Missing action".to_string())?;
    match action {
        "capabilities" => Ok(capabilities()),
        "info" => Ok(win::info_json()),
        "cursor" => Ok(win::cursor_json()),
        "foreground" => Ok(win::foreground_info_current()),
        "window" => window_ops::window_action(req),
        "listwindows" => window_ops::list_windows_action(req),
        "windowctl" => window_ops::window_ctl_action(req),
        "capture" => capture::capture_action(req),
        "crop" => capture::crop_png_action(req),
        "jpeg" => capture::jpeg_action(req),
        "compare" => capture::compare_action(req),
        "record" => record::record_action(req),
        "ocr" => ocr::ocr_action(req),
        "clipboard" => clipboard::clipboard_action(req),
        "warm" => warm::warm_action(),
        "settleSample" => settle::settle_sample_action(req),
        "markSample" => settle::mark_sample_action(req),
        "prefetchUia" => numbered::prefetch_uia_action(req),
        "windowat" => {
            let (x, y) = require_xy(req)?;
            Ok(win::window_at_json(x, y))
        }
        "activity" => Ok(win::activity_json()),
        "snap" => capture::snap_json(req),
        "zoom" => capture::zoom_json(req),
        "uia" => uia::uia_action_json(req),
        "shortcuts" => shortcuts::shortcuts_action(req),
        "state" => focus_state::state_action(req),
        "focus" => focus_state::focus_action(req),
        "appwindows" => focus_state::appwindows_action(req),
        "focusapp" => focus_state::focusapp_action(req),
        "mark" => focus_state::mark_action(req),
        "diffmark" => focus_state::diffmark_action(req),
        "diffmark2" => focus_state::diffmark2_action(req),
        "invoke" => uia::invoke_action(req),
        "setvalue" => uia::setvalue_action(req),
        "move" => input::move_action(req),
        "click" => input::click_action(req),
        "scroll" => input::scroll_action(req),
        "press" => input::press_action(req),
        "drag" => input::drag_action(req),
        "type" => input::type_action(req),
        "activate" => input::activate_action(req),
        "borrow_begin" => input::borrow_begin_action(req),
        "borrow_end" => input::borrow_end_action(),
        "borrow_release" => input::borrow_release_action(),
        "borrow_reset" => input::borrow_reset_action(),
        other => Err(format!("Unknown action: {other}")),
    }
}

fn response_for_line(line: &str) -> Value {
    match serde_json::from_str::<Value>(line) {
        Ok(req) => {
            let id = req.get("id").cloned().unwrap_or(Value::Null);
            match handle_request(&req) {
                Ok(result) => json!({ "id": id, "ok": true, "result": result }),
                Err(error) => json!({ "id": id, "ok": false, "error": error }),
            }
        }
        Err(error) => json!({
            "id": Value::Null,
            "ok": false,
            "error": format!("Invalid JSON: {error}"),
        }),
    }
}

fn main() {
    if std::env::args().any(|arg| arg == "--version") {
        println!("openskyd {}", env!("CARGO_PKG_VERSION"));
        return;
    }
    win::init_dpi_awareness();
    // Dedicated one-shot shortcut scan mode, mirroring `win-host.ps1 -Shortcuts`:
    // read one JSON spec line, print one bare result object, then exit.
    if std::env::args().any(|arg| arg == "--shortcuts") {
        let mut line = String::new();
        if io::stdin().lock().read_line(&mut line).is_err() || line.trim().is_empty() {
            eprintln!("missing shortcut scan payload");
            std::process::exit(1);
        }
        let spec: Value = match serde_json::from_str(line.trim()) {
            Ok(spec) => spec,
            Err(error) => {
                eprintln!("invalid shortcut scan payload: {error}");
                std::process::exit(1);
            }
        };
        match shortcuts::shortcuts_action(&spec) {
            Ok(result) => println!("{result}"),
            Err(error) => {
                eprintln!("{error}");
                std::process::exit(1);
            }
        }
        return;
    }
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = BufWriter::new(stdout.lock());
    for line in stdin.lock().lines() {
        let line = match line {
            Ok(line) => line,
            Err(_) => break,
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let response = response_for_line(trimmed);
        if writeln!(out, "{response}").is_err() || out.flush().is_err() {
            break;
        }
    }
    uia::leak_handles_on_exit();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capabilities_lists_read_only_slice() {
        let response = response_for_line(r#"{"id":7,"action":"capabilities"}"#);
        assert_eq!(response["id"], 7);
        assert_eq!(response["ok"], true);
        assert_eq!(response["result"]["protocol"], 1);
        let actions = response["result"]["actions"].as_array().unwrap();
        assert!(actions.iter().any(|a| a == "info"));
        assert!(actions.iter().any(|a| a == "foreground"));
        assert!(actions.iter().any(|a| a == "shortcuts"));
    }

    #[test]
    fn unknown_action_and_bad_json_fail_cleanly() {
        let unknown = response_for_line(r#"{"id":3,"action":"does_not_exist"}"#);
        assert_eq!(unknown["id"], 3);
        assert_eq!(unknown["ok"], false);
        assert!(unknown["error"].as_str().unwrap().contains("Unknown action"));
        let bad = response_for_line("{not json");
        assert_eq!(bad["ok"], false);
        assert!(bad["error"].as_str().unwrap().contains("Invalid JSON"));
    }

    #[test]
    fn windowat_requires_integer_coordinates() {
        let response = response_for_line(r#"{"id":4,"action":"windowat","x":1}"#);
        assert_eq!(response["id"], 4);
        assert_eq!(response["ok"], false);
        assert!(response["error"].as_str().unwrap().contains("windowat"));
    }
}