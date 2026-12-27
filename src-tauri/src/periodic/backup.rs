use super::db::{count_table, init_db, open_connection, open_readonly};
use super::repo::api_err;
use rusqlite::backup::Backup;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const MANIFEST_APP: &str = "dayrep-periodic";
const MANIFEST_FORMAT: i64 = 1;
const REQUIRED_TABLES: [&str; 4] = ["sites", "months", "items", "photos"];

fn unique_nanos() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

fn format_now_strings() -> (String, String, String) {
    // Windows/std만으로 로컬/UTC 시각 대신 파일명 안전 타임스탬프 생성 (초 단위 epoch 기반 + 로컬 시계 필요 시 chrono 없음 확인)
    // Cargo.toml 무변경 제약으로 chrono 없이 std::time + Win32 GetLocalTime 또는 간단한 civil_from_days 사용
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    // KST (+09:00) 보정으로 사용자 친화적 시각 생성
    let kst = secs + 9 * 3600;
    let days = kst.div_euclid(86400);
    let tod = kst.rem_euclid(86400);
    let hour = tod / 3600;
    let min = (tod % 3600) / 60;
    let sec = tod % 60;

    // Howard Hinnant civil_from_days
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let year = y + if m <= 2 { 1 } else { 0 };

    let hm = format!("{:04}{:02}{:02}_{:02}{:02}", year, m, d, hour, min);
    let hms = format!("{:04}{:02}{:02}_{:02}{:02}{:02}", year, m, d, hour, min, sec);
    let iso = format!("{:04}-{:02}-{:02} {:02}:{:02}:{:02}", year, m, d, hour, min, sec);
    (hm, hms, iso)
}

fn is_path_inside(child: &Path, parent: &Path) -> bool {
    let Ok(p_canon) = std::fs::canonicalize(parent) else {
        return false;
    };
    if let Ok(c_canon) = std::fs::canonicalize(child) {
        return c_canon.starts_with(&p_canon);
    }
    if let Some(c_parent) = child.parent() {
        if let Ok(cp_canon) = std::fs::canonicalize(c_parent) {
            return cp_canon.starts_with(&p_canon);
        }
    }
    false
}

