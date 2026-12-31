//! DXGI Desktop Duplication capture for all attached displays.
//!
//! Each duplicated frame stays on the GPU until it is copied into a reusable
//! staging texture. Read-only snapshots and zooms then map the staging frame
//! once and downscale straight from BGRA into packed RGB, avoiding a full
//! 32bpp BitBlt plus a full-resolution channel-swap copy. Any init, acquire or
//! map failure returns `None` so callers fall back to GDI BitBlt.

use crate::capture::{visual_hash, CaptureFrame, PixelHasher, FNV0, FNV_P};
use crate::win::{Monitor, Rect};
use std::mem::zeroed;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};
use windows::core::Interface;
use windows::Win32::Foundation::HMODULE;
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_UNKNOWN;
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Resource, ID3D11Texture2D,
    D3D11_BOX, D3D11_CPU_ACCESS_READ, D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAP_READ,
    D3D11_SDK_VERSION, D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
};
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC};
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, IDXGIAdapter, IDXGIFactory1, IDXGIOutput1,
    IDXGIOutputDuplication, IDXGIResource, DXGI_ERROR_WAIT_TIMEOUT, DXGI_OUTDUPL_FRAME_INFO,
};

fn crop_box(
    local_left: i32,
    local_top: i32,
    crop_w: i32,
    crop_h: i32,
    monitor_w: i32,
    monitor_h: i32,
) -> Option<D3D11_BOX> {
    if local_left < 0
        || local_top < 0
        || crop_w < 1
        || crop_h < 1
        || local_left + crop_w > monitor_w
        || local_top + crop_h > monitor_h
    {
        return None;
    }
    Some(D3D11_BOX {
        left: local_left as u32,
        top: local_top as u32,
        front: 0,
        right: (local_left + crop_w) as u32,
        bottom: (local_top + crop_h) as u32,
        back: 1,
    })
}

struct Grabber {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    duplication: IDXGIOutputDuplication,
    staging: ID3D11Resource,
    width: i32,
    height: i32,
    staging_w: i32,
    staging_h: i32,
    staging_rect: Option<Rect>,
    staging_valid: bool,
    has_frame: bool,
    seq: u64,
}

impl Grabber {
    fn init(monitor: Rect, staging_w: i32, staging_h: i32) -> Option<Self> {
        let width = monitor.width;
        let height = monitor.height;
        if width < 64 || height < 64 || staging_w < 1 || staging_h < 1 {
            return None;
        }
        unsafe {
            let factory: IDXGIFactory1 = CreateDXGIFactory1().ok()?;
            for adapter_index in 0..16u32 {
                let Ok(adapter) = factory.EnumAdapters1(adapter_index) else {
                    break;
                };
                for output_index in 0..16u32 {
                    let Ok(output) = adapter.EnumOutputs(output_index) else {
                        break;
                    };
                    let Ok(desc) = output.GetDesc() else {
                        continue;
                    };
                    let r = desc.DesktopCoordinates;
                    if desc.AttachedToDesktop.0 == 0
                        || r.left != monitor.left
                        || r.top != monitor.top
                        || r.right != monitor.left + width
                        || r.bottom != monitor.top + height
                    {
                        continue;
                    }
                    let dxgi_adapter: IDXGIAdapter = adapter.cast().ok()?;
                    let mut device: Option<ID3D11Device> = None;
                    let mut context: Option<ID3D11DeviceContext> = None;
                    D3D11CreateDevice(
                        Some(&dxgi_adapter),
                        D3D_DRIVER_TYPE_UNKNOWN,
                        None::<&HMODULE>,
                        D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                        None,
                        D3D11_SDK_VERSION,
                        Some(&mut device),
                        None,
                        Some(&mut context),
                    )
                    .ok()?;
                    let device = device?;
                    let context = context?;
                    let output1: IDXGIOutput1 = output.cast().ok()?;
                    let duplication = output1.DuplicateOutput(&device).ok()?;
                    let desc = D3D11_TEXTURE2D_DESC {
                        Width: staging_w as u32,
                        Height: staging_h as u32,
                        MipLevels: 1,
                        ArraySize: 1,
                        Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                        SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                        Usage: D3D11_USAGE_STAGING,
                        BindFlags: 0,
                        CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                        MiscFlags: 0,
                    };
                    let mut texture: Option<ID3D11Texture2D> = None;
                    device.CreateTexture2D(&desc, None, Some(&mut texture)).ok()?;
                    let texture = texture?;
                    let staging: ID3D11Resource = texture.cast().ok()?;
                    return Some(Self {
                        device,
                        context,
                        duplication,
                        staging,
                        width,
                        height,
                        staging_w,
                        staging_h,
                        staging_rect: None,
                        staging_valid: false,
                        has_frame: false,
                        seq: 0,
                    });
                }
            }
            None
        }
    }

    fn ensure_staging(&mut self, need_w: i32, need_h: i32) -> bool {
        if self.staging_w >= need_w && self.staging_h >= need_h {
            return true;
        }
        let new_w = self.staging_w.max(need_w);
        let new_h = self.staging_h.max(need_h);
        let desc = D3D11_TEXTURE2D_DESC {
            Width: new_w as u32,
            Height: new_h as u32,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            Usage: D3D11_USAGE_STAGING,
            BindFlags: 0,
            CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
            MiscFlags: 0,
        };
        let mut texture: Option<ID3D11Texture2D> = None;
        if unsafe { self.device.CreateTexture2D(&desc, None, Some(&mut texture)) }.is_err() {
            return false;
        }
        let Some(texture) = texture else {
            return false;
        };
        let Ok(resource) = texture.cast::<ID3D11Resource>() else {
            return false;
        };
        self.staging = resource;
        self.staging_w = new_w;
        self.staging_h = new_h;
        self.staging_rect = None;
        self.staging_valid = false;
        true
    }

