use rusqlite::{Connection, OpenFlags};
use std::path::Path;
use std::time::Duration;

pub const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS sites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    company TEXT DEFAULT '',
    address TEXT DEFAULT '',
    ceo TEXT DEFAULT '',
    contract_amount INTEGER DEFAULT 0,
    period TEXT DEFAULT '',
    client TEXT DEFAULT '',
    safety_budget INTEGER DEFAULT 0,
    safety_manager TEXT DEFAULT '',
    site_manager TEXT DEFAULT '',
    sig_safety TEXT DEFAULT '',
    sig_site TEXT DEFAULT '',
    sig_safety_adj TEXT DEFAULT '',
    sig_site_adj TEXT DEFAULT '',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS site_opening (
    site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    category INTEGER NOT NULL,
    amount INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (site_id, category)
);

CREATE TABLE IF NOT EXISTS months (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    ym TEXT NOT NULL,
    progress_rate REAL NOT NULL DEFAULT 0.0,
    written_date TEXT DEFAULT '',
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    evidence_per_page INTEGER DEFAULT 2,
    evidence_fit TEXT DEFAULT 'fit',
    show_signature INTEGER DEFAULT 1,
    site_date_mode TEXT DEFAULT 'user',
    evidence_date_mode TEXT DEFAULT 'receipt',
    UNIQUE (site_id, ym)
);

CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    month_id INTEGER NOT NULL REFERENCES months(id) ON DELETE CASCADE,
    category INTEGER NOT NULL,
    used_date TEXT DEFAULT '',
    description TEXT DEFAULT '',
    qty REAL NOT NULL DEFAULT 0.0,
    unit_price INTEGER NOT NULL DEFAULT 0,
    amount INTEGER NOT NULL DEFAULT 0,
    vat_amount INTEGER,
    sort_order INTEGER DEFAULT 0,
    source_photo_id INTEGER DEFAULT NULL
);

CREATE TABLE IF NOT EXISTS evidence_boards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    month_id INTEGER NOT NULL REFERENCES months(id) ON DELETE CASCADE,
    name TEXT NOT NULL DEFAULT '',
    per_page INTEGER NOT NULL DEFAULT 1,
    fit_mode TEXT NOT NULL DEFAULT 'fit',
    date_mode TEXT DEFAULT 'receipt',
    sort_order INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS photos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    month_id INTEGER NOT NULL REFERENCES months(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    file_path TEXT NOT NULL,
    location TEXT DEFAULT '',
    taken_date TEXT DEFAULT '',
    shot_date TEXT DEFAULT NULL,
    content TEXT DEFAULT '',
    amount INTEGER,
    item_id INTEGER REFERENCES items(id) ON DELETE SET NULL,
    rotation INTEGER DEFAULT 0,
    stamp INTEGER DEFAULT 1,
    sort_order INTEGER DEFAULT 0,
    board_id INTEGER REFERENCES evidence_boards(id) ON DELETE SET NULL,
    ev_photo_id INTEGER REFERENCES photos(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_months_site_id ON months(site_id);
CREATE INDEX IF NOT EXISTS idx_items_month_id ON items(month_id);
CREATE INDEX IF NOT EXISTS idx_photos_month_id ON photos(month_id);
CREATE INDEX IF NOT EXISTS idx_evidence_boards_month_id ON evidence_boards(month_id);

CREATE TABLE IF NOT EXISTS ai_applied_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    site_id INTEGER NOT NULL,
    month_id INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    filename TEXT,
    applied_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_ai_applied_site_sha ON ai_applied_files(site_id, sha256);
"#;

pub fn open_connection(db_path: &Path) -> Result<Connection, String> {
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("주기별 저장소 폴더 생성 실패: {}", e))?;
    }
    let conn = Connection::open(db_path)
        .map_err(|e| format!("주기별 DB 열기 실패: {}", e))?;
    conn.busy_timeout(Duration::from_secs(10))
        .map_err(|e| format!("주기별 DB 타임아웃 설정 실패: {}", e))?;
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .map_err(|e| format!("주기별 DB 외래키 설정 실패: {}", e))?;
    Ok(conn)
}

