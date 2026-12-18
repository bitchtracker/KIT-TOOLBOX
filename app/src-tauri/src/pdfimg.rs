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

pub fn compress_pdf_images(input: &str, output: &str, quality: u8, max_dim: u32) -> Result<PdfImageStats, String> {
    let mut doc = Document::load(input).map_err(|e| format!("Could not open the PDF: {e}"))?;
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
        let w = stream.dict.get(b"Width").and_then(|o| o.as_i64()).unwrap_or(0) as u32;
        let h = stream.dict.get(b"Height").and_then(|o| o.as_i64()).unwrap_or(0) as u32;
        if w < 64 || h < 64 || (w as u64) * (h as u64) < 16_384 {
            continue;
        }
        let f = filters(&stream);
        let old_len = stream.content.len();
        let decoded: Option<DynamicImage> = if f == [b"DCTDecode".to_vec()] {
            image::load_from_memory_with_format(&stream.content, image::ImageFormat::Jpeg).ok()
        } else if f == [b"FlateDecode".to_vec()] || f.is_empty() {
            let raw = if f.is_empty() { Some(stream.content.clone()) } else { stream.decompressed_content().ok() };
            raw.and_then(|raw| {
                let need = (w as usize) * (h as usize) * ncomp as usize;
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
    doc.save(output).map_err(|e| format!("Could not write the PDF: {e}"))?;
    Ok(stats)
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
    let doc = Document::load(input).map_err(|e| format!("Could not open the PDF: {e}"))?;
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
        let w = st.dict.get(b"Width").and_then(|o| o.as_i64()).unwrap_or(0) as u32;
        let h = st.dict.get(b"Height").and_then(|o| o.as_i64()).unwrap_or(0) as u32;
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
                tmp.decompressed_content().ok()
            };
            (ext, data)
        } else {
            let bpc = st.dict.get(b"BitsPerComponent").and_then(|o| o.as_i64()).unwrap_or(8);
            let raw = if f.is_empty() { Some(st.content.clone()) } else { st.decompressed_content().ok() };
            let png = match (components(&doc, st), raw, bpc) {
                (Some(c), Some(raw), 8) => {
                    let need = (w as usize) * (h as usize) * c as usize;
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
                let path = std::path::Path::new(out_dir).join(format!("{stem}.{ext}"));
                std::fs::write(&path, b).map_err(|e| e.to_string())?;
                stats.saved.push(path.to_string_lossy().to_string());
            }
            _ => stats.skipped += 1,
        }
    }
    Ok(stats)
}