    /// Returns Ok(Some((offset_x, offset_y))) with the staging pixel offset of
    /// the requested crop, Ok(None) when no usable frame is available, and Err
    /// when the duplication must be reset. Staging keeps a texture at least as
    /// large as the largest crop seen and receives only the requested crop at
    /// its top-left. If no new desktop frame arrived and the request lies inside
    /// the previously copied crop, that cached region is served directly.
    fn acquire(
        &mut self,
        local_left: i32,
        local_top: i32,
        crop_w: i32,
        crop_h: i32,
    ) -> Result<Option<(i32, i32)>, ()> {
        let Some(src_box) = crop_box(
            local_left,
            local_top,
            crop_w,
            crop_h,
            self.width,
            self.height,
        ) else {
            return Err(());
        };
        if !self.ensure_staging(crop_w, crop_h) {
            return Err(());
        }
        let cached_offset = if self.has_frame && self.staging_valid {
            self.staging_rect.and_then(|r| {
                if local_left >= r.left
                    && local_top >= r.top
                    && local_left + crop_w <= r.left + r.width
                    && local_top + crop_h <= r.top + r.height
                {
                    Some((local_left - r.left, local_top - r.top))
                } else {
                    None
                }
            })
        } else {
            None
        };
        let need_frame = cached_offset.is_none() && (!self.has_frame || !self.staging_valid);
        let attempts = if need_frame { 3 } else if cached_offset.is_some() { 2 } else { 1 };
        let timeout = if need_frame { 20 } else { 0 };
        for _ in 0..attempts {
            let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
            let mut resource: Option<IDXGIResource> = None;
            let acquired =
                unsafe { self.duplication.AcquireNextFrame(timeout, &mut info, &mut resource) };
            match acquired {
                Ok(()) => {
                    let mut got = false;
                    if info.LastPresentTime != 0 {
                        if let Some(res) = resource.as_ref() {
                            if let Ok(texture) = res.cast::<ID3D11Texture2D>() {
                                let mut desc: D3D11_TEXTURE2D_DESC = unsafe { zeroed() };
                                unsafe { texture.GetDesc(&mut desc) };
                                if desc.Width == self.width as u32
                                    && desc.Height == self.height as u32
                                    && desc.Format == DXGI_FORMAT_B8G8R8A8_UNORM
                                {
                                    if let Ok(src) = texture.cast::<ID3D11Resource>() {
                                        unsafe {
                                            self.context.CopySubresourceRegion(
                                                &self.staging,
                                                0,
                                                0,
                                                0,
                                                0,
                                                &src,
                                                0,
                                                Some(&src_box),
                                            );
                                        }
                                        got = true;
                                    }
                                }
                            }
                        }
                    }
                    let released = unsafe { self.duplication.ReleaseFrame().is_ok() };
                    if !released {
                        self.has_frame = false;
                        self.staging_valid = false;
                        return Err(());
                    }
                    if got {
                        self.has_frame = true;
                        self.staging_valid = true;
                        self.staging_rect = Some(Rect {
                            left: local_left,
                            top: local_top,
                            width: crop_w,
                            height: crop_h,
                        });
                        self.seq = FRAME_SEQ.fetch_add(1, Ordering::Relaxed) + 1;
                        return Ok(Some((0, 0)));
                    }
                    // Pointer-only update or an unusable frame; try once more.
                }
                Err(err) => {
                    if err.code() == DXGI_ERROR_WAIT_TIMEOUT {
                        break;
                    }
                    self.has_frame = false;
                    self.staging_valid = false;
                    return Err(());
                }
            }
        }
        Ok(cached_offset)
    }
}

struct Slot {
    rect: Rect,
    grabber: Option<Grabber>,
    retry_at: Option<Instant>,
}

static SLOTS: OnceLock<Mutex<Vec<Slot>>> = OnceLock::new();
static CPU_COUNT: OnceLock<usize> = OnceLock::new();
static FRAME_SEQ: AtomicU64 = AtomicU64::new(0);

struct ScaledCache {
    seq: u64,
    rect: Rect,
    nw: usize,
    nh: usize,
    rgb: Arc<Vec<u8>>,
}

static SCALED_CACHE: OnceLock<Mutex<Option<ScaledCache>>> = OnceLock::new();

struct PendingHashes {
    result: Mutex<Option<(String, String)>>,
    ready: Condvar,
}

impl PendingHashes {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            result: Mutex::new(None),
            ready: Condvar::new(),
        })
    }

    fn complete(&self, hashes: (String, String)) {
        let mut guard = self.result.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_none() {
            *guard = Some(hashes);
            self.ready.notify_all();
        }
    }

    fn wait(&self) -> (String, String) {
        let mut guard = self.result.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            if let Some(hashes) = guard.as_ref() {
                return hashes.clone();
            }
            guard = self.ready.wait(guard).unwrap_or_else(|e| e.into_inner());
        }
    }
}

struct FullFrameCache {
    seq: u64,
    rect: Rect,
    rgb: Arc<Vec<u8>>,
    hashes: Option<(String, String)>,
    pending: Option<Arc<PendingHashes>>,
    width: usize,
    height: usize,
}

static FULL_FRAME_CACHE: OnceLock<Mutex<Option<FullFrameCache>>> = OnceLock::new();
static SPARE_FRAME: OnceLock<Mutex<Option<Vec<u8>>>> = OnceLock::new();

fn take_spare_frame(len: usize) -> Option<Vec<u8>> {
    let mut guard = SPARE_FRAME.get_or_init(|| Mutex::new(None)).lock().ok()?;
    if guard.as_ref().map(|buf| buf.len() != len).unwrap_or(true) {
        return None;
    }
    guard.take()
}

/// Keeps a uniquely owned full-frame buffer for the next cache miss so the
/// mark hand-off does not force per-snapshot 16 MiB allocations.
pub(crate) fn recycle_full_frame(rgb: Arc<Vec<u8>>) {
    let Ok(buf) = Arc::try_unwrap(rgb) else {
        return;
    };
    let Ok(mut guard) = SPARE_FRAME.get_or_init(|| Mutex::new(None)).lock() else {
        return;
    };
    if guard.as_ref().map(|old| old.len() == buf.len()).unwrap_or(false) {
        return;
    }
    *guard = Some(buf);
}

fn full_frame_cache_matches(entry: &FullFrameCache, seq: u64, rect: Rect, width: usize, height: usize) -> bool {
    entry.seq == seq
        && entry.rect.left == rect.left
        && entry.rect.top == rect.top
        && entry.rect.width == rect.width
        && entry.rect.height == rect.height
        && entry.width == width
        && entry.height == height
}

fn cpu_count() -> usize {
    *CPU_COUNT.get_or_init(|| {
        std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1)
    })
}

fn worker_count(pixels: usize) -> usize {
    if pixels < 262_144 {
        return 1;
    }
    let cpus = cpu_count();
    if cpus <= 1 {
        1
    } else {
        (cpus / 2).clamp(2, 8).min(cpus)
    }
}

fn monitor_for_rect(rect: Rect, monitors: &[Monitor]) -> Option<(Rect, i32, i32)> {
    if rect.width < 1 || rect.height < 1 {
        return None;
    }
    for mon in monitors {
        let b = mon.bounds;
        if b.width < 64 || b.height < 64 || rect.width > b.width || rect.height > b.height {
            continue;
        }
        let Some(dx) = rect.left.checked_sub(b.left) else {
            continue;
        };
        let Some(dy) = rect.top.checked_sub(b.top) else {
            continue;
        };
        if dx >= 0 && dy >= 0 && dx <= b.width - rect.width && dy <= b.height - rect.height {
            return Some((b, dx, dy));
        }
    }
    None
}

