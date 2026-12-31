//! Native screen capture, resizing, and JPEG encoding for the `snap` / `zoom`
//! RPC actions. Capture uses a top-down 32bpp DIB section so the pixel copy is
//! a single BitBlt; downscaling is a box filter (good for small UI text) and
//! upscaling for `zoom` is bilinear.

use crate::win::{
    clamp_to_virtual, foreground_info_current, primary_rect, resolve_monitor, virtual_screen_rect, Rect,
};
use jpeg_encoder::{ColorType, Encoder};
use serde_json::{json, Value};
use std::ffi::c_void;
use std::mem::size_of;
use std::ptr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::Instant;
use windows::core::Interface;
use windows::Win32::Foundation::HGLOBAL;
use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;
use windows::Win32::System::Com::{
    CoInitializeEx, COINIT_MULTITHREADED, STREAM_SEEK_END, STREAM_SEEK_SET,
};

type BOOL = i32;
type UINT = u32;
type DWORD = u32;
type HDC = *mut c_void;
type HBITMAP = *mut c_void;
type HGDIOBJ = *mut c_void;
type HWND = *mut c_void;

const DIB_RGB_COLORS: UINT = 0;
const SRCCOPY: DWORD = 0x00CC_0020;
const CAPTUREBLT: DWORD = 0x4000_0000;

#[repr(C)]
struct BitmapInfoHeader {
    bi_size: u32,
    bi_width: i32,
    bi_height: i32,
    bi_planes: u16,
    bi_bit_count: u16,
    bi_compression: u32,
    bi_size_image: u32,
    bi_x_pels_per_meter: i32,
    bi_y_pels_per_meter: i32,
    bi_clr_used: u32,
    bi_clr_important: u32,
}

#[repr(C)]
struct BitmapInfo {
    header: BitmapInfoHeader,
    colors: [u32; 3],
}

#[link(name = "gdi32")]
extern "system" {
    fn CreateCompatibleDC(hdc: HDC) -> HDC;
    fn CreateDIBSection(
        hdc: HDC,
        pbmi: *const BitmapInfo,
        usage: UINT,
        ppv_bits: *mut *mut c_void,
        h_section: *mut c_void,
        offset: DWORD,
    ) -> HBITMAP;
    fn SelectObject(hdc: HDC, h: HGDIOBJ) -> HGDIOBJ;
    fn BitBlt(
        hdc: HDC,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        hdc_src: HDC,
        x1: i32,
        y1: i32,
        rop: DWORD,
    ) -> BOOL;
    fn DeleteObject(h: HGDIOBJ) -> BOOL;
    fn DeleteDC(hdc: HDC) -> BOOL;
}

#[link(name = "user32")]
extern "system" {
    fn GetDC(hwnd: HWND) -> HDC;
    fn ReleaseDC(hwnd: HWND, hdc: HDC) -> i32;
}

pub(crate) struct CaptureFrame {
    pub(crate) rgb: Arc<Vec<u8>>,
    pub(crate) width: usize,
    pub(crate) height: usize,
}

pub(crate) const FNV_P: u64 = 1_099_511_628_211;
pub(crate) const FNV0: u64 = 1_469_598_103_934_665_603;

/// Incremental full-frame pixel hash. Folding rows in order keeps the digest
/// byte-for-byte identical to the single-pass `compute_hashes` path while
/// letting DXGI feed rows as soon as their copy chunk lands.
pub(crate) struct PixelHasher {
    eh: u64,
}

impl PixelHasher {
    pub(crate) fn new() -> Self {
        Self { eh: FNV0 }
    }

    pub(crate) fn update_row(&mut self, src: &[u8]) {
        let mut eh = self.eh;
        let mut k = 0usize;
        // Fold 8 pixels (24 RGB bytes) into three BGR-order little-endian words
        // without staging a swapped row buffer.
        while k + 24 <= src.len() {
            let s = &src[k..k + 24];
            let w0 = u64::from_le_bytes([s[2], s[1], s[0], s[5], s[4], s[3], s[8], s[7]]);
            let w1 = u64::from_le_bytes([s[6], s[11], s[10], s[9], s[14], s[13], s[12], s[17]]);
            let w2 = u64::from_le_bytes([s[16], s[15], s[20], s[19], s[18], s[23], s[22], s[21]]);
            eh ^= w0;
            eh = eh.wrapping_mul(FNV_P);
            eh ^= w1;
            eh = eh.wrapping_mul(FNV_P);
            eh ^= w2;
            eh = eh.wrapping_mul(FNV_P);
            k += 24;
        }
        while k + 8 <= src.len() {
            let mut arr = [0u8; 8];
            for (j, slot) in arr.iter_mut().enumerate() {
                let t = k + j;
                *slot = match t % 3 {
                    0 => src[t + 2],
                    1 => src[t],
                    _ => src[t - 2],
                };
            }
            eh ^= u64::from_le_bytes(arr);
            eh = eh.wrapping_mul(FNV_P);
            k += 8;
        }
        while k < src.len() {
            let b = match k % 3 {
                0 => src[k + 2],
                1 => src[k],
                _ => src[k - 2],
            };
            eh ^= u64::from(b);
            eh = eh.wrapping_mul(FNV_P);
            k += 1;
        }
        self.eh = eh;
    }

    pub(crate) fn finish(self, width: usize, height: usize) -> String {
        format!("{:016x}-{}x{}", self.eh, width, height)
    }
}

pub(crate) fn visual_hash(rgb: &[u8], w: usize, h: usize) -> String {
    let mut vh = FNV0;
    const GW: usize = 48;
    const GH: usize = 27;
    let mut x0s = [0usize; GW];
    let mut x1s = [0usize; GW];
    let mut xsteps = [0usize; GW];
    for gx in 0..GW {
        let x0 = gx * w / GW;
        let mut x1 = (gx + 1) * w / GW;
        if x1 <= x0 {
            x1 = x0 + 1;
        }
        if x1 > w {
            x1 = w;
        }
        x0s[gx] = x0;
        x1s[gx] = x1;
        xsteps[gx] = ((x1 - x0) / 6).max(1);
    }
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
            let row = &rgb[y * w * 3..(y + 1) * w * 3];
            for gx in 0..GW {
                let x0 = x0s[gx];
                let x1 = x1s[gx];
                let step_x = xsteps[gx];
                let mut xx = x0;
                while xx < x1 {
                    let i = xx * 3;
                    let r = i64::from(row[i]);
                    let g = i64::from(row[i + 1]);
                    let b = i64::from(row[i + 2]);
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
    format!("{vh:016x}")
}

pub(crate) fn compute_hashes(frame: &CaptureFrame) -> (String, String) {
    let w = frame.width;
    let h = frame.height;
    let mut hasher = PixelHasher::new();
    for y in 0..h {
        hasher.update_row(&frame.rgb[y * w * 3..(y + 1) * w * 3]);
    }
    (visual_hash(&frame.rgb, w, h), hasher.finish(w, h))
}

pub(crate) fn capture_rect(rect: Rect) -> Result<CaptureFrame, String> {
    let width = rect.width.max(1);
    let height = rect.height.max(1);
    if width > 16_384 || height > 16_384 {
        return Err("capture rectangle is too large".to_string());
    }
    if let Some(frame) = crate::dxgi::try_capture_full(Rect {
        left: rect.left,
        top: rect.top,
        width,
        height,
    }) {
        return Ok(frame);
    }
    capture_rect_gdi(rect)
}

/// Captures a rect and returns its visual/pixel hashes, overlapping DXGI's
/// BGRA-to-RGB conversion with the sequential pixel hash so the full frame is
/// not read a second time from memory.
pub(crate) fn capture_rect_hashed(rect: Rect) -> Result<(CaptureFrame, (String, String)), String> {
    let width = rect.width.max(1);
    let height = rect.height.max(1);
    if width > 16_384 || height > 16_384 {
        return Err("capture rectangle is too large".to_string());
    }
    if let Some(pair) = crate::dxgi::try_capture_full_hashed(Rect {
        left: rect.left,
        top: rect.top,
        width,
        height,
    }) {
        return Ok(pair);
    }
    let frame = capture_rect_gdi(rect)?;
    let hashes = compute_hashes(&frame);
    Ok((frame, hashes))
}

/// Captures a rect and warms DXGI's full-frame cache with packed pixels so the
/// following snapshot shares the exact same RGB buffer. Hash computation runs
/// on a helper thread and is normally hidden behind the next UIA prefetch;
/// falls back to GDI when DXGI is unavailable.
pub(crate) fn capture_rect_warm_cache(rect: Rect) -> Result<CaptureFrame, String> {
    let width = rect.width.max(1);
    let height = rect.height.max(1);
    if width > 16_384 || height > 16_384 {
        return Err("capture rectangle is too large".to_string());
    }
    if let Some(frame) = crate::dxgi::try_capture_full_warm(Rect {
        left: rect.left,
        top: rect.top,
        width,
        height,
    }) {
        return Ok(frame);
    }
    capture_rect_gdi(rect)
}

struct GdiSurface {
    mem_dc: HDC,
    bmp: HBITMAP,
    old: HGDIOBJ,
    bits: *mut u8,
    width: i32,
    height: i32,
}

// The GDI handles and DIB bits are owned by the global surface lock and only
// touched while that lock is held.
unsafe impl Send for GdiSurface {}

impl GdiSurface {
    unsafe fn new(screen_dc: HDC, width: i32, height: i32) -> Result<Self, String> {
        let bmi = BitmapInfo {
            header: BitmapInfoHeader {
                bi_size: size_of::<BitmapInfoHeader>() as u32,
                bi_width: width,
                bi_height: -height,
                bi_planes: 1,
                bi_bit_count: 32,
                bi_compression: 0,
                bi_size_image: (width as u32)
                    .saturating_mul(height as u32)
                    .saturating_mul(4),
                bi_x_pels_per_meter: 0,
                bi_y_pels_per_meter: 0,
                bi_clr_used: 0,
                bi_clr_important: 0,
            },
            colors: [0; 3],
        };
        let mem_dc = CreateCompatibleDC(screen_dc);
        if mem_dc.is_null() {
            return Err("CreateCompatibleDC failed".to_string());
        }
        let mut bits: *mut c_void = ptr::null_mut();
        let bmp = CreateDIBSection(
            mem_dc,
            &bmi,
            DIB_RGB_COLORS,
            &mut bits,
            ptr::null_mut(),
            0,
        );
        if bmp.is_null() || bits.is_null() {
            DropGuard::delete_dc(mem_dc);
            return Err("CreateDIBSection failed".to_string());
        }
        let old = SelectObject(mem_dc, bmp);
        Ok(Self {
            mem_dc,
            bmp,
            old,
            bits: bits as *mut u8,
            width,
            height,
        })
    }
}

impl Drop for GdiSurface {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.mem_dc, self.old);
            DropGuard::delete_object(self.bmp);
            DropGuard::delete_dc(self.mem_dc);
        }
    }
}