fn reject_if_symlink(path: &Path) -> Result<(), String> {
    let meta = std::fs::symlink_metadata(path)
        .map_err(|e| api_err(400, format!("경로 메타데이터 확인 실패({}): {}", path.display(), e)))?;
    if meta.file_type().is_symlink() {
        return Err(api_err(
            400,
            format!("심볼릭 링크는 허용되지 않습니다: {}", path.display()),
        ));
    }
    Ok(())
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<usize, String> {
    if !src.exists() {
        return Ok(0);
    }
    reject_if_symlink(src)?;
    if !src.is_dir() {
        return Err(api_err(400, format!("폴더가 아닙니다: {}", src.display())));
    }
    std::fs::create_dir_all(dst)
        .map_err(|e| api_err(500, format!("대상 폴더 생성 실패({}): {}", dst.display(), e)))?;

    let mut count = 0usize;
    let entries = std::fs::read_dir(src)
        .map_err(|e| api_err(500, format!("폴더 읽기 실패({}): {}", src.display(), e)))?;
    for entry in entries {
        let entry = entry.map_err(|e| api_err(500, e.to_string()))?;
        let p = entry.path();
        reject_if_symlink(&p)?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str == "." || name_str == ".." || name_str.contains("..") {
            return Err(api_err(400, format!("허용되지 않은 파일명입니다: {}", name_str)));
        }
        let target = dst.join(&name);
        if p.is_dir() {
            count += copy_dir_recursive(&p, &target)?;
        } else if p.is_file() {
            std::fs::copy(&p, &target).map_err(|e| {
                api_err(500, format!("파일 복사 실패({}): {}", p.display(), e))
            })?;
            count += 1;
        }
    }
    Ok(count)
}

fn validate_subdir_tree(dir: &Path) -> Result<(), String> {
    if !dir.exists() {
        return Ok(());
    }
    reject_if_symlink(dir)?;
    if !dir.is_dir() {
        return Err(api_err(400, format!("폴더여야 합니다: {}", dir.display())));
    }
    let entries = std::fs::read_dir(dir)
        .map_err(|e| api_err(400, format!("백업 하위 폴더 읽기 실패: {}", e)))?;
    for entry in entries {
        let entry = entry.map_err(|e| api_err(400, e.to_string()))?;
        let p = entry.path();
        reject_if_symlink(&p)?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str == ".."
            || name_str.contains('/')
            || name_str.contains('\\')
            || Path::new(&*name_str)
                .components()
                .any(|c| matches!(c, Component::ParentDir | Component::RootDir | Component::Prefix(_)))
        {
            return Err(api_err(400, format!("허용되지 않은 경로 항목: {}", name_str)));
        }
        if p.is_dir() {
            validate_subdir_tree(&p)?;
        }
    }
    Ok(())
}

fn inspect_sqlite_db(db_file: &Path) -> Result<Value, String> {
    if !db_file.is_file() {
        return Err(api_err(400, "백업 폴더에 safety.db가 없습니다."));
    }
    let conn = open_readonly(db_file).map_err(|e| api_err(400, e))?;

    let integrity: String = conn
        .query_row("PRAGMA integrity_check;", [], |r| r.get(0))
        .map_err(|e| api_err(400, format!("SQLite 무결성 검사 실패: {}", e)))?;
    if integrity.to_lowercase() != "ok" {
        return Err(api_err(400, format!("SQLite 무결성 오류: {}", integrity)));
    }

    let mut tables = HashSet::new();
    {
        let mut stmt = conn
            .prepare("SELECT name FROM sqlite_master WHERE type='table'")
            .map_err(|e| api_err(400, format!("테이블 목록 조회 실패: {}", e)))?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| api_err(400, e.to_string()))?;
        for r in rows {
            tables.insert(r.map_err(|e| api_err(400, e.to_string()))?);
        }
    }
    for req in REQUIRED_TABLES {
        if !tables.contains(req) {
            return Err(api_err(400, format!("필수 테이블 누락: {}", req)));
        }
    }

    let sites = count_table(&conn, "sites").map_err(|e| api_err(400, e))?;
    let months = count_table(&conn, "months").map_err(|e| api_err(400, e))?;
    let items = count_table(&conn, "items").map_err(|e| api_err(400, e))?;
    let photos = count_table(&conn, "photos").map_err(|e| api_err(400, e))?;

    Ok(json!({
        "sites": sites,
        "months": months,
        "items": items,
        "photos": photos
    }))
}

fn validate_restore_source(src_dir: &Path) -> Result<Value, String> {
    if !src_dir.is_dir() {
        return Err(api_err(400, "유효한 백업 폴더가 아닙니다."));
    }
    reject_if_symlink(src_dir)?;

    let entries = std::fs::read_dir(src_dir)
        .map_err(|e| api_err(400, format!("백업 폴더를 읽을 수 없습니다: {}", e)))?;
    let mut has_manifest = false;
    let mut has_db = false;

    for entry in entries {
        let entry = entry.map_err(|e| api_err(400, e.to_string()))?;
        let p = entry.path();
        reject_if_symlink(&p)?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        match name_str.as_ref() {
            "manifest.json" => {
                if !p.is_file() {
                    return Err(api_err(400, "manifest.json이 파일이 아닙니다."));
                }
                has_manifest = true;
            }
            "safety.db" => {
                if !p.is_file() {
                    return Err(api_err(400, "safety.db가 파일이 아닙니다."));
                }
                has_db = true;
            }
            "photos" | "signatures" => {
                validate_subdir_tree(&p)?;
            }
            other => {
                return Err(api_err(
                    400,
                    format!("백업에 허용되지 않은 항목이 포함되어 있습니다: {}", other),
                ));
            }
        }
    }

    if !has_manifest {
        return Err(api_err(400, "백업 폴더에 manifest.json이 없습니다."));
    }
    if !has_db {
        return Err(api_err(400, "백업 폴더에 safety.db가 없습니다."));
    }

    let manifest_raw = std::fs::read_to_string(src_dir.join("manifest.json"))
        .map_err(|e| api_err(400, format!("manifest.json 읽기 실패: {}", e)))?;
    let manifest: Value = serde_json::from_str(&manifest_raw)
        .map_err(|e| api_err(400, format!("manifest.json 파싱 실패: {}", e)))?;
    if manifest["app"].as_str() != Some(MANIFEST_APP) {
        return Err(api_err(
            400,
            format!(
                "dayrep 주기별 서류 백업 폴더가 아닙니다 (app: {}).",
                manifest["app"].as_str().unwrap_or("unknown")
            ),
        ));
    }

    Ok(manifest)
}

