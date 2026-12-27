use serde::{Deserialize, Serialize};

fn parse_ascii_digits(s: &str, min_len: usize, max_len: usize) -> Option<(i32, &str)> {
    let bytes = s.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i < min_len || i > max_len {
        return None;
    }
    let val = s[..i].parse::<i32>().ok()?;
    Some((val, &s[i..]))
}

fn match_sep_ymd(s: &str) -> Option<(i32, i32, i32)> {
    let (y, rest) = parse_ascii_digits(s, 4, 4)?;
    let mut chars = rest.chars();
    let sep1 = chars.next()?;
    if sep1 != '-' && sep1 != '.' && sep1 != '/' {
        return None;
    }
    let rest = chars.as_str();
    let (m, rest) = parse_ascii_digits(rest, 1, 2)?;
    let mut chars = rest.chars();
    let sep2 = chars.next()?;
    if sep2 != '-' && sep2 != '.' && sep2 != '/' {
        return None;
    }
    let rest = chars.as_str();
    let (d, rest) = parse_ascii_digits(rest, 1, 2)?;
    if !rest.is_empty() {
        return None;
    }
    Some((y, m, d))
}

fn match_compact_ymd(s: &str) -> Option<(i32, i32, i32)> {
    if s.len() != 8 || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let y = s[0..4].parse::<i32>().ok()?;
    let m = s[4..6].parse::<i32>().ok()?;
    let d = s[6..8].parse::<i32>().ok()?;
    Some((y, m, d))
}

fn match_hangul_ymd(s: &str) -> Option<(i32, i32, i32)> {
    let (y, rest) = parse_ascii_digits(s, 4, 4)?;
    let rest = rest.trim_start();
    let rest = rest.strip_prefix('년')?.trim_start();
    let (m, rest) = parse_ascii_digits(rest, 1, 2)?;
    let rest = rest.trim_start();
    let rest = rest.strip_prefix('월')?.trim_start();
    let (d, rest) = parse_ascii_digits(rest, 1, 2)?;
    let rest = rest.trim_start();
    let rest = match rest.strip_prefix('일') {
        Some(after) => after,
        None => rest,
    };
    if !rest.is_empty() {
        return None;
    }
    Some((y, m, d))
}

fn match_sep_md(s: &str, def_yr: i32) -> Option<(i32, i32, i32)> {
    let (m, rest) = parse_ascii_digits(s, 1, 2)?;
    let mut chars = rest.chars();
    let sep = chars.next()?;
    if sep != '-' && sep != '.' && sep != '/' {
        return None;
    }
    let rest = chars.as_str();
    let (d, rest) = parse_ascii_digits(rest, 1, 2)?;
    if !rest.is_empty() {
        return None;
    }
    Some((def_yr, m, d))
}

fn match_hangul_md(s: &str, def_yr: i32) -> Option<(i32, i32, i32)> {
    let (m, rest) = parse_ascii_digits(s, 1, 2)?;
    let rest = rest.trim_start();
    let rest = rest.strip_prefix('월')?.trim_start();
    let (d, rest) = parse_ascii_digits(rest, 1, 2)?;
    let rest = rest.trim_start();
    let rest = match rest.strip_prefix('일') {
        Some(after) => after,
        None => rest,
    };
    if !rest.is_empty() {
        return None;
    }
    Some((def_yr, m, d))
}

