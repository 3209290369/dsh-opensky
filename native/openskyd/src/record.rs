//! Native silent screen recording for the `record` action.
//!
//! Mirrors `RecordGif` from scripts/win-host.ps1: capture the primary screen at
//! `fps`, downscale to `maxEdge`, quantize to the fixed 216-colour cube plus
//! 40-step grey ramp, and write a self-contained GIF89a with NETSCAPE looping.

use crate::capture::{capture_rect, int_value, resize_rgb};
use crate::win::{primary_rect, Rect};
use serde_json::{json, Value};
use std::time::{Duration, Instant};

fn build_gif_palette() -> [u8; 768] {
    let mut pal = [0u8; 768];
    for r in 0..6usize {
        for g in 0..6usize {
            for b in 0..6usize {
                let i = (r * 6 + g) * 6 + b;
                pal[i * 3] = (r * 51) as u8;
                pal[i * 3 + 1] = (g * 51) as u8;
                pal[i * 3 + 2] = (b * 51) as u8;
            }
        }
    }
    for i in 0..40usize {
        let v = (i * 255 / 39) as u8;
        let j = (216 + i) * 3;
        pal[j] = v;
        pal[j + 1] = v;
        pal[j + 2] = v;
    }
    pal
}

fn quantize_frame(rgb: &[u8]) -> Vec<u8> {
    let mut lv = [0u32; 256];
    for (v, slot) in lv.iter_mut().enumerate() {
        *slot = (v as u32 * 5 + 127) / 255;
    }
    let mut idx = Vec::with_capacity(rgb.len() / 3);
    for px in rgb.chunks_exact(3) {
        let r = px[0] as u32;
        let g = px[1] as u32;
        let b = px[2] as u32;
        if r == g && g == b {
            idx.push((216 + (r * 39 + 127) / 255) as u8);
        } else {
            idx.push((lv[r as usize] * 36 + lv[g as usize] * 6 + lv[b as usize]) as u8);
        }
    }
    idx
}

struct GifBits {
    out: Vec<u8>,
    blk: Vec<u8>,
    buf: u32,
    cnt: u32,
}

impl GifBits {
    fn new() -> Self {
        Self {
            out: Vec::new(),
            blk: Vec::with_capacity(255),
            buf: 0,
            cnt: 0,
        }
    }

    fn put(&mut self, code: u32, width: u32) {
        self.buf |= code << self.cnt;
        self.cnt += width;
        while self.cnt >= 8 {
            self.add((self.buf & 0xFF) as u8);
            self.buf >>= 8;
            self.cnt -= 8;
        }
    }

    fn add(&mut self, b: u8) {
        self.blk.push(b);
        if self.blk.len() == 255 {
            self.flush();
        }
    }

    fn flush(&mut self) {
        if !self.blk.is_empty() {
            self.out.push(self.blk.len() as u8);
            self.out.extend_from_slice(&self.blk);
            self.blk.clear();
        }
    }

    fn finish(&mut self) {
        if self.cnt > 0 {
            self.add((self.buf & 0xFF) as u8);
            self.buf = 0;
            self.cnt = 0;
        }
        self.flush();
        self.out.push(0);
    }
}

fn write_lzw(px: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(px.len() / 2 + 16);
    out.push(8); // LZW minimum code size
    let mut bo = GifBits::new();
    // Dictionary keyed by (cur << 8) | k; 4096 possible cur codes means a flat
    // 1 MiB table is faster than hashing on every screen pixel.
    let mut dict = vec![0xFFFFu16; 1 << 20];
    let mut width = 9u32;
    let mut next = 258u32;
    bo.put(256, width);
    if !px.is_empty() {
        let mut cur = px[0] as u32;
        for &k in &px[1..] {
            let key = ((cur << 8) | k as u32) as usize;
            let found = dict[key];
            if found != 0xFFFF {
                cur = found as u32;
                continue;
            }
            bo.put(cur, width);
            if next < 4096 {
                dict[key] = next as u16;
                next += 1;
                if next > (1 << width) && width < 12 {
                    width += 1;
                }
            } else {
                bo.put(256, width);
                dict.fill(0xFFFF);
                next = 258;
                width = 9;
            }
            cur = k as u32;
        }
        bo.put(cur, width);
    }
    bo.put(257, width);
    bo.finish();
    out.extend_from_slice(&bo.out);
    out
}