fn eligible_rect(rect: Rect) -> Option<(Rect, i32, i32)> {
    monitor_for_rect(rect, &crate::win::monitors())
}

/// Runs `func` with the mapped staging frame for the monitor containing
/// `rect`. Staging receives only the requested crop rectangle, so the mapped
/// rows are already local to `rect` (offset 0,0). Any DXGI failure returns None
/// and arms a short per-monitor retry cooldown.
fn with_staging<T>(
    rect: Rect,
    func: impl FnOnce(*const u8, usize, u64) -> T,
) -> Option<T> {
    let (monitor, local_left, local_top) = eligible_rect(rect)?;
    let slots = SLOTS.get_or_init(|| Mutex::new(Vec::new()));
    let mut guard = slots.lock().ok()?;
    let now = Instant::now();
    let index = match guard.iter().position(|slot| slot.rect == monitor) {
        Some(index) => index,
        None => {
            guard.push(Slot {
                rect: monitor,
                grabber: None,
                retry_at: None,
            });
            guard.len() - 1
        }
    };
    let slot = &mut guard[index];
    if slot.grabber.is_none() && slot.retry_at.map(|t| now < t).unwrap_or(false) {
        return None;
    }
    if let Some(g) = slot.grabber.as_ref() {
        if g.width != monitor.width || g.height != monitor.height {
            slot.grabber = None;
        }
    }
    if slot.grabber.is_none() {
        match Grabber::init(monitor, rect.width, rect.height) {
            Some(g) => {
                slot.grabber = Some(g);
                slot.retry_at = None;
            }
            None => {
                slot.retry_at = Some(now + Duration::from_millis(100));
                return None;
            }
        }
    }
    let outcome: Result<Option<T>, ()> = {
        let Some(grabber) = slot.grabber.as_mut() else {
            return None;
        };
        match grabber.acquire(local_left, local_top, rect.width, rect.height) {
            Ok(None) => Ok(None),
            Err(()) => Err(()),
            Ok(Some((offset_x, offset_y))) => {
                let mut mapped =
                    unsafe { zeroed::<windows::Win32::Graphics::Direct3D11::D3D11_MAPPED_SUBRESOURCE>() };
                let map_result = unsafe {
                    grabber.context.Map(
                        &grabber.staging,
                        0,
                        D3D11_MAP_READ,
                        0,
                        Some(&mut mapped),
                    )
                };
                match map_result {
                    Ok(()) => {
                        let value = if mapped.pData.is_null() {
                            None
                        } else {
                            let pitch = mapped.RowPitch as usize;
                            let base = unsafe {
                                (mapped.pData as *const u8)
                                    .add(offset_y as usize * pitch + offset_x as usize * 4)
                            };
                            Some(func(base, pitch, grabber.seq))
                        };
                        unsafe { grabber.context.Unmap(&grabber.staging, 0) };
                        Ok(value)
                    }
                    Err(_) => Err(()),
                }
            }
        }
    };
    match outcome {
        Ok(value) => value,
        Err(()) => {
            slot.grabber = None;
            slot.retry_at = Some(Instant::now() + Duration::from_millis(100));
            None
        }
    }
}

#[derive(Clone, Copy)]
struct SrcPtr(*const u8);
unsafe impl Send for SrcPtr {}
unsafe impl Sync for SrcPtr {}

impl SrcPtr {
    unsafe fn add(self, offset: usize) -> *const u8 {
        self.0.add(offset)
    }
}

/// Copies a BGRA region from a mapped staging frame into packed top-down RGB.
pub(crate) unsafe fn copy_bgra_to_rgb(
    base: *const u8,
    pitch: usize,
    left: usize,
    top: usize,
    width: usize,
    height: usize,
) -> Vec<u8> {
    let mut out = vec![0u8; width * height * 3];
    pack_bgra_rows_into(base, pitch, left, top, width, height, &mut out);
    out
}

unsafe fn pack_bgra_rows_into(
    base: *const u8,
    pitch: usize,
    left: usize,
    top: usize,
    width: usize,
    height: usize,
    out: &mut [u8],
) {
    debug_assert_eq!(out.len(), width * height * 3);
    let threads = worker_count(width * height);
    if threads <= 1 {
        for y in 0..height {
            let srow = base.add((top + y) * pitch + left * 4);
            let drow = &mut out[y * width * 3..(y + 1) * width * 3];
            pack_row(srow, width, drow);
        }
        return;
    }
    let rows_per = (height + threads - 1) / threads;
    let row_bytes = width * 3;
    let base = SrcPtr(base);
    std::thread::scope(|scope| {
        let mut chunks = out.chunks_mut(rows_per * row_bytes);
        let Some(first) = chunks.next() else {
            return;
        };
        for (chunk_index, chunk) in chunks.enumerate() {
            let y0 = (chunk_index + 1) * rows_per;
            let rows = chunk.len() / row_bytes;
            scope.spawn(move || {
                for r in 0..rows {
                    let y = y0 + r;
                    let srow = unsafe { base.add((top + y) * pitch + left * 4) };
                    let drow = &mut chunk[r * row_bytes..(r + 1) * row_bytes];
                    unsafe { pack_row(srow, width, drow) };
                }
            });
        }
        let rows = first.len() / row_bytes;
        for r in 0..rows {
            let srow = base.add((top + r) * pitch + left * 4);
            let drow = &mut first[r * row_bytes..(r + 1) * row_bytes];
            pack_row(srow, width, drow);
        }
    });
}

unsafe fn pack_row_scalar(src: *const u8, width: usize, dst: &mut [u8]) {
    for x in 0..width {
        let p = src.add(x * 4);
        let b = *p;
        let g = *p.add(1);
        let r = *p.add(2);
        let d = x * 3;
        dst[d] = r;
        dst[d + 1] = g;
        dst[d + 2] = b;
    }
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "ssse3")]
unsafe fn pack_row_ssse3(src: *const u8, width: usize, dst: &mut [u8]) {
    use std::arch::x86_64::*;
    let shuffle = _mm_setr_epi8(2, 1, 0, 6, 5, 4, 10, 9, 8, 14, 13, 12, -128, -128, -128, -128);
    let out = dst.as_mut_ptr();
    let mut x = 0usize;
    while x + 4 <= width {
        let bgra = _mm_loadu_si128(src.add(x * 4) as *const __m128i);
        let rgb = _mm_shuffle_epi8(bgra, shuffle);
        let d = out.add(x * 3);
        _mm_storel_epi64(d as *mut __m128i, rgb);
        let tail = _mm_cvtsi128_si32(_mm_srli_si128(rgb, 8)) as u32;
        std::ptr::write_unaligned(d.add(8) as *mut u32, tail);
        x += 4;
    }
    for xx in x..width {
        let p = src.add(xx * 4);
        let d = xx * 3;
        dst[d] = *p.add(2);
        dst[d + 1] = *p.add(1);
        dst[d + 2] = *p;
    }
}