static GDI_SURFACE: OnceLock<Mutex<Option<GdiSurface>>> = OnceLock::new();

fn capture_rect_gdi(rect: Rect) -> Result<CaptureFrame, String> {
    let width = rect.width.max(1);
    let height = rect.height.max(1);
    if width > 16_384 || height > 16_384 {
        return Err("capture rectangle is too large".to_string());
    }
    unsafe {
        let screen_dc = GetDC(ptr::null_mut());
        if screen_dc.is_null() {
            return Err("GetDC(NULL) failed".to_string());
        }
        let surface_mutex = GDI_SURFACE.get_or_init(|| Mutex::new(None));
        let mut guard = match surface_mutex.lock() {
            Ok(guard) => guard,
            Err(_) => {
                ReleaseDC(ptr::null_mut(), screen_dc);
                return Err("GDI capture surface lock poisoned".to_string());
            }
        };
        let recreate = guard
            .as_ref()
            .map(|surface| surface.width != width || surface.height != height)
            .unwrap_or(true);
        if recreate {
            match GdiSurface::new(screen_dc, width, height) {
                Ok(surface) => *guard = Some(surface),
                Err(err) => {
                    ReleaseDC(ptr::null_mut(), screen_dc);
                    return Err(err);
                }
            }
        }
        let surface = guard.as_mut().expect("GDI surface initialized");
        let blt = BitBlt(
            surface.mem_dc,
            0,
            0,
            width,
            height,
            screen_dc,
            rect.left,
            rect.top,
            SRCCOPY | CAPTUREBLT,
        );
        ReleaseDC(ptr::null_mut(), screen_dc);
        if blt == 0 {
            return Err("BitBlt failed".to_string());
        }
        let sw = width as usize;
        let sh = height as usize;
        let rgb = crate::dxgi::copy_bgra_to_rgb(surface.bits, sw * 4, 0, 0, sw, sh);
        Ok(CaptureFrame {
            rgb: Arc::new(rgb),
            width: sw,
            height: sh,
        })
    }
}

struct DropGuard;

impl DropGuard {
    unsafe fn delete_object(h: HGDIOBJ) {
        if !h.is_null() {
            DeleteObject(h);
        }
    }

    unsafe fn delete_dc(hdc: HDC) {
        if !hdc.is_null() {
            DeleteDC(hdc);
        }
    }
}

fn box_div_exact(value: u32, divisor: u32, inv: u64) -> u32 {
    if divisor <= 1 || value == 0 {
        return value;
    }
    let q = ((u64::from(value) * inv) >> 32) as u32;
    if u64::from(q) * u64::from(divisor) > u64::from(value) { q - 1 } else { q }
}

#[inline(always)]
unsafe fn rgb_sum_span(px: *const u8, span: usize) -> (u32, u32, u32) {
    match span {
        1 => {
            let rg = u16::from_le(std::ptr::read_unaligned(px as *const u16));
            (u32::from(rg & 0xff), u32::from(rg >> 8), u32::from(*px.add(2)))
        }
        2 => {
            let a = u32::from_le(std::ptr::read_unaligned(px as *const u32));
            let b = u16::from_le(std::ptr::read_unaligned(px.add(4) as *const u16));
            (
                (a & 0xff) + ((a >> 24) & 0xff),
                ((a >> 8) & 0xff) + u32::from(b & 0xff),
                ((a >> 16) & 0xff) + u32::from(b >> 8),
            )
        }
        3 => {
            let a = u32::from_le(std::ptr::read_unaligned(px as *const u32));
            let b = u32::from_le(std::ptr::read_unaligned(px.add(4) as *const u32));
            let c = u32::from(*px.add(8));
            (
                (a & 0xff) + ((a >> 24) & 0xff) + ((b >> 16) & 0xff),
                ((a >> 8) & 0xff) + (b & 0xff) + ((b >> 24) & 0xff),
                ((a >> 16) & 0xff) + ((b >> 8) & 0xff) + c,
            )
        }
        _ => {
            let mut r = 0u32;
            let mut g = 0u32;
            let mut b = 0u32;
            let mut p = px;
            for _ in 0..span {
                r += u32::from(*p);
                g += u32::from(*p.add(1));
                b += u32::from(*p.add(2));
                p = p.add(3);
            }
            (r, g, b)
        }
    }
}

#[inline(always)]
unsafe fn sum_fixed_rows<const Y: u32>(
    p: *const u8,
    row_step: usize,
    span: usize,
) -> (u32, u32, u32) {
    let (mut r, mut g, mut b) = rgb_sum_span(p, span);
    if Y >= 2 {
        let (r1, g1, b1) = rgb_sum_span(p.add(row_step), span);
        r += r1;
        g += g1;
        b += b1;
    }
    if Y >= 3 {
        let (r2, g2, b2) = rgb_sum_span(p.add(row_step * 2), span);
        r += r2;
        g += g2;
        b += b2;
    }
    (r, g, b)
}

#[inline(always)]
unsafe fn box_row_fixed_y<const Y: u32>(
    src_ptr: *const u8,
    sw: usize,
    row_step: usize,
    y0: usize,
    xr: &[(usize, usize)],
    drow: *mut u8,
) {
    for (ox, &(x0, x1)) in xr.iter().enumerate() {
        let span = x1 - x0;
        let dst = drow.add(ox * 3);
        let p = src_ptr.add((y0 * sw + x0) * 3);
        match span {
            1 => {
                let (r, g, b) = sum_fixed_rows::<Y>(p, row_step, 1);
                *dst = (r / Y) as u8;
                *dst.add(1) = (g / Y) as u8;
                *dst.add(2) = (b / Y) as u8;
            }
            2 => {
                let (r, g, b) = sum_fixed_rows::<Y>(p, row_step, 2);
                *dst = (r / (2 * Y)) as u8;
                *dst.add(1) = (g / (2 * Y)) as u8;
                *dst.add(2) = (b / (2 * Y)) as u8;
            }
            3 => {
                let (r, g, b) = sum_fixed_rows::<Y>(p, row_step, 3);
                *dst = (r / (3 * Y)) as u8;
                *dst.add(1) = (g / (3 * Y)) as u8;
                *dst.add(2) = (b / (3 * Y)) as u8;
            }
            _ => box_pixel_generic(
                src_ptr,
                sw,
                row_step,
                y0,
                y0 + Y as usize,
                x0,
                x1,
                dst,
            ),
        }
    }
}

unsafe fn box_pixel_generic(
    src_ptr: *const u8,
    sw: usize,
    row_step: usize,
    y0: usize,
    y1: usize,
    x0: usize,
    x1: usize,
    dst: *mut u8,
) {
    let x_span = x1 - x0;
    let y_span = y1 - y0;
    let c = (x_span * y_span).max(1) as u32;
    let inv = if c > 1 { (1u64 << 32) / u64::from(c) + 1 } else { 0 };
    let mut sr = 0u32;
    let mut sg = 0u32;
    let mut sb = 0u32;
    let mut p = src_ptr.add((y0 * sw + x0) * 3);
    for _ in 0..y_span {
        let (r, g, b) = rgb_sum_span(p, x_span);
        sr += r;
        sg += g;
        sb += b;
        p = p.add(row_step);
    }
    *dst = box_div_exact(sr, c, inv) as u8;
    *dst.add(1) = box_div_exact(sg, c, inv) as u8;
    *dst.add(2) = box_div_exact(sb, c, inv) as u8;
}

#[derive(Clone, Copy)]
struct BoxJob {
    src: usize,
    out: usize,
    xr: usize,
    sw: usize,
    sh: usize,
    nw: usize,
    nh: usize,
    row_bytes: usize,
    rows_per: usize,
    row_step: usize,
    chunk_count: usize,
}

