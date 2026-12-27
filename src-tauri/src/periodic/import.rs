use super::db;
use rusqlite::backup::Backup;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::Duration;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub sites: i64,
    pub months: i64,
    pub items: i64,
    pub photos: i64,
    pub files: usize,
    pub rewritten_paths: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct TableCounts {
    sites: i64,
    months: i64,
    items: i64,
    photos: i64,
    evidence_boards: i64,
    ai_applied_files: i64,
}

fn read_table_counts(conn: &rusqlite::Connection) -> Result<TableCounts, String> {
    Ok(TableCounts {
        sites: db::count_table(conn, "sites")?,
        months: db::count_table(conn, "months")?,
        items: db::count_table(conn, "items")?,
        photos: db::count_table(conn, "photos")?,
        evidence_boards: db::count_table(conn, "evidence_boards")?,
        ai_applied_files: db::count_table(conn, "ai_applied_files")?,
    })
}

pub fn default_safetycash_dir() -> Option<PathBuf> {
    if let Some(local_app) = std::env::var_os("LOCALAPPDATA") {
        if !local_app.is_empty() {
            return Some(PathBuf::from(local_app).join("SafetyCash"));
        }
    }
    dirs::data_local_dir().map(|d| d.join("SafetyCash"))
}

struct RollbackGuard {
    active: bool,
    created_periodic_dir: bool,
    periodic_dir: PathBuf,
    created_db_files: Vec<PathBuf>,
    created_files: Vec<PathBuf>,
    created_dirs: Vec<PathBuf>,
}

impl RollbackGuard {
    fn new(periodic_dir: PathBuf, created_periodic_dir: bool) -> Self {
        Self {
            active: true,
            created_periodic_dir,
            periodic_dir,
            created_db_files: Vec::new(),
            created_files: Vec::new(),
            created_dirs: Vec::new(),
        }
    }

    fn disarm(&mut self) {
        self.active = false;
    }

    fn rollback(&mut self) {
        if !self.active {
            return;
        }
        self.active = false;
        for f in self.created_files.iter().rev() {
            let _ = std::fs::remove_file(f);
        }
        for f in self.created_db_files.iter().rev() {
            let _ = std::fs::remove_file(f);
        }
        for d in self.created_dirs.iter().rev() {
            let _ = std::fs::remove_dir(d);
        }
        if self.created_periodic_dir {
            let _ = std::fs::remove_dir_all(&self.periodic_dir);
        }
    }
}

impl Drop for RollbackGuard {
    fn drop(&mut self) {
        if self.active {
            self.rollback();
        }
    }
}

fn copy_dir_recursive(
    src_root: &Path,
    dst_root: &Path,
    guard: &mut RollbackGuard,
) -> Result<(usize, u64, u64), String> {
    if !src_root.is_dir() {
        return Ok((0, 0, 0));
    }
    if !dst_root.exists() {
        std::fs::create_dir_all(dst_root)
            .map_err(|e| format!("대상 폴더 생성 실패({}): {}", dst_root.display(), e))?;
        guard.created_dirs.push(dst_root.to_path_buf());
    }

    let mut count = 0usize;
    let mut src_bytes = 0u64;
    let mut dst_bytes = 0u64;

    let entries = std::fs::read_dir(src_root)
        .map_err(|e| format!("원본 폴더 읽기 실패({}): {}", src_root.display(), e))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("원본 항목 읽기 실패: {}", e))?;
        let s_path = entry.path();
        let name = entry.file_name();
        let d_path = dst_root.join(&name);

        if s_path.is_dir() {
            let (c, sb, db) = copy_dir_recursive(&s_path, &d_path, guard)?;
            count += c;
            src_bytes += sb;
            dst_bytes += db;
        } else if s_path.is_file() {
            if d_path.exists() {
                return Err(format!(
                    "대상 파일이 이미 존재하여 덮어쓰지 않고 중단했습니다: {}",
                    name.to_string_lossy()
                ));
            }
            let meta = std::fs::metadata(&s_path)
                .map_err(|e| format!("원본 파일 정보 조회 실패: {}", e))?;
            let copied = std::fs::copy(&s_path, &d_path)
                .map_err(|e| format!("파일 복사 실패({}): {}", name.to_string_lossy(), e))?;
            guard.created_files.push(d_path);
            count += 1;
            src_bytes += meta.len();
            dst_bytes += copied;
        }
    }
    Ok((count, src_bytes, dst_bytes))
}

fn normalize_slash(s: &str) -> String {
    s.replace('\\', "/")
}

