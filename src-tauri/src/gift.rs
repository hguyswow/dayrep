//! 선물용 빌드: 빌드 시 DAYREP_GIFT_OPENROUTER_KEY 를 주면 첫 실행에 키·AI 엔진을 한 번 심는다.
//! 키는 소스에 두지 않는다. 일반 빌드에서는 아무 동작도 하지 않는다.

use crate::storage::{load_secrets_raw, load_settings, save_secret, save_settings};
use serde_json::{json, Value};
use std::path::Path;

const GIFT_KEY: Option<&str> = option_env!("DAYREP_GIFT_OPENROUTER_KEY");
const GIFT_MODEL: &str = "deepseek/deepseek-v4-flash";
const MARKER: &str = ".gift_seeded";

pub fn seed(data_dir: &Path) -> Result<(), String> {
    match GIFT_KEY {
        Some(key) if !key.trim().is_empty() => seed_with(data_dir, key),
        _ => Ok(()),
    }
}

fn object_entry<'a>(parent: &'a mut Value, key: &str) -> &'a mut Value {
    if !parent[key].is_object() {
        parent[key] = json!({});
    }
    &mut parent[key]
}

fn seed_with(data_dir: &Path, key: &str) -> Result<(), String> {
    let marker = data_dir.join(MARKER);
    // 이미 심었거나 사용자가 자기 키를 쓰고 있으면 건드리지 않는다.
    if marker.exists() || load_secrets_raw(data_dir)?.contains_key("openrouter") {
        return Ok(());
    }
    let mut settings = load_settings(data_dir)?;
    let ai = object_entry(&mut settings, "ai");
    ai["engine"] = json!("openrouter");
    object_entry(object_entry(ai, "endpoints"), "openrouter")["model"] = json!(GIFT_MODEL);
    save_settings(data_dir, settings)?;
    save_secret(data_dir, "openrouter", key)?;
    std::fs::write(&marker, b"").map_err(|e| format!("선물 설정 표식 저장 실패: {}", e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seeds_once_and_keeps_user_choice() {
        let dir = std::env::temp_dir().join(format!("dayrep_gift_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        save_settings(&dir, json!({ "siteName": "A" })).unwrap();

        seed_with(&dir, "sk-or-test-1").unwrap();
        let s = load_settings(&dir).unwrap();
        assert_eq!(s["siteName"], "A");
        assert_eq!(s["ai"]["engine"], "openrouter");
        assert_eq!(s["ai"]["endpoints"]["openrouter"]["model"], GIFT_MODEL);
        assert_eq!(load_secrets_raw(&dir).unwrap()["openrouter"], "sk-or-test-1");

        // 사용자가 키를 지우고 엔진을 바꾼 뒤에는 다시 심지 않는다.
        save_secret(&dir, "openrouter", "").unwrap();
        save_settings(&dir, json!({ "ai": { "engine": "gemini" } })).unwrap();
        seed_with(&dir, "sk-or-test-1").unwrap();
        assert_eq!(load_settings(&dir).unwrap()["ai"]["engine"], "gemini");
        assert!(!load_secrets_raw(&dir).unwrap().contains_key("openrouter"));

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