impl BoxJob {
    unsafe fn process_chunk(&self, chunk_index: usize) {
        let oy0 = chunk_index * self.rows_per;
        if self.nh == 0 || oy0 >= self.nh {
            return;
        }
        let rows = self.rows_per.min(self.nh - oy0);
        let src_ptr = self.src as *const u8;
        let out_ptr = self.out as *mut u8;
        let xr = unsafe { std::slice::from_raw_parts(self.xr as *const (usize, usize), self.nw) };
        for r in 0..rows {
            let oy = oy0 + r;
            let y0 = oy * self.sh / self.nh;
            let mut y1 = (oy + 1) * self.sh / self.nh;
            if y1 <= y0 {
                y1 = y0 + 1;
            }
            let y1 = y1.min(self.sh);
            let y_span = y1 - y0;
            let drow = unsafe { out_ptr.add(oy * self.row_bytes) };
            if y_span == 2 {
                unsafe {
                    box_row_fixed_y::<2>(
                        src_ptr,
                        self.sw,
                        self.row_step,
                        y0,
                        xr,
                        drow,
                    );
                }
            } else if y_span == 3 {
                unsafe {
                    box_row_fixed_y::<3>(
                        src_ptr,
                        self.sw,
                        self.row_step,
                        y0,
                        xr,
                        drow,
                    );
                }
            } else {
                for (ox, &(x0, x1)) in xr.iter().enumerate() {
                    let dst = unsafe { drow.add(ox * 3) };
                    unsafe {
                        box_pixel_generic(
                            src_ptr,
                            self.sw,
                            self.row_step,
                            y0,
                            y1,
                            x0,
                            x1,
                            dst,
                        );
                    }
                }
            }
        }
    }
}

struct ResizePoolState {
    generation: u64,
    job: Option<Arc<BoxJob>>,
    done: usize,
}

struct ResizePool {
    state: Mutex<ResizePoolState>,
    work_cv: Condvar,
    done_cv: Condvar,
    gate: Mutex<()>,
    workers: AtomicUsize,
}

impl ResizePool {
    fn shared(requested: usize) -> Option<Arc<ResizePool>> {
        let pool = Arc::new(ResizePool {
            state: Mutex::new(ResizePoolState { generation: 0, job: None, done: 0 }),
            work_cv: Condvar::new(),
            done_cv: Condvar::new(),
            gate: Mutex::new(()),
            workers: AtomicUsize::new(0),
        });
        let mut spawned = 0usize;
        for id in 0..requested {
            let worker_pool = Arc::clone(&pool);
            let spawned_ok = std::thread::Builder::new()
                .name(format!("openskyd-resize-{id}"))
                .spawn(move || resize_worker(worker_pool, id))
                .is_ok();
            if !spawned_ok {
                break;
            }
            spawned += 1;
        }
        if spawned == 0 {
            return None;
        }
        pool.workers.store(spawned, Ordering::Release);
        Some(pool)
    }

    fn run(&self, job: BoxJob) {
        let _gate = self.gate.lock().unwrap_or_else(|e| e.into_inner());
        let workers = self.workers.load(Ordering::Acquire).max(1);
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        st.done = 0;
        st.job = Some(Arc::new(job));
        st.generation = st.generation.wrapping_add(1);
        self.work_cv.notify_all();
        while st.done < workers {
            st = self.done_cv.wait(st).unwrap_or_else(|e| e.into_inner());
        }
        st.job = None;
    }
}

fn resize_worker(pool: Arc<ResizePool>, id: usize) {
    let mut last_generation = 0u64;
    loop {
        let job = {
            let mut st = pool.state.lock().unwrap_or_else(|e| e.into_inner());
            loop {
                if st.generation != last_generation {
                    last_generation = st.generation;
                    if let Some(job) = st.job.as_ref() {
                        break Arc::clone(job);
                    }
                }
                st = pool.work_cv.wait(st).unwrap_or_else(|e| e.into_inner());
            }
        };
        let workers = pool.workers.load(Ordering::Acquire).max(1);
        let mut chunk_index = id;
        while chunk_index < job.chunk_count {
            unsafe { job.process_chunk(chunk_index); }
            chunk_index += workers;
        }
        let mut st = pool.state.lock().unwrap_or_else(|e| e.into_inner());
        st.done += 1;
        if st.done == workers {
            pool.done_cv.notify_one();
        }
    }
}

fn resize_pool() -> Option<Arc<ResizePool>> {
    static POOL: OnceLock<Option<Arc<ResizePool>>> = OnceLock::new();
    POOL.get_or_init(|| {
        let cpus = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1);
        if cpus <= 1 {
            return None;
        }
        ResizePool::shared((cpus / 2).clamp(2, 8).min(cpus))
    }).clone()
}

fn spawn_box_chunks(job: &BoxJob) {
    std::thread::scope(|scope| {
        for chunk_index in 0..job.chunk_count {
            scope.spawn(move || unsafe { job.process_chunk(chunk_index); });
        }
    });
}

fn box_downscale(src: &[u8], sw: usize, sh: usize, nw: usize, nh: usize) -> Vec<u8> {
    assert_eq!(src.len(), sw * sh * 3, "box_downscale source length mismatch");
    let mut out = vec![0u8; nw * nh * 3];
    let mut xr = Vec::with_capacity(nw);
    for ox in 0..nw {
        let x0 = ox * sw / nw;
        let mut x1 = (ox + 1) * sw / nw;
        if x1 <= x0 {
            x1 = x0 + 1;
        }
        xr.push((x0, x1.min(sw)));
    }
    let cpus = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1);
    let threads = if sw * sh < 262_144 || cpus <= 1 {
        1
    } else {
        (cpus / 2).clamp(2, 8).min(cpus)
    };
    let row_bytes = nw * 3;
    let rows_per = if threads <= 1 || nh == 0 {
        nh
    } else {
        (nh + threads - 1) / threads
    };
    let chunk_count = if rows_per == 0 { 0 } else { (nh + rows_per - 1) / rows_per };
    let job = BoxJob {
        src: src.as_ptr() as usize,
        out: out.as_mut_ptr() as usize,
        xr: xr.as_ptr() as usize,
        sw,
        sh,
        nw,
        nh,
        row_bytes,
        rows_per,
        row_step: sw * 3,
        chunk_count,
    };
    if threads <= 1 || chunk_count <= 1 {
        for chunk_index in 0..chunk_count {
            unsafe { job.process_chunk(chunk_index); }
        }
    } else if let Some(pool) = resize_pool() {
        pool.run(job);
    } else {
        spawn_box_chunks(&job);
    }
    out
}

fn bilinear_resize(src: &[u8], sw: usize, sh: usize, nw: usize, nh: usize) -> Vec<u8> {
    let mut out = vec![0u8; nw * nh * 3];
    for oy in 0..nh {
        let fy = ((oy as f64 + 0.5) * sh as f64 / nh as f64 - 0.5)
            .clamp(0.0, (sh.saturating_sub(1)) as f64);
        let y0 = fy.floor() as usize;
        let y1 = (y0 + 1).min(sh - 1);
        let wy = fy - y0 as f64;
        for ox in 0..nw {
            let fx = ((ox as f64 + 0.5) * sw as f64 / nw as f64 - 0.5)
                .clamp(0.0, (sw.saturating_sub(1)) as f64);
            let x0 = fx.floor() as usize;
            let x1 = (x0 + 1).min(sw - 1);
            let wx = fx - x0 as f64;
            let p00 = (y0 * sw + x0) * 3;
            let p10 = (y0 * sw + x1) * 3;
            let p01 = (y1 * sw + x0) * 3;
            let p11 = (y1 * sw + x1) * 3;
            let dst = (oy * nw + ox) * 3;
            for c in 0..3 {
                let top = f64::from(src[p00 + c]) * (1.0 - wx) + f64::from(src[p10 + c]) * wx;
                let bot = f64::from(src[p01 + c]) * (1.0 - wx) + f64::from(src[p11 + c]) * wx;
                out[dst + c] = (top * (1.0 - wy) + bot * wy).round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    out
}

pub(crate) fn resize_rgb(src: &[u8], sw: usize, sh: usize, nw: usize, nh: usize) -> Vec<u8> {
    if sw == nw && sh == nh {
        return src.to_vec();
    }
    if nw <= sw && nh <= sh {
        box_downscale(src, sw, sh, nw, nh)
    } else {
        bilinear_resize(src, sw, sh, nw, nh)
    }
}

fn encode_jpeg_fallback(rgb: &[u8], width: usize, height: usize, quality: u8) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let encoder = Encoder::new(&mut out, quality);
    encoder
        .encode(rgb, width as u16, height as u16, ColorType::Rgb)
        .map_err(|e| format!("JPEG encode failed: {e:?}"))?;
    Ok(out)
}

pub(crate) fn encode_jpeg(rgb: &[u8], width: usize, height: usize, quality: u8) -> Result<Vec<u8>, String> {
    if let Ok(bytes) = encode_jpeg_gdiplus(rgb, width, height, quality) {
        return Ok(bytes);
    }
    encode_jpeg_fallback(rgb, width, height, quality)
}

pub(crate) fn encode_jpeg_in_place(
    rgb: &mut [u8],
    width: usize,
    height: usize,
    quality: u8,
) -> Result<Vec<u8>, String> {
    let row_bytes = match width.checked_mul(3) {
        Some(n) if n % 4 == 0 && width > 0 && height > 0 && width <= 32_768 && height <= 32_768 => n,
        _ => return encode_jpeg(rgb, width, height, quality),
    };
    let total = match row_bytes.checked_mul(height) {
        Some(n) if rgb.len() == n => n,
        _ => return encode_jpeg(rgb, width, height, quality),
    };
    let slice = &mut rgb[..total];
    for y in 0..height {
        let row = &mut slice[y * row_bytes..(y + 1) * row_bytes];
        unsafe { rgb_row_to_bgr_in_place(row.as_mut_ptr(), width) };
    }
    match encode_jpeg_gdiplus_bgr(slice, width, height, quality) {
        Ok(bytes) => Ok(bytes),
        Err(_) => {
            for y in 0..height {
                let row = &mut slice[y * row_bytes..(y + 1) * row_bytes];
                unsafe { rgb_row_to_bgr_in_place(row.as_mut_ptr(), width) };
            }
            encode_jpeg_fallback(slice, width, height, quality)
        }
    }
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "ssse3")]
unsafe fn rgb_row_to_bgr_ssse3(src: *const u8, width: usize, dst: *mut u8) {
    use std::arch::x86_64::*;
    // Swap R/B inside each of the first four pixels; the extra four bytes
    // loaded past them are ignored so we stay one pixel clear of the row end.
    let shuffle = _mm_setr_epi8(2, 1, 0, 5, 4, 3, 8, 7, 6, 11, 10, 9, -128, -128, -128, -128);
    let mut x = 0usize;
    while x + 6 <= width {
        let v = _mm_loadu_si128(src.add(x * 3) as *const __m128i);
        let out = _mm_shuffle_epi8(v, shuffle);
        let d = dst.add(x * 3);
        _mm_storel_epi64(d as *mut __m128i, out);
        let tail = _mm_cvtsi128_si32(_mm_srli_si128(out, 8)) as u32;
        std::ptr::write_unaligned(d.add(8) as *mut u32, tail);
        x += 4;
    }
    for xx in x..width {
        let p = src.add(xx * 3);
        let d = dst.add(xx * 3);
        *d = *p.add(2);
        *d.add(1) = *p.add(1);
        *d.add(2) = *p;
    }
}

fn rgb_row_to_bgr_scalar(src: &[u8], dst: &mut [u8], width: usize) {
    for x in 0..width {
        let s = x * 3;
        let d = x * 3;
        dst[d] = src[s + 2];
        dst[d + 1] = src[s + 1];
        dst[d + 2] = src[s];
    }
}

unsafe fn rgb_row_to_bgr(src: *const u8, width: usize, dst: *mut u8) {
    #[cfg(target_arch = "x86_64")]
    if std::arch::is_x86_feature_detected!("ssse3") {
        rgb_row_to_bgr_ssse3(src, width, dst);
        return;
    }
    let slice = std::slice::from_raw_parts(src, width * 3);
    let out = std::slice::from_raw_parts_mut(dst, width * 3);
    rgb_row_to_bgr_scalar(slice, out, width);
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "ssse3")]
unsafe fn rgb_row_to_bgr_in_place_ssse3(row: *mut u8, width: usize) {
    use std::arch::x86_64::*;
    let shuffle = _mm_setr_epi8(2, 1, 0, 5, 4, 3, 8, 7, 6, 11, 10, 9, -128, -128, -128, -128);
    let mut x = 0usize;
    while x + 6 <= width {
        let p = row.add(x * 3);
        let v = _mm_loadu_si128(p as *const __m128i);
        let out = _mm_shuffle_epi8(v, shuffle);
        _mm_storel_epi64(p as *mut __m128i, out);
        let tail = _mm_cvtsi128_si32(_mm_srli_si128(out, 8)) as u32;
        std::ptr::write_unaligned(p.add(8) as *mut u32, tail);
        x += 4;
    }
    while x < width {
        let p = row.add(x * 3);
        let (r, g, b) = (*p, *p.add(1), *p.add(2));
        *p = b;
        *p.add(1) = g;
        *p.add(2) = r;
        x += 1;
    }
}