pub fn open_readonly(db_path: &Path) -> Result<Connection, String> {
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| format!("DB 읽기 전용 열기 실패: {}", e))?;
    conn.busy_timeout(Duration::from_secs(10))
        .map_err(|e| format!("DB 타임아웃 설정 실패: {}", e))?;
    Ok(conn)
}

pub fn table_columns(conn: &Connection, table: &str) -> Result<Vec<String>, String> {
    let sql = format!("PRAGMA table_info({});", table);
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("테이블 정보 조회 실패({}): {}", table, e))?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| format!("테이블 컬럼 읽기 실패({}): {}", table, e))?;
    let mut cols = Vec::new();
    for r in rows {
        cols.push(r.map_err(|e| format!("컬럼명 파싱 실패({}): {}", table, e))?);
    }
    Ok(cols)
}

pub fn count_table(conn: &Connection, table: &str) -> Result<i64, String> {
    let sql = format!("SELECT COUNT(*) FROM {};", table);
    conn.query_row(&sql, [], |row| row.get::<_, i64>(0))
        .map_err(|e| format!("행 수 조회 실패({}): {}", table, e))
}

fn ensure_column(conn: &Connection, cols: &[String], table: &str, col: &str, alter_sql: &str) -> Result<(), String> {
    if !cols.iter().any(|c| c == col) {
        conn.execute(alter_sql, [])
            .map_err(|e| format!("마이그레이션 컬럼 추가 실패({}.{}): {}", table, col, e))?;
    }
    Ok(())
}