fn choose_unique_folder(dest_root: &Path, base_name: &str) -> PathBuf {
    let first = dest_root.join(base_name);
    if !first.exists() {
        return first;
    }
    let mut n = 2usize;
    loop {
        let candidate = dest_root.join(format!("{}_{}", base_name, n));
        if !candidate.exists() {
            return candidate;
        }
        n += 1;
    }
}

fn backup_export_internal(
    data_dir: &Path,
    dest_root: &Path,
    prefix: &str,
    use_hms: bool,
    reject_inside_periodic: bool,
) -> Result<Value, String> {
    let p_dir = super::periodic_dir(data_dir);
    let src_db = super::db_path(data_dir);
    if !src_db.is_file() {
        return Err(api_err(404, "백업할 주기별 서류 데이터베이스가 없습니다."));
    }

    std::fs::create_dir_all(dest_root)
        .map_err(|e| api_err(400, format!("백업 저장 폴더 생성 실패: {}", e)))?;

    if reject_inside_periodic && is_path_inside(dest_root, &p_dir) {
        return Err(api_err(
            400,
            "백업 저장 폴더는 주기별 자료 폴더(periodic) 밖에 지정해야 합니다.",
        ));
    }

    let (hm, hms, iso_ts) = format_now_strings();
    let folder_base = format!("{}_{}", prefix, if use_hms { hms } else { hm });
    let final_dir = choose_unique_folder(dest_root, &folder_base);
    let tmp_dir = dest_root.join(format!(
        ".tmp_{}_{}_{}",
        prefix,
        std::process::id(),
        unique_nanos()
    ));

    struct TempDirGuard<'a>(&'a Path);
    impl<'a> Drop for TempDirGuard<'a> {
        fn drop(&mut self) {
            if self.0.exists() {
                let _ = std::fs::remove_dir_all(self.0);
            }
        }
    }

    std::fs::create_dir_all(&tmp_dir)
        .map_err(|e| api_err(500, format!("임시 백업 폴더 생성 실패: {}", e)))?;
    let _guard = TempDirGuard(&tmp_dir);

    let mut total_files = 0usize;

    // 1. SQLite Backup API로 일관된 사본 생성 (WAL 반영)
    let dst_db = tmp_dir.join("safety.db");
    {
        let src_conn = open_readonly(&src_db)?;
        let mut dst_conn = open_connection(&dst_db)?;
        {
            let backup = Backup::new(&src_conn, &mut dst_conn)
                .map_err(|e| api_err(500, format!("DB 백업 초기화 실패: {}", e)))?;
            backup
                .run_to_completion(100, Duration::from_millis(10), None)
                .map_err(|e| api_err(500, format!("DB 백업 실행 실패: {}", e)))?;
        }
        let _: String = dst_conn
            .query_row("PRAGMA journal_mode=DELETE;", [], |r| r.get(0))
            .unwrap_or_default();
    }
    remove_path_if_exists(&tmp_dir.join("safety.db-wal"));
    remove_path_if_exists(&tmp_dir.join("safety.db-shm"));
    total_files += 1;

    // 2. photos / signatures 재귀 복사 (exports/, backups/, ai 설정 제외)
    total_files += copy_dir_recursive(&p_dir.join("photos"), &tmp_dir.join("photos"))?;
    total_files += copy_dir_recursive(&p_dir.join("signatures"), &tmp_dir.join("signatures"))?;

    // 3. counts 집계 및 manifest.json 마지막에 기록
    let counts = inspect_sqlite_db(&dst_db)?;
    remove_path_if_exists(&tmp_dir.join("safety.db-wal"));
    remove_path_if_exists(&tmp_dir.join("safety.db-shm"));
    let manifest = json!({
        "app": MANIFEST_APP,
        "format": MANIFEST_FORMAT,
        "created_at": iso_ts,
        "app_version": env!("CARGO_PKG_VERSION"),
        "counts": counts
    });
    let manifest_str = serde_json::to_string_pretty(&manifest)
        .map_err(|e| api_err(500, format!("manifest 직렬화 실패: {}", e)))?;
    std::fs::write(tmp_dir.join("manifest.json"), manifest_str)
        .map_err(|e| api_err(500, format!("manifest.json 쓰기 실패: {}", e)))?;
    total_files += 1;

    std::fs::rename(&tmp_dir, &final_dir)
        .map_err(|e| api_err(500, format!("백업 폴더 확정 실패: {}", e)))?;

    Ok(json!({
        "status": "ok",
        "path": final_dir.to_string_lossy().to_string(),
        "counts": counts,
        "files": total_files
    }))
}

