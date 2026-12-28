//! PDF 페이지별 텍스트 추출(lopdf) 및 PNG 렌더링(Windows.Data.Pdf WinRT).
//! 외부 DLL/CLI 없이 순수 Rust + OS 내장 API로 동작한다.

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde::{Deserialize, Serialize};

/// 최대 PDF 파일 크기 (50MB).
pub const MAX_PDF_BYTES: usize = 50 * 1024 * 1024;
/// 최대 처리 페이지 수.
pub const MAX_PDF_PAGES: usize = 20;
/// 렌더링 목표 가로 픽셀.
const RENDER_TARGET_WIDTH: u32 = 1600;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfPageExtract {
    pub page: usize,
    pub text: String,
    pub readable_ratio: f64,
    pub image_data_url: Option<String>,
    pub sha256_page: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfPagesResult {
    pub file_sha256: String,
    pub page_count: usize,
    pub pages: Vec<PdfPageExtract>,
    pub render_supported: bool,
}

/// data URL(`data:application/pdf;base64,...`) 또는 순수 base64 문자열을 바이트로 디코딩한다.
pub fn decode_pdf_base64(raw: &str) -> Result<Vec<u8>, String> {
    let trimmed = raw.trim();
    let b64 = if let Some(idx) = trimmed.find("base64,") {
        &trimmed[idx + 7..]
    } else {
        trimmed
    };
    let bytes = B64
        .decode(b64.trim())
        .map_err(|e| format!("PDF 데이터 디코딩에 실패했습니다: {}", e))?;
    if bytes.is_empty() {
        return Err("빈 PDF 파일입니다.".to_string());
    }
    if bytes.len() > MAX_PDF_BYTES {
        return Err(format!(
            "PDF 파일 크기가 제한(50MB)을 초과했습니다 ({:.1}MB).",
            bytes.len() as f64 / (1024.0 * 1024.0)
        ));
    }
    Ok(bytes)
}

/// 공백을 제외한 문자 중 읽을 수 있는 한글/ASCII/일반 기호 비율을 계산한다 (0.0 ~ 1.0).
/// ToUnicode 누락이나 깨진 폰트로 추출된 텍스트를 걸러내기 위한 휴리스틱이다.
pub fn compute_readable_ratio(text: &str) -> f64 {
    let mut total = 0usize;
    let mut readable = 0usize;
    for ch in text.chars() {
        if ch.is_whitespace() {
            continue;
        }
        total += 1;
        let is_ok = ch.is_ascii_graphic()
            || ('\u{AC00}'..='\u{D7A3}').contains(&ch) // 완성형 한글
            || ('\u{3131}'..='\u{318E}').contains(&ch) // 호환 자모
            || matches!(
                ch,
                '·' | '•' | '※' | '○' | '●' | '□' | '■' | '△' | '▲' | '▽' | '▼'
                    | '₩' | '℃' | '㎡' | '㎥' | '±' | '×' | '÷' | '≤' | '≥' | '≠'
                    | '「' | '」' | '『' | '』' | '〈' | '〉' | '《' | '》' | '【' | '】'
                    | '–' | '—' | '‘' | '’' | '“' | '”' | '…'
            );
        if is_ok {
            readable += 1;
        }
    }
    if total == 0 {
        0.0
    } else {
        readable as f64 / total as f64
    }
}

/// base64 인코딩된 PDF에서 페이지별 텍스트와 PNG 렌더링 이미지를 추출한다.
pub fn extract_pdf_pages(data_b64: &str) -> Result<PdfPagesResult, String> {
    extract_pdf_pages_with_width(data_b64, None)
}

/// 긴 변 목표 해상도(`max_side_opt`, 기본 1600px)를 지정해 PDF 페이지별 텍스트·PNG를 추출한다.
pub fn extract_pdf_pages_with_width(
    data_b64: &str,
    max_side_opt: Option<u32>,
) -> Result<PdfPagesResult, String> {
    let bytes = decode_pdf_base64(data_b64)?;
    extract_pdf_pages_from_bytes_with_width(&bytes, max_side_opt)
}

/// PDF 원시 바이트에서 페이지별 텍스트와 PNG 렌더링 이미지를 추출한다.
pub fn extract_pdf_pages_from_bytes(bytes: &[u8]) -> Result<PdfPagesResult, String> {
    extract_pdf_pages_from_bytes_with_width(bytes, None)
}

pub fn extract_pdf_pages_from_bytes_with_width(
    bytes: &[u8],
    max_side_opt: Option<u32>,
) -> Result<PdfPagesResult, String> {
    if bytes.is_empty() {
        return Err("빈 PDF 파일입니다.".to_string());
    }
    if bytes.len() > MAX_PDF_BYTES {
        return Err(format!(
            "PDF 파일 크기가 제한(50MB)을 초과했습니다 ({:.1}MB).",
            bytes.len() as f64 / (1024.0 * 1024.0)
        ));
    }

    let file_sha256 = super::ai_extract::sha256_hex(bytes);

    let doc = lopdf::Document::load_mem(bytes).map_err(|e| {
        let msg = e.to_string();
        if msg.to_lowercase().contains("decrypt") || msg.to_lowercase().contains("encrypt") {
            "암호화된 PDF는 처리할 수 없습니다. 암호를 해제한 뒤 다시 올려주세요.".to_string()
        } else {
            format!("손상되었거나 올바르지 않은 PDF 파일입니다: {}", msg)
        }
    })?;

    if doc.is_encrypted() {
        return Err("암호화된 PDF는 처리할 수 없습니다. 암호를 해제한 뒤 다시 올려주세요.".to_string());
    }

    let page_map = doc.get_pages();
    let page_count = page_map.len();
    if page_count == 0 {
        return Err("PDF에 페이지가 없습니다.".to_string());
    }
    if page_count > MAX_PDF_PAGES {
        return Err(format!(
            "PDF 페이지 수가 제한({}쪽)을 초과했습니다 (현재 {}쪽). 분할해서 올려주세요.",
            MAX_PDF_PAGES, page_count
        ));
    }

    // 페이지별 텍스트 추출
    let mut page_nums: Vec<u32> = page_map.keys().copied().collect();
    page_nums.sort_unstable();

    let mut texts: Vec<String> = Vec::with_capacity(page_count);
    for pnum in &page_nums {
        let raw_text = doc.extract_text(&[*pnum]).unwrap_or_default();
        texts.push(raw_text.trim().to_string());
    }

    // Windows WinRT PNG 렌더링 시도 (실패 시 None 폴백)
    let target_long_side = max_side_opt.unwrap_or(RENDER_TARGET_WIDTH).clamp(400, 3200);
    let (rendered_images, render_supported) =
        match render_pdf_pages_winrt(bytes, page_count, target_long_side) {
        Ok(imgs) => (imgs, true),
        Err(err) => {
            eprintln!("[pdf_extract] WinRT PDF render fallback (text-only): {}", err);
            (vec![None; page_count], false)
        }
    };

    let mut pages = Vec::with_capacity(page_count);
    for (idx, pnum) in page_nums.iter().enumerate() {
        let text = texts.get(idx).cloned().unwrap_or_default();
        let readable_ratio = compute_readable_ratio(&text);
        let image_data_url = rendered_images.get(idx).cloned().flatten();
        pages.push(PdfPageExtract {
            page: *pnum as usize,
            text,
            readable_ratio,
            image_data_url,
            sha256_page: format!("{}#p{}", file_sha256, pnum),
        });
    }

    Ok(PdfPagesResult {
        file_sha256,
        page_count,
        pages,
        render_supported,
    })
}

#[cfg(target_os = "windows")]
fn render_pdf_pages_winrt(
    bytes: &[u8],
    expected_pages: usize,
    target_long_side: u32,
) -> Result<Vec<Option<String>>, String> {
    use windows::Data::Pdf::{PdfDocument, PdfPageRenderOptions};
    use windows::Storage::Streams::{DataReader, DataWriter, InMemoryRandomAccessStream};
    use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};

    // 이미 다른 apartment 모드로 초기화된 스레드일 수 있으므로 RPC_E_CHANGED_MODE는 허용한다.
    unsafe {
        if let Err(e) = RoInitialize(RO_INIT_MULTITHREADED) {
            if e.code().0 != -2147417850i32 {
                // 0x80010106 == RPC_E_CHANGED_MODE
                return Err(format!("RoInitialize failed: {}", e));
            }
        }
    }

    let stream = InMemoryRandomAccessStream::new()
        .map_err(|e| format!("InMemoryRandomAccessStream::new: {}", e))?;
    let writer = DataWriter::CreateDataWriter(&stream)
        .map_err(|e| format!("DataWriter::CreateDataWriter: {}", e))?;
    writer
        .WriteBytes(bytes)
        .map_err(|e| format!("WriteBytes: {}", e))?;
    writer
        .StoreAsync()
        .map_err(|e| format!("StoreAsync: {}", e))?
        .get()
        .map_err(|e| format!("StoreAsync.get: {}", e))?;
    writer
        .FlushAsync()
        .map_err(|e| format!("FlushAsync: {}", e))?
        .get()
        .map_err(|e| format!("FlushAsync.get: {}", e))?;
    let _ = writer.DetachStream();
    stream.Seek(0).map_err(|e| format!("Seek(0): {}", e))?;

    let doc = PdfDocument::LoadFromStreamAsync(&stream)
        .map_err(|e| format!("PdfDocument::LoadFromStreamAsync: {}", e))?
        .get()
        .map_err(|e| format!("PdfDocument::LoadFromStreamAsync.get: {}", e))?;

    let count = doc
        .PageCount()
        .map_err(|e| format!("PageCount: {}", e))? as usize;
    let total = count.min(expected_pages);
    let mut results = Vec::with_capacity(expected_pages);

    for i in 0..total {
        let page = match doc.GetPage(i as u32) {
            Ok(p) => p,
            Err(_) => {
                results.push(None);
                continue;
            }
        };
        let size = page.Size().ok();
        let (dest_w, dest_h) = if let Some(sz) = size {
            let w = sz.Width.max(1.0) as f64;
            let h = sz.Height.max(1.0) as f64;
            if w >= h {
                let dh = ((target_long_side as f64) * h / w).round() as u32;
                (target_long_side, dh.clamp(200, target_long_side))
            } else {
                let dw = ((target_long_side as f64) * w / h).round() as u32;
                (dw.clamp(200, target_long_side), target_long_side)
            }
        } else {
            (target_long_side, target_long_side)
        };

        let rendered = (|| -> Result<String, String> {
            let opts = PdfPageRenderOptions::new()
                .map_err(|e| format!("PdfPageRenderOptions::new: {}", e))?;
            opts.SetDestinationWidth(dest_w)
                .map_err(|e| format!("SetDestinationWidth: {}", e))?;
            opts.SetDestinationHeight(dest_h)
                .map_err(|e| format!("SetDestinationHeight: {}", e))?;

            let out_stream = InMemoryRandomAccessStream::new()
                .map_err(|e| format!("out InMemoryRandomAccessStream: {}", e))?;
            page.RenderWithOptionsToStreamAsync(&out_stream, &opts)
                .map_err(|e| format!("RenderWithOptionsToStreamAsync: {}", e))?
                .get()
                .map_err(|e| format!("RenderWithOptionsToStreamAsync.get: {}", e))?;
            out_stream
                .Seek(0)
                .map_err(|e| format!("out Seek(0): {}", e))?;
            let out_size = out_stream
                .Size()
                .map_err(|e| format!("out Size: {}", e))? as usize;
            if out_size == 0 {
                return Err("empty rendered stream".to_string());
            }
            let reader = DataReader::CreateDataReader(&out_stream)
                .map_err(|e| format!("DataReader: {}", e))?;
            reader
                .LoadAsync(out_size as u32)
                .map_err(|e| format!("LoadAsync: {}", e))?
                .get()
                .map_err(|e| format!("LoadAsync.get: {}", e))?;
            let mut png_bytes = vec![0u8; out_size];
            reader
                .ReadBytes(&mut png_bytes)
                .map_err(|e| format!("ReadBytes: {}", e))?;
            Ok(format!("data:image/png;base64,{}", B64.encode(&png_bytes)))
        })();

        results.push(rendered.ok());
    }

    while results.len() < expected_pages {
        results.push(None);
    }
    Ok(results)
}

