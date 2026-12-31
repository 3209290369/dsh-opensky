//! Native shortcut discovery for the `shortcuts` action and `--shortcuts`
//! one-shot mode. Mirrors the PowerShell host's bounded UIA menu/ribbon walk
//! (ExpandCollapsePattern expansion with guaranteed collapse) and the MSAA
//! IAccessible accelerator lane for legacy Win32/WinForms apps.

use serde_json::{json, Value};
use std::collections::HashSet;
use std::ffi::c_void;
use std::ptr::null_mut;
use std::thread::sleep;
use std::time::{Duration, Instant};
use windows::core::{Interface, IUnknown, VARIANT};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, IDispatch};
use windows::Win32::System::Ole::{SafeArrayDestroy, SafeArrayGetElement, SafeArrayGetLBound, SafeArrayGetUBound};
use windows::Win32::UI::Accessibility::*;

#[derive(Clone, Debug, PartialEq, Eq)]
struct ShortcutItem {
    keys: String,
    use_text: String,
    role: String,
    source: String,
}

impl ShortcutItem {
    fn json(&self) -> Value {
        json!({
            "keys": self.keys,
            "use": self.use_text,
            "role": self.role,
            "source": self.source,
        })
    }
}

#[derive(Default)]
struct ScanResult {
    shortcuts: Vec<ShortcutItem>,
    scanned: usize,
    expanded: usize,
    truncated: bool,
    stale: bool,
    ms: u64,
    msaa: usize,
    sources: Vec<&'static str>,
}

impl ScanResult {
    fn json(&self) -> Value {
        let shortcuts: Vec<Value> = self.shortcuts.iter().map(ShortcutItem::json).collect();
        json!({
            "shortcuts": shortcuts,
            "scanned": self.scanned,
            "expanded": self.expanded,
            "truncated": self.truncated,
            "stale": self.stale,
            "ms": self.ms,
            "msaa": self.msaa,
            "sources": self.sources,
        })
    }
}

fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn truncate_chars(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

fn is_modifier(tok: &str) -> bool {
    matches!(
        tok.to_ascii_lowercase().as_str(),
        "ctrl" | "control" | "alt" | "shift" | "win" | "windows" | "meta"
    )
}

fn canonical_modifier(tok: &str) -> &'static str {
    match tok.to_ascii_lowercase().as_str() {
        "ctrl" | "control" => "Ctrl",
        "alt" => "Alt",
        "shift" => "Shift",
        "win" | "windows" => "Win",
        "meta" => "Meta",
        _ => "",
    }
}

fn valid_key_token(tok: &str) -> bool {
    if tok.chars().count() == 1 {
        let c = tok.chars().next().unwrap();
        if !c.is_ascii() {
            return false;
        }
        return matches!(
            c.to_ascii_lowercase(),
            'a'..='z'
                | '0'..='9'
                | ','
                | '.'
                | '/'
                | '='
                | '['
                | ']'
                | '-'
                | ';'
                | '\''
                | '`'
                | '\\'
                | '<'
                | '>'
        );
    }
    let lower = tok.to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix('f') {
        if let Ok(n) = rest.parse::<u32>() {
            return (1..=24).contains(&n) && !rest.starts_with('0');
        }
    }
    matches!(
        lower.as_str(),
        "delete"
            | "enter"
            | "escape"
            | "tab"
            | "space"
            | "backspace"
            | "home"
            | "end"
            | "pageup"
            | "pagedown"
            | "left"
            | "right"
            | "up"
            | "down"
            | "insert"
            | "printscreen"
            | "capslock"
            | "numlock"
            | "scrolllock"
            | "pause"
            | "menu"
            | "plus"
            | "minus"
    )
}