pub fn backup_export(data_dir: &Path, dest_root: &Path) -> Result<Value, String> {
    backup_export_internal(data_dir, dest_root, "periodic_backup", false, true)
}

pub fn backup_inspect(src_dir: &Path) -> Result<Value, String> {
    let manifest = validate_restore_source(src_dir)?;
    let counts = inspect_sqlite_db(&src_dir.join("safety.db"))?;
    Ok(json!({
        "status": "ok",
        "path": src_dir.to_string_lossy().to_string(),
        "created_at": manifest["created_at"].as_str().unwrap_or(""),
        "app_version": manifest["app_version"].as_str().unwrap_or(""),
        "counts": counts
    }))
}

fn move_if_exists(src: &Path, dst: &Path) -> Result<bool, String> {
    if !src.exists() {
        return Ok(false);
    }
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent).map_err(|e| api_err(500, e.to_string()))?;
    }
    std::fs::rename(src, dst)
        .map_err(|e| api_err(500, format!("경로 이동 실패({}): {}", src.display(), e)))?;
    Ok(true)
}

fn remove_path_if_exists(p: &Path) {
    if p.is_dir() {
        let _ = std::fs::remove_dir_all(p);
    } else if p.exists() {
        let _ = std::fs::remove_file(p);
    }
}

pub fn backup_restore(data_dir: &Path, src_dir: &Path) -> Result<Value, String> {
    backup_restore_with_hook(data_dir, src_dir, None)
}

