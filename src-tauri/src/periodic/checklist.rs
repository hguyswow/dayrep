use super::db;
use super::domain::{
    photodate::{build_date_maps, effective_photo_date, format_photo_date, sort_site_photos_by_display},
    sorting::{sort_items, sort_photos},
};
use super::repo::api_err;
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::Path;

pub fn parse_ym(d_str: &str) -> Option<String> {
    let s = d_str.trim();
    if s.is_empty() {
        return None;
    }
    let mut parts = s.split(|c| c == '-' || c == '.' || c == '/');
    let y_str = parts.next()?;
    let m_str = parts.next()?;
    if y_str.len() != 4 || !y_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if m_str.is_empty() || m_str.len() > 2 || !m_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let m_val: u32 = m_str.parse().ok()?;
    if !(1..=12).contains(&m_val) {
        return None;
    }
    Some(format!("{}-{:02}", y_str, m_val))
}

fn format_krw(val: i64) -> String {
    let neg = val < 0;
    let digits = val.abs().to_string();
    let mut out = String::new();
    for (idx, ch) in digits.chars().rev().enumerate() {
        if idx > 0 && idx % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    let formatted: String = out.chars().rev().collect();
    if neg {
        format!("-₩{}", formatted)
    } else {
        format!("₩{}", formatted)
    }
}

pub struct ChecklistInput {
    pub ym: String,
    pub site_date_mode: String,
    pub evidence_date_mode: String,
    pub items: Vec<Value>,
    pub boards: Vec<Value>,
    pub photos: Vec<Value>,
}

pub fn evaluate_checklist(input: ChecklistInput) -> Value {
    let ym = input.ym.trim().to_string();
    let year: i32 = ym
        .split('-')
        .next()
        .and_then(|s| s.parse().ok())
        .unwrap_or(2026);

    let site_date_mode = if input.site_date_mode.trim().is_empty() {
        "user".to_string()
    } else {
        input.site_date_mode.clone()
    };
    let evidence_date_mode = if input.evidence_date_mode.trim().is_empty() {
        "receipt".to_string()
    } else {
        input.evidence_date_mode.clone()
    };

    let mut items = input.items;
    sort_items(&mut items, Some(year), |it| {
        (
            it["category"].as_i64().unwrap_or(0),
            it["used_date"].as_str(),
            it["sort_order"].as_i64(),
            it["id"].as_i64().unwrap_or(0),
        )
    });

    let mut board_modes: HashMap<i64, String> = HashMap::new();
    let mut valid_board_ids: HashMap<i64, String> = HashMap::new();
    for b in &input.boards {
        if let Some(bid) = b["id"].as_i64() {
            let dm = b["date_mode"].as_str().unwrap_or("receipt");
            board_modes.insert(bid, if dm.is_empty() { "receipt" } else { dm }.to_string());
            let name = b["name"]
                .as_str()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("추가 대지 {}", bid));
            valid_board_ids.insert(bid, name);
        }
    }

    let mut sorted_photos = input.photos;
    sort_photos(&mut sorted_photos, Some(year), |p| {
        (
            p["kind"].as_str().unwrap_or(""),
            p["taken_date"].as_str(),
            p["sort_order"].as_i64(),
            p["id"].as_i64().unwrap_or(0),
        )
    });

    let mut site_list: Vec<Value> = Vec::new();
    let mut evidence_list: Vec<Value> = Vec::new();
    for p in sorted_photos {
        if p["kind"].as_str() == Some("site") {
            site_list.push(p);
        } else {
            evidence_list.push(p);
        }
    }

    let (item_dates, ev_dates) = build_date_maps(&items, &evidence_list);
    sort_site_photos_by_display(
        &mut site_list,
        &site_date_mode,
        Some(&item_dates),
        Some(&ev_dates),
        Some(year),
    );

    let mut item_labels: HashMap<i64, String> = HashMap::new();
    for (idx, it) in items.iter().enumerate() {
        if let Some(iid) = it["id"].as_i64() {
            item_labels.insert(iid, format!("#{}", idx + 1));
        }
    }

    let mut photo_labels: HashMap<i64, String> = HashMap::new();
    for (idx, sp) in site_list.iter().enumerate() {
        if let Some(pid) = sp["id"].as_i64() {
            photo_labels.insert(pid, format!("공사 #{}", idx + 1));
        }
    }

    let mut basic_ev: Vec<Value> = Vec::new();
    for ep in &evidence_list {
        let bid = ep["board_id"].as_i64();
        if bid.map(|id| !valid_board_ids.contains_key(&id)).unwrap_or(true) {
            basic_ev.push(ep.clone());
        }
    }
    for (idx, ep) in basic_ev.iter().enumerate() {
        if let Some(pid) = ep["id"].as_i64() {
            photo_labels.insert(pid, format!("증빙 #{}", idx + 1));
        }
    }

    let mut ordered_evidence: Vec<Value> = basic_ev;
    for b in &input.boards {
        if let Some(bid) = b["id"].as_i64() {
            let b_name = valid_board_ids.get(&bid).cloned().unwrap_or_default();
            let mut b_photos: Vec<Value> = Vec::new();
            for ep in &evidence_list {
                if ep["board_id"].as_i64() == Some(bid) {
                    b_photos.push(ep.clone());
                }
            }
            for (idx, ep) in b_photos.iter().enumerate() {
                if let Some(pid) = ep["id"].as_i64() {
                    photo_labels.insert(pid, format!("증빙[{}] #{}", b_name, idx + 1));
                }
            }
            ordered_evidence.extend(b_photos);
        }
    }

    let mut checks: Vec<Value> = Vec::new();

    // 1. ev_unlinked
    let mut unlinked_ev: Vec<String> = Vec::new();
    for ep in &ordered_evidence {
        if ep["item_id"].is_null() {
            let pid = ep["id"].as_i64().unwrap_or(0);
            let label = photo_labels.get(&pid).map(String::as_str).unwrap_or("증빙");
            let disp_date = format_photo_date(ep["taken_date"].as_str().unwrap_or(""));
            let content_desc = ep["content"].as_str().unwrap_or("").trim();
            let mut s = label.to_string();
            if !disp_date.is_empty() {
                s.push(' ');
                s.push_str(&disp_date);
            }
            if !content_desc.is_empty() {
                s.push(' ');
                s.push_str(content_desc);
            }
            unlinked_ev.push(s.trim().to_string());
        }
    }
    if !unlinked_ev.is_empty() {
        checks.push(json!({
            "code": "ev_unlinked",
            "level": "warn",
            "title": "연결 안 된 증빙",
            "count": unlinked_ev.len(),
            "detail": unlinked_ev.iter().take(5).cloned().collect::<Vec<_>>(),
        }));
    }

    // 2. item_no_ev
    let ev_item_ids: HashSet<i64> = evidence_list
        .iter()
        .filter_map(|ep| ep["item_id"].as_i64())
        .collect();
    let mut no_ev_items: Vec<String> = Vec::new();
    for it in &items {
        let iid = it["id"].as_i64().unwrap_or(0);
        if !ev_item_ids.contains(&iid) {
            let label = item_labels.get(&iid).map(String::as_str).unwrap_or("");
            let dt = it["used_date"].as_str().unwrap_or("");
            let desc = it["description"].as_str().unwrap_or("").trim();
            let mut s = label.to_string();
            if !dt.is_empty() {
                s.push(' ');
                s.push_str(dt);
            }
            if !desc.is_empty() {
                s.push(' ');
                s.push_str(desc);
            }
            no_ev_items.push(s.trim().to_string());
        }
    }
    if !no_ev_items.is_empty() {
        checks.push(json!({
            "code": "item_no_ev",
            "level": "warn",
            "title": "증빙 없는 을지 항목",
            "count": no_ev_items.len(),
            "detail": no_ev_items.iter().take(5).cloned().collect::<Vec<_>>(),
        }));
    }

    // 3. empty_content
    let mut empty_content_list: Vec<String> = Vec::new();
    for sp in &site_list {
        if sp["content"].as_str().unwrap_or("").trim().is_empty() {
            let pid = sp["id"].as_i64().unwrap_or(0);
            let label = photo_labels.get(&pid).map(String::as_str).unwrap_or("공사");
            let dt = format_photo_date(sp["taken_date"].as_str().unwrap_or(""));
            let mut s = label.to_string();
            if !dt.is_empty() {
                s.push(' ');
                s.push_str(&dt);
            }
            empty_content_list.push(s.trim().to_string());
        }
    }
    for ep in &ordered_evidence {
        if ep["content"].as_str().unwrap_or("").trim().is_empty() {
            let pid = ep["id"].as_i64().unwrap_or(0);
            let label = photo_labels.get(&pid).map(String::as_str).unwrap_or("증빙");
            let dt = format_photo_date(ep["taken_date"].as_str().unwrap_or(""));
            let mut s = label.to_string();
            if !dt.is_empty() {
                s.push(' ');
                s.push_str(&dt);
            }
            empty_content_list.push(s.trim().to_string());
        }
    }
    if !empty_content_list.is_empty() {
        checks.push(json!({
            "code": "empty_content",
            "level": "warn",
            "title": "내용이 비어 있는 사진",
            "count": empty_content_list.len(),
            "detail": empty_content_list.iter().take(5).cloned().collect::<Vec<_>>(),
        }));
    }

    // 4. out_of_month
    let mut out_of_month_list: Vec<String> = Vec::new();
    for it in &items {
        let used_date = it["used_date"].as_str().unwrap_or("").trim();
        if !used_date.is_empty() {
            if let Some(item_ym) = parse_ym(used_date) {
                if item_ym != ym {
                    let iid = it["id"].as_i64().unwrap_or(0);
                    let label = item_labels.get(&iid).map(String::as_str).unwrap_or("");
                    let desc = it["description"].as_str().unwrap_or("").trim();
                    out_of_month_list.push(
                        format!("을지 {} ({}) {}", label, used_date, desc)
                            .trim()
                            .to_string(),
                    );
                }
            }
        }
    }
    for sp in &site_list {
        let disp_date = effective_photo_date(sp, &site_date_mode, Some(&item_dates), Some(&ev_dates));
        if !disp_date.is_empty() {
            if let Some(photo_ym) = parse_ym(&disp_date) {
                if photo_ym != ym {
                    let pid = sp["id"].as_i64().unwrap_or(0);
                    let label = photo_labels.get(&pid).map(String::as_str).unwrap_or("공사");
                    let cnt = sp["content"].as_str().unwrap_or("").trim();
                    out_of_month_list.push(
                        format!("{} ({}) {}", label, disp_date, cnt)
                            .trim()
                            .to_string(),
                    );
                }
            }
        }
    }
    for ep in &ordered_evidence {
        let b_mode = ep["board_id"]
            .as_i64()
            .and_then(|bid| board_modes.get(&bid))
            .map(String::as_str)
            .unwrap_or(&evidence_date_mode);
        let disp_date = effective_photo_date(ep, b_mode, Some(&item_dates), None);
        if !disp_date.is_empty() {
            if let Some(photo_ym) = parse_ym(&disp_date) {
                if photo_ym != ym {
                    let pid = ep["id"].as_i64().unwrap_or(0);
                    let label = photo_labels.get(&pid).map(String::as_str).unwrap_or("증빙");
                    let cnt = ep["content"].as_str().unwrap_or("").trim();
                    out_of_month_list.push(
                        format!("{} ({}) {}", label, disp_date, cnt)
                            .trim()
                            .to_string(),
                    );
                }
            }
        }
    }
    if !out_of_month_list.is_empty() {
        checks.push(json!({
            "code": "out_of_month",
            "level": "warn",
            "title": "해당 월 외의 날짜",
            "count": out_of_month_list.len(),
            "detail": out_of_month_list.iter().take(5).cloned().collect::<Vec<_>>(),
        }));
    }

    // 5. amount_total
    let total_evidence_amount: i64 = evidence_list
        .iter()
        .filter_map(|ep| ep["amount"].as_i64())
        .sum();
    let total_item_amount: i64 = items
        .iter()
        .filter_map(|it| it["amount"].as_i64())
        .sum();

    if !items.is_empty() || !evidence_list.is_empty() {
        let ev_s = format_krw(total_evidence_amount);
        let it_s = format_krw(total_item_amount);
        if total_evidence_amount < total_item_amount {
            checks.push(json!({
                "code": "amount_total",
                "level": "warn",
                "title": format!("증빙 금액 합계가 을지 공급가보다 적음 (증빙 {} < 을지 {})", ev_s, it_s),
                "count": 1,
                "detail": [
                    format!("증빙 합계: {} (부가세 포함)", ev_s),
                    format!("을지 합계: {} (공급가)", it_s),
                    "빠진 증빙이 있는지 확인하세요."
                ]
            }));
        } else {
            checks.push(json!({
                "code": "amount_total",
                "level": "info",
                "title": format!("금액 합계: 증빙 {} / 을지 {}", ev_s, it_s),
                "count": 0,
                "detail": [
                    format!("증빙 합계: {} (부가세 포함)", ev_s),
                    format!("을지 합계: {} (공급가)", it_s)
                ]
            }));
        }
    }

    let warn_count = checks
        .iter()
        .filter(|c| c["level"].as_str() == Some("warn"))
        .count();

    json!({
        "checks": checks,
        "ok": warn_count == 0
    })
}