/// Mirrors PowerShell `Normalize-AccelText`.
fn normalize_accel_text(raw: &str) -> String {
    if raw.is_empty() {
        return String::new();
    }
    let collapsed = collapse_ws(raw);
    let trimmed = collapsed.trim_matches(|c| c == '(' || c == ')');
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.starts_with(char::is_whitespace) || trimmed.ends_with(char::is_whitespace) {
        return String::new();
    }
    let mut s = trimmed
        .split('+')
        .map(|p| p.trim())
        .collect::<Vec<_>>()
        .join("+");
    if s.ends_with("++") {
        s.pop();
        s.push_str("plus");
    }
    if s.is_empty() || s.chars().count() > 48 {
        return String::new();
    }
    let parts: Vec<&str> = s.split('+').collect();
    if parts.iter().any(|p| p.is_empty()) {
        return String::new();
    }
    let (key, mods) = parts.split_last().unwrap();
    if mods.iter().any(|m| !is_modifier(m)) || !valid_key_token(key) {
        return String::new();
    }
    let mut out: Vec<&str> = mods.iter().map(|m| canonical_modifier(m)).collect();
    out.push(key);
    out.join("+")
}

/// Mirrors PowerShell `Shortcut-Identity`.
fn shortcut_identity(keys: &str) -> String {
    if keys.is_empty() {
        return String::new();
    }
    let parts: Vec<&str> = keys.split('+').collect();
    let mut mods: Vec<String> = Vec::new();
    let mut rest: Vec<String> = Vec::new();
    for p in parts {
        if p.is_empty() {
            return keys.to_lowercase();
        }
        let lower = p.to_lowercase();
        if matches!(lower.as_str(), "ctrl" | "alt" | "shift" | "win" | "meta") {
            mods.push(lower);
        } else {
            rest.push(lower);
        }
    }
    if rest.is_empty() {
        return keys.to_lowercase();
    }
    let mut ordered: Vec<String> = Vec::new();
    for m in ["ctrl", "alt", "shift", "win", "meta"] {
        if mods.iter().any(|x| x == m) {
            ordered.push(m.to_string());
        }
    }
    ordered.extend(rest);
    ordered.join("+")
}

fn looks_like_help_chord(h: &str) -> bool {
    if h.is_empty() {
        return false;
    }
    let parts: Vec<&str> = h.split('+').collect();
    if parts.len() >= 2
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric()))
    {
        return true;
    }
    let lower = h.to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix('f') {
        if let Ok(n) = rest.parse::<u32>() {
            return (1..=24).contains(&n) && !rest.starts_with('0');
        }
    }
    false
}

fn clean_msaa_name(raw: &str) -> (String, Option<String>) {
    if raw.is_empty() {
        return (String::new(), None);
    }
    let (before, tab_keys) = match raw.find('\t') {
        Some(idx) => {
            let suffix = raw[idx + 1..].trim();
            let tab = if !suffix.is_empty() && suffix.chars().count() <= 24 {
                Some(suffix.to_string())
            } else {
                None
            };
            (&raw[..idx], tab)
        }
        None => (raw, None),
    };
    (truncate_chars(&collapse_ws(before), 72), tab_keys)
}

fn msaa_role_name(role: i32) -> &'static str {
    match role {
        12 => "menuitem",
        43 => "button",
        62 | 56 | 57 => "splitbutton",
        37 => "tabitem",
        34 => "listitem",
        _ => "",
    }
}

struct MsaaScan {
    shortcuts: Vec<ShortcutItem>,
    scanned: usize,
    truncated: bool,
    stale: bool,
}

unsafe fn msaa_root(hwnd: HWND) -> Option<IAccessible> {
    for obj_id in [0xFFFF_FFFCu32, 0u32] {
        let mut raw: *mut c_void = null_mut();
        if AccessibleObjectFromWindow(hwnd, obj_id, &IAccessible::IID, &mut raw).is_ok()
            && !raw.is_null()
        {
            return Some(IAccessible::from_raw(raw));
        }
    }
    None
}

struct MsaaNode {
    acc: IAccessible,
    child_id: i32,
    depth: usize,
}

fn variant_i32(v: &VARIANT) -> Option<i32> {
    i32::try_from(v).ok()
}

