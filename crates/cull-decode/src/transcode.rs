//! Re-encoding image files as JPEG: converting PNG/TIFF files to JPEG, and
//! shrinking JPEG files (lower quality and/or fewer pixels).
//!
//! A JPEG keeps its metadata: EXIF (capture date, camera, orientation), XMP,
//! IPTC and its ICC colour profile are copied as they are, so the orientation
//! tag still applies to the stored (not rotated) pixels. A PNG/TIFF is turned
//! upright first and gets no EXIF. Transparent pixels are laid on a matte
//! colour, since JPEG has no transparency. Images are never enlarged.

use crate::fault::{guard, FResult, Fault};
use crate::{pixels, read_exif, Result};
use cull_types::FileKind;
use fast_image_resize::FilterType;
use image::{DynamicImage, ImageDecoder, RgbImage};
use std::path::Path;

/// How to write the JPEG.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct JpegOptions {
    /// 1..=100.
    pub quality: u8,
    /// Longest side in pixels; 0 = keep the size. Never enlarges.
    pub max_long_edge: u32,
    /// Colour laid under transparent pixels.
    pub matte: [u8; 3],
}

/// A JPEG written by [`reencode_as_jpeg`].
#[derive(Debug, Clone)]
pub struct Reencoded {
    pub bytes: Vec<u8>,
    /// Stored size of the new image.
    pub width: u32,
    pub height: u32,
    /// Stored size of the source image.
    pub source_width: u32,
    pub source_height: u32,
}

/// Largest allocation allowed while decoding (a 100 MP 16-bit TIFF fits).
const MAX_ALLOC: u64 = 2 << 30;

/// The file has at least one pixel that is not fully opaque. JPEG files never
/// do; PNG/TIFF files without an alpha channel are answered without decoding.
pub fn has_transparency(path: &Path, kind: FileKind) -> Result<bool> {
    let run = || -> FResult<bool> {
        match kind {
            FileKind::Png | FileKind::Tiff | FileKind::Webp => {}
            // sips gives every AVIF an alpha channel: look at the pixels.
            FileKind::Avif | FileKind::Svg => return Ok(decode_file(path)?.to_rgba8().pixels().any(|p| p.0[3] < 255)),
            _ => return Ok(false),
        }
        let has_alpha = guard("image", || {
            let reader = image::ImageReader::open(path)?.with_guessed_format()?;
            Ok(reader.into_decoder().map_err(image_err)?.color_type().has_alpha())
        })?;
        if !has_alpha {
            return Ok(false);
        }
        let img = decode_file(path)?;
        Ok(img.to_rgba8().pixels().any(|p| p.0[3] < 255))
    };
    run().map_err(|f| f.into_error(path))
}

/// Decode `path` (a JPEG, PNG, TIFF, WebP or AVIF) and encode it as a JPEG with `opts`.
/// HEIF and RAW files are `Unsupported`.
pub fn reencode_as_jpeg(path: &Path, kind: FileKind, opts: &JpegOptions) -> Result<Reencoded> {
    let run = || -> FResult<Reencoded> {
        let (img, segments) = match kind {
            FileKind::Jpeg => {
                let data = std::fs::read(path)?;
                let img = guard("image", || {
                    let mut reader =
                        image::ImageReader::with_format(std::io::Cursor::new(&data), image::ImageFormat::Jpeg);
                    let mut limits = image::Limits::default();
                    limits.max_alloc = Some(MAX_ALLOC);
                    reader.limits(limits);
                    Ok(reader.decode().map_err(image_err)?.into_rgb8())
                })?;
                (img, jpeg_metadata_segments(&data))
            }
            FileKind::Png | FileKind::Tiff | FileKind::Webp | FileKind::Avif | FileKind::Svg => {
                let img = decode_file(path)?;
                let img = flatten(img, opts.matte);
                // A TIFF may be stored rotated: write it upright (no EXIF follows).
                let orientation = read_exif(path).map(|e| e.orientation).unwrap_or(1);
                (pixels::orient(img, orientation), Vec::new())
            }
            FileKind::Heif | FileKind::Raw => {
                return Err(Fault::Unsupported("only JPEG, PNG, TIFF, WebP and AVIF files".into()))
            }
        };
        let (source_width, source_height) = img.dimensions();
        let img = shrink(&img, opts.max_long_edge);
        let (width, height) = img.dimensions();
        let bytes = encode(&img, opts.quality, segments)?;
        Ok(Reencoded { bytes, width, height, source_width, source_height })
    };
    run().map_err(|f| f.into_error(path))
}