/// 원본 core/db.py init_db 포팅 (단, shot_date EXIF 채우기 마이그레이션은 사진 단계 DR에서 별도 구현)
pub fn init_db(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|e| format!("마이그레이션 트랜잭션 시작 실패: {}", e))?;

    let res = (|| -> Result<(), String> {
        conn.execute_batch(SCHEMA_SQL)
            .map_err(|e| format!("스키마 생성 실패: {}", e))?;

        let p_cols = table_columns(conn, "photos")?;
        ensure_column(conn, &p_cols, "photos", "rotation", "ALTER TABLE photos ADD COLUMN rotation INTEGER DEFAULT 0")?;
        ensure_column(conn, &p_cols, "photos", "stamp", "ALTER TABLE photos ADD COLUMN stamp INTEGER DEFAULT 1")?;
        ensure_column(conn, &p_cols, "photos", "board_id", "ALTER TABLE photos ADD COLUMN board_id INTEGER")?;
        ensure_column(conn, &p_cols, "photos", "shot_date", "ALTER TABLE photos ADD COLUMN shot_date TEXT DEFAULT NULL")?;
        ensure_column(conn, &p_cols, "photos", "ev_photo_id", "ALTER TABLE photos ADD COLUMN ev_photo_id INTEGER REFERENCES photos(id) ON DELETE SET NULL")?;

        let m_cols = table_columns(conn, "months")?;
        ensure_column(conn, &m_cols, "months", "evidence_per_page", "ALTER TABLE months ADD COLUMN evidence_per_page INTEGER DEFAULT 2")?;
        ensure_column(conn, &m_cols, "months", "evidence_fit", "ALTER TABLE months ADD COLUMN evidence_fit TEXT DEFAULT 'fit'")?;
        ensure_column(conn, &m_cols, "months", "show_signature", "ALTER TABLE months ADD COLUMN show_signature INTEGER DEFAULT 1")?;
        ensure_column(conn, &m_cols, "months", "site_date_mode", "ALTER TABLE months ADD COLUMN site_date_mode TEXT DEFAULT 'user'")?;
        ensure_column(conn, &m_cols, "months", "evidence_date_mode", "ALTER TABLE months ADD COLUMN evidence_date_mode TEXT DEFAULT 'receipt'")?;

        let eb_cols = table_columns(conn, "evidence_boards")?;
        ensure_column(conn, &eb_cols, "evidence_boards", "date_mode", "ALTER TABLE evidence_boards ADD COLUMN date_mode TEXT DEFAULT 'receipt'")?;

        let s_cols = table_columns(conn, "sites")?;
        ensure_column(conn, &s_cols, "sites", "sig_safety", "ALTER TABLE sites ADD COLUMN sig_safety TEXT DEFAULT ''")?;
        ensure_column(conn, &s_cols, "sites", "sig_site", "ALTER TABLE sites ADD COLUMN sig_site TEXT DEFAULT ''")?;
        ensure_column(conn, &s_cols, "sites", "sig_safety_adj", "ALTER TABLE sites ADD COLUMN sig_safety_adj TEXT DEFAULT ''")?;
        ensure_column(conn, &s_cols, "sites", "sig_site_adj", "ALTER TABLE sites ADD COLUMN sig_site_adj TEXT DEFAULT ''")?;

        let i_cols = table_columns(conn, "items")?;
        ensure_column(conn, &i_cols, "items", "source_photo_id", "ALTER TABLE items ADD COLUMN source_photo_id INTEGER DEFAULT NULL")?;

        let user_ver: i64 = conn
            .query_row("PRAGMA user_version;", [], |row| row.get(0))
            .map_err(|e| format!("DB user_version 조회 실패: {}", e))?;
        if user_ver < 1 {
            conn.execute(
                "UPDATE months SET evidence_date_mode = 'receipt' WHERE evidence_date_mode IS NULL OR evidence_date_mode IN ('', 'user')",
                [],
            )
            .map_err(|e| format!("months 증빙 날짜 마이그레이션 실패: {}", e))?;
            conn.execute(
                "UPDATE evidence_boards SET date_mode = 'receipt' WHERE date_mode IS NULL OR date_mode IN ('', 'user')",
                [],
            )
            .map_err(|e| format!("evidence_boards 증빙 날짜 마이그레이션 실패: {}", e))?;
            conn.execute_batch("PRAGMA user_version = 1;")
                .map_err(|e| format!("DB user_version 갱신 실패: {}", e))?;
        }
        Ok(())
    })();

    if let Err(err) = res {
        let _ = conn.execute_batch("ROLLBACK;");
        return Err(err);
    }

    conn.execute_batch("COMMIT;")
        .map_err(|e| format!("마이그레이션 커밋 실패: {}", e))?;

    let mode: String = conn
        .query_row("PRAGMA journal_mode;", [], |row| row.get(0))
        .unwrap_or_default();
    let mode_lower = mode.to_lowercase();
    if mode_lower != "wal" && mode_lower != "memory" {
        let _: String = conn
            .query_row("PRAGMA journal_mode=WAL;", [], |row| row.get(0))
            .map_err(|e| format!("WAL 모드 설정 실패: {}", e))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_migrate_items_source_photo_id_idempotent_and_preserves_rows() {
        let conn = Connection::open_in_memory().unwrap();
        // 구버전 스키마(items.source_photo_id 없음)
        conn.execute_batch(
            "
            CREATE TABLE sites (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);
            CREATE TABLE months (id INTEGER PRIMARY KEY AUTOINCREMENT, site_id INTEGER NOT NULL, ym TEXT NOT NULL);
            CREATE TABLE items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                month_id INTEGER NOT NULL,
                category INTEGER NOT NULL,
                used_date TEXT DEFAULT '',
                description TEXT DEFAULT '',
                qty REAL NOT NULL DEFAULT 0.0,
                unit_price INTEGER NOT NULL DEFAULT 0,
                amount INTEGER NOT NULL DEFAULT 0,
                vat_amount INTEGER,
                sort_order INTEGER DEFAULT 0
            );
            INSERT INTO sites (id, name) VALUES (1, '구현장');
            INSERT INTO months (id, site_id, ym) VALUES (1, 1, '2026-10');
            INSERT INTO items (month_id, category, description, amount) VALUES (1, 2, '기존항목', 50000);
            ",
        )
        .unwrap();

        init_db(&conn).unwrap();
        // 멱등성: 두 번째 실행도 오류 없음
        init_db(&conn).unwrap();

        let cols = table_columns(&conn, "items").unwrap();
        assert!(cols.iter().any(|c| c == "source_photo_id"));

        let (desc, amt, src): (String, i64, Option<i64>) = conn
            .query_row(
                "SELECT description, amount, source_photo_id FROM items WHERE id = 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(desc, "기존항목");
        assert_eq!(amt, 50000);
        assert_eq!(src, None);
    }
}