fn build_gif(frames: &[Vec<u8>], nw: usize, nh: usize, delay_cs: u16) -> Vec<u8> {
    let pal = build_gif_palette();
    let mut out = Vec::new();
    out.extend_from_slice(b"GIF89a");
    out.extend_from_slice(&(nw as u16).to_le_bytes());
    out.extend_from_slice(&(nh as u16).to_le_bytes());
    out.push(0xF7); // global colour table, 256 entries
    out.push(0);
    out.push(0);
    out.extend_from_slice(&pal);
    out.extend_from_slice(&[0x21, 0xFF, 11]);
    out.extend_from_slice(b"NETSCAPE2.0");
    out.extend_from_slice(&[3, 1, 0, 0, 0]);
    for rgb in frames {
        let idx = quantize_frame(rgb);
        out.extend_from_slice(&[0x21, 0xF9, 4, 0x04]);
        out.extend_from_slice(&delay_cs.to_le_bytes());
        out.extend_from_slice(&[0, 0]);
        out.push(0x2C);
        out.extend_from_slice(&[0, 0, 0, 0]);
        out.extend_from_slice(&(nw as u16).to_le_bytes());
        out.extend_from_slice(&(nh as u16).to_le_bytes());
        out.push(0);
        out.extend_from_slice(&write_lzw(&idx));
    }
    out.push(0x3B);
    out
}

