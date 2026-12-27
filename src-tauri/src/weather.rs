use chrono::{Local, NaiveDate};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WeatherInfo {
    pub condition: String,
    pub temp_max: f64,
    pub temp_min: f64,
    pub wind_max: f64,
    pub precip: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlaceCandidate {
    pub name: String,
    pub admin1: String,
    pub admin2: String,
    pub country: String,
    pub lat: f64,
    pub lon: f64,
}

pub fn encode_query_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 3);
    for b in input.as_bytes() {
        let ch = *b;
        if ch.is_ascii_alphanumeric() || matches!(ch, b'-' | b'_' | b'.' | b'~') {
            out.push(ch as char);
        } else {
            out.push_str(&format!("%{:02X}", ch));
        }
    }
    out
}

pub fn build_geocoding_url(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("검색할 지역명을 입력하세요.".to_string());
    }
    let clipped: String = trimmed.chars().take(80).collect();
    Ok(format!(
        "https://geocoding-api.open-meteo.com/v1/search?name={}&count=8&language=ko&format=json",
        encode_query_component(&clipped)
    ))
}

pub fn parse_geocoding_response(body: &Value) -> Vec<PlaceCandidate> {
    let Some(arr) = body.get("results").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        let Some(obj) = item.as_object() else { continue };
        let name = obj
            .get("name")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .unwrap_or("");
        let lat = obj.get("latitude").and_then(|v| v.as_f64());
        let lon = obj.get("longitude").and_then(|v| v.as_f64());
        let (Some(lat), Some(lon)) = (lat, lon) else { continue };
        if name.is_empty() || !lat.is_finite() || !lon.is_finite() {
            continue;
        }
        out.push(PlaceCandidate {
            name: name.to_string(),
            admin1: obj.get("admin1").and_then(|v| v.as_str()).unwrap_or("").trim().to_string(),
            admin2: obj.get("admin2").and_then(|v| v.as_str()).unwrap_or("").trim().to_string(),
            country: obj.get("country").and_then(|v| v.as_str()).unwrap_or("").trim().to_string(),
            lat,
            lon,
        });
    }
    out
}

fn classify_reqwest_error(prefix: &str, err: &reqwest::Error) -> String {
    if err.is_timeout() {
        format!("{} (원인: 시간 초과)", prefix)
    } else if err.is_connect() {
        format!("{} (원인: 연결 실패·DNS/프록시)", prefix)
    } else {
        let dbg = format!("{:?}", err).to_ascii_lowercase();
        if dbg.contains("tls") || dbg.contains("ssl") || dbg.contains("certificate") {
            format!("{} (원인: TLS 오류)", prefix)
        } else {
            format!("{} (원인: 네트워크 오류)", prefix)
        }
    }
}

pub async fn search_place(name: String) -> Result<Vec<PlaceCandidate>, String> {
    let url = build_geocoding_url(&name)?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| "지오코딩 HTTP 클라이언트 초기화에 실패했습니다.".to_string())?;

    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| classify_reqwest_error("지역 검색 서버에 연결하지 못했습니다.", &e))?;

    if !resp.status().is_success() {
        return Err(format!("지역 검색 서버 응답 오류 (HTTP {})", resp.status().as_u16()));
    }

    let body: Value = resp
        .json()
        .await
        .map_err(|_| "지역 검색 응답 JSON 파싱에 실패했습니다.".to_string())?;

    Ok(parse_geocoding_response(&body))
}

pub fn validate_weather_params(lat: f64, lon: f64, date: &str) -> Result<NaiveDate, String> {
    if !lat.is_finite() || !(-90.0..=90.0).contains(&lat) {
        return Err("위도 설정이 올바르지 않습니다(-90~90).".to_string());
    }
    if !lon.is_finite() || !(-180.0..=180.0).contains(&lon) {
        return Err("경도 설정이 올바르지 않습니다(-180~180).".to_string());
    }
    if date.len() != 10 {
        return Err("날짜 형식이 올바르지 않습니다(YYYY-MM-DD).".to_string());
    }
    NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .map_err(|_| "날짜 형식이 올바르지 않습니다(YYYY-MM-DD).".to_string())
}

pub fn map_weather_code(code: i64, _precip: f64) -> &'static str {
    match code {
        0..=2 => "맑음",
        3 | 45 | 48 => "흐림",
        51..=67 | 80..=82 | 95..=99 => "비",
        71..=77 | 85 | 86 => "눈",
        _ => "흐림",
    }
}

pub fn build_weather_url(
    lat: f64,
    lon: f64,
    target_date: NaiveDate,
    today: NaiveDate,
) -> Result<String, String> {
    let days_ago = (today - target_date).num_days();
    if days_ago < -16 {
        return Err("예보 가능 범위(16일 이내)를 벗어난 미래 날짜입니다.".to_string());
    }
    let base = if days_ago <= 90 {
        "https://api.open-meteo.com/v1/forecast"
    } else {
        "https://archive-api.open-meteo.com/v1/archive"
    };
    let d = target_date.format("%Y-%m-%d").to_string();
    Ok(format!(
        "{}?latitude={}&longitude={}&start_date={}&end_date={}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max&timezone=Asia%2FSeoul&wind_speed_unit=ms",
        base, lat, lon, d, d
    ))
}

