use super::repo::{
    api_err, open_ready_db, row_to_photo_value, safe_photo_delete_path, unlink_safe_photos,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use chrono::{DateTime, Local};
use image::{
    codecs::jpeg::JpegEncoder, imageops::FilterType, DynamicImage, GenericImageView, ImageReader,
};
use rusqlite::{params, types::Value as SqlValue, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const MAX_PHOTO_BYTES: usize = 20 * 1024 * 1024;
pub const MAX_IMAGE_DIM: u32 = 12_000;
pub const MAX_IMAGE_PIXELS: u64 = 120_000_000;
const ALLOWED_EXTS: &[&str] = &["jpg", "jpeg", "png", "webp", "bmp", "gif"];

static UNIQUE_SEQ: AtomicU64 = AtomicU64::new(1);

pub(crate) fn next_unique_hex() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let seq = UNIQUE_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    format!("{:016x}{:08x}{:08x}", nanos, pid, seq)
}

pub(crate) fn decode_base64_payload(raw: &str) -> Result<Vec<u8>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(api_err(400, "빈 파일입니다."));
    }
    let payload = if let Some(idx) = trimmed.find(";base64,") {
        &trimmed[idx + 8..]
    } else {
        trimmed
    };
    STANDARD
        .decode(payload)
        .map_err(|e| api_err(400, format!("이미지 Base64 디코딩 실패: {}", e)))
}

fn validate_photo_ext(file_name: &str) -> Result<String, String> {
    let ext = Path::new(file_name.trim())
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();
    if ext.is_empty() || !ALLOWED_EXTS.contains(&ext.as_str()) {
        return Err(api_err(
            400,
            format!(
                "지원하지 않는 이미지 확장자입니다: {}",
                if ext.is_empty() { "없음" } else { &ext }
            ),
        ));
    }
    Ok(ext)
}

fn mime_for_ext(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "gif" => "image/gif",
        _ => "application/octet-stream",
    }
}

pub(crate) fn check_dimensions_and_decode(bytes: &[u8]) -> Result<DynamicImage, String> {
    let reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| api_err(400, format!("이미지 형식 판별 실패: {}", e)))?;

    let (w, h) = reader
        .into_dimensions()
        .map_err(|e| api_err(400, format!("유효하지 않은 이미지 파일입니다: {}", e)))?;

    if w == 0 || h == 0 {
        return Err(api_err(400, "이미지 크기가 0입니다."));
    }
    if w > MAX_IMAGE_DIM || h > MAX_IMAGE_DIM || (w as u64) * (h as u64) > MAX_IMAGE_PIXELS {
        return Err(api_err(
            400,
            format!(
                "이미지 해상도가 허용 상한({}px / {}M화소)을 초과했습니다: {}x{}",
                MAX_IMAGE_DIM,
                MAX_IMAGE_PIXELS / 1_000_000,
                w,
                h
            ),
        ));
    }

    let reader2 = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| api_err(400, format!("이미지 형식 판별 실패: {}", e)))?;
    reader2
        .decode()
        .map_err(|e| api_err(400, format!("이미지 디코딩 실패: {}", e)))
}

fn parse_exif_date_str(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_matches('"');
    let bytes = trimmed.as_bytes();
    if bytes.len() < 10 {
        return None;
    }
    let y = &trimmed[0..4];
    let sep1 = bytes[4] as char;
    let m = &trimmed[5..7];
    let sep2 = bytes[7] as char;
    let d = &trimmed[8..10];
    if !matches!(sep1, ':' | '-' | '.') || !matches!(sep2, ':' | '-' | '.') {
        return None;
    }
    if !y.bytes().all(|b| b.is_ascii_digit())
        || !m.bytes().all(|b| b.is_ascii_digit())
        || !d.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let mv: u32 = m.parse().ok()?;
    let dv: u32 = d.parse().ok()?;
    if !(1..=12).contains(&mv) || !(1..=31).contains(&dv) {
        return None;
    }
    Some(format!("{}.{}.{}", y, m, d))
}

pub(crate) struct ExifMeta {
    pub(crate) date_str: Option<String>,
    pub(crate) orientation: u32,
}

pub(crate) fn extract_exif_meta(bytes: &[u8]) -> ExifMeta {
    let mut cursor = Cursor::new(bytes);
    let Ok(exif_data) = exif::Reader::new().read_from_container(&mut cursor) else {
        return ExifMeta {
            date_str: None,
            orientation: 1,
        };
    };

    let mut date_str = None;
    for tag in [
        exif::Tag::DateTimeOriginal,
        exif::Tag::DateTimeDigitized,
        exif::Tag::DateTime,
    ] {
        if let Some(field) = exif_data.get_field(tag, exif::In::PRIMARY) {
            let candidate = match &field.value {
                exif::Value::Ascii(vecs) => vecs
                    .first()
                    .and_then(|v| std::str::from_utf8(v).ok())
                    .map(|s| s.to_string()),
                _ => Some(field.display_value().to_string()),
            };
            if let Some(raw) = candidate {
                if let Some(parsed) = parse_exif_date_str(&raw) {
                    date_str = Some(parsed);
                    break;
                }
            }
        }
    }

    let orientation = exif_data
        .get_field(exif::Tag::Orientation, exif::In::PRIMARY)
        .and_then(|f| f.value.get_uint(0))
        .unwrap_or(1);

    ExifMeta {
        date_str,
        orientation,
    }
}

pub(crate) fn apply_exif_orientation(img: DynamicImage, orientation: u32) -> DynamicImage {
    match orientation {
        2 => img.fliph(),
        3 => img.rotate180(),
        4 => img.flipv(),
        5 => img.rotate90().fliph(),
        6 => img.rotate90(),
        7 => img.rotate270().fliph(),
        8 => img.rotate270(),
        _ => img,
    }
}

pub(crate) fn apply_clockwise_rotation(img: DynamicImage, rotation: i64) -> DynamicImage {
    let norm = ((rotation % 360) + 360) % 360;
    match norm {
        0 => img,
        90 => img.rotate90(),
        180 => img.rotate180(),
        270 => img.rotate270(),
        _ => img,
    }
}

fn resize_to_max_side(img: DynamicImage, max_side: u32) -> DynamicImage {
    let (w, h) = img.dimensions();
    if w <= max_side && h <= max_side {
        return img;
    }
    let scale = (max_side as f64) / (w.max(h) as f64);
    let nw = ((w as f64) * scale).round().max(1.0) as u32;
    let nh = ((h as f64) * scale).round().max(1.0) as u32;
    img.resize(nw, nh, FilterType::Lanczos3)
}

fn encode_jpeg_q85(img: DynamicImage) -> Result<Vec<u8>, String> {
    let rgb = img.into_rgb8();
    let mut out = Vec::new();
    let mut enc = JpegEncoder::new_with_quality(&mut out, 85);
    enc.encode_image(&rgb)
        .map_err(|e| api_err(500, format!("JPEG 인코딩 실패: {}", e)))?;
    Ok(out)
}

fn format_last_modified_ms(ms: i64) -> Option<String> {
    if ms <= 0 {
        return None;
    }
    DateTime::from_timestamp_millis(ms)
        .map(|dt| dt.with_timezone(&Local).format("%Y.%m.%d").to_string())
}