fn scan_msaa_shortcuts(hwnd: i64, max_nodes: usize, max_items: usize, max_ms: u64) -> MsaaScan {
    let mut result = MsaaScan {
        shortcuts: Vec::new(),
        scanned: 0,
        truncated: false,
        stale: false,
    };
    if hwnd == 0 || max_nodes == 0 || max_items == 0 || max_ms == 0 {
        return result;
    }
    let h = HWND(hwnd as *mut c_void);
    if crate::win::foreground_hwnd() != hwnd {
        result.stale = true;
        return result;
    }
    crate::uia::ensure_com();
    let root = unsafe { msaa_root(h) };
    let Some(root) = root else {
        return result;
    };
    let start = Instant::now();
    let deadline = start + Duration::from_millis(max_ms);
    let mut stack: Vec<MsaaNode> = vec![MsaaNode {
        acc: root,
        child_id: 0,
        depth: 0,
    }];
    let mut scanned = 0usize;
    while let Some(node) = stack.pop() {
        if scanned >= max_nodes || Instant::now() >= deadline {
            result.truncated = true;
            break;
        }
        if crate::win::foreground_hwnd() != hwnd {
            result.stale = true;
            break;
        }
        if node.depth > 8 {
            continue;
        }
        scanned += 1;
        let acc = &node.acc;
        let var = VARIANT::from(node.child_id);
        let role_int = unsafe { acc.get_accRole(&var) }
            .ok()
            .and_then(|v| variant_i32(&v))
            .unwrap_or(-2);
        let role = msaa_role_name(role_int);
        let state = unsafe { acc.get_accState(&var) }
            .ok()
            .and_then(|v| variant_i32(&v))
            .unwrap_or(0);
        let hidden = (state & 0x0000_0001) != 0
            || (role != "menuitem" && ((state & 0x0000_8000) != 0 || (state & 0x0001_0000) != 0));
        if !role.is_empty() && !hidden {
            let mut keys = unsafe { acc.get_accKeyboardShortcut(&var) }
                .ok()
                .map(|b| b.to_string())
                .unwrap_or_default();
            let raw_name = unsafe { acc.get_accName(&var) }
                .ok()
                .map(|b| b.to_string())
                .unwrap_or_default();
            let (mut use_text, tab_keys) = clean_msaa_name(&raw_name);
            if keys.trim().is_empty() {
                if let Some(t) = tab_keys {
                    keys = t;
                }
            }
            let keys = keys.trim().to_string();
            if !keys.is_empty()
                && keys.chars().count() <= 48
                && !keys.contains('\n')
                && !keys.contains('\r')
            {
                if use_text.is_empty() {
                    use_text = "keyboard shortcut".to_string();
                }
                result.shortcuts.push(ShortcutItem {
                    keys,
                    use_text,
                    role: role.to_string(),
                    source: "msaa".to_string(),
                });
                if result.shortcuts.len() >= max_items {
                    result.truncated = true;
                    break;
                }
            }
        }
        if node.depth < 8 && scanned < max_nodes {
            let child_count = unsafe { acc.accChildCount() }.unwrap_or(0);
            if child_count > 0 {
                let mut child_start = 0i32;
                let mut guard = 0;
                let mut children: Vec<MsaaNode> = Vec::new();
                while child_start < child_count && guard < 12 {
                    guard += 1;
                    let batch = 64.min(child_count - child_start);
                    let mut arr = vec![VARIANT::default(); batch as usize];
                    let mut obtained = 0i32;
                    let ok = unsafe { AccessibleChildren(acc, child_start, &mut arr, &mut obtained) };
                    if ok.is_err() || obtained <= 0 {
                        break;
                    }
                    arr.truncate((obtained as usize).min(batch as usize));
                    for v in arr {
                        if let Some(id) = variant_i32(&v) {
                            children.push(MsaaNode {
                                acc: acc.clone(),
                                child_id: id,
                                depth: node.depth + 1,
                            });
                        } else if let Ok(unk) = IUnknown::try_from(&v) {
                            if let Ok(ca) = unk.cast::<IAccessible>() {
                                children.push(MsaaNode {
                                    acc: ca,
                                    child_id: 0,
                                    depth: node.depth + 1,
                                });
                            }
                        } else if let Ok(disp) = IDispatch::try_from(&v) {
                            // AccessibleChildren returns VT_DISPATCH objects for
                            // many WinForms/Win32 children; IUnknown::try_from
                            // only accepts VT_UNKNOWN, so query IAccessible via
                            // the IDispatch pointer explicitly.
                            if let Ok(ca) = disp.cast::<IAccessible>() {
                                children.push(MsaaNode {
                                    acc: ca,
                                    child_id: 0,
                                    depth: node.depth + 1,
                                });
                            }
                        }
                    }
                    child_start += obtained;
                    if obtained < batch {
                        break;
                    }
                    if Instant::now() >= deadline || scanned + children.len() >= max_nodes {
                        result.truncated = true;
                        break;
                    }
                }
                for child in children.into_iter().rev() {
                    stack.push(child);
                }
            }
        }
    }
    result.scanned = scanned;
    result
}

