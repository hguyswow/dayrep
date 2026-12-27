use super::photos::{
    apply_exif_orientation, check_dimensions_and_decode, decode_base64_payload, extract_exif_meta,
    next_unique_hex,
};
use super::repo::{api_err, fetch_site_dict, open_ready_db};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use image::{
    imageops::{crop_imm, FilterType},
    DynamicImage, ImageFormat,
};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::Cursor;
use std::path::{Component, Path, PathBuf};

pub const MAX_SIGNATURE_BYTES: usize = 10 * 1024 * 1024;
const ALLOWED_SIG_EXTS: &[&str] = &["jpg", "jpeg", "png", "webp", "bmp"];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SignatureAdj {
    pub dx: f64,
    pub dy: f64,
    pub scale: f64,
    pub rot: f64,
}

impl Default for SignatureAdj {
    fn default() -> Self {
        Self {
            dx: 0.0,
            dy: 0.0,
            scale: 1.0,
            rot: 0.0,
        }
    }
}

fn round_decimals(v: f64, places: i32) -> f64 {
    let factor = 10f64.powi(places);
    (v * factor).round() / factor
}

pub fn parse_adj(val: &Value) -> Result<SignatureAdj, String> {
    if val.is_null() {
        return Ok(SignatureAdj::default());
    }
    let obj = if let Some(s) = val.as_str() {
        if s.trim().is_empty() {
            return Ok(SignatureAdj::default());
        }
        let parsed: Value = serde_json::from_str(s)
            .map_err(|e| api_err(400, format!("유효하지 않은 JSON입니다: {}", e)))?;
        parsed
            .as_object()
            .cloned()
            .ok_or_else(|| api_err(400, "조정값 객체는 JSON 객체여야 합니다."))?
    } else if let Some(o) = val.as_object() {
        o.clone()
    } else {
        return Err(api_err(400, "조정값은 JSON 객체 또는 문자열이어야 합니다."));
    };

    let get_num = |key: &str, default: f64| -> Result<f64, String> {
        match obj.get(key) {
            None | Some(Value::Null) => Ok(default),
            Some(v) => {
                let n = v
                    .as_f64()
                    .ok_or_else(|| api_err(400, format!("{} 값은 숫자여야 합니다.", key)))?;
                if !n.is_finite() {
                    return Err(api_err(400, format!("{} 값이 유효한 숫자가 아닙니다.", key)));
                }
                Ok(n)
            }
        }
    };

    let dx = round_decimals(get_num("dx", 0.0)?.clamp(-150.0, 150.0), 2);
    let dy = round_decimals(get_num("dy", 0.0)?.clamp(-150.0, 150.0), 2);
    let scale = round_decimals(get_num("scale", 1.0)?.clamp(0.3, 3.0), 4);
    let rot = round_decimals(get_num("rot", 0.0)?.clamp(-180.0, 180.0), 2);

    Ok(SignatureAdj { dx, dy, scale, rot })
}

pub fn is_default_adj(adj: &SignatureAdj) -> bool {
    adj.dx == 0.0 && adj.dy == 0.0 && adj.scale == 1.0 && adj.rot == 0.0
}

fn validate_role(role: &str) -> Result<(&'static str, &'static str), String> {
    match role.trim() {
        "safety" => Ok(("sig_safety", "sig_safety_adj")),
        "site" => Ok(("sig_site", "sig_site_adj")),
        _ => Err(api_err(400, "역할은 'safety' 또는 'site'여야 합니다.")),
    }
}

fn validate_sig_ext(file_name: &str) -> Result<String, String> {
    let ext = Path::new(file_name.trim())
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();
    if ext.is_empty() || !ALLOWED_SIG_EXTS.contains(&ext.as_str()) {
        return Err(api_err(
            400,
            format!(
                "지원하지 않는 서명 이미지 형식입니다: {}",
                if ext.is_empty() { "없음" } else { &ext }
            ),
        ));
    }
    Ok(ext)
}

pub(crate) fn safe_signature_path(periodic_dir: &Path, rel_path: &str) -> Option<PathBuf> {
    let trimmed = rel_path.trim();
    if trimmed.is_empty() {
        return None;
    }
    let p = Path::new(trimmed);
    if p.is_absolute() {
        return None;
    }
    let mut comps = p.components();
    match comps.next()? {
        Component::Normal(s) if s == "signatures" => {}
        _ => return None,
    }
    for c in comps {
        match c {
            Component::Normal(_) => {}
            _ => return None,
        }
    }
    let sig_root = periodic_dir.join("signatures");
    let full = periodic_dir.join(p);
    if full.starts_with(&sig_root) {
        Some(full)
    } else {
        None
    }
}