fn rewrite_if_under_src(raw_path: &str, src_dir_norm: &str) -> Option<String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return None;
    }
    if !Path::new(trimmed).is_absolute() {
        return None;
    }
    let norm = normalize_slash(trimmed);
    let norm_lower = norm.to_lowercase();
    let prefix = src_dir_norm.trim_end_matches('/');
    let prefix_slash = format!("{}/", prefix);
    let prefix_lower = prefix_slash.to_lowercase();

    if norm_lower.starts_with(&prefix_lower) {
        let rel = &norm[prefix_slash.len()..];
        return Some(rel.to_string());
    }
    None
}

fn rewrite_paths_in_db(conn: &rusqlite::Connection, src_dir: &Path) -> Result<usize, String> {
    let src_dir_norm = normalize_slash(&src_dir.to_string_lossy());
    let mut rewritten = 0usize;

    let mut photo_updates: Vec<(i64, String)> = Vec::new();
    {
        let mut stmt = conn
            .prepare("SELECT id, file_path FROM photos")
            .map_err(|e| format!("사진 경로 조회 실패: {}", e))?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| format!("사진 경로 순회 실패: {}", e))?;
        for r in rows {
            let (id, fp) = r.map_err(|e| format!("사진 경로 읽기 실패: {}", e))?;
            if let Some(rel) = rewrite_if_under_src(&fp, &src_dir_norm) {
                photo_updates.push((id, rel));
            }
        }
    }
    for (id, rel) in photo_updates {
        conn.execute("UPDATE photos SET file_path = ?1 WHERE id = ?2", rusqlite::params![rel, id])
            .map_err(|e| format!("사진 경로 재작성 실패: {}", e))?;
        rewritten += 1;
    }

    let mut site_updates: Vec<(i64, String, String)> = Vec::new();
    {
        let mut stmt = conn
            .prepare("SELECT id, COALESCE(sig_safety, ''), COALESCE(sig_site, '') FROM sites")
            .map_err(|e| format!("서명 경로 조회 실패: {}", e))?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| format!("서명 경로 순회 실패: {}", e))?;
        for r in rows {
            let (id, s1, s2) = r.map_err(|e| format!("서명 경로 읽기 실패: {}", e))?;
            let n1 = rewrite_if_under_src(&s1, &src_dir_norm);
            let n2 = rewrite_if_under_src(&s2, &src_dir_norm);
            if n1.is_some() || n2.is_some() {
                if n1.is_some() {
                    rewritten += 1;
                }
                if n2.is_some() {
                    rewritten += 1;
                }
                site_updates.push((id, n1.unwrap_or(s1), n2.unwrap_or(s2)));
            }
        }
    }
    for (id, s1, s2) in site_updates {
        conn.execute(
            "UPDATE sites SET sig_safety = ?1, sig_site = ?2 WHERE id = ?3",
            rusqlite::params![s1, s2, id],
        )
        .map_err(|e| format!("서명 경로 재작성 실패: {}", e))?;
    }

    Ok(rewritten)
}

