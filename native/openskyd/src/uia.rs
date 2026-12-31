//! Native UI Automation control observation for the `uia` and numbered `snap`
//! actions. Uses the ControlViewWalker through the UIAutomation COM client;
//! mirrors the PowerShell host's filtering, sensitive-field masking and
//! display-name normalization.

use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::ffi::c_void;
use std::rc::Rc;
use std::thread::sleep;
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, ExpandCollapseState_Expanded, IUIAutomation, IUIAutomationCacheRequest,
    IUIAutomationElement, IUIAutomationExpandCollapsePattern, IUIAutomationInvokePattern,
    IUIAutomationSelectionItemPattern, IUIAutomationTogglePattern, IUIAutomationTreeWalker,
    IUIAutomationValuePattern, TreeScope, TreeScope_Children, TreeScope_Element,
    UIA_AutomationIdPropertyId, UIA_BoundingRectanglePropertyId, UIA_ControlTypePropertyId,
    UIA_ExpandCollapsePatternId, UIA_HasKeyboardFocusPropertyId, UIA_HelpTextPropertyId,
    UIA_InvokePatternId, UIA_IsOffscreenPropertyId, UIA_IsPasswordPropertyId, UIA_NamePropertyId,
    UIA_SelectionItemPatternId, UIA_TogglePatternId, UIA_ValuePatternId,
};

#[derive(Clone)]
pub struct UiaItem {
    pub id: i32,
    pub iid: Option<String>,
    pub element: Option<IUIAutomationElement>,
    pub name: String,
    pub role: String,
    pub focused: bool,
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub invoke: bool,
    pub settable: bool,
    pub value_empty: bool,
    pub action: &'static str,
    pub sensitive: bool,
    pub is_password: bool,
    pub automation_id: String,
    pub window: i64,
}

impl UiaItem {
    pub fn to_uia_json(&self) -> Value {
        json!({
            "name": self.name,
            "role": self.role,
            "focused": self.focused,
            "x": self.x,
            "y": self.y,
            "w": self.w,
            "h": self.h,
            "invoke": self.invoke,
            "settable": self.settable,
            "valueEmpty": self.settable && self.value_empty,
            "sensitive": self.sensitive,
            "isPassword": self.is_password,
            "iid": self.iid,
            "automationId": self.automation_id,
        })
    }

    pub fn to_numbered_json(&self) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "role": self.role,
            "focused": self.focused,
            "x": self.x,
            "y": self.y,
            "w": self.w,
            "h": self.h,
            "invoke": self.invoke,
            "settable": self.settable,
            "valueEmpty": self.settable && self.value_empty,
            "sensitive": self.sensitive,
            "isPassword": self.is_password,
            "automationId": self.automation_id,
            "iid": self.iid.clone().unwrap_or_default(),
            "source": "uia",
            "window": self.window,
        })
    }
}

pub(crate) fn role_name(ct: i32) -> &'static str {
    use windows::Win32::UI::Accessibility::*;
    match ct {
        x if x == UIA_ButtonControlTypeId.0 => "button",
        x if x == UIA_CalendarControlTypeId.0 => "calendar",
        x if x == UIA_CheckBoxControlTypeId.0 => "checkbox",
        x if x == UIA_ComboBoxControlTypeId.0 => "combobox",
        x if x == UIA_EditControlTypeId.0 => "edit",
        x if x == UIA_HyperlinkControlTypeId.0 => "hyperlink",
        x if x == UIA_ImageControlTypeId.0 => "image",
        x if x == UIA_ListItemControlTypeId.0 => "listitem",
        x if x == UIA_ListControlTypeId.0 => "list",
        x if x == UIA_MenuControlTypeId.0 => "menu",
        x if x == UIA_MenuBarControlTypeId.0 => "menubar",
        x if x == UIA_MenuItemControlTypeId.0 => "menuitem",
        x if x == UIA_ProgressBarControlTypeId.0 => "progressbar",
        x if x == UIA_RadioButtonControlTypeId.0 => "radiobutton",
        x if x == UIA_ScrollBarControlTypeId.0 => "scrollbar",
        x if x == UIA_SliderControlTypeId.0 => "slider",
        x if x == UIA_SpinnerControlTypeId.0 => "spinner",
        x if x == UIA_StatusBarControlTypeId.0 => "statusbar",
        x if x == UIA_TabControlTypeId.0 => "tab",
        x if x == UIA_TabItemControlTypeId.0 => "tabitem",
        x if x == UIA_TextControlTypeId.0 => "text",
        x if x == UIA_ToolBarControlTypeId.0 => "toolbar",
        x if x == UIA_ToolTipControlTypeId.0 => "tooltip",
        x if x == UIA_TreeControlTypeId.0 => "tree",
        x if x == UIA_TreeItemControlTypeId.0 => "treeitem",
        x if x == UIA_CustomControlTypeId.0 => "custom",
        x if x == UIA_GroupControlTypeId.0 => "group",
        x if x == UIA_ThumbControlTypeId.0 => "thumb",
        x if x == UIA_DataGridControlTypeId.0 => "datagrid",
        x if x == UIA_DataItemControlTypeId.0 => "dataitem",
        x if x == UIA_DocumentControlTypeId.0 => "document",
        x if x == UIA_SplitButtonControlTypeId.0 => "splitbutton",
        x if x == UIA_WindowControlTypeId.0 => "window",
        x if x == UIA_PaneControlTypeId.0 => "pane",
        x if x == UIA_HeaderControlTypeId.0 => "header",
        x if x == UIA_HeaderItemControlTypeId.0 => "headeritem",
        x if x == UIA_TableControlTypeId.0 => "table",
        x if x == UIA_TitleBarControlTypeId.0 => "titlebar",
        x if x == UIA_SeparatorControlTypeId.0 => "separator",
        _ => "",
    }
}

fn is_invoke_role(role: &str) -> bool {
    matches!(
        role,
        "button"
            | "checkbox"
            | "radiobutton"
            | "menuitem"
            | "tabitem"
            | "splitbutton"
            | "hyperlink"
            | "listitem"
            | "treeitem"
            | "dataitem"
            | "togglebutton"
            | "pane"
            | "custom"
    )
}