#[derive(Default)]
struct UiaMenuScan {
    shortcuts: Vec<ShortcutItem>,
    scanned: usize,
    expanded: usize,
    truncated: bool,
    stale: bool,
    ms: u64,
}

fn create_automation() -> Option<IUIAutomation> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()
    }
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

unsafe fn add_open_menu_root(
    cond_menu: &IUIAutomationCondition,
    scope: &IUIAutomationElement,
    known: &mut HashSet<String>,
    out: &mut Vec<IUIAutomationElement>,
) {
    let Ok(first) = scope.FindFirst(TreeScope_Descendants, cond_menu) else {
        return;
    };
    let first_off = first.CurrentIsOffscreen().map(|b| b.as_bool()).unwrap_or(false);
    let frid = runtime_id_key(&first);
    if !first_off && !frid.is_empty() && !known.contains(&frid) {
        known.insert(frid);
        out.push(first);
        return;
    }
    let Ok(all) = scope.FindAll(TreeScope_Descendants, cond_menu) else {
        return;
    };
    let len = all.Length().unwrap_or(0);
    for i in 0..len {
        let Ok(m) = all.GetElement(i) else { continue };
        let off = m.CurrentIsOffscreen().map(|b| b.as_bool()).unwrap_or(false);
        if off {
            continue;
        }
        let rid = runtime_id_key(&m);
        if !rid.is_empty() {
            if known.contains(&rid) {
                continue;
            }
            known.insert(rid);
        }
        out.push(m);
    }
}

unsafe fn collect_open_menus(
    automation: &IUIAutomation,
    root_el: &IUIAutomationElement,
    pid: i32,
    fg_hwnd: i64,
    known: &mut HashSet<String>,
    out: &mut Vec<IUIAutomationElement>,
) {
    let Ok(cond_menu) = automation.CreatePropertyCondition(
        UIA_ControlTypePropertyId,
        &VARIANT::from(UIA_MenuControlTypeId.0),
    ) else {
        return;
    };
    add_open_menu_root(&cond_menu, root_el, known, out);
    let Ok(cond_pid) =
        automation.CreatePropertyCondition(UIA_ProcessIdPropertyId, &VARIANT::from(pid))
    else {
        return;
    };
    let Ok(root) = automation.GetRootElement() else {
        return;
    };
    let Ok(windows) = root.FindAll(TreeScope_Children, &cond_pid) else {
        return;
    };
    let len = windows.Length().unwrap_or(0);
    for i in 0..len {
        let Ok(w) = windows.GetElement(i) else { continue };
        let wh = w
            .CurrentNativeWindowHandle()
            .map(|h| h.0 as isize as i64)
            .unwrap_or(0);
        if wh == fg_hwnd {
            continue;
        }
        let wrole = w
            .CurrentControlType()
            .map(|c| crate::uia::role_name(c.0).to_string())
            .unwrap_or_default();
        if wrole == "menu" {
            let off = w.CurrentIsOffscreen().map(|b| b.as_bool()).unwrap_or(false);
            if !off {
                let rid = runtime_id_key(&w);
                if rid.is_empty() || !known.contains(&rid) {
                    if !rid.is_empty() {
                        known.insert(rid);
                    }
                    out.push(w);
                }
            }
        } else {
            add_open_menu_root(&cond_menu, &w, known, out);
        }
    }
}

fn parse_name_tab(name: &str) -> Option<(String, String)> {
    let last_tab = name.rfind('\t')?;
    let bytes = name.as_bytes();
    let mut run_start = last_tab;
    while run_start > 0 && bytes[run_start - 1] == b'\t' {
        run_start -= 1;
    }
    let rest = &name[last_tab + 1..];
    if rest.is_empty() || rest.contains('\t') {
        return None;
    }
    let k = normalize_accel_text(rest);
    if k.is_empty() {
        return None;
    }
    Some((collapse_ws(&name[..run_start]), k))
}