unsafe fn pack_row(src: *const u8, width: usize, dst: &mut [u8]) {
    #[cfg(target_arch = "x86_64")]
    if std::arch::is_x86_feature_detected!("ssse3") {
        pack_row_ssse3(src, width, dst);
        return;
    }
    pack_row_scalar(src, width, dst);
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "ssse3")]
unsafe fn hash_bgra_row_ssse3(src: *const u8, width: usize, state: &mut u64) {
    use std::arch::x86_64::*;
    let shuffle_bgr = _mm_setr_epi8(0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14, -128, -128, -128, -128);
    let mut eh = *state;
    let mut x = 0usize;
    while x + 8 <= width {
        let a = _mm_loadu_si128(src.add(x * 4) as *const __m128i);
        let b = _mm_loadu_si128(src.add((x + 4) * 4) as *const __m128i);
        let bgr_a = _mm_shuffle_epi8(a, shuffle_bgr);
        let bgr_b = _mm_shuffle_epi8(b, shuffle_bgr);
        let w0 = _mm_cvtsi128_si64(bgr_a) as u64;
        let w1 = (_mm_cvtsi128_si32(_mm_srli_si128(bgr_a, 8)) as u32 as u64)
            | ((_mm_cvtsi128_si32(bgr_b) as u32 as u64) << 32);
        let w2 = _mm_cvtsi128_si64(_mm_srli_si128(bgr_b, 4)) as u64;
        eh ^= w0;
        eh = eh.wrapping_mul(FNV_P);
        eh ^= w1;
        eh = eh.wrapping_mul(FNV_P);
        eh ^= w2;
        eh = eh.wrapping_mul(FNV_P);
        x += 8;
    }
    if x < width {
        let rem = width - x;
        let mut tail = [0u8; 24];
        for i in 0..rem {
            let p = src.add((x + i) * 4);
            tail[i * 3] = *p;
            tail[i * 3 + 1] = *p.add(1);
            tail[i * 3 + 2] = *p.add(2);
        }
        let len = rem * 3;
        let mut k = 0usize;
        while k + 8 <= len {
            let w = u64::from_le_bytes([
                tail[k], tail[k + 1], tail[k + 2], tail[k + 3],
                tail[k + 4], tail[k + 5], tail[k + 6], tail[k + 7],
            ]);
            eh ^= w;
            eh = eh.wrapping_mul(FNV_P);
            k += 8;
        }
        while k < len {
            eh ^= u64::from(tail[k]);
            eh = eh.wrapping_mul(FNV_P);
            k += 1;
        }
    }
    *state = eh;
}

unsafe fn hash_bgra_row_scalar(src: *const u8, width: usize, state: &mut u64) {
    let mut eh = *state;
    let mut x = 0usize;
    while x + 8 <= width {
        let p = src.add(x * 4);
        let w0 = u64::from_le_bytes([*p, *p.add(1), *p.add(2), *p.add(4), *p.add(5), *p.add(6), *p.add(8), *p.add(9)]);
        let w1 = u64::from_le_bytes([*p.add(10), *p.add(12), *p.add(13), *p.add(14), *p.add(16), *p.add(17), *p.add(18), *p.add(20)]);
        let w2 = u64::from_le_bytes([*p.add(21), *p.add(22), *p.add(24), *p.add(25), *p.add(26), *p.add(28), *p.add(29), *p.add(30)]);
        eh ^= w0;
        eh = eh.wrapping_mul(FNV_P);
        eh ^= w1;
        eh = eh.wrapping_mul(FNV_P);
        eh ^= w2;
        eh = eh.wrapping_mul(FNV_P);
        x += 8;
    }
    let rem = width - x;
    let mut tail = [0u8; 24];
    for i in 0..rem {
        let p = src.add((x + i) * 4);
        tail[i * 3] = *p;
        tail[i * 3 + 1] = *p.add(1);
        tail[i * 3 + 2] = *p.add(2);
    }
    let len = rem * 3;
    let mut k = 0usize;
    while k + 8 <= len {
        let w = u64::from_le_bytes([
            tail[k], tail[k + 1], tail[k + 2], tail[k + 3],
            tail[k + 4], tail[k + 5], tail[k + 6], tail[k + 7],
        ]);
        eh ^= w;
        eh = eh.wrapping_mul(FNV_P);
        k += 8;
    }
    while k < len {
        eh ^= u64::from(tail[k]);
        eh = eh.wrapping_mul(FNV_P);
        k += 1;
    }
    *state = eh;
}

unsafe fn hash_bgra_row(src: *const u8, width: usize, state: &mut u64) {
    #[cfg(target_arch = "x86_64")]
    if std::arch::is_x86_feature_detected!("ssse3") {
        hash_bgra_row_ssse3(src, width, state);
        return;
    }
    hash_bgra_row_scalar(src, width, state);
}

/// Packs rows on worker threads while the caller folds the pixel hash straight
/// from the mapped BGRA rows in order into `out`. The digest stays identical
/// to `compute_hashes`, and the old chunk handoff plus full packed-frame
/// re-read are gone.
unsafe fn pack_bgra_hashed_into(
    base: *const u8,
    pitch: usize,
    left: usize,
    top: usize,
    width: usize,
    height: usize,
    out: &mut [u8],
) -> (String, String) {
    debug_assert_eq!(out.len(), width * height * 3);
    let row_bytes = width * 3;
    let threads = worker_count(width * height);
    if threads <= 1 {
        let mut hasher = PixelHasher::new();
        for y in 0..height {
            let srow = base.add((top + y) * pitch + left * 4);
            let start = y * row_bytes;
            let drow = &mut out[start..start + row_bytes];
            pack_row(srow, width, drow);
            hasher.update_row(drow);
        }
        let vh = visual_hash(out, width, height);
        return (vh, hasher.finish(width, height));
    }
    // The caller hashes the mapped BGRA rows sequentially; two pack helpers
    // keep the RGB output ahead of that hash without paying for extra spawns.
    let pack_threads = threads.min(2);
    let rows_per = (height + pack_threads - 1) / pack_threads;
    let base = SrcPtr(base);
    let mut eh = FNV0;
    std::thread::scope(|scope| {
        for (chunk_index, chunk) in out.chunks_mut(rows_per * row_bytes).enumerate() {
            let y0 = chunk_index * rows_per;
            let rows = chunk.len() / row_bytes;
            scope.spawn(move || {
                for r in 0..rows {
                    let y = y0 + r;
                    let srow = base.add((top + y) * pitch + left * 4);
                    let drow = &mut chunk[r * row_bytes..(r + 1) * row_bytes];
                    pack_row(srow, width, drow);
                }
            });
        }
        for y in 0..height {
            let srow = base.add((top + y) * pitch + left * 4);
            hash_bgra_row(srow, width, &mut eh);
        }
    });
    let vh = visual_hash(out, width, height);
    (vh, format!("{:016x}-{}x{}", eh, width, height))
}