/// Shrink a JPEG, PNG, TIFF, WebP or AVIF and save it in its own type: the
/// pixels upright (no EXIF follows, except in a JPEG), transparency kept.
/// `quality` applies to JPEG and AVIF; WebP is written lossless.
pub fn shrink_keeping_type(path: &Path, kind: FileKind, opts: &JpegOptions) -> Result<Reencoded> {
    if kind == FileKind::Jpeg {
        return reencode_as_jpeg(path, kind, opts);
    }
    let run = || -> FResult<Reencoded> {
        if !matches!(kind, FileKind::Png | FileKind::Tiff | FileKind::Webp | FileKind::Avif) {
            return Err(Fault::Unsupported("only JPEG, PNG, TIFF, WebP and AVIF files can be shrunk".into()));
        }
        let mut img = decode_file(path)?;
        let orientation = read_exif(path).map(|e| e.orientation).unwrap_or(1);
        if let Some(o) = image::metadata::Orientation::from_exif(orientation) {
            img.apply_orientation(o);
        }
        let (source_width, source_height) = (img.width(), img.height());
        if opts.max_long_edge > 0 && source_width.max(source_height) > opts.max_long_edge {
            let (nw, nh) = pixels::fit_long_edge(source_width, source_height, opts.max_long_edge);
            img = img.resize_exact(nw, nh, image::imageops::FilterType::Lanczos3);
        }
        let (width, height) = (img.width(), img.height());
        let bytes = encode_as(&img, kind, opts.quality)?;
        Ok(Reencoded { bytes, width, height, source_width, source_height })
    };
    run().map_err(|f| f.into_error(path))
}

/// `img` written as a PNG, TIFF, WebP (lossless) or AVIF (through `sips`).
fn encode_as(img: &DynamicImage, kind: FileKind, quality: u8) -> FResult<Vec<u8>> {
    let mut out = Vec::new();
    match kind {
        FileKind::Png => img
            .write_with_encoder(image::codecs::png::PngEncoder::new_with_quality(
                &mut out,
                image::codecs::png::CompressionType::Best,
                image::codecs::png::FilterType::Adaptive,
            ))
            .map_err(image_err)?,
        FileKind::Tiff => img
            .write_with_encoder(image::codecs::tiff::TiffEncoder::new(std::io::Cursor::new(&mut out)))
            .map_err(image_err)?,
        FileKind::Webp => {
            // The WebP encoder takes 8-bit RGB(A) only.
            let img = if img.color().has_alpha() { DynamicImage::ImageRgba8(img.to_rgba8()) } else { DynamicImage::ImageRgb8(img.to_rgb8()) };
            img.write_with_encoder(image::codecs::webp::WebPEncoder::new_lossless(&mut out)).map_err(image_err)?
        }
        FileKind::Avif => {
            let png = crate::SipsTemp::new();
            let avif = crate::SipsTemp::with_extension("avif");
            encode_as(img, FileKind::Png, quality).and_then(|b| std::fs::write(&png.0, b).map_err(Fault::Io))?;
            let done = std::process::Command::new("/usr/bin/sips")
                .args(["-s", "format", "avif", "-s", "formatOptions", &quality.clamp(1, 100).to_string()])
                .arg(&png.0)
                .arg("--out")
                .arg(&avif.0)
                .output()
                .map_err(|e| Fault::Unsupported(format!("AVIF needs macOS's sips: {e}")))?;
            if !done.status.success() {
                return Err(Fault::Unsupported("macOS could not write this AVIF file".into()));
            }
            out = std::fs::read(&avif.0)?;
        }
        _ => return Err(Fault::Unsupported("cannot write this file type".into())),
    }
    Ok(out)
}

fn decode_file(path: &Path) -> FResult<DynamicImage> {
    crate::open_image(path, MAX_ALLOC)
}