/// ASCII keywords must sit on word boundaries so labels like "Shipping" do
/// not trip the "pin" rule; CJK keywords stay substring matches.
fn keyword_match(haystack: &str, word: &str) -> bool {
    if !word.is_ascii() {
        return haystack.contains(word);
    }
    let hb = haystack.as_bytes();
    let wb = word.as_bytes();
    if wb.is_empty() || hb.len() < wb.len() {
        return false;
    }
    for start in 0..=hb.len() - wb.len() {
        if &hb[start..start + wb.len()] != wb {
            continue;
        }
        let before = haystack[..start].chars().last();
        let after = haystack[start + wb.len()..].chars().next();
        let ok_before = before.map(|c| !c.is_ascii_alphanumeric()).unwrap_or(true);
        let ok_after = after.map(|c| !c.is_ascii_alphanumeric()).unwrap_or(true);
        if ok_before && ok_after {
            return true;
        }
    }
    false
}

fn contains_any_sub(haystack: &str, needles: &[&str]) -> bool {
    needles.iter().any(|n| haystack.contains(n))
}

fn contains_any_word(haystack: &str, needles: &[&str]) -> bool {
    needles.iter().any(|n| keyword_match(haystack, n))
}

/// Mirrors the PowerShell host's `SensitiveIdRe` / `SensitiveLabelRe`.
pub fn is_sensitive_field(aid: &str, label: &str) -> bool {
    let a = aid.to_lowercase();
    if !a.is_empty() {
        let id_sub = contains_any_sub(
            &a,
            &[
                "password",
                "passwd",
                "passcode",
                "密码",
                "密碼",
                "otp",
                "onetime",
                "one-time",
                "one time",
                "verification",
                "securitycode",
                "cvv",
                "cvc",
                "cardnum",
                "cardnumber",
                "creditcard",
                "验证码",
            ],
        );
        if id_sub || contains_any_word(&a, &["pwd"]) {
            return true;
        }
    }
    let l = label.to_lowercase();
    if l.is_empty() {
        return false;
    }
    let w = l.split_whitespace().collect::<Vec<_>>().join(" ");
    let label_sub = contains_any_sub(
        &w,
        &[
            "password",
            "passwd",
            "passcode",
            "密码",
            "密碼",
            "口令",
            "验证码",
            "校验码",
            "动态码",
            "安全码",
            "onetime",
            "one time",
            "one-time",
            "verificationcode",
            "verification code",
            "verification-code",
            "securitycode",
            "security code",
            "security-code",
            "cardnumber",
            "card number",
            "creditcard",
            "credit card",
            "银行卡",
            "信用卡",
            "卡号",
        ],
    );
    label_sub || contains_any_word(&w, &["pwd", "pin", "otp", "cvv", "cvc"])
}

fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn truncate_chars(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

fn uia_display_name(name: &str, auto_id: &str, editable: bool, sensitive: bool) -> String {
    let mut display = name.to_string();
    if display.trim().is_empty() {
        if editable {
            display = if sensitive { "Password field".to_string() } else { "Text input".to_string() };
        } else {
            display = auto_id.to_string();
        }
    }
    if display.trim().is_empty() {
        return String::new();
    }
    display = collapse_ws(&display);
    if sensitive {
        let mut base = display.clone();
        if let Some(idx) = base.rfind('[') {
            let suffix = base[idx..].to_lowercase();
            if suffix.contains("password field") || suffix.contains("sensitive") {
                base = base[..idx].trim().to_string();
            }
        }
        let lower = base.to_lowercase();
        let is_base = matches!(
            lower.as_str(),
            "password" | "passwd" | "pwd" | "密码" | "密碼" | "口令" | "passcode" | "pin" | "text input"
        );
        display = if is_base {
            format!("{base} [password field - input blocked]")
        } else {
            "Password field [password field - input blocked]".to_string()
        };
        truncate_chars(&display, 96)
    } else {
        truncate_chars(&display, 96)
    }
}

pub(crate) fn create_automation() -> Option<IUIAutomation> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()
    }
}

fn has_invoke(el: &IUIAutomationElement, cached: bool) -> bool {
    unsafe {
        if cached {
            el.GetCachedPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
                .is_ok()
        } else {
            el.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
                .is_ok()
        }
    }
}

fn has_value(el: &IUIAutomationElement, cached: bool) -> bool {
    unsafe {
        if cached {
            el.GetCachedPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                .is_ok()
        } else {
            el.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                .is_ok()
        }
    }
}

fn value_is_empty(el: &IUIAutomationElement, cached: bool) -> bool {
    unsafe {
        let pat = if cached {
            el.GetCachedPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
        } else {
            el.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
        };
        match pat {
            Ok(p) => {
                let value = if cached {
                    p.CachedValue().or_else(|_| p.CurrentValue())
                } else {
                    p.CurrentValue()
                };
                value.map(|v| v.to_string().is_empty()).unwrap_or(false)
            }
            Err(_) => false,
        }
    }
}

fn has_toggle(el: &IUIAutomationElement, cached: bool) -> bool {
    unsafe {
        if cached {
            el.GetCachedPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId)
                .is_ok()
        } else {
            el.GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId)
                .is_ok()
        }
    }
}

fn has_selection_item(el: &IUIAutomationElement, cached: bool) -> bool {
    unsafe {
        if cached {
            el.GetCachedPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)
                .is_ok()
        } else {
            el.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)
                .is_ok()
        }
    }
}

fn has_expand_collapse(el: &IUIAutomationElement, cached: bool) -> bool {
    unsafe {
        if cached {
            el.GetCachedPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId)
                .is_ok()
        } else {
            el.GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId)
                .is_ok()
        }
    }
}

// Semantic single-click action for a UIA control. InvokePattern stays first
// for controls that already support it; controls such as checkboxes, radio
// buttons, tabs/list items and combo boxes use their native pattern so a click
// can complete in the background without stealing focus or moving the cursor.
fn pattern_action_kind(
    role: &str,
    invoke_ok: bool,
    toggle_ok: bool,
    select_ok: bool,
    expand_ok: bool,
    invoke_role: bool,
) -> &'static str {
    let prefer_pattern = matches!(
        role,
        "checkbox" | "radiobutton" | "togglebutton" | "tabitem" | "listitem" | "dataitem"
    );
    if invoke_role && invoke_ok && !prefer_pattern {
        return "invoke";
    }
    let chosen = match role {
        "checkbox" | "togglebutton" if toggle_ok => "toggle",
        "radiobutton" if select_ok => "select",
        "radiobutton" if toggle_ok => "toggle",
        "tabitem" | "listitem" | "treeitem" | "dataitem" if select_ok => "select",
        "treeitem" | "combobox" | "menuitem" | "splitbutton" if expand_ok => "expand",
        _ => "",
    };
    if !chosen.is_empty() {
        return chosen;
    }
    if invoke_role && invoke_ok {
        return "invoke";
    }
    ""
}