pub fn parse_weather_response(body: &Value) -> Result<WeatherInfo, String> {
    let daily = body
        .get("daily")
        .and_then(|v| v.as_object())
        .ok_or_else(|| "날씨 응답 형식이 올바르지 않습니다.".to_string())?;

    let first_i64 = |key: &str| -> Result<i64, String> {
        daily
            .get(key)
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|v| v.as_i64())
            .ok_or_else(|| "해당 날짜의 날씨 데이터가 아직 제공되지 않습니다.".to_string())
    };
    let first_f64 = |key: &str| -> Result<f64, String> {
        daily
            .get(key)
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|v| v.as_f64())
            .ok_or_else(|| "해당 날짜의 날씨 데이터가 아직 제공되지 않습니다.".to_string())
    };

    let code = first_i64("weather_code")?;
    let temp_max = first_f64("temperature_2m_max")?;
    let temp_min = first_f64("temperature_2m_min")?;
    let precip = first_f64("precipitation_sum")?;
    let wind_max = first_f64("wind_speed_10m_max")?;

    Ok(WeatherInfo {
        condition: map_weather_code(code, precip).to_string(),
        temp_max,
        temp_min,
        wind_max,
        precip,
    })
}

pub async fn fetch_weather(lat: f64, lon: f64, date: String) -> Result<WeatherInfo, String> {
    let target_date = validate_weather_params(lat, lon, &date)?;
    let today = Local::now().date_naive();
    let url = build_weather_url(lat, lon, target_date, today)?;

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| "날씨 HTTP 클라이언트 초기화에 실패했습니다.".to_string())?;

    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| classify_reqwest_error("날씨 서버에 연결하지 못했습니다.", &e))?;

    if !resp.status().is_success() {
        return Err(format!("날씨 서버 응답 오류 (HTTP {})", resp.status().as_u16()));
    }

    let body: Value = resp
        .json()
        .await
        .map_err(|_| "날씨 응답 JSON 파싱에 실패했습니다.".to_string())?;

    parse_weather_response(&body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_map_weather_code_table() {
        for c in [0, 1, 2] {
            assert_eq!(map_weather_code(c, 0.0), "맑음");
        }
        for c in [3, 45, 48] {
            assert_eq!(map_weather_code(c, 0.0), "흐림");
        }
        for c in [51, 55, 61, 67, 80, 82, 95, 99] {
            assert_eq!(map_weather_code(c, 2.5), "비");
        }
        for c in [71, 75, 77, 85, 86] {
            assert_eq!(map_weather_code(c, 1.0), "눈");
        }
        assert_eq!(map_weather_code(999, 0.0), "흐림");
    }

    #[test]
    fn test_build_weather_url_branches() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 10).unwrap();
        let u_today = build_weather_url(37.5695, 126.6745, today, today).unwrap();
        assert!(u_today.starts_with("https://api.open-meteo.com/v1/forecast?"));
        assert!(u_today.contains("start_date=2026-12-10&end_date=2026-12-10"));
        assert!(u_today.contains("wind_speed_unit=ms"));

        let d90 = today - chrono::Duration::days(90);
        assert!(build_weather_url(37.5695, 126.6745, d90, today)
            .unwrap()
            .starts_with("https://api.open-meteo.com/v1/forecast?"));

        let d91 = today - chrono::Duration::days(91);
        assert!(build_weather_url(37.5695, 126.6745, d91, today)
            .unwrap()
            .starts_with("https://archive-api.open-meteo.com/v1/archive?"));

        let future17 = today + chrono::Duration::days(17);
        assert!(build_weather_url(37.5695, 126.6745, future17, today).is_err());
    }

    #[test]
    fn test_parse_weather_response_valid_and_null() {
        let sample = json!({
            "daily": {
                "time": ["2026-12-10"],
                "weather_code": [61],
                "temperature_2m_max": [9.4],
                "temperature_2m_min": [2.8],
                "precipitation_sum": [3.2],
                "wind_speed_10m_max": [4.2]
            }
        });
        let info = parse_weather_response(&sample).unwrap();
        assert_eq!(info.condition, "비");
        assert_eq!(info.temp_max, 9.4);
        assert_eq!(info.temp_min, 2.8);
        assert_eq!(info.precip, 3.2);
        assert_eq!(info.wind_max, 4.2);

        let null_sample = json!({
            "daily": {
                "time": ["2026-12-10"],
                "weather_code": [null],
                "temperature_2m_max": [9.4],
                "temperature_2m_min": [2.8],
                "precipitation_sum": [0.0],
                "wind_speed_10m_max": [2.0]
            }
        });
        assert!(parse_weather_response(&null_sample).is_err());
    }

    #[test]
    fn test_validate_weather_params() {
        assert!(validate_weather_params(37.5695, 126.6745, "2026-12-10").is_ok());
        assert!(validate_weather_params(91.0, 126.6745, "2026-12-10").is_err());
        assert!(validate_weather_params(37.5695, 181.0, "2026-12-10").is_err());
        assert!(validate_weather_params(37.5695, 126.6745, "2026-02-30").is_err());
        assert!(validate_weather_params(37.5695, 126.6745, "invalid").is_err());
    }

    #[test]
    fn test_build_geocoding_url_and_parse() {
        assert!(build_geocoding_url("   ").is_err());
        let url = build_geocoding_url("인천 서구").unwrap();
        assert!(url.starts_with("https://geocoding-api.open-meteo.com/v1/search?name="));
        assert!(url.contains("%EC%9D%B8%EC%B2%9C%20%EC%84%9C%EA%B5%AC"));
        assert!(url.ends_with("&count=8&language=ko&format=json"));

        let sample = json!({
            "results": [
                {
                    "name": "서구",
                    "admin1": "인천광역시",
                    "admin2": "",
                    "country": "대한민국",
                    "latitude": 37.5454,
                    "longitude": 126.676
                }
            ]
        });
        let list = parse_geocoding_response(&sample);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "서구");
        assert_eq!(list[0].admin1, "인천광역시");
        assert_eq!(list[0].lat, 37.5454);

        assert!(parse_geocoding_response(&json!({})).is_empty());
        assert!(parse_geocoding_response(&json!({ "results": [] })).is_empty());
    }
}