fn parse_name_parens(name: &str) -> Option<(String, String)> {
    let trimmed = name.trim_end();
    if !trimmed.ends_with(')') {
        return None;
    }
    let open = trimmed.rfind('(')?;
    let inner = &trimmed[open + 1..trimmed.len() - 1];
    let inner_len = inner.chars().count();
    if inner_len < 2 || inner_len > 40 || inner.contains('(') || inner.contains(')') {
        return None;
    }
    let k = normalize_accel_text(inner);
    if k.is_empty() {
        return None;
    }
    Some((collapse_ws(&trimmed[..open]), k))
}

struct UiaCtx {
    automation: IUIAutomation,
    walker: IUIAutomationTreeWalker,
    root_el: IUIAutomationElement,
    out: Vec<ShortcutItem>,
    seen: HashSet<String>,
    visited: HashSet<String>,
    menus_known: HashSet<String>,
    expanded: Vec<IUIAutomationElement>,
    scanned: usize,
    truncated: bool,
    stale: bool,
    max_nodes: usize,
    max_items: usize,
    deadline: Instant,
    fg_hwnd: i64,
    fg_pid: i32,
}

unsafe fn walk_uia_shortcuts(ctx: &mut UiaCtx, el: &IUIAutomationElement, depth: usize) {
    if depth > 8 {
        return;
    }
    let walker = ctx.walker.clone();
    let mut child = walker.GetFirstChildElement(el).ok();
    while let Some(c) = child {
        if ctx.scanned >= ctx.max_nodes || Instant::now() >= ctx.deadline {
            ctx.truncated = true;
            return;
        }
        if crate::win::foreground_hwnd() != ctx.fg_hwnd {
            ctx.truncated = true;
            ctx.stale = true;
            return;
        }
        let rid = runtime_id_key(&c);
        if !rid.is_empty() && ctx.visited.contains(&rid) {
            child = walker.GetNextSiblingElement(&c).ok();
            continue;
        }
        if !rid.is_empty() {
            ctx.visited.insert(rid);
        }
        ctx.scanned += 1;
        let mut expanded_here = false;
        let role = c
            .CurrentControlType()
            .map(|ct| crate::uia::role_name(ct.0).to_string())
            .unwrap_or_default();
        let name = c.CurrentName().map(|b| b.to_string()).unwrap_or_default();
        let help = c.CurrentHelpText().map(|b| b.to_string()).unwrap_or_default();
        let accel = c.CurrentAcceleratorKey().map(|b| b.to_string()).unwrap_or_default();
        let access = c.CurrentAccessKey().map(|b| b.to_string()).unwrap_or_default();
        let mut display = collapse_ws(&name);
        let mut keys = normalize_accel_text(&accel);
        if keys.is_empty() && !name.is_empty() {
            if let Some((d, k)) = parse_name_tab(&name) {
                keys = k;
                display = d;
            }
            if keys.is_empty() {
                if let Some((d, k)) = parse_name_parens(&name) {
                    keys = k;
                    display = d;
                }
            }
        }
        if keys.is_empty() && !help.is_empty() {
            let h = collapse_ws(&help);
            if looks_like_help_chord(&h) {
                keys = normalize_accel_text(&h);
            }
        }
        if !keys.is_empty()
            && matches!(
                role.as_str(),
                "menuitem" | "button" | "splitbutton" | "tabitem" | "listitem"
            )
        {
            let mut use_text = display.clone();
            if use_text.is_empty() {
                use_text = collapse_ws(&help);
            }
            if use_text.is_empty() && !access.is_empty() {
                use_text = format!("menu {access}");
            }
            if !use_text.is_empty() {
                use_text = truncate_chars(&use_text, 72);
                keys = truncate_chars(&keys, 36);
                let dedupe = format!("{}|{}", keys.to_lowercase(), use_text.to_lowercase());
                if !ctx.seen.contains(&dedupe) && ctx.out.len() < ctx.max_items {
                    ctx.seen.insert(dedupe);
                    ctx.out.push(ShortcutItem {
                        keys,
                        use_text,
                        role: role.clone(),
                        source: "uia".to_string(),
                    });
                } else if ctx.out.len() >= ctx.max_items {
                    ctx.truncated = true;
                }
            }
        }
        let can_expand = role == "menuitem"
            || role == "splitbutton"
            || (role == "button" && depth <= 2 && !access.is_empty());
        if can_expand && depth < 7 && ctx.expanded.len() < 24 {
            if let Ok(pat) = c
                .GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId)
            {
                let state = pat.CurrentExpandCollapseState().map(|s| s.0).unwrap_or(-1);
                if state == ExpandCollapseState_Collapsed.0 && pat.Expand().is_ok() {
                    ctx.expanded.push(c.clone());
                    expanded_here = true;
                    sleep(Duration::from_millis(50));
                    let mut menus: Vec<IUIAutomationElement> = Vec::new();
                    collect_open_menus(
                        &ctx.automation,
                        &ctx.root_el,
                        ctx.fg_pid,
                        ctx.fg_hwnd,
                        &mut ctx.menus_known,
                        &mut menus,
                    );
                    for m in menus {
                        if Instant::now() < ctx.deadline && ctx.scanned < ctx.max_nodes {
                            walk_uia_shortcuts(ctx, &m, 0);
                        }
                    }
                    if Instant::now() < ctx.deadline && ctx.scanned < ctx.max_nodes {
                        walk_uia_shortcuts(ctx, &c, 0);
                    }
                    let _ = pat.Collapse();
                }
            }
        }
        let recurse = matches!(
            role.as_str(),
            "menu" | "menubar" | "toolbar" | "ribbon" | "tab" | "tabitem" | "splitbutton"
        ) || (depth <= 2 && matches!(role.as_str(), "pane" | "group" | "window" | "custom"));
        if !expanded_here && recurse && Instant::now() < ctx.deadline && ctx.scanned < ctx.max_nodes {
            walk_uia_shortcuts(ctx, &c, depth + 1);
        }
        child = walker.GetNextSiblingElement(&c).ok();
    }
}