fn backup_restore_with_hook(
    data_dir: &Path,
    src_dir: &Path,
    fail_stage_for_test: Option<&str>,
) -> Result<Value, String> {
    // 1. 검증
    let _manifest = validate_restore_source(src_dir)?;
    let p_dir = super::periodic_dir(data_dir);
    std::fs::create_dir_all(&p_dir)
        .map_err(|e| api_err(500, format!("periodic 폴더 생성 실패: {}", e)))?;

    // 2. 스테이징 복사 및 SQLite 무결성·테이블 검증 (현재 자료는 아직 건드리지 않음)
    let stamp = unique_nanos();
    let staging_dir = p_dir.join(format!(".restore_tmp_{}", stamp));
    struct StagingGuard<'a>(&'a Path);
    impl<'a> Drop for StagingGuard<'a> {
        fn drop(&mut self) {
            if self.0.exists() {
                let _ = std::fs::remove_dir_all(self.0);
            }
        }
    }
    std::fs::create_dir_all(&staging_dir)
        .map_err(|e| api_err(500, format!("스테이징 폴더 생성 실패: {}", e)))?;
    let _staging_guard = StagingGuard(&staging_dir);

    std::fs::copy(src_dir.join("safety.db"), staging_dir.join("safety.db"))
        .map_err(|e| api_err(500, format!("스테이징 DB 복사 실패: {}", e)))?;
    if src_dir.join("photos").is_dir() {
        copy_dir_recursive(&src_dir.join("photos"), &staging_dir.join("photos"))?;
    }
    if src_dir.join("signatures").is_dir() {
        copy_dir_recursive(&src_dir.join("signatures"), &staging_dir.join("signatures"))?;
    }
    if fail_stage_for_test == Some("staging") {
        return Err(api_err(500, "테스트 주입: 스테이징 실패"));
    }

    let counts = inspect_sqlite_db(&staging_dir.join("safety.db"))?;

    // 3. 복구 전 자동 백업 (현재 DB가 존재할 때만)
    let cur_db = super::db_path(data_dir);
    let mut pre_restore_dir = String::new();
    if cur_db.is_file() {
        let backups_root = p_dir.join("backups");
        let pre = backup_export_internal(data_dir, &backups_root, "pre_restore", true, false)?;
        pre_restore_dir = pre["path"].as_str().unwrap_or("").to_string();
    }

    // 4. 교체 및 롤백 보장
    let old_dir = p_dir.join(format!(".restore_old_{}", stamp));
    std::fs::create_dir_all(&old_dir)
        .map_err(|e| api_err(500, format!("롤백 백업 폴더 생성 실패: {}", e)))?;

    let mut moved_photos = false;
    let mut moved_sigs = false;
    let mut moved_db = false;
    let mut moved_wal = false;
    let mut moved_shm = false;

    let wal_path = p_dir.join("safety.db-wal");
    let shm_path = p_dir.join("safety.db-shm");

    let swap_res: Result<(), String> = (|| {
        // (1) photos 교체
        moved_photos = move_if_exists(&p_dir.join("photos"), &old_dir.join("photos"))?;
        if staging_dir.join("photos").is_dir() {
            std::fs::rename(staging_dir.join("photos"), p_dir.join("photos"))
                .map_err(|e| api_err(500, format!("photos 교체 실패: {}", e)))?;
        } else {
            std::fs::create_dir_all(p_dir.join("photos"))
                .map_err(|e| api_err(500, format!("photos 폴더 생성 실패: {}", e)))?;
        }

        // (2) signatures 교체
        moved_sigs = move_if_exists(&p_dir.join("signatures"), &old_dir.join("signatures"))?;
        if staging_dir.join("signatures").is_dir() {
            std::fs::rename(staging_dir.join("signatures"), p_dir.join("signatures"))
                .map_err(|e| api_err(500, format!("signatures 교체 실패: {}", e)))?;
        } else {
            std::fs::create_dir_all(p_dir.join("signatures"))
                .map_err(|e| api_err(500, format!("signatures 폴더 생성 실패: {}", e)))?;
        }

        // (3) WAL/SHM 이동 및 safety.db 교체
        moved_wal = move_if_exists(&wal_path, &old_dir.join("safety.db-wal"))?;
        moved_shm = move_if_exists(&shm_path, &old_dir.join("safety.db-shm"))?;
        moved_db = move_if_exists(&cur_db, &old_dir.join("safety.db"))?;

        std::fs::rename(staging_dir.join("safety.db"), &cur_db)
            .map_err(|e| api_err(500, format!("safety.db 교체 실패: {}", e)))?;

        if fail_stage_for_test == Some("after_swap") {
            return Err(api_err(500, "테스트 주입: 교체 직후 실패"));
        }

        // (4) 마이그레이션 (init_db)
        {
            let conn = open_connection(&cur_db)?;
            init_db(&conn)?;
        }
        Ok(())
    })();

    if let Err(err) = swap_res {
        // 롤백: 새로 놓은 항목 제거 후 old_dir 복원
        remove_path_if_exists(&p_dir.join("photos"));
        if moved_photos {
            let _ = move_if_exists(&old_dir.join("photos"), &p_dir.join("photos"));
        }
        remove_path_if_exists(&p_dir.join("signatures"));
        if moved_sigs {
            let _ = move_if_exists(&old_dir.join("signatures"), &p_dir.join("signatures"));
        }
        remove_path_if_exists(&cur_db);
        remove_path_if_exists(&wal_path);
        remove_path_if_exists(&shm_path);
        if moved_db {
            let _ = move_if_exists(&old_dir.join("safety.db"), &cur_db);
        }
        if moved_wal {
            let _ = move_if_exists(&old_dir.join("safety.db-wal"), &wal_path);
        }
        if moved_shm {
            let _ = move_if_exists(&old_dir.join("safety.db-shm"), &shm_path);
        }
        let _ = std::fs::remove_dir_all(&old_dir);
        return Err(err);
    }

    let _ = std::fs::remove_dir_all(&old_dir);

    Ok(json!({
        "status": "ok",
        "pre_restore_dir": pre_restore_dir,
        "counts": counts
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::periodic::photos::upload_photo;
    use crate::periodic::repo::{create_item, create_month, create_site, get_month};
    use crate::periodic::signature::upload_signature;
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};

    struct TestDir(PathBuf);
    impl TestDir {
        fn new(tag: &str) -> Self {
            let p = std::env::temp_dir().join(format!(
                "dayrep_backup_{}_{}_{}",
                tag,
                std::process::id(),
                unique_nanos()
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

    fn tiny_png_b64(r: u8, g: u8, b: u8) -> String {
        let img = RgbaImage::from_pixel(16, 16, Rgba([r, g, b, 255]));
        let mut buf = Vec::new();
        DynamicImage::ImageRgba8(img)
            .write_to(&mut Cursor::new(&mut buf), ImageFormat::Png)
            .unwrap();
        STANDARD.encode(&buf)
    }

    use std::io::Cursor;

    fn seed_synth_data(data_dir: &Path) -> (i64, i64) {
        let s = create_site(
            data_dir,
            json!({ "name": "합성백업현장", "company": "합성건설", "safety_budget": 1_000_000 }),
        )
        .unwrap();
        let sid = s["id"].as_i64().unwrap();
        let m = create_month(data_dir, sid, json!({ "ym": "2026-10", "progress_rate": 0.5 })).unwrap();
        let mid = m["id"].as_i64().unwrap();
        create_item(
            data_dir,
            mid,
            json!({ "category": 1, "used_date": "2026-10-01", "description": "원본항목", "qty": 1, "unit_price": 50000, "amount": 50000 }),
        )
        .unwrap();
        upload_photo(
            data_dir,
            mid,
            json!({ "kind": "site", "file_name": "p1.png", "data": tiny_png_b64(10, 20, 30) }),
        )
        .unwrap();
        upload_signature(
            data_dir,
            sid,
            "safety",
            json!({ "file_name": "sig.png", "data": tiny_png_b64(0, 0, 0) }),
        )
        .unwrap();
        (sid, mid)
    }

    #[test]
    fn backup_export_inspect_modify_restore_and_pre_restore() {
        let app_dir = TestDir::new("roundtrip_app");
        let dest_dir = TestDir::new("roundtrip_dest");
        let (sid, mid) = seed_synth_data(&app_dir.0);

        // periodic 내부로 백업 시 거부
        let inside_err = backup_export(&app_dir.0, &crate::periodic::periodic_dir(&app_dir.0)).unwrap_err();
        assert!(inside_err.contains("400"));

        // 정상 백업
        let exp = backup_export(&app_dir.0, &dest_dir.0).unwrap();
        assert_eq!(exp["status"], "ok");
        assert_eq!(exp["counts"]["sites"], 1);
        assert_eq!(exp["counts"]["photos"], 1);
        let backup_path = PathBuf::from(exp["path"].as_str().unwrap());
        assert!(backup_path.join("manifest.json").is_file());
        assert!(backup_path.join("safety.db").is_file());

        // 미리보기 inspect
        let insp = backup_inspect(&backup_path).unwrap();
        assert_eq!(insp["counts"]["items"], 1);

        // 현재 자료 변경 (항목 1개 추가)
        create_item(
            &app_dir.0,
            mid,
            json!({ "category": 2, "used_date": "2026-10-02", "description": "변경항목", "qty": 1, "unit_price": 10000, "amount": 10000 }),
        )
        .unwrap();
        assert_eq!(get_month(&app_dir.0, mid).unwrap()["items"].as_array().unwrap().len(), 2);

        // 복원 -> 원상(항목 1개) 복구 + pre_restore 생성 확인
        let res = backup_restore(&app_dir.0, &backup_path).unwrap();
        assert_eq!(res["status"], "ok");
        let pre_dir = PathBuf::from(res["pre_restore_dir"].as_str().unwrap());
        assert!(pre_dir.join("manifest.json").is_file());
        assert_eq!(get_month(&app_dir.0, mid).unwrap()["items"].as_array().unwrap().len(), 1);
        assert!(crate::periodic::periodic_dir(&app_dir.0).join("signatures").exists());
        let _ = sid;
    }

    #[test]
    fn restore_rejects_invalid_sources_and_preserves_current_data() {
        let app_dir = TestDir::new("reject_app");
        let dest_dir = TestDir::new("reject_dest");
        let (_sid, mid) = seed_synth_data(&app_dir.0);
        let exp = backup_export(&app_dir.0, &dest_dir.0).unwrap();
        let valid_dir = PathBuf::from(exp["path"].as_str().unwrap());

        // 1. manifest 누락
        let no_manifest = dest_dir.0.join("no_manifest");
        copy_dir_recursive(&valid_dir, &no_manifest).unwrap();
        std::fs::remove_file(no_manifest.join("manifest.json")).unwrap();
        assert!(backup_restore(&app_dir.0, &no_manifest).unwrap_err().contains("400"));

        // 2. app 불일치
        let wrong_app = dest_dir.0.join("wrong_app");
        copy_dir_recursive(&valid_dir, &wrong_app).unwrap();
        std::fs::write(wrong_app.join("manifest.json"), r#"{"app":"other-app"}"#).unwrap();
        assert!(backup_restore(&app_dir.0, &wrong_app).unwrap_err().contains("400"));

        // 3. 알 수 없는 최상위 항목 (exports/ 또는 ai_settings.json)
        let extra_entry = dest_dir.0.join("extra_entry");
        copy_dir_recursive(&valid_dir, &extra_entry).unwrap();
        std::fs::write(extra_entry.join("ai_settings.json"), "{}").unwrap();
        assert!(backup_restore(&app_dir.0, &extra_entry).unwrap_err().contains("400"));

        // 4. 손상된 DB
        let corrupt_db = dest_dir.0.join("corrupt_db");
        copy_dir_recursive(&valid_dir, &corrupt_db).unwrap();
        std::fs::write(corrupt_db.join("safety.db"), b"not-a-sqlite-db").unwrap();
        assert!(backup_restore(&app_dir.0, &corrupt_db).unwrap_err().contains("400"));

        // 5. 하위 .. 경로 (파일명 자체 검증)
        let dotdot = dest_dir.0.join("dotdot");
        copy_dir_recursive(&valid_dir, &dotdot).unwrap();
        std::fs::write(dotdot.join("photos").join("bad..name.jpg"), b"x").unwrap();
        assert!(backup_restore(&app_dir.0, &dotdot).unwrap_err().contains("400"));

        // 현재 자료가 100% 보존되었는지 확인
        let m = get_month(&app_dir.0, mid).unwrap();
        assert_eq!(m["items"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn restore_failure_injection_rolls_back_cleanly() {
        let app_dir = TestDir::new("rollback_app");
        let dest_dir = TestDir::new("rollback_dest");
        let (_sid, mid) = seed_synth_data(&app_dir.0);
        let exp = backup_export(&app_dir.0, &dest_dir.0).unwrap();
        let backup_path = PathBuf::from(exp["path"].as_str().unwrap());

        // 백업 이후 현재 자료에 새 항목 추가
        create_item(
            &app_dir.0,
            mid,
            json!({ "category": 3, "used_date": "2026-10-05", "description": "보존돼야할항목", "qty": 1, "unit_price": 77000, "amount": 77000 }),
        )
        .unwrap();

        // 1. 스테이징 단계 실패 주입
        assert!(backup_restore_with_hook(&app_dir.0, &backup_path, Some("staging")).is_err());
        assert_eq!(get_month(&app_dir.0, mid).unwrap()["items"].as_array().unwrap().len(), 2);

        // 2. 교체 직후 실패 주입 -> .old_* 로부터 원상 복구 확인
        assert!(backup_restore_with_hook(&app_dir.0, &backup_path, Some("after_swap")).is_err());
        let items = get_month(&app_dir.0, mid).unwrap()["items"].as_array().unwrap().clone();
        assert_eq!(items.len(), 2);
        assert_eq!(items[1]["description"], "보존돼야할항목");
    }
}
