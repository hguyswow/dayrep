pub mod ai_extract;
pub mod backup;
pub mod checklist;
pub mod commands;
pub mod db;
pub mod domain;
pub mod export;
pub mod import;
pub mod pdf_extract;
pub mod photos;
pub mod repo;
pub mod signature;
pub mod xlsx;

use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeriodicStatus {
    pub ready: bool,
    pub site_count: i64,
    pub month_count: i64,
    pub item_count: i64,
    pub photo_count: i64,
    pub import_source_found: bool,
    pub import_source_path: String,
}

pub fn periodic_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("periodic")
}

pub fn db_path(data_dir: &Path) -> PathBuf {
    periodic_dir(data_dir).join("safety.db")
}

pub fn get_status(data_dir: &Path, src_dir: Option<&Path>) -> Result<PeriodicStatus, String> {
    let source_found = src_dir.map(|d| d.join("safety.db").is_file()).unwrap_or(false);
    let source_label = if source_found {
        src_dir
            .and_then(|d| d.file_name())
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "SafetyCash".to_string())
    } else {
        String::new()
    };

    let target_db = db_path(data_dir);
    if !target_db.is_file() {
        return Ok(PeriodicStatus {
            ready: false,
            site_count: 0,
            month_count: 0,
            item_count: 0,
            photo_count: 0,
            import_source_found: source_found,
            import_source_path: source_label,
        });
    }

    let conn = db::open_readonly(&target_db)?;
    let site_count = db::count_table(&conn, "sites")?;
    let month_count = db::count_table(&conn, "months")?;
    let item_count = db::count_table(&conn, "items")?;
    let photo_count = db::count_table(&conn, "photos")?;

    Ok(PeriodicStatus {
        ready: true,
        site_count,
        month_count,
        item_count,
        photo_count,
        import_source_found: source_found,
        import_source_path: source_label,
    })
}
