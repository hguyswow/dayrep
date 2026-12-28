use super::db::open_readonly;
use super::domain::categories::GAPJI_CATEGORIES;
use super::domain::photodate::format_photo_date;
use super::photos::{apply_exif_orientation, check_dimensions_and_decode, extract_exif_meta};
use super::repo::{api_err, fetch_month_dict, insert_item_in_conn, open_ready_db};
use crate::ai::{ai_generate_with_images, ai_generate_with_secrets, AiImagePart, AiOptions};
use crate::storage::redact_secrets;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::GenericImageView;
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_AI_IMAGE_BYTES: usize = 20 * 1024 * 1024;
const AI_ALLOWED_EXTS: &[&str] = &["jpg", "jpeg", "png", "webp", "bmp"];

/// 표준 FIPS 180-4 SHA-256 구현 (새 크레이트 의존성 없이 16진수 소문자 해시 반환)
pub fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = data.to_vec();
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in padded.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            let j = i * 4;
            w[i] = u32::from_be_bytes([chunk[j], chunk[j + 1], chunk[j + 2], chunk[j + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = String::with_capacity(64);
    for word in h {
        out.push_str(&format!("{:08x}", word));
    }
    out
}

fn cat_name(id: i64) -> &'static str {
    GAPJI_CATEGORIES
        .iter()
        .find(|(cid, _)| *cid == id)
        .map(|(_, name)| *name)
        .unwrap_or("")
}

pub fn build_system_prompt() -> String {
    format!(
        r#"당신은 건설현장 산업안전보건관리비 정산 전문가입니다.
입력된 자료(영수증/거래명세서/세금계산서/카드내역/현장사진)를 분석하여 반드시 유효한 JSON 객체만 출력하세요.

[9개 항목 분류 기준]
1. {c1}: 안전관리자·보건관리자 인건비, 각종 업무수당
2. {c2}: 안전시설비(안전망, 추락방지망, 안전난간, 안전로프, 개구부 덮개, 안전표지판 등)
3. {c3}: 개인보호구 및 안전장구(안전화, 안전모, 안전대, 안전장화, 보안경, 신호수 용품 등)
4. {c4}: 안전진단비 등
5. {c5}: 안전보건교육 및 행사비(안전교육 교재, 현수막, 행사비 등)
6. {c6}: 근로자 건강장해 예방비(근로자 쉼터, 휴게시설, 생수/음료, 건강진단 등)
7. {c7}: 건설재해예방 기술지도비
8. {c8}: 본사사용비
9. {c9}: 위험성 평가 등에 따른 소요비용

[중요 금액 규칙]
- 을지 행의 supply_amount 는 **공급가액(부가세 제외, 정수 원)** 입니다.
- 증빙의 total_with_vat 는 **부가세 포함 총액(정수 원)** 입니다.
- 영수증에 부가세 포함 금액만 적혀 있다면 1.1로 나눈 반올림 정수를 supply_amount 로, 총액을 total_with_vat 로 넣으세요.

[Few-shot 예시]
예시 1 (영수증):
{{"kind":"receipt","vendor":"지벤안전","date":"2026-10-02","total_with_vat":132000,"lines":[{{"description":"안전화(지벤185)","qty":1,"unit_price":120000,"supply_amount":120000,"category":3,"confidence":0.98}}],"notes":""}}

예시 2 (영수증):
{{"kind":"receipt","vendor":"대성안전","date":"2026-10-06","total_with_vat":123200,"lines":[{{"description":"안전망(러셀망) 청1.5","qty":4,"unit_price":28000,"supply_amount":112000,"category":2,"confidence":0.95}}],"notes":""}}

예시 3 (현장 사진):
{{"kind":"site_photo","content":"안전화(지벤185) 구입","location":"감리단사무실","category_hint":3}}

[출력 스키마]
- 영수증/명세서/표: {{"kind":"receipt","vendor":"string","date":"YYYY-MM-DD","total_with_vat":int,"lines":[{{"description":"string","qty":number,"unit_price":int,"supply_amount":int,"category":1~9,"confidence":0~1}}],"notes":"string"}}
- 현장 사진: {{"kind":"site_photo","content":"string","location":"string","category_hint":1~9}}"#,
        c1 = cat_name(1),
        c2 = cat_name(2),
        c3 = cat_name(3),
        c4 = cat_name(4),
        c5 = cat_name(5),
        c6 = cat_name(6),
        c7 = cat_name(7),
        c8 = cat_name(8),
        c9 = cat_name(9),
    )
}

pub fn strip_code_fences(text: &str) -> String {
    let s = text.trim();
    if let Some(rest) = s.strip_prefix("```") {
        let rest = rest
            .strip_prefix("json")
            .or_else(|| rest.strip_prefix("JSON"))
            .unwrap_or(rest);
        let rest = rest.trim_start_matches(|c| c == '\r' || c == '\n' || c == ' ');
        if let Some(body) = rest.strip_suffix("```") {
            return body.trim().to_string();
        }
    }
    s.to_string()
}

fn val_to_f64(v: &Value, default: f64) -> f64 {
    if let Some(f) = v.as_f64() {
        if f.is_finite() {
            return f;
        }
    }
    if let Some(s) = v.as_str() {
        let cleaned: String = s.chars().filter(|c| *c != ',' && !c.is_whitespace()).collect();
        if let Ok(f) = cleaned.parse::<f64>() {
            if f.is_finite() {
                return f;
            }
        }
    }
    default
}

fn val_to_i64(v: &Value, default: i64) -> i64 {
    if let Some(i) = v.as_i64() {
        return i;
    }
    if let Some(f) = v.as_f64() {
        if f.is_finite() {
            return f.round() as i64;
        }
    }
    if let Some(s) = v.as_str() {
        let cleaned: String = s
            .chars()
            .filter(|c| c.is_ascii_digit() || *c == '-' || *c == '.')
            .collect();
        if let Ok(f) = cleaned.parse::<f64>() {
            if f.is_finite() {
                return f.round() as i64;
            }
        }
    }
    default
}

pub fn parse_and_validate_ai_json(raw_text: &str) -> Result<Value, String> {
    let cleaned = strip_code_fences(raw_text);
    let mut data: Value = serde_json::from_str(&cleaned)
        .map_err(|e| format!("JSON 파싱 실패: {}", e))?;
    let obj = data
        .as_object_mut()
        .ok_or_else(|| "응답 JSON이 객체(dict)가 아닙니다.".to_string())?;

    let kind = match obj.get("kind").and_then(|v| v.as_str()) {
        Some("receipt") => "receipt".to_string(),
        Some("site_photo") => "site_photo".to_string(),
        _ => {
            if obj.get("lines").and_then(|v| v.as_array()).is_some() {
                obj.insert("kind".to_string(), json!("receipt"));
                "receipt".to_string()
            } else if obj.contains_key("content") {
                obj.insert("kind".to_string(), json!("site_photo"));
                "site_photo".to_string()
            } else {
                return Err("응답 JSON에 유효한 kind('receipt' 또는 'site_photo')가 없습니다.".to_string());
            }
        }
    };

    if kind == "receipt" {
        let lines = obj
            .get_mut("lines")
            .and_then(|v| v.as_array_mut())
            .ok_or_else(|| "receipt 응답에 lines 배열이 없습니다.".to_string())?;
        for ln_val in lines.iter_mut() {
            let ln = ln_val
                .as_object_mut()
                .ok_or_else(|| "lines 항목이 객체가 아닙니다.".to_string())?;
            let cat = val_to_i64(ln.get("category").unwrap_or(&Value::Null), 2);
            let norm_cat = if (1..=9).contains(&cat) { cat } else { 2 };
            ln.insert("category".to_string(), json!(norm_cat));

            let mut qty = val_to_f64(ln.get("qty").unwrap_or(&Value::Null), 1.0);
            if qty <= 0.0 {
                qty = 1.0;
            }
            ln.insert("qty".to_string(), json!(qty));

            let unit_price = val_to_i64(ln.get("unit_price").unwrap_or(&Value::Null), 0).max(0);
            ln.insert("unit_price".to_string(), json!(unit_price));

            let supply_amount = val_to_i64(ln.get("supply_amount").unwrap_or(&Value::Null), 0).max(0);
            ln.insert("supply_amount".to_string(), json!(supply_amount));

            let conf = val_to_f64(ln.get("confidence").unwrap_or(&Value::Null), 0.8).clamp(0.0, 1.0);
            ln.insert("confidence".to_string(), json!(conf));
        }
        let tot = val_to_i64(obj.get("total_with_vat").unwrap_or(&Value::Null), 0).max(0);
        obj.insert("total_with_vat".to_string(), json!(tot));
    } else {
        let content = obj
            .get("content")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let location = obj
            .get("location")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        obj.insert("content".to_string(), json!(content));
        obj.insert("location".to_string(), json!(location));
        if let Some(ch) = obj.get("category_hint") {
            let c = val_to_i64(ch, 2);
            let norm = if (1..=9).contains(&c) { c } else { 2 };
            obj.insert("category_hint".to_string(), json!(norm));
        }
    }

    Ok(data)
}

fn format_comma_int(n: i64) -> String {
    let digits = n.abs().to_string();
    let mut out = String::new();
    for (idx, ch) in digits.chars().rev().enumerate() {
        if idx > 0 && idx % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    let rev: String = out.chars().rev().collect();
    if n < 0 { format!("-{}", rev) } else { rev }
}

pub fn apply_math_and_date_warnings(
    parsed: &mut Value,
    month_ym: &str,
    base_warnings: &[String],
) -> Vec<String> {
    let mut warnings = base_warnings.to_vec();
    if parsed.get("kind").and_then(|v| v.as_str()) != Some("receipt") {
        return warnings;
    }

    let date_str = parsed
        .get("date")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if !date_str.is_empty() && !month_ym.is_empty() && !date_str.starts_with(month_ym) {
        warnings.push(format!("해당 월({}) 외 날짜입니다: {}", month_ym, date_str));
    }

    let mut sum_supply: i64 = 0;
    if let Some(lines) = parsed.get_mut("lines").and_then(|v| v.as_array_mut()) {
        for ln_val in lines.iter_mut() {
            if let Some(ln) = ln_val.as_object_mut() {
                let qty = ln.get("qty").and_then(|v| v.as_f64()).unwrap_or(1.0);
                let up = ln.get("unit_price").and_then(|v| v.as_i64()).unwrap_or(0);
                let sup = ln.get("supply_amount").and_then(|v| v.as_i64()).unwrap_or(0);
                sum_supply += sup;
                let mut ln_warn: Vec<String> = Vec::new();
                if ((qty * up as f64).round() - sup as f64).abs() > 1.0 {
                    ln_warn.push("수량×단가 ≠ 공급가".to_string());
                }
                ln.insert("warnings".to_string(), json!(ln_warn));
            }
        }
    }

    let tot_vat = parsed
        .get("total_with_vat")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    if tot_vat > 0 && sum_supply > 0 {
        let expected_vat_total = (sum_supply as f64) * 1.1;
        let diff_ratio = (expected_vat_total - tot_vat as f64).abs() / (tot_vat as f64);
        if diff_ratio > 0.01 {
            warnings.push(format!(
                "공급가 합계×1.1({})과 부가세포함 총액({})이 다릅니다",
                format_comma_int(expected_vat_total.round() as i64),
                format_comma_int(tot_vat)
            ));
        }
    }

    warnings
}

fn extract_data_url_mime_ext(data_b64: &str) -> Option<&'static str> {
    let head = data_b64.trim_start();
    let prefix = head.get(..head.find("base64,").unwrap_or(0))?;
    let lower = prefix.to_ascii_lowercase();
    if lower.contains("image/png") {
        Some("png")
    } else if lower.contains("image/jpeg") || lower.contains("image/jpg") {
        Some("jpg")
    } else if lower.contains("image/webp") {
        Some("webp")
    } else if lower.contains("image/bmp") {
        Some("bmp")
    } else {
        None
    }
}

fn sanitize_ext(file_name: &str) -> Result<String, String> {
    sanitize_ext_with_mime(file_name, None)
}

fn sanitize_ext_with_mime(file_name: &str, mime_ext: Option<&str>) -> Result<String, String> {
    let ext = Path::new(file_name)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !ext.is_empty() && AI_ALLOWED_EXTS.contains(&ext.as_str()) {
        return Ok(ext);
    }
    if let Some(m) = mime_ext {
        if AI_ALLOWED_EXTS.contains(&m) {
            return Ok(m.to_string());
        }
    }
    Err(api_err(
        400,
        "이미지 파일(JPG, PNG, WEBP, BMP)만 분석할 수 있습니다.",
    ))
}

pub fn preprocess_ai_image(
    file_name: &str,
    raw_bytes: &[u8],
    hint_kind: &str,
    month_ym: &str,
) -> Result<(AiImagePart, String, String), String> {
    preprocess_ai_image_with_mime(file_name, raw_bytes, hint_kind, month_ym, None)
}

pub fn preprocess_ai_image_with_mime(
    file_name: &str,
    raw_bytes: &[u8],
    hint_kind: &str,
    month_ym: &str,
    mime_ext: Option<&str>,
) -> Result<(AiImagePart, String, String), String> {
    if raw_bytes.is_empty() {
        return Err(api_err(400, "빈 이미지 파일입니다."));
    }
    if raw_bytes.len() > MAX_AI_IMAGE_BYTES {
        return Err(api_err(400, "이미지 파일 크기는 20MB를 초과할 수 없습니다."));
    }
    let _ext = sanitize_ext_with_mime(file_name, mime_ext)?;
    let exif_meta = extract_exif_meta(raw_bytes);
    let mut img = check_dimensions_and_decode(raw_bytes)?;
    img = apply_exif_orientation(img, exif_meta.orientation);

    let (w, h) = img.dimensions();
    if w > 2000 || h > 2000 {
        let scale = 2000.0 / (w.max(h) as f64);
        let nw = ((w as f64) * scale).round().max(1.0) as u32;
        let nh = ((h as f64) * scale).round().max(1.0) as u32;
        img = img.resize(nw, nh, FilterType::Lanczos3);
    }

    let rgb = img.into_rgb8();
    let mut out = Vec::new();
    let mut enc = JpegEncoder::new_with_quality(&mut out, 88);
    enc.encode_image(&rgb)
        .map_err(|e| api_err(500, format!("AI 이미지 JPEG 인코딩 실패: {}", e)))?;

    let safe_name = Path::new(file_name)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "image.jpg".to_string());
    let kind = if hint_kind == "site_photo" {
        "site_photo"
    } else {
        "receipt"
    };
    let prompt_hint = if kind == "site_photo" {
        "현장 사진(site_photo)"
    } else {
        "영수증/거래명세서(receipt)"
    };
    let user_text = format!(
        "대상 월: {}\n첨부된 이미지를 {} 기준으로 분석하여 JSON으로 반환하세요.",
        month_ym, prompt_hint
    );

    Ok((
        AiImagePart {
            mime: "image/jpeg".to_string(),
            bytes: out,
        },
        user_text,
        safe_name,
    ))
}