fn wants_pattern_probe(role: &str) -> bool {
    matches!(
        role,
        "checkbox"
            | "radiobutton"
            | "togglebutton"
            | "tabitem"
            | "listitem"
            | "treeitem"
            | "dataitem"
            | "combobox"
            | "menuitem"
            | "splitbutton"
    )
}

fn build_cache_request(
    automation: &IUIAutomation,
    scope: TreeScope,
    with_help: bool,
) -> Option<IUIAutomationCacheRequest> {
    unsafe {
        let cache = automation.CreateCacheRequest().ok()?;
        cache.SetTreeScope(scope).ok()?;
        for prop in [
            UIA_NamePropertyId,
            UIA_ControlTypePropertyId,
            UIA_BoundingRectanglePropertyId,
            UIA_IsOffscreenPropertyId,
            UIA_AutomationIdPropertyId,
            UIA_IsPasswordPropertyId,
            UIA_HasKeyboardFocusPropertyId,
        ] {
            if cache.AddProperty(prop).is_err() {
                return None;
            }
        }
        if with_help && cache.AddProperty(UIA_HelpTextPropertyId).is_err() {
            return None;
        }
        if cache.AddPattern(UIA_InvokePatternId).is_err() {
            return None;
        }
        if cache.AddPattern(UIA_ValuePatternId).is_err() {
            return None;
        }
        if cache.AddPattern(UIA_TogglePatternId).is_err() {
            return None;
        }
        if cache.AddPattern(UIA_SelectionItemPatternId).is_err() {
            return None;
        }
        if cache.AddPattern(UIA_ExpandCollapsePatternId).is_err() {
            return None;
        }
        Some(cache)
    }
}

struct UiaCaches {
    element: IUIAutomationCacheRequest,
    children: IUIAutomationCacheRequest,
    children_help: Option<IUIAutomationCacheRequest>,
}

impl UiaCaches {
    fn new(automation: &IUIAutomation) -> Option<Self> {
        let element = build_cache_request(automation, TreeScope_Element, false)?;
        let children = build_cache_request(automation, TreeScope_Children, false)?;
        let children_help = build_cache_request(automation, TreeScope_Children, true);
        Some(Self {
            element,
            children,
            children_help,
        })
    }
}

struct UiaContext {
    automation: IUIAutomation,
    walker: IUIAutomationTreeWalker,
    caches: Option<UiaCaches>,
}

thread_local! {
    static UIA_CONTEXT: RefCell<Option<Rc<UiaContext>>> = const { RefCell::new(None) };
}

fn uia_context() -> Option<Rc<UiaContext>> {
    UIA_CONTEXT.with(|cell| {
        if let Some(ctx) = cell.borrow().as_ref() {
            return Some(ctx.clone());
        }
        let automation = create_automation()?;
        let walker = unsafe { automation.ControlViewWalker() }.ok()?;
        let caches = UiaCaches::new(&automation);
        let ctx = Rc::new(UiaContext {
            automation,
            walker,
            caches,
        });
        *cell.borrow_mut() = Some(ctx.clone());
        Some(ctx)
    })
}

fn is_small_tree(hwnd: i64) -> bool {
    let cls = crate::win::window_class_of(hwnd).to_ascii_lowercase();
    cls.contains("chrome_widgetwin")
        || cls.contains("chrome_renderwidgethost")
        || cls.contains("electron")
}

fn is_big_role(role: &str) -> bool {
    matches!(
        role,
        "list"
            | "tree"
            | "table"
            | "document"
            | "datagrid"
            | "listitem"
            | "treeitem"
            | "dataitem"
            | "menu"
            | "menubar"
            | "toolbar"
    )
}

fn is_leaf_role(role: &str) -> bool {
    matches!(
        role,
        "button"
            | "checkbox"
            | "radiobutton"
            | "hyperlink"
            | "image"
            | "progressbar"
            | "scrollbar"
            | "separator"
    )
}

fn prefer_bulk_children(role: &str) -> bool {
    !matches!(
        role,
        "button"
            | "checkbox"
            | "radiobutton"
            | "edit"
            | "hyperlink"
            | "image"
            | "progressbar"
            | "scrollbar"
            | "separator"
    )
}

