use super::{ai_extract, backup, checklist, photos, repo, signature, xlsx};
use serde_json::Value;

#[tauri::command]
pub async fn periodic_list_sites(app: tauri::AppHandle) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || repo::list_sites(&data_dir))
        .await
        .map_err(|e| repo::api_err(500, format!("작업 실행 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_get_site(app: tauri::AppHandle, id: i64) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || repo::get_site(&data_dir, id))
        .await
        .map_err(|e| repo::api_err(500, format!("작업 실행 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_create_site(app: tauri::AppHandle, payload: Value) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || repo::create_site(&data_dir, payload))
        .await
        .map_err(|e| repo::api_err(500, format!("작업 실행 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_update_site(
    app: tauri::AppHandle,
    id: i64,
    payload: Value,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || repo::update_site(&data_dir, id, payload))
        .await
        .map_err(|e| repo::api_err(500, format!("작업 실행 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_delete_site(app: tauri::AppHandle, id: i64) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || repo::delete_site(&data_dir, id))
        .await
        .map_err(|e| repo::api_err(500, format!("작업 실행 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_update_opening(
    app: tauri::AppHandle,
    id: i64,
    payload: Value,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || repo::update_opening(&data_dir, id, payload))
        .await
        .map_err(|e| repo::api_err(500, format!("작업 실행 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_list_months(app: tauri::AppHandle, site_id: i64) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || repo::list_months(&data_dir, site_id))
        .await
        .map_err(|e| repo::api_err(500, format!("작업 실행 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_create_month(
    app: tauri::AppHandle,
    site_id: i64,
    payload: Value,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || repo::create_month(&data_dir, site_id, payload))
        .await
        .map_err(|e| repo::api_err(500, format!("작업 실행 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_update_month(
    app: tauri::AppHandle,
    id: i64,
    payload: Value,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || repo::update_month(&data_dir, id, payload))
        .await
        .map_err(|e| repo::api_err(500, format!("작업 실행 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_delete_month(app: tauri::AppHandle, id: i64) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || repo::delete_month(&data_dir, id))
        .await
        .map_err(|e| repo::api_err(500, format!("작업 실행 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_get_month(app: tauri::AppHandle, id: i64) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || repo::get_month(&data_dir, id))
        .await
        .map_err(|e| repo::api_err(500, format!("작업 실행 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_create_item(
    app: tauri::AppHandle,
    month_id: i64,
    payload: Value,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || repo::create_item(&data_dir, month_id, payload))
        .await
        .map_err(|e| repo::api_err(500, format!("작업 실행 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_update_item(
    app: tauri::AppHandle,
    month_id: i64,
    item_id: i64,
    payload: Value,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        repo::update_item(&data_dir, month_id, item_id, payload)
    })
    .await
    .map_err(|e| repo::api_err(500, format!("작업 실행 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_delete_item(
    app: tauri::AppHandle,
    month_id: i64,
    item_id: i64,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || repo::delete_item(&data_dir, month_id, item_id))
        .await
        .map_err(|e| repo::api_err(500, format!("작업 실행 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_pull_previous(
    app: tauri::AppHandle,
    month_id: i64,
    payload: Value,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || repo::pull_previous(&data_dir, month_id, payload))
        .await
        .map_err(|e| repo::api_err(500, format!("작업 실행 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_export_pdf(
    app: tauri::AppHandle,
    month_id: i64,
    html: String,
) -> Result<String, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || super::export::export_month_pdf(&data_dir, month_id, &html))
        .await
        .map_err(|e| repo::api_err(500, format!("PDF 내보내기 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_upload_photo(
    app: tauri::AppHandle,
    month_id: i64,
    payload: Value,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || photos::upload_photo(&data_dir, month_id, payload))
        .await
        .map_err(|e| repo::api_err(500, format!("사진 업로드 작업 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_update_photo(
    app: tauri::AppHandle,
    pid: i64,
    payload: Value,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || photos::update_photo(&data_dir, pid, payload))
        .await
        .map_err(|e| repo::api_err(500, format!("사진 수정 작업 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_delete_photo(app: tauri::AppHandle, pid: i64) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || photos::delete_photo(&data_dir, pid))
        .await
        .map_err(|e| repo::api_err(500, format!("사진 삭제 작업 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_photo_site_links(
    app: tauri::AppHandle,
    ev_id: i64,
    payload: Value,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || photos::set_site_links(&data_dir, ev_id, payload))
        .await
        .map_err(|e| repo::api_err(500, format!("사진 연결 작업 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_photos_order(
    app: tauri::AppHandle,
    month_id: i64,
    payload: Value,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || photos::reorder(&data_dir, month_id, payload))
        .await
        .map_err(|e| repo::api_err(500, format!("사진 정렬 작업 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_photo_image(
    app: tauri::AppHandle,
    pid: i64,
    mode: String,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || photos::photo_image(&data_dir, pid, &mode))
        .await
        .map_err(|e| repo::api_err(500, format!("사진 이미지 조회 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_upload_signature(
    app: tauri::AppHandle,
    site_id: i64,
    role: String,
    payload: Value,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || signature::upload_signature(&data_dir, site_id, &role, payload))
        .await
        .map_err(|e| repo::api_err(500, format!("서명 업로드 작업 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_delete_signature(
    app: tauri::AppHandle,
    site_id: i64,
    role: String,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || signature::delete_signature(&data_dir, site_id, &role))
        .await
        .map_err(|e| repo::api_err(500, format!("서명 삭제 작업 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_adjust_signature(
    app: tauri::AppHandle,
    site_id: i64,
    role: String,
    payload: Value,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || signature::adjust_signature(&data_dir, site_id, &role, payload))
        .await
        .map_err(|e| repo::api_err(500, format!("서명 조정 작업 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_get_signature(
    app: tauri::AppHandle,
    site_id: i64,
    role: String,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || signature::get_signature_image(&data_dir, site_id, &role))
        .await
        .map_err(|e| repo::api_err(500, format!("서명 이미지 조회 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_create_evidence_board(
    app: tauri::AppHandle,
    month_id: i64,
    payload: Value,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || repo::create_evidence_board(&data_dir, month_id, payload))
        .await
        .map_err(|e| repo::api_err(500, format!("증빙보드 생성 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_update_evidence_board(
    app: tauri::AppHandle,
    bid: i64,
    payload: Value,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || repo::update_evidence_board(&data_dir, bid, payload))
        .await
        .map_err(|e| repo::api_err(500, format!("증빙보드 수정 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_delete_evidence_board(
    app: tauri::AppHandle,
    bid: i64,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || repo::delete_evidence_board(&data_dir, bid))
        .await
        .map_err(|e| repo::api_err(500, format!("증빙보드 삭제 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_checklist(app: tauri::AppHandle, month_id: i64) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || checklist::compute_checklist(&data_dir, month_id))
        .await
        .map_err(|e| repo::api_err(500, format!("인쇄 전 점검 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_export_xlsx(
    app: tauri::AppHandle,
    month_id: i64,
    parts: Vec<String>,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    let (default_name, bytes) =
        tauri::async_runtime::spawn_blocking(move || xlsx::export_month_xlsx(&data_dir, month_id, &parts))
            .await
            .map_err(|e| repo::api_err(500, format!("엑셀 생성 작업 오류: {}", e)))??;

    let picked = tauri::async_runtime::spawn_blocking(move || {
        rfd::FileDialog::new()
            .set_title("엑셀(.xlsx) 저장")
            .set_file_name(&default_name)
            .add_filter("Excel 통합 문서", &["xlsx"])
            .save_file()
    })
    .await
    .map_err(|e| repo::api_err(500, format!("파일 저장 대화상자 오류: {}", e)))?;

    let Some(path) = picked else {
        return Ok(serde_json::json!({ "status": "cancelled" }));
    };

    let write_path = path.clone();
    tauri::async_runtime::spawn_blocking(move || std::fs::write(&write_path, &bytes))
        .await
        .map_err(|e| repo::api_err(500, format!("엑셀 파일 쓰기 작업 오류: {}", e)))?
        .map_err(|e| repo::api_err(500, format!("엑셀 파일 저장 실패: {}", e)))?;

    let file_name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string_lossy().to_string());
    Ok(serde_json::json!({
        "status": "ok",
        "path": path.to_string_lossy().to_string(),
        "fileName": file_name
    }))
}

#[tauri::command]
pub async fn periodic_backup_export(
    app: tauri::AppHandle,
    dest_dir: Option<String>,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    let chosen_dir = match dest_dir {
        Some(d) if !d.trim().is_empty() => std::path::PathBuf::from(d),
        _ => {
            let picked = tauri::async_runtime::spawn_blocking(|| {
                rfd::FileDialog::new()
                    .set_title("주기별 서류 백업 저장 폴더 선택")
                    .pick_folder()
            })
            .await
            .map_err(|e| repo::api_err(500, format!("폴더 선택 대화상자 오류: {}", e)))?;
            let Some(p) = picked else {
                return Ok(serde_json::json!({ "status": "cancelled" }));
            };
            p
        }
    };
    tauri::async_runtime::spawn_blocking(move || backup::backup_export(&data_dir, &chosen_dir))
        .await
        .map_err(|e| repo::api_err(500, format!("백업 작업 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_backup_inspect(src_dir: Option<String>) -> Result<Value, String> {
    let chosen_dir = match src_dir {
        Some(d) if !d.trim().is_empty() => std::path::PathBuf::from(d),
        _ => {
            let picked = tauri::async_runtime::spawn_blocking(|| {
                rfd::FileDialog::new()
                    .set_title("복원할 백업 폴더 선택")
                    .pick_folder()
            })
            .await
            .map_err(|e| repo::api_err(500, format!("폴더 선택 대화상자 오류: {}", e)))?;
            let Some(p) = picked else {
                return Ok(serde_json::json!({ "status": "cancelled" }));
            };
            p
        }
    };
    tauri::async_runtime::spawn_blocking(move || backup::backup_inspect(&chosen_dir))
        .await
        .map_err(|e| repo::api_err(500, format!("백업 검사 작업 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_backup_restore(
    app: tauri::AppHandle,
    src_dir: String,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    let src_path = std::path::PathBuf::from(src_dir);
    tauri::async_runtime::spawn_blocking(move || backup::backup_restore(&data_dir, &src_path))
        .await
        .map_err(|e| repo::api_err(500, format!("백업 복원 작업 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_pdf_pages(data: String, max_side: Option<u32>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let res = super::pdf_extract::extract_pdf_pages_with_width(&data, max_side)
            .map_err(|e| repo::api_err(400, e))?;
        serde_json::to_value(res).map_err(|e| repo::api_err(500, format!("JSON 직렬화 실패: {}", e)))
    })
    .await
    .map_err(|e| repo::api_err(500, format!("PDF 페이지 추출 작업 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_ai_analyze(
    app: tauri::AppHandle,
    month_id: i64,
    file_name: String,
    data: String,
    hint_kind: Option<String>,
    engine: String,
    options: Option<crate::ai::AiOptions>,
    text_content: Option<String>,
    sha256_key: Option<String>,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    let secrets = crate::storage::load_secrets_raw(&data_dir).unwrap_or_default();
    let opts = options.unwrap_or_default();
    let hint = hint_kind.unwrap_or_else(|| "auto".to_string());
    ai_extract::analyze_month_evidence(
        &data_dir,
        month_id,
        &file_name,
        &data,
        &hint,
        &engine,
        &opts,
        &secrets,
        text_content.as_deref(),
        sha256_key.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn periodic_ai_apply(
    app: tauri::AppHandle,
    month_id: i64,
    payload: Value,
) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        ai_extract::apply_month_ai_candidates(&data_dir, month_id, payload)
    })
    .await
    .map_err(|e| repo::api_err(500, format!("AI 후보 반영 작업 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_orphan_photos_scan(app: tauri::AppHandle) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || photos::scan_orphan_photos(&data_dir))
        .await
        .map_err(|e| repo::api_err(500, format!("고아 사진 스캔 작업 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_orphan_photos_delete(app: tauri::AppHandle) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || photos::delete_orphan_photos(&data_dir))
        .await
        .map_err(|e| repo::api_err(500, format!("고아 사진 삭제 작업 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_photos_shrink_preview(app: tauri::AppHandle) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || photos::shrink_existing_photos_preview(&data_dir))
        .await
        .map_err(|e| repo::api_err(500, format!("사진 용량 조회 오류: {}", e)))?
}

#[tauri::command]
pub async fn periodic_photos_shrink_apply(app: tauri::AppHandle) -> Result<Value, String> {
    let data_dir = crate::current_data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || photos::shrink_existing_photos_apply(&data_dir))
        .await
        .map_err(|e| repo::api_err(500, format!("사진 일괄 축소 오류: {}", e)))?
}
