use super::db;
use super::domain::{
    calc::{compute_gapji, GapjiItem},
    photodate::{build_date_maps, sort_site_photos_by_display},
    sorting::{sort_items, sort_photos},
};
use rusqlite::{params, types::Value as SqlValue, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};

pub fn api_err(status: u16, detail: impl Into<Value>) -> String {
    json!({
        "status": status,
        "detail": detail.into(),
    })
    .to_string()
}

pub(crate) fn open_ready_db(data_dir: &Path) -> Result<Connection, String> {
    let db_file = super::db_path(data_dir);
    let conn = db::open_connection(&db_file).map_err(|e| api_err(500, e))?;
    db::init_db(&conn).map_err(|e| api_err(500, e))?;
    Ok(conn)
}

fn is_valid_ym(ym: &str) -> bool {
    let b = ym.as_bytes();
    if b.len() != 7 || b[4] != b'-' {
        return false;
    }
    if !b[0..4].iter().all(|c| c.is_ascii_digit()) {
        return false;
    }
    if !b[5..7].iter().all(|c| c.is_ascii_digit()) {
        return false;
    }
    let m: u8 = ym[5..7].parse().unwrap_or(0);
    (1..=12).contains(&m)
}

pub(crate) fn safe_photo_delete_path(periodic_dir: &Path, rel_path: &str) -> Option<PathBuf> {
    let trimmed = rel_path.trim();
    if trimmed.is_empty() {
        return None;
    }
    let p = Path::new(trimmed);
    if p.is_absolute() {
        return None;
    }
    let mut comps = p.components();
    let first = comps.next()?;
    match first {
        Component::Normal(s) if s == "photos" => {}
        _ => return None,
    }
    for c in comps {
        match c {
            Component::Normal(_) => {}
            _ => return None,
        }
    }
    let photos_root = periodic_dir.join("photos");
    let full = periodic_dir.join(p);
    if full.starts_with(&photos_root) {
        Some(full)
    } else {
        None
    }
}

pub(crate) fn unlink_safe_photos(periodic_dir: &Path, rel_paths: &[String]) {
    for rel in rel_paths {
        if let Some(fp) = safe_photo_delete_path(periodic_dir, rel) {
            if fp.is_file() {
                let _ = std::fs::remove_file(fp);
            }
        }
    }
}

fn read_opening_map(conn: &Connection, site_id: i64) -> Result<Map<String, Value>, String> {
    let mut map = HashMap::<i64, i64>::new();
    let mut stmt = conn
        .prepare("SELECT category, amount FROM site_opening WHERE site_id = ?1")
        .map_err(|e| api_err(500, format!("개시누계 조회 실패: {}", e)))?;
    let rows = stmt
        .query_map(params![site_id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))
        .map_err(|e| api_err(500, format!("개시누계 읽기 실패: {}", e)))?;
    for r in rows {
        let (cat, amt) = r.map_err(|e| api_err(500, format!("개시누계 파싱 실패: {}", e)))?;
        map.insert(cat, amt);
    }
    let mut obj = Map::new();
    for c in 1..=9 {
        let amt = *map.get(&c).unwrap_or(&0);
        obj.insert(c.to_string(), json!(amt));
    }
    Ok(obj)
}

fn row_to_site_value(row: &rusqlite::Row<'_>, opening: Map<String, Value>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row.get::<_, i64>("id")?,
        "name": row.get::<_, String>("name")?,
        "company": row.get::<_, Option<String>>("company")?.unwrap_or_default(),
        "address": row.get::<_, Option<String>>("address")?.unwrap_or_default(),
        "ceo": row.get::<_, Option<String>>("ceo")?.unwrap_or_default(),
        "contract_amount": row.get::<_, Option<i64>>("contract_amount")?.unwrap_or(0),
        "period": row.get::<_, Option<String>>("period")?.unwrap_or_default(),
        "client": row.get::<_, Option<String>>("client")?.unwrap_or_default(),
        "safety_budget": row.get::<_, Option<i64>>("safety_budget")?.unwrap_or(0),
        "safety_manager": row.get::<_, Option<String>>("safety_manager")?.unwrap_or_default(),
        "site_manager": row.get::<_, Option<String>>("site_manager")?.unwrap_or_default(),
        "sig_safety": row.get::<_, Option<String>>("sig_safety")?.unwrap_or_default(),
        "sig_site": row.get::<_, Option<String>>("sig_site")?.unwrap_or_default(),
        "sig_safety_adj": row.get::<_, Option<String>>("sig_safety_adj")?.unwrap_or_default(),
        "sig_site_adj": row.get::<_, Option<String>>("sig_site_adj")?.unwrap_or_default(),
        "created_at": row.get::<_, Option<String>>("created_at")?.unwrap_or_default(),
        "opening": Value::Object(opening),
    }))
}

pub(crate) fn fetch_site_dict(conn: &Connection, site_id: i64) -> Result<Option<Value>, String> {
    let mut stmt = conn
        .prepare("SELECT * FROM sites WHERE id = ?1")
        .map_err(|e| api_err(500, format!("현장 조회 실패: {}", e)))?;
    let opening = read_opening_map(conn, site_id)?;
    stmt.query_row(params![site_id], |r| row_to_site_value(r, opening.clone()))
        .optional()
        .map_err(|e| api_err(500, format!("현장 읽기 실패: {}", e)))
}

fn row_to_month_value(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row.get::<_, i64>("id")?,
        "site_id": row.get::<_, i64>("site_id")?,
        "ym": row.get::<_, String>("ym")?,
        "progress_rate": row.get::<_, f64>("progress_rate")?,
        "written_date": row.get::<_, Option<String>>("written_date")?.unwrap_or_default(),
        "updated_at": row.get::<_, Option<String>>("updated_at")?.unwrap_or_default(),
        "evidence_per_page": row.get::<_, Option<i64>>("evidence_per_page")?.unwrap_or(2),
        "evidence_fit": row.get::<_, Option<String>>("evidence_fit")?.unwrap_or_else(|| "fit".to_string()),
        "show_signature": row.get::<_, Option<i64>>("show_signature")?.unwrap_or(1),
        "site_date_mode": row.get::<_, Option<String>>("site_date_mode")?.unwrap_or_else(|| "user".to_string()),
        "evidence_date_mode": row.get::<_, Option<String>>("evidence_date_mode")?.unwrap_or_else(|| "receipt".to_string()),
    }))
}

pub(crate) fn fetch_month_dict(conn: &Connection, month_id: i64) -> Result<Option<Value>, String> {
    let mut stmt = conn
        .prepare("SELECT * FROM months WHERE id = ?1")
        .map_err(|e| api_err(500, format!("월 조회 실패: {}", e)))?;
    stmt.query_row(params![month_id], row_to_month_value)
        .optional()
        .map_err(|e| api_err(500, format!("월 읽기 실패: {}", e)))
}

pub fn list_sites(data_dir: &Path) -> Result<Value, String> {
    let conn = open_ready_db(data_dir)?;
    let mut stmt = conn
        .prepare("SELECT * FROM sites ORDER BY id ASC")
        .map_err(|e| api_err(500, format!("현장 목록 조회 실패: {}", e)))?;
    let mut rows = stmt
        .query([])
        .map_err(|e| api_err(500, format!("현장 목록 실행 실패: {}", e)))?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().map_err(|e| api_err(500, format!("현장 행 읽기 실패: {}", e)))? {
        let id: i64 = r.get("id").map_err(|e| api_err(500, e.to_string()))?;
        let opening = read_opening_map(&conn, id)?;
        out.push(row_to_site_value(r, opening).map_err(|e| api_err(500, e.to_string()))?);
    }
    Ok(Value::Array(out))
}

pub fn get_site(data_dir: &Path, site_id: i64) -> Result<Value, String> {
    let conn = open_ready_db(data_dir)?;
    fetch_site_dict(&conn, site_id)?
        .ok_or_else(|| api_err(404, "현장을 찾을 수 없습니다."))
}

fn val_str(obj: &Map<String, Value>, key: &str) -> String {
    obj.get(key)
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string()
}

fn val_i64(obj: &Map<String, Value>, key: &str) -> i64 {
    obj.get(key).and_then(|v| v.as_i64()).unwrap_or(0)
}