fn element_item_and_role(
    el: &IUIAutomationElement,
    cached: bool,
    cached_help: bool,
) -> (Option<UiaItem>, String) {
    unsafe {
        let offscreen = if cached {
            match el.CachedIsOffscreen() {
                Ok(b) => b.as_bool(),
                Err(_) => return (None, String::new()),
            }
        } else {
            el.CurrentIsOffscreen().map(|b| b.as_bool()).unwrap_or(true)
        };
        let ct = if cached {
            let value = el.CachedControlType().map(|c| c.0).unwrap_or(0);
            if value != 0 {
                value
            } else {
                el.CurrentControlType().map(|c| c.0).unwrap_or(0)
            }
        } else {
            el.CurrentControlType().map(|c| c.0).unwrap_or(0)
        };
        let role = role_name(ct).to_string();
        if offscreen {
            return (None, role);
        }
        let r: RECT = if cached {
            match el.CachedBoundingRectangle() {
                Ok(rect) => rect,
                Err(_) => return (None, String::new()),
            }
        } else {
            match el.CurrentBoundingRectangle() {
                Ok(rect) => rect,
                Err(_) => return (None, role),
            }
        };
        let rw = f64::from(r.right - r.left);
        let rh = f64::from(r.bottom - r.top);
        if rw <= 2.0 || rh <= 2.0 || !rw.is_finite() || !rh.is_finite() {
            return (None, role);
        }
        let auto_id = if cached {
            el.CachedAutomationId()
                .map(|s| s.to_string())
                .unwrap_or_default()
        } else {
            el.CurrentAutomationId().map(|s| s.to_string()).unwrap_or_default()
        };
        let mut name = if cached {
            el.CachedName().map(|s| s.to_string()).unwrap_or_default()
        } else {
            el.CurrentName().map(|s| s.to_string()).unwrap_or_default()
        };
        if name.trim().is_empty() {
            name = if cached && cached_help {
                el.CachedHelpText().map(|s| s.to_string()).unwrap_or_default()
            } else if cached {
                el.CurrentHelpText().map(|s| s.to_string()).unwrap_or_default()
            } else {
                el.CurrentHelpText().map(|s| s.to_string()).unwrap_or_default()
            };
        }
        let is_password = if cached {
            el.CachedIsPassword()
                .map(|b| b.as_bool())
                .unwrap_or(false)
        } else {
            el.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(false)
        };
        let editable = matches!(role.as_str(), "edit" | "document" | "combobox");
        if name.trim().is_empty() && !editable && auto_id.trim().is_empty() {
            return (None, role);
        }
        let mut sensitive = is_password;
        if !sensitive && (role == "edit" || role == "combobox") {
            sensitive = is_sensitive_field(&auto_id, &name);
        }
        let display_name = uia_display_name(&name, &auto_id, editable, sensitive);
        if display_name.is_empty() {
            return (None, role);
        }
        let focused = if cached {
            el.CachedHasKeyboardFocus()
                .map(|b| b.as_bool())
                .unwrap_or(false)
        } else {
            el.CurrentHasKeyboardFocus().map(|b| b.as_bool()).unwrap_or(false)
        };
        let has_invoke_pattern = is_invoke_role(&role) && has_invoke(el, cached);
        let action = if wants_pattern_probe(&role) {
            pattern_action_kind(
                &role,
                has_invoke_pattern,
                has_toggle(el, cached),
                has_selection_item(el, cached),
                has_expand_collapse(el, cached),
                is_invoke_role(&role),
            )
        } else if has_invoke_pattern {
            "invoke"
        } else {
            ""
        };
        let invoke = !action.is_empty();
        let settable = editable && !sensitive && has_value(el, cached);
        let value_empty = settable && value_is_empty(el, cached);
        let needs_handle = invoke || settable;
        (
            Some(UiaItem {
                id: 0,
                iid: None,
                element: if needs_handle { Some(el.clone()) } else { None },
                name: display_name,
                role: role.clone(),
                focused,
                x: r.left,
                y: r.top,
                w: (rw.round() as i32).max(1),
                h: (rh.round() as i32).max(1),
                invoke,
                settable,
                value_empty,
                action,
                sensitive,
                is_password: sensitive,
                automation_id: if sensitive { String::new() } else { auto_id },
                window: 0,
            }),
            role,
        )
    }
}

/// BFS ControlView scan matching the PowerShell host's `ScanUia` filtering.
/// Reads cached UIA properties/patterns and falls back to live property reads
/// for providers that reject a cache request, so one slow provider cannot
/// disable caching for the rest of the tree.
pub fn scan_uia(hwnd: i64, max_nodes: usize, max_items: usize, budget_ms: u64) -> Vec<UiaItem> {
    if hwnd == 0 || max_nodes == 0 || max_items == 0 {
        return Vec::new();
    }
    let Some(ctx) = uia_context() else {
        return Vec::new();
    };
    let Some(root) = (unsafe {
        ctx.automation
            .ElementFromHandle(HWND(hwnd as *mut c_void))
            .ok()
    }) else {
        return Vec::new();
    };
    let walker = &ctx.walker;
    let caches = ctx.caches.as_ref();
    let use_props = caches.is_some();
    let small_tree = is_small_tree(hwnd);
    // Mirror the PowerShell host's cached-control tree scan for every window
    // class: request cached children in bulk for container nodes, using the
    // HelpText cache for small Chromium/Electron pane/window nodes so unnamed
    // controls keep their label. If a bulk request fails, keep the cache for
    // other nodes and fall back to per-element BuildUpdatedCache + live
    // walker calls (or pure live reads when caching is unavailable).
    let mut cache_active = use_props;
    let deadline = if budget_ms > 0 {
        Some(Instant::now() + Duration::from_millis(budget_ms))
    } else {
        None
    };
    struct Node {
        element: IUIAutomationElement,
        depth: i32,
        cache_kids: bool,
        help_kids: bool,
    }
    let mut out = Vec::new();
    let mut queue: VecDeque<Node> = VecDeque::new();
    queue.push_back(Node {
        element: root,
        depth: 0,
        cache_kids: cache_active,
        help_kids: small_tree && caches.map(|c| c.children_help.is_some()).unwrap_or(false),
    });
    let mut visited = 0usize;
    while let Some(node) = queue.pop_front() {
        if out.len() >= max_items || visited >= max_nodes {
            break;
        }
        if let Some(d) = deadline {
            if Instant::now() >= d {
                break;
            }
        }
        let mut cached_kids: Option<Vec<IUIAutomationElement>> = None;
        let mut kids_have_help = false;
        if cache_active && node.cache_kids {
            if let Some(cache_set) = caches {
                let use_help = node.help_kids && cache_set.children_help.is_some();
                let request = if use_help {
                    cache_set.children_help.as_ref().unwrap_or(&cache_set.children)
                } else {
                    &cache_set.children
                };
                let attempt = unsafe {
                    node.element
                        .BuildUpdatedCache(request)
                        .and_then(|updated| updated.GetCachedChildren())
                };
                match attempt {
                    Ok(array) => {
                        let count = unsafe { array.Length() }.unwrap_or(0).max(0);
                        let mut kids = Vec::with_capacity(count as usize);
                        for i in 0..count {
                            if let Ok(child) = unsafe { array.GetElement(i) } {
                                kids.push(child);
                            }
                        }
                        kids_have_help = use_help;
                        cached_kids = Some(kids);
                    }
                    Err(e) if e.code().is_ok() => {
                        // IUIAutomationElement::GetCachedChildren returns
                        // S_OK with a null array when the provider has no
                        // cached children for this node. .NET's
                        // CachedChildren exposes that as an empty collection
                        // and keeps using bulk caching; windows-rs surfaces
                        // it as Err(HRESULT 0). Keep the cache active.
                        kids_have_help = use_help;
                        cached_kids = Some(Vec::new());
                    }
                    Err(_) => cache_active = false,
                }
            }
        }
        let mut child: Option<IUIAutomationElement> = None;
        let mut child_cached = false;
        let mut walk_child: Option<IUIAutomationElement> = None;
        let mut child_index = 0usize;
        if let Some(kids) = cached_kids.as_ref() {
            if let Some(first) = kids.first() {
                child = Some(first.clone());
                child_cached = true;
                child_index = 1;
            }
        } else if small_tree {
            if let Some(cache_set) = caches {
                if let Some(live) = unsafe { walker.GetFirstChildElement(&node.element) }.ok() {
                    match unsafe { live.BuildUpdatedCache(&cache_set.element) } {
                        Ok(cached) => {
                            child = Some(cached);
                            child_cached = true;
                        }
                        Err(_) => child = Some(live.clone()),
                    }
                walk_child = Some(live);
                }
            } else {
                child = unsafe { walker.GetFirstChildElement(&node.element) }.ok();
            }
        } else if cache_active {
            if let Some(cache_set) = caches {
                match unsafe {
                    walker.GetFirstChildElementBuildCache(&node.element, &cache_set.element)
                } {
                    Ok(first) => {
                        child = Some(first);
                        child_cached = true;
                    }
                    Err(_) => {
                        cache_active = false;
                        child = unsafe { walker.GetFirstChildElement(&node.element) }.ok();
                    }
                }
            }
        } else {
            child = unsafe { walker.GetFirstChildElement(&node.element) }.ok();
        }
        while let Some(current) = child.take() {
            if out.len() >= max_items || visited >= max_nodes {
                break;
            }
            if let Some(d) = deadline {
                if Instant::now() >= d {
                    break;
                }
            }
            visited += 1;
            let walk_current = walk_child.take().unwrap_or_else(|| current.clone());
            let item_cached = child_cached && use_props;
            let (item, role) = if item_cached {
                element_item_and_role(&current, true, kids_have_help)
            } else {
                element_item_and_role(&current, false, false)
            };
            if let Some(mut found) = item {
                found.window = hwnd;
                out.push(found);
            }
            if node.depth < 6 && (!small_tree || !is_leaf_role(&role)) {
                let can_cache_kids = cache_active
                    && use_props
                    && prefer_bulk_children(&role)
                    && (small_tree || (!role.is_empty() && !is_big_role(&role)));
                let help_kids = can_cache_kids
                    && small_tree
                    && caches.map(|c| c.children_help.is_some()).unwrap_or(false)
                    && (role == "pane" || role == "window");
                queue.push_back(Node {
                    element: walk_current.clone(),
                    depth: node.depth + 1,
                    cache_kids: can_cache_kids,
                    help_kids,
                });
            }
            if let Some(kids) = cached_kids.as_ref() {
                child = kids.get(child_index).cloned();
                child_index += 1;
                child_cached = child.is_some();
            } else if small_tree {
                if let Some(cache_set) = caches {
                    if let Some(live) = unsafe { walker.GetNextSiblingElement(&walk_current) }.ok() {
                        match unsafe { live.BuildUpdatedCache(&cache_set.element) } {
                            Ok(cached) => {
                                child = Some(cached);
                                child_cached = true;
                            }
                            Err(_) => {
                                child = Some(live.clone());
                                child_cached = false;
                            }
                        }
                        walk_child = Some(live);
                    }
                } else {
                    child = unsafe { walker.GetNextSiblingElement(&walk_current) }.ok();
                    child_cached = false;
                }
            } else if cache_active {
                if let Some(cache_set) = caches {
                    match unsafe {
                        walker.GetNextSiblingElementBuildCache(&current, &cache_set.element)
                    } {
                        Ok(next) => {
                            child = Some(next);
                            child_cached = true;
                        }
                        Err(_) => {
                            cache_active = false;
                            child = unsafe { walker.GetNextSiblingElement(&current) }.ok();
                            child_cached = false;
                        }
                    }
                }
            } else {
                child = unsafe { walker.GetNextSiblingElement(&current) }.ok();
                child_cached = false;
            }
        }
    }
    out
}
struct HandleEntry {
    element: IUIAutomationElement,
    at: Instant,
    sensitive: bool,
    action: &'static str,
}