fn uia_menu_shortcuts(max_nodes: usize, max_items: usize, max_ms: u64, hwnd_in: i64) -> UiaMenuScan {
    let start = Instant::now();
    let mut result = UiaMenuScan::default();
    let mut hwnd = hwnd_in;
    let fg_now = crate::win::foreground_hwnd();
    if hwnd == 0 {
        hwnd = fg_now;
    }
    if hwnd == 0 {
        return result;
    }
    if fg_now != hwnd {
        result.stale = true;
        result.truncated = true;
        result.ms = start.elapsed().as_millis() as u64;
        return result;
    }
    let Some(automation) = create_automation() else {
        result.ms = start.elapsed().as_millis() as u64;
        return result;
    };
    let root = unsafe { automation.ElementFromHandle(HWND(hwnd as *mut c_void)) }.ok();
    let Some(root_el) = root else {
        result.ms = start.elapsed().as_millis() as u64;
        return result;
    };
    let mut fg_pid = crate::win::window_pid(hwnd) as i32;
    if fg_pid <= 0 {
        fg_pid = unsafe { root_el.CurrentProcessId() }.unwrap_or(0);
    }
    let walker = unsafe { automation.ControlViewWalker() }.ok();
    let Some(walker) = walker else {
        result.ms = start.elapsed().as_millis() as u64;
        return result;
    };
    let deadline = start + Duration::from_millis(max_ms);
    let mut ctx = UiaCtx {
        automation,
        walker,
        root_el,
        out: Vec::new(),
        seen: HashSet::new(),
        visited: HashSet::new(),
        menus_known: HashSet::new(),
        expanded: Vec::new(),
        scanned: 0,
        truncated: false,
        stale: false,
        max_nodes,
        max_items,
        deadline,
        fg_hwnd: hwnd,
        fg_pid,
    };
    let root = ctx.root_el.clone();
    unsafe {
        walk_uia_shortcuts(&mut ctx, &root, 0);
    }
    for e in ctx.expanded.iter().rev() {
        unsafe {
            if let Ok(p) = e
                .GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId)
            {
                if p.CurrentExpandCollapseState().map(|s| s.0 != 0).unwrap_or(false) {
                    let _ = p.Collapse();
                }
            }
        }
    }
    result.shortcuts = ctx.out;
    result.scanned = ctx.scanned;
    result.expanded = ctx.expanded.len();
    result.truncated = ctx.truncated;
    result.stale = ctx.stale;
    result.ms = start.elapsed().as_millis() as u64;
    result
}