pub fn import_from_dir(src_dir: &Path, dst_data_dir: &Path) -> Result<ImportResult, String> {
    let src_db = src_dir.join("safety.db");
    if !src_db.is_file() {
        return Err("원본 SafetyCash DB를 찾을 수 없습니다.".to_string());
    }

    let periodic_dir = super::periodic_dir(dst_data_dir);
    let dst_db = super::db_path(dst_data_dir);

    if dst_db.is_file() {
        let existing_conn = db::open_readonly(&dst_db)?;
        let count = db::count_table(&existing_conn, "sites").unwrap_or(0);
        if count > 0 {
            return Err("이미 데이터가 있습니다.".to_string());
        }
    }

    let periodic_existed = periodic_dir.exists();
    if !periodic_existed {
        std::fs::create_dir_all(&periodic_dir)
            .map_err(|e| format!("periodic 폴더 생성 실패: {}", e))?;
    }
    let mut guard = RollbackGuard::new(periodic_dir.clone(), !periodic_existed);

    if !dst_db.exists() {
        guard.created_db_files.push(dst_db.clone());
        guard
            .created_db_files
            .push(periodic_dir.join("safety.db-wal"));
        guard
            .created_db_files
            .push(periodic_dir.join("safety.db-shm"));
    }

    let src_conn = db::open_readonly(&src_db)?;
    let src_counts = read_table_counts(&src_conn)?;

    let mut dst_conn = db::open_connection(&dst_db)?;
    {
        let backup = Backup::new(&src_conn, &mut dst_conn)
            .map_err(|e| format!("DB 백업 초기화 실패: {}", e))?;
        backup
            .run_to_completion(100, Duration::from_millis(10), None)
            .map_err(|e| format!("DB 백업 복사 실패: {}", e))?;
    }
    drop(src_conn);

    db::init_db(&dst_conn)?;
    let rewritten_paths = rewrite_paths_in_db(&dst_conn, src_dir)?;

    let (p_files, p_src_bytes, p_dst_bytes) =
        copy_dir_recursive(&src_dir.join("photos"), &periodic_dir.join("photos"), &mut guard)?;
    let (s_files, s_src_bytes, s_dst_bytes) = copy_dir_recursive(
        &src_dir.join("signatures"),
        &periodic_dir.join("signatures"),
        &mut guard,
    )?;

    let total_files = p_files + s_files;
    let total_src_bytes = p_src_bytes + s_src_bytes;
    let total_dst_bytes = p_dst_bytes + s_dst_bytes;
    if total_src_bytes != total_dst_bytes {
        return Err(format!(
            "복사 바이트 수 불일치(원본 {}, 대상 {})로 롤백했습니다.",
            total_src_bytes, total_dst_bytes
        ));
    }

    let exports_dir = periodic_dir.join("exports");
    if !exports_dir.exists() {
        std::fs::create_dir_all(&exports_dir)
            .map_err(|e| format!("exports 폴더 생성 실패: {}", e))?;
        guard.created_dirs.push(exports_dir);
    }

    let dst_counts = read_table_counts(&dst_conn)?;
    if dst_counts != src_counts {
        return Err("가져오기 검증 실패: 원본과 대상 행 수가 일치하지 않아 롤백했습니다.".to_string());
    }

    guard.disarm();
    Ok(ImportResult {
        sites: dst_counts.sites,
        months: dst_counts.months,
        items: dst_counts.items,
        photos: dst_counts.photos,
        files: total_files,
        rewritten_paths,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("dayrep_periodic_{}_{}", label, nanos));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sha256_bytes(path: &Path) -> Vec<u8> {
        // Simple deterministic FNV/byte-exact check without extra crate: compare exact bytes!
        std::fs::read(path).unwrap()
    }

    #[test]
    fn test_new_db_schema_and_idempotent_migration() {
        let tmp = make_temp_dir("schema");
        let db_file = tmp.join("periodic").join("safety.db");
        let conn = db::open_connection(&db_file).unwrap();
        db::init_db(&conn).unwrap();
        // Run twice for idempotency
        db::init_db(&conn).unwrap();

        let p_cols = db::table_columns(&conn, "photos").unwrap();
        assert!(p_cols.contains(&"ev_photo_id".to_string()));
        assert!(p_cols.contains(&"shot_date".to_string()));
        let s_cols = db::table_columns(&conn, "sites").unwrap();
        assert!(s_cols.contains(&"sig_safety_adj".to_string()));
        let uv: i64 = conn
            .query_row("PRAGMA user_version;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(uv, 1);

        drop(conn);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_old_schema_migration() {
        let tmp = make_temp_dir("old_schema");
        let db_file = tmp.join("safety.db");
        let conn = Connection::open(&db_file).unwrap();
        conn.execute_batch(
            "CREATE TABLE sites (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);
             CREATE TABLE months (id INTEGER PRIMARY KEY AUTOINCREMENT, site_id INTEGER NOT NULL, ym TEXT NOT NULL);
             CREATE TABLE evidence_boards (id INTEGER PRIMARY KEY AUTOINCREMENT, month_id INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '');
             CREATE TABLE photos (id INTEGER PRIMARY KEY AUTOINCREMENT, month_id INTEGER NOT NULL, kind TEXT NOT NULL, file_path TEXT NOT NULL);
             INSERT INTO sites (name) VALUES ('테스트현장');
             INSERT INTO months (site_id, ym) VALUES (1, '2026-10');",
        )
        .unwrap();

        db::init_db(&conn).unwrap();

        let p_cols = db::table_columns(&conn, "photos").unwrap();
        assert!(p_cols.contains(&"rotation".to_string()));
        assert!(p_cols.contains(&"ev_photo_id".to_string()));
        let s_cols = db::table_columns(&conn, "sites").unwrap();
        assert!(s_cols.contains(&"sig_safety".to_string()));
        let ev_mode: String = conn
            .query_row("SELECT evidence_date_mode FROM months WHERE id = 1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(ev_mode, "receipt");

        drop(conn);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_import_preserves_source_rewrites_paths_and_blocks_nonempty() {
        let src_dir = make_temp_dir("src_한글");
        let dst_dir = make_temp_dir("dst_한글");

        std::fs::create_dir_all(src_dir.join("photos").join("2026-10")).unwrap();
        std::fs::create_dir_all(src_dir.join("signatures").join("1")).unwrap();
        std::fs::create_dir_all(src_dir.join("exports")).unwrap();
        std::fs::write(src_dir.join("ai_settings.json"), b"{\"api_key\":\"SECRET\"}").unwrap();

        let photo_file = src_dir.join("photos").join("2026-10").join("p1.jpg");
        std::fs::write(&photo_file, b"FAKEJPEGDATA").unwrap();
        let sig_file = src_dir.join("signatures").join("1").join("s1.png");
        std::fs::write(&sig_file, b"FAKEPNGDATA").unwrap();

        let src_db = src_dir.join("safety.db");
        {
            let conn = Connection::open(&src_db).unwrap();
            // Old-ish schema + absolute path under src_dir + relative path
            conn.execute_batch(db::SCHEMA_SQL).unwrap();
            let abs_photo = photo_file.to_string_lossy().to_string();
            let abs_sig = sig_file.to_string_lossy().to_string();
            conn.execute(
                "INSERT INTO sites (name, sig_safety) VALUES ('한글현장', ?1)",
                rusqlite::params![abs_sig],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO months (site_id, ym, evidence_date_mode) VALUES (1, '2026-10', 'user')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO items (month_id, category, description, amount) VALUES (1, 1, '안전모', 50000)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO photos (month_id, kind, file_path) VALUES (1, 'site', ?1)",
                rusqlite::params![abs_photo],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO photos (month_id, kind, file_path) VALUES (1, 'evidence', 'photos/2026-10/p1.jpg')",
                [],
            )
            .unwrap();
        }
        let before_bytes = sha256_bytes(&src_db);

        let res = import_from_dir(&src_dir, &dst_dir).unwrap();
        assert_eq!(res.sites, 1);
        assert_eq!(res.months, 1);
        assert_eq!(res.items, 1);
        assert_eq!(res.photos, 2);
        assert_eq!(res.files, 2);
        assert_eq!(res.rewritten_paths, 2);

        // Source DB bytes unchanged
        assert_eq!(sha256_bytes(&src_db), before_bytes);
        // Sensitive files not copied
        assert!(!dst_dir.join("periodic").join("ai_settings.json").exists());
        assert!(!dst_dir.join("periodic").join("exports").join("dummy").exists());

        // Check rewritten paths in dst DB
        let dst_conn = db::open_readonly(&dst_dir.join("periodic").join("safety.db")).unwrap();
        let fp1: String = dst_conn
            .query_row("SELECT file_path FROM photos WHERE id = 1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(fp1, "photos/2026-10/p1.jpg");
        let sig1: String = dst_conn
            .query_row("SELECT sig_safety FROM sites WHERE id = 1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(sig1, "signatures/1/s1.png");
        drop(dst_conn);

        // Second import must be rejected
        let err = import_from_dir(&src_dir, &dst_dir).unwrap_err();
        assert!(err.contains("이미 데이터가 있습니다"));

        let _ = std::fs::remove_dir_all(&src_dir);
        let _ = std::fs::remove_dir_all(&dst_dir);
    }

    #[test]
    fn test_import_rollback_on_file_conflict() {
        let src_dir = make_temp_dir("rb_src");
        let dst_dir = make_temp_dir("rb_dst");

        std::fs::create_dir_all(src_dir.join("photos")).unwrap();
        std::fs::write(src_dir.join("photos").join("dup.jpg"), b"SRC").unwrap();

        {
            let conn = Connection::open(src_dir.join("safety.db")).unwrap();
            conn.execute_batch(db::SCHEMA_SQL).unwrap();
            conn.execute("INSERT INTO sites (name) VALUES ('롤백현장')", []).unwrap();
        }

        // Pre-create conflicting file in dst periodic/photos/dup.jpg (no DB yet)
        std::fs::create_dir_all(dst_dir.join("periodic").join("photos")).unwrap();
        let existing_file = dst_dir.join("periodic").join("photos").join("dup.jpg");
        std::fs::write(&existing_file, b"EXISTING").unwrap();

        let err = import_from_dir(&src_dir, &dst_dir).unwrap_err();
        assert!(err.contains("이미 존재"));

        // Rollback must have removed newly created safety.db while keeping pre-existing dup.jpg intact
        assert!(!dst_dir.join("periodic").join("safety.db").exists());
        assert_eq!(std::fs::read(&existing_file).unwrap(), b"EXISTING");

        let _ = std::fs::remove_dir_all(&src_dir);
        let _ = std::fs::remove_dir_all(&dst_dir);
    }
}