pub fn compute_checklist(data_dir: &Path, month_id: i64) -> Result<Value, String> {
    let db_file = super::db_path(data_dir);
    if !db_file.is_file() {
        return Err(api_err(404, "월을 찾을 수 없습니다."));
    }
    let conn = db::open_readonly(&db_file).map_err(|e| api_err(500, e))?;

    let month_row: Option<(String, String, String)> = conn
        .query_row(
            "SELECT ym, COALESCE(site_date_mode, 'user'), COALESCE(evidence_date_mode, 'receipt')
             FROM months WHERE id = ?1",
            params![month_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| api_err(500, format!("월 조회 실패: {}", e)))?;

    let (ym, site_date_mode, evidence_date_mode) =
        month_row.ok_or_else(|| api_err(404, "월을 찾을 수 없습니다."))?;

    let items: Vec<Value> = {
        let mut stmt = conn
            .prepare(
                "SELECT id, category, used_date, description, amount, sort_order
                 FROM items WHERE month_id = ?1 ORDER BY sort_order ASC, id ASC",
            )
            .map_err(|e| api_err(500, format!("항목 조회 실패: {}", e)))?;
        let rows = stmt
            .query_map(params![month_id], |r| {
                Ok(json!({
                    "id": r.get::<_, i64>(0)?,
                    "category": r.get::<_, i64>(1)?,
                    "used_date": r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                    "description": r.get::<_, Option<String>>(3)?.unwrap_or_default(),
                    "amount": r.get::<_, Option<i64>>(4)?.unwrap_or(0),
                    "sort_order": r.get::<_, Option<i64>>(5)?.unwrap_or(0),
                }))
            })
            .map_err(|e| api_err(500, format!("항목 읽기 실패: {}", e)))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| api_err(500, e.to_string()))?
    };

    let boards: Vec<Value> = {
        let mut stmt = conn
            .prepare(
                "SELECT id, name, COALESCE(date_mode, 'receipt'), sort_order
                 FROM evidence_boards WHERE month_id = ?1 ORDER BY sort_order ASC, id ASC",
            )
            .map_err(|e| api_err(500, format!("증빙대지 조회 실패: {}", e)))?;
        let rows = stmt
            .query_map(params![month_id], |r| {
                Ok(json!({
                    "id": r.get::<_, i64>(0)?,
                    "name": r.get::<_, String>(1)?,
                    "date_mode": r.get::<_, String>(2)?,
                    "sort_order": r.get::<_, Option<i64>>(3)?.unwrap_or(0),
                }))
            })
            .map_err(|e| api_err(500, format!("증빙대지 읽기 실패: {}", e)))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| api_err(500, e.to_string()))?
    };

    let photos: Vec<Value> = {
        let mut stmt = conn
            .prepare(
                "SELECT id, kind, file_path, location, taken_date, shot_date, content, amount, item_id, ev_photo_id, board_id, sort_order
                 FROM photos WHERE month_id = ?1 ORDER BY sort_order ASC, id ASC",
            )
            .map_err(|e| api_err(500, format!("사진 조회 실패: {}", e)))?;
        let rows = stmt
            .query_map(params![month_id], |r| {
                Ok(json!({
                    "id": r.get::<_, i64>(0)?,
                    "kind": r.get::<_, String>(1)?,
                    "file_path": r.get::<_, String>(2)?,
                    "location": r.get::<_, Option<String>>(3)?.unwrap_or_default(),
                    "taken_date": r.get::<_, Option<String>>(4)?.unwrap_or_default(),
                    "shot_date": r.get::<_, Option<String>>(5)?,
                    "content": r.get::<_, Option<String>>(6)?.unwrap_or_default(),
                    "amount": r.get::<_, Option<i64>>(7)?,
                    "item_id": r.get::<_, Option<i64>>(8)?,
                    "ev_photo_id": r.get::<_, Option<i64>>(9)?,
                    "board_id": r.get::<_, Option<i64>>(10)?,
                    "sort_order": r.get::<_, Option<i64>>(11)?.unwrap_or(0),
                }))
            })
            .map_err(|e| api_err(500, format!("사진 읽기 실패: {}", e)))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| api_err(500, e.to_string()))?
    };

    Ok(evaluate_checklist(ChecklistInput {
        ym,
        site_date_mode,
        evidence_date_mode,
        items,
        boards,
        photos,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::periodic::repo::{create_item, create_month, create_site};
    use std::path::PathBuf;

    #[test]
    fn evaluate_checklist_all_five_rules_and_clean_case() {
        // 1. 5종 경고 모두 발생하는 합성 입력
        let dirty = evaluate_checklist(ChecklistInput {
            ym: "2026-11".to_string(),
            site_date_mode: "user".to_string(),
            evidence_date_mode: "receipt".to_string(),
            items: vec![
                json!({ "id": 1, "category": 1, "used_date": "2026-11-05", "description": "안전화", "amount": 50000, "sort_order": 1 }),
                json!({ "id": 2, "category": 2, "used_date": "2026-10-28", "description": "전월항목", "amount": 30000, "sort_order": 2 }),
            ],
            boards: vec![json!({ "id": 10, "name": "추가대지", "date_mode": "user", "sort_order": 0 })],
            photos: vec![
                json!({ "id": 101, "kind": "site", "taken_date": "2026.11.02", "content": "", "sort_order": 1 }),
                json!({ "id": 201, "kind": "evidence", "board_id": null, "taken_date": "2026.11.05", "content": "영수증1", "amount": 40000, "item_id": 1, "sort_order": 1 }),
                json!({ "id": 202, "kind": "evidence", "board_id": 10, "taken_date": "2026.12.01", "content": "  ", "amount": null, "item_id": null, "sort_order": 2 }),
            ],
        });
        assert_eq!(dirty["ok"], false);
        let checks = dirty["checks"].as_array().unwrap();
        let codes: HashMap<String, &Value> = checks
            .iter()
            .map(|c| (c["code"].as_str().unwrap().to_string(), c))
            .collect();
        assert_eq!(codes["ev_unlinked"]["count"], 1);
        assert_eq!(codes["item_no_ev"]["count"], 1);
        assert_eq!(codes["empty_content"]["count"], 2);
        assert_eq!(codes["out_of_month"]["count"], 2);
        assert_eq!(codes["amount_total"]["level"], "warn");

        // 2. 문제 없는 케이스 (증빙 >= 을지, 모든 연결·내용·월 일치)
        let clean = evaluate_checklist(ChecklistInput {
            ym: "2026-11".to_string(),
            site_date_mode: "user".to_string(),
            evidence_date_mode: "receipt".to_string(),
            items: vec![
                json!({ "id": 1, "category": 1, "used_date": "2026-11-05", "description": "안전화", "amount": 50000, "sort_order": 1 }),
            ],
            boards: vec![],
            photos: vec![
                json!({ "id": 101, "kind": "site", "taken_date": "2026.11.05", "content": "착용사진", "sort_order": 1 }),
                json!({ "id": 201, "kind": "evidence", "board_id": null, "taken_date": "2026.11.05", "content": "안전화 구입", "amount": 55000, "item_id": 1, "sort_order": 1 }),
            ],
        });
        assert_eq!(clean["ok"], true);
        let c_checks = clean["checks"].as_array().unwrap();
        assert_eq!(c_checks.len(), 1);
        assert_eq!(c_checks[0]["code"], "amount_total");
        assert_eq!(c_checks[0]["level"], "info");
    }

    #[test]
    fn compute_checklist_reads_db_readonly_and_handles_missing_month() {
        let dir: PathBuf = std::env::temp_dir().join("dayrep_chk_db_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let s = create_site(&dir, json!({ "name": "체크현장" })).unwrap();
        let m = create_month(&dir, s["id"].as_i64().unwrap(), json!({ "ym": "2026-11" })).unwrap();
        let mid = m["id"].as_i64().unwrap();
        create_item(&dir, mid, json!({ "category": 1, "used_date": "2026-11-10", "description": "항목", "amount": 10000 })).unwrap();

        let res = compute_checklist(&dir, mid).unwrap();
        assert_eq!(res["ok"], false);
        assert!(compute_checklist(&dir, 999999).unwrap_err().contains("404"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