fn image_err(e: image::ImageError) -> Fault {
    match e {
        image::ImageError::IoError(e) => Fault::Io(e),
        image::ImageError::Unsupported(u) => Fault::Unsupported(u.to_string()),
        other => Fault::Corrupt(other.to_string()),
    }
}

/// RGB pixels, transparent ones laid on `matte`.
fn flatten(img: DynamicImage, matte: [u8; 3]) -> RgbImage {
    if !img.color().has_alpha() {
        return img.into_rgb8();
    }
    let rgba = img.into_rgba8();
    let (w, h) = rgba.dimensions();
    let mut out = Vec::with_capacity(w as usize * h as usize * 3);
    for p in rgba.pixels() {
        let a = p.0[3] as u32;
        for (c, m) in p.0[..3].iter().zip(matte) {
            out.push(((*c as u32 * a + m as u32 * (255 - a) + 127) / 255) as u8);
        }
    }
    RgbImage::from_raw(w, h, out).unwrap_or_else(|| RgbImage::new(w, h))
}

/// Long edge brought down to `max_long_edge` (0 = unchanged), shape kept.
fn shrink(img: &RgbImage, max_long_edge: u32) -> RgbImage {
    let (w, h) = img.dimensions();
    if max_long_edge == 0 || w.max(h) <= max_long_edge {
        return img.clone();
    }
    let (nw, nh) = pixels::fit_long_edge(w, h, max_long_edge);
    pixels::resize_exact(img, nw, nh, FilterType::Lanczos3)
}

/// Progressive JPEG with optimised Huffman tables (the smallest the encoder
/// makes), carrying the given APPn segments.
fn encode(img: &RgbImage, quality: u8, segments: Vec<(u8, Vec<u8>)>) -> FResult<Vec<u8>> {
    let (w, h) = img.dimensions();
    let (Ok(w16), Ok(h16)) = (u16::try_from(w), u16::try_from(h)) else {
        return Err(Fault::Unsupported(format!("{w}×{h} is too large for a JPEG")));
    };
    let mut out = Vec::with_capacity(w as usize * h as usize / 4);
    let mut enc = jpeg_encoder::Encoder::new(&mut out, quality.clamp(1, 100));
    enc.set_progressive(true);
    enc.set_optimized_huffman_tables(true);
    for (nr, data) in segments {
        enc.add_app_segment(nr, data).map_err(|e| Fault::Corrupt(e.to_string()))?;
    }
    enc.encode(img.as_raw(), w16, h16, jpeg_encoder::ColorType::Rgb).map_err(|e| Fault::Corrupt(e.to_string()))?;
    Ok(out)
}