pub async fn analyze_month_image(
    data_dir: &Path,
    month_id: i64,
    file_name: &str,
    data_b64: &str,
    hint_kind: &str,
    engine: &str,
    options: &AiOptions,
    secrets: &BTreeMap<String, String>,
) -> Result<Value, String> {
    analyze_month_evidence(
        data_dir,
        month_id,
        file_name,
        data_b64,
        hint_kind,
        engine,
        options,
        secrets,
        None,
        None,
    )
    .await
}

pub async fn analyze_month_evidence(
    data_dir: &Path,
    month_id: i64,
    file_name: &str,
    data_b64: &str,
    hint_kind: &str,
    engine: &str,
    options: &AiOptions,
    secrets: &BTreeMap<String, String>,
    text_content: Option<&str>,
    sha256_key: Option<&str>,
) -> Result<Value, String> {
    let db_file = super::db_path(data_dir);
    if !db_file.is_file() {
        return Err(api_err(404, "월을 찾을 수 없습니다."));
    }
    let (site_id, ym): (i64, String) = {
        let conn = open_readonly(&db_file)?;
        conn.query_row(
            "SELECT site_id, ym FROM months WHERE id = ?1",
            params![month_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| api_err(500, format!("월 조회 실패: {}", e)))?
        .ok_or_else(|| api_err(404, "월을 찾을 수 없습니다."))?
    };

    let trimmed_text = text_content.map(|s| s.trim()).filter(|s| !s.is_empty());
    let custom_sha = sha256_key.map(|s| s.trim()).filter(|s| !s.is_empty());

    let (img_part_opt, base_user_text, safe_name, sha256) = if let Some(txt) = trimmed_text {
        let safe_name = Path::new(file_name)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("document.pdf")
            .to_string();
        let computed_sha = custom_sha
            .map(str::to_string)
            .unwrap_or_else(|| sha256_hex(txt.as_bytes()));
        let hint_label = match hint_kind {
            "site_photo" => "현장사진/증빙(가능 시 영수증 항목 판별)",
            _ => "영수증/거래명세서/증빙문서",
        };
        let prompt = format!(
            "대상 연월: {}\n힌트: {}\n아래 PDF 페이지에서 추출한 텍스트를 분석하여 JSON 스키마에 맞게 추출하세요.\n\n[추출 텍스트]\n{}",
            ym, hint_label, txt
        );
        (None, prompt, safe_name, computed_sha)
    } else {
        let clean_b64 = data_b64
            .split_once("base64,")
            .map(|(_, b)| b)
            .unwrap_or(data_b64)
            .trim();
        let raw_bytes = STANDARD
            .decode(clean_b64)
            .map_err(|e| api_err(400, format!("base64 디코딩 실패: {}", e)))?;

        let computed_sha = custom_sha
            .map(str::to_string)
            .unwrap_or_else(|| sha256_hex(&raw_bytes));
        let mime_ext = extract_data_url_mime_ext(data_b64);
        let (img_part, base_user_text, safe_name) =
            preprocess_ai_image_with_mime(file_name, &raw_bytes, hint_kind, &ym, mime_ext)?;
        (Some(img_part), base_user_text, safe_name, computed_sha)
    };

    let already_applied: Option<Value> = {
        let conn = open_readonly(&db_file)?;
        conn.query_row(
            "SELECT m.ym, a.applied_at
             FROM ai_applied_files a
             LEFT JOIN months m ON m.id = a.month_id
             WHERE a.site_id = ?1 AND a.sha256 = ?2
             ORDER BY a.id DESC LIMIT 1",
            params![site_id, &sha256],
            |r| {
                Ok(json!({
                    "ym": r.get::<_, Option<String>>(0)?.unwrap_or_default(),
                    "applied_at": r.get::<_, Option<String>>(1)?.unwrap_or_default()
                }))
            },
        )
        .optional()
        .map_err(|e| api_err(500, format!("중복 이력 조회 실패: {}", e)))?
    };

    let system_prompt = build_system_prompt();
    let secret_vals: Vec<&str> = secrets.values().map(String::as_str).collect();

    let mut parsed: Option<Value> = None;
    let mut last_parse_err: Option<String> = None;

    for attempt in 0..2 {
        let prompt_to_send = if attempt == 1 {
            if let Some(ref pe) = last_parse_err {
                format!(
                    "{}\n\n[이전 응답 JSON 파싱 오류: {}. 반드시 스키마에 맞는 순수 JSON만 다시 출력하세요.]",
                    base_user_text, pe
                )
            } else {
                base_user_text.clone()
            }
        } else {
            base_user_text.clone()
        };

        let resp_text = if let Some(ref img_part) = img_part_opt {
            let images = [img_part.clone()];
            ai_generate_with_images(
                engine,
                &system_prompt,
                &prompt_to_send,
                &images,
                options,
                secrets,
            )
            .await
            .map_err(|e| api_err(502, redact_secrets(&e, &secret_vals)))?
            .text
        } else {
            let combined_prompt = format!("{}\n\n{}", system_prompt, prompt_to_send);
            ai_generate_with_secrets(engine, &combined_prompt, options, secrets)
                .await
                .map_err(|e| api_err(502, redact_secrets(&e, &secret_vals)))?
                .text
        };

        match parse_and_validate_ai_json(&resp_text) {
            Ok(v) => {
                parsed = Some(v);
                break;
            }
            Err(pe) => {
                last_parse_err = Some(pe);
                if attempt == 1 {
                    return Err(api_err(
                        502,
                        format!("AI 응답 JSON 파싱 실패: {}", last_parse_err.unwrap_or_default()),
                    ));
                }
            }
        }
    }

    let mut result_val = parsed.ok_or_else(|| api_err(502, "AI 응답 파싱 실패"))?;
    let warnings = apply_math_and_date_warnings(&mut result_val, &ym, &[]);

    let mut out = json!({
        "ok": true,
        "filename": safe_name,
        "is_image": img_part_opt.is_some(),
        "sha256": sha256,
        "result": result_val,
        "warnings": warnings
    });
    if let Some(aa) = already_applied {
        out["already_applied"] = aa;
    }
    Ok(out)
}

fn save_ai_photo_file(
    data_dir: &Path,
    site_id: i64,
    ym: &str,
    file_name: &str,
    data_b64: &str,
) -> Result<(PathBuf, String, String), String> {
    let mime_ext = extract_data_url_mime_ext(data_b64);
    let ext = sanitize_ext_with_mime(file_name, mime_ext)?;
    let clean_b64 = data_b64
        .split_once("base64,")
        .map(|(_, b)| b)
        .unwrap_or(data_b64)
        .trim();
    let bytes = STANDARD
        .decode(clean_b64)
        .map_err(|e| api_err(400, format!("이미지 base64 디코딩 실패: {}", e)))?;
    if bytes.is_empty() {
        return Err(api_err(400, "빈 이미지 파일입니다."));
    }
    if bytes.len() > MAX_AI_IMAGE_BYTES {
        return Err(api_err(400, "이미지 파일 크기는 20MB를 초과할 수 없습니다."));
    }
    let exif_meta = extract_exif_meta(&bytes);
    let _ = check_dimensions_and_decode(&bytes)?;

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let rand_name = format!("ai_{}_{}.{}", std::process::id(), nanos, ext);
    let rel_dir = PathBuf::from("photos").join(site_id.to_string()).join(ym);
    let abs_dir = super::periodic_dir(data_dir).join(&rel_dir);
    std::fs::create_dir_all(&abs_dir)
        .map_err(|e| api_err(500, format!("사진 폴더 생성 실패: {}", e)))?;
    let abs_path = abs_dir.join(&rand_name);
    std::fs::write(&abs_path, &bytes)
        .map_err(|e| api_err(500, format!("사진 파일 저장 실패: {}", e)))?;
    let rel_path = format!("photos/{}/{}/{}", site_id, ym, rand_name);
    let shot_date = exif_meta.date_str.unwrap_or_default();
    Ok((abs_path, rel_path, shot_date))
}

pub fn apply_month_ai_candidates(
    data_dir: &Path,
    month_id: i64,
    payload: Value,
) -> Result<Value, String> {
    let obj = payload
        .as_object()
        .ok_or_else(|| api_err(400, "요청 형식이 올바르지 않습니다."))?;
    let conn = open_ready_db(data_dir)?;
    let month_dict = fetch_month_dict(&conn, month_id)?
        .ok_or_else(|| api_err(404, "월을 찾을 수 없습니다."))?;
    let site_id = month_dict["site_id"]
        .as_i64()
        .ok_or_else(|| api_err(404, "현장을 찾을 수 없습니다."))?;
    let ym = month_dict["ym"].as_str().unwrap_or("").to_string();

    let candidates: Vec<Value> = if let Some(arr) = obj.get("candidates").and_then(|v| v.as_array()) {
        arr.clone()
    } else {
        vec![payload.clone()]
    };
    if candidates.is_empty() {
        return Err(api_err(400, "반영할 후보가 없습니다."));
    }

    let global_force = obj.get("force").and_then(|v| v.as_bool()).unwrap_or(false);

    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|e| api_err(500, format!("트랜잭션 시작 실패: {}", e)))?;

    let mut created_files: Vec<PathBuf> = Vec::new();
    let tx_res: Result<Value, String> = (|| {
        let mut next_item_order: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM items WHERE month_id = ?1",
                params![month_id],
                |r| r.get(0),
            )
            .map_err(|e| api_err(500, e.to_string()))?;
        let mut next_site_order: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM photos WHERE month_id = ?1 AND kind = 'site'",
                params![month_id],
                |r| r.get(0),
            )
            .map_err(|e| api_err(500, e.to_string()))?;
        let mut next_ev_order: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM photos WHERE month_id = ?1 AND kind = 'evidence'",
                params![month_id],
                |r| r.get(0),
            )
            .map_err(|e| api_err(500, e.to_string()))?;

        let mut created_item_ids: Vec<i64> = Vec::new();
        let mut created_photo_ids: Vec<i64> = Vec::new();

        for cand in &candidates {
            let cobj = cand
                .as_object()
                .ok_or_else(|| api_err(400, "후보 형식이 올바르지 않습니다."))?;
            let force = cobj
                .get("force")
                .and_then(|v| v.as_bool())
                .unwrap_or(global_force);

            let sha_opt = cobj
                .get("sha256")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);

            if let Some(ref sha) = sha_opt {
                if !force {
                    let exists: Option<i64> = conn
                        .query_row(
                            "SELECT id FROM ai_applied_files WHERE site_id = ?1 AND sha256 = ?2 LIMIT 1",
                            params![site_id, sha],
                            |r| r.get(0),
                        )
                        .optional()
                        .map_err(|e| api_err(500, e.to_string()))?;
                    if exists.is_some() {
                        return Err(api_err(
                            409,
                            "이미 같은 현장에 반영된 파일입니다 (force=true 로 재반영 가능).",
                        ));
                    }
                }
            }

            let kind = cobj
                .get("kind")
                .and_then(|v| v.as_str())
                .unwrap_or("receipt");

            let mut cand_created_items = 0usize;
            let mut cand_created_photos = 0usize;

            if kind == "site_photo" {
                let b64 = cobj
                    .get("data")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| api_err(400, "현장사진 반영에는 이미지 data가 필요합니다."))?;
                let fname = cobj
                    .get("file_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("site_photo.jpg");
                let (abs_path, rel_path, shot_date) =
                    save_ai_photo_file(data_dir, site_id, &ym, fname, b64)?;
                created_files.push(abs_path);

                let sp = cobj
                    .get("site_photo")
                    .and_then(|v| v.as_object())
                    .unwrap_or(cobj);
                let location = sp.get("location").and_then(|v| v.as_str()).unwrap_or("");
                let taken_raw = sp.get("taken_date").and_then(|v| v.as_str()).unwrap_or("");
                let taken_date = format_photo_date(taken_raw);
                let content = sp.get("content").and_then(|v| v.as_str()).unwrap_or("");
                let stamp = if sp.get("stamp").and_then(|v| v.as_bool()).unwrap_or(true) {
                    1i64
                } else {
                    0i64
                };

                conn.execute(
                    "INSERT INTO photos (month_id, kind, file_path, location, taken_date, shot_date, content, amount, item_id, rotation, stamp, sort_order)
                     VALUES (?1, 'site', ?2, ?3, ?4, ?5, ?6, NULL, NULL, 0, ?7, ?8)",
                    params![month_id, rel_path, location, taken_date, shot_date, content, stamp, next_site_order],
                )
                .map_err(|e| api_err(500, format!("현장사진 등록 실패: {}", e)))?;
                created_photo_ids.push(conn.last_insert_rowid());
                next_site_order += 1;
                cand_created_photos += 1;
            } else {
                let lines = cobj
                    .get("lines")
                    .or_else(|| cobj.get("items"))
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                let mut first_item_id: Option<i64> = None;
                let mut cand_item_ids: Vec<i64> = Vec::new();

                for ln_val in &lines {
                    let ln = ln_val
                        .as_object()
                        .ok_or_else(|| api_err(400, "항목 형식이 올바르지 않습니다."))?;
                    let mut item_map = Map::new();
                    item_map.insert(
                        "category".to_string(),
                        ln.get("category").cloned().unwrap_or_else(|| json!(2)),
                    );
                    item_map.insert(
                        "used_date".to_string(),
                        ln.get("used_date")
                            .or_else(|| cobj.get("date"))
                            .cloned()
                            .unwrap_or_else(|| json!("")),
                    );
                    item_map.insert(
                        "description".to_string(),
                        ln.get("description").cloned().unwrap_or_else(|| json!("")),
                    );
                    item_map.insert(
                        "qty".to_string(),
                        ln.get("qty").cloned().unwrap_or_else(|| json!(1.0)),
                    );
                    item_map.insert(
                        "unit_price".to_string(),
                        ln.get("unit_price").cloned().unwrap_or_else(|| json!(0)),
                    );
                    let amt = ln
                        .get("amount")
                        .or_else(|| ln.get("supply_amount"))
                        .cloned()
                        .unwrap_or_else(|| json!(0));
                    item_map.insert("amount".to_string(), amt);
                    item_map.insert("sort_order".to_string(), json!(next_item_order));

                    let inserted = insert_item_in_conn(&conn, month_id, &item_map)?;
                    let iid = inserted["id"].as_i64().unwrap_or(0);
                    if first_item_id.is_none() && iid > 0 {
                        first_item_id = Some(iid);
                    }
                    if iid > 0 {
                        cand_item_ids.push(iid);
                    }
                    created_item_ids.push(iid);
                    next_item_order += 1;
                    cand_created_items += 1;
                }

                let ev_obj = cobj.get("evidence").and_then(|v| v.as_object());
                let attach_ev = ev_obj
                    .and_then(|e| e.get("attach").and_then(|v| v.as_bool()))
                    .or_else(|| cobj.get("attach_evidence").and_then(|v| v.as_bool()))
                    .unwrap_or(false);

                if attach_ev {
                    let b64 = cobj
                        .get("data")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim();
                    if !b64.is_empty() {
                        let fname = cobj
                            .get("file_name")
                            .and_then(|v| v.as_str())
                            .unwrap_or("evidence.jpg");
                        let (abs_path, rel_path, shot_date) =
                            save_ai_photo_file(data_dir, site_id, &ym, fname, b64)?;
                        created_files.push(abs_path);

                        let ev_src = ev_obj.unwrap_or(cobj);
                        let ev_date_raw = ev_src
                            .get("date")
                            .or_else(|| ev_src.get("evidence_date"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        let ev_date = format_photo_date(ev_date_raw);
                        let ev_amount: Option<i64> = ev_src
                            .get("amount")
                            .or_else(|| ev_src.get("evidence_amount"))
                            .and_then(|v| v.as_i64());
                        let ev_content = ev_src
                            .get("content")
                            .or_else(|| ev_src.get("evidence_content"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("");

                        conn.execute(
                            "INSERT INTO photos (month_id, kind, file_path, location, taken_date, shot_date, content, amount, item_id, rotation, stamp, sort_order)
                             VALUES (?1, 'evidence', ?2, '', ?3, ?4, ?5, ?6, ?7, 0, 0, ?8)",
                            params![month_id, rel_path, ev_date, shot_date, ev_content, ev_amount, first_item_id, next_ev_order],
                        )
                        .map_err(|e| api_err(500, format!("증빙사진 등록 실패: {}", e)))?;
                        let new_photo_id = conn.last_insert_rowid();
                        for iid in &cand_item_ids {
                            conn.execute(
                                "UPDATE items SET source_photo_id = ?1 WHERE id = ?2 AND month_id = ?3",
                                params![new_photo_id, iid, month_id],
                            )
                            .map_err(|e| api_err(500, format!("항목 출처 기록 실패: {}", e)))?;
                        }
                        created_photo_ids.push(new_photo_id);
                        next_ev_order += 1;
                        cand_created_photos += 1;
                    }
                }
            }

            if (cand_created_items > 0 || cand_created_photos > 0) && sha_opt.is_some() {
                let fname = cobj
                    .get("file_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                conn.execute(
                    "INSERT INTO ai_applied_files (site_id, month_id, sha256, filename)
                     VALUES (?1, ?2, ?3, ?4)",
                    params![site_id, month_id, sha_opt.unwrap(), fname],
                )
                .map_err(|e| api_err(500, format!("AI 반영 이력 기록 실패: {}", e)))?;
            }
        }

        Ok(json!({
            "status": "ok",
            "created_items": created_item_ids,
            "created_photos": created_photo_ids
        }))
    })();

    match tx_res {
        Ok(val) => {
            conn.execute_batch("COMMIT;")
                .map_err(|e| api_err(500, format!("트랜잭션 커밋 실패: {}", e)))?;
            Ok(val)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK;");
            for f in created_files {
                let _ = std::fs::remove_file(f);
            }
            Err(err)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::periodic::repo::{create_month, create_site, get_month};
    use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
    use std::io::Cursor;

    struct TestDir(PathBuf);
    impl TestDir {
        fn new(tag: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let p = std::env::temp_dir().join(format!(
                "dayrep_ai_ext_{}_{}_{}",
                tag,
                std::process::id(),
                nanos
            ));
            let _ = std::fs::remove_dir_all(&p);
            std::fs::create_dir_all(&p).unwrap();
            Self(p)
        }
    }
    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn sha256_standard_vectors() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
    }

    #[test]
    fn parser_warnings_and_category_normalization() {
        let raw = r#"```json
        {
          "date": "2026-09-28",
          "total_with_vat": "150000",
          "lines": [
            { "description": "안전모", "qty": "2", "unit_price": "50000", "supply_amount": "80000", "category": 99 }
          ]
        }
        ```"#;
        let mut parsed = parse_and_validate_ai_json(raw).unwrap();
        assert_eq!(parsed["kind"], "receipt");
        assert_eq!(parsed["lines"][0]["category"], 2);
        let warns = apply_math_and_date_warnings(&mut parsed, "2026-10", &[]);
        assert!(warns.iter().any(|w| w.contains("외 날짜")));
        assert!(warns.iter().any(|w| w.contains("공급가 합계×1.1")));
        assert_eq!(
            parsed["lines"][0]["warnings"][0],
            "수량×단가 ≠ 공급가"
        );

        let sp = parse_and_validate_ai_json(r#"{"content":"  안전난간  ","location":" 2층 ","category_hint":0}"#).unwrap();
        assert_eq!(sp["kind"], "site_photo");
        assert_eq!(sp["category_hint"], 2);
    }

    #[test]
    fn preprocess_image_resizes_and_rejects_non_image() {
        let big = RgbaImage::from_pixel(2400, 1200, Rgba([50, 100, 150, 255]));
        let mut buf = Vec::new();
        DynamicImage::ImageRgba8(big)
            .write_to(&mut Cursor::new(&mut buf), ImageFormat::Png)
            .unwrap();
        let (part, user_text, safe_name) = preprocess_ai_image("홍길동_receipt.png", &buf, "receipt", "2026-10").unwrap();
        assert_eq!(part.mime, "image/jpeg");
        assert!(user_text.contains("2026-10"));
        assert!(!user_text.contains("홍길동"));
        assert!(!user_text.contains("receipt.png"));
        assert_eq!(safe_name, "홍길동_receipt.png");
        let decoded = image::load_from_memory(&part.bytes).unwrap();
        assert!(decoded.width() <= 2000 && decoded.height() <= 2000);

        let pdf_err = preprocess_ai_image("doc.pdf", b"%PDF-1.4", "auto", "2026-10").unwrap_err();
        assert!(pdf_err.contains("400"));
    }

    #[test]
    fn apply_transaction_commits_rejects_duplicate_and_rolls_back_on_error() {
        let dir = TestDir::new("apply_tx");
        let s = create_site(&dir.0, json!({ "name": "합성AI현장", "safety_budget": 1_000_000 })).unwrap();
        let sid = s["id"].as_i64().unwrap();
        let m = create_month(&dir.0, sid, json!({ "ym": "2026-10" })).unwrap();
        let mid = m["id"].as_i64().unwrap();

        let img = RgbaImage::from_pixel(20, 20, Rgba([10, 20, 30, 255]));
        let mut buf = Vec::new();
        DynamicImage::ImageRgba8(img)
            .write_to(&mut Cursor::new(&mut buf), ImageFormat::Png)
            .unwrap();
        let b64 = STANDARD.encode(&buf);
        let sha = sha256_hex(&buf);

        // 1. 정상 apply (영수증 항목 + 증빙 첨부)
        let ok_res = apply_month_ai_candidates(
            &dir.0,
            mid,
            json!({
                "kind": "receipt",
                "file_name": "r1.png",
                "data": b64,
                "sha256": sha,
                "lines": [
                    { "category": 3, "used_date": "2026-10-02", "description": "안전화", "qty": 1, "unit_price": 120000, "amount": 120000 }
                ],
                "evidence": { "attach": true, "date": "2026-10-02", "amount": 132000, "content": "안전화 구입" }
            }),
        )
        .unwrap();
        assert_eq!(ok_res["created_items"].as_array().unwrap().len(), 1);
        assert_eq!(ok_res["created_photos"].as_array().unwrap().len(), 1);

        // 2. 동일 sha 중복 거부 (409)
        let dup_err = apply_month_ai_candidates(
            &dir.0,
            mid,
            json!({
                "kind": "receipt",
                "sha256": sha,
                "lines": [{ "category": 3, "description": "중복", "amount": 1000 }]
            }),
        )
        .unwrap_err();
        assert!(dup_err.contains("409"));

        // 3. 중간 실패(두 번째 후보의 잘못된 category 999) 시 첫 번째 후보 DB+파일 모두 롤백
        let before_files = std::fs::read_dir(crate::periodic::periodic_dir(&dir.0).join("photos").join(sid.to_string()).join("2026-10"))
            .unwrap()
            .count();
        let fail_res = apply_month_ai_candidates(
            &dir.0,
            mid,
            json!({
                "force": true,
                "candidates": [
                    {
                        "kind": "site_photo",
                        "file_name": "rollback_me.png",
                        "data": b64,
                        "location": "1공구",
                        "taken_date": "2026-10-05",
                        "content": "롤백대상"
                    },
                    {
                        "kind": "receipt",
                        "lines": [{ "category": 999, "description": "실패유발", "amount": 1000 }]
                    }
                ]
            }),
        );
        assert!(fail_res.is_err());
        let after_files = std::fs::read_dir(crate::periodic::periodic_dir(&dir.0).join("photos").join(sid.to_string()).join("2026-10"))
            .unwrap()
            .count();
        assert_eq!(before_files, after_files);
        assert_eq!(get_month(&dir.0, mid).unwrap()["items"].as_array().unwrap().len(), 1);
        assert_eq!(get_month(&dir.0, mid).unwrap()["photos"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn apply_transaction_records_source_photo_id_for_attached_evidence() {
        let dir = TestDir::new("ai_src");
        let site = create_site(&dir.0, json!({ "name": "현장B" })).unwrap();
        let sid = site["id"].as_i64().unwrap();
        let month = create_month(&dir.0, sid, json!({ "ym": "2026-10" })).unwrap();
        let mid = month["id"].as_i64().unwrap();
        let img = RgbaImage::from_pixel(20, 20, Rgba([10, 20, 30, 255]));
        let mut buf = Vec::new();
        DynamicImage::ImageRgba8(img)
            .write_to(&mut Cursor::new(&mut buf), ImageFormat::Png)
            .unwrap();
        let b64 = STANDARD.encode(&buf);

        let res = apply_month_ai_candidates(
            &dir.0,
            mid,
            json!({
                "candidates": [
                    {
                        "kind": "receipt",
                        "file_name": "r1.png",
                        "data": b64,
                        "attach_evidence": true,
                        "lines": [
                            { "category": 1, "description": "줄1", "amount": 10000 },
                            { "category": 2, "description": "줄2", "amount": 20000 }
                        ]
                    },
                    {
                        "kind": "receipt",
                        "attach_evidence": false,
                        "lines": [
                            { "category": 3, "description": "무첨부", "amount": 5000 }
                        ]
                    }
                ]
            }),
        )
        .unwrap();

        let m = get_month(&dir.0, mid).unwrap();
        let photos = m["photos"].as_array().unwrap();
        assert_eq!(photos.len(), 1);
        let photo_id = photos[0]["id"].as_i64().unwrap();
        let items = m["items"].as_array().unwrap();
        assert_eq!(items.len(), 3);
        let attached_count = items
            .iter()
            .filter(|it| it["source_photo_id"].as_i64() == Some(photo_id))
            .count();
        let unattached_count = items
            .iter()
            .filter(|it| it["source_photo_id"].is_null())
            .count();
        assert_eq!(attached_count, 2);
        assert_eq!(unattached_count, 1);
    }

    fn spawn_mock_ai_server(reply_json: String) -> (String, std::thread::JoinHandle<String>) {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let url = format!("http://127.0.0.1:{}/v1", addr.port());

        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(5)));
            let mut buf = Vec::new();
            let mut tmp = [0u8; 4096];
            let mut content_len: Option<usize> = None;
            let mut header_end: Option<usize> = None;
            loop {
                match stream.read(&mut tmp) {
                    Ok(0) => break,
                    Ok(n) => {
                        buf.extend_from_slice(&tmp[..n]);
                        if header_end.is_none() {
                            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                                header_end = Some(pos + 4);
                                let hdr = String::from_utf8_lossy(&buf[..pos]);
                                for line in hdr.lines() {
                                    if let Some((k, v)) = line.split_once(':') {
                                        if k.trim().eq_ignore_ascii_case("content-length") {
                                            content_len = v.trim().parse::<usize>().ok();
                                        }
                                    }
                                }
                            }
                        }
                        if let (Some(he), Some(cl)) = (header_end, content_len) {
                            if buf.len() >= he + cl {
                                break;
                            }
                        }
                    }
                    Err(_) => break,
                }
            }

            let body = serde_json::json!({
                "choices": [{
                    "message": { "content": reply_json }
                }]
            })
            .to_string();
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(resp.as_bytes());
            String::from_utf8_lossy(&buf).to_string()
        });

        (url, handle)
    }

    fn build_korean_tounicode_pdf(chars: &[(u16, char)]) -> Vec<u8> {
        use lopdf::content::{Content, Operation};
        use lopdf::{dictionary, Object, Stream};

        let mut doc = lopdf::Document::with_version("1.5");
        let pages_id = doc.new_object_id();

        let mut cmap_lines = String::from(
            "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n",
        );
        cmap_lines.push_str(&format!("{} beginbfchar\n", chars.len()));
        let mut hex_str = Vec::with_capacity(chars.len() * 2);
        for (cid, ch) in chars {
            cmap_lines.push_str(&format!("<{:04X}> <{:04X}>\n", cid, *ch as u32));
            hex_str.push((*cid >> 8) as u8);
            hex_str.push((*cid & 0xFF) as u8);
        }
        cmap_lines.push_str("endbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n");

        let tounicode_id = doc.add_object(Stream::new(dictionary! {}, cmap_lines.into_bytes()));
        let cid_font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "CIDFontType2",
            "BaseFont" => "MalgunGothic",
            "CIDSystemInfo" => dictionary! {
                "Registry" => Object::string_literal("Adobe"),
                "Ordering" => Object::string_literal("Identity"),
                "Supplement" => 0,
            },
        });
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type0",
            "BaseFont" => "MalgunGothic",
            "Encoding" => "Identity-H",
            "DescendantFonts" => vec![cid_font_id.into()],
            "ToUnicode" => tounicode_id,
        });
        let resources_id = doc.add_object(dictionary! {
            "Font" => dictionary! { "F1" => font_id },
        });
        let content = Content {
            operations: vec![
                Operation::new("BT", vec![]),
                Operation::new("Tf", vec!["F1".into(), 12.into()]),
                Operation::new("Td", vec![50.into(), 750.into()]),
                Operation::new("Tj", vec![Object::String(hex_str, lopdf::StringFormat::Hexadecimal)]),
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
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![page_id.into()],
                "Count" => 1,
            }),
        );
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    fn build_scanned_image_only_pdf() -> Vec<u8> {
        use lopdf::content::{Content, Operation};
        use lopdf::{dictionary, Object, Stream};

        let mut doc = lopdf::Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        // 4x4 RGB raw image XObject
        let img_pixels = vec![200u8; 4 * 4 * 3];
        let img_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => 4,
                "Height" => 4,
                "ColorSpace" => "DeviceRGB",
                "BitsPerComponent" => 8,
            },
            img_pixels,
        ));
        let resources_id = doc.add_object(dictionary! {
            "XObject" => dictionary! { "Im1" => img_id },
        });
        let content = Content {
            operations: vec![
                Operation::new("q", vec![]),
                Operation::new("cm", vec![400.into(), 0.into(), 0.into(), 400.into(), 50.into(), 200.into()]),
                Operation::new("Do", vec!["Im1".into()]),
                Operation::new("Q", vec![]),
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
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![page_id.into()],
                "Count" => 1,
            }),
        );
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    #[test]
    fn pdf_text_receipt_korean_e2e_with_mock_ai() {
        let dir = TestDir::new("pdf_text_kor");
        let s = create_site(&dir.0, json!({ "name": "합성PDF현장1", "safety_budget": 1_000_000 })).unwrap();
        let sid = s["id"].as_i64().unwrap();
        let m = create_month(&dir.0, sid, json!({ "ym": "2026-04" })).unwrap();
        let mid = m["id"].as_i64().unwrap();

        let sample = "안전관리비영수증거래처테스트상사합계금액165000원부가세15000원공급가150000원품목안전모10개";
        let pairs: Vec<(u16, char)> = sample
            .chars()
            .enumerate()
            .map(|(i, c)| ((i as u16) + 1, c))
            .collect();
        let pdf_bytes = build_korean_tounicode_pdf(&pairs);
        let extracted = super::super::pdf_extract::extract_pdf_pages_from_bytes(&pdf_bytes)
            .expect("korean electronic PDF should extract");
        assert_eq!(extracted.page_count, 1);
        let p = &extracted.pages[0];
        assert!(
            p.text.chars().filter(|c| !c.is_whitespace()).count() >= 40,
            "extracted korean text too short: {}",
            p.text
        );
        assert!(
            p.readable_ratio >= 0.5,
            "readable_ratio should be >= 0.5 for korean electronic PDF, got {}",
            p.readable_ratio
        );

        let reply = r#"{"kind":"receipt","vendor":"테스트상사","date":"2026-04-01","total_with_vat":165000,"lines":[{"category":3,"used_date":"2026-04-01","description":"안전모 10개","qty":10,"unit_price":15000,"supply_amount":150000}]}"#.to_string();
        let (base_url, srv) = spawn_mock_ai_server(reply);

        let opts = AiOptions {
            base_url: Some(base_url),
            model: Some("mock-text-model".to_string()),
            ..Default::default()
        };
        let secrets = BTreeMap::new();
        let rt = tokio::runtime::Runtime::new().unwrap();
        let res = rt
            .block_on(analyze_month_evidence(
                &dir.0,
                mid,
                "korean_receipt_p1.png",
                "",
                "receipt",
                "lmstudio",
                &opts,
                &secrets,
                Some(&p.text),
                Some(&p.sha256_page),
            ))
            .expect("text path analyze should succeed");

        let req_raw = srv.join().unwrap();
        assert!(req_raw.contains("mock-text-model"));
        assert_eq!(res["is_image"], false);
        assert_eq!(res["sha256"], p.sha256_page);
        assert_eq!(res["result"]["kind"], "receipt");
        assert_eq!(res["result"]["lines"][0]["description"], "안전모 10개");
    }

    #[test]
    fn pdf_scanned_image_only_e2e_with_mock_ai() {
        let dir = TestDir::new("pdf_scan_img");
        let s = create_site(&dir.0, json!({ "name": "합성PDF현장2", "safety_budget": 1_000_000 })).unwrap();
        let sid = s["id"].as_i64().unwrap();
        let m = create_month(&dir.0, sid, json!({ "ym": "2026-04" })).unwrap();
        let mid = m["id"].as_i64().unwrap();

        let pdf_bytes = build_scanned_image_only_pdf();
        let extracted = super::super::pdf_extract::extract_pdf_pages_from_bytes(&pdf_bytes)
            .expect("scanned PDF should extract");
        assert_eq!(extracted.page_count, 1);
        let p = &extracted.pages[0];
        assert!(p.text.trim().is_empty(), "scanned PDF should have no text");
        let img_url = p
            .image_data_url
            .as_ref()
            .expect("WinRT should render scanned PDF to PNG");
        assert!(img_url.starts_with("data:image/png;base64,"));

        let reply = r#"{"kind":"receipt","vendor":"스캔상사","date":"2026-04-02","total_with_vat":110000,"lines":[{"category":2,"used_date":"2026-04-02","description":"안전표지판","qty":2,"unit_price":50000,"supply_amount":100000}]}"#.to_string();
        let (base_url, srv) = spawn_mock_ai_server(reply);

        let opts = AiOptions {
            base_url: Some(base_url),
            model: Some("mock-vision-model".to_string()),
            ..Default::default()
        };
        let secrets = BTreeMap::new();
        let rt = tokio::runtime::Runtime::new().unwrap();
        // 일부러 구버전 displayName('scan.pdf (p.1)')을 넘겨도 data:image/png MIME 방어로 성공하는지 함께 검증
        let res = rt
            .block_on(analyze_month_evidence(
                &dir.0,
                mid,
                "scan.pdf (p.1)",
                img_url,
                "receipt",
                "lmstudio",
                &opts,
                &secrets,
                None,
                Some(&p.sha256_page),
            ))
            .expect("scanned PDF image path analyze should succeed");

        let req_raw = srv.join().unwrap();
        assert!(req_raw.contains("image_url"));
        assert_eq!(res["is_image"], true);
        assert_eq!(res["sha256"], p.sha256_page);
        assert_eq!(res["result"]["kind"], "receipt");
        assert_eq!(res["result"]["lines"][0]["description"], "안전표지판");
    }
}