fn int_field(req: &Value, key: &str, default: i64, lo: i64, hi: i64) -> i64 {
    let raw = match req.get(key).and_then(Value::as_i64) {
        Some(v) if v != 0 => v,
        _ => default,
    };
    raw.clamp(lo, hi)
}

fn hwnd_field(req: &Value) -> i64 {
    match req.get("hwnd") {
        Some(Value::String(s)) => s.trim().parse::<i64>().unwrap_or(0),
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0),
        _ => 0,
    }
}

fn shortcut_scan(max_nodes: usize, max_items: usize, max_ms: u64, hwnd_in: i64) -> ScanResult {
    let start = Instant::now();
    let mut empty = ScanResult::default();
    let fg_now = crate::win::foreground_hwnd();
    let hwnd = if hwnd_in == 0 { fg_now } else { hwnd_in };
    if hwnd == 0 {
        return empty;
    }
    if fg_now != hwnd {
        empty.stale = true;
        empty.truncated = true;
        empty.ms = start.elapsed().as_millis() as u64;
        return empty;
    }

    let msaa_ms = (max_ms / 5).clamp(100, 300);
    let msaa_nodes = max_nodes.min(400);
    let msaa = scan_msaa_shortcuts(hwnd, msaa_nodes, max_items, msaa_ms);
    if msaa.stale {
        empty.stale = true;
        empty.ms = start.elapsed().as_millis() as u64;
        return empty;
    }
    let mut msaa_items: Vec<ShortcutItem> = Vec::new();
    let mut msaa_seen: HashSet<String> = HashSet::new();
    for s in &msaa.shortcuts {
        let mut k = normalize_accel_text(&s.keys);
        if k.is_empty() {
            continue;
        }
        if k.chars().count() > 36 {
            k = truncate_chars(&k, 36);
        }
        let mut use_text = collapse_ws(&s.use_text);
        if use_text.is_empty() {
            use_text = "keyboard shortcut".to_string();
        }
        if use_text.chars().count() > 72 {
            use_text = truncate_chars(&use_text, 72);
        }
        let id = shortcut_identity(&k);
        if id.is_empty() || msaa_seen.contains(&id) {
            continue;
        }
        msaa_seen.insert(id);
        msaa_items.push(ShortcutItem {
            keys: k,
            use_text,
            role: s.role.clone(),
            source: "msaa".to_string(),
        });
        if msaa_items.len() >= max_items {
            break;
        }
    }

    let uia = uia_menu_shortcuts(max_nodes, max_items, max_ms, hwnd);
    if uia.stale {
        empty.stale = true;
        empty.truncated = true;
        empty.scanned = uia.scanned + msaa.scanned;
        empty.expanded = uia.expanded;
        empty.ms = start.elapsed().as_millis() as u64;
        return empty;
    }
    let mut out: Vec<ShortcutItem> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for s in &uia.shortcuts {
        let id = shortcut_identity(&s.keys);
        if id.is_empty() || seen.contains(&id) {
            continue;
        }
        seen.insert(id);
        out.push(s.clone());
        if out.len() >= max_items {
            break;
        }
    }
    let mut msaa_added = 0usize;
    for s in &msaa_items {
        if out.len() >= max_items {
            break;
        }
        let id = shortcut_identity(&s.keys);
        if id.is_empty() || seen.contains(&id) {
            continue;
        }
        seen.insert(id);
        out.push(s.clone());
        msaa_added += 1;
    }
    let mut sources: Vec<&'static str> = Vec::new();
    if !uia.shortcuts.is_empty() {
        sources.push("uia");
    }
    if msaa_added > 0 {
        sources.push("msaa");
    }
    let mut result = ScanResult {
        shortcuts: out,
        scanned: uia.scanned + msaa.scanned,
        expanded: uia.expanded,
        truncated: uia.truncated || msaa.truncated || false,
        stale: false,
        ms: start.elapsed().as_millis() as u64,
        msaa: msaa_added,
        sources,
    };
    if result.shortcuts.len() >= max_items {
        result.truncated = true;
    }
    result
}