/// The metadata segments of a JPEG worth keeping, in file order: APP1 (EXIF,
/// XMP), APP13 (IPTC) and the APP2 chunks of an ICC profile. JFIF/Adobe
/// headers and the MPF index (offsets into the old file) are left out.
fn jpeg_metadata_segments(data: &[u8]) -> Vec<(u8, Vec<u8>)> {
    let mut out = Vec::new();
    if data.len() < 4 || data[0] != 0xFF || data[1] != 0xD8 {
        return out;
    }
    let mut pos = 2;
    while pos + 4 <= data.len() {
        if data[pos] != 0xFF {
            break;
        }
        let marker = data[pos + 1];
        if marker == 0xFF {
            pos += 1;
            continue;
        }
        // Start of scan or end of image: no more headers.
        if marker == 0xDA || marker == 0xD9 {
            break;
        }
        if (0xD0..=0xD7).contains(&marker) || marker == 0x01 {
            pos += 2;
            continue;
        }
        let len = u16::from_be_bytes([data[pos + 2], data[pos + 3]]) as usize;
        if len < 2 || pos + 2 + len > data.len() {
            break;
        }
        let body = &data[pos + 4..pos + 2 + len];
        let keep = match marker {
            0xE1 | 0xED => true,
            0xE2 => body.starts_with(b"ICC_PROFILE\0"),
            _ => false,
        };
        if keep {
            out.push((marker - 0xE0, body.to_vec()));
        }
        pos += 2 + len;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgba, RgbaImage};

    const OPTS: JpegOptions = JpegOptions { quality: 85, max_long_edge: 0, matte: [255, 255, 255] };

    fn png(dir: &Path, name: &str, alpha: u8) -> std::path::PathBuf {
        let img = RgbaImage::from_fn(40, 20, |x, _| Rgba([0, (x * 6) as u8, 0, if x < 10 { alpha } else { 255 }]));
        let path = dir.join(name);
        img.save(&path).unwrap();
        path
    }

    #[test]
    fn transparency_is_found_only_where_it_is() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(has_transparency(&png(tmp.path(), "a.png", 0), FileKind::Png).unwrap());
        assert!(!has_transparency(&png(tmp.path(), "b.png", 255), FileKind::Png).unwrap());
        let rgb = tmp.path().join("c.png");
        RgbImage::new(4, 4).save(&rgb).unwrap();
        assert!(!has_transparency(&rgb, FileKind::Png).unwrap());
    }

    #[test]
    fn transparent_pixels_take_the_matte() {
        let tmp = tempfile::tempdir().unwrap();
        let path = png(tmp.path(), "a.png", 0);
        for matte in [[255, 255, 255], [0, 0, 0]] {
            let out = reencode_as_jpeg(&path, FileKind::Png, &JpegOptions { quality: 100, matte, ..OPTS }).unwrap();
            let img = image::load_from_memory(&out.bytes).unwrap().into_rgb8();
            let p = img.get_pixel(2, 10).0;
            for c in 0..3 {
                assert!((p[c] as i32 - matte[c] as i32).abs() < 12, "{p:?} vs {matte:?}");
            }
        }
    }

    #[test]
    fn shrinking_keeps_the_shape_and_never_enlarges() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("big.jpg");
        std::fs::write(&path, pixels::encode_jpeg(&RgbImage::from_pixel(600, 400, image::Rgb([90, 120, 30])), 95))
            .unwrap();
        let out = reencode_as_jpeg(&path, FileKind::Jpeg, &JpegOptions { max_long_edge: 300, ..OPTS }).unwrap();
        assert_eq!((out.width, out.height, out.source_width, out.source_height), (300, 200, 600, 400));
        let out = reencode_as_jpeg(&path, FileKind::Jpeg, &JpegOptions { max_long_edge: 4000, ..OPTS }).unwrap();
        assert_eq!((out.width, out.height), (600, 400));
    }

    #[test]
    fn a_jpeg_keeps_its_exif_and_icc_but_not_its_mpf() {
        let tmp = tempfile::tempdir().unwrap();
        let img = RgbImage::from_pixel(64, 32, image::Rgb([10, 200, 40]));
        let mut src = Vec::new();
        let mut enc = jpeg_encoder::Encoder::new(&mut src, 90);
        enc.add_app_segment(1, b"Exif\0\0MM\0*fake-exif".to_vec()).unwrap();
        enc.add_icc_profile(b"fake-icc-profile").unwrap();
        enc.add_app_segment(2, b"MPF\0index".to_vec()).unwrap();
        enc.encode(img.as_raw(), 64, 32, jpeg_encoder::ColorType::Rgb).unwrap();
        let path = tmp.path().join("a.jpg");
        std::fs::write(&path, &src).unwrap();

        let out = reencode_as_jpeg(&path, FileKind::Jpeg, &JpegOptions { quality: 60, ..OPTS }).unwrap();
        let kept = jpeg_metadata_segments(&out.bytes);
        assert!(kept.iter().any(|(n, d)| *n == 1 && d.starts_with(b"Exif\0\0MM\0*fake-exif")));
        assert!(kept.iter().any(|(n, d)| *n == 2 && d.ends_with(b"fake-icc-profile")));
        assert!(!kept.iter().any(|(_, d)| d.starts_with(b"MPF\0")));
        assert_eq!(image::load_from_memory(&out.bytes).unwrap().into_rgb8().dimensions(), (64, 32));
    }

    #[test]
    fn heif_and_raw_are_refused() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("a.heic");
        std::fs::write(&path, b"x").unwrap();
        assert!(reencode_as_jpeg(&path, FileKind::Heif, &OPTS).is_err());
    }
}
