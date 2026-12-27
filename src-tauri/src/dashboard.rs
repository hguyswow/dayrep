use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::net::Ipv4Addr;
use std::time::Duration;

const MAX_RESPONSE_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DashboardInfo {
    pub host: String,
    pub version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DashboardDay {
    pub report_text: String,
    pub equip_memo: String,
    pub crew_summary: String,
}

pub fn is_private_lan_host(host: &str) -> bool {
    let h = host.trim();
    if h.is_empty() {
        return false;
    }
    if h.eq_ignore_ascii_case("localhost") {
        return true;
    }
    if let Ok(ip) = h.parse::<Ipv4Addr>() {
        let [a, b, _, _] = ip.octets();
        return a == 10
            || (a == 172 && (16..=31).contains(&b))
            || (a == 192 && b == 168)
            || a == 127;
    }
    let lower = h.to_ascii_lowercase();
    if lower.ends_with(".local") && lower.len() > 6 && !lower.contains("..") {
        let stem = &lower[..lower.len() - 6];
        return stem
            .split('.')
            .all(|seg| !seg.is_empty() && seg.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-'));
    }
    // 점 없는 사내 호스트명 (예: work-pc, nas) 만 허용
    !h.contains('.') && h.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
}

pub fn normalize_dashboard_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("작업현황 서버 주소를 입력하세요.".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    let (scheme, rest) = if lower.starts_with("http://") {
        ("http", &trimmed[7..])
    } else if lower.starts_with("https://") {
        ("https", &trimmed[8..])
    } else {
        return Err("서버 주소는 http:// 또는 https:// 로 시작해야 합니다.".to_string());
    };

    if rest.is_empty()
        || rest.contains('@')
        || rest.contains('/')
        || rest.contains('?')
        || rest.contains('#')
        || rest.contains('\\')
        || rest.chars().any(char::is_whitespace)
    {
        return Err("서버 주소에 경로, 계정정보(@), 공백을 포함할 수 없습니다.".to_string());
    }

    let (host, port_opt) = match rest.rfind(':') {
        Some(idx) => {
            let h = &rest[..idx];
            let p_str = &rest[idx + 1..];
            let port: u16 = p_str
                .parse()
                .ok()
                .filter(|&p| p >= 1)
                .ok_or_else(|| "포트 번호가 올바르지 않습니다(1~65535).".to_string())?;
            (h, Some(port))
        }
        None => (rest, None),
    };

    if !is_private_lan_host(host) {
        return Err("작업현황 서버는 사내 주소만 사용할 수 있습니다.".to_string());
    }

    Ok(match port_opt {
        Some(p) => format!("{}://{}:{}", scheme, host, p),
        None => format!("{}://{}", scheme, host),
    })
}

pub fn validate_history_date(date: &str) -> Result<String, String> {
    if date.len() != 10 || NaiveDate::parse_from_str(date, "%Y-%m-%d").is_err() {
        return Err("날짜 형식이 올바르지 않습니다(YYYY-MM-DD).".to_string());
    }
    Ok(date.to_string())
}

fn walk_work_nodes(nodes: &[Value], depth: usize, lines: &mut Vec<String>) {
    for node in nodes {
        let Some(obj) = node.as_object() else { continue };
        let title = obj
            .get("t")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if !title.is_empty() {
            if depth == 0 {
                lines.push(format!("■ {}", title));
            } else if depth == 1 {
                lines.push(format!("- {}", title));
            } else {
                lines.push(format!("{}- {}", "  ".repeat(depth - 1), title));
            }
        }
        if let Some(children) = obj.get("c").and_then(|v| v.as_array()) {
            walk_work_nodes(children, depth + 1, lines);
        }
    }
}

fn value_as_trimmed_string(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.trim().to_string(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

pub fn format_dashboard_day(body: &Value) -> DashboardDay {
    let day = body.get("day").unwrap_or(body);

    let mut report_lines = Vec::new();
    if let Some(work_arr) = day.get("work").and_then(|v| v.as_array()) {
        walk_work_nodes(work_arr, 0, &mut report_lines);
    }

    let mut equip_parts = Vec::new();
    if let Some(equip_arr) = day.get("equip").and_then(|v| v.as_array()) {
        for item in equip_arr {
            let Some(obj) = item.as_object() else { continue };
            let name = value_as_trimmed_string(obj.get("name"));
            if name.is_empty() {
                continue;
            }
            let spec = value_as_trimmed_string(obj.get("spec"));
            let qty = value_as_trimmed_string(obj.get("qty"));
            let mut tokens = vec![name];
            if !spec.is_empty() {
                tokens.push(spec);
            }
            if !qty.is_empty() {
                tokens.push(qty);
            }
            equip_parts.push(tokens.join(" "));
        }
    }

    let mut crew_parts = Vec::new();
    if let Some(crew_arr) = day.get("crew").and_then(|v| v.as_array()) {
        for item in crew_arr {
            let Some(obj) = item.as_object() else { continue };
            let job = value_as_trimmed_string(obj.get("job"));
            let count = value_as_trimmed_string(obj.get("count"));
            if job.is_empty() || count.is_empty() {
                continue;
            }
            if count.ends_with('명') {
                crew_parts.push(format!("{} {}", job, count));
            } else {
                crew_parts.push(format!("{} {}명", job, count));
            }
        }
    }

    DashboardDay {
        report_text: report_lines.join("\n"),
        equip_memo: equip_parts.join(", "),
        crew_summary: crew_parts.join(", "),
    }
}

fn build_lan_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "작업현황 HTTP 클라이언트 초기화에 실패했습니다.".to_string())
}

fn classify_lan_error(err: &reqwest::Error) -> String {
    if err.is_timeout() {
        "작업현황 서버 응답 시간이 초과되었습니다(원인: 시간 초과).".to_string()
    } else {
        "작업현황 서버에 연결하지 못했습니다(원인: 연결 실패).".to_string()
    }
}

async fn read_json_limited(resp: reqwest::Response) -> Result<Value, String> {
    if let Some(len) = resp.content_length() {
        if len > MAX_RESPONSE_BYTES as u64 {
            return Err("작업현황 서버 응답 크기가 1MB를 초과합니다.".to_string());
        }
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|_| "작업현황 서버 응답을 읽지 못했습니다.".to_string())?;
    if bytes.len() > MAX_RESPONSE_BYTES {
        return Err("작업현황 서버 응답 크기가 1MB를 초과합니다.".to_string());
    }
    serde_json::from_slice(&bytes)
        .map_err(|_| "작업현황 서버 응답 형식이 올바르지 않습니다.".to_string())
}

pub async fn ping_dashboard(base_url: String) -> Result<DashboardInfo, String> {
    let base = normalize_dashboard_url(&base_url)?;
    let url = format!("{}/api/info", base);
    let client = build_lan_client()?;
    let resp = client.get(&url).send().await.map_err(|e| classify_lan_error(&e))?;
    if !resp.status().is_success() {
        return Err(format!("작업현황 서버 응답 오류 (HTTP {})", resp.status().as_u16()));
    }
    let val = read_json_limited(resp).await?;
    let host = value_as_trimmed_string(val.get("host"));
    let version = value_as_trimmed_string(val.get("version"));
    Ok(DashboardInfo {
        host: if host.is_empty() { "-".to_string() } else { host },
        version: if version.is_empty() { "-".to_string() } else { version },
    })
}

pub async fn fetch_dashboard_day(base_url: String, date: String) -> Result<DashboardDay, String> {
    let base = normalize_dashboard_url(&base_url)?;
    let valid_date = validate_history_date(&date)?;
    let url = format!("{}/api/history/day/{}", base, valid_date);
    let client = build_lan_client()?;
    let resp = client.get(&url).send().await.map_err(|e| classify_lan_error(&e))?;
    if resp.status().as_u16() == 404 {
        return Err("해당 날짜의 작업현황 기록이 없습니다(404).".to_string());
    }
    if !resp.status().is_success() {
        return Err(format!("작업현황 서버 응답 오류 (HTTP {})", resp.status().as_u16()));
    }
    let val = read_json_limited(resp).await?;
    Ok(format_dashboard_day(&val))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_lan_host_and_url_normalization() {
        assert_eq!(
            normalize_dashboard_url("http://localhost:3000/").unwrap(),
            "http://localhost:3000"
        );
        assert_eq!(
            normalize_dashboard_url("http://localhost:3000").unwrap(),
            "http://localhost:3000"
        );
        assert!(normalize_dashboard_url("http://10.0.0.5:8080").is_ok());
        assert!(normalize_dashboard_url("http://172.16.1.2").is_ok());
        assert!(normalize_dashboard_url("http://172.31.255.254").is_ok());
        assert!(normalize_dashboard_url("http://work-pc:3000").is_ok());
        assert!(normalize_dashboard_url("http://nas.local").is_ok());

        // 공인 IP, 외부 도메인, 우회 호스트, 경로/계정/비HTTP 스킴 거부
        assert!(normalize_dashboard_url("http://8.8.8.8:3000").is_err());
        assert!(normalize_dashboard_url("http://172.32.0.1:3000").is_err());
        assert!(normalize_dashboard_url("https://example.com").is_err());
        assert!(normalize_dashboard_url("http://localhost.evil.com:3000").is_err());
        assert!(normalize_dashboard_url("http://user@192.168.0.1:3000").is_err());
        assert!(normalize_dashboard_url("http://192.168.0.1:3000/api").is_err());
        assert!(normalize_dashboard_url("file:///etc/passwd").is_err());
        assert!(normalize_dashboard_url("javascript:alert(1)").is_err());
    }

    #[test]
    fn test_format_dashboard_day_real_shape_and_empty() {
        let sample = json!({
            "date": "2026-12-10",
            "day": {
                "work": [
                    {
                        "id": "w1",
                        "t": "오수중계펌프장",
                        "c": [
                            { "id": "w1a", "t": "가배수로 바닥 침전물 제거 및 정비", "c": [] },
                            {
                                "id": "w1b",
                                "t": "가설(임대)자재 반출",
                                "c": [
                                    { "id": "w1b1", "t": "유로폼 정리", "c": [] }
                                ]
                            },
                            { "id": "w1c", "t": "   ", "c": [] }
                        ]
                    }
                ],
                "equip": [
                    { "name": "25톤 카고크레인", "spec": "1대", "qty": "" },
                    { "name": "굴착기", "spec": "06W", "qty": "2대" }
                ],
                "crew": [
                    { "job": "직원", "count": "6" },
                    { "job": "구조물", "count": "2" },
                    { "job": "미입력", "count": "" }
                ]
            }
        });

        let formatted = format_dashboard_day(&sample);
        assert_eq!(
            formatted.report_text,
            "■ 오수중계펌프장\n- 가배수로 바닥 침전물 제거 및 정비\n- 가설(임대)자재 반출\n  - 유로폼 정리"
        );
        assert_eq!(formatted.equip_memo, "25톤 카고크레인 1대, 굴착기 06W 2대");
        assert_eq!(formatted.crew_summary, "직원 6명, 구조물 2명");

        let empty = format_dashboard_day(&json!({ "date": "2026-12-10", "day": {} }));
        assert_eq!(empty.report_text, "");
        assert_eq!(empty.equip_memo, "");
        assert_eq!(empty.crew_summary, "");
    }
}
