//! Re-compress the images inside a PDF (the part qpdf can't do for existing JPEGs).
//! Each image is decoded, optionally downscaled, re-encoded as JPEG and only replaced when
//! the result is clearly smaller. Text, vectors, fonts and masks are left untouched.

use image::{DynamicImage, ImageEncoder};
use lopdf::{Document, Object, Stream};
use serde::Serialize;

#[derive(Serialize)]
pub struct PdfImageStats {
    pub images: usize,
    pub recompressed: usize,
    pub bytes_before: u64,
    pub bytes_after: u64,
}

fn name_of(o: &Object) -> Option<&[u8]> {
    match o {
        Object::Name(n) => Some(n.as_slice()),
        _ => None,
    }
}

/// Filters of a stream as a list of names.
fn filters(s: &Stream) -> Vec<Vec<u8>> {
    match s.dict.get(b"Filter") {
        Ok(Object::Name(n)) => vec![n.clone()],
        Ok(Object::Array(a)) => a.iter().filter_map(|o| name_of(o).map(|n| n.to_vec())).collect(),
        _ => vec![],
    }
}

/// Number of colour components for simple colour spaces we can safely re-encode; None = skip.
fn components(doc: &Document, s: &Stream) -> Option<u8> {
    let cs = s.dict.get(b"ColorSpace").ok()?;
    let cs = match cs {
        Object::Reference(r) => doc.get_object(*r).ok()?,
        o => o,
    };
    match cs {
        Object::Name(n) if n == b"DeviceRGB" => Some(3),
        Object::Name(n) if n == b"DeviceGray" => Some(1),
        Object::Array(a) if a.len() == 2 && name_of(&a[0]) == Some(b"ICCBased") => {
            let stream = match &a[1] {
                Object::Reference(r) => doc.get_object(*r).ok()?.as_stream().ok()?,
                _ => return None,
            };
            match stream.dict.get(b"N").ok()?.as_i64().ok()? {
                3 => Some(3),
                1 => Some(1),
                _ => None,
            }
        }
        _ => None,
    }
}

fn encode_jpeg(img: &DynamicImage, quality: u8) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality);
    match img {
        DynamicImage::ImageLuma8(g) => enc.write_image(g.as_raw(), g.width(), g.height(), image::ExtendedColorType::L8).ok()?,
        _ => {
            let rgb = img.to_rgb8();
            enc.write_image(rgb.as_raw(), rgb.width(), rgb.height(), image::ExtendedColorType::Rgb8).ok()?
        }
    }
    Some(out)
}

/// Largest raw image (width x height x components) Kit decodes: a 512 MB cap, whatever the PDF claims.
const MAX_IMAGE_BYTES: usize = 512 * 1024 * 1024;

/// A positive Width/Height entry of an image dictionary (negative or huge values are not images Kit decodes).
fn dimension(st: &Stream, key: &[u8]) -> Option<u32> {
    let v = st.dict.get(key).ok()?.as_i64().ok()?;
    u32::try_from(v).ok().filter(|&n| n > 0)
}

/// Raw byte size of a `w` x `h` image with `ncomp` 8-bit components; None on overflow or above the cap.
fn raw_size(w: u32, h: u32, ncomp: u8) -> Option<usize> {
    (w as usize).checked_mul(h as usize)?.checked_mul(ncomp as usize).filter(|&n| n <= MAX_IMAGE_BYTES)
}

/// Decode the stream's filters, giving up as soon as the output would pass `limit` bytes
/// (a few KB of Flate data can claim to inflate to many GB).
fn inflate_limited(st: &Stream, limit: usize) -> Option<Vec<u8>> {
    st.decompressed_content_with_limit(limit).ok()
}