#[cfg(not(target_os = "windows"))]
fn render_pdf_pages_winrt(
    _bytes: &[u8],
    expected_pages: usize,
    _target_long_side: u32,
) -> Result<Vec<Option<String>>, String> {
    Ok(vec![None; expected_pages])
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::content::{Content, Operation};
    use lopdf::{dictionary, Object, Stream};

    /// 테스트용 N페이지 합성 PDF 바이트를 생성한다 (실제 개인정보/영수증 없음).
    fn build_synthetic_pdf(page_texts: &[&str]) -> Vec<u8> {
        let mut doc = lopdf::Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        let resources_id = doc.add_object(dictionary! {
            "Font" => dictionary! {
                "F1" => font_id,
            },
        });

        let mut kids: Vec<Object> = Vec::with_capacity(page_texts.len());
        for text in page_texts {
            let content = Content {
                operations: vec![
                    Operation::new("BT", vec![]),
                    Operation::new("Tf", vec!["F1".into(), 12.into()]),
                    Operation::new("Td", vec![50.into(), 750.into()]),
                    Operation::new("Tj", vec![Object::string_literal(*text)]),
                    Operation::new("ET", vec![]),
                ],
            };
            let content_id = doc.add_object(Stream::new(dictionary! {}, content.encode().unwrap()));
            let page_id = doc.add_object(dictionary! {
                "Type" => "Page",
                "Parent" => pages_id,
                "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
                "Contents" => content_id,
                "Resources" => resources_id,
            });
            kids.push(page_id.into());
        }

        let pages = dictionary! {
            "Type" => "Pages",
            "Kids" => kids,
            "Count" => page_texts.len() as i64,
        };
        doc.objects.insert(pages_id, Object::Dictionary(pages));
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);
        doc.compress();

        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    #[test]
    fn extracts_3_page_synthetic_pdf_with_text_and_png() {
        let pdf_bytes = build_synthetic_pdf(&[
            "Page 1: Safety Inspection Receipt 2026-04-01 Amount 150000",
            "Page 2: Safety Training Record 2026-04-02 Attendees 12",
            "Page 3: PPE Purchase Invoice 2026-04-03 Helmet 10ea",
        ]);
        let res = extract_pdf_pages_from_bytes(&pdf_bytes).expect("3-page PDF should parse");
        assert_eq!(res.page_count, 3);
        assert_eq!(res.pages.len(), 3);
        assert!(res.render_supported, "WinRT PdfDocument render should succeed on Windows");
        for (idx, p) in res.pages.iter().enumerate() {
            assert_eq!(p.page, idx + 1);
            assert!(p.text.contains(&format!("Page {}", idx + 1)));
            assert!(p.readable_ratio > 0.8);
            assert_eq!(p.sha256_page, format!("{}#p{}", res.file_sha256, idx + 1));
            let img = p
                .image_data_url
                .as_ref()
                .expect("rendered PNG data URL should exist");
            assert!(img.starts_with("data:image/png;base64,"));
        }
    }

    #[test]
    fn rejects_over_20_pages() {
        let labels: Vec<String> = (1..=21).map(|i| format!("Synthetic page {}", i)).collect();
        let refs: Vec<&str> = labels.iter().map(|s| s.as_str()).collect();
        let pdf_bytes = build_synthetic_pdf(&refs);
        let err = extract_pdf_pages_from_bytes(&pdf_bytes).unwrap_err();
        assert!(err.contains("20"), "unexpected error: {}", err);
    }

    #[test]
    fn rejects_corrupt_bytes() {
        let err = extract_pdf_pages_from_bytes(b"not a valid pdf file").unwrap_err();
        assert!(err.contains("PDF"), "unexpected error: {}", err);
    }

    #[test]
    fn computes_readable_ratio_accurately() {
        assert!((compute_readable_ratio("안전관리비 150,000원 (2026-04)") - 1.0).abs() < 0.01);
        assert!(compute_readable_ratio("\u{0001}\u{0002}\u{FFFD}\u{FFFD}") < 0.1);
        assert_eq!(compute_readable_ratio("   \n\t "), 0.0);
    }

    #[test]
    fn renders_with_custom_max_side_2400_and_keeps_default_1600() {
        let pdf_bytes = build_synthetic_pdf(&["A4 Evidence Page 1"]);
        let def_res = extract_pdf_pages_from_bytes_with_width(&pdf_bytes, None).unwrap();
        let b64_def = def_res.pages[0]
            .image_data_url
            .as_ref()
            .unwrap()
            .strip_prefix("data:image/png;base64,")
            .unwrap();
        let raw_def = B64.decode(b64_def).unwrap();
        let img_def = image::load_from_memory(&raw_def).unwrap();
        assert_eq!(img_def.width().max(img_def.height()), 1600);

        let hi_res = extract_pdf_pages_from_bytes_with_width(&pdf_bytes, Some(2400)).unwrap();
        let b64_hi = hi_res.pages[0]
            .image_data_url
            .as_ref()
            .unwrap()
            .strip_prefix("data:image/png;base64,")
            .unwrap();
        let raw_hi = B64.decode(b64_hi).unwrap();
        let img_hi = image::load_from_memory(&raw_hi).unwrap();
        assert_eq!(img_hi.width().max(img_hi.height()), 2400);
    }
}
