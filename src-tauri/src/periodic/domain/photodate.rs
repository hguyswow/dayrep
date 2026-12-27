use super::sorting::parse_date_key;
use serde_json::Value;
use std::collections::HashMap;

fn parse_sep_ymd_digits(s: &str) -> Option<(i32, i32, i32)> {
    let mut parts = s.split(|c| c == '-' || c == '.' || c == '/');
    let y_str = parts.next()?;
    let m_str = parts.next()?;
    let d_str = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    if y_str.len() != 4 || !y_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if !(1..=2).contains(&m_str.len()) || !m_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if !(1..=2).contains(&d_str.len()) || !d_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((
        y_str.parse().ok()?,
        m_str.parse().ok()?,
        d_str.parse().ok()?,
    ))
}

pub fn format_photo_date(date_str: &str) -> String {
    let s = date_str.trim();
    if s.is_empty() {
        return String::new();
    }
    if let Some((y, m, d)) = parse_sep_ymd_digits(s) {
        return format!("{:04}.{:02}.{:02}", y, m, d);
    }
    s.to_string()
}

pub fn effective_photo_date(
    row: &Value,
    mode: &str,
    item_dates: Option<&HashMap<i64, String>>,
    ev_dates: Option<&HashMap<i64, String>>,
) -> String {
    let obj = match row.as_object() {
        Some(o) => o,
        None => return String::new(),
    };
    let effective_mode = if mode.is_empty() { "user" } else { mode };
    let taken = obj
        .get("taken_date")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    let d: &str = if effective_mode == "shot" {
        match obj.get("shot_date").and_then(|v| v.as_str()) {
            Some(s) if !s.is_empty() => s,
            _ => taken,
        }
    } else if effective_mode == "receipt" {
        let kind = obj.get("kind").and_then(|v| v.as_str()).unwrap_or("");
        if kind == "site" {
            let ev_id = obj.get("ev_photo_id").and_then(|v| v.as_i64());
            match (ev_id, ev_dates) {
                (Some(eid), Some(map)) => map.get(&eid).map(|s| s.as_str()).unwrap_or(taken),
                _ => taken,
            }
        } else {
            let item_id = obj.get("item_id").and_then(|v| v.as_i64());
            match (item_id, item_dates) {
                (Some(iid), Some(map)) => match map.get(&iid) {
                    Some(ud) if !ud.is_empty() => ud.as_str(),
                    _ => taken,
                },
                _ => taken,
            }
        }
    } else {
        taken
    };

    format_photo_date(d)
}

pub fn build_date_maps(
    items: &[Value],
    evidence_photos: &[Value],
) -> (HashMap<i64, String>, HashMap<i64, String>) {
    let mut item_dates = HashMap::new();
    for it in items {
        if let Some(id) = it.get("id").and_then(|v| v.as_i64()) {
            let ud = it
                .get("used_date")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            item_dates.insert(id, ud);
        }
    }
    let mut ev_dates = HashMap::new();
    for ev in evidence_photos {
        if let Some(id) = ev.get("id").and_then(|v| v.as_i64()) {
            let d = effective_photo_date(ev, "receipt", Some(&item_dates), None);
            ev_dates.insert(id, d);
        }
    }
    (item_dates, ev_dates)
}

pub fn sort_site_photos_by_display(
    site_rows: &mut [Value],
    mode: &str,
    item_dates: Option<&HashMap<i64, String>>,
    ev_dates: Option<&HashMap<i64, String>>,
    default_year: Option<i32>,
) {
    site_rows.sort_by_key(|p| {
        let disp = effective_photo_date(p, mode, item_dates, ev_dates);
        let d_key = parse_date_key(Some(&disp), default_year);
        let sort_ord = p
            .get("sort_order")
            .and_then(|v| v.as_i64())
            .unwrap_or(9999);
        let id = p.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        (d_key, sort_ord, id)
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_effective_photo_date_modes() {
        let items = vec![json!({ "id": 10, "used_date": "2026-10-05" })];
        let ev_photos = vec![json!({ "id": 20, "kind": "evidence", "item_id": 10, "taken_date": "2026.10.01" })];
        let (item_dates, ev_dates) = build_date_maps(&items, &ev_photos);

        let site_photo = json!({
            "id": 1,
            "kind": "site",
            "taken_date": "2026-10-02",
            "shot_date": "2026.05.20",
            "ev_photo_id": 20
        });

        assert_eq!(
            effective_photo_date(&site_photo, "user", Some(&item_dates), Some(&ev_dates)),
            "2026.10.02"
        );
        assert_eq!(
            effective_photo_date(&site_photo, "shot", Some(&item_dates), Some(&ev_dates)),
            "2026.05.20"
        );
        assert_eq!(
            effective_photo_date(&site_photo, "receipt", Some(&item_dates), Some(&ev_dates)),
            "2026.10.05"
        );
    }

    #[test]
    fn test_sort_site_photos_by_display_three_modes() {
        let items = vec![json!({ "id": 10, "used_date": "2026-10-01" })];
        let ev_photos = vec![json!({ "id": 20, "kind": "evidence", "item_id": 10, "taken_date": "2026.10.15" })];
        let (item_dates, ev_dates) = build_date_maps(&items, &ev_photos);

        let base = vec![
            json!({ "id": 1, "kind": "site", "taken_date": "2026.10.20", "shot_date": "2026.10.03", "ev_photo_id": null, "sort_order": 1 }),
            json!({ "id": 2, "kind": "site", "taken_date": "2026.10.10", "shot_date": "2026.10.08", "ev_photo_id": 20, "sort_order": 2 }),
            json!({ "id": 3, "kind": "site", "taken_date": "", "shot_date": "", "ev_photo_id": null, "sort_order": 3 }),
        ];

        let mut user_rows = base.clone();
        sort_site_photos_by_display(&mut user_rows, "user", Some(&item_dates), Some(&ev_dates), Some(2026));
        assert_eq!(
            user_rows.iter().map(|r| r["id"].as_i64().unwrap()).collect::<Vec<_>>(),
            vec![2, 1, 3]
        );

        let mut shot_rows = base.clone();
        sort_site_photos_by_display(&mut shot_rows, "shot", Some(&item_dates), Some(&ev_dates), Some(2026));
        assert_eq!(
            shot_rows.iter().map(|r| r["id"].as_i64().unwrap()).collect::<Vec<_>>(),
            vec![1, 2, 3]
        );

        let mut rcpt_rows = base;
        sort_site_photos_by_display(&mut rcpt_rows, "receipt", Some(&item_dates), Some(&ev_dates), Some(2026));
        assert_eq!(
            rcpt_rows.iter().map(|r| r["id"].as_i64().unwrap()).collect::<Vec<_>>(),
            vec![2, 1, 3]
        );
    }
}