pub(crate) unsafe fn copy_bgra_to_rgb_hashed(
    base: *const u8,
    pitch: usize,
    left: usize,
    top: usize,
    width: usize,
    height: usize,
) -> (Vec<u8>, (String, String)) {
    let mut out = vec![0u8; width * height * 3];
    let hashes = pack_bgra_hashed_into(base, pitch, left, top, width, height, &mut out);
    (out, hashes)
}

/// Area-average downscale straight from mapped BGRA to packed RGB. The box
/// bounds and rounding mirror `box_downscale` in capture.rs so DXGI and GDI
/// snapshots produce the same dimensions and comparable pixels.
unsafe fn box_scale_bgra(
    base: *const u8,
    pitch: usize,
    left: usize,
    top: usize,
    sw: usize,
    sh: usize,
    nw: usize,
    nh: usize,
) -> Vec<u8> {
    let mut xr = Vec::with_capacity(nw);
    for ox in 0..nw {
        let x0 = ox * sw / nw;
        let mut x1 = (ox + 1) * sw / nw;
        if x1 <= x0 {
            x1 = x0 + 1;
        }
        xr.push((x0, x1.min(sw)));
    }
    let mut out = vec![0u8; nw * nh * 3];
    let threads = worker_count(sw * sh);
    let rows_per = if threads <= 1 {
        nh
    } else {
        (nh + threads - 1) / threads
    };
    let row_bytes = nw * 3;
    let dst_chunks: Vec<&mut [u8]> = out.chunks_mut(rows_per * row_bytes).collect();
    let xr_ref = &xr;
    let base = SrcPtr(base);
    std::thread::scope(|scope| {
        for (chunk_index, chunk) in dst_chunks.into_iter().enumerate() {
            let oy0 = chunk_index * rows_per;
            let rows = chunk.len() / row_bytes;
            scope.spawn(move || {
                for r in 0..rows {
                    let oy = oy0 + r;
                    let y0 = oy * sh / nh;
                    let mut y1 = (oy + 1) * sh / nh;
                    if y1 <= y0 {
                        y1 = y0 + 1;
                    }
                    let y1 = y1.min(sh);
                    let drow = &mut chunk[r * row_bytes..(r + 1) * row_bytes];
                    for (ox, &(x0, x1)) in xr_ref.iter().enumerate() {
                        let mut sums = [0u32; 3];
                        let mut count = 0u32;
                        for y in y0..y1 {
                            let row = unsafe {
                                base.add((top + y) * pitch + (left + x0) * 4)
                            };
                            for x in 0..(x1 - x0) {
                                let p = unsafe { row.add(x * 4) };
                                unsafe {
                                    sums[0] += *p as u32;
                                    sums[1] += *p.add(1) as u32;
                                    sums[2] += *p.add(2) as u32;
                                }
                            }
                            count += (x1 - x0) as u32;
                        }
                        let c = count.max(1);
                        let d = ox * 3;
                        drow[d] = (sums[2] / c) as u8;
                        drow[d + 1] = (sums[1] / c) as u8;
                        drow[d + 2] = (sums[0] / c) as u8;
                    }
                }
            });
        }
    });
    out
}

/// Captures a primary-screen rect and downscales directly to RGB. The last
/// scaled result is reused while DXGI reports that the desktop frame has not
/// changed, avoiding a repeated GPU map + box filter on static screens.
pub(crate) fn try_capture_scaled(rect: Rect, nw: usize, nh: usize) -> Option<Arc<Vec<u8>>> {
    if nw < 2 || nh < 2 {
        return None;
    }
    eligible_rect(rect)?;
    let cache = SCALED_CACHE.get_or_init(|| Mutex::new(None));
    with_staging(rect, |base, pitch, seq| {
        if let Ok(guard) = cache.lock() {
            if let Some(entry) = guard.as_ref() {
                if entry.seq == seq
                    && entry.nw == nw
                    && entry.nh == nh
                    && entry.rect.left == rect.left
                    && entry.rect.top == rect.top
                    && entry.rect.width == rect.width
                    && entry.rect.height == rect.height
                {
                    return entry.rgb.clone();
                }
            }
        }
        let rgb = Arc::new(unsafe {
            box_scale_bgra(
                base,
                pitch,
                0,
                0,
                rect.width as usize,
                rect.height as usize,
                nw,
                nh,
            )
        });
        if let Ok(mut guard) = cache.lock() {
            *guard = Some(ScaledCache {
                seq,
                rect,
                nw,
                nh,
                rgb: rgb.clone(),
            });
        }
        rgb
    })
}

fn take_reusable_full_frame(cache: &Mutex<Option<FullFrameCache>>, width: usize, height: usize) -> Option<Vec<u8>> {
    if let Ok(mut guard) = cache.lock() {
        if let Some(entry) = guard.take() {
            if let Ok(rgb) = Arc::try_unwrap(entry.rgb) {
                if rgb.len() == width * height * 3 {
                    return Some(rgb);
                }
            }
        }
    }
    take_spare_frame(width * height * 3)
}

fn fill_full_frame_hashes(
    slot: &mut Option<FullFrameCache>,
    seq: u64,
    rect: Rect,
    frame: &CaptureFrame,
    hashes: &(String, String),
) {
    if let Some(entry) = slot.as_mut() {
        if full_frame_cache_matches(entry, seq, rect, frame.width, frame.height)
            && Arc::ptr_eq(&entry.rgb, &frame.rgb)
        {
            entry.hashes = Some(hashes.clone());
            entry.pending = None;
        }
    }
}