pub(crate) fn unlink_safe_signatures(periodic_dir: &Path, rel_paths: &[String]) {
    for rel in rel_paths {
        if let Some(fp) = safe_signature_path(periodic_dir, rel) {
            if fp.is_file() {
                let _ = std::fs::remove_file(fp);
            }
        }
    }
}

/// 원본 `core/signature.py::make_signature_png` 와 100% 동일한 알고리즘:
/// 1. EXIF 방향 보정
/// 2. RGBA 변환
/// 3. alpha < 250 픽셀 비율 >= 1% 면 투명화 건너뜀
/// 4. 아니면 L = min(R,G,B): L >= 235 -> 0, 200 <= L < 235 -> min(a, floor(255*(235-L)/35)), L < 200 -> 유지
/// 5. 비투명 bbox crop (전부 투명이면 400)
/// 6. 긴 변 > 800px 이면 800 축소
pub fn make_signature_png(src_bytes: &[u8]) -> Result<Vec<u8>, String> {
    if src_bytes.is_empty() {
        return Err(api_err(400, "빈 파일입니다."));
    }

    let exif_meta = extract_exif_meta(src_bytes);
    let decoded = check_dimensions_and_decode(src_bytes)?;
    let oriented = apply_exif_orientation(decoded, exif_meta.orientation);
    let mut rgba = oriented.into_rgba8();

    let (w, h) = rgba.dimensions();
    let total_pixels = (w as usize) * (h as usize);
    if total_pixels == 0 {
        return Err(api_err(400, "이미지 크기가 0입니다."));
    }

    let transparent_count = rgba.pixels().filter(|p| p[3] < 250).count();
    let has_transparency = (transparent_count as f64 / total_pixels as f64) >= 0.01;

    if !has_transparency {
        for p in rgba.pixels_mut() {
            let l = p[0].min(p[1]).min(p[2]);
            if l >= 235 {
                p[3] = 0;
            } else if l >= 200 {
                let new_a = ((255u32 * (235 - l as u32)) / 35) as u8;
                p[3] = p[3].min(new_a);
            }
        }
    }

    let mut min_x = w;
    let mut min_y = h;
    let mut max_x = 0u32;
    let mut max_y = 0u32;
    let mut has_opaque = false;

    for (x, y, p) in rgba.enumerate_pixels() {
        if p[3] > 0 {
            has_opaque = true;
            if x < min_x {
                min_x = x;
            }
            if y < min_y {
                min_y = y;
            }
            if x > max_x {
                max_x = x;
            }
            if y > max_y {
                max_y = y;
            }
        }
    }

    if !has_opaque {
        return Err(api_err(400, "전부 투명하거나 비어 있는 이미지입니다."));
    }

    let crop_w = max_x - min_x + 1;
    let crop_h = max_y - min_y + 1;
    let cropped = crop_imm(&rgba, min_x, min_y, crop_w, crop_h).to_image();
    let mut out_img = DynamicImage::ImageRgba8(cropped);

    let max_dim = crop_w.max(crop_h);
    if max_dim > 800 {
        let scale = 800.0 / (max_dim as f64);
        let nw = ((crop_w as f64) * scale).round().max(1.0) as u32;
        let nh = ((crop_h as f64) * scale).round().max(1.0) as u32;
        out_img = out_img.resize(nw, nh, FilterType::Lanczos3);
    }

    let mut out = Vec::new();
    out_img
        .write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
        .map_err(|e| api_err(500, format!("서명 PNG 인코딩 실패: {}", e)))?;
    Ok(out)
}