struct HandleStore {
    seq: u64,
    last_cleanup: Instant,
    map: HashMap<String, HandleEntry>,
}

#[derive(Clone)]
pub struct HandleSnapshot {
    pub element: IUIAutomationElement,
    pub sensitive: bool,
    pub action: &'static str,
}

thread_local! {
    static HANDLES: RefCell<HandleStore> = RefCell::new(HandleStore {
        seq: 0,
        last_cleanup: Instant::now(),
        map: HashMap::new(),
    });
}

fn prune_handles(store: &mut HandleStore, now: Instant) {
    if store.map.len() > 512 {
        let mut ids: Vec<(u64, String)> = store
            .map
            .keys()
            .filter_map(|k| k.parse::<u64>().ok().map(|id| (id, k.clone())))
            .collect();
        ids.sort_by_key(|(id, _)| *id);
        let remove_count = store.map.len().saturating_sub(512);
        for (_, key) in ids.into_iter().take(remove_count) {
            store.map.remove(&key);
        }
        // Non-numeric keys are never created, but keep the store bounded even
        // if a malformed entry somehow enters it.
        if store.map.len() > 512 {
            let mut extra: Vec<String> = store.map.keys().cloned().collect();
            extra.sort();
            for key in extra.into_iter().take(store.map.len() - 512) {
                if key.parse::<u64>().is_err() {
                    store.map.remove(&key);
                }
            }
        }
    }
    if now.saturating_duration_since(store.last_cleanup) >= Duration::from_secs(1) {
        let cutoff = now.checked_sub(Duration::from_secs(60));
        if let Some(cutoff) = cutoff {
            store.map.retain(|_, e| e.at >= cutoff);
        }
        store.last_cleanup = now;
    }
}

pub fn register_handles(items: &mut [UiaItem]) {
    ensure_com();
    let now = Instant::now();
    HANDLES.with(|cell| {
        let mut store = cell.borrow_mut();
        prune_handles(&mut store, now);
        for it in items.iter_mut() {
            if !(it.invoke || it.settable) {
                continue;
            }
            let Some(el) = it.element.clone() else {
                continue;
            };
            store.seq = store.seq.saturating_add(1);
            let iid = store.seq.to_string();
            store.map.insert(
                iid.clone(),
                HandleEntry {
                    element: el,
                    at: now,
                    sensitive: it.sensitive,
                    action: it.action,
                },
            );
            it.iid = Some(iid);
        }
    });
}