pub fn record_action(req: &Value) -> Result<Value, String> {
    let out_path = req.get("out").and_then(Value::as_str).unwrap_or("");
    if out_path.is_empty() {
        return Err("record requires out".to_string());
    }
    let seconds = int_value(req.get("seconds")).max(1);
    let fps = int_value(req.get("fps")).clamp(1, 10);
    let max_edge = int_value(req.get("maxEdge"));
    let frames = (seconds as i64) * (fps as i64);
    if frames <= 0 || frames > 6000 {
        return Err("record duration is out of range".to_string());
    }
    let frames = frames as usize;

    let b = primary_rect();
    let bw = b.width.max(1);
    let bh = b.height.max(1);
    let (mut nw, mut nh) = (bw, bh);
    if bw.max(bh) > max_edge {
        let s = max_edge as f64 / bw.max(bh) as f64;
        nw = ((bw as f64 * s).round_ties_even() as i32).max(2);
        nh = ((bh as f64 * s).round_ties_even() as i32).max(2);
    }
    let nw = nw as usize;
    let nh = nh as usize;
    let full_rect = Rect {
        left: b.left,
        top: b.top,
        width: bw,
        height: bh,
    };

    // Capture frames on a fixed wall-clock cadence before writing anything,
    // matching RecordGif so GIF encoding never distorts the frame spacing.
    let mut rgb_frames: Vec<Vec<u8>> = Vec::with_capacity(frames);
    let started = Instant::now();
    for i in 0..frames {
        let due = (i as f64 * 1000.0 / fps as f64) as i64;
        let elapsed = started.elapsed().as_millis() as i64;
        let wait = due - elapsed;
        if wait > 0 {
            std::thread::sleep(Duration::from_millis(wait as u64));
        }
        let full = capture_rect(full_rect)?;
        let frame = if full.width == nw && full.height == nh {
            (*full.rgb).clone()
        } else {
            resize_rgb(&full.rgb, full.width, full.height, nw, nh)
        };
        rgb_frames.push(frame);
    }

    let delay_cs = (100.0 / fps as f64).round_ties_even().max(2.0) as u16;
    let gif = build_gif(&rgb_frames, nw, nh, delay_cs);
    std::fs::write(out_path, &gif)
        .map_err(|e| format!("could not write GIF '{}': {e}", out_path))?;
    Ok(json!({
        "info": format!("{} frames {}x{}", rgb_frames.len(), nw, nh)
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    // Decoder mirroring the encoder's dictionary/code-width rule, used only to
    // prove the emitted LZW bitstream round-trips the quantized index frames.
    fn decode_lzw(min_code_size: u8, data: &[u8]) -> Vec<u8> {
        assert_eq!(min_code_size, 8);
        let mut blocks = Vec::new();
        let mut pos = 0usize;
        while pos < data.len() {
            let n = data[pos] as usize;
            pos += 1;
            if n == 0 {
                break;
            }
            blocks.extend_from_slice(&data[pos..pos + n]);
            pos += n;
        }
        let mut bit_pos = 0usize;
        let mut read = |width: u32| -> usize {
            let mut v = 0usize;
            for b in 0..width as usize {
                let byte = blocks[bit_pos / 8];
                let bit = (byte >> (bit_pos % 8)) & 1;
                v |= (bit as usize) << b;
                bit_pos += 1;
            }
            v
        };
        let clear = 256usize;
        let eoi = 257usize;
        let mut table: Vec<Vec<u8>> = Vec::new();
        let reset = |table: &mut Vec<Vec<u8>>| {
            table.clear();
            for i in 0..256usize {
                table.push(vec![i as u8]);
            }
            // Reserve indices 256 (clear) and 257 (EOI) so push() lands at 258.
            table.push(Vec::new());
            table.push(Vec::new());
        };
        reset(&mut table);
        let mut width = 9u32;
        let mut next = 258usize;
        let mut out = Vec::new();
        let mut prev: Option<Vec<u8>> = None;
        loop {
            let code = read(width);
            if code == clear {
                reset(&mut table);
                next = 258;
                width = 9;
                prev = None;
                continue;
            }
            if code == eoi {
                break;
            }
            let entry = if code < table.len() {
                table[code].clone()
            } else if code == next {
                let mut e = prev.clone().expect("prefix code before table entry");
                e.push(e[0]);
                e
            } else {
                panic!("invalid LZW code {code} (next {next})");
            };
            out.extend_from_slice(&entry);
            if let Some(p) = prev {
                if next < 4096 {
                    let mut e = p;
                    e.push(entry[0]);
                    table.push(e);
                    next += 1;
                    if next == (1 << width) && width < 12 {
                        width += 1;
                    }
                }
            }
            prev = Some(entry);
        }
        out
    }

    #[test]
    fn palette_and_quantizer_match_classic_gif_tables() {
        let pal = build_gif_palette();
        assert_eq!(&pal[0..3], &[0, 0, 0]);
        assert_eq!(&pal[3..6], &[0, 0, 51]);
        assert_eq!(&pal[36 * 3..36 * 3 + 3], &[51, 0, 0]);
        assert_eq!(&pal[216 * 3..216 * 3 + 3], &[0, 0, 0]);
        assert_eq!(&pal[255 * 3..255 * 3 + 3], &[255, 255, 255]);
        let rgb = [
            0, 0, 0, // grey ramp start -> 216
            255, 255, 255, // grey ramp end -> 255
            128, 128, 128, // 216 + (128*39+127)/255 = 236
            51, 102, 153, // cube index 1*36 + 2*6 + 3 = 51
        ];
        assert_eq!(quantize_frame(&rgb), vec![216, 255, 236, 51]);
    }

    #[test]
    fn gif_writer_round_trips_frames_through_lzw() {
        let nw = 5usize;
        let nh = 4usize;
        let mut rgb0 = Vec::new();
        for y in 0..nh {
            for x in 0..nw {
                rgb0.extend_from_slice(&[(x * 37) as u8, (y * 53) as u8, ((x + y) * 29) as u8]);
            }
        }
        let mut rgb1 = Vec::new();
        for i in 0..nw * nh {
            let v = (i * 255 / (nw * nh - 1)) as u8;
            rgb1.extend_from_slice(&[((v as u16 / 5) * 51) as u8, 255 - v, v]);
        }
        let frames = vec![rgb0.clone(), rgb1.clone()];
        let gif = build_gif(&frames, nw, nh, 25);
        assert_eq!(&gif[0..6], b"GIF89a");
        assert_eq!(u16::from_le_bytes([gif[6], gif[7]]) as usize, nw);
        assert_eq!(u16::from_le_bytes([gif[8], gif[9]]) as usize, nh);
        assert_eq!(gif[10], 0xF7);
        let pal = build_gif_palette();
        assert_eq!(&gif[13..13 + 768], &pal[..]);
        let mut pos = 13 + 768;
        assert_eq!(&gif[pos..pos + 19], &[0x21, 0xFF, 11, b'N', b'E', b'T', b'S', b'C', b'A', b'P', b'E', b'2', b'.', b'0', 3, 1, 0, 0, 0]);
        pos += 19;
        for expected in [&rgb0, &rgb1] {
            assert_eq!(&gif[pos..pos + 8], &[0x21, 0xF9, 4, 0x04, 25, 0, 0, 0]);
            pos += 8;
            assert_eq!(gif[pos], 0x2C);
            assert_eq!(u16::from_le_bytes([gif[pos + 5], gif[pos + 6]]) as usize, nw);
            assert_eq!(u16::from_le_bytes([gif[pos + 7], gif[pos + 8]]) as usize, nh);
            pos += 10;
            assert_eq!(gif[pos], 8);
            let start = pos + 1;
            let mut end = start;
            loop {
                let n = gif[end] as usize;
                end += 1;
                if n == 0 {
                    break;
                }
                end += n;
            }
            let decoded = decode_lzw(8, &gif[start..end]);
            assert_eq!(decoded, quantize_frame(expected));
            pos = end;
        }
        assert_eq!(gif[pos], 0x3B);
        assert_eq!(pos + 1, gif.len());
    }
}