/// 원본 core/sorting.py parse_date_key 포팅 (5개 형식 + 실패 시 (9999, 99, 99))
pub fn parse_date_key(val: Option<&str>, default_year: Option<i32>) -> (i32, i32, i32) {
    let raw = match val {
        Some(v) => v.trim(),
        None => return (9999, 99, 99),
    };
    if raw.is_empty() {
        return (9999, 99, 99);
    }
    let def_yr = match default_year {
        Some(y) if y != 0 => y,
        _ => 2026,
    };

    if let Some(t) = match_sep_ymd(raw) {
        return t;
    }
    if let Some(t) = match_compact_ymd(raw) {
        return t;
    }
    if let Some(t) = match_hangul_ymd(raw) {
        return t;
    }
    if let Some(t) = match_sep_md(raw, def_yr) {
        return t;
    }
    if let Some(t) = match_hangul_md(raw, def_yr) {
        return t;
    }
    (9999, 99, 99)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SortableItem {
    pub id: i64,
    pub category: i64,
    pub used_date: Option<String>,
    pub sort_order: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SortablePhoto {
    pub id: i64,
    pub kind: String,
    pub taken_date: Option<String>,
    pub sort_order: Option<i64>,
}

pub fn sort_items<T, F>(items: &mut [T], default_year: Option<i32>, key_extract: F)
where
    F: Fn(&T) -> (i64, Option<&str>, Option<i64>, i64),
{
    items.sort_by_key(|it| {
        let (cat, used_date, sort_ord, id) = key_extract(it);
        let d_key = parse_date_key(used_date, default_year);
        (cat, d_key, sort_ord.unwrap_or(9999), id)
    });
}

pub fn sort_photos<T, F>(photos: &mut [T], default_year: Option<i32>, key_extract: F)
where
    F: Fn(&T) -> (&str, Option<&str>, Option<i64>, i64),
{
    photos.sort_by_key(|p| {
        let (kind, taken_date, sort_ord, id) = key_extract(p);
        let d_key = parse_date_key(taken_date, default_year);
        (kind.to_string(), d_key, sort_ord.unwrap_or(9999), id)
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_date_key() {
        assert_eq!(parse_date_key(Some("2026-11-26"), None), (2026, 11, 26));
        assert_eq!(parse_date_key(Some("2026.11.20"), None), (2026, 11, 20));
        assert_eq!(parse_date_key(Some("2026/11/05"), None), (2026, 11, 5));
        assert_eq!(parse_date_key(Some("20261105"), None), (2026, 11, 5));

        assert_eq!(parse_date_key(Some("11-20"), Some(2026)), (2026, 11, 20));
        assert_eq!(parse_date_key(Some("11.20"), Some(2026)), (2026, 11, 20));
        assert_eq!(parse_date_key(Some("11/20"), Some(2026)), (2026, 11, 20));

        assert_eq!(parse_date_key(Some("2026년 11월 20일"), None), (2026, 11, 20));
        assert_eq!(parse_date_key(Some("11월 20일"), Some(2026)), (2026, 11, 20));

        assert_eq!(parse_date_key(Some(""), None), (9999, 99, 99));
        assert_eq!(parse_date_key(Some("   "), None), (9999, 99, 99));
        assert_eq!(parse_date_key(None, None), (9999, 99, 99));
        assert_eq!(parse_date_key(Some("알수없음"), None), (9999, 99, 99));
    }

    #[test]
    fn test_parse_date_key_boundary_cases() {
        // 원본 정규식 동작과 동일하게 비달력 검증 없이 숫자 그룹 파싱
        assert_eq!(parse_date_key(Some("2024-02-29"), None), (2024, 2, 29));
        assert_eq!(parse_date_key(Some("2026-13-01"), None), (2026, 13, 1));
        assert_eq!(parse_date_key(Some("2026-02-30"), None), (2026, 2, 30));
        assert_eq!(parse_date_key(Some("2026-1-5"), None), (2026, 1, 5));
        assert_eq!(parse_date_key(Some("2026.01.05"), None), (2026, 1, 5));
        assert_eq!(parse_date_key(Some("20260105"), None), (2026, 1, 5));
        assert_eq!(parse_date_key(Some("2026년 1월 5일"), None), (2026, 1, 5));
        assert_eq!(parse_date_key(Some("1/5"), None), (2026, 1, 5));
        assert_eq!(parse_date_key(Some("1월 5일"), None), (2026, 1, 5));
        assert_eq!(parse_date_key(Some("2026년 1월 5"), None), (2026, 1, 5));
    }

    #[test]
    fn test_sort_items_and_photos() {
        let mut raw_items = vec![
            SortableItem { id: 1, category: 1, used_date: Some("2026-11-26".into()), sort_order: Some(1) },
            SortableItem { id: 2, category: 1, used_date: Some("2026-11-10".into()), sort_order: Some(2) },
            SortableItem { id: 3, category: 1, used_date: Some("".into()), sort_order: Some(3) },
            SortableItem { id: 4, category: 1, used_date: Some("2026-11-26".into()), sort_order: Some(4) },
            SortableItem { id: 5, category: 1, used_date: Some("2026-11-05".into()), sort_order: Some(5) },
            SortableItem { id: 6, category: 2, used_date: Some("2026-11-01".into()), sort_order: Some(6) },
        ];
        sort_items(&mut raw_items, Some(2026), |it| {
            (it.category, it.used_date.as_deref(), it.sort_order, it.id)
        });
        let ids: Vec<i64> = raw_items.iter().map(|it| it.id).collect();
        assert_eq!(ids, vec![5, 2, 1, 4, 3, 6]);

        let mut raw_photos = vec![
            SortablePhoto { id: 1, kind: "site".into(), taken_date: Some("2026.11.20".into()), sort_order: Some(1) },
            SortablePhoto { id: 2, kind: "site".into(), taken_date: Some("2026.11.02".into()), sort_order: Some(2) },
            SortablePhoto { id: 3, kind: "site".into(), taken_date: Some("".into()), sort_order: Some(3) },
            SortablePhoto { id: 4, kind: "site".into(), taken_date: Some("2026.11.20".into()), sort_order: Some(4) },
            SortablePhoto { id: 5, kind: "site".into(), taken_date: Some("2026.11.11".into()), sort_order: Some(5) },
        ];
        sort_photos(&mut raw_photos, Some(2026), |p| {
            (&p.kind, p.taken_date.as_deref(), p.sort_order, p.id)
        });
        let p_ids: Vec<i64> = raw_photos.iter().map(|p| p.id).collect();
        assert_eq!(p_ids, vec![2, 5, 1, 4, 3]);
    }
}