pub fn lookup_handle(iid: &str) -> Option<HandleSnapshot> {
    if iid.is_empty() {
        return None;
    }
    HANDLES.with(|cell| {
        cell.borrow().map.get(iid).map(|e| HandleSnapshot {
            element: e.element.clone(),
            sensitive: e.sensitive,
            action: e.action,
        })
    })
}

pub fn remove_handle(iid: &str) {
    if iid.is_empty() {
        return;
    }
    HANDLES.with(|cell| {
        cell.borrow_mut().map.remove(iid);
    });
}

/// Drop cached UIA element references without calling `Release` during process
/// teardown. Cross-process providers (Chromium/Electron) can block while
/// disconnecting once the RPC loop has ended; the process is exiting anyway.
pub fn leak_handles_on_exit() {
    HANDLES.with(|cell| {
        let mut store = cell.borrow_mut();
        for (_, entry) in store.map.drain() {
            std::mem::forget(entry.element);
        }
    });
}

pub fn ensure_com() {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
}

fn request_target_hwnd(req: &Value) -> i64 {
    match req.get("targetHwnd") {
        Some(Value::String(s)) => s.trim().parse::<i64>().unwrap_or(0),
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0),
        _ => 0,
    }
}

fn request_iid(req: &Value) -> String {
    match req.get("iid") {
        Some(Value::String(s)) => s.trim().to_string(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

fn request_dry(req: &Value) -> bool {
    req.get("dry").and_then(Value::as_bool).unwrap_or(false)
}

/// Scan and register actionable handles, returning JSON-ready items. Shared by
/// the `uia` action and `state` so both expose the same `iid` contract.
pub fn scan_uia_items_json(
    hwnd: i64,
    max_nodes: usize,
    max_items: usize,
    budget_ms: u64,
) -> Vec<Value> {
    let mut items = scan_uia(hwnd, max_nodes, max_items, budget_ms);
    register_handles(&mut items);
    items.iter().map(UiaItem::to_uia_json).collect()
}

/// Returns `{ items: [...] }` for the `uia` RPC action.
pub fn uia_action_json(req: &Value) -> Result<Value, String> {
    let max_nodes = req
        .get("maxNodes")
        .and_then(Value::as_i64)
        .filter(|v| *v > 0)
        .unwrap_or(400)
        .clamp(1, 5000) as usize;
    let max_items = req
        .get("maxItems")
        .and_then(Value::as_i64)
        .filter(|v| *v > 0)
        .unwrap_or(48)
        .clamp(1, 2000) as usize;
    let budget = req
        .get("budgetMs")
        .and_then(Value::as_i64)
        .unwrap_or(350)
        .clamp(1, 5000) as u64;
    let mut hwnd = req
        .get("hwnd")
        .and_then(|v| match v {
            Value::String(s) => s.trim().parse::<i64>().ok(),
            Value::Number(n) => n.as_i64(),
            _ => None,
        })
        .unwrap_or(0);
    if hwnd == 0 {
        hwnd = crate::win::foreground_hwnd();
    }
    let items = scan_uia_items_json(hwnd, max_nodes, max_items, budget);
    Ok(json!({ "items": items }))
}

pub fn invoke_action(req: &Value) -> Result<Value, String> {
    if request_dry(req) {
        return Ok(json!(true));
    }
    ensure_com();
    let iid = request_iid(req);
    let entry = lookup_handle(&iid).ok_or_else(|| "That control handle is stale.".to_string())?;
    let borrow = req.get("borrow").and_then(Value::as_bool).unwrap_or(false);
    let target = request_target_hwnd(req);
    if borrow {
        crate::input::remember_invoke_foreground();
    }
    let kind = if entry.action.is_empty() { "invoke" } else { entry.action };
    let outcome: Result<(), String> = unsafe {
        match kind {
            "toggle" => entry
                .element
                .GetCachedPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId)
                .or_else(|_| {
                    entry
                        .element
                        .GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId)
                })
                .and_then(|p| p.Toggle())
                .map_err(|_| "Control does not support TogglePattern.".to_string()),
            "select" => entry
                .element
                .GetCachedPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)
                .or_else(|_| {
                    entry
                        .element
                        .GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)
                })
                .and_then(|p| p.Select())
                .map_err(|_| "Control does not support SelectionItemPattern.".to_string()),
            "expand" => {
                let pat = entry
                    .element
                    .GetCachedPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId)
                    .or_else(|_| {
                        entry
                            .element
                            .GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId)
                    });
                match pat {
                    Ok(p) => match p.CurrentExpandCollapseState() {
                        Ok(state) if state == ExpandCollapseState_Expanded => p.Collapse(),
                        _ => p.Expand(),
                    }
                    .map_err(|_| "Control does not support ExpandCollapsePattern.".to_string()),
                    Err(_) => Err("Control does not support ExpandCollapsePattern.".to_string()),
                }
            }
            _ => {
                let pat = entry
                    .element
                    .GetCachedPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
                    .or_else(|_| {
                        entry
                            .element
                            .GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
                    });
                match pat {
                    Ok(p) => p.Invoke().map_err(|e| format!("Element no longer exists: {e}")),
                    Err(_) => Err("Control has no InvokePattern.".to_string()),
                }
            }
        }
    };
    match outcome {
        Ok(()) => {
            if borrow {
                sleep(Duration::from_millis(60));
                let _ = crate::input::restore_after_background(target);
            }
            Ok(json!(true))
        }
        Err(e) => {
            remove_handle(&iid);
            if borrow {
                let _ = crate::input::restore_after_background(target);
            }
            Err(e)
        }
    }
}