pub fn create_site(data_dir: &Path, payload: Value) -> Result<Value, String> {
    let obj = payload
        .as_object()
        .ok_or_else(|| api_err(400, "요청 형식이 올바르지 않습니다."))?;
    let name = obj
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if name.is_empty() {
        return Err(api_err(400, "현장 이름은 비워둘 수 없습니다."));
    }

    let mut conn = open_ready_db(data_dir)?;
    let dup: Option<i64> = conn
        .query_row("SELECT id FROM sites WHERE name = ?1", params![&name], |r| r.get(0))
        .optional()
        .map_err(|e| api_err(500, format!("현장 중복 확인 실패: {}", e)))?;
    if dup.is_some() {
        return Err(api_err(409, format!("동일한 이름의 현장('{}')이 이미 존재합니다.", name)));
    }

    let tx = conn
        .transaction()
        .map_err(|e| api_err(500, format!("트랜잭션 시작 실패: {}", e)))?;

    tx.execute(
        "INSERT INTO sites (name, company, address, ceo, contract_amount, period, client, safety_budget, safety_manager, site_manager)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            name,
            val_str(obj, "company"),
            val_str(obj, "address"),
            val_str(obj, "ceo"),
            val_i64(obj, "contract_amount"),
            val_str(obj, "period"),
            val_str(obj, "client"),
            val_i64(obj, "safety_budget"),
            val_str(obj, "safety_manager"),
            val_str(obj, "site_manager"),
        ],
    )
    .map_err(|e| api_err(500, format!("현장 생성 실패: {}", e)))?;
    let site_id = tx.last_insert_rowid();

    let opening_obj = obj.get("opening").and_then(|v| v.as_object());
    for c in 1..=9 {
        let amt = opening_obj
            .and_then(|m| m.get(&c.to_string()))
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        tx.execute(
            "INSERT INTO site_opening (site_id, category, amount) VALUES (?1, ?2, ?3)",
            params![site_id, c, amt],
        )
        .map_err(|e| api_err(500, format!("개시누계 초기화 실패: {}", e)))?;
    }

    tx.commit()
        .map_err(|e| api_err(500, format!("현장 저장 커밋 실패: {}", e)))?;

    fetch_site_dict(&conn, site_id)?
        .ok_or_else(|| api_err(500, "생성된 현장을 조회할 수 없습니다."))
}

pub fn update_site(data_dir: &Path, site_id: i64, payload: Value) -> Result<Value, String> {
    let obj = payload
        .as_object()
        .ok_or_else(|| api_err(400, "요청 형식이 올바르지 않습니다."))?;
    let conn = open_ready_db(data_dir)?;
    if fetch_site_dict(&conn, site_id)?.is_none() {
        return Err(api_err(404, "현장을 찾을 수 없습니다."));
    }

    const STR_FIELDS: [&str; 8] = [
        "name",
        "company",
        "address",
        "ceo",
        "period",
        "client",
        "safety_manager",
        "site_manager",
    ];
    const INT_FIELDS: [&str; 2] = ["contract_amount", "safety_budget"];

    let mut sets: Vec<String> = Vec::new();
    let mut vals: Vec<SqlValue> = Vec::new();

    for &col in &STR_FIELDS {
        if let Some(v) = obj.get(col) {
            if v.is_null() {
                if col == "name" {
                    return Err(api_err(400, "현장 이름은 비워둘 수 없습니다."));
                }
                sets.push(format!("{} = ?{}", col, vals.len() + 1));
                vals.push(SqlValue::Null);
            } else if let Some(s) = v.as_str() {
                let s_val = if col == "name" {
                    let t = s.trim();
                    if t.is_empty() {
                        return Err(api_err(400, "현장 이름은 비워둘 수 없습니다."));
                    }
                    t.to_string()
                } else {
                    s.to_string()
                };
                sets.push(format!("{} = ?{}", col, vals.len() + 1));
                vals.push(SqlValue::Text(s_val));
            } else {
                return Err(api_err(400, format!("{} 필드는 문자열이어야 합니다.", col)));
            }
        }
    }

    for &col in &INT_FIELDS {
        if let Some(v) = obj.get(col) {
            if v.is_null() {
                sets.push(format!("{} = ?{}", col, vals.len() + 1));
                vals.push(SqlValue::Null);
            } else if let Some(n) = v.as_i64() {
                sets.push(format!("{} = ?{}", col, vals.len() + 1));
                vals.push(SqlValue::Integer(n));
            } else {
                return Err(api_err(400, format!("{} 필드는 정수여야 합니다.", col)));
            }
        }
    }

    if !sets.is_empty() {
        let id_idx = vals.len() + 1;
        vals.push(SqlValue::Integer(site_id));
        let sql = format!("UPDATE sites SET {} WHERE id = ?{}", sets.join(", "), id_idx);
        conn.execute(&sql, rusqlite::params_from_iter(vals))
            .map_err(|e| api_err(500, format!("현장 수정 실패: {}", e)))?;
    }

    fetch_site_dict(&conn, site_id)?
        .ok_or_else(|| api_err(404, "현장을 찾을 수 없습니다."))
}

pub fn delete_site(data_dir: &Path, site_id: i64) -> Result<Value, String> {
    let conn = open_ready_db(data_dir)?;
    let site = fetch_site_dict(&conn, site_id)?
        .ok_or_else(|| api_err(404, "현장을 찾을 수 없습니다."))?;
    let sig_paths = [
        site["sig_safety"].as_str().unwrap_or_default().to_string(),
        site["sig_site"].as_str().unwrap_or_default().to_string(),
    ];
    conn.execute("DELETE FROM sites WHERE id = ?1", params![site_id])
        .map_err(|e| api_err(500, format!("현장 삭제 실패: {}", e)))?;
    super::signature::unlink_safe_signatures(&super::periodic_dir(data_dir), &sig_paths);
    Ok(json!({ "ok": true }))
}

pub fn update_opening(data_dir: &Path, site_id: i64, payload: Value) -> Result<Value, String> {
    let obj = payload
        .as_object()
        .ok_or_else(|| api_err(400, "요청 형식이 올바르지 않습니다."))?;
    let mut conn = open_ready_db(data_dir)?;
    if fetch_site_dict(&conn, site_id)?.is_none() {
        return Err(api_err(404, "현장을 찾을 수 없습니다."));
    }

    let tx = conn
        .transaction()
        .map_err(|e| api_err(500, format!("개시누계 트랜잭션 실패: {}", e)))?;
    for (k, v) in obj {
        let cat_id: i64 = k
            .parse()
            .map_err(|_| api_err(400, format!("유효하지 않은 항목 번호: {}", k)))?;
        if (1..=9).contains(&cat_id) {
            let amt = v
                .as_i64()
                .ok_or_else(|| api_err(400, format!("개시누계 금액은 정수여야 합니다: {}", k)))?;
            tx.execute(
                "INSERT INTO site_opening (site_id, category, amount)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(site_id, category) DO UPDATE SET amount = excluded.amount",
                params![site_id, cat_id, amt],
            )
            .map_err(|e| api_err(500, format!("개시누계 갱신 실패: {}", e)))?;
        }
    }
    tx.commit()
        .map_err(|e| api_err(500, format!("개시누계 커밋 실패: {}", e)))?;

    let opening = read_opening_map(&conn, site_id)?;
    Ok(Value::Object(opening))
}

pub fn list_months(data_dir: &Path, site_id: i64) -> Result<Value, String> {
    let conn = open_ready_db(data_dir)?;
    if fetch_site_dict(&conn, site_id)?.is_none() {
        return Err(api_err(404, "현장을 찾을 수 없습니다."));
    }
    let mut stmt = conn
        .prepare("SELECT * FROM months WHERE site_id = ?1 ORDER BY ym ASC")
        .map_err(|e| api_err(500, format!("월 목록 조회 실패: {}", e)))?;
    let rows = stmt
        .query_map(params![site_id], row_to_month_value)
        .map_err(|e| api_err(500, format!("월 목록 실행 실패: {}", e)))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| api_err(500, e.to_string()))?);
    }
    Ok(Value::Array(out))
}

fn delete_month_rows(tx: &rusqlite::Transaction<'_>, month_id: i64) -> Result<Vec<String>, String> {
    let mut paths = Vec::new();
    {
        let mut stmt = tx
            .prepare("SELECT file_path FROM photos WHERE month_id = ?1")
            .map_err(|e| api_err(500, format!("월 사진 경로 조회 실패: {}", e)))?;
        let rows = stmt
            .query_map(params![month_id], |r| r.get::<_, String>(0))
            .map_err(|e| api_err(500, format!("월 사진 경로 읽기 실패: {}", e)))?;
        for r in rows {
            let p = r.map_err(|e| api_err(500, e.to_string()))?;
            if !p.is_empty() {
                paths.push(p);
            }
        }
    }
    tx.execute("DELETE FROM items WHERE month_id = ?1", params![month_id])
        .map_err(|e| api_err(500, format!("월 항목 삭제 실패: {}", e)))?;
    tx.execute("DELETE FROM photos WHERE month_id = ?1", params![month_id])
        .map_err(|e| api_err(500, format!("월 사진 삭제 실패: {}", e)))?;
    tx.execute("DELETE FROM evidence_boards WHERE month_id = ?1", params![month_id])
        .map_err(|e| api_err(500, format!("월 증빙대지 삭제 실패: {}", e)))?;
    tx.execute("DELETE FROM months WHERE id = ?1", params![month_id])
        .map_err(|e| api_err(500, format!("월 삭제 실패: {}", e)))?;
    Ok(paths)
}