/// Captures a rect into a full-resolution RGB frame with precomputed hashes.
/// Reuses the last packed frame and hashes while DXGI reports the same
/// desktop frame sequence, skipping the BGRA unpack and full-frame hash pass
/// on static screens. A frame warmed without hashes computes them on a helper
/// thread while the next UIA prefetch runs, or waits for that result if the
/// snapshot arrives earlier.
pub(crate) fn try_capture_full_hashed(rect: Rect) -> Option<(CaptureFrame, (String, String))> {
    let cache = FULL_FRAME_CACHE.get_or_init(|| Mutex::new(None));
    let width = rect.width.max(1) as usize;
    let height = rect.height.max(1) as usize;
    with_staging(rect, |base, pitch, seq| {
        let mut cached = None;
        if let Ok(guard) = cache.lock() {
            if let Some(entry) = guard.as_ref() {
                if full_frame_cache_matches(entry, seq, rect, width, height) {
                    cached = Some((
                        CaptureFrame {
                            rgb: entry.rgb.clone(),
                            width: entry.width,
                            height: entry.height,
                        },
                        entry.hashes.clone(),
                        entry.pending.clone(),
                    ));
                }
            }
        }
        if let Some((frame, hashes, pending)) = cached {
            if let Some(hashes) = hashes {
                return (frame, hashes);
            }
            let hashes = match pending {
                Some(pending) => pending.wait(),
                None => crate::capture::compute_hashes(&frame),
            };
            if let Ok(mut guard) = cache.lock() {
                fill_full_frame_hashes(&mut guard, seq, rect, &frame, &hashes);
            }
            return (frame, hashes);
        }
        let reusable = take_reusable_full_frame(cache, width, height);
        let (rgb, hashes) = match reusable {
            Some(mut rgb) => {
                let hashes =
                    unsafe { pack_bgra_hashed_into(base, pitch, 0, 0, width, height, &mut rgb) };
                (rgb, hashes)
            }
            None => unsafe { copy_bgra_to_rgb_hashed(base, pitch, 0, 0, width, height) },
        };
        let rgb = Arc::new(rgb);
        if let Ok(mut guard) = cache.lock() {
            *guard = Some(FullFrameCache {
                seq,
                rect,
                rgb: rgb.clone(),
                hashes: Some(hashes.clone()),
                pending: None,
                width,
                height,
            });
        }
        (
            CaptureFrame {
                rgb,
                width,
                height,
            },
            hashes,
        )
    })
}

/// Warms the full-frame cache with packed pixels and schedules the hashes on a
/// helper thread. Frames that change before the snapshot never block sampling
/// on discarded hashes, while frames that stay put have hashes ready by the
/// time the snapshot arrives.
pub(crate) fn try_capture_full_warm(rect: Rect) -> Option<CaptureFrame> {
    let cache = FULL_FRAME_CACHE.get_or_init(|| Mutex::new(None));
    let width = rect.width.max(1) as usize;
    let height = rect.height.max(1) as usize;
    with_staging(rect, |base, pitch, seq| {
        if let Ok(guard) = cache.lock() {
            if let Some(entry) = guard.as_ref() {
                if full_frame_cache_matches(entry, seq, rect, width, height) {
                    return CaptureFrame {
                        rgb: entry.rgb.clone(),
                        width: entry.width,
                        height: entry.height,
                    };
                }
            }
        }
        let mut rgb = take_reusable_full_frame(cache, width, height)
            .unwrap_or_else(|| vec![0u8; width * height * 3]);
        unsafe { pack_bgra_rows_into(base, pitch, 0, 0, width, height, &mut rgb) };
        let rgb = Arc::new(rgb);
        let pending = PendingHashes::new();
        if let Ok(mut guard) = cache.lock() {
            *guard = Some(FullFrameCache {
                seq,
                rect,
                rgb: rgb.clone(),
                hashes: None,
                pending: Some(pending.clone()),
                width,
                height,
            });
        }
        let frame_for_hash = CaptureFrame {
            rgb: rgb.clone(),
            width,
            height,
        };
        let hashes_pending = pending.clone();
        let spawned = std::thread::Builder::new()
            .name("openskyd-hash".to_string())
            .spawn(move || {
                let hashes = crate::capture::compute_hashes(&frame_for_hash);
                hashes_pending.complete(hashes.clone());
                if let Ok(mut guard) = cache.lock() {
                    fill_full_frame_hashes(&mut guard, seq, rect, &frame_for_hash, &hashes);
                }
            });
        if spawned.is_err() {
            let hashes = crate::capture::compute_hashes(&CaptureFrame {
                rgb: rgb.clone(),
                width,
                height,
            });
            pending.complete(hashes.clone());
            if let Ok(mut guard) = cache.lock() {
                fill_full_frame_hashes(
                    &mut guard,
                    seq,
                    rect,
                    &CaptureFrame { rgb: rgb.clone(), width, height },
                    &hashes,
                );
            }
        }
        CaptureFrame {
            rgb,
            width,
            height,
        }
    })
}