pub fn setvalue_action(req: &Value) -> Result<Value, String> {
    if request_dry(req) {
        return Ok(json!(true));
    }
    ensure_com();
    let iid = request_iid(req);
    let entry = lookup_handle(&iid).ok_or_else(|| "That control handle is stale.".to_string())?;
    let mut sensitive = entry.sensitive;
    if !sensitive {
        sensitive = unsafe {
            entry
                .element
                .CachedIsPassword()
                .or_else(|_| entry.element.CurrentIsPassword())
                .map(|b| b.as_bool())
                .unwrap_or(false)
        };
    }
    if sensitive {
        return Err("SensitiveFieldRefused: Refusing to set a password or sensitive field.".to_string());
    }
    let borrow = req.get("borrow").and_then(Value::as_bool).unwrap_or(false);
    let target = request_target_hwnd(req);
    if borrow {
        crate::input::remember_invoke_foreground();
    }
    let pat = unsafe {
        entry
            .element
            .GetCachedPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            .or_else(|_| {
                entry
                    .element
                    .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            })
    };
    let pat = match pat {
        Ok(p) => p,
        Err(_) => {
            if borrow {
                let _ = crate::input::restore_after_background(target);
            }
            return Ok(json!(false));
        }
    };
    let text = req.get("text").and_then(Value::as_str).unwrap_or("");
    let result = unsafe {
        let b = windows::core::BSTR::from(text);
        pat.SetValue(&b)
    };
    if borrow {
        if result.is_ok() {
            sleep(Duration::from_millis(40));
        }
        let _ = crate::input::restore_after_background(target);
    }
    match result {
        Ok(()) => Ok(json!(true)),
        Err(e) => {
            let msg = e.to_string();
            if msg.to_lowercase().contains("password") || msg.to_lowercase().contains("sensitive") {
                Err(msg)
            } else {
                Ok(json!(false))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sensitive_fields_are_detected_and_masked() {
        assert!(is_sensitive_field("passwordBox", ""));
        assert!(is_sensitive_field("", "请输入密码"));
        assert!(is_sensitive_field("otpCode", ""));
        assert!(is_sensitive_field("searchBox", "请输入PIN码"));
        assert!(!is_sensitive_field("searchBox", "搜索"));
        assert!(!is_sensitive_field("shippingAddress", "Shipping address"));
        assert_eq!(
            uia_display_name("密码", "", true, true),
            "密码 [password field - input blocked]"
        );
        assert_eq!(
            uia_display_name("Name", "", true, true),
            "Password field [password field - input blocked]"
        );
        assert_eq!(uia_display_name("  a   b ", "", false, false), "a b");
        assert_eq!(uia_display_name("", "", true, false), "Text input");
    }

    #[test]
    fn role_mapping_matches_common_control_types() {
        assert_eq!(role_name(50000), "button");
        assert_eq!(role_name(50004), "edit");
        assert_eq!(role_name(50008), "list");
        assert_eq!(role_name(50033), "pane");
        assert!(is_invoke_role("button"));
        assert!(!is_invoke_role("text"));
    }

    #[test]
    fn semantic_click_prefers_native_patterns_for_non_invoke_roles() {
        assert_eq!(pattern_action_kind("button", true, false, false, false, true), "invoke");
        assert_eq!(pattern_action_kind("checkbox", true, true, false, false, true), "toggle");
        assert_eq!(pattern_action_kind("checkbox", false, true, false, false, true), "toggle");
        assert_eq!(pattern_action_kind("checkbox", true, false, false, false, true), "invoke");
        assert_eq!(pattern_action_kind("radiobutton", true, false, true, false, true), "select");
        assert_eq!(pattern_action_kind("radiobutton", false, true, false, false, true), "toggle");
        assert_eq!(pattern_action_kind("tabitem", true, false, true, false, true), "select");
        assert_eq!(pattern_action_kind("listitem", true, false, true, false, true), "select");
        assert_eq!(pattern_action_kind("treeitem", false, false, true, true, true), "select");
        assert_eq!(pattern_action_kind("treeitem", false, false, false, true, true), "expand");
        assert_eq!(pattern_action_kind("combobox", false, false, false, true, false), "expand");
        assert_eq!(pattern_action_kind("menuitem", false, false, false, true, true), "expand");
        assert_eq!(pattern_action_kind("button", false, false, false, false, true), "");
        assert_eq!(pattern_action_kind("text", true, true, true, true, false), "");
        assert!(wants_pattern_probe("checkbox"));
        assert!(!wants_pattern_probe("button"));
    }

    use std::sync::atomic::{AtomicIsize, AtomicUsize, Ordering};

    static TEST_HWND: AtomicIsize = AtomicIsize::new(0);
    static TEST_CLICKED: AtomicUsize = AtomicUsize::new(0);

    unsafe extern "system" fn test_wndproc(
        hwnd: HWND,
        msg: u32,
        wparam: windows::Win32::Foundation::WPARAM,
        lparam: windows::Win32::Foundation::LPARAM,
    ) -> windows::Win32::Foundation::LRESULT {
        use windows::Win32::UI::WindowsAndMessaging::{
            DefWindowProcW, PostQuitMessage, BN_CLICKED, WM_COMMAND, WM_DESTROY,
        };
        if msg == WM_COMMAND {
            let id = (wparam.0 & 0xFFFF) as u16;
            let code = ((wparam.0 >> 16) & 0xFFFF) as u16;
            if id == 101 && code == BN_CLICKED as u16 {
                TEST_CLICKED.fetch_add(1, Ordering::SeqCst);
            }
            return windows::Win32::Foundation::LRESULT(0);
        }
        if msg == WM_DESTROY {
            PostQuitMessage(0);
            return windows::Win32::Foundation::LRESULT(0);
        }
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    struct TestForm {
        hwnd: HWND,
        thread: Option<std::thread::JoinHandle<()>>,
    }

    impl TestForm {
        fn spawn() -> Self {
            TEST_CLICKED.store(0, Ordering::SeqCst);
            TEST_HWND.store(0, Ordering::SeqCst);
            let thread = std::thread::spawn(|| unsafe {
                use windows::core::w;
                use windows::Win32::Foundation::{HINSTANCE, HWND};
                use windows::Win32::System::LibraryLoader::GetModuleHandleW;
                use windows::Win32::UI::WindowsAndMessaging::{
                    CreateWindowExW, DispatchMessageW, GetMessageW, HMENU, RegisterClassExW,
                    ShowWindow, TranslateMessage, MSG, SW_SHOWNOACTIVATE, WINDOW_EX_STYLE,
                    WINDOW_STYLE, WNDCLASSEXW,
                };
                let hinst = GetModuleHandleW(None).expect("module");
                let hinst = HINSTANCE(hinst.0);
                let class = w!("OpenskydNativeTestForm");
                let mut wc: WNDCLASSEXW = std::mem::zeroed();
                wc.cbSize = std::mem::size_of::<WNDCLASSEXW>() as u32;
                wc.lpfnWndProc = Some(test_wndproc);
                wc.hInstance = hinst;
                wc.lpszClassName = class;
                let _ = RegisterClassExW(&wc);
                let null_hwnd = HWND(std::ptr::null_mut());
                let null_menu = HMENU(std::ptr::null_mut());
                let hwnd = CreateWindowExW(
                    WINDOW_EX_STYLE(0x0800_0080), // NOACTIVATE | TOOLWINDOW
                    class,
                    w!("openskyd native test"),
                    WINDOW_STYLE(0x8000_0000), // WS_POPUP
                    40,
                    40,
                    320,
                    140,
                    null_hwnd,
                    null_menu,
                    hinst,
                    None,
                )
                .expect("window");
                let _btn = CreateWindowExW(
                    WINDOW_EX_STYLE(0),
                    w!("BUTTON"),
                    w!("Invoke"),
                    WINDOW_STYLE(0x5000_0000), // CHILD | VISIBLE
                    12,
                    12,
                    110,
                    30,
                    hwnd,
                    HMENU(101 as *mut c_void),
                    hinst,
                    None,
                )
                .expect("button");
                let _edit = CreateWindowExW(
                    WINDOW_EX_STYLE(0),
                    w!("EDIT"),
                    w!(""),
                    WINDOW_STYLE(0x5000_0080), // CHILD | VISIBLE | BORDER
                    12,
                    54,
                    280,
                    28,
                    hwnd,
                    HMENU(102 as *mut c_void),
                    hinst,
                    None,
                )
                .expect("edit");
                let _check = CreateWindowExW(
                    WINDOW_EX_STYLE(0),
                    w!("BUTTON"),
                    w!("Check"),
                    WINDOW_STYLE(0x5000_0003), // CHILD | VISIBLE | AUTOCHECKBOX
                    130,
                    12,
                    120,
                    30,
                    hwnd,
                    HMENU(103 as *mut c_void),
                    hinst,
                    None,
                )
                .expect("checkbox");
                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                TEST_HWND.store(hwnd.0 as isize, Ordering::SeqCst);
                let mut msg: MSG = std::mem::zeroed();
                while GetMessageW(&mut msg, null_hwnd, 0, 0).as_bool() {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            });
            let deadline = Instant::now() + Duration::from_secs(5);
            let mut raw = 0isize;
            while Instant::now() < deadline {
                raw = TEST_HWND.load(Ordering::SeqCst);
                if raw != 0 {
                    break;
                }
                sleep(Duration::from_millis(10));
            }
            assert_ne!(raw, 0, "test form window should appear");
            TestForm {
                hwnd: HWND(raw as *mut c_void),
                thread: Some(thread),
            }
        }
    }

    impl Drop for TestForm {
        fn drop(&mut self) {
            unsafe {
                use windows::Win32::Foundation::{LPARAM, WPARAM};
                use windows::Win32::UI::WindowsAndMessaging::{PostMessageW, WM_CLOSE};
                let _ = PostMessageW(self.hwnd, WM_CLOSE, WPARAM(0), LPARAM(0));
            }
            if let Some(t) = self.thread.take() {
                let _ = t.join();
            }
        }
    }

    #[test]
    fn native_uia_handles_invoke_and_set_value_without_moving_cursor() {
        use windows::Win32::UI::WindowsAndMessaging::{GetDlgItem, GetWindowTextW};
        let form = TestForm::spawn();
        sleep(Duration::from_millis(80));
        let mut items = scan_uia(form.hwnd.0 as isize as i64, 100, 20, 1500);
        register_handles(&mut items);
        let btn = items
            .iter()
            .find(|i| i.role == "button" && i.name == "Invoke")
            .expect("button item");
        assert!(btn.invoke);
        let biid = btn.iid.clone().expect("button iid");
        assert_eq!(invoke_action(&json!({ "iid": biid.clone() })).unwrap(), json!(true));
        sleep(Duration::from_millis(120));
        assert_eq!(TEST_CLICKED.load(Ordering::SeqCst), 1);

        let ciid = {
            let chk = items
                .iter()
                .find(|i| i.role == "checkbox" && i.name == "Check")
                .expect("checkbox item");
            assert!(chk.invoke, "checkbox should expose TogglePattern as a semantic click");
            assert_eq!(chk.action, "toggle");
            chk.iid.clone().expect("checkbox iid")
        };
        assert_eq!(invoke_action(&json!({ "iid": ciid })).unwrap(), json!(true));
        sleep(Duration::from_millis(120));
        unsafe {
            use windows::Win32::Foundation::{LPARAM, WPARAM};
            use windows::Win32::UI::WindowsAndMessaging::{BM_GETCHECK, SendMessageW};
            let ch = GetDlgItem(form.hwnd, 103).expect("checkbox handle");
            assert_eq!(
                SendMessageW(ch, BM_GETCHECK, WPARAM(0), LPARAM(0)).0,
                1,
                "TogglePattern should check the checkbox without pointer input"
            );
        }

        let edit = items
            .iter()
            .find(|i| i.role == "edit")
            .expect("edit item");
        assert!(edit.settable);
        assert!(edit.value_empty, "empty edit should be marked value_empty");
        let eiid = edit.iid.clone().expect("edit iid");
        assert_eq!(
            setvalue_action(&json!({ "iid": eiid.clone(), "text": "hello" })).unwrap(),
            json!(true)
        );
        sleep(Duration::from_millis(80));
        let after_items = scan_uia(form.hwnd.0 as isize as i64, 100, 20, 1500);
        let after_edit = after_items.iter().find(|i| i.role == "edit").expect("edit item after set");
        assert!(!after_edit.value_empty, "filled edit should not be marked value_empty");
        unsafe {
            let eh = GetDlgItem(form.hwnd, 102).expect("edit handle");
            let mut buf = [0u16; 64];
            let n = GetWindowTextW(eh, &mut buf);
            let text = String::from_utf16_lossy(&buf[..n.max(0) as usize]);
            assert_eq!(text, "hello");
        }

        let mut sens = edit.clone();
        sens.sensitive = true;
        sens.iid = None;
        let mut one = [sens];
        register_handles(&mut one);
        let siid = one[0].iid.clone().expect("sensitive iid");
        let err = setvalue_action(&json!({ "iid": siid, "text": "x" })).unwrap_err();
        assert!(err.contains("SensitiveFieldRefused"));

        remove_handle(&biid);
        let err = invoke_action(&json!({ "iid": biid })).unwrap_err();
        assert!(err.contains("stale"));
        let err = setvalue_action(&json!({ "iid": "99999999", "text": "x" })).unwrap_err();
        assert!(err.contains("stale"));
    }
}