pub fn upload_signature(
    data_dir: &Path,
    site_id: i64,
    role: &str,
    payload: Value,
) -> Result<Value, String> {
    let (sig_col, adj_col) = validate_role(role)?;
    let obj = payload
        .as_object()
        .ok_or_else(|| api_err(400, "요청 본문은 JSON 객체여야 합니다."))?;

    let file_name = obj
        .get("file_name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| api_err(400, "file_name이 필요합니다."))?;
    let _ext = validate_sig_ext(file_name)?;

    let raw_data = obj
        .get("data")
        .and_then(|v| v.as_str())
        .ok_or_else(|| api_err(400, "이미지 data(base64)가 필요합니다."))?;
    let bytes = decode_base64_payload(raw_data)?;
    if bytes.is_empty() {
        return Err(api_err(400, "빈 파일입니다."));
    }
    if bytes.len() > MAX_SIGNATURE_BYTES {
        return Err(api_err(400, "파일 크기가 너무 큽니다. (최대 10MB)"));
    }

    let conn = open_ready_db(data_dir)?;
    let site = fetch_site_dict(&conn, site_id)?
        .ok_or_else(|| api_err(404, "현장을 찾을 수 없습니다."))?;
    let old_rel = site[sig_col].as_str().unwrap_or_default().to_string();

    let png_bytes = make_signature_png(&bytes)?;

    let periodic_dir = super::periodic_dir(data_dir);
    let target_dir = periodic_dir.join("signatures").join(site_id.to_string());
    std::fs::create_dir_all(&target_dir)
        .map_err(|e| api_err(500, format!("서명 폴더 생성 실패: {}", e)))?;

    let hex8 = &next_unique_hex()[..8];
    let filename = format!("{}_{}.png", role.trim(), hex8);
    let abs_path = target_dir.join(&filename);
    let new_rel = format!("signatures/{}/{}", site_id, filename);

    std::fs::write(&abs_path, &png_bytes)
        .map_err(|e| api_err(500, format!("서명 파일 저장 실패: {}", e)))?;

    let sql = format!("UPDATE sites SET {} = ?1, {} = '' WHERE id = ?2", sig_col, adj_col);
    if let Err(e) = conn.execute(&sql, params![new_rel, site_id]) {
        let _ = std::fs::remove_file(&abs_path);
        return Err(api_err(500, format!("서명 DB 저장 실패: {}", e)));
    }

    if !old_rel.is_empty() {
        unlink_safe_signatures(&periodic_dir, &[old_rel]);
    }

    fetch_site_dict(&conn, site_id)?
        .ok_or_else(|| api_err(404, "현장을 찾을 수 없습니다."))
}

pub fn delete_signature(data_dir: &Path, site_id: i64, role: &str) -> Result<Value, String> {
    let (sig_col, adj_col) = validate_role(role)?;
    let conn = open_ready_db(data_dir)?;
    let site = fetch_site_dict(&conn, site_id)?
        .ok_or_else(|| api_err(404, "현장을 찾을 수 없습니다."))?;
    let old_rel = site[sig_col].as_str().unwrap_or_default().to_string();

    let sql = format!("UPDATE sites SET {} = '', {} = '' WHERE id = ?1", sig_col, adj_col);
    conn.execute(&sql, params![site_id])
        .map_err(|e| api_err(500, format!("서명 삭제 실패: {}", e)))?;

    if !old_rel.is_empty() {
        unlink_safe_signatures(&super::periodic_dir(data_dir), &[old_rel]);
    }

    fetch_site_dict(&conn, site_id)?
        .ok_or_else(|| api_err(404, "현장을 찾을 수 없습니다."))
}

pub fn adjust_signature(
    data_dir: &Path,
    site_id: i64,
    role: &str,
    payload: Value,
) -> Result<Value, String> {
    let (_sig_col, adj_col) = validate_role(role)?;
    let conn = open_ready_db(data_dir)?;
    if fetch_site_dict(&conn, site_id)?.is_none() {
        return Err(api_err(404, "현장을 찾을 수 없습니다."));
    }

    let adj = parse_adj(&payload)?;
    let adj_json = if is_default_adj(&adj) {
        String::new()
    } else {
        serde_json::to_string(&adj).map_err(|e| api_err(500, e.to_string()))?
    };

    let sql = format!("UPDATE sites SET {} = ?1 WHERE id = ?2", adj_col);
    conn.execute(&sql, params![adj_json, site_id])
        .map_err(|e| api_err(500, format!("서명 조정 저장 실패: {}", e)))?;

    fetch_site_dict(&conn, site_id)?
        .ok_or_else(|| api_err(404, "현장을 찾을 수 없습니다."))
}

pub fn get_signature_image(data_dir: &Path, site_id: i64, role: &str) -> Result<Value, String> {
    let (sig_col, _adj_col) = validate_role(role)?;
    let conn = open_ready_db(data_dir)?;
    let site = fetch_site_dict(&conn, site_id)?
        .ok_or_else(|| api_err(404, "현장을 찾을 수 없습니다."))?;
    let rel_path = site[sig_col].as_str().unwrap_or_default();
    if rel_path.is_empty() {
        return Err(api_err(404, "등록된 서명이 없습니다."));
    }

    let periodic_dir = super::periodic_dir(data_dir);
    let abs_path = safe_signature_path(&periodic_dir, rel_path)
        .ok_or_else(|| api_err(404, "서명 파일을 찾을 수 없습니다."))?;
    if !abs_path.is_file() {
        return Err(api_err(404, "서명 파일을 찾을 수 없습니다."));
    }

    let bytes = std::fs::read(&abs_path)
        .map_err(|e| api_err(500, format!("서명 파일 읽기 실패: {}", e)))?;

    Ok(json!({
        "mime": "image/png",
        "data": STANDARD.encode(&bytes),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::periodic::repo::{create_site, delete_site};
    use image::{Rgba, RgbaImage};

    struct TestDir(PathBuf);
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
    fn tempdir() -> TestDir {
        let dir = std::env::temp_dir().join(format!("dayrep_sig_test_{}", next_unique_hex()));
        std::fs::create_dir_all(&dir).unwrap();
        TestDir(dir)
    }

    #[test]
    fn make_signature_png_white_bg_boundaries_crop_and_resize() {
        // 1000x400 흰 배경 위에 경계값 L=199, 200, 234, 235 픽셀 배치
        let mut img = RgbaImage::from_pixel(1000, 400, Rgba([255, 255, 255, 255]));
        img.put_pixel(100, 100, Rgba([199, 220, 220, 255])); // L=199 -> alpha=255
        img.put_pixel(101, 100, Rgba([200, 220, 220, 255])); // L=200 -> alpha=255
        img.put_pixel(102, 100, Rgba([234, 240, 240, 255])); // L=234 -> alpha=floor(255/35)=7
        img.put_pixel(103, 100, Rgba([235, 255, 255, 255])); // L=235 -> alpha=0 (투명)
        // 긴 변 > 800 테스트를 위해 x=950 에도 검은 점 추가 (crop 폭 = 851 -> 800 으로 축소)
        img.put_pixel(950, 200, Rgba([10, 10, 10, 255]));

        let mut buf = Vec::new();
        DynamicImage::ImageRgba8(img)
            .write_to(&mut Cursor::new(&mut buf), ImageFormat::Png)
            .unwrap();

        let out_bytes = make_signature_png(&buf).unwrap();
        let out_img = image::load_from_memory(&out_bytes).unwrap().into_rgba8();
        assert_eq!(out_img.width(), 800);
        assert!(out_img.height() < 400);

        // 작은 이미지로 정확한 경계값(L=199/200/234/235) 픽셀 alpha 검증 (리사이즈 없음)
        let mut small = RgbaImage::from_pixel(10, 10, Rgba([255, 255, 255, 255]));
        small.put_pixel(1, 1, Rgba([199, 255, 255, 255]));
        small.put_pixel(2, 1, Rgba([200, 255, 255, 255]));
        small.put_pixel(3, 1, Rgba([234, 255, 255, 255]));
        small.put_pixel(4, 1, Rgba([235, 255, 255, 255]));
        let mut sbuf = Vec::new();
        DynamicImage::ImageRgba8(small)
            .write_to(&mut Cursor::new(&mut sbuf), ImageFormat::Png)
            .unwrap();
        let sout = make_signature_png(&sbuf).unwrap();
        let simg = image::load_from_memory(&sout).unwrap().into_rgba8();
        // crop bbox: x in 1..=3 (width=3), y=1 (height=1)
        assert_eq!(simg.dimensions(), (3, 1));
        assert_eq!(simg.get_pixel(0, 0)[3], 255);
        assert_eq!(simg.get_pixel(1, 0)[3], 255);
        assert_eq!(simg.get_pixel(2, 0)[3], 7);
    }

    #[test]
    fn make_signature_png_existing_transparency_and_all_transparent_error() {
        // 1. 이미 투명 픽셀 >= 1% -> 배경 흰색(255,255,255,255) 유지
        let mut img = RgbaImage::from_pixel(10, 10, Rgba([255, 255, 255, 255]));
        img.put_pixel(0, 0, Rgba([0, 0, 0, 0])); // 1/100 = 1.0% >= 0.01
        img.put_pixel(5, 5, Rgba([250, 250, 250, 255]));
        let mut buf = Vec::new();
        DynamicImage::ImageRgba8(img)
            .write_to(&mut Cursor::new(&mut buf), ImageFormat::Png)
            .unwrap();
        let out = make_signature_png(&buf).unwrap();
        let oimg = image::load_from_memory(&out).unwrap().into_rgba8();
        assert_eq!(oimg.get_pixel(5, 5)[3], 255);

        // 2. 전부 흰색(투명화 후 전부 투명) -> 400 에러
        let all_white = RgbaImage::from_pixel(10, 10, Rgba([255, 255, 255, 255]));
        let mut wbuf = Vec::new();
        DynamicImage::ImageRgba8(all_white)
            .write_to(&mut Cursor::new(&mut wbuf), ImageFormat::Png)
            .unwrap();
        let err = make_signature_png(&wbuf).unwrap_err();
        assert!(err.contains("400"));
    }

    #[test]
    fn parse_adj_clamps_and_detects_default() {
        let adj = parse_adj(&json!({ "dx": 999.126, "dy": -300, "scale": 10.0, "rot": -200 })).unwrap();
        assert_eq!(adj.dx, 150.0);
        assert_eq!(adj.dy, -150.0);
        assert_eq!(adj.scale, 3.0);
        assert_eq!(adj.rot, -180.0);
        assert!(!is_default_adj(&adj));

        let def = parse_adj(&json!({})).unwrap();
        assert!(is_default_adj(&def));
        assert!(parse_adj(&json!({ "dx": "bad" })).is_err());
    }

    #[test]
    fn upload_adjust_get_delete_and_site_delete_cleanup() {
        let tmp = tempdir();
        let s = create_site(tmp.path(), json!({ "name": "합성서명현장" })).unwrap();
        let sid = s["id"].as_i64().unwrap();

        // 잘못된 role 거부
        assert!(upload_signature(tmp.path(), sid, "../evil", json!({ "file_name": "a.png", "data": "AA==" })).is_err());

        // 가짜 이미지 거부 -> 파일 미잔존
        assert!(upload_signature(tmp.path(), sid, "safety", json!({ "file_name": "a.png", "data": STANDARD.encode(b"not-png") })).is_err());
        assert!(!super::super::periodic_dir(tmp.path()).join("signatures").exists());

        // 정상 합성 서명 PNG 업로드
        let mut sig = RgbaImage::from_pixel(40, 20, Rgba([255, 255, 255, 255]));
        for x in 10..30 {
            sig.put_pixel(x, 10, Rgba([0, 0, 0, 255]));
        }
        let mut sbuf = Vec::new();
        DynamicImage::ImageRgba8(sig)
            .write_to(&mut Cursor::new(&mut sbuf), ImageFormat::Png)
            .unwrap();

        let upd = upload_signature(
            tmp.path(),
            sid,
            "safety",
            json!({ "file_name": "../한글.PNG", "data": STANDARD.encode(&sbuf) }),
        )
        .unwrap();
        let rel = upd["sig_safety"].as_str().unwrap().to_string();
        assert!(rel.starts_with(&format!("signatures/{}/safety_", sid)));
        let abs = super::super::periodic_dir(tmp.path()).join(&rel);
        assert!(abs.is_file());

        // adjust 저장 및 기본값 복귀 시 빈 문자열
        let adj_res = adjust_signature(tmp.path(), sid, "safety", json!({ "dx": 12.345, "dy": -5, "scale": 1.5, "rot": 15 })).unwrap();
        assert!(adj_res["sig_safety_adj"].as_str().unwrap().contains("12.35"));
        let reset_res = adjust_signature(tmp.path(), sid, "safety", json!({ "dx": 0, "dy": 0, "scale": 1, "rot": 0 })).unwrap();
        assert_eq!(reset_res["sig_safety_adj"], "");

        // GET 이미지
        let got = get_signature_image(tmp.path(), sid, "safety").unwrap();
        assert_eq!(got["mime"], "image/png");
        assert!(!got["data"].as_str().unwrap().is_empty());

        // delete_signature
        let del = delete_signature(tmp.path(), sid, "safety").unwrap();
        assert_eq!(del["sig_safety"], "");
        assert!(!abs.is_file());

        // 재업로드 후 delete_site 시 서명 파일 정리
        let upd2 = upload_signature(
            tmp.path(),
            sid,
            "site",
            json!({ "file_name": "s.png", "data": STANDARD.encode(&sbuf) }),
        )
        .unwrap();
        let abs2 = super::super::periodic_dir(tmp.path()).join(upd2["sig_site"].as_str().unwrap());
        assert!(abs2.is_file());
        delete_site(tmp.path(), sid).unwrap();
        assert!(!abs2.is_file());
    }
}