fn fetch_photo_by_id(conn: &Connection, pid: i64) -> Result<Option<Value>, String> {
    conn.query_row("SELECT * FROM photos WHERE id = ?1", params![pid], row_to_photo_value)
        .optional()
        .map_err(|e| api_err(500, format!("사진 조회 실패: {}", e)))
}

pub fn upload_photo(data_dir: &Path, month_id: i64, payload: Value) -> Result<Value, String> {
    let obj = payload
        .as_object()
        .ok_or_else(|| api_err(400, "요청 본문은 JSON 객체여야 합니다."))?;

    let kind = obj
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("site")
        .trim()
        .to_string();
    if kind != "site" && kind != "evidence" {
        return Err(api_err(400, "kind는 'site' 또는 'evidence'여야 합니다."));
    }

    let board_id: Option<i64> = match obj.get("board_id") {
        None | Some(Value::Null) => None,
        Some(v) => Some(
            v.as_i64()
                .ok_or_else(|| api_err(400, "board_id는 정수여야 합니다."))?,
        ),
    };

    let file_name = obj
        .get("file_name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| api_err(400, "file_name이 필요합니다."))?;
    let ext = validate_photo_ext(file_name)?;

    let raw_data = obj
        .get("data")
        .and_then(|v| v.as_str())
        .ok_or_else(|| api_err(400, "이미지 data(base64)가 필요합니다."))?;
    let bytes = decode_base64_payload(raw_data)?;
    if bytes.is_empty() {
        return Err(api_err(400, "빈 사진 파일은 업로드할 수 없습니다."));
    }
    if bytes.len() > MAX_PHOTO_BYTES {
        return Err(api_err(400, "파일 크기가 너무 큽니다. (최대 20MB)"));
    }

    // 디코딩 가능 여부 및 해상도 상한 선검사 (실패 시 디스크에 파일 남기지 않음)
    let _decoded = check_dimensions_and_decode(&bytes)?;
    let exif_meta = extract_exif_meta(&bytes);
    let last_modified_ms = obj.get("last_modified_ms").and_then(|v| v.as_i64());
    let taken_date = exif_meta
        .date_str
        .or_else(|| last_modified_ms.and_then(format_last_modified_ms))
        .unwrap_or_default();

    let mut conn = open_ready_db(data_dir)?;

    let (site_id, ym): (i64, String) = conn
        .query_row(
            "SELECT site_id, ym FROM months WHERE id = ?1",
            params![month_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| api_err(500, format!("월 조회 실패: {}", e)))?
        .ok_or_else(|| api_err(404, "월을 찾을 수 없습니다."))?;

    if let Some(bid) = board_id {
        if kind != "evidence" {
            return Err(api_err(400, "board_id는 증빙 사진(evidence)에만 지정할 수 있습니다."));
        }
        let b_month_id: Option<i64> = conn
            .query_row(
                "SELECT month_id FROM evidence_boards WHERE id = ?1",
                params![bid],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| api_err(500, format!("증빙보드 조회 실패: {}", e)))?;
        if b_month_id != Some(month_id) {
            return Err(api_err(
                400,
                "유효하지 않은 board_id이거나 다른 월의 증빙보드입니다.",
            ));
        }
    }

    let default_location: String = if kind == "site" {
        conn.query_row(
            "SELECT location FROM photos WHERE month_id = ?1 AND kind = ?2 ORDER BY sort_order DESC, id DESC LIMIT 1",
            params![month_id, kind],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()
        .map_err(|e| api_err(500, format!("이전 위치 조회 실패: {}", e)))?
        .flatten()
        .unwrap_or_default()
    } else {
        String::new()
    };

    let next_order: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM photos WHERE month_id = ?1 AND kind = ?2",
            params![month_id, kind],
            |r| r.get(0),
        )
        .map_err(|e| api_err(500, format!("정렬 순서 계산 실패: {}", e)))?;

    let periodic_dir = super::periodic_dir(data_dir);
    let save_dir = periodic_dir.join("photos").join(site_id.to_string()).join(&ym);
    std::fs::create_dir_all(&save_dir)
        .map_err(|e| api_err(500, format!("사진 폴더 생성 실패: {}", e)))?;

    let new_filename = format!("{}.{}", next_unique_hex(), ext);
    let abs_path = save_dir.join(&new_filename);
    let rel_path = format!("photos/{}/{}/{}", site_id, ym, new_filename);

    std::fs::write(&abs_path, &bytes)
        .map_err(|e| api_err(500, format!("사진 파일 저장 실패: {}", e)))?;

    let stamp_val: i64 = if kind == "site" { 1 } else { 0 };

    let tx_res = (|| -> Result<i64, String> {
        let tx = conn
            .transaction()
            .map_err(|e| api_err(500, format!("트랜잭션 시작 실패: {}", e)))?;
        tx.execute(
            "INSERT INTO photos (month_id, kind, file_path, location, taken_date, shot_date, content, amount, item_id, rotation, stamp, sort_order, board_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', NULL, NULL, 0, ?7, ?8, ?9)",
            params![
                month_id,
                kind,
                rel_path,
                default_location,
                taken_date,
                taken_date,
                stamp_val,
                next_order,
                board_id
            ],
        )
        .map_err(|e| api_err(500, format!("사진 DB 저장 실패: {}", e)))?;
        let new_id = tx.last_insert_rowid();
        tx.commit()
            .map_err(|e| api_err(500, format!("트랜잭션 커밋 실패: {}", e)))?;
        Ok(new_id)
    })();

    let new_id = match tx_res {
        Ok(id) => id,
        Err(e) => {
            let _ = std::fs::remove_file(&abs_path);
            return Err(e);
        }
    };

    fetch_photo_by_id(&conn, new_id)?
        .ok_or_else(|| api_err(500, "저장된 사진 조회에 실패했습니다."))
}

pub fn update_photo(data_dir: &Path, pid: i64, payload: Value) -> Result<Value, String> {
    let obj = payload
        .as_object()
        .ok_or_else(|| api_err(400, "요청 본문은 JSON 객체여야 합니다."))?;

    let conn = open_ready_db(data_dir)?;
    let existing = fetch_photo_by_id(&conn, pid)?
        .ok_or_else(|| api_err(404, "사진을 찾을 수 없습니다."))?;

    let month_id = existing["month_id"].as_i64().unwrap_or(0);
    let kind = existing["kind"].as_str().unwrap_or("");

    let mut sets: Vec<String> = Vec::new();
    let mut vals: Vec<SqlValue> = Vec::new();

    if let Some(v) = obj.get("location") {
        let s = v
            .as_str()
            .ok_or_else(|| api_err(400, "location은 문자열이어야 합니다."))?;
        sets.push(format!("location = ?{}", vals.len() + 1));
        vals.push(SqlValue::Text(s.to_string()));
    }
    if let Some(v) = obj.get("taken_date") {
        let s = v
            .as_str()
            .ok_or_else(|| api_err(400, "taken_date는 문자열이어야 합니다."))?;
        sets.push(format!("taken_date = ?{}", vals.len() + 1));
        vals.push(SqlValue::Text(s.to_string()));
    }
    if let Some(v) = obj.get("content") {
        let s = v
            .as_str()
            .ok_or_else(|| api_err(400, "content는 문자열이어야 합니다."))?;
        sets.push(format!("content = ?{}", vals.len() + 1));
        vals.push(SqlValue::Text(s.to_string()));
    }
    if let Some(v) = obj.get("amount") {
        sets.push(format!("amount = ?{}", vals.len() + 1));
        if v.is_null() {
            vals.push(SqlValue::Null);
        } else {
            let amt = v
                .as_i64()
                .ok_or_else(|| api_err(400, "amount는 정수여야 합니다."))?;
            if amt < 0 {
                return Err(api_err(400, "amount는 0 이상이어야 합니다."));
            }
            vals.push(SqlValue::Integer(amt));
        }
    }
    if let Some(v) = obj.get("item_id") {
        sets.push(format!("item_id = ?{}", vals.len() + 1));
        if v.is_null() {
            vals.push(SqlValue::Null);
        } else {
            let iid = v
                .as_i64()
                .ok_or_else(|| api_err(400, "item_id는 정수여야 합니다."))?;
            let item_month: Option<i64> = conn
                .query_row(
                    "SELECT month_id FROM items WHERE id = ?1",
                    params![iid],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| api_err(500, format!("항목 조회 실패: {}", e)))?;
            if item_month != Some(month_id) {
                return Err(api_err(
                    400,
                    "유효하지 않은 item_id이거나 다른 월의 항목입니다.",
                ));
            }
            vals.push(SqlValue::Integer(iid));
        }
    }
    if let Some(v) = obj.get("rotation") {
        if !v.is_null() {
            let rot = v
                .as_i64()
                .ok_or_else(|| api_err(400, "rotation은 정수여야 합니다."))?;
            let norm = ((rot % 360) + 360) % 360;
            sets.push(format!("rotation = ?{}", vals.len() + 1));
            vals.push(SqlValue::Integer(norm));
        }
    }
    if let Some(v) = obj.get("stamp") {
        if !v.is_null() {
            let st = v
                .as_i64()
                .ok_or_else(|| api_err(400, "stamp는 정수여야 합니다."))?;
            let norm = if st != 0 { 1 } else { 0 };
            sets.push(format!("stamp = ?{}", vals.len() + 1));
            vals.push(SqlValue::Integer(norm));
        }
    }
    if let Some(v) = obj.get("board_id") {
        sets.push(format!("board_id = ?{}", vals.len() + 1));
        if v.is_null() {
            vals.push(SqlValue::Null);
        } else {
            if kind != "evidence" {
                return Err(api_err(400, "board_id는 증빙 사진(evidence)에만 지정할 수 있습니다."));
            }
            let bid = v
                .as_i64()
                .ok_or_else(|| api_err(400, "board_id는 정수여야 합니다."))?;
            let b_month: Option<i64> = conn
                .query_row(
                    "SELECT month_id FROM evidence_boards WHERE id = ?1",
                    params![bid],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| api_err(500, format!("증빙보드 조회 실패: {}", e)))?;
            if b_month != Some(month_id) {
                return Err(api_err(
                    400,
                    "유효하지 않은 board_id이거나 다른 월의 증빙보드입니다.",
                ));
            }
            vals.push(SqlValue::Integer(bid));
        }
    }
    if let Some(v) = obj.get("ev_photo_id") {
        sets.push(format!("ev_photo_id = ?{}", vals.len() + 1));
        if v.is_null() {
            vals.push(SqlValue::Null);
        } else {
            if kind != "site" {
                return Err(api_err(400, "ev_photo_id는 현장 사진(site)에만 지정할 수 있습니다."));
            }
            let ev_id = v
                .as_i64()
                .ok_or_else(|| api_err(400, "ev_photo_id는 정수여야 합니다."))?;
            let ev_row: Option<(i64, String)> = conn
                .query_row(
                    "SELECT month_id, kind FROM photos WHERE id = ?1",
                    params![ev_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| api_err(500, format!("연결 대상 사진 조회 실패: {}", e)))?;
            match ev_row {
                Some((m, k)) if m == month_id && k == "evidence" => {}
                _ => {
                    return Err(api_err(
                        400,
                        "유효하지 않은 ev_photo_id입니다(같은 월의 증빙 사진이어야 합니다).",
                    ))
                }
            }
            vals.push(SqlValue::Integer(ev_id));
        }
    }

    if !sets.is_empty() {
        let sql = format!("UPDATE photos SET {} WHERE id = ?{}", sets.join(", "), vals.len() + 1);
        vals.push(SqlValue::Integer(pid));
        conn.execute(&sql, rusqlite::params_from_iter(vals))
            .map_err(|e| api_err(500, format!("사진 수정 실패: {}", e)))?;
    }

    fetch_photo_by_id(&conn, pid)?
        .ok_or_else(|| api_err(404, "사진을 찾을 수 없습니다."))
}

pub fn delete_photo(data_dir: &Path, pid: i64) -> Result<Value, String> {
    let mut conn = open_ready_db(data_dir)?;
    let (rel_path, month_id, kind): (String, i64, String) = conn
        .query_row(
            "SELECT file_path, month_id, kind FROM photos WHERE id = ?1",
            params![pid],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| api_err(500, format!("사진 조회 실패: {}", e)))?
        .ok_or_else(|| api_err(404, "사진을 찾을 수 없습니다."))?;

    let tx = conn
        .transaction()
        .map_err(|e| api_err(500, format!("트랜잭션 시작 실패: {}", e)))?;
    tx.execute("UPDATE photos SET ev_photo_id = NULL WHERE ev_photo_id = ?1", params![pid])
        .map_err(|e| api_err(500, format!("연결 해제 실패: {}", e)))?;
    let mut deleted_items: usize = 0;
    if kind == "evidence" {
        tx.execute(
            "UPDATE photos SET item_id = NULL
             WHERE month_id = ?1 AND item_id IN (SELECT id FROM items WHERE month_id = ?1 AND source_photo_id = ?2)",
            params![month_id, pid],
        )
        .map_err(|e| api_err(500, format!("연결 항목 정리 실패: {}", e)))?;
        deleted_items = tx
            .execute(
                "DELETE FROM items WHERE month_id = ?1 AND source_photo_id = ?2",
                params![month_id, pid],
            )
            .map_err(|e| api_err(500, format!("원본 증빙 항목 삭제 실패: {}", e)))?;
    }
    tx.execute("DELETE FROM photos WHERE id = ?1", params![pid])
        .map_err(|e| api_err(500, format!("사진 삭제 실패: {}", e)))?;
    tx.commit()
        .map_err(|e| api_err(500, format!("트랜잭션 커밋 실패: {}", e)))?;

    unlink_safe_photos(&super::periodic_dir(data_dir), &[rel_path]);
    Ok(json!({ "ok": true, "deleted_items": deleted_items }))
}

pub fn set_site_links(data_dir: &Path, ev_id: i64, payload: Value) -> Result<Value, String> {
    let obj = payload
        .as_object()
        .ok_or_else(|| api_err(400, "요청 본문은 JSON 객체여야 합니다."))?;
    let site_ids_val = obj
        .get("site_ids")
        .and_then(|v| v.as_array())
        .ok_or_else(|| api_err(400, "site_ids 배열이 필요합니다."))?;

    let mut site_ids: Vec<i64> = Vec::with_capacity(site_ids_val.len());
    let mut seen = HashSet::new();
    for v in site_ids_val {
        let sid = v
            .as_i64()
            .ok_or_else(|| api_err(400, "site_ids 요소는 정수여야 합니다."))?;
        if seen.insert(sid) {
            site_ids.push(sid);
        }
    }

    let mut conn = open_ready_db(data_dir)?;
    let ev_row: Option<(i64, String, String)> = conn
        .query_row(
            "SELECT month_id, kind, COALESCE(content, '') FROM photos WHERE id = ?1",
            params![ev_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| api_err(500, format!("증빙 사진 조회 실패: {}", e)))?;

    let (month_id, ev_kind, ev_content) =
        ev_row.ok_or_else(|| api_err(404, "사진을 찾을 수 없습니다."))?;
    if ev_kind != "evidence" {
        return Err(api_err(400, "대상 사진은 증빙 사진(evidence)이어야 합니다."));
    }
    let ev_content_trimmed = ev_content.trim().to_string();

    let mut found: HashMap<i64, (String, i64, String, Option<i64>)> = HashMap::new();
    for &sid in &site_ids {
        let row: Option<(String, i64, String, Option<i64>)> = conn
            .query_row(
                "SELECT kind, month_id, COALESCE(content, ''), ev_photo_id FROM photos WHERE id = ?1",
                params![sid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()
            .map_err(|e| api_err(500, format!("현장 사진 조회 실패: {}", e)))?;
        let r = row.ok_or_else(|| api_err(400, format!("현장 사진 id {}를 찾을 수 없습니다.", sid)))?;
        if r.0 != "site" || r.1 != month_id {
            return Err(api_err(
                400,
                format!("현장 사진 id {}는 같은 월의 현장 사진이 아닙니다.", sid),
            ));
        }
        found.insert(sid, r);
    }

    let tx = conn
        .transaction()
        .map_err(|e| api_err(500, format!("트랜잭션 시작 실패: {}", e)))?;

    if site_ids.is_empty() {
        tx.execute("UPDATE photos SET ev_photo_id = NULL WHERE ev_photo_id = ?1", params![ev_id])
            .map_err(|e| api_err(500, format!("연결 해제 실패: {}", e)))?;
    } else {
        let placeholders = (0..site_ids.len())
            .map(|i| format!("?{}", i + 2))
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "UPDATE photos SET ev_photo_id = NULL WHERE ev_photo_id = ?1 AND id NOT IN ({})",
            placeholders
        );
        let mut p_vals: Vec<SqlValue> = Vec::with_capacity(site_ids.len() + 1);
        p_vals.push(SqlValue::Integer(ev_id));
        for &sid in &site_ids {
            p_vals.push(SqlValue::Integer(sid));
        }
        tx.execute(&sql, rusqlite::params_from_iter(p_vals))
            .map_err(|e| api_err(500, format!("기존 연결 해제 실패: {}", e)))?;
    }

    for &sid in &site_ids {
        let (_, _, cur_content, prev_ev) = &found[&sid];
        if *prev_ev != Some(ev_id) && cur_content.trim().is_empty() && !ev_content_trimmed.is_empty() {
            tx.execute(
                "UPDATE photos SET ev_photo_id = ?1, content = ?2 WHERE id = ?3",
                params![ev_id, ev_content_trimmed, sid],
            )
            .map_err(|e| api_err(500, format!("사진 연결/내용 복사 실패: {}", e)))?;
        } else {
            tx.execute(
                "UPDATE photos SET ev_photo_id = ?1 WHERE id = ?2",
                params![ev_id, sid],
            )
            .map_err(|e| api_err(500, format!("사진 연결 실패: {}", e)))?;
        }
    }

    tx.commit()
        .map_err(|e| api_err(500, format!("트랜잭션 커밋 실패: {}", e)))?;

    let mut stmt = conn
        .prepare("SELECT id FROM photos WHERE ev_photo_id = ?1 ORDER BY sort_order ASC, id ASC")
        .map_err(|e| api_err(500, format!("연결 목록 조회 실패: {}", e)))?;
    let linked: Vec<i64> = stmt
        .query_map(params![ev_id], |r| r.get(0))
        .map_err(|e| api_err(500, format!("연결 목록 읽기 실패: {}", e)))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| api_err(500, e.to_string()))?;

    Ok(json!({ "ok": true, "linked": linked }))
}

pub fn reorder(data_dir: &Path, month_id: i64, payload: Value) -> Result<Value, String> {
    let obj = payload
        .as_object()
        .ok_or_else(|| api_err(400, "요청 본문은 JSON 객체여야 합니다."))?;
    let kind = obj
        .get("kind")
        .and_then(|v| v.as_str())
        .ok_or_else(|| api_err(400, "kind는 'site' 또는 'evidence'여야 합니다."))?;
    if kind != "site" && kind != "evidence" {
        return Err(api_err(400, "kind는 'site' 또는 'evidence'여야 합니다."));
    }
    let ids_val = obj
        .get("ids")
        .and_then(|v| v.as_array())
        .ok_or_else(|| api_err(400, "ids 배열이 필요합니다."))?;
    let mut ids: Vec<i64> = Vec::with_capacity(ids_val.len());
    for v in ids_val {
        ids.push(
            v.as_i64()
                .ok_or_else(|| api_err(400, "ids 요소는 정수여야 합니다."))?,
        );
    }

    let mut conn = open_ready_db(data_dir)?;
    let exists: Option<i64> = conn
        .query_row("SELECT id FROM months WHERE id = ?1", params![month_id], |r| r.get(0))
        .optional()
        .map_err(|e| api_err(500, format!("월 조회 실패: {}", e)))?;
    if exists.is_none() {
        return Err(api_err(404, "월을 찾을 수 없습니다."));
    }

    let tx = conn
        .transaction()
        .map_err(|e| api_err(500, format!("트랜잭션 시작 실패: {}", e)))?;
    for (idx, pid) in ids.iter().enumerate() {
        tx.execute(
            "UPDATE photos SET sort_order = ?1 WHERE id = ?2 AND month_id = ?3 AND kind = ?4",
            params![(idx + 1) as i64, pid, month_id, kind],
        )
        .map_err(|e| api_err(500, format!("정렬 순서 갱신 실패: {}", e)))?;
    }
    tx.commit()
        .map_err(|e| api_err(500, format!("트랜잭션 커밋 실패: {}", e)))?;

    Ok(json!({ "ok": true }))
}

pub fn photo_image(data_dir: &Path, pid: i64, mode: &str) -> Result<Value, String> {
    let clean_mode = if mode.trim().is_empty() { "original" } else { mode.trim() };
    if !matches!(clean_mode, "thumb" | "print" | "original") {
        return Err(api_err(400, "mode는 'thumb', 'print', 'original' 중 하나여야 합니다."));
    }

    let conn = open_ready_db(data_dir)?;
    let row: Option<(String, Option<i64>)> = conn
        .query_row(
            "SELECT file_path, rotation FROM photos WHERE id = ?1",
            params![pid],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| api_err(500, format!("사진 조회 실패: {}", e)))?;

    let (rel_path, rot_opt) = row.ok_or_else(|| api_err(404, "사진을 찾을 수 없습니다."))?;
    let rotation = ((rot_opt.unwrap_or(0) % 360) + 360) % 360;

    let periodic_dir = super::periodic_dir(data_dir);
    let abs_path = safe_photo_delete_path(&periodic_dir, &rel_path)
        .ok_or_else(|| api_err(404, "유효하지 않은 사진 경로입니다."))?;
    if !abs_path.is_file() {
        return Err(api_err(404, "이미지 파일을 찾을 수 없습니다."));
    }

    let bytes = std::fs::read(&abs_path)
        .map_err(|e| api_err(500, format!("이미지 파일 읽기 실패: {}", e)))?;

    if clean_mode == "original" && rotation == 0 {
        let ext = abs_path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("jpg");
        return Ok(json!({
            "mime": mime_for_ext(ext),
            "data": STANDARD.encode(&bytes),
        }));
    }

    let exif_meta = extract_exif_meta(&bytes);
    let mut img = check_dimensions_and_decode(&bytes)?;
    img = apply_exif_orientation(img, exif_meta.orientation);
    img = apply_clockwise_rotation(img, rotation);

    match clean_mode {
        "thumb" => img = resize_to_max_side(img, 400),
        "print" => img = resize_to_max_side(img, 1600),
        _ => {}
    }

    let jpeg_bytes = encode_jpeg_q85(img)?;
    Ok(json!({
        "mime": "image/jpeg",
        "data": STANDARD.encode(&jpeg_bytes),
    }))
}

const ORPHAN_MIN_AGE_SECS: u64 = 600;
const ORPHAN_PREVIEW_LIMIT: usize = 200;

fn normalize_photo_rel(raw: &str) -> String {
    raw.trim().replace('\\', "/")
}

fn load_referenced_photo_paths(data_dir: &Path) -> Result<HashSet<String>, String> {
    let conn = open_ready_db(data_dir)?;
    let mut stmt = conn
        .prepare("SELECT file_path FROM photos")
        .map_err(|e| api_err(500, format!("참조 사진 목록 조회 실패: {}", e)))?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| api_err(500, format!("참조 사진 목록 읽기 실패: {}", e)))?;
    let mut set = HashSet::new();
    for row in rows {
        let p = row.map_err(|e| api_err(500, format!("참조 사진 행 파싱 실패: {}", e)))?;
        let norm = normalize_photo_rel(&p);
        if !norm.is_empty() {
            set.insert(norm);
        }
    }
    Ok(set)
}

fn collect_orphan_files_recursive(
    periodic_dir: &Path,
    cur_dir: &Path,
    referenced: &HashSet<String>,
    now: SystemTime,
    min_age: Duration,
    out: &mut Vec<(String, u64, PathBuf)>,
) -> Result<(), String> {
    let entries = std::fs::read_dir(cur_dir)
        .map_err(|e| api_err(500, format!("사진 폴더 읽기 실패: {}", e)))?;
    for entry_res in entries {
        let entry = match entry_res {
            Ok(e) => e,
            Err(_) => continue,
        };
        let path = entry.path();
        let meta = match std::fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(_) => continue,
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            collect_orphan_files_recursive(periodic_dir, &path, referenced, now, min_age, out)?;
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        if !min_age.is_zero() {
            let Ok(modified) = meta.modified() else { continue; };
            let Ok(elapsed) = now.duration_since(modified) else { continue; };
            if elapsed < min_age {
                continue;
            }
        }
        let Ok(rel) = path.strip_prefix(periodic_dir) else { continue; };
        let rel_str = normalize_photo_rel(&rel.to_string_lossy());
        if referenced.contains(&rel_str) {
            continue;
        }
        let Some(safe_fp) = safe_photo_delete_path(periodic_dir, &rel_str) else {
            continue;
        };
        out.push((rel_str, meta.len(), safe_fp));
    }
    Ok(())
}

fn prune_empty_photo_subdirs(dir: &Path, photos_root: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return; };
    for entry_res in entries {
        let Ok(entry) = entry_res else { continue; };
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else { continue; };
        if !meta.file_type().is_symlink() && meta.is_dir() {
            prune_empty_photo_subdirs(&path, photos_root);
        }
    }
    if dir != photos_root {
        let is_empty = std::fs::read_dir(dir)
            .map(|mut it| it.next().is_none())
            .unwrap_or(false);
        if is_empty {
            let _ = std::fs::remove_dir(dir);
        }
    }
}

pub(crate) fn scan_orphan_photos_with_min_age(data_dir: &Path, min_age: Duration) -> Result<Value, String> {
    let referenced = load_referenced_photo_paths(data_dir)?;
    let periodic_dir = super::periodic_dir(data_dir);
    let photos_root = periodic_dir.join("photos");
    if !photos_root.is_dir() {
        return Ok(json!({ "count": 0, "total_bytes": 0, "files": [] }));
    }
    let mut found = Vec::new();
    collect_orphan_files_recursive(
        &periodic_dir,
        &photos_root,
        &referenced,
        SystemTime::now(),
        min_age,
        &mut found,
    )?;
    found.sort_by(|a, b| a.0.cmp(&b.0));
    let total_bytes: u64 = found.iter().map(|x| x.1).sum();
    let count = found.len();
    let files: Vec<Value> = found
        .into_iter()
        .take(ORPHAN_PREVIEW_LIMIT)
        .map(|(rel_path, bytes, _)| json!({ "rel_path": rel_path, "bytes": bytes }))
        .collect();
    Ok(json!({
        "count": count,
        "total_bytes": total_bytes,
        "files": files
    }))
}

pub(crate) fn delete_orphan_photos_with_min_age(data_dir: &Path, min_age: Duration) -> Result<Value, String> {
    // 호출 시점에 DB 참조 목록을 다시 조회하여 여전히 고아인 파일만 삭제한다.
    let referenced = load_referenced_photo_paths(data_dir)?;
    let periodic_dir = super::periodic_dir(data_dir);
    let photos_root = periodic_dir.join("photos");
    if !photos_root.is_dir() {
        return Ok(json!({ "deleted_count": 0, "deleted_bytes": 0 }));
    }
    let mut found = Vec::new();
    collect_orphan_files_recursive(
        &periodic_dir,
        &photos_root,
        &referenced,
        SystemTime::now(),
        min_age,
        &mut found,
    )?;
    let mut deleted_count: usize = 0;
    let mut deleted_bytes: u64 = 0;
    for (rel_path, bytes, safe_fp) in found {
        if let Some(verified) = safe_photo_delete_path(&periodic_dir, &rel_path) {
            if verified == safe_fp && verified.is_file() && std::fs::remove_file(&verified).is_ok() {
                deleted_count += 1;
                deleted_bytes += bytes;
            }
        }
    }
    prune_empty_photo_subdirs(&photos_root, &photos_root);
    Ok(json!({
        "deleted_count": deleted_count,
        "deleted_bytes": deleted_bytes
    }))
}

pub fn scan_orphan_photos(data_dir: &Path) -> Result<Value, String> {
    scan_orphan_photos_with_min_age(data_dir, Duration::from_secs(ORPHAN_MIN_AGE_SECS))
}

pub fn delete_orphan_photos(data_dir: &Path) -> Result<Value, String> {
    delete_orphan_photos_with_min_age(data_dir, Duration::from_secs(ORPHAN_MIN_AGE_SECS))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::periodic::repo::{create_month, create_site, get_month};
    use image::{ImageFormat, Rgba, RgbaImage};

    struct TestDir(std::path::PathBuf);
    impl TestDir {
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn tempdir() -> std::io::Result<TestDir> {
        let dir = std::env::temp_dir().join(format!("dayrep_photos_test_{}", next_unique_hex()));
        std::fs::create_dir_all(&dir)?;
        Ok(TestDir(dir))
    }

    fn make_synthetic_png(w: u32, h: u32) -> Vec<u8> {
        let mut img = RgbaImage::new(w, h);
        for (x, y, p) in img.enumerate_pixels_mut() {
            *p = Rgba([(x % 256) as u8, (y % 256) as u8, 128, 255]);
        }
        let mut buf = Vec::new();
        DynamicImage::ImageRgba8(img)
            .write_to(&mut Cursor::new(&mut buf), ImageFormat::Png)
            .unwrap();
        buf
    }

    fn make_synthetic_jpeg(w: u32, h: u32) -> Vec<u8> {
        let mut img = RgbaImage::new(w, h);
        for (x, y, p) in img.enumerate_pixels_mut() {
            *p = Rgba([((x * 3) % 256) as u8, ((y * 5) % 256) as u8, 200, 255]);
        }
        let mut buf = Vec::new();
        DynamicImage::ImageRgba8(img)
            .into_rgb8()
            .write_to(&mut Cursor::new(&mut buf), ImageFormat::Jpeg)
            .unwrap();
        buf
    }

    /// 최소 EXIF APP1(DateTimeOriginal + Orientation)을 포함한 합성 JPEG 생성
    fn make_jpeg_with_exif(w: u32, h: u32, date_ascii: &str, orientation: u16) -> Vec<u8> {
        let base_jpeg = make_synthetic_jpeg(w, h);
        assert!(base_jpeg.len() > 2 && base_jpeg[0] == 0xFF && base_jpeg[1] == 0xD8);

        // Little-endian TIFF header + IFD0 (Orientation + ExifIFDPointer) + ExifIFD (DateTimeOriginal)
        let mut tiff = Vec::new();
        tiff.extend_from_slice(b"II"); // little endian
        tiff.extend_from_slice(&42u16.to_le_bytes());
        tiff.extend_from_slice(&8u32.to_le_bytes()); // IFD0 offset

        // IFD0: 2 entries -> size = 2 + 2*12 + 4 = 30 -> ends at 8 + 30 = 38
        let exif_ifd_offset: u32 = 38;
        tiff.extend_from_slice(&2u16.to_le_bytes());
        // Tag 0x0112 Orientation (SHORT=3, count=1, value)
        tiff.extend_from_slice(&0x0112u16.to_le_bytes());
        tiff.extend_from_slice(&3u16.to_le_bytes());
        tiff.extend_from_slice(&1u32.to_le_bytes());
        tiff.extend_from_slice(&orientation.to_le_bytes());
        tiff.extend_from_slice(&0u16.to_le_bytes());
        // Tag 0x8769 ExifIFDPointer (LONG=4, count=1, offset)
        tiff.extend_from_slice(&0x8769u16.to_le_bytes());
        tiff.extend_from_slice(&4u16.to_le_bytes());
        tiff.extend_from_slice(&1u32.to_le_bytes());
        tiff.extend_from_slice(&exif_ifd_offset.to_le_bytes());
        // next IFD = 0
        tiff.extend_from_slice(&0u32.to_le_bytes());

        // ExifIFD at 38: 1 entry -> size = 2 + 12 + 4 = 18 -> ends at 56
        let mut date_bytes = date_ascii.as_bytes().to_vec();
        date_bytes.push(0); // NUL
        let str_offset: u32 = 56;
        tiff.extend_from_slice(&1u16.to_le_bytes());
        // Tag 0x9003 DateTimeOriginal (ASCII=2)
        tiff.extend_from_slice(&0x9003u16.to_le_bytes());
        tiff.extend_from_slice(&2u16.to_le_bytes());
        tiff.extend_from_slice(&(date_bytes.len() as u32).to_le_bytes());
        tiff.extend_from_slice(&str_offset.to_le_bytes());
        tiff.extend_from_slice(&0u32.to_le_bytes());
        tiff.extend_from_slice(&date_bytes);

        let mut app1 = Vec::new();
        app1.extend_from_slice(b"Exif\0\0");
        app1.extend_from_slice(&tiff);
        let seg_len = (app1.len() + 2) as u16;

        let mut out = Vec::new();
        out.extend_from_slice(&base_jpeg[..2]);
        out.push(0xFF);
        out.push(0xE1);
        out.extend_from_slice(&seg_len.to_be_bytes());
        out.extend_from_slice(&app1);
        out.extend_from_slice(&base_jpeg[2..]);
        out
    }

    fn setup_site_and_month(data_dir: &Path) -> (i64, i64) {
        let s = create_site(data_dir, json!({ "name": "합성현장" })).unwrap();
        let site_id = s["id"].as_i64().unwrap();
        let m = create_month(data_dir, site_id, json!({ "ym": "2026-10" })).unwrap();
        let month_id = m["id"].as_i64().unwrap();
        (site_id, month_id)
    }

    #[test]
    fn upload_validates_ext_decode_size_and_exif_and_cleans_up_on_fail() {
        let tmp = tempdir().unwrap();
        let (_site_id, month_id) = setup_site_and_month(tmp.path());

        // 1. 잘못된 확장자 거부
        let png = make_synthetic_png(40, 30);
        let err_ext = upload_photo(
            tmp.path(),
            month_id,
            json!({
                "file_name": "evil.txt",
                "data": STANDARD.encode(&png),
            }),
        )
        .unwrap_err();
        assert!(err_ext.contains("400"));

        // 2. 가짜 .jpg (텍스트 내용) -> 디코딩 실패 & 디스크에 고아 파일 없음
        let err_fake = upload_photo(
            tmp.path(),
            month_id,
            json!({
                "file_name": "../한글.JPG",
                "data": STANDARD.encode(b"not an image"),
            }),
        )
        .unwrap_err();
        assert!(err_fake.contains("400"));
        let photos_dir = super::super::periodic_dir(tmp.path()).join("photos");
        assert!(!photos_dir.exists());

        // 3. EXIF DateTimeOriginal 추출 + 원본 파일명 미사용(UUID hex)
        let jpg_exif = make_jpeg_with_exif(120, 80, "2026:10:05 14:22:10", 6);
        let p1 = upload_photo(
            tmp.path(),
            month_id,
            json!({
                "file_name": "../한글이름.JPG",
                "data": STANDARD.encode(&jpg_exif),
            }),
        )
        .unwrap();
        assert_eq!(p1["taken_date"], "2026.10.05");
        assert_eq!(p1["stamp"], 1);
        assert!(!p1["file_path"].as_str().unwrap().contains("한글이름"));
        assert!(p1["file_path"].as_str().unwrap().ends_with(".jpg"));

        // 4. location 상속 테스트
        let p1_id = p1["id"].as_i64().unwrap();
        update_photo(tmp.path(), p1_id, json!({ "location": "지상 1층" })).unwrap();
        let p2 = upload_photo(
            tmp.path(),
            month_id,
            json!({
                "file_name": "second.png",
                "data": STANDARD.encode(&png),
            }),
        )
        .unwrap();
        assert_eq!(p2["location"], "지상 1층");
        assert_eq!(p2["taken_date"], "");
        assert_eq!(p2["sort_order"], 2);
    }

    #[test]
    fn upload_rejects_oversized_dimensions_without_allocating_full_image() {
        let tmp = tempdir().unwrap();
        let (_site_id, month_id) = setup_site_and_month(tmp.path());

        // PNG IHDR만 15000 x 15000 으로 변조 + CRC32 갱신해 치수 선검사 거부 확인
        let mut png = make_synthetic_png(16, 16);
        png[16..20].copy_from_slice(&15000u32.to_be_bytes());
        png[20..24].copy_from_slice(&15000u32.to_be_bytes());
        let mut crc: u32 = 0xFFFF_FFFF;
        for &b in &png[12..29] {
            crc ^= b as u32;
            for _ in 0..8 {
                let mask = (crc & 1).wrapping_neg();
                crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
            }
        }
        png[29..33].copy_from_slice(&(!crc).to_be_bytes());

        let err = upload_photo(
            tmp.path(),
            month_id,
            json!({
                "file_name": "huge.png",
                "data": STANDARD.encode(&png),
            }),
        )
        .unwrap_err();
        assert!(err.contains("허용 상한"));
    }

    #[test]
    fn update_rotation_validation_links_reorder_and_delete() {
        let tmp = tempdir().unwrap();
        let (site_id, month_id) = setup_site_and_month(tmp.path());
        let m2 = create_month(tmp.path(), site_id, json!({ "ym": "2026-11" })).unwrap();
        let m2_id = m2["id"].as_i64().unwrap();

        let png = make_synthetic_png(60, 40);
        let s1 = upload_photo(
            tmp.path(),
            month_id,
            json!({ "kind": "site", "file_name": "s1.png", "data": STANDARD.encode(&png) }),
        )
        .unwrap();
        let s2 = upload_photo(
            tmp.path(),
            month_id,
            json!({ "kind": "site", "file_name": "s2.png", "data": STANDARD.encode(&png) }),
        )
        .unwrap();
        let ev1 = upload_photo(
            tmp.path(),
            month_id,
            json!({ "kind": "evidence", "file_name": "e1.png", "data": STANDARD.encode(&png) }),
        )
        .unwrap();
        let s1_id = s1["id"].as_i64().unwrap();
        let s2_id = s2["id"].as_i64().unwrap();
        let ev1_id = ev1["id"].as_i64().unwrap();

        // rotation 음수 정규화 & 잘못된 amount/board_id 거부
        let upd = update_photo(tmp.path(), s1_id, json!({ "rotation": -90, "stamp": 0 })).unwrap();
        assert_eq!(upd["rotation"], 270);
        assert_eq!(upd["stamp"], 0);

        assert!(update_photo(tmp.path(), ev1_id, json!({ "amount": -5 })).is_err());
        assert!(update_photo(tmp.path(), ev1_id, json!({ "board_id": 9999 })).is_err());
        assert!(update_photo(tmp.path(), s1_id, json!({ "board_id": 1 })).is_err());

        // site-links: 내용 복사 규칙 확인
        update_photo(tmp.path(), ev1_id, json!({ "content": "안전모 구입" })).unwrap();
        update_photo(tmp.path(), s2_id, json!({ "content": "기존 내용" })).unwrap();

        let link_res = set_site_links(
            tmp.path(),
            ev1_id,
            json!({ "site_ids": [s1_id, s2_id] }),
        )
        .unwrap();
        assert_eq!(link_res["linked"], json!([s1_id, s2_id]));

        let md = get_month(tmp.path(), month_id).unwrap();
        let photos = md["photos"].as_array().unwrap();
        let p_s1 = photos.iter().find(|p| p["id"] == s1_id).unwrap();
        let p_s2 = photos.iter().find(|p| p["id"] == s2_id).unwrap();
        assert_eq!(p_s1["content"], "안전모 구입");
        assert_eq!(p_s2["content"], "기존 내용");

        // reorder 스코프: 다른 월 id 로 호출해도 s1/s2 순서 불변
        reorder(tmp.path(), m2_id, json!({ "kind": "site", "ids": [s2_id, s1_id] })).unwrap();
        let md_after = get_month(tmp.path(), month_id).unwrap();
        let p_s1_after = md_after["photos"].as_array().unwrap().iter().find(|p| p["id"] == s1_id).unwrap();
        assert_eq!(p_s1_after["sort_order"], 1);

        // 같은 월 reorder
        reorder(tmp.path(), month_id, json!({ "kind": "site", "ids": [s2_id, s1_id] })).unwrap();
        let md_after2 = get_month(tmp.path(), month_id).unwrap();
        let p_s2_after = md_after2["photos"].as_array().unwrap().iter().find(|p| p["id"] == s2_id).unwrap();
        assert_eq!(p_s2_after["sort_order"], 1);

        // delete_photo: 파일 삭제 + ev_photo_id NULL
        let ev_rel = ev1["file_path"].as_str().unwrap().to_string();
        let ev_abs = super::super::periodic_dir(tmp.path()).join(&ev_rel);
        assert!(ev_abs.is_file());
        delete_photo(tmp.path(), ev1_id).unwrap();
        assert!(!ev_abs.is_file());

        let md_del = get_month(tmp.path(), month_id).unwrap();
        let p_s1_del = md_del["photos"].as_array().unwrap().iter().find(|p| p["id"] == s1_id).unwrap();
        assert!(p_s1_del["ev_photo_id"].is_null());
    }

    #[test]
    fn photo_image_modes_resize_rotate_and_reject_traversal() {
        let tmp = tempdir().unwrap();
        let (_site_id, month_id) = setup_site_and_month(tmp.path());

        // 800 x 400 합성 JPEG 업로드
        let jpg = make_synthetic_jpeg(800, 400);
        let p = upload_photo(
            tmp.path(),
            month_id,
            json!({ "file_name": "wide.jpg", "data": STANDARD.encode(&jpg) }),
        )
        .unwrap();
        let pid = p["id"].as_i64().unwrap();

        // thumb (max 400) + rotation=90 -> 세로 400, 가로 200
        update_photo(tmp.path(), pid, json!({ "rotation": 90 })).unwrap();
        let thumb = photo_image(tmp.path(), pid, "thumb").unwrap();
        assert_eq!(thumb["mime"], "image/jpeg");
        let thumb_bytes = STANDARD.decode(thumb["data"].as_str().unwrap()).unwrap();
        let thumb_dim = ImageReader::new(Cursor::new(&thumb_bytes))
            .with_guessed_format()
            .unwrap()
            .into_dimensions()
            .unwrap();
        assert_eq!(thumb_dim, (200, 400));

        // print (max 1600): 800x400 rotated 90 -> 400x800
        let pr = photo_image(tmp.path(), pid, "print").unwrap();
        let pr_bytes = STANDARD.decode(pr["data"].as_str().unwrap()).unwrap();
        let pr_dim = ImageReader::new(Cursor::new(&pr_bytes))
            .with_guessed_format()
            .unwrap()
            .into_dimensions()
            .unwrap();
        assert_eq!(pr_dim, (400, 800));

        // 경로 탈출(../) 직접 DB 주입 시 404 거부
        let conn = open_ready_db(tmp.path()).unwrap();
        conn.execute(
            "INSERT INTO photos (month_id, kind, file_path) VALUES (?1, 'site', '../outside.jpg')",
            params![month_id],
        )
        .unwrap();
        let bad_id = conn.last_insert_rowid();
        let err = photo_image(tmp.path(), bad_id, "original").unwrap_err();
        assert!(err.contains("404"));
    }

    #[test]
    fn orphan_photos_scan_and_delete_preserves_db_and_outside_dirs() {
        let tmp = tempdir().unwrap();
        let (_site_id, month_id) = setup_site_and_month(tmp.path());

        let jpg = make_synthetic_jpeg(100, 100);
        let p = upload_photo(
            tmp.path(),
            month_id,
            json!({ "file_name": "keep.jpg", "data": STANDARD.encode(&jpg) }),
        )
        .unwrap();
        let db_rel = p["file_path"].as_str().unwrap().to_string();

        let pdir = crate::periodic::periodic_dir(tmp.path());
        let orphan_sub = pdir.join("photos").join("orphan_dir");
        std::fs::create_dir_all(&orphan_sub).unwrap();
        let orphan1 = orphan_sub.join("orphan1.jpg");
        let orphan2 = pdir.join("photos").join("orphan2.png");
        std::fs::write(&orphan1, b"orphan-one").unwrap();
        std::fs::write(&orphan2, b"orphan-two-bytes").unwrap();

        // photos 밖 폴더(signatures, backups, exports)는 절대 건드리지 않음
        for d in ["signatures", "backups", "exports"] {
            let dir = pdir.join(d);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("keep.dat"), b"keep").unwrap();
        }

        // 최근 10분 이내 파일은 스캔에서 제외
        let recent_scan = scan_orphan_photos(tmp.path()).unwrap();
        assert_eq!(recent_scan["count"], 0);

        // min_age=0 으로 고아 2개만 탐지되는지 확인
        let scan = scan_orphan_photos_with_min_age(tmp.path(), Duration::from_secs(0)).unwrap();
        assert_eq!(scan["count"], 2);
        assert_eq!(scan["total_bytes"], 10 + 16);

        let del = delete_orphan_photos_with_min_age(tmp.path(), Duration::from_secs(0)).unwrap();
        assert_eq!(del["deleted_count"], 2);
        assert_eq!(del["deleted_bytes"], 26);

        assert!(!orphan1.exists());
        assert!(!orphan2.exists());
        assert!(!orphan_sub.exists());
        assert!(pdir.join(&db_rel).is_file());
        for d in ["signatures", "backups", "exports"] {
            assert!(pdir.join(d).join("keep.dat").is_file());
        }
    }

    #[test]
    fn orphan_photos_aborts_when_db_unreadable() {
        let tmp = tempdir().unwrap();
        let pdir = crate::periodic::periodic_dir(tmp.path());
        let photos_dir = pdir.join("photos");
        std::fs::create_dir_all(&photos_dir).unwrap();
        let orphan = photos_dir.join("unreferenced.jpg");
        std::fs::write(&orphan, b"abc").unwrap();

        // db_path() 경로를 디렉터리로 막아 DB 열기 실패 유도
        std::fs::create_dir_all(crate::periodic::db_path(tmp.path())).unwrap();

        assert!(scan_orphan_photos_with_min_age(tmp.path(), Duration::from_secs(0)).is_err());
        assert!(delete_orphan_photos_with_min_age(tmp.path(), Duration::from_secs(0)).is_err());
        assert!(orphan.is_file());
    }

    #[test]
    fn delete_evidence_deletes_only_source_items_and_preserves_manual_and_other_ev() {
        let tmp = tempdir().unwrap();
        let (site_id, month_id) = setup_site_and_month(tmp.path());
        let other_month = create_month(tmp.path(), site_id, json!({ "ym": "2026-11" })).unwrap();
        let other_mid = other_month["id"].as_i64().unwrap();

        let jpg = make_synthetic_jpeg(100, 100);
        let b64 = STANDARD.encode(&jpg);
        let ev1 = upload_photo(
            tmp.path(),
            month_id,
            json!({ "kind": "evidence", "file_name": "ev1.jpg", "data": b64 }),
        )
        .unwrap()["id"]
            .as_i64()
            .unwrap();
        let ev2 = upload_photo(
            tmp.path(),
            month_id,
            json!({ "kind": "evidence", "file_name": "ev2.jpg", "data": b64 }),
        )
        .unwrap()["id"]
            .as_i64()
            .unwrap();
        let site_p = upload_photo(
            tmp.path(),
            month_id,
            json!({ "kind": "site", "file_name": "site.jpg", "data": b64 }),
        )
        .unwrap()["id"]
            .as_i64()
            .unwrap();
        let other_ev = upload_photo(
            tmp.path(),
            other_mid,
            json!({ "kind": "evidence", "file_name": "other.jpg", "data": b64 }),
        )
        .unwrap()["id"]
            .as_i64()
            .unwrap();

        // 잘못된 source_photo_id 거부 (없는 ID, 현장사진 ID, 타월 증빙 ID)
        assert!(crate::periodic::repo::create_item(
            tmp.path(),
            month_id,
            json!({ "category": 2, "amount": 1000, "source_photo_id": 999999 })
        )
        .unwrap_err()
        .contains("400"));
        assert!(crate::periodic::repo::create_item(
            tmp.path(),
            month_id,
            json!({ "category": 2, "amount": 1000, "source_photo_id": site_p })
        )
        .unwrap_err()
        .contains("400"));
        assert!(crate::periodic::repo::create_item(
            tmp.path(),
            month_id,
            json!({ "category": 2, "amount": 1000, "source_photo_id": other_ev })
        )
        .unwrap_err()
        .contains("400"));

        // 수동 항목(NULL), ev1 출처 2건, ev2 출처 1건 생성
        let manual = crate::periodic::repo::create_item(
            tmp.path(),
            month_id,
            json!({ "category": 2, "description": "수동", "amount": 5000 }),
        )
        .unwrap();
        let ev1_item1 = crate::periodic::repo::create_item(
            tmp.path(),
            month_id,
            json!({ "category": 1, "description": "ev1-1", "amount": 10000, "source_photo_id": ev1 }),
        )
        .unwrap();
        let _ev1_item2 = crate::periodic::repo::create_item(
            tmp.path(),
            month_id,
            json!({ "category": 2, "description": "ev1-2", "amount": 20000, "source_photo_id": ev1 }),
        )
        .unwrap();
        let ev2_item1 = crate::periodic::repo::create_item(
            tmp.path(),
            month_id,
            json!({ "category": 3, "description": "ev2-1", "amount": 30000, "source_photo_id": ev2 }),
        )
        .unwrap();
        assert_eq!(manual["source_photo_id"], Value::Null);
        assert_eq!(ev1_item1["source_photo_id"], ev1);

        // 다른 증빙(ev2)이 실수로 ev1_item1을 item_id로 가리키던 경우도 삭제 시 item_id NULL 정리 확인
        update_photo(tmp.path(), ev2, json!({ "item_id": ev1_item1["id"] })).unwrap();

        let del_ev1 = delete_photo(tmp.path(), ev1).unwrap();
        assert_eq!(del_ev1["deleted_items"], 2);

        let m_after = get_month(tmp.path(), month_id).unwrap();
        let items_after = m_after["items"].as_array().unwrap();
        assert_eq!(items_after.len(), 2);
        let kept_ids: Vec<i64> = items_after.iter().map(|x| x["id"].as_i64().unwrap()).collect();
        assert!(kept_ids.contains(&manual["id"].as_i64().unwrap()));
        assert!(kept_ids.contains(&ev2_item1["id"].as_i64().unwrap()));

        let ev2_after = m_after["photos"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["id"].as_i64() == Some(ev2))
            .unwrap();
        assert_eq!(ev2_after["item_id"], Value::Null);

        // 현장사진 삭제는 항목을 지우지 않음
        let del_site = delete_photo(tmp.path(), site_p).unwrap();
        assert_eq!(del_site["deleted_items"], 0);
        assert_eq!(get_month(tmp.path(), month_id).unwrap()["items"].as_array().unwrap().len(), 2);
    }
}