unsafe fn rgb_row_to_bgr_in_place(row: *mut u8, width: usize) {
    #[cfg(target_arch = "x86_64")]
    if std::arch::is_x86_feature_detected!("ssse3") {
        rgb_row_to_bgr_in_place_ssse3(row, width);
        return;
    }
    for x in 0..width {
        let p = row.add(x * 3);
        let (r, g, b) = (*p, *p.add(1), *p.add(2));
        *p = b;
        *p.add(1) = g;
        *p.add(2) = r;
    }
}

static BGR_POOL: OnceLock<Mutex<Vec<Vec<u8>>>> = OnceLock::new();

fn bgr_pool() -> &'static Mutex<Vec<Vec<u8>>> {
    BGR_POOL.get_or_init(|| Mutex::new(Vec::new()))
}

fn take_bgr_buffer(len: usize) -> Vec<u8> {
    if let Ok(mut list) = bgr_pool().lock() {
        if let Some(pos) = list.iter().position(|b| b.len() == len) {
            return list.swap_remove(pos);
        }
    }
    vec![0u8; len]
}

fn put_bgr_buffer(buf: Vec<u8>) {
    if let Ok(mut list) = bgr_pool().lock() {
        if list.len() < 4 {
            list.push(buf);
        }
    }
}

struct BgrLease(Vec<u8>);

impl BgrLease {
    fn new(len: usize) -> Self {
        Self(take_bgr_buffer(len))
    }
}

impl Drop for BgrLease {
    fn drop(&mut self) {
        let buf = std::mem::take(&mut self.0);
        if !buf.is_empty() {
            put_bgr_buffer(buf);
        }
    }
}

fn bgr_padded(rgb: &[u8], width: usize, height: usize, stride: usize) -> Vec<u8> {
    let mut bgr = vec![0u8; stride * height];
    let row_bytes = width * 3;
    for y in 0..height {
        let src_row = y * row_bytes;
        let dst_row = y * stride;
        unsafe {
            rgb_row_to_bgr(rgb.as_ptr().add(src_row), width, bgr.as_mut_ptr().add(dst_row));
        }
    }
    bgr
}

fn encode_jpeg_gdiplus(
    rgb: &[u8],
    width: usize,
    height: usize,
    quality: u8,
) -> Result<Vec<u8>, String> {
    if width == 0 || height == 0 || width > 32_768 || height > 32_768 || rgb.len() < width * height * 3 {
        return Err("invalid RGB frame for JPEG output".to_string());
    }
    let stride = ((width * 3 + 3) / 4) * 4;
    let mut bgr = BgrLease::new(stride * height);
    let row_bytes = width * 3;
    for y in 0..height {
        let src_row = y * row_bytes;
        let dst_row = y * stride;
        unsafe {
            rgb_row_to_bgr(
                rgb.as_ptr().add(src_row),
                width,
                bgr.0.as_mut_ptr().add(dst_row),
            );
        }
    }
    encode_jpeg_gdiplus_bgr(&bgr.0, width, height, quality)
}

fn encode_jpeg_gdiplus_bgr(
    bgr: &[u8],
    width: usize,
    height: usize,
    quality: u8,
) -> Result<Vec<u8>, String> {
    if width == 0 || height == 0 || width > 32_768 || height > 32_768 {
        return Err("invalid BGR frame for JPEG output".to_string());
    }
    let stride = ((width * 3 + 3) / 4) * 4;
    if bgr.len() < stride * height {
        return Err("short BGR frame for JPEG output".to_string());
    }
    let api = gdiplus_api()?;
    let mut bmp: *mut c_void = ptr::null_mut();
    let status = unsafe {
        (api.create_bitmap_from_scan0)(
            width as i32,
            height as i32,
            stride as i32,
            PIXEL_FORMAT_24BPP_RGB,
            bgr.as_ptr().cast_mut(),
            &mut bmp,
        )
    };
    if status != 0 || bmp.is_null() {
        return Err(format!("GDI+ JPEG bitmap failed ({status})"));
    }
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
    let stream = match unsafe { CreateStreamOnHGlobal(HGLOBAL(ptr::null_mut()), true) } {
        Ok(s) => s,
        Err(e) => {
            unsafe { (api.dispose_image)(bmp) };
            return Err(format!("JPEG stream failed: {e}"));
        }
    };
    let mut quality_value = quality.min(100) as u32;
    let params = EncoderParameters {
        count: 1,
        parameter: [EncoderParameter {
            guid: ENCODER_QUALITY_CLSID,
            number_of_values: 1,
            value_type: ENCODER_VALUE_TYPE_LONG,
            value: (&mut quality_value as *mut u32).cast::<c_void>(),
        }],
    };
    let save_status = unsafe {
        (api.save_image_to_stream)(
            bmp,
            stream.as_raw(),
            &JPEG_ENCODER_CLSID,
            (&params as *const EncoderParameters).cast_mut().cast::<c_void>(),
        )
    };
    unsafe { (api.dispose_image)(bmp) };
    if save_status != 0 {
        return Err(format!("GDI+ JPEG encode failed ({save_status})"));
    }
    let mut size = 0u64;
    unsafe {
        let _ = stream.Seek(0, STREAM_SEEK_END, Some(&mut size));
        let _ = stream.Seek(0, STREAM_SEEK_SET, None);
    }
    let mut out = vec![0u8; size as usize];
    let mut read = 0u32;
    if !out.is_empty() {
        let read_status = unsafe {
            stream.Read(out.as_mut_ptr().cast::<c_void>(), out.len() as u32, Some(&mut read))
        };
        if read_status.is_err() || read as usize != out.len() {
            return Err("GDI+ JPEG stream read failed".to_string());
        }
    }
    Ok(out)
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn base64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    let mut i = 0;
    while i + 3 <= data.len() {
        let n = (u32::from(data[i]) << 16) | (u32::from(data[i + 1]) << 8) | u32::from(data[i + 2]);
        out.push(B64[((n >> 18) & 63) as usize] as char);
        out.push(B64[((n >> 12) & 63) as usize] as char);
        out.push(B64[((n >> 6) & 63) as usize] as char);
        out.push(B64[(n & 63) as usize] as char);
        i += 3;
    }
    let rem = data.len() - i;
    if rem == 1 {
        let n = u32::from(data[i]) << 16;
        out.push(B64[((n >> 18) & 63) as usize] as char);
        out.push(B64[((n >> 12) & 63) as usize] as char);
        out.push('=');
        out.push('=');
    } else if rem == 2 {
        let n = (u32::from(data[i]) << 16) | (u32::from(data[i + 1]) << 8);
        out.push(B64[((n >> 18) & 63) as usize] as char);
        out.push(B64[((n >> 12) & 63) as usize] as char);
        out.push(B64[((n >> 6) & 63) as usize] as char);
        out.push('=');
    }
    out
}