pub fn create_month(data_dir: &Path, site_id: i64, payload: Value) -> Result<Value, String> {
    let obj = payload
        .as_object()
        .ok_or_else(|| api_err(400, "요청 형식이 올바르지 않습니다."))?;
    let ym = obj
        .get("ym")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if !is_valid_ym(&ym) {
        return Err(api_err(400, "ym 형식이 올바르지 않습니다(YYYY-MM)."));
    }

    let copy_from = obj
        .get("copy_from")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if copy_from.as_deref() == Some(ym.as_str()) {
        return Err(api_err(400, "copy_from은 ym과 같을 수 없습니다."));
    }
    let copy_items = obj.get("copy_items").and_then(|v| v.as_bool()).unwrap_or(false);
    let overwrite = obj.get("overwrite").and_then(|v| v.as_bool()).unwrap_or(false);

    let mut conn = open_ready_db(data_dir)?;
    if fetch_site_dict(&conn, site_id)?.is_none() {
        return Err(api_err(404, "현장을 찾을 수 없습니다."));
    }

    let tx = conn
        .transaction()
        .map_err(|e| api_err(500, format!("월 생성 트랜잭션 실패: {}", e)))?;

    let existing_id: Option<i64> = tx
        .query_row(
            "SELECT id FROM months WHERE site_id = ?1 AND ym = ?2",
            params![site_id, &ym],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| api_err(500, format!("기존 월 조회 실패: {}", e)))?;

    let mut files_to_delete: Vec<String> = Vec::new();
    if let Some(ex_id) = existing_id {
        if !overwrite {
            return Err(api_err(
                409,
                json!({
                    "msg": format!("해당 현장({})의 '{}' 월이 이미 존재합니다.", site_id, ym),
                    "existing_month_id": ex_id
                }),
            ));
        }
        files_to_delete = delete_month_rows(&tx, ex_id)?;
    }

    let mut progress_rate: f64 = 0.0;
    let mut copy_month_id: Option<i64> = None;
    let mut evidence_per_page: i64 = 2;
    let mut evidence_fit = "fit".to_string();
    let mut show_signature: i64 = 1;
    let mut site_date_mode = "user".to_string();
    let mut evidence_date_mode = "receipt".to_string();

    if let Some(ref copy_ym) = copy_from {
        let prev_row = tx
            .query_row(
                "SELECT id, progress_rate, evidence_per_page, evidence_fit, show_signature, site_date_mode, evidence_date_mode
                 FROM months WHERE site_id = ?1 AND ym = ?2",
                params![site_id, copy_ym],
                |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, f64>(1)?,
                        r.get::<_, Option<i64>>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, Option<i64>>(4)?,
                        r.get::<_, Option<String>>(5)?,
                        r.get::<_, Option<String>>(6)?,
                    ))
                },
            )
            .optional()
            .map_err(|e| api_err(500, format!("복사 원본 월 조회 실패: {}", e)))?;

        match prev_row {
            Some((cid, pr, epp, ef, ss, sdm, edm)) => {
                copy_month_id = Some(cid);
                progress_rate = pr;
                if let Some(v) = epp {
                    evidence_per_page = v;
                }
                if let Some(v) = ef {
                    evidence_fit = v;
                }
                if let Some(v) = ss {
                    show_signature = v;
                }
                if let Some(v) = sdm {
                    site_date_mode = v;
                }
                if let Some(v) = edm {
                    evidence_date_mode = v;
                }
            }
            None => {
                return Err(api_err(400, format!("복사할 원본 월('{}')을 찾을 수 없습니다.", copy_ym)));
            }
        }
    }

    tx.execute(
        "INSERT INTO months (site_id, ym, progress_rate, evidence_per_page, evidence_fit, show_signature, site_date_mode, evidence_date_mode)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            site_id,
            &ym,
            progress_rate,
            evidence_per_page,
            &evidence_fit,
            show_signature,
            &site_date_mode,
            &evidence_date_mode
        ],
    )
    .map_err(|e| api_err(500, format!("월 생성 실패: {}", e)))?;
    let month_id = tx.last_insert_rowid();

    if let Some(cid) = copy_month_id {
        let mut boards: Vec<(String, i64, String, Option<String>, i64)> = Vec::new();
        {
            let mut stmt = tx
                .prepare(
                    "SELECT name, per_page, fit_mode, date_mode, sort_order
                     FROM evidence_boards WHERE month_id = ?1
                     ORDER BY sort_order ASC, id ASC",
                )
                .map_err(|e| api_err(500, format!("증빙대지 조회 실패: {}", e)))?;
            let rows = stmt
                .query_map(params![cid], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, i64>(4)?,
                    ))
                })
                .map_err(|e| api_err(500, format!("증빙대지 읽기 실패: {}", e)))?;
            for r in rows {
                boards.push(r.map_err(|e| api_err(500, e.to_string()))?);
            }
        }
        for (b_name, b_pp, b_fm, b_dm, b_so) in boards {
            tx.execute(
                "INSERT INTO evidence_boards (month_id, name, per_page, fit_mode, date_mode, sort_order)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![month_id, b_name, b_pp, b_fm, b_dm.unwrap_or_else(|| "receipt".to_string()), b_so],
            )
            .map_err(|e| api_err(500, format!("증빙대지 복사 실패: {}", e)))?;
        }

        if copy_items {
            let mut items: Vec<(i64, Option<String>, f64, i64, i64, Option<i64>, i64)> = Vec::new();
            {
                let mut stmt = tx
                    .prepare(
                        "SELECT category, description, qty, unit_price, amount, vat_amount, sort_order
                         FROM items WHERE month_id = ?1 ORDER BY sort_order ASC, id ASC",
                    )
                    .map_err(|e| api_err(500, format!("항목 조회 실패: {}", e)))?;
                let rows = stmt
                    .query_map(params![cid], |r| {
                        Ok((
                            r.get::<_, i64>(0)?,
                            r.get::<_, Option<String>>(1)?,
                            r.get::<_, f64>(2)?,
                            r.get::<_, i64>(3)?,
                            r.get::<_, i64>(4)?,
                            r.get::<_, Option<i64>>(5)?,
                            r.get::<_, i64>(6)?,
                        ))
                    })
                    .map_err(|e| api_err(500, format!("항목 읽기 실패: {}", e)))?;
                for r in rows {
                    items.push(r.map_err(|e| api_err(500, e.to_string()))?);
                }
            }
            for (cat, desc, qty, up, amt, vat, so) in items {
                tx.execute(
                    "INSERT INTO items (month_id, category, used_date, description, qty, unit_price, amount, vat_amount, sort_order)
                     VALUES (?1, ?2, '', ?3, ?4, ?5, ?6, ?7, ?8)",
                    params![month_id, cat, desc.unwrap_or_default(), qty, up, amt, vat, so],
                )
                .map_err(|e| api_err(500, format!("항목 복사 실패: {}", e)))?;
            }
        }
    }

    tx.commit()
        .map_err(|e| api_err(500, format!("월 생성 커밋 실패: {}", e)))?;

    unlink_safe_photos(&super::periodic_dir(data_dir), &files_to_delete);

    fetch_month_dict(&conn, month_id)?
        .ok_or_else(|| api_err(500, "생성된 월을 조회할 수 없습니다."))
}

pub fn update_month(data_dir: &Path, month_id: i64, payload: Value) -> Result<Value, String> {
    let obj = payload
        .as_object()
        .ok_or_else(|| api_err(400, "요청 형식이 올바르지 않습니다."))?;
    let conn = open_ready_db(data_dir)?;
    if fetch_month_dict(&conn, month_id)?.is_none() {
        return Err(api_err(404, "월 데이터를 찾을 수 없습니다."));
    }

    let mut sets: Vec<String> = Vec::new();
    let mut vals: Vec<SqlValue> = Vec::new();

    if let Some(v) = obj.get("progress_rate") {
        if let Some(f) = v.as_f64() {
            sets.push(format!("progress_rate = ?{}", vals.len() + 1));
            vals.push(SqlValue::Real(f));
        } else if !v.is_null() {
            return Err(api_err(400, "progress_rate는 숫자여야 합니다."));
        }
    }
    if let Some(v) = obj.get("written_date") {
        if let Some(s) = v.as_str() {
            sets.push(format!("written_date = ?{}", vals.len() + 1));
            vals.push(SqlValue::Text(s.to_string()));
        } else if !v.is_null() {
            return Err(api_err(400, "written_date는 문자열이어야 합니다."));
        }
    }
    if let Some(v) = obj.get("evidence_per_page") {
        if !v.is_null() {
            let n = v
                .as_i64()
                .ok_or_else(|| api_err(400, "evidence_per_page는 1 또는 2여야 합니다."))?;
            if n != 1 && n != 2 {
                return Err(api_err(400, "evidence_per_page는 1 또는 2여야 합니다."));
            }
            sets.push(format!("evidence_per_page = ?{}", vals.len() + 1));
            vals.push(SqlValue::Integer(n));
        }
    }
    if let Some(v) = obj.get("evidence_fit") {
        if !v.is_null() {
            let s = v
                .as_str()
                .ok_or_else(|| api_err(400, "evidence_fit은 'cover' 또는 'fit'이어야 합니다."))?;
            if s != "cover" && s != "fit" {
                return Err(api_err(400, "evidence_fit은 'cover' 또는 'fit'이어야 합니다."));
            }
            sets.push(format!("evidence_fit = ?{}", vals.len() + 1));
            vals.push(SqlValue::Text(s.to_string()));
        }
    }
    if let Some(v) = obj.get("show_signature") {
        if !v.is_null() {
            let n = v
                .as_i64()
                .ok_or_else(|| api_err(400, "show_signature는 0 또는 1이어야 합니다."))?;
            if n != 0 && n != 1 {
                return Err(api_err(400, "show_signature는 0 또는 1이어야 합니다."));
            }
            sets.push(format!("show_signature = ?{}", vals.len() + 1));
            vals.push(SqlValue::Integer(n));
        }
    }
    for &col in &["site_date_mode", "evidence_date_mode"] {
        if let Some(v) = obj.get(col) {
            if !v.is_null() {
                let s = v
                    .as_str()
                    .ok_or_else(|| api_err(400, format!("{}는 'shot', 'user' 또는 'receipt'여야 합니다.", col)))?;
                if s != "shot" && s != "user" && s != "receipt" {
                    return Err(api_err(400, format!("{}는 'shot', 'user' 또는 'receipt'여야 합니다.", col)));
                }
                sets.push(format!("{} = ?{}", col, vals.len() + 1));
                vals.push(SqlValue::Text(s.to_string()));
            }
        }
    }

    if !sets.is_empty() {
        sets.push("updated_at = CURRENT_TIMESTAMP".to_string());
        let id_idx = vals.len() + 1;
        vals.push(SqlValue::Integer(month_id));
        let sql = format!("UPDATE months SET {} WHERE id = ?{}", sets.join(", "), id_idx);
        conn.execute(&sql, rusqlite::params_from_iter(vals))
            .map_err(|e| api_err(500, format!("월 수정 실패: {}", e)))?;
    }

    fetch_month_dict(&conn, month_id)?
        .ok_or_else(|| api_err(404, "월 데이터를 찾을 수 없습니다."))
}

