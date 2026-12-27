use super::db;
use super::repo::api_err;
use rusqlite::{params, OptionalExtension};
use std::path::{Path, PathBuf};

const RESERVED_NAMES: [&str; 22] = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

pub fn sanitize_project_name_20(raw: &str) -> String {
    let single_line = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut cleaned: String = single_line
        .chars()
        .filter(|&c| {
            !c.is_control()
                && !matches!(c, '\\' | '/' | '*' | '?' | ':' | '"' | '<' | '>' | '|')
        })
        .take(20)
        .collect();
    cleaned = cleaned.trim().trim_matches('.').trim().to_string();
    if cleaned.is_empty() {
        return "현장".to_string();
    }
    let upper = cleaned.to_uppercase();
    if RESERVED_NAMES.contains(&upper.as_str()) {
        return "현장".to_string();
    }
    cleaned
}

pub fn format_ym_korean_filename(ym: &str) -> String {
    let mut parts = ym.split('-');
    if let (Some(y), Some(m)) = (parts.next(), parts.next()) {
        if let (Ok(yi), Ok(mi)) = (y.parse::<i32>(), m.parse::<u32>()) {
            return format!("{}년{:02}월", yi, mi);
        }
    }
    sanitize_project_name_20(ym)
}

pub fn build_export_filename_ext(site_name: &str, ym: &str, ext: &str) -> String {
    format!(
        "산업안전보건관리비_{}_{}.{}",
        sanitize_project_name_20(site_name),
        format_ym_korean_filename(ym),
        ext.trim().trim_start_matches('.')
    )
}

pub fn build_export_filename(site_name: &str, ym: &str) -> String {
    build_export_filename_ext(site_name, ym, "pdf")
}

pub fn safe_export_path(data_dir: &Path, site_name: &str, ym: &str) -> Result<PathBuf, String> {
    let exports_dir = super::periodic_dir(data_dir).join("exports");
    let fname = build_export_filename(site_name, ym);
    let target = exports_dir.join(&fname);
    if target.parent() != Some(exports_dir.as_path()) || !target.starts_with(&exports_dir) {
        return Err(api_err(400, "유효하지 않은 출력 파일 경로입니다."));
    }
    Ok(target)
}

pub fn export_month_pdf(data_dir: &Path, month_id: i64, html: &str) -> Result<String, String> {
    let db_file = super::db_path(data_dir);
    if !db_file.is_file() {
        return Err(api_err(404, "주기별 저장소가 아직 생성되지 않았습니다."));
    }
    let conn = db::open_readonly(&db_file).map_err(|e| api_err(500, e))?;
    let info: Option<(String, String)> = conn
        .query_row(
            "SELECT s.name, m.ym FROM months m JOIN sites s ON s.id = m.site_id WHERE m.id = ?1",
            params![month_id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(|e| api_err(500, format!("월 정보 조회 실패: {}", e)))?;
    let (site_name, ym) = info.ok_or_else(|| api_err(404, "Month not found"))?;
    drop(conn);

    let exports_dir = super::periodic_dir(data_dir).join("exports");
    let target_pdf = safe_export_path(data_dir, &site_name, &ym)?;
    crate::storage::render_html_to_pdf(&exports_dir, &target_pdf, html)
        .map_err(|e| api_err(500, e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sanitize_project_name_and_path_safety() {
        assert_eq!(sanitize_project_name_20("  인천\n물류센터  신축공사 "), "인천 물류센터 신축공사");
        assert_eq!(sanitize_project_name_20("..\\..\\bad:name*?<>|"), "badname");
        assert_eq!(sanitize_project_name_20("..."), "현장");
        assert_eq!(sanitize_project_name_20("CON"), "현장");
        assert_eq!(sanitize_project_name_20("nul"), "현장");
        assert_eq!(sanitize_project_name_20("가나다라마바사아자차카타파하거너더러머버서어"), "가나다라마바사아자차카타파하거너더러머버");

        let data_dir = Path::new("C:/tmp/dayrep_test");
        let p = safe_export_path(data_dir, "..\\..\\C:\\evil", "2026-10").unwrap();
        assert!(p.starts_with(data_dir.join("periodic").join("exports")));
        assert_eq!(
            p.file_name().unwrap().to_string_lossy(),
            "산업안전보건관리비_Cevil_2026년10월.pdf"
        );
    }
}