/// Captures a rect into a full-resolution RGB frame.
pub(crate) fn try_capture_full(rect: Rect) -> Option<CaptureFrame> {
    with_staging(rect, |base, pitch, _seq| unsafe {
        let rgb = copy_bgra_to_rgb(
            base,
            pitch,
            0,
            0,
            rect.width as usize,
            rect.height as usize,
        );
        CaptureFrame {
            rgb: Arc::new(rgb),
            width: rect.width as usize,
            height: rect.height as usize,
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_monitor(index: i32, left: i32, top: i32, width: i32, height: i32) -> Monitor {
        let bounds = Rect { left, top, width, height };
        Monitor {
            index,
            name: format!("\\\\.\\DISPLAY{index}"),
            primary: index == 1,
            bounds,
            work_area: bounds,
        }
    }

    #[test]
    fn crop_box_validates_bounds_and_preserves_offsets() {
        let b = crop_box(80, 100, 300, 200, 1920, 1080).unwrap();
        assert_eq!(
            (b.left, b.top, b.right, b.bottom, b.front, b.back),
            (80, 100, 380, 300, 0, 1)
        );
        assert!(crop_box(-1, 0, 10, 10, 1920, 1080).is_none());
        assert!(crop_box(0, -1, 10, 10, 1920, 1080).is_none());
        assert!(crop_box(1900, 0, 100, 10, 1920, 1080).is_none());
        assert!(crop_box(0, 1000, 10, 100, 1920, 1080).is_none());
        assert!(crop_box(0, 0, 0, 10, 1920, 1080).is_none());
        assert!(crop_box(0, 0, 10, 0, 1920, 1080).is_none());
        let full = crop_box(0, 0, 1920, 1080, 1920, 1080).unwrap();
        assert_eq!((full.right, full.bottom), (1920, 1080));
    }

    #[test]
    fn monitor_matching_uses_local_offsets_and_rejects_outside_rects() {
        let primary = test_monitor(1, 0, 0, 1920, 1080);
        let left = test_monitor(2, -1280, 0, 1280, 1024);
        let right = test_monitor(3, 1920, 0, 2560, 1440);
        let monitors = vec![primary, left, right];
        assert_eq!(
            monitor_for_rect(Rect { left: -1200, top: 100, width: 300, height: 200 }, &monitors),
            Some((Rect { left: -1280, top: 0, width: 1280, height: 1024 }, 80, 100))
        );
        assert_eq!(
            monitor_for_rect(Rect { left: 2000, top: 40, width: 200, height: 100 }, &monitors),
            Some((Rect { left: 1920, top: 0, width: 2560, height: 1440 }, 80, 40))
        );
        assert_eq!(
            monitor_for_rect(Rect { left: 1900, top: 10, width: 100, height: 100 }, &monitors),
            None
        );
        assert_eq!(
            monitor_for_rect(Rect { left: 0, top: 0, width: 2000, height: 100 }, &monitors),
            None
        );
        let tiny = vec![test_monitor(1, 0, 0, 48, 48)];
        assert_eq!(monitor_for_rect(Rect { left: 0, top: 0, width: 32, height: 32 }, &tiny), None);
        assert_eq!(
            monitor_for_rect(Rect { left: 95, top: 0, width: 16, height: 16 }, &monitors),
            Some((Rect { left: 0, top: 0, width: 1920, height: 1080 }, 95, 0))
        );
    }

    #[test]
    fn bgra_box_scale_matches_capture_rounding() {
        // 4x2 BGRA: left half blue, right half red. Downscale to 2x1.
        let mut src = vec![0u8; 4 * 2 * 4];
        for y in 0..2 {
            for x in 0..4 {
                let off = (y * 4 + x) * 4;
                if x < 2 {
                    src[off] = 200;
                    src[off + 1] = 100;
                    src[off + 2] = 50;
                } else {
                    src[off] = 20;
                    src[off + 1] = 40;
                    src[off + 2] = 240;
                }
                src[off + 3] = 255;
            }
        }
        let out = unsafe { box_scale_bgra(src.as_ptr(), 16, 0, 0, 4, 2, 2, 1) };
        assert_eq!(out.len(), 6);
        assert_eq!(&out[0..3], &[50, 100, 200]);
        assert_eq!(&out[3..6], &[240, 40, 20]);
    }

    #[test]
    fn bgra_copy_converts_top_down_regions() {
        let mut src = vec![0u8; 6 * 4];
        for x in 0..3 {
            for y in 0..2 {
                let off = (y * 3 + x) * 4;
                src[off] = (x * 10) as u8;
                src[off + 1] = (y * 20) as u8;
                src[off + 2] = 99;
            }
        }
        let out = unsafe { copy_bgra_to_rgb(src.as_ptr(), 12, 1, 0, 2, 2) };
        assert_eq!(out.len(), 12);
        assert_eq!(&out[0..3], &[99, 0, 10]);
        assert_eq!(&out[6..9], &[99, 20, 10]);
    }

    #[test]
    fn hashed_bgra_copy_matches_separate_pack_and_hash() {
        for &(w, h) in &[(64usize, 48usize), (700, 401)] {
            let pitch = w * 4 + 16;
            let mut src = vec![0u8; (h + 4) * pitch];
            for y in 0..h + 4 {
                for x in 0..w + 4 {
                    let off = y * pitch + x * 4;
                    src[off] = ((x * 13 + y * 7 + 3) % 251) as u8;
                    src[off + 1] = ((x * 5 + y * 17 + 29) % 253) as u8;
                    src[off + 2] = ((x * 23 + y * 11 + 71) % 255) as u8;
                    src[off + 3] = 255;
                }
            }
            let expected = unsafe { copy_bgra_to_rgb(src.as_ptr(), pitch, 2, 1, w, h) };
            let (packed, hashes) =
                unsafe { copy_bgra_to_rgb_hashed(src.as_ptr(), pitch, 2, 1, w, h) };
            assert_eq!(packed, expected, "packed pixels at {w}x{h}");
            let frame = CaptureFrame { rgb: Arc::new(packed), width: w, height: h };
            assert_eq!(hashes, crate::capture::compute_hashes(&frame), "hashes at {w}x{h}");
        }
    }

    #[test]
    fn hashed_bgra_copy_matches_reference_across_widths() {
        for &(w, h) in &[(1usize, 2usize), (5, 2), (8, 2), (17, 2), (64, 48), (700, 401), (2136, 3)] {
            let pitch = w * 4 + 16;
            let mut src = vec![0u8; (h + 4) * pitch];
            for y in 0..h + 4 {
                for x in 0..w + 4 {
                    let off = y * pitch + x * 4;
                    src[off] = ((x * 13 + y * 7 + 3) % 251) as u8;
                    src[off + 1] = ((x * 5 + y * 17 + 29) % 253) as u8;
                    src[off + 2] = ((x * 23 + y * 11 + 71) % 255) as u8;
                    src[off + 3] = ((x * 19 + y * 3 + 7) % 256) as u8;
                }
            }
            let expected = unsafe { copy_bgra_to_rgb(src.as_ptr(), pitch, 2, 1, w, h) };
            let (packed, hashes) =
                unsafe { copy_bgra_to_rgb_hashed(src.as_ptr(), pitch, 2, 1, w, h) };
            assert_eq!(packed, expected, "packed pixels at {w}x{h}");
            let frame = CaptureFrame { rgb: Arc::new(packed), width: w, height: h };
            assert_eq!(hashes, crate::capture::compute_hashes(&frame), "hashes at {w}x{h}");
        }
    }

    #[test]
    fn pack_hashed_into_reuses_dirty_buffer_consistently() {
        for &(w, h) in &[(17usize, 5usize), (700, 401)] {
            let pitch = w * 4 + 8;
            let mut src = vec![0u8; (h + 2) * pitch];
            for y in 0..h + 2 {
                for x in 0..w + 2 {
                    let off = y * pitch + x * 4;
                    src[off] = ((x * 7 + y * 13 + 1) % 251) as u8;
                    src[off + 1] = ((x * 3 + y * 19 + 5) % 253) as u8;
                    src[off + 2] = ((x * 29 + y * 17 + 9) % 255) as u8;
                    src[off + 3] = 255;
                }
            }
            let (expected, expected_hashes) =
                unsafe { copy_bgra_to_rgb_hashed(src.as_ptr(), pitch, 1, 1, w, h) };
            let mut dirty = vec![0xAAu8; w * h * 3];
            let hashes = unsafe { pack_bgra_hashed_into(src.as_ptr(), pitch, 1, 1, w, h, &mut dirty) };
            assert_eq!(dirty, expected, "dirty buffer output at {w}x{h}");
            assert_eq!(hashes, expected_hashes, "dirty buffer hashes at {w}x{h}");
        }
    }

    #[test]
    fn full_frame_cache_matches_sequence_rect_and_size() {
        let rect = Rect { left: 12, top: 34, width: 56, height: 78 };
        let entry = FullFrameCache {
            seq: 9,
            rect,
            rgb: Arc::new(Vec::new()),
            hashes: Some(("v".to_string(), "p".to_string())),
            pending: None,
            width: 56,
            height: 78,
        };
        assert!(full_frame_cache_matches(&entry, 9, rect, 56, 78));
        let lazy = FullFrameCache {
            seq: 9,
            rect,
            rgb: Arc::new(Vec::new()),
            hashes: None,
            pending: Some(PendingHashes::new()),
            width: 56,
            height: 78,
        };
        assert!(full_frame_cache_matches(&lazy, 9, rect, 56, 78));
        assert!(!full_frame_cache_matches(&entry, 10, rect, 56, 78));
        assert!(!full_frame_cache_matches(
            &entry,
            9,
            Rect { left: 13, top: 34, width: 56, height: 78 },
            56,
            78
        ));
        assert!(!full_frame_cache_matches(&entry, 9, rect, 57, 78));
    }

    #[test]
    fn lazy_hashes_fill_only_matching_cache_entry() {
        let rect = Rect { left: 12, top: 34, width: 56, height: 78 };
        let rgb = Arc::new(vec![0u8; 56 * 78 * 3]);
        let frame = CaptureFrame { rgb: rgb.clone(), width: 56, height: 78 };
        let hashes = ("visual".to_string(), "pixel".to_string());
        let mut slot = Some(FullFrameCache {
            seq: 9,
            rect,
            rgb: rgb.clone(),
            hashes: None,
            pending: Some(PendingHashes::new()),
            width: 56,
            height: 78,
        });
        fill_full_frame_hashes(&mut slot, 9, rect, &frame, &hashes);
        assert_eq!(slot.as_ref().unwrap().hashes, Some(hashes.clone()));
        assert!(slot.as_ref().unwrap().pending.is_none());
        // A newer frame in the cache must not inherit hashes from an older one.
        let replacement = FullFrameCache {
            seq: 10,
            rect,
            rgb: Arc::new(vec![1u8; 56 * 78 * 3]),
            hashes: None,
            pending: None,
            width: 56,
            height: 78,
        };
        let mut slot = Some(replacement);
        fill_full_frame_hashes(&mut slot, 9, rect, &frame, &hashes);
        assert!(slot.as_ref().unwrap().hashes.is_none());
        // Same sequence and geometry but a different buffer also stays untouched.
        let mut slot = Some(FullFrameCache {
            seq: 9,
            rect,
            rgb: Arc::new(vec![2u8; 56 * 78 * 3]),
            hashes: None,
            pending: None,
            width: 56,
            height: 78,
        });
        fill_full_frame_hashes(&mut slot, 9, rect, &frame, &hashes);
        assert!(slot.as_ref().unwrap().hashes.is_none());
    }

    #[test]
    fn pending_hashes_waiter_receives_completed_result() {
        let pending = PendingHashes::new();
        let waiter = pending.clone();
        let handle = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(5));
            waiter.complete(("visual".to_string(), "pixel".to_string()));
        });
        assert_eq!(
            pending.wait(),
            ("visual".to_string(), "pixel".to_string())
        );
        handle.join().unwrap();
        // A second completion must not replace the first result.
        pending.complete(("other".to_string(), "other".to_string()));
        assert_eq!(
            pending.wait(),
            ("visual".to_string(), "pixel".to_string())
        );
    }

    #[test]
    fn pack_rows_into_reuses_dirty_buffer_consistently() {
        for &(w, h) in &[(17usize, 5usize), (700, 401)] {
            let pitch = w * 4 + 8;
            let mut src = vec![0u8; (h + 2) * pitch];
            for y in 0..h + 2 {
                for x in 0..w + 2 {
                    let off = y * pitch + x * 4;
                    src[off] = ((x * 11 + y * 5 + 3) % 251) as u8;
                    src[off + 1] = ((x * 3 + y * 23 + 7) % 253) as u8;
                    src[off + 2] = ((x * 19 + y * 7 + 13) % 255) as u8;
                    src[off + 3] = 255;
                }
            }
            let expected = unsafe { copy_bgra_to_rgb(src.as_ptr(), pitch, 1, 1, w, h) };
            let mut dirty = vec![0x55u8; w * h * 3];
            unsafe { pack_bgra_rows_into(src.as_ptr(), pitch, 1, 1, w, h, &mut dirty) };
            assert_eq!(dirty, expected, "dirty buffer output at {w}x{h}");
        }
    }

    #[test]
    fn spare_frame_recycles_only_unique_matching_buffers() {
        let _ = take_spare_frame(777);
        let buf = vec![7u8; 777];
        let ptr = buf.as_ptr();
        recycle_full_frame(Arc::new(buf));
        let reused = take_spare_frame(777).expect("unique buffer should be reused");
        assert_eq!(reused.len(), 777);
        assert_eq!(reused.as_ptr(), ptr);
        assert!(take_spare_frame(777).is_none());
        let shared = Arc::new(vec![3u8; 777]);
        let keep = shared.clone();
        recycle_full_frame(shared);
        assert!(take_spare_frame(777).is_none(), "shared buffer must not be recycled");
        drop(keep);
        recycle_full_frame(Arc::new(vec![4u8; 777]));
        let _ = take_spare_frame(777);
    }

    #[test]
    fn pack_rows_into_matches_scalar_reference_across_chunks() {
        for &(w, h, left, top, extra) in &[
            (512usize, 512usize, 3usize, 2usize, 16usize),
            (701, 401, 1, 1, 8),
            (2880, 192, 2, 1, 0),
        ] {
            let pitch = w * 4 + extra;
            let mut src = vec![0u8; (top + h + 1) * pitch];
            for y in 0..top + h {
                for x in 0..left + w {
                    let off = y * pitch + x * 4;
                    src[off] = ((x * 11 + y * 5 + 3) % 251) as u8;
                    src[off + 1] = ((x * 3 + y * 23 + 7) % 253) as u8;
                    src[off + 2] = ((x * 19 + y * 7 + 13) % 255) as u8;
                    src[off + 3] = ((x + y) % 256) as u8;
                }
            }
            let mut out = vec![0xAAu8; w * h * 3];
            unsafe { pack_bgra_rows_into(src.as_ptr(), pitch, left, top, w, h, &mut out) };
            let mut expected = vec![0u8; w * h * 3];
            for y in 0..h {
                let srow = unsafe { src.as_ptr().add((top + y) * pitch + left * 4) };
                unsafe { pack_row_scalar(srow, w, &mut expected[y * w * 3..(y + 1) * w * 3]) };
            }
            assert_eq!(out, expected, "chunked pack at {w}x{h} left {left} top {top}");
        }
    }

    #[cfg(target_arch = "x86_64")]
    #[test]
    fn ssse3_pack_row_matches_scalar_for_all_tail_widths() {
        if !std::arch::is_x86_feature_detected!("ssse3") {
            return;
        }
        let src: Vec<u8> = (0..(75 * 4)).map(|i| ((i * 37 + 11) % 256) as u8).collect();
        for width in 1..=75usize {
            let mut scalar = vec![0u8; width * 3];
            let mut simd = vec![0u8; width * 3];
            unsafe {
                pack_row_scalar(src.as_ptr(), width, &mut scalar);
                pack_row_ssse3(src.as_ptr(), width, &mut simd);
            }
            assert_eq!(simd, scalar, "width {width}");
        }
    }
}