pub fn delete_month(data_dir: &Path, month_id: i64) -> Result<Value, String> {
    let mut conn = open_ready_db(data_dir)?;
    if fetch_month_dict(&conn, month_id)?.is_none() {
        return Err(api_err(404, "월 데이터를 찾을 수 없습니다."));
    }
    let tx = conn
        .transaction()
        .map_err(|e| api_err(500, format!("월 삭제 트랜잭션 실패: {}", e)))?;
    let files_to_delete = delete_month_rows(&tx, month_id)?;
    tx.commit()
        .map_err(|e| api_err(500, format!("월 삭제 커밋 실패: {}", e)))?;

    unlink_safe_photos(&super::periodic_dir(data_dir), &files_to_delete);
    Ok(json!({ "ok": true }))
}

pub(crate) fn row_to_item_value(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row.get::<_, i64>("id")?,
        "month_id": row.get::<_, i64>("month_id")?,
        "category": row.get::<_, i64>("category")?,
        "used_date": row.get::<_, Option<String>>("used_date")?.unwrap_or_default(),
        "description": row.get::<_, Option<String>>("description")?.unwrap_or_default(),
        "qty": row.get::<_, f64>("qty")?,
        "unit_price": row.get::<_, i64>("unit_price")?,
        "amount": row.get::<_, i64>("amount")?,
        "vat_amount": row.get::<_, Option<i64>>("vat_amount")?,
        "sort_order": row.get::<_, Option<i64>>("sort_order")?.unwrap_or(0),
        "source_photo_id": row.get::<_, Option<i64>>("source_photo_id")?,
    }))
}

pub(crate) fn row_to_photo_value(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row.get::<_, i64>("id")?,
        "month_id": row.get::<_, i64>("month_id")?,
        "kind": row.get::<_, String>("kind")?,
        "file_path": row.get::<_, String>("file_path")?,
        "location": row.get::<_, Option<String>>("location")?.unwrap_or_default(),
        "taken_date": row.get::<_, Option<String>>("taken_date")?.unwrap_or_default(),
        "shot_date": row.get::<_, Option<String>>("shot_date")?,
        "content": row.get::<_, Option<String>>("content")?.unwrap_or_default(),
        "amount": row.get::<_, Option<i64>>("amount")?,
        "item_id": row.get::<_, Option<i64>>("item_id")?,
        "rotation": row.get::<_, Option<i64>>("rotation")?.unwrap_or(0),
        "stamp": row.get::<_, Option<i64>>("stamp")?.unwrap_or(1),
        "sort_order": row.get::<_, Option<i64>>("sort_order")?.unwrap_or(0),
        "board_id": row.get::<_, Option<i64>>("board_id")?,
        "ev_photo_id": row.get::<_, Option<i64>>("ev_photo_id")?,
    }))
}

fn row_to_board_value(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row.get::<_, i64>("id")?,
        "month_id": row.get::<_, i64>("month_id")?,
        "name": row.get::<_, String>("name")?,
        "per_page": row.get::<_, i64>("per_page")?,
        "fit_mode": row.get::<_, String>("fit_mode")?,
        "date_mode": row.get::<_, Option<String>>("date_mode")?.unwrap_or_else(|| "receipt".to_string()),
        "sort_order": row.get::<_, Option<i64>>("sort_order")?.unwrap_or(0),
    }))
}

pub fn get_month(data_dir: &Path, month_id: i64) -> Result<Value, String> {
    let conn = open_ready_db(data_dir)?;
    let mut month_val = fetch_month_dict(&conn, month_id)?
        .ok_or_else(|| api_err(404, "Month not found"))?;

    let site_id = month_val["site_id"]
        .as_i64()
        .ok_or_else(|| api_err(500, "월 site_id 누락"))?;
    let ym = month_val["ym"].as_str().unwrap_or("").to_string();
    let progress_rate = month_val["progress_rate"].as_f64().unwrap_or(0.0);
    let site_date_mode = month_val["site_date_mode"]
        .as_str()
        .unwrap_or("user")
        .to_string();

    let site_val = fetch_site_dict(&conn, site_id)?
        .ok_or_else(|| api_err(404, "Site for month not found"))?;
    let safety_budget = site_val["safety_budget"].as_i64().unwrap_or(0);
    let mut opening = HashMap::<i64, i64>::new();
    if let Some(op_obj) = site_val["opening"].as_object() {
        for (k, v) in op_obj {
            if let (Ok(cat), Some(amt)) = (k.parse::<i64>(), v.as_i64()) {
                opening.insert(cat, amt);
            }
        }
    }

    let year = ym
        .split('-')
        .next()
        .and_then(|s| s.parse::<i32>().ok())
        .unwrap_or(2026);

    let mut current_items: Vec<Value> = {
        let mut stmt = conn
            .prepare("SELECT * FROM items WHERE month_id = ?1 ORDER BY sort_order ASC, id ASC")
            .map_err(|e| api_err(500, format!("항목 조회 실패: {}", e)))?;
        let rows = stmt
            .query_map(params![month_id], row_to_item_value)
            .map_err(|e| api_err(500, format!("항목 읽기 실패: {}", e)))?;
        let mut v = Vec::new();
        for r in rows {
            v.push(r.map_err(|e| api_err(500, e.to_string()))?);
        }
        v
    };
    sort_items(&mut current_items, Some(year), |it| {
        (
            it["category"].as_i64().unwrap_or(0),
            it["used_date"].as_str(),
            it["sort_order"].as_i64(),
            it["id"].as_i64().unwrap_or(0),
        )
    });

    let mut photos: Vec<Value> = {
        let mut stmt = conn
            .prepare("SELECT * FROM photos WHERE month_id = ?1 ORDER BY sort_order ASC, id ASC")
            .map_err(|e| api_err(500, format!("사진 조회 실패: {}", e)))?;
        let rows = stmt
            .query_map(params![month_id], row_to_photo_value)
            .map_err(|e| api_err(500, format!("사진 읽기 실패: {}", e)))?;
        let mut v = Vec::new();
        for r in rows {
            v.push(r.map_err(|e| api_err(500, e.to_string()))?);
        }
        v
    };
    sort_photos(&mut photos, Some(year), |p| {
        (
            p["kind"].as_str().unwrap_or(""),
            p["taken_date"].as_str(),
            p["sort_order"].as_i64(),
            p["id"].as_i64().unwrap_or(0),
        )
    });

    let boards: Vec<Value> = {
        let mut stmt = conn
            .prepare("SELECT * FROM evidence_boards WHERE month_id = ?1 ORDER BY sort_order ASC, id ASC")
            .map_err(|e| api_err(500, format!("증빙대지 조회 실패: {}", e)))?;
        let rows = stmt
            .query_map(params![month_id], row_to_board_value)
            .map_err(|e| api_err(500, format!("증빙대지 읽기 실패: {}", e)))?;
        let mut v = Vec::new();
        for r in rows {
            v.push(r.map_err(|e| api_err(500, e.to_string()))?);
        }
        v
    };

    let mut site_list: Vec<Value> = Vec::new();
    let mut evidence_list: Vec<Value> = Vec::new();
    for p in photos {
        if p["kind"].as_str() == Some("site") {
            site_list.push(p);
        } else {
            evidence_list.push(p);
        }
    }
    let (item_dates, ev_dates) = build_date_maps(&current_items, &evidence_list);
    sort_site_photos_by_display(
        &mut site_list,
        &site_date_mode,
        Some(&item_dates),
        Some(&ev_dates),
        Some(year),
    );
    let mut ordered_photos = site_list;
    ordered_photos.extend(evidence_list);

    let prior_items: Vec<GapjiItem> = {
        let mut stmt = conn
            .prepare(
                "SELECT i.category, i.amount
                 FROM items i
                 JOIN months m ON m.id = i.month_id
                 WHERE m.site_id = ?1 AND m.ym < ?2",
            )
            .map_err(|e| api_err(500, format!("이전 달 항목 조회 실패: {}", e)))?;
        let rows = stmt
            .query_map(params![site_id, &ym], |r| {
                Ok(GapjiItem {
                    category: r.get::<_, i64>(0)?,
                    amount: r.get::<_, i64>(1)?,
                })
            })
            .map_err(|e| api_err(500, format!("이전 달 항목 읽기 실패: {}", e)))?;
        let mut v = Vec::new();
        for r in rows {
            v.push(r.map_err(|e| api_err(500, e.to_string()))?);
        }
        v
    };

    let cur_gapji_items: Vec<GapjiItem> = current_items
        .iter()
        .map(|it| GapjiItem {
            category: it["category"].as_i64().unwrap_or(0),
            amount: it["amount"].as_i64().unwrap_or(0),
        })
        .collect();

    let gapji = compute_gapji(
        Some(site_id),
        safety_budget,
        &opening,
        &[prior_items],
        &cur_gapji_items,
        progress_rate,
    );
    let gapji_val = serde_json::to_value(gapji).map_err(|e| api_err(500, e.to_string()))?;

    let m_obj = month_val
        .as_object_mut()
        .ok_or_else(|| api_err(500, "월 객체 변환 실패"))?;
    m_obj.insert("evidence_boards".to_string(), Value::Array(boards));
    m_obj.insert("items".to_string(), Value::Array(current_items));
    m_obj.insert("photos".to_string(), Value::Array(ordered_photos));
    m_obj.insert("gapji".to_string(), gapji_val);
    Ok(month_val)
}