pub fn shortcuts_action(req: &Value) -> Result<Value, String> {
    let max_nodes = int_field(req, "maxNodes", 600, 20, 2000) as usize;
    let max_items = int_field(req, "maxItems", 160, 1, 500) as usize;
    let max_ms = int_field(req, "maxMs", 1500, 100, 5000) as u64;
    let hwnd = hwnd_field(req);
    Ok(shortcut_scan(max_nodes, max_items, max_ms, hwnd).json())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accel_text_normalization_matches_host_rules() {
        assert_eq!(normalize_accel_text(" Ctrl + Shift + S "), "Ctrl+Shift+S");
        assert_eq!(normalize_accel_text("(Ctrl+S)"), "Ctrl+S");
        assert_eq!(normalize_accel_text("Alt+F4"), "Alt+F4");
        assert_eq!(normalize_accel_text("Ctrl++"), "Ctrl+plus");
        assert_eq!(normalize_accel_text("Windows+e"), "Win+e");
        assert_eq!(normalize_accel_text("Del"), "");
        assert_eq!(normalize_accel_text("Save file"), "");
        assert_eq!(normalize_accel_text("F5"), "F5");
        assert_eq!(normalize_accel_text("F25"), "");
        assert_eq!(normalize_accel_text("Ctrl + /"), "Ctrl+/");
    }

    #[test]
    fn shortcut_identity_orders_modifiers_and_lowercases() {
        assert_eq!(shortcut_identity("Shift+Ctrl+S"), "ctrl+shift+s");
        assert_eq!(shortcut_identity("Alt+Shift+F4"), "alt+shift+f4");
        assert_eq!(shortcut_identity("Ctrl++"), "ctrl++");
        assert_eq!(shortcut_identity(""), "");
    }

    #[test]
    fn msaa_names_and_roles_are_cleaned() {
        assert_eq!(
            clean_msaa_name("Save\tCtrl+S"),
            ("Save".to_string(), Some("Ctrl+S".to_string()))
        );
        assert_eq!(
            clean_msaa_name("  Save   file  "),
            ("Save file".to_string(), None)
        );
        assert_eq!(
            clean_msaa_name(""),
            (String::new(), None)
        );
        assert_eq!(msaa_role_name(12), "menuitem");
        assert_eq!(msaa_role_name(43), "button");
        assert_eq!(msaa_role_name(37), "tabitem");
        assert_eq!(msaa_role_name(99), "");
        assert_eq!(variant_i32(&VARIANT::from(7i32)), Some(7));
        assert_eq!(variant_i32(&VARIANT::from(0i32)), Some(0));
    }

    #[test]
    fn help_chord_detection_matches_host_rules() {
        assert!(looks_like_help_chord("Ctrl+S"));
        assert!(looks_like_help_chord("F12"));
        assert!(looks_like_help_chord("Ctrl+Shift+P"));
        assert!(!looks_like_help_chord("Save"));
        assert!(!looks_like_help_chord("Ctrl+"));
        assert!(!looks_like_help_chord("F25"));
    }

    #[test]
    fn shortcuts_action_rejects_other_foreground_without_scanning() {
        let fg = crate::win::foreground_hwnd();
        let mut hwnd = 1i64;
        while hwnd == fg {
            hwnd += 1;
        }
        let out = shortcuts_action(&json!({ "hwnd": hwnd.to_string(), "maxNodes": 600, "maxItems": 160, "maxMs": 1500 })).unwrap();
        assert_eq!(out["stale"], true);
        assert_eq!(out["truncated"], true);
        assert_eq!(out["shortcuts"].as_array().unwrap().len(), 0);
        assert_eq!(out["scanned"], 0);
        assert_eq!(out["msaa"], 0);
        assert!(out["ms"].is_u64());
    }

    #[test]
    fn request_bounds_use_defaults_and_clamps() {
        assert_eq!(int_field(&json!({}), "maxNodes", 600, 20, 2000), 600);
        assert_eq!(int_field(&json!({ "maxNodes": 0 }), "maxNodes", 600, 20, 2000), 600);
        assert_eq!(int_field(&json!({ "maxNodes": 5 }), "maxNodes", 600, 20, 2000), 20);
        assert_eq!(int_field(&json!({ "maxNodes": 9999 }), "maxNodes", 600, 20, 2000), 2000);
        assert_eq!(hwnd_field(&json!({ "hwnd": "123" })), 123);
        assert_eq!(hwnd_field(&json!({ "hwnd": 456 })), 456);
        assert_eq!(hwnd_field(&json!({})), 0);
    }
}