fn request_rect(req: &Value) -> [i32; 4] {
    let arr = req.get("rect").and_then(Value::as_array);
    let get = |idx: usize| -> i32 {
        arr.and_then(|a| a.get(idx))
            .and_then(|v| v.as_i64())
            .map(|n| n.clamp(i32::MIN as i64, i32::MAX as i64) as i32)
            .unwrap_or(0)
    };
    [get(0), get(1), get(2), get(3)]
}

pub(crate) fn scaled_size(width: i32, height: i32, max_edge: i32) -> (i32, i32) {
    let mut nw = width.max(1);
    let mut nh = height.max(1);
    if nw.max(nh) > max_edge {
        let s = f64::from(max_edge) / f64::from(nw.max(nh));
        nw = (f64::from(width) * s).round().max(2.0) as i32;
        nh = (f64::from(height) * s).round().max(2.0) as i32;
    }
    (nw.max(2), nh.max(2))
}

pub fn snap_json(req: &Value) -> Result<Value, String> {
    let max_edge = req
        .get("maxEdge")
        .and_then(Value::as_i64)
        .filter(|v| *v > 0)
        .unwrap_or(1024)
        .clamp(2, 8192) as i32;
    let quality = req
        .get("quality")
        .and_then(Value::as_i64)
        .filter(|v| *v > 0)
        .unwrap_or(68)
        .clamp(1, 100) as u8;
    let want_timings = req.get("timings").and_then(Value::as_bool).unwrap_or(false);
    let total_start = Instant::now();
    let fg = foreground_info_current();
    let monitor_raw = match req.get("monitor") {
        Some(Value::String(s)) if !s.trim().is_empty() => Some(s.trim().to_string()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    };
    let mon = resolve_monitor(monitor_raw.as_deref(), &fg)?;
    let prep_ms = total_start.elapsed().as_millis() as u64;
    if req.get("numbers").and_then(Value::as_bool).unwrap_or(false) {
        return crate::numbered::snap_json(req, max_edge, quality, &fg, &mon, prep_ms);
    }

    let rect_req = req.get("rect").and_then(Value::as_array);
    let (cap, mode) = if let Some(arr) = rect_req.filter(|a| a.len() >= 4) {
        let x = arr[0].as_i64().unwrap_or(0) as i32;
        let y = arr[1].as_i64().unwrap_or(0) as i32;
        let w = arr[2].as_i64().unwrap_or(0) as i32;
        let h = arr[3].as_i64().unwrap_or(0) as i32;
        (clamp_to_virtual(x, y, w, h), "rect")
    } else {
        (
            clamp_to_virtual(mon.rect.left, mon.rect.top, mon.rect.width, mon.rect.height),
            "full",
        )
    };

    let capture_start = Instant::now();
    let (nw, nh) = scaled_size(cap.width, cap.height, max_edge);
    let direct_rgb = if nw != cap.width || nh != cap.height {
        crate::dxgi::try_capture_scaled(cap, nw as usize, nh as usize)
    } else {
        None
    };
    let rgb: Arc<Vec<u8>> = if let Some(rgb) = direct_rgb {
        rgb
    } else {
        let frame = capture_rect(cap)?;
        if frame.width == nw as usize && frame.height == nh as usize {
            frame.rgb
        } else {
            Arc::new(resize_rgb(&frame.rgb, frame.width, frame.height, nw as usize, nh as usize))
        }
    };
    let capture_ms = capture_start.elapsed().as_millis() as u64;
    let render_start = Instant::now();
    let jpeg = encode_jpeg(&rgb, nw as usize, nh as usize, quality)?;
    let b64 = base64_encode(&jpeg);
    let render_ms = render_start.elapsed().as_millis() as u64;

    let mut out = json!({
        "jpeg": b64,
        "bytes": jpeg.len(),
        "capture": {
            "x": cap.left,
            "y": cap.top,
            "w": cap.width,
            "h": cap.height,
            "mode": mode,
        },
        "screen": primary_rect().json(),
        "monitor": mon.monitor_json(),
        "monitors": mon.monitors_json(),
        "virtualScreen": virtual_screen_rect().json(),
        "scaled": { "width": nw, "height": nh },
        "foreground": fg,
    });
    if want_timings {
        out["timings"] = json!({
            "prep": prep_ms,
            "capture": capture_ms,
            "render": render_ms,
        });
    }
    Ok(out)
}

pub fn zoom_json(req: &Value) -> Result<Value, String> {
    let max_edge = req
        .get("maxEdge")
        .and_then(Value::as_i64)
        .filter(|v| *v > 0)
        .unwrap_or(1024)
        .clamp(64, 8192) as i32;
    let quality = req
        .get("quality")
        .and_then(Value::as_i64)
        .filter(|v| *v > 0)
        .unwrap_or(88)
        .clamp(1, 100) as u8;
    let raw = request_rect(req);
    let virt = virtual_screen_rect();
    let mut rx = raw[0];
    let mut ry = raw[1];
    let mut rw = raw[2];
    let mut rh = raw[3];
    if rw <= 0 {
        rw = virt.width.max(1);
        rx = 0;
        ry = 0;
    }
    if rh <= 0 {
        rh = virt.height.max(1);
        if raw[2] <= 0 {
            rx = 0;
            ry = 0;
        }
    }
    let src = clamp_to_virtual(rx, ry, rw, rh);
    let w0 = src.width.max(1);
    let h0 = src.height.max(1);
    let max_dim = w0.max(h0);
    let mut scale = f64::from(max_edge) / f64::from(max_dim);
    if scale > 4.0 {
        scale = 4.0;
    }
    let mut nw = (f64::from(w0) * scale).round().max(2.0) as i32;
    let mut nh = (f64::from(h0) * scale).round().max(2.0) as i32;
    if nw.max(nh) > max_edge {
        let s2 = f64::from(max_edge) / f64::from(nw.max(nh));
        nw = (f64::from(nw) * s2).round().max(2.0) as i32;
        nh = (f64::from(nh) * s2).round().max(2.0) as i32;
    }
    let direct_rgb = if nw <= w0 && nh <= h0 && (nw != w0 || nh != h0) {
        crate::dxgi::try_capture_scaled(src, nw as usize, nh as usize)
    } else {
        None
    };
    let rgb: Arc<Vec<u8>> = if let Some(rgb) = direct_rgb {
        rgb
    } else {
        let frame = capture_rect(src)?;
        if frame.width == nw as usize && frame.height == nh as usize {
            frame.rgb
        } else {
            Arc::new(resize_rgb(&frame.rgb, frame.width, frame.height, nw as usize, nh as usize))
        }
    };
    let jpeg = encode_jpeg(&rgb, nw as usize, nh as usize, quality)?;
    let b64 = base64_encode(&jpeg);
    let bytes = b64.len();
    Ok(json!({
        "jpeg": b64,
        "width": nw,
        "height": nh,
        "bytes": bytes,
    }))
}

#[repr(C)]
struct GdiplusStartupInput {
    gdiplus_version: u32,
    debug_event_callback: *mut c_void,
    suppress_background_thread: BOOL,
    suppress_external_codecs: BOOL,
}

#[repr(C)]
struct Guid {
    data1: u32,
    data2: u16,
    data3: u16,
    data4: [u8; 8],
}

const PNG_ENCODER_CLSID: Guid = Guid {
    data1: 0x557c_f406,
    data2: 0x1a04,
    data3: 0x11d3,
    data4: [0x9a, 0x73, 0x00, 0x00, 0xf8, 0x1e, 0xf3, 0x2e],
};
const JPEG_ENCODER_CLSID: Guid = Guid {
    data1: 0x557c_f401,
    data2: 0x1a04,
    data3: 0x11d3,
    data4: [0x9a, 0x73, 0x00, 0x00, 0xf8, 0x1e, 0xf3, 0x2e],
};
const ENCODER_QUALITY_CLSID: Guid = Guid {
    data1: 0x1d5b_e4b5,
    data2: 0xfa4a,
    data3: 0x452d,
    data4: [0x9c, 0xdd, 0x5d, 0xb3, 0x51, 0x05, 0xe7, 0xeb],
};
const ENCODER_VALUE_TYPE_LONG: u32 = 4;

#[repr(C)]
struct EncoderParameter {
    guid: Guid,
    number_of_values: u32,
    value_type: u32,
    value: *mut c_void,
}

#[repr(C)]
struct EncoderParameters {
    count: u32,
    parameter: [EncoderParameter; 1],
}
const PIXEL_FORMAT_24BPP_RGB: i32 = 0x0002_1808;
const IMAGE_LOCK_MODE_READ: u32 = 1;

#[repr(C)]
struct GpRect {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

#[repr(C)]
struct BitmapData {
    width: u32,
    height: u32,
    stride: i32,
    pixel_format: i32,
    scan0: *mut u8,
    reserved: usize,
}

#[link(name = "kernel32")]
extern "system" {
    fn LoadLibraryW(file_name: *const u16) -> *mut c_void;
    fn GetProcAddress(module: *mut c_void, name: *const u8) -> *mut c_void;
}

type FnGdiplusStartup =
    unsafe extern "system" fn(*mut usize, *const GdiplusStartupInput, *mut c_void) -> i32;
type FnGdipCreateBitmapFromFile = unsafe extern "system" fn(*const u16, *mut *mut c_void) -> i32;
type FnGdipGetImageWidth = unsafe extern "system" fn(*mut c_void, *mut u32) -> i32;
type FnGdipGetImageHeight = unsafe extern "system" fn(*mut c_void, *mut u32) -> i32;
type FnGdipCloneBitmapAreaI =
    unsafe extern "system" fn(i32, i32, i32, i32, i32, *mut c_void, *mut *mut c_void) -> i32;
type FnGdipSaveImageToFile =
    unsafe extern "system" fn(*mut c_void, *const u16, *const Guid, *mut c_void) -> i32;
type FnGdipSaveImageToStream =
    unsafe extern "system" fn(*mut c_void, *mut c_void, *const Guid, *mut c_void) -> i32;
type FnGdipDisposeImage = unsafe extern "system" fn(*mut c_void) -> i32;
type FnGdipCreateBitmapFromScan0 =
    unsafe extern "system" fn(i32, i32, i32, i32, *mut u8, *mut *mut c_void) -> i32;
type FnGdipBitmapLockBits = unsafe extern "system" fn(
    *mut c_void,
    *const GpRect,
    u32,
    i32,
    *mut BitmapData,
) -> i32;
type FnGdipBitmapUnlockBits =
    unsafe extern "system" fn(*mut c_void, *mut BitmapData) -> i32;

#[derive(Clone, Copy)]
struct GdiplusApi {
    startup: FnGdiplusStartup,
    create_bitmap_from_file: FnGdipCreateBitmapFromFile,
    create_bitmap_from_scan0: FnGdipCreateBitmapFromScan0,
    get_image_width: FnGdipGetImageWidth,
    get_image_height: FnGdipGetImageHeight,
    clone_bitmap_area: FnGdipCloneBitmapAreaI,
    bitmap_lock_bits: FnGdipBitmapLockBits,
    bitmap_unlock_bits: FnGdipBitmapUnlockBits,
    save_image_to_file: FnGdipSaveImageToFile,
    save_image_to_stream: FnGdipSaveImageToStream,
    dispose_image: FnGdipDisposeImage,
}

unsafe fn gdiplus_proc<T: Copy>(module: *mut c_void, name: &[u8]) -> Result<T, String> {
    let proc = GetProcAddress(module, name.as_ptr());
    if proc.is_null() {
        return Err(format!(
            "GDI+ export missing: {}",
            String::from_utf8_lossy(&name[..name.len().saturating_sub(1)])
        ));
    }
    Ok(std::mem::transmute_copy(&proc))
}

fn gdiplus_api() -> Result<GdiplusApi, String> {
    static API: OnceLock<Result<GdiplusApi, String>> = OnceLock::new();
    API.get_or_init(|| unsafe {
        let module = LoadLibraryW(wide_path("gdiplus.dll").as_ptr());
        if module.is_null() {
            return Err("GDI+ library not available".to_string());
        }
        let api = GdiplusApi {
            startup: gdiplus_proc(module, b"GdiplusStartup\0")?,
            create_bitmap_from_file: gdiplus_proc(module, b"GdipCreateBitmapFromFile\0")?,
            create_bitmap_from_scan0: gdiplus_proc(module, b"GdipCreateBitmapFromScan0\0")?,
            get_image_width: gdiplus_proc(module, b"GdipGetImageWidth\0")?,
            get_image_height: gdiplus_proc(module, b"GdipGetImageHeight\0")?,
            clone_bitmap_area: gdiplus_proc(module, b"GdipCloneBitmapAreaI\0")?,
            bitmap_lock_bits: gdiplus_proc(module, b"GdipBitmapLockBits\0")?,
            bitmap_unlock_bits: gdiplus_proc(module, b"GdipBitmapUnlockBits\0")?,
            save_image_to_file: gdiplus_proc(module, b"GdipSaveImageToFile\0")?,
            save_image_to_stream: gdiplus_proc(module, b"GdipSaveImageToStream\0")?,
            dispose_image: gdiplus_proc(module, b"GdipDisposeImage\0")?,
        };
        let input = GdiplusStartupInput {
            gdiplus_version: 1,
            debug_event_callback: ptr::null_mut(),
            suppress_background_thread: 0,
            suppress_external_codecs: 0,
        };
        let mut token = 0usize;
        let status = (api.startup)(&mut token, &input, ptr::null_mut());
        if status == 0 {
            Ok(api)
        } else {
            Err(format!("GDI+ startup failed ({status})"))
        }
    })
    .clone()
}

fn wide_path(path: &str) -> Vec<u16> {
    path.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Crops a PNG file using GDI+ and saves it as 24bpp RGB PNG, matching the
/// PowerShell `CropPng` action contract.
pub fn crop_png_action(req: &Value) -> Result<Value, String> {
    let png = req.get("png").and_then(Value::as_str).unwrap_or("").trim();
    let out = req.get("out").and_then(Value::as_str).unwrap_or("").trim();
    if png.is_empty() || out.is_empty() {
        return Err("crop requires png and out".to_string());
    }
    let num = |key: &str| req.get(key).and_then(Value::as_f64).unwrap_or(0.0) as i32;
    let rx0 = num("x");
    let ry0 = num("y");
    let rw0 = num("w");
    let rh0 = num("h");
    let api = gdiplus_api()?;
    let src_w = wide_path(png);
    let dst_w = wide_path(out);
    let mut src: *mut c_void = ptr::null_mut();
    let status = unsafe { (api.create_bitmap_from_file)(src_w.as_ptr(), &mut src) };
    if status != 0 || src.is_null() {
        return Err(format!("crop could not load '{}' ({status})", png));
    }
    let mut width = 0u32;
    let mut height = 0u32;
    let s1 = unsafe { (api.get_image_width)(src, &mut width) };
    let s2 = unsafe { (api.get_image_height)(src, &mut height) };
    if s1 != 0 || s2 != 0 || width == 0 || height == 0 {
        unsafe { (api.dispose_image)(src) };
        return Err("crop could not read PNG dimensions".to_string());
    }
    let w = width as i32;
    let h = height as i32;
    let rx = rx0.max(0).min(w - 1);
    let ry = ry0.max(0).min(h - 1);
    let rw = rw0.min(w - rx).max(1);
    let rh = rh0.min(h - ry).max(1);
    let mut dst: *mut c_void = ptr::null_mut();
    let clone_status = unsafe {
        (api.clone_bitmap_area)(rx, ry, rw, rh, PIXEL_FORMAT_24BPP_RGB, src, &mut dst)
    };
    unsafe { (api.dispose_image)(src) };
    if clone_status != 0 || dst.is_null() {
        return Err(format!("crop clone failed ({clone_status})"));
    }
    let save_status = unsafe {
        (api.save_image_to_file)(dst, dst_w.as_ptr(), &PNG_ENCODER_CLSID, ptr::null_mut())
    };
    unsafe { (api.dispose_image)(dst) };
    if save_status != 0 {
        return Err(format!("crop could not save '{}' ({save_status})", out));
    }
    Ok(json!({ "size": format!("{}x{}", rw, rh) }))
}

pub(crate) fn int_value(v: Option<&Value>) -> i32 {
    match v {
        Some(Value::Number(n)) => n
            .as_i64()
            .or_else(|| n.as_f64().map(|f| f.round() as i64))
            .map(|x| x.clamp(i32::MIN as i64, i32::MAX as i64) as i32)
            .unwrap_or(0),
        Some(Value::String(s)) => s.trim().parse::<i32>().unwrap_or(0),
        Some(Value::Bool(b)) => {
            if *b {
                1
            } else {
                0
            }
        }
        _ => 0,
    }
}

pub(crate) struct LoadedImage {
    pub(crate) width: usize,
    pub(crate) height: usize,
    pub(crate) rgb: Vec<u8>,
}

/// Loads PNG/JPEG via GDI+ and returns a tightly packed top-down RGB buffer.
pub(crate) fn load_image_rgb(path: &str) -> Result<LoadedImage, String> {
    if path.is_empty() {
        return Err("image path is empty".to_string());
    }
    let api = gdiplus_api()?;
    let path_w = wide_path(path);
    let mut bmp: *mut c_void = ptr::null_mut();
    let status = unsafe { (api.create_bitmap_from_file)(path_w.as_ptr(), &mut bmp) };
    if status != 0 || bmp.is_null() {
        return Err(format!("could not load image '{}' ({status})", path));
    }
    let mut width = 0u32;
    let mut height = 0u32;
    let s1 = unsafe { (api.get_image_width)(bmp, &mut width) };
    let s2 = unsafe { (api.get_image_height)(bmp, &mut height) };
    if s1 != 0 || s2 != 0 || width == 0 || height == 0 {
        unsafe { (api.dispose_image)(bmp) };
        return Err(format!("could not read image dimensions '{}'", path));
    }
    let w = width as usize;
    let h = height as usize;
    if w > 32_768 || h > 32_768 {
        unsafe { (api.dispose_image)(bmp) };
        return Err("image dimensions are too large".to_string());
    }
    let rect = GpRect {
        x: 0,
        y: 0,
        width: w as i32,
        height: h as i32,
    };
    let mut data = BitmapData {
        width: 0,
        height: 0,
        stride: 0,
        pixel_format: 0,
        scan0: ptr::null_mut(),
        reserved: 0,
    };
    let lock_status = unsafe {
        (api.bitmap_lock_bits)(bmp, &rect, IMAGE_LOCK_MODE_READ, PIXEL_FORMAT_24BPP_RGB, &mut data)
    };
    if lock_status != 0 || data.scan0.is_null() {
        unsafe { (api.dispose_image)(bmp) };
        return Err(format!("could not lock image '{}' ({lock_status})", path));
    }
    let mut rgb = vec![0u8; w * h * 3];
    let stride = data.stride as isize;
    for y in 0..h {
        let row = unsafe { data.scan0.offset(y as isize * stride) };
        let dst_row = y * w * 3;
        for x in 0..w {
            let off = x * 3;
            let src = unsafe { row.add(off) };
            rgb[dst_row + off] = unsafe { *src.add(2) };
            rgb[dst_row + off + 1] = unsafe { *src.add(1) };
            rgb[dst_row + off + 2] = unsafe { *src };
        }
    }
    unsafe {
        (api.bitmap_unlock_bits)(bmp, &mut data);
        (api.dispose_image)(bmp);
    }
    Ok(LoadedImage {
        width: w,
        height: h,
        rgb,
    })
}

pub(crate) fn save_png_rgb(rgb: &[u8], width: usize, height: usize, out: &str) -> Result<(), String> {
    if out.is_empty() {
        return Err("PNG output path is empty".to_string());
    }
    if width == 0 || height == 0 || rgb.len() < width * height * 3 {
        return Err("invalid RGB frame for PNG output".to_string());
    }
    let api = gdiplus_api()?;
    let stride = ((width * 3 + 3) / 4) * 4;
    let mut bgr = bgr_padded(rgb, width, height, stride);
    let mut bmp: *mut c_void = ptr::null_mut();
    let status = unsafe {
        (api.create_bitmap_from_scan0)(
            width as i32,
            height as i32,
            stride as i32,
            PIXEL_FORMAT_24BPP_RGB,
            bgr.as_mut_ptr(),
            &mut bmp,
        )
    };
    if status != 0 || bmp.is_null() {
        return Err(format!("could not create PNG bitmap ({status})"));
    }
    let out_w = wide_path(out);
    let save_status = unsafe {
        (api.save_image_to_file)(bmp, out_w.as_ptr(), &PNG_ENCODER_CLSID, ptr::null_mut())
    };
    unsafe { (api.dispose_image)(bmp) };
    if save_status != 0 {
        return Err(format!("could not save PNG '{}' ({save_status})", out));
    }
    Ok(())
}

/// Captures a desktop rect / monitor / primary screen and saves it as PNG.
pub fn capture_action(req: &Value) -> Result<Value, String> {
    let file = req.get("file").and_then(Value::as_str).unwrap_or("");
    if file.is_empty() {
        return Err("capture requires file".to_string());
    }
    let (cx, cy, cw, ch) = if let Some(arr) = req.get("rect").and_then(Value::as_array).filter(|a| a.len() >= 4) {
        (
            int_value(arr.first()),
            int_value(arr.get(1)),
            int_value(arr.get(2)),
            int_value(arr.get(3)),
        )
    } else if let Some(v) = req.get("monitor").filter(|v| !v.is_null()) {
        let raw = match v {
            Value::String(s) => s.trim().to_string(),
            Value::Number(n) => n.to_string(),
            _ => String::new(),
        };
        let fg = foreground_info_current();
        let mon = resolve_monitor(Some(&raw), &fg)?;
        (mon.rect.left, mon.rect.top, mon.rect.width, mon.rect.height)
    } else {
        let primary = primary_rect();
        (primary.left, primary.top, primary.width, primary.height)
    };
    let frame = capture_rect(Rect {
        left: cx,
        top: cy,
        width: cw,
        height: ch,
    })?;
    save_png_rgb(&frame.rgb, frame.width, frame.height, file)?;
    Ok(json!({
        "left": cx,
        "top": cy,
        "width": cw,
        "height": ch,
    }))
}

/// Resizes a PNG to fit `maxEdge` and writes a JPEG, returning `{size}`.
pub fn jpeg_action(req: &Value) -> Result<Value, String> {
    let png = req.get("png").and_then(Value::as_str).unwrap_or("");
    let out = req.get("out").and_then(Value::as_str).unwrap_or("");
    if png.is_empty() || out.is_empty() {
        return Err("jpeg requires png and out".to_string());
    }
    let max_edge = req.get("maxEdge").and_then(Value::as_i64).unwrap_or(0);
    let quality = req.get("quality").and_then(Value::as_i64).unwrap_or(0);
    let img = load_image_rgb(png)?;
    let scale = f64::min(
        1.0,
        max_edge as f64 / img.width.max(img.height).max(1) as f64,
    );
    let nw = ((img.width as f64 * scale).round_ties_even() as i64).max(1) as usize;
    let nh = ((img.height as f64 * scale).round_ties_even() as i64).max(1) as usize;
    let rgb = if nw == img.width && nh == img.height {
        img.rgb
    } else {
        resize_rgb(&img.rgb, img.width, img.height, nw, nh)
    };
    let q = quality.clamp(1, 100) as u8;
    let jpeg = encode_jpeg(&rgb, nw, nh, q)?;
    std::fs::write(out, &jpeg).map_err(|e| format!("jpeg could not write '{}': {e}", out))?;
    Ok(json!({ "size": format!("{}x{}", nw, nh) }))
}

/// Pixel-diffs two PNG/JPEG files over an optional rect using GDI+ 24bpp
/// decoding, matching `OSK.DiffPng` (per-channel delta > 12 counts).
pub fn compare_action(req: &Value) -> Result<Value, String> {
    let a = req.get("a").and_then(Value::as_str).unwrap_or("");
    let b = req.get("b").and_then(Value::as_str).unwrap_or("");
    let img_a = load_image_rgb(a)?;
    let img_b = load_image_rgb(b)?;
    if img_a.width != img_b.width || img_a.height != img_b.height {
        return Ok(json!({ "mismatch": true, "changed": 1, "total": 1 }));
    }
    let w = img_a.width as i32;
    let h = img_a.height as i32;
    let arr = req.get("rect").and_then(Value::as_array);
    let mut rx = int_value(arr.and_then(|v| v.first()));
    let mut ry = int_value(arr.and_then(|v| v.get(1)));
    let mut rw = int_value(arr.and_then(|v| v.get(2)));
    let mut rh = int_value(arr.and_then(|v| v.get(3)));
    if rw <= 0 || rh <= 0 {
        rx = 0;
        ry = 0;
        rw = w;
        rh = h;
    }
    rx = rx.clamp(0, w);
    ry = ry.clamp(0, h);
    rw = rw.min(w - rx);
    rh = rh.min(h - ry);
    if rw <= 0 || rh <= 0 {
        return Ok(json!({ "mismatch": false, "changed": 0, "total": 0 }));
    }
    let mut changed: i64 = 0;
    let total = i64::from(rw) * i64::from(rh);
    for y in 0..rh as usize {
        let row = ((ry as usize + y) * img_a.width + rx as usize) * 3;
        for x in 0..rw as usize {
            let i = row + x * 3;
            let d0 = (img_a.rgb[i] as i32 - img_b.rgb[i] as i32).abs();
            let d1 = (img_a.rgb[i + 1] as i32 - img_b.rgb[i + 1] as i32).abs();
            let d2 = (img_a.rgb[i + 2] as i32 - img_b.rgb[i + 2] as i32).abs();
            if d0.max(d1).max(d2) > 12 {
                changed += 1;
            }
        }
    }
    Ok(json!({ "mismatch": false, "changed": changed, "total": total }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_rfc_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"openskyd"), "b3BlbnNreWQ=");
    }

    #[test]
    fn rgb_to_bgr_rows_match_scalar_across_widths_and_padding() {
        for &w in &[1usize, 2, 3, 4, 5, 6, 7, 8, 17, 63, 64, 1024] {
            let h = 5usize;
            let stride = ((w * 3 + 3) / 4) * 4;
            let rgb: Vec<u8> = (0..w * h * 3)
                .map(|i| ((i * 37 + 11) % 251) as u8)
                .collect();
            let bgr = bgr_padded(&rgb, w, h, stride);
            for y in 0..h {
                let row = &rgb[y * w * 3..(y + 1) * w * 3];
                let mut expected = vec![0u8; stride];
                for x in 0..w {
                    expected[x * 3] = row[x * 3 + 2];
                    expected[x * 3 + 1] = row[x * 3 + 1];
                    expected[x * 3 + 2] = row[x * 3];
                }
                assert_eq!(&bgr[y * stride..(y + 1) * stride], &expected[..], "width={w} row={y}");
            }
        }
    }

    #[test]
    fn rgb_row_to_bgr_in_place_matches_scalar() {
        for &w in &[1usize, 2, 3, 4, 5, 6, 7, 8, 17, 63, 64, 1024] {
            let original: Vec<u8> = (0..w * 3).map(|i| ((i * 53 + 7) % 251) as u8).collect();
            let mut row = original.clone();
            unsafe { rgb_row_to_bgr_in_place(row.as_mut_ptr(), w) };
            for x in 0..w {
                assert_eq!(row[x * 3], original[x * 3 + 2], "width={w} pixel={x} b");
                assert_eq!(row[x * 3 + 1], original[x * 3 + 1], "width={w} pixel={x} g");
                assert_eq!(row[x * 3 + 2], original[x * 3], "width={w} pixel={x} r");
            }
        }
    }

    #[test]
    fn encode_jpeg_in_place_matches_copy_path() {
        for &(w, h) in &[(4usize, 3usize), (12, 17), (10, 9), (1024, 24)] {
            let rgb: Vec<u8> = (0..w * h * 3)
                .map(|i| ((i * 37 + 11) % 251) as u8)
                .collect();
            let expected = encode_jpeg(&rgb, w, h, 68).unwrap();
            let mut in_place_src = rgb.clone();
            let actual = encode_jpeg_in_place(&mut in_place_src, w, h, 68).unwrap();
            assert_eq!(expected, actual, "width={w} height={h}");
        }
    }

    #[test]
    fn resize_preserves_dimensions_and_rejects_bad_numbers_cleanly() {
        let src = vec![10u8; 4 * 3 * 3];
        let down = resize_rgb(&src, 4, 3, 2, 2);
        assert_eq!(down.len(), 2 * 2 * 3);
        assert!(down.iter().all(|&v| v == 10));
        let up = resize_rgb(&src, 4, 3, 8, 6);
        assert_eq!(up.len(), 8 * 6 * 3);
    }

    fn box_downscale_reference(src: &[u8], sw: usize, sh: usize, nw: usize, nh: usize) -> Vec<u8> {
        let mut out = vec![0u8; nw * nh * 3];
        for oy in 0..nh {
            let y0 = oy * sh / nh;
            let mut y1 = (oy + 1) * sh / nh;
            if y1 <= y0 { y1 = y0 + 1; }
            let y1 = y1.min(sh);
            for ox in 0..nw {
                let x0 = ox * sw / nw;
                let mut x1 = (ox + 1) * sw / nw;
                if x1 <= x0 { x1 = x0 + 1; }
                let x1 = x1.min(sw);
                let mut sums = [0u32; 3];
                let mut count = 0u32;
                for sy in y0..y1 {
                    let row = sy * sw * 3;
                    for sx in x0..x1 {
                        let i = row + sx * 3;
                        sums[0] += u32::from(src[i]);
                        sums[1] += u32::from(src[i + 1]);
                        sums[2] += u32::from(src[i + 2]);
                    }
                    count += (x1 - x0) as u32;
                }
                let c = count.max(1);
                let dst = (oy * nw + ox) * 3;
                out[dst] = (sums[0] / c) as u8;
                out[dst + 1] = (sums[1] / c) as u8;
                out[dst + 2] = (sums[2] / c) as u8;
            }
        }
        out
    }

    #[test]
    fn box_downscale_matches_reference_and_div_exact() {
        for &(sw, sh, nw, nh) in &[(13usize, 11usize, 7usize, 5usize), (17, 9, 5, 4), (29, 19, 10, 7), (4, 3, 2, 2), (640, 480, 320, 240), (513, 401, 257, 199), (900, 600, 300, 200), (901, 600, 300, 200)] {
            let src: Vec<u8> = (0..sw * sh * 3).map(|i| ((i * 73 + 19) % 256) as u8).collect();
            assert_eq!(box_downscale(&src, sw, sh, nw, nh), box_downscale_reference(&src, sw, sh, nw, nh));
        }
        for d in 1..=300u32 {
            let inv = if d > 1 { (1u64 << 32) / u64::from(d) + 1 } else { 0 };
            for v in [0u32, 1, d.saturating_sub(1), d, d.saturating_add(1), 255 * d, 255 * d + 1, u32::MAX - 1, u32::MAX] {
                assert_eq!(box_div_exact(v, d, inv), v / d, "v={v} d={d}");
            }
        }
    }

    #[test]
    fn box_downscale_pool_handles_concurrent_callers() {
        let (sw, sh, nw, nh) = (640usize, 480usize, 320usize, 240usize);
        let src_a: Vec<u8> = (0..sw * sh * 3).map(|i| ((i * 29 + 7) % 256) as u8).collect();
        let src_b: Vec<u8> = (0..sw * sh * 3).map(|i| ((i * 53 + 101) % 256) as u8).collect();
        let expect_a = box_downscale_reference(&src_a, sw, sh, nw, nh);
        let expect_b = box_downscale_reference(&src_b, sw, sh, nw, nh);
        let (got_a, got_b) = std::thread::scope(|scope| {
            let a = scope.spawn(|| box_downscale(&src_a, sw, sh, nw, nh));
            let b = scope.spawn(|| box_downscale(&src_b, sw, sh, nw, nh));
            (a.join().unwrap(), b.join().unwrap())
        });
        assert_eq!(got_a, expect_a);
        assert_eq!(got_b, expect_b);
        assert_eq!(box_downscale(&src_a, sw, sh, nw, nh), expect_a);
    }

    #[test]
    fn gdi_capture_reuses_surface_and_resizes_rects() {
        let first = capture_rect_gdi(Rect { left: 0, top: 0, width: 64, height: 48 })
            .expect("GDI capture should work on an interactive desktop");
        assert_eq!((first.width, first.height), (64, 48));
        assert_eq!(first.rgb.len(), 64 * 48 * 3);
        let again = capture_rect_gdi(Rect { left: 0, top: 0, width: 64, height: 48 })
            .expect("cached GDI surface should capture again");
        assert_eq!((again.width, again.height), (64, 48));
        let resized = capture_rect_gdi(Rect { left: 0, top: 0, width: 32, height: 24 })
            .expect("GDI surface should resize for a different rect");
        assert_eq!((resized.width, resized.height), (32, 24));
        assert_eq!(resized.rgb.len(), 32 * 24 * 3);
        let restored = capture_rect_gdi(Rect { left: 0, top: 0, width: 64, height: 48 })
            .expect("GDI surface should recreate the previous size");
        assert_eq!((restored.width, restored.height), (64, 48));
    }

    #[test]
    fn snap_captures_a_small_rect_and_encodes_jpeg() {
        let req = json!({ "maxEdge": 64, "quality": 60, "rect": [0, 0, 64, 64] });
        let out = snap_json(&req).expect("snapshot should succeed on an interactive desktop");
        let b64 = out["jpeg"].as_str().unwrap();
        assert!(b64.starts_with("/9j/"));
        assert_eq!(out["capture"]["mode"], "rect");
        assert_eq!(out["capture"]["w"], 64);
        assert_eq!(out["scaled"]["width"], 64);
        assert_eq!(out["scaled"]["height"], 64);
    }

    #[test]
    fn capture_jpeg_and_compare_roundtrip() {
        let dir = std::env::temp_dir();
        let pid = std::process::id();
        let png = dir.join(format!("openskyd-cap-{pid}.png"));
        let jpg = dir.join(format!("openskyd-cap-{pid}.jpg"));
        let png_s = png.to_string_lossy().to_string();
        let jpg_s = jpg.to_string_lossy().to_string();
        let cap = capture_action(&json!({ "file": png_s, "rect": [0, 0, 32, 24] }))
            .expect("capture should write PNG");
        assert_eq!(cap, json!({ "left": 0, "top": 0, "width": 32, "height": 24 }));
        let png_bytes = std::fs::read(&png).expect("png exists");
        assert_eq!(&png_bytes[..8], b"\x89PNG\r\n\x1a\n");

        let j = jpeg_action(&json!({ "png": png_s, "out": jpg_s, "maxEdge": 16, "quality": 70 }))
            .expect("jpeg should write file");
        assert_eq!(j["size"], "16x12");
        let jpg_bytes = std::fs::read(&jpg).expect("jpg exists");
        assert_eq!(&jpg_bytes[..2], &[0xff, 0xd8]);

        let same = compare_action(&json!({ "a": png_s, "b": png_s })).unwrap();
        assert_eq!(same, json!({ "mismatch": false, "changed": 0, "total": 768 }));
        let sub = compare_action(&json!({ "a": png_s, "b": png_s, "rect": [8, 6, 10, 8] })).unwrap();
        assert_eq!(sub, json!({ "mismatch": false, "changed": 0, "total": 80 }));
        let outside = compare_action(&json!({ "a": png_s, "b": png_s, "rect": [100, 100, 5, 5] })).unwrap();
        assert_eq!(outside, json!({ "mismatch": false, "changed": 0, "total": 0 }));
        let mismatch = compare_action(&json!({ "a": png_s, "b": jpg_s })).unwrap();
        assert_eq!(mismatch, json!({ "mismatch": true, "changed": 1, "total": 1 }));
        let _ = std::fs::remove_file(&png);
        let _ = std::fs::remove_file(&jpg);
    }

    #[test]
    fn gdiplus_jpeg_encoder_produces_valid_jpeg() {
        let mut rgb = vec![0u8; 48 * 32 * 3];
        for y in 0..32 {
            for x in 0..48 {
                let i = (y * 48 + x) * 3;
                rgb[i] = (x * 5) as u8;
                rgb[i + 1] = (y * 7) as u8;
                rgb[i + 2] = ((x + y) * 3) as u8;
            }
        }
        let out = encode_jpeg_gdiplus(&rgb, 48, 32, 70).expect("GDI+ JPEG encode");
        assert_eq!(&out[..2], &[0xff, 0xd8]);
        assert_eq!(out[out.len() - 1], 0xd9);
        assert!(out.len() > 100 && out.len() < rgb.len());
        let low = encode_jpeg_gdiplus(&rgb, 48, 32, 25).expect("low quality JPEG");
        let high = encode_jpeg_gdiplus(&rgb, 48, 32, 95).expect("high quality JPEG");
        assert!(high.len() > low.len(), "quality parameter should affect JPEG size: low={} high={}", low.len(), high.len());
    }

    #[test]
    fn zoom_upscales_a_rect() {
        let out = zoom_json(&json!({ "rect": [0, 0, 40, 20], "maxEdge": 320, "quality": 70 }))
            .expect("zoom should capture a rect");
        assert_eq!(out["width"], 160);
        assert_eq!(out["height"], 80);
        assert!(out["jpeg"].as_str().unwrap().starts_with("/9j/"));
    }
}