pub(crate) fn insert_item_in_conn(
    conn: &Connection,
    month_id: i64,
    obj: &serde_json::Map<String, Value>,
) -> Result<Value, String> {
    let category = obj
        .get("category")
        .and_then(|v| v.as_i64())
        .ok_or_else(|| api_err(400, "Category must be between 1 and 9"))?;
    if !(1..=9).contains(&category) {
        return Err(api_err(400, "Category must be between 1 and 9"));
    }
    let amount = obj
        .get("amount")
        .and_then(|v| v.as_i64())
        .ok_or_else(|| api_err(400, "amount는 정수여야 합니다."))?;

    let used_date = obj
        .get("used_date")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let description = obj
        .get("description")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let qty = obj.get("qty").and_then(|v| v.as_f64()).unwrap_or(1.0);
    let unit_price = obj.get("unit_price").and_then(|v| v.as_i64()).unwrap_or(0);
    let vat_amount = match obj.get("vat_amount") {
        None | Some(Value::Null) => None,
        Some(v) => Some(
            v.as_i64()
                .ok_or_else(|| api_err(400, "vat_amount는 정수여야 합니다."))?,
        ),
    };
    let sort_order = obj.get("sort_order").and_then(|v| v.as_i64()).unwrap_or(0);
    let source_photo_id = match obj.get("source_photo_id") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let pid = v
                .as_i64()
                .ok_or_else(|| api_err(400, "source_photo_id는 정수여야 합니다."))?;
            let photo_row: Option<(i64, String)> = conn
                .query_row(
                    "SELECT month_id, kind FROM photos WHERE id = ?1",
                    params![pid],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| api_err(500, format!("원본 증빙 사진 조회 실패: {}", e)))?;
            match photo_row {
                Some((pm, pk)) if pm == month_id && pk == "evidence" => Some(pid),
                _ => {
                    return Err(api_err(
                        400,
                        "유효하지 않은 source_photo_id입니다(같은 월의 증빙 사진이어야 합니다).",
                    ))
                }
            }
        }
    };

    conn.execute(
        "INSERT INTO items (month_id, category, used_date, description, qty, unit_price, amount, vat_amount, sort_order, source_photo_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            month_id,
            category,
            used_date,
            description,
            qty,
            unit_price,
            amount,
            vat_amount,
            sort_order,
            source_photo_id
        ],
    )
    .map_err(|e| api_err(500, format!("항목 생성 실패: {}", e)))?;
    let item_id = conn.last_insert_rowid();

    conn.query_row("SELECT * FROM items WHERE id = ?1", params![item_id], row_to_item_value)
        .map_err(|e| api_err(500, format!("생성된 항목 조회 실패: {}", e)))
}

pub fn create_item(data_dir: &Path, month_id: i64, payload: Value) -> Result<Value, String> {
    let obj = payload
        .as_object()
        .ok_or_else(|| api_err(400, "요청 형식이 올바르지 않습니다."))?;
    let conn = open_ready_db(data_dir)?;
    if fetch_month_dict(&conn, month_id)?.is_none() {
        return Err(api_err(404, "Month not found"));
    }
    insert_item_in_conn(&conn, month_id, obj)
}

pub fn update_item(
    data_dir: &Path,
    month_id: i64,
    item_id: i64,
    payload: Value,
) -> Result<Value, String> {
    let obj = payload
        .as_object()
        .ok_or_else(|| api_err(400, "요청 형식이 올바르지 않습니다."))?;
    let conn = open_ready_db(data_dir)?;
    let exists: Option<i64> = conn
        .query_row(
            "SELECT id FROM items WHERE id = ?1 AND month_id = ?2",
            params![item_id, month_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| api_err(500, format!("항목 확인 실패: {}", e)))?;
    if exists.is_none() {
        return Err(api_err(404, "Item not found"));
    }

    let mut sets: Vec<String> = Vec::new();
    let mut vals: Vec<SqlValue> = Vec::new();

    if let Some(v) = obj.get("category") {
        if !v.is_null() {
            let c = v
                .as_i64()
                .ok_or_else(|| api_err(400, "Category must be between 1 and 9"))?;
            if !(1..=9).contains(&c) {
                return Err(api_err(400, "Category must be between 1 and 9"));
            }
            sets.push(format!("category = ?{}", vals.len() + 1));
            vals.push(SqlValue::Integer(c));
        }
    }
    for &col in &["used_date", "description"] {
        if let Some(v) = obj.get(col) {
            if v.is_null() {
                sets.push(format!("{} = ?{}", col, vals.len() + 1));
                vals.push(SqlValue::Text(String::new()));
            } else if let Some(s) = v.as_str() {
                sets.push(format!("{} = ?{}", col, vals.len() + 1));
                vals.push(SqlValue::Text(s.to_string()));
            } else {
                return Err(api_err(400, format!("{} 필드는 문자열이어야 합니다.", col)));
            }
        }
    }
    if let Some(v) = obj.get("qty") {
        if !v.is_null() {
            let f = v
                .as_f64()
                .ok_or_else(|| api_err(400, "qty는 숫자여야 합니다."))?;
            sets.push(format!("qty = ?{}", vals.len() + 1));
            vals.push(SqlValue::Real(f));
        }
    }
    for &col in &["unit_price", "amount", "sort_order"] {
        if let Some(v) = obj.get(col) {
            if !v.is_null() {
                let n = v
                    .as_i64()
                    .ok_or_else(|| api_err(400, format!("{} 필드는 정수여야 합니다.", col)))?;
                sets.push(format!("{} = ?{}", col, vals.len() + 1));
                vals.push(SqlValue::Integer(n));
            }
        }
    }
    if let Some(v) = obj.get("vat_amount") {
        if v.is_null() {
            sets.push(format!("vat_amount = ?{}", vals.len() + 1));
            vals.push(SqlValue::Null);
        } else if let Some(n) = v.as_i64() {
            sets.push(format!("vat_amount = ?{}", vals.len() + 1));
            vals.push(SqlValue::Integer(n));
        } else {
            return Err(api_err(400, "vat_amount는 정수여야 합니다."));
        }
    }

    if !sets.is_empty() {
        let id_idx = vals.len() + 1;
        let mid_idx = vals.len() + 2;
        vals.push(SqlValue::Integer(item_id));
        vals.push(SqlValue::Integer(month_id));
        let sql = format!(
            "UPDATE items SET {} WHERE id = ?{} AND month_id = ?{}",
            sets.join(", "),
            id_idx,
            mid_idx
        );
        conn.execute(&sql, rusqlite::params_from_iter(vals))
            .map_err(|e| api_err(500, format!("항목 수정 실패: {}", e)))?;
    }

    conn.query_row("SELECT * FROM items WHERE id = ?1", params![item_id], row_to_item_value)
        .map_err(|e| api_err(500, format!("수정된 항목 조회 실패: {}", e)))
}

pub fn delete_item(data_dir: &Path, month_id: i64, item_id: i64) -> Result<Value, String> {
    let conn = open_ready_db(data_dir)?;
    let exists: Option<i64> = conn
        .query_row(
            "SELECT id FROM items WHERE id = ?1 AND month_id = ?2",
            params![item_id, month_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| api_err(500, format!("항목 확인 실패: {}", e)))?;
    if exists.is_none() {
        return Err(api_err(404, "Item not found"));
    }
    conn.execute(
        "DELETE FROM items WHERE id = ?1 AND month_id = ?2",
        params![item_id, month_id],
    )
    .map_err(|e| api_err(500, format!("항목 삭제 실패: {}", e)))?;
    Ok(json!({ "ok": true }))
}

pub fn pull_previous(data_dir: &Path, month_id: i64, payload: Value) -> Result<Value, String> {
    let obj = payload
        .as_object()
        .ok_or_else(|| api_err(400, "요청 형식이 올바르지 않습니다."))?;
    let pull_progress = obj.get("progress").and_then(|v| v.as_bool()).unwrap_or(true);
    let pull_items = obj.get("items").and_then(|v| v.as_bool()).unwrap_or(false);

    let mut conn = open_ready_db(data_dir)?;
    let target = fetch_month_dict(&conn, month_id)?
        .ok_or_else(|| api_err(404, "Month not found"))?;
    let site_id = target["site_id"]
        .as_i64()
        .ok_or_else(|| api_err(500, "월 site_id 누락"))?;
    let target_ym = target["ym"].as_str().unwrap_or("");

    let prev = conn
        .query_row(
            "SELECT id, ym, progress_rate FROM months WHERE site_id = ?1 AND ym < ?2 ORDER BY ym DESC LIMIT 1",
            params![site_id, target_ym],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, f64>(2)?)),
        )
        .optional()
        .map_err(|e| api_err(500, format!("직전 달 조회 실패: {}", e)))?
        .ok_or_else(|| api_err(404, "직전 달이 없습니다"))?;
    let (prev_id, prev_ym, prev_progress) = prev;

    let tx = conn
        .transaction()
        .map_err(|e| api_err(500, format!("직전 달 가져오기 트랜잭션 실패: {}", e)))?;

    if pull_progress {
        tx.execute(
            "UPDATE months SET progress_rate = ?1, updated_at = CURRENT_TIMESTAMP WHERE id = ?2",
            params![prev_progress, month_id],
        )
        .map_err(|e| api_err(500, format!("공정률 반영 실패: {}", e)))?;
    }

    let mut copied_items = 0usize;
    if pull_items {
        tx.execute("DELETE FROM items WHERE month_id = ?1", params![month_id])
            .map_err(|e| api_err(500, format!("기존 항목 삭제 실패: {}", e)))?;
        let mut items_to_copy: Vec<(i64, Option<String>, f64, i64, i64, Option<i64>, i64)> = Vec::new();
        {
            let mut stmt = tx
                .prepare(
                    "SELECT category, description, qty, unit_price, amount, vat_amount, sort_order
                     FROM items WHERE month_id = ?1 ORDER BY sort_order ASC, id ASC",
                )
                .map_err(|e| api_err(500, format!("직전 달 항목 조회 실패: {}", e)))?;
            let rows = stmt
                .query_map(params![prev_id], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, f64>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, i64>(4)?,
                        r.get::<_, Option<i64>>(5)?,
                        r.get::<_, i64>(6)?,
                    ))
                })
                .map_err(|e| api_err(500, format!("직전 달 항목 읽기 실패: {}", e)))?;
            for r in rows {
                items_to_copy.push(r.map_err(|e| api_err(500, e.to_string()))?);
            }
        }
        for (cat, desc, qty, up, amt, vat, so) in items_to_copy {
            tx.execute(
                "INSERT INTO items (month_id, category, used_date, description, qty, unit_price, amount, vat_amount, sort_order)
                 VALUES (?1, ?2, '', ?3, ?4, ?5, ?6, ?7, ?8)",
                params![month_id, cat, desc.unwrap_or_default(), qty, up, amt, vat, so],
            )
            .map_err(|e| api_err(500, format!("직전 달 항목 복사 실패: {}", e)))?;
            copied_items += 1;
        }
    }

    tx.commit()
        .map_err(|e| api_err(500, format!("직전 달 가져오기 커밋 실패: {}", e)))?;

    let updated_month = fetch_month_dict(&conn, month_id)?
        .ok_or_else(|| api_err(404, "Month not found"))?;
    Ok(json!({
        "ok": true,
        "copied_items": copied_items,
        "from_ym": prev_ym,
        "month": updated_month,
    }))
}

pub fn create_evidence_board(
    data_dir: &Path,
    month_id: i64,
    payload: Value,
) -> Result<Value, String> {
    let obj = payload
        .as_object()
        .ok_or_else(|| api_err(400, "요청 형식이 올바르지 않습니다."))?;
    let conn = open_ready_db(data_dir)?;
    let exists: Option<i64> = conn
        .query_row("SELECT id FROM months WHERE id = ?1", params![month_id], |r| r.get(0))
        .optional()
        .map_err(|e| api_err(500, format!("월 조회 실패: {}", e)))?;
    if exists.is_none() {
        return Err(api_err(404, "월을 찾을 수 없습니다."));
    }

    let (cnt, next_order): (i64, i64) = conn
        .query_row(
            "SELECT COUNT(*), COALESCE(MAX(sort_order), -1) + 1 FROM evidence_boards WHERE month_id = ?1",
            params![month_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|e| api_err(500, format!("증빙보드 순서 조회 실패: {}", e)))?;

    let raw_name = obj.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
    let name = if raw_name.is_empty() {
        format!("추가 대지 {}", cnt + 1)
    } else {
        raw_name.to_string()
    };

    conn.execute(
        "INSERT INTO evidence_boards (month_id, name, per_page, fit_mode, sort_order) VALUES (?1, ?2, 1, 'fit', ?3)",
        params![month_id, name, next_order],
    )
    .map_err(|e| api_err(500, format!("증빙보드 생성 실패: {}", e)))?;
    let new_id = conn.last_insert_rowid();

    conn.query_row(
        "SELECT * FROM evidence_boards WHERE id = ?1",
        params![new_id],
        row_to_board_value,
    )
    .map_err(|e| api_err(500, format!("생성된 증빙보드 조회 실패: {}", e)))
}

pub fn update_evidence_board(
    data_dir: &Path,
    bid: i64,
    payload: Value,
) -> Result<Value, String> {
    let obj = payload
        .as_object()
        .ok_or_else(|| api_err(400, "요청 형식이 올바르지 않습니다."))?;
    let conn = open_ready_db(data_dir)?;
    let exists: Option<i64> = conn
        .query_row("SELECT id FROM evidence_boards WHERE id = ?1", params![bid], |r| r.get(0))
        .optional()
        .map_err(|e| api_err(500, format!("증빙보드 조회 실패: {}", e)))?;
    if exists.is_none() {
        return Err(api_err(404, "증빙 대지를 찾을 수 없습니다."));
    }

    let mut sets: Vec<String> = Vec::new();
    let mut vals: Vec<SqlValue> = Vec::new();

    if let Some(v) = obj.get("name") {
        let s = v
            .as_str()
            .ok_or_else(|| api_err(400, "name은 문자열이어야 합니다."))?
            .trim()
            .to_string();
        sets.push(format!("name = ?{}", vals.len() + 1));
        vals.push(SqlValue::Text(s));
    }
    if let Some(v) = obj.get("per_page") {
        let pp = v
            .as_i64()
            .ok_or_else(|| api_err(400, "per_page는 1 또는 2여야 합니다."))?;
        if pp != 1 && pp != 2 {
            return Err(api_err(400, "per_page는 1 또는 2여야 합니다."));
        }
        sets.push(format!("per_page = ?{}", vals.len() + 1));
        vals.push(SqlValue::Integer(pp));
    }
    if let Some(v) = obj.get("fit_mode") {
        let fm = v
            .as_str()
            .ok_or_else(|| api_err(400, "fit_mode는 'cover' 또는 'fit'이어야 합니다."))?;
        if fm != "cover" && fm != "fit" {
            return Err(api_err(400, "fit_mode는 'cover' 또는 'fit'이어야 합니다."));
        }
        sets.push(format!("fit_mode = ?{}", vals.len() + 1));
        vals.push(SqlValue::Text(fm.to_string()));
    }
    if let Some(v) = obj.get("date_mode") {
        let dm = v
            .as_str()
            .ok_or_else(|| api_err(400, "date_mode는 'shot', 'user', 'receipt' 중 하나여야 합니다."))?;
        if !matches!(dm, "shot" | "user" | "receipt") {
            return Err(api_err(
                400,
                "date_mode는 'shot', 'user', 'receipt' 중 하나여야 합니다.",
            ));
        }
        sets.push(format!("date_mode = ?{}", vals.len() + 1));
        vals.push(SqlValue::Text(dm.to_string()));
    }
    if let Some(v) = obj.get("sort_order") {
        let so = v
            .as_i64()
            .ok_or_else(|| api_err(400, "sort_order는 정수여야 합니다."))?;
        sets.push(format!("sort_order = ?{}", vals.len() + 1));
        vals.push(SqlValue::Integer(so));
    }

    if !sets.is_empty() {
        let sql = format!(
            "UPDATE evidence_boards SET {} WHERE id = ?{}",
            sets.join(", "),
            vals.len() + 1
        );
        vals.push(SqlValue::Integer(bid));
        conn.execute(&sql, rusqlite::params_from_iter(vals))
            .map_err(|e| api_err(500, format!("증빙보드 수정 실패: {}", e)))?;
    }

    conn.query_row(
        "SELECT * FROM evidence_boards WHERE id = ?1",
        params![bid],
        row_to_board_value,
    )
    .map_err(|e| api_err(500, format!("수정된 증빙보드 조회 실패: {}", e)))
}

pub fn delete_evidence_board(data_dir: &Path, bid: i64) -> Result<Value, String> {
    let mut conn = open_ready_db(data_dir)?;
    let exists: Option<i64> = conn
        .query_row("SELECT id FROM evidence_boards WHERE id = ?1", params![bid], |r| r.get(0))
        .optional()
        .map_err(|e| api_err(500, format!("증빙보드 조회 실패: {}", e)))?;
    if exists.is_none() {
        return Err(api_err(404, "증빙 대지를 찾을 수 없습니다."));
    }

    let tx = conn
        .transaction()
        .map_err(|e| api_err(500, format!("트랜잭션 시작 실패: {}", e)))?;
    tx.execute("UPDATE photos SET board_id = NULL WHERE board_id = ?1", params![bid])
        .map_err(|e| api_err(500, format!("증빙보드 사진 연결 해제 실패: {}", e)))?;
    tx.execute("DELETE FROM evidence_boards WHERE id = ?1", params![bid])
        .map_err(|e| api_err(500, format!("증빙보드 삭제 실패: {}", e)))?;
    tx.commit()
        .map_err(|e| api_err(500, format!("트랜잭션 커밋 실패: {}", e)))?;

    Ok(json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("dayrep_repo_{}_{}", label, nanos));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn err_status(err: &str) -> u16 {
        let v: Value = serde_json::from_str(err).unwrap();
        v["status"].as_u64().unwrap() as u16
    }

    #[test]
    fn test_api_site_crud() {
        let tmp = make_temp_dir("site_crud");

        let payload = json!({
            "name": "인천 물류센터 신축공사",
            "company": "㈜예시종합건설",
            "contract_amount": 5_000_000_000_i64,
            "safety_budget": 50_000_000_i64,
            "opening": { "1": 1_000_000, "2": 500_000 }
        });
        let site = create_site(&tmp, payload.clone()).unwrap();
        let site_id = site["id"].as_i64().unwrap();
        assert_eq!(site["name"], "인천 물류센터 신축공사");
        assert_eq!(site["opening"]["1"], 1_000_000);
        assert_eq!(site["opening"]["2"], 500_000);
        assert_eq!(site["opening"]["3"], 0);

        let fetched = get_site(&tmp, site_id).unwrap();
        assert_eq!(fetched["company"], "㈜예시종합건설");

        // exclude_unset update
        let updated = update_site(&tmp, site_id, json!({ "safety_manager": "홍길동" })).unwrap();
        assert_eq!(updated["safety_manager"], "홍길동");
        assert_eq!(updated["company"], "㈜예시종합건설");

        // Empty name -> 400
        let err_empty = create_site(&tmp, json!({ "name": "   " })).unwrap_err();
        assert_eq!(err_status(&err_empty), 400);

        // Duplicate name -> 409
        let err_dup = create_site(&tmp, payload).unwrap_err();
        assert_eq!(err_status(&err_dup), 409);

        // Update opening
        let op = update_opening(&tmp, site_id, json!({ "3": 300_000 })).unwrap();
        assert_eq!(op["3"], 300_000);
        assert_eq!(op["1"], 1_000_000);

        let list = list_sites(&tmp).unwrap();
        assert_eq!(list.as_array().unwrap().len(), 1);

        // Delete site -> 404 after delete
        let del = delete_site(&tmp, site_id).unwrap();
        assert_eq!(del["ok"], true);
        let err_404 = get_site(&tmp, site_id).unwrap_err();
        assert_eq!(err_status(&err_404), 404);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_month_duplicate_409_and_invalid_ym_400() {
        let tmp = make_temp_dir("month_dup");
        let s = create_site(&tmp, json!({ "name": "현장A", "safety_budget": 10_000_000 })).unwrap();
        let sid = s["id"].as_i64().unwrap();

        let err_bad1 = create_month(&tmp, sid, json!({ "ym": "2026-13" })).unwrap_err();
        assert_eq!(err_status(&err_bad1), 400);
        let err_bad2 = create_month(&tmp, sid, json!({ "ym": "invalid" })).unwrap_err();
        assert_eq!(err_status(&err_bad2), 400);

        let m1 = create_month(&tmp, sid, json!({ "ym": "2026-10" })).unwrap();
        let m1_id = m1["id"].as_i64().unwrap();

        let err_dup = create_month(&tmp, sid, json!({ "ym": "2026-10" })).unwrap_err();
        let v: Value = serde_json::from_str(&err_dup).unwrap();
        assert_eq!(v["status"], 409);
        assert_eq!(v["detail"]["existing_month_id"], m1_id);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_month_overwrite_true_and_safe_photo_unlink() {
        let tmp = make_temp_dir("month_overwrite");
        let s = create_site(&tmp, json!({ "name": "현장B", "safety_budget": 10_000_000 })).unwrap();
        let sid = s["id"].as_i64().unwrap();

        let m1 = create_month(&tmp, sid, json!({ "ym": "2026-10" })).unwrap();
        let m1_id = m1["id"].as_i64().unwrap();

        let periodic_dir = super::super::periodic_dir(&tmp);
        let photo_file = periodic_dir.join("photos").join(m1_id.to_string()).join("test.png");
        std::fs::create_dir_all(photo_file.parent().unwrap()).unwrap();
        std::fs::write(&photo_file, b"PNG").unwrap();
        // Outside file that must NOT be deleted even if referenced via ..
        let outside_file = tmp.join("outside.txt");
        std::fs::write(&outside_file, b"KEEP").unwrap();

        let conn = open_ready_db(&tmp).unwrap();
        conn.execute(
            "INSERT INTO items (month_id, category, description, amount) VALUES (?1, 1, '안전모', 50000)",
            params![m1_id],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO photos (month_id, kind, file_path) VALUES (?1, 'site', ?2)",
            params![m1_id, format!("photos/{}/test.png", m1_id)],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO photos (month_id, kind, file_path) VALUES (?1, 'site', '../outside.txt')",
            params![m1_id],
        )
        .unwrap();
        drop(conn);

        let m_new = create_month(&tmp, sid, json!({ "ym": "2026-10", "overwrite": true })).unwrap();
        assert_ne!(m_new["id"], m1_id);
        assert!(!photo_file.exists());
        assert!(outside_file.exists());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_month_copy_items_and_inherit_settings_and_boards() {
        let tmp = make_temp_dir("month_inherit");
        let s = create_site(&tmp, json!({ "name": "설정복사현장" })).unwrap();
        let sid = s["id"].as_i64().unwrap();

        let m1 = create_month(&tmp, sid, json!({ "ym": "2026-10" })).unwrap();
        let m1_id = m1["id"].as_i64().unwrap();

        // Update month settings + validation checks
        let bad_epp = update_month(&tmp, m1_id, json!({ "evidence_per_page": 3 })).unwrap_err();
        assert_eq!(err_status(&bad_epp), 400);
        let updated = update_month(
            &tmp,
            m1_id,
            json!({
                "evidence_per_page": 1,
                "evidence_fit": "cover",
                "show_signature": 0,
                "site_date_mode": "receipt",
                "evidence_date_mode": "user",
                "progress_rate": 45.5
            }),
        )
        .unwrap();
        assert_eq!(updated["evidence_per_page"], 1);
        assert_eq!(updated["progress_rate"], 45.5);

        // Add boards and items to m1
        let conn = open_ready_db(&tmp).unwrap();
        conn.execute(
            "INSERT INTO evidence_boards (month_id, name, per_page, fit_mode, date_mode, sort_order) VALUES (?1, '대지A', 1, 'cover', 'shot', 0)",
            params![m1_id],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO evidence_boards (month_id, name, per_page, fit_mode, date_mode, sort_order) VALUES (?1, '대지B', 2, 'fit', 'user', 1)",
            params![m1_id],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO items (month_id, category, used_date, description, qty, unit_price, amount, sort_order) VALUES (?1, 1, '2026-10-05', '안전모', 10.0, 5000, 50000, 0)",
            params![m1_id],
        )
        .unwrap();
        drop(conn);

        // Invalid copy_from -> 400
        let err_same = create_month(&tmp, sid, json!({ "ym": "2026-10", "copy_from": "2026-10" })).unwrap_err();
        assert_eq!(err_status(&err_same), 400);
        let err_missing = create_month(&tmp, sid, json!({ "ym": "2026-11", "copy_from": "2026-08" })).unwrap_err();
        assert_eq!(err_status(&err_missing), 400);

        // Copy 2026-10 -> 2026-11 with copy_items=true
        let m2 = create_month(
            &tmp,
            sid,
            json!({ "ym": "2026-11", "copy_from": "2026-10", "copy_items": true }),
        )
        .unwrap();
        let m2_id = m2["id"].as_i64().unwrap();
        assert_eq!(m2["evidence_per_page"], 1);
        assert_eq!(m2["evidence_fit"], "cover");
        assert_eq!(m2["show_signature"], 0);
        assert_eq!(m2["site_date_mode"], "receipt");
        assert_eq!(m2["evidence_date_mode"], "user");
        assert_eq!(m2["progress_rate"], 45.5);

        let conn = open_ready_db(&tmp).unwrap();
        let b_cnt: i64 = conn
            .query_row("SELECT COUNT(*) FROM evidence_boards WHERE month_id = ?1", params![m2_id], |r| r.get(0))
            .unwrap();
        assert_eq!(b_cnt, 2);
        let (i_desc, i_date, i_amt): (String, String, i64) = conn
            .query_row(
                "SELECT description, used_date, amount FROM items WHERE month_id = ?1",
                params![m2_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(i_desc, "안전모");
        assert_eq!(i_date, "");
        assert_eq!(i_amt, 50_000);
        drop(conn);

        let months = list_months(&tmp, sid).unwrap();
        assert_eq!(months.as_array().unwrap().len(), 2);

        let del = delete_month(&tmp, m2_id).unwrap();
        assert_eq!(del["ok"], true);
        let months_after = list_months(&tmp, sid).unwrap();
        assert_eq!(months_after.as_array().unwrap().len(), 1);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_api_month_and_items_lifecycle_and_gapji() {
        let tmp = make_temp_dir("month_items_gapji");
        let site = create_site(
            &tmp,
            json!({
                "name": "공항 확장공사",
                "safety_budget": 10_000_000,
                "opening": { "1": 1_000_000 }
            }),
        )
        .unwrap();
        let sid = site["id"].as_i64().unwrap();

        let m1 = create_month(&tmp, sid, json!({ "ym": "2026-09" })).unwrap();
        let m1_id = m1["id"].as_i64().unwrap();
        update_month(&tmp, m1_id, json!({ "progress_rate": 0.15, "written_date": "2026-09-30" })).unwrap();

        let it1 = create_item(
            &tmp,
            m1_id,
            json!({
                "category": 1,
                "description": "9월 안전관리자 급여",
                "qty": 1.0,
                "unit_price": 2_000_000,
                "amount": 2_000_000
            }),
        )
        .unwrap();
        let it1_id = it1["id"].as_i64().unwrap();

        let m2 = create_month(&tmp, sid, json!({ "ym": "2026-10", "copy_from": "2026-09" })).unwrap();
        let m2_id = m2["id"].as_i64().unwrap();
        create_item(
            &tmp,
            m2_id,
            json!({ "category": 1, "description": "10월 안전관리자 급여", "amount": 2_000_000 }),
        )
        .unwrap();
        create_item(
            &tmp,
            m2_id,
            json!({ "category": 2, "description": "안전난간 설치", "amount": 500_000 }),
        )
        .unwrap();

        let m2_detail = get_month(&tmp, m2_id).unwrap();
        let gapji = &m2_detail["gapji"];
        let cats = gapji["categories"].as_array().unwrap();
        assert_eq!(cats[0]["prev"], 3_000_000);
        assert_eq!(cats[0]["cur"], 2_000_000);
        assert_eq!(cats[0]["cum"], 5_000_000);
        assert_eq!(cats[1]["prev"], 0);
        assert_eq!(cats[1]["cur"], 500_000);
        assert_eq!(cats[1]["cum"], 500_000);
        assert_eq!(gapji["used"], 5_500_000);
        assert_eq!(gapji["unused"], 4_500_000);
        assert!((gapji["base_amount"].as_f64().unwrap() - 1_500_000.0).abs() < 1e-3);

        // Delete M1 item and verify M2 prev recalculates to opening(1,000,000)
        delete_item(&tmp, m1_id, it1_id).unwrap();
        let m2_recalc = get_month(&tmp, m2_id).unwrap();
        assert_eq!(m2_recalc["gapji"]["categories"][0]["prev"], 1_000_000);
        assert_eq!(m2_recalc["gapji"]["categories"][0]["cum"], 3_000_000);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_item_validation_partial_update_and_pull_previous() {
        let tmp = make_temp_dir("item_pull");
        let site = create_site(&tmp, json!({ "name": "항목테스트현장" })).unwrap();
        let sid = site["id"].as_i64().unwrap();

        let m1 = create_month(&tmp, sid, json!({ "ym": "2026-09" })).unwrap();
        let m1_id = m1["id"].as_i64().unwrap();
        update_month(&tmp, m1_id, json!({ "progress_rate": 0.42 })).unwrap();

        // Category out of range -> 400
        assert_eq!(err_status(&create_item(&tmp, m1_id, json!({ "category": 0, "amount": 100 })).unwrap_err()), 400);
        assert_eq!(err_status(&create_item(&tmp, m1_id, json!({ "category": 10, "amount": 100 })).unwrap_err()), 400);

        let it = create_item(
            &tmp,
            m1_id,
            json!({ "category": 1, "used_date": "2026-09-10", "description": "안전모", "amount": 50_000 }),
        )
        .unwrap();
        let it_id = it["id"].as_i64().unwrap();

        // Partial update
        let upd = update_item(&tmp, m1_id, it_id, json!({ "amount": 60_000 })).unwrap();
        assert_eq!(upd["amount"], 60_000);
        assert_eq!(upd["description"], "안전모");

        // Missing item -> 404
        assert_eq!(err_status(&update_item(&tmp, m1_id, 99999, json!({ "amount": 1 })).unwrap_err()), 404);
        assert_eq!(err_status(&delete_item(&tmp, m1_id, 99999).unwrap_err()), 404);

        // No previous month -> 404
        assert_eq!(err_status(&pull_previous(&tmp, m1_id, json!({})).unwrap_err()), 404);

        // Create M2 and add dummy item, then pull_previous with progress=true, items=true
        let m2 = create_month(&tmp, sid, json!({ "ym": "2026-10" })).unwrap();
        let m2_id = m2["id"].as_i64().unwrap();
        create_item(&tmp, m2_id, json!({ "category": 3, "description": "기존항목", "amount": 1000 })).unwrap();

        // Scope guard: cannot update M1 item via M2
        assert_eq!(err_status(&update_item(&tmp, m2_id, it_id, json!({ "amount": 1 })).unwrap_err()), 404);

        let pulled = pull_previous(&tmp, m2_id, json!({ "progress": true, "items": true })).unwrap();
        assert_eq!(pulled["ok"], true);
        assert_eq!(pulled["copied_items"], 1);
        assert_eq!(pulled["from_ym"], "2026-09");
        assert_eq!(pulled["month"]["progress_rate"], 0.42);

        let m2_detail = get_month(&tmp, m2_id).unwrap();
        let m2_items = m2_detail["items"].as_array().unwrap();
        assert_eq!(m2_items.len(), 1);
        assert_eq!(m2_items[0]["description"], "안전모");
        assert_eq!(m2_items[0]["used_date"], "");
        assert_eq!(m2_items[0]["amount"], 60_000);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_evidence_board_crud_validation_and_delete_preserves_photos() {
        let tmp = make_temp_dir("ev_boards");
        let site = create_site(&tmp, json!({ "name": "보드테스트" })).unwrap();
        let sid = site["id"].as_i64().unwrap();
        let m = create_month(&tmp, sid, json!({ "ym": "2026-10" })).unwrap();
        let mid = m["id"].as_i64().unwrap();

        // 1. 생성 기본값 + 자동 이름
        let b1 = create_evidence_board(&tmp, mid, json!({ "name": "   " })).unwrap();
        assert_eq!(b1["name"], "추가 대지 1");
        assert_eq!(b1["per_page"], 1);
        assert_eq!(b1["fit_mode"], "fit");
        assert_eq!(b1["date_mode"], "receipt");
        let b1_id = b1["id"].as_i64().unwrap();

        let b2 = create_evidence_board(&tmp, mid, json!({ "name": "영수증 대지" })).unwrap();
        assert_eq!(b2["name"], "영수증 대지");
        assert_eq!(b2["sort_order"], 1);

        // 2. 수정 검증
        assert_eq!(err_status(&update_evidence_board(&tmp, b1_id, json!({ "per_page": 3 })).unwrap_err()), 400);
        assert_eq!(err_status(&update_evidence_board(&tmp, b1_id, json!({ "fit_mode": "stretch" })).unwrap_err()), 400);
        assert_eq!(err_status(&update_evidence_board(&tmp, b1_id, json!({ "date_mode": "bad" })).unwrap_err()), 400);
        assert_eq!(err_status(&update_evidence_board(&tmp, 99999, json!({ "name": "x" })).unwrap_err()), 404);

        let upd = update_evidence_board(
            &tmp,
            b1_id,
            json!({ "name": "  수정대지  ", "per_page": 2, "fit_mode": "cover", "date_mode": "user" }),
        )
        .unwrap();
        assert_eq!(upd["name"], "수정대지");
        assert_eq!(upd["per_page"], 2);
        assert_eq!(upd["fit_mode"], "cover");
        assert_eq!(upd["date_mode"], "user");

        // 3. 사진 연결 후 보드 삭제 시 board_id = NULL, 사진 행 보존
        let conn = open_ready_db(&tmp).unwrap();
        conn.execute(
            "INSERT INTO photos (month_id, kind, file_path, board_id) VALUES (?1, 'evidence', 'photos/1/2026-10/a.png', ?2)",
            params![mid, b1_id],
        )
        .unwrap();
        let pid = conn.last_insert_rowid();
        drop(conn);

        let del = delete_evidence_board(&tmp, b1_id).unwrap();
        assert_eq!(del["ok"], true);
        assert_eq!(err_status(&delete_evidence_board(&tmp, b1_id).unwrap_err()), 404);

        let conn2 = open_ready_db(&tmp).unwrap();
        let after_bid: Option<i64> = conn2
            .query_row("SELECT board_id FROM photos WHERE id = ?1", params![pid], |r| r.get(0))
            .unwrap();
        assert!(after_bid.is_none());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