pub fn compress_pdf_images(input: &str, output: &str, quality: u8, max_dim: u32) -> Result<PdfImageStats, String> {
    crate::fsops::reject_same(input, output)?;
    let mut doc = load_bounded(input)?;
    if doc.is_encrypted() {
        return Err("This PDF is password-protected. Remove the password first.".into());
    }
    let mut stats = PdfImageStats { images: 0, recompressed: 0, bytes_before: 0, bytes_after: 0 };
    let ids: Vec<_> = doc.objects.keys().copied().collect();
    for id in ids {
        // Work on a clone so we can look up colour spaces in `doc` meanwhile.
        let Some(Object::Stream(stream)) = doc.objects.get(&id).cloned() else { continue };
        if stream.dict.get(b"Subtype").ok().and_then(name_of) != Some(b"Image") {
            continue;
        }
        stats.images += 1;
        if stream.dict.get(b"ImageMask").and_then(|o| o.as_bool()).unwrap_or(false) {
            continue; // 1-bit stencil masks
        }
        if matches!(stream.dict.get(b"Mask"), Ok(Object::Array(_))) {
            continue; // colour-key masking breaks with lossy compression
        }
        if stream.dict.get(b"BitsPerComponent").and_then(|o| o.as_i64()).unwrap_or(8) != 8 {
            continue;
        }
        let Some(ncomp) = components(&doc, &stream) else { continue };
        let (Some(w), Some(h)) = (dimension(&stream, b"Width"), dimension(&stream, b"Height")) else { continue };
        if w < 64 || h < 64 || (w as u64) * (h as u64) < 16_384 {
            continue;
        }
        let Some(need) = raw_size(w, h, ncomp) else { continue };
        let f = filters(&stream);
        let old_len = stream.content.len();
        let decoded: Option<DynamicImage> = if f == [b"DCTDecode".to_vec()] {
            image::load_from_memory_with_format(&stream.content, image::ImageFormat::Jpeg).ok()
        } else if f == [b"FlateDecode".to_vec()] || f.is_empty() {
            let raw = if f.is_empty() { Some(stream.content.clone()) } else { inflate_limited(&stream, need) };
            raw.and_then(|raw| {
                if raw.len() < need {
                    return None;
                }
                if ncomp == 3 {
                    image::RgbImage::from_raw(w, h, raw[..need].to_vec()).map(DynamicImage::ImageRgb8)
                } else {
                    image::GrayImage::from_raw(w, h, raw[..need].to_vec()).map(DynamicImage::ImageLuma8)
                }
            })
        } else {
            None // JBIG2, CCITT, JPX, LZW… leave as is
        };
        let Some(mut img) = decoded else { continue };
        if (img.color().channel_count() == 1) != (ncomp == 1) {
            continue; // e.g. CMYK JPEG labelled as RGB: don't touch
        }
        if max_dim > 0 && img.width().max(img.height()) > max_dim {
            img = img.resize(max_dim, max_dim, image::imageops::FilterType::Lanczos3);
        }
        let Some(jpeg) = encode_jpeg(&img, quality) else { continue };
        if jpeg.len() as f64 > old_len as f64 * 0.9 {
            continue;
        }
        stats.recompressed += 1;
        stats.bytes_before += old_len as u64;
        stats.bytes_after += jpeg.len() as u64;
        let mut s = stream;
        s.dict.set("Filter", Object::Name(b"DCTDecode".to_vec()));
        s.dict.remove(b"DecodeParms");
        s.dict.set("Width", Object::Integer(img.width() as i64));
        s.dict.set("Height", Object::Integer(img.height() as i64));
        s.dict.set("BitsPerComponent", Object::Integer(8));
        s.set_content(jpeg);
        s.allows_compression = false;
        doc.objects.insert(id, Object::Stream(s));
    }
    let target = std::path::Path::new(output);
    let tmp = crate::fsops::tmp_for(target);
    if let Err(e) = doc.save(&tmp) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("Could not write the PDF: {e}"));
    }
    crate::fsops::commit(&tmp, target)?;
    Ok(stats)
}

/// Load a PDF with every stream bounded while it loads (object/xref streams may not inflate past 256 MB).
fn load_bounded(input: &str) -> Result<Document, String> {
    let opts = lopdf::LoadOptions { max_decompressed_size: Some(lopdf::DEFAULT_MAX_DECOMPRESSED_SIZE), ..Default::default() };
    Document::load_with_options(input, opts).map_err(|e| format!("Could not open the PDF: {e}"))
}


#[derive(Serialize)]
pub struct ExtractStats {
    pub found: usize,
    pub saved: Vec<String>,
    pub skipped: usize,
}

/// Save every image in a PDF. JPEG (DCT) and JPEG 2000 streams are written byte for byte (no quality
/// loss); 8-bit gray/RGB images are written as PNG. Soft masks and tiny images are skipped.
pub fn extract_pdf_images(input: &str, out_dir: &str, min_size: u32) -> Result<ExtractStats, String> {
    use std::collections::{BTreeMap, HashSet};
    let doc = load_bounded(input)?;
    if doc.is_encrypted() {
        return Err("This PDF is password-protected. Remove the password first.".into());
    }
    std::fs::create_dir_all(out_dir).map_err(|e| e.to_string())?;
    // first page each image appears on (for file names)
    let mut page_of: BTreeMap<lopdf::ObjectId, u32> = BTreeMap::new();
    for (num, pid) in doc.get_pages() {
        if let Ok(imgs) = doc.get_page_images(pid) {
            for im in imgs {
                page_of.entry(im.id).or_insert(num);
            }
        }
    }
    // images used only as transparency masks of other images
    let mut masks: HashSet<lopdf::ObjectId> = HashSet::new();
    for obj in doc.objects.values() {
        if let Object::Stream(st) = obj {
            for key in [&b"SMask"[..], &b"Mask"[..]] {
                if let Ok(Object::Reference(r)) = st.dict.get(key) {
                    masks.insert(*r);
                }
            }
        }
    }
    let mut ids: Vec<_> = doc
        .objects
        .iter()
        .filter(|(id, o)| {
            !masks.contains(id)
                && matches!(o, Object::Stream(st) if st.dict.get(b"Subtype").ok().and_then(name_of) == Some(b"Image"))
        })
        .map(|(id, _)| *id)
        .collect();
    ids.sort_by_key(|id| (page_of.get(id).copied().unwrap_or(u32::MAX), *id));
    let mut stats = ExtractStats { found: ids.len(), saved: vec![], skipped: 0 };
    let mut counter: BTreeMap<u32, u32> = BTreeMap::new();
    for id in ids {
        let Ok(Object::Stream(st)) = doc.get_object(id) else { continue };
        let (Some(w), Some(h)) = (dimension(st, b"Width"), dimension(st, b"Height")) else {
            stats.skipped += 1;
            continue;
        };
        if w < min_size || h < min_size {
            stats.skipped += 1;
            continue;
        }
        let page = page_of.get(&id).copied().unwrap_or(0);
        let n = counter.entry(page).or_insert(0);
        *n += 1;
        let stem = if page > 0 { format!("page{page:03}-image{:02}", *n) } else { format!("image-{}", id.0) };
        let f = filters(st);
        let last = f.last().map(|v| v.as_slice());
        let (ext, bytes): (&str, Option<Vec<u8>>) = if last == Some(b"DCTDecode") || last == Some(b"JPXDecode") {
            let ext = if last == Some(b"DCTDecode") { "jpg" } else { "jp2" };
            // DCT/JPX may be wrapped in Flate etc.: undo only the outer filters
            let data = if f.len() == 1 {
                Some(st.content.clone())
            } else {
                let mut tmp = st.clone();
                tmp.dict.set("Filter", Object::Array(f[..f.len() - 1].iter().map(|n| Object::Name(n.clone())).collect()));
                inflate_limited(&tmp, MAX_IMAGE_BYTES)
            };
            (ext, data)
        } else {
            let bpc = st.dict.get(b"BitsPerComponent").and_then(|o| o.as_i64()).unwrap_or(8);
            let need = components(&doc, st).and_then(|c| raw_size(w, h, c));
            let raw = match need {
                _ if f.is_empty() => Some(st.content.clone()),
                Some(n) => inflate_limited(st, n),
                None => None,
            };
            let png = match (components(&doc, st), raw, bpc) {
                (Some(c), Some(raw), 8) => {
                    let need = need.unwrap_or(usize::MAX);
                    if raw.len() < need {
                        None
                    } else {
                        let img = if c == 1 {
                            image::GrayImage::from_raw(w, h, raw[..need].to_vec()).map(DynamicImage::ImageLuma8)
                        } else {
                            image::RgbImage::from_raw(w, h, raw[..need].to_vec()).map(DynamicImage::ImageRgb8)
                        };
                        img.and_then(|i| {
                            let mut out = std::io::Cursor::new(Vec::new());
                            i.write_to(&mut out, image::ImageFormat::Png).ok().map(|_| out.into_inner())
                        })
                    }
                }
                _ => None,
            };
            ("png", png)
        };
        match bytes {
            Some(b) if !b.is_empty() => {
                // never replace what an earlier run (or the user) left in the folder: "name (2).ext" instead
                let path = crate::unique_path_in(std::path::Path::new(out_dir), &format!("{stem}.{ext}"));
                crate::fsops::write_atomic(&path, &b)?;
                stats.saved.push(path.to_string_lossy().to_string());
            }
            _ => stats.skipped += 1,
        }
    }
    Ok(stats)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::dictionary;

    fn pdf_with_image(w: i64, h: i64, data: Vec<u8>, compress: bool) -> Document {
        let mut doc = Document::with_version("1.5");
        let d = dictionary! {
            "Type" => "XObject", "Subtype" => "Image", "Width" => w, "Height" => h,
            "ColorSpace" => "DeviceRGB", "BitsPerComponent" => 8,
        };
        let mut st = Stream::new(d, data);
        if compress {
            st.compress().unwrap();
        }
        doc.add_object(st);
        let pages = doc.add_object(dictionary! { "Type" => "Pages", "Kids" => Object::Array(vec![]), "Count" => 0 });
        let root = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages });
        doc.trailer.set("Root", root);
        doc
    }

    fn scratch(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("kit-pdfimg-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// AUD-023: a stream that inflates far beyond what its dimensions allow is refused while inflating, not after.
    #[test]
    fn flate_bomb_is_refused_by_the_limit() {
        let bomb = pdf_with_image(100, 100, vec![0u8; 64 << 20], true);
        let st = bomb.objects.values().find_map(|o| o.as_stream().ok()).unwrap();
        assert!(st.content.len() < 200_000, "test data should compress to a few KB");
        assert!(inflate_limited(st, 100 * 100 * 3).is_none());
        let honest = pdf_with_image(100, 100, vec![7u8; 100 * 100 * 3], true);
        let st = honest.objects.values().find_map(|o| o.as_stream().ok()).unwrap();
        assert_eq!(inflate_limited(st, 100 * 100 * 3).map(|v| v.len()), Some(30000));
    }

    /// AUD-023: hostile dimensions neither wrap nor panic.
    #[test]
    fn hostile_dimensions_are_rejected_without_overflow() {
        assert_eq!(raw_size(u32::MAX, u32::MAX, 3), None);
        assert_eq!(raw_size(20_000, 20_000, 3), None); // 1.2 GB
        assert_eq!(raw_size(100, 100, 3), Some(30000));
        let doc = pdf_with_image(-5, 4_000_000_000, vec![0; 16], false);
        let st = doc.objects.values().find_map(|o| o.as_stream().ok()).unwrap();
        assert_eq!(dimension(st, b"Width"), None);
        let doc = pdf_with_image(100, 0, vec![0; 16], false);
        let st = doc.objects.values().find_map(|o| o.as_stream().ok()).unwrap();
        assert_eq!(dimension(st, b"Height"), None);
    }

    #[test]
    fn compress_survives_a_bomb_and_never_overwrites_its_input() {
        let d = scratch("compress");
        let (inp, out) = (d.join("in.pdf"), d.join("out.pdf"));
        pdf_with_image(8000, 8000, vec![0u8; 32 << 20], true).save(&inp).unwrap();
        let st = compress_pdf_images(&inp.to_string_lossy(), &out.to_string_lossy(), 70, 0).unwrap();
        assert_eq!((st.images, st.recompressed), (1, 0));
        assert!(out.exists());
        assert!(compress_pdf_images(&inp.to_string_lossy(), &inp.to_string_lossy(), 70, 0).is_err());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// AUD-021: extracting twice into one folder keeps the first run's files.
    #[test]
    fn extract_twice_keeps_earlier_images() {
        let d = scratch("extract");
        let inp = d.join("in.pdf");
        pdf_with_image(100, 100, vec![9u8; 100 * 100 * 3], false).save(&inp).unwrap();
        let out = d.join("images");
        let first = extract_pdf_images(&inp.to_string_lossy(), &out.to_string_lossy(), 1).unwrap();
        let second = extract_pdf_images(&inp.to_string_lossy(), &out.to_string_lossy(), 1).unwrap();
        assert_eq!((first.saved.len(), second.saved.len()), (1, 1));
        assert_ne!(first.saved[0], second.saved[0]);
        assert!(std::path::Path::new(&first.saved[0]).exists() && std::path::Path::new(&second.saved[0]).exists());
        let _ = std::fs::remove_dir_all(&d);
    }
}
