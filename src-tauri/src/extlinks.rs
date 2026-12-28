use crate::storage::PhotoData;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::Path;
use std::process::Command;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const EXT_LINKS_FILE: &str = "ext_links.json";
const EXT_LINKS_BAK_FILE: &str = "ext_links.json.bak";
const MAX_TABS: usize = 8;
const MAX_TAB_LABEL_CHARS: usize = 12;
const MAX_ITEMS: usize = 100;
const MAX_LABEL_CHARS: usize = 40;
const MAX_TARGET_CHARS: usize = 1000;
const MAX_ARGS_CHARS: usize = 1000;
const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;

const BUILTIN_TABS: &[&str] = &["daily", "periodic"];
const ALLOWED_KINDS: &[&str] = &["app", "file", "folder", "url", "image"];
const ALLOWED_IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "bmp"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExtTab {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExtLinkItem {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub target: String,
    #[serde(default)]
    pub args: String,
    pub tab: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExtLinksFile {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub tabs: Vec<ExtTab>,
    #[serde(default)]
    pub items: Vec<ExtLinkItem>,
}

fn default_version() -> u32 {
    2
}

impl Default for ExtLinksFile {
    fn default() -> Self {
        Self {
            version: 2,
            tabs: Vec::new(),
            items: Vec::new(),
        }
    }
}

pub fn migrate_v1_tab(raw_tab: &str) -> String {
    let t = raw_tab.trim();
    match t {
        "doc1" | "doc2" | "doc3" | "doc4" | "doc5" | "archive" | "settings" | "guide" => {
            "daily".to_string()
        }
        "sc-cost" => "periodic".to_string(),
        other => other.to_string(),
    }
}

fn is_valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

pub fn validate_tabs(tabs: &[ExtTab]) -> Result<Vec<ExtTab>, String> {
    if tabs.len() > MAX_TABS {
        return Err(format!("사용자 탭은 최대 {}개까지 만들 수 있습니다.", MAX_TABS));
    }
    let mut seen_ids = HashSet::new();
    let mut seen_labels = HashSet::new();
    seen_labels.insert("일일 서류".to_string());
    seen_labels.insert("주기별 서류".to_string());

    let mut out = Vec::with_capacity(tabs.len());
    for t in tabs {
        let id = t.id.trim().to_string();
        if !is_valid_id(&id) || BUILTIN_TABS.contains(&id.as_str()) {
            return Err("사용자 탭 ID가 올바르지 않습니다.".to_string());
        }
        if !seen_ids.insert(id.clone()) {
            return Err("중복된 탭 ID가 있습니다.".to_string());
        }
        let label = t.label.trim().to_string();
        let label_len = label.chars().count();
        if label_len == 0 || label_len > MAX_TAB_LABEL_CHARS {
            return Err(format!("탭 이름은 1~{}자로 입력해 주세요.", MAX_TAB_LABEL_CHARS));
        }
        let label_key = label.to_lowercase();
        if !seen_labels.insert(label_key) {
            return Err(format!("이미 존재하는 탭 이름입니다: {}", label));
        }
        out.push(ExtTab { id, label });
    }
    Ok(out)
}

pub fn split_args(raw: &str) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_token = false;
    let mut quote: Option<char> = None;

    for ch in raw.chars() {
        match quote {
            Some(q) => {
                if ch == q {
                    quote = None;
                } else {
                    cur.push(ch);
                }
            }
            None => {
                if ch == '"' || ch == '\'' {
                    quote = Some(ch);
                    in_token = true;
                } else if ch.is_whitespace() {
                    if in_token {
                        out.push(std::mem::take(&mut cur));
                        in_token = false;
                    }
                } else {
                    cur.push(ch);
                    in_token = true;
                }
            }
        }
    }
    if quote.is_some() {
        return Err("실행 인수의 따옴표가 닫히지 않았습니다.".to_string());
    }
    if in_token {
        out.push(cur);
    }
    Ok(out)
}

pub fn validate_item(
    item: &ExtLinkItem,
    custom_tab_ids: &HashSet<String>,
) -> Result<ExtLinkItem, String> {
    let id = item.id.trim().to_string();
    if !is_valid_id(&id) {
        return Err("바로가기 ID 형식이 올바르지 않습니다.".to_string());
    }

    let label = item.label.trim().to_string();
    let label_len = label.chars().count();
    if label_len == 0 || label_len > MAX_LABEL_CHARS {
        return Err(format!("라벨은 1~{}자로 입력해 주세요.", MAX_LABEL_CHARS));
    }

    let kind = item.kind.trim().to_string();
    if !ALLOWED_KINDS.contains(&kind.as_str()) {
        return Err(format!("지원하지 않는 바로가기 종류입니다: {}", kind));
    }

    let tab = item.tab.trim().to_string();
    if !BUILTIN_TABS.contains(&tab.as_str()) && !custom_tab_ids.contains(&tab) {
        return Err(format!("존재하지 않는 탭입니다: {}", tab));
    }

    let target = item.target.trim().to_string();
    let target_len = target.chars().count();
    if target_len == 0 || target_len > MAX_TARGET_CHARS {
        return Err(format!("대상 경로/URL은 1~{}자로 입력해 주세요.", MAX_TARGET_CHARS));
    }
    if kind == "url" {
        let lower = target.to_ascii_lowercase();
        if !lower.starts_with("http://") && !lower.starts_with("https://") {
            return Err("URL은 http:// 또는 https:// 로 시작해야 합니다.".to_string());
        }
    }

    let args = if kind == "app" {
        item.args.trim().to_string()
    } else {
        String::new()
    };
    if args.chars().count() > MAX_ARGS_CHARS {
        return Err(format!("실행 인수는 최대 {}자까지 가능합니다.", MAX_ARGS_CHARS));
    }
    if kind == "app" && !args.is_empty() {
        let _ = split_args(&args)?;
    }

    Ok(ExtLinkItem {
        id,
        label,
        kind,
        target,
        args,
        tab,
    })
}

fn ext_links_path(data_dir: &Path) -> std::path::PathBuf {
    data_dir.join(EXT_LINKS_FILE)
}

fn backup_corrupt_file(path: &Path, data_dir: &Path) {
    let bak = data_dir.join(EXT_LINKS_BAK_FILE);
    let _ = std::fs::copy(path, bak);
}

pub fn load_ext_links(data_dir: &Path) -> Result<ExtLinksFile, String> {
    let path = ext_links_path(data_dir);
    if !path.is_file() {
        return Ok(ExtLinksFile::default());
    }
    let raw = match std::fs::read_to_string(&path) {
        Ok(s) => s,
        Err(_) => {
            backup_corrupt_file(&path, data_dir);
            return Ok(ExtLinksFile::default());
        }
    };
    match serde_json::from_str::<ExtLinksFile>(&raw) {
        Ok(parsed) => {
            let valid_tabs = validate_tabs(&parsed.tabs).unwrap_or_default();
            let custom_tab_ids: HashSet<String> =
                valid_tabs.iter().map(|t| t.id.clone()).collect();
            let mut clean = Vec::new();
            for mut it in parsed.items.into_iter().take(MAX_ITEMS) {
                it.tab = migrate_v1_tab(&it.tab);
                if let Ok(valid) = validate_item(&it, &custom_tab_ids) {
                    clean.push(valid);
                }
            }
            Ok(ExtLinksFile {
                version: 2,
                tabs: valid_tabs,
                items: clean,
            })
        }
        Err(_) => {
            backup_corrupt_file(&path, data_dir);
            Ok(ExtLinksFile::default())
        }
    }
}

pub fn save_ext_links(
    data_dir: &Path,
    tabs: Vec<ExtTab>,
    items: Vec<ExtLinkItem>,
) -> Result<ExtLinksFile, String> {
    let validated_tabs = validate_tabs(&tabs)?;
    let custom_tab_ids: HashSet<String> =
        validated_tabs.iter().map(|t| t.id.clone()).collect();

    if items.len() > MAX_ITEMS {
        return Err(format!("바로가기는 최대 {}개까지 등록할 수 있습니다.", MAX_ITEMS));
    }
    let mut seen_ids = HashSet::new();
    let mut validated_items = Vec::with_capacity(items.len());
    for it in &items {
        let v = validate_item(it, &custom_tab_ids)?;
        if !seen_ids.insert(v.id.clone()) {
            return Err("중복된 바로가기 ID가 있습니다.".to_string());
        }
        validated_items.push(v);
    }

    let path = ext_links_path(data_dir);
    if path.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if serde_json::from_str::<ExtLinksFile>(&raw).is_err() {
                backup_corrupt_file(&path, data_dir);
            }
        }
    }

    std::fs::create_dir_all(data_dir)
        .map_err(|e| format!("데이터 폴더 생성 실패: {}", e))?;
    let payload = ExtLinksFile {
        version: 2,
        tabs: validated_tabs,
        items: validated_items,
    };
    let json_text = serde_json::to_string_pretty(&payload)
        .map_err(|e| format!("바로가기 JSON 직렬화 실패: {}", e))?;
    let tmp_path = data_dir.join(format!("{}.tmp", EXT_LINKS_FILE));
    std::fs::write(&tmp_path, json_text.as_bytes())
        .map_err(|e| format!("바로가기 임시 파일 쓰기 실패: {}", e))?;
    if let Err(e) = std::fs::rename(&tmp_path, &path) {
        let _ = std::fs::write(&path, json_text.as_bytes())
            .map_err(|e2| format!("바로가기 저장 실패: {} / {}", e, e2))?;
        let _ = std::fs::remove_file(&tmp_path);
    }
    Ok(payload)
}

fn find_item_by_id(data_dir: &Path, id: &str) -> Result<ExtLinkItem, String> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return Err("바로가기 ID가 비어 있습니다.".to_string());
    }
    let loaded = load_ext_links(data_dir)?;
    loaded
        .items
        .into_iter()
        .find(|it| it.id == trimmed)
        .ok_or_else(|| "등록된 바로가기를 찾을 수 없습니다.".to_string())
}

fn spawn_command_detached(cmd: &mut Command) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("실행 실패: {}", e))
}

pub fn launch_ext_link(data_dir: &Path, id: &str) -> Result<(), String> {
    let item = find_item_by_id(data_dir, id)?;
    match item.kind.as_str() {
        "app" => {
            let p = Path::new(&item.target);
            if !p.is_file() {
                return Err(format!("대상을 찾을 수 없습니다: {}", item.target));
            }
            let arg_list = if item.args.trim().is_empty() {
                Vec::new()
            } else {
                split_args(&item.args)?
            };
            let mut cmd = Command::new(p);
            if !arg_list.is_empty() {
                cmd.args(&arg_list);
            }
            if let Some(parent) = p.parent() {
                if parent.is_dir() {
                    cmd.current_dir(parent);
                }
            }
            spawn_command_detached(&mut cmd)
        }
        "file" => {
            let p = Path::new(&item.target);
            if !p.is_file() {
                return Err(format!("대상을 찾을 수 없습니다: {}", item.target));
            }
            let mut cmd = Command::new("explorer.exe");
            cmd.arg(p);
            spawn_command_detached(&mut cmd)
        }
        "folder" => {
            let p = Path::new(&item.target);
            if !p.is_dir() {
                return Err(format!("대상을 찾을 수 없습니다: {}", item.target));
            }
            let mut cmd = Command::new("explorer.exe");
            cmd.arg(p);
            spawn_command_detached(&mut cmd)
        }
        "url" => {
            let lower = item.target.to_ascii_lowercase();
            if !lower.starts_with("http://") && !lower.starts_with("https://") {
                return Err("URL은 http:// 또는 https:// 로 시작해야 합니다.".to_string());
            }
            let mut cmd = Command::new("explorer.exe");
            cmd.arg(&item.target);
            spawn_command_detached(&mut cmd)
        }
        "image" => Err("이미지 항목은 전용 뷰어로 열어야 합니다.".to_string()),
        other => Err(format!("지원하지 않는 종류입니다: {}", other)),
    }
}

const ALLOWED_GUIDE_URLS: [&str; 3] = [
    "https://opencode.ai/auth",
    "https://openrouter.ai/keys",
    "https://aistudio.google.com/apikey",
];

pub fn validate_guide_url(url: &str) -> Result<&'static str, String> {
    let trimmed = url.trim();
    ALLOWED_GUIDE_URLS
        .iter()
        .copied()
        .find(|allowed| *allowed == trimmed)
        .ok_or_else(|| "허용되지 않은 가이드 URL입니다.".to_string())
}

pub fn open_guide_url(url: &str) -> Result<(), String> {
    let valid_url = validate_guide_url(url)?;
    let mut cmd = Command::new("explorer.exe");
    cmd.arg(valid_url);
    spawn_command_detached(&mut cmd)
}

pub fn read_ext_link_image(data_dir: &Path, id: &str) -> Result<PhotoData, String> {
    let item = find_item_by_id(data_dir, id)?;
    if item.kind != "image" {
        return Err("이미지 종류의 바로가기만 열 수 있습니다.".to_string());
    }
    let p = Path::new(&item.target);
    if !p.is_file() {
        return Err(format!("대상을 찾을 수 없습니다: {}", item.target));
    }
    let ext = p
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();
    if !ALLOWED_IMAGE_EXTS.contains(&ext.as_str()) {
        return Err(format!("지원하지 않는 이미지 확장자입니다: {}", ext));
    }
    let meta = std::fs::metadata(p)
        .map_err(|e| format!("이미지 파일 정보 조회 실패: {}", e))?;
    if meta.len() > MAX_IMAGE_BYTES {
        return Err("이미지 크기가 20MB를 초과합니다.".to_string());
    }
    let bytes = std::fs::read(p).map_err(|e| format!("이미지 읽기 실패: {}", e))?;
    let filename = p
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("image")
        .to_string();
    Ok(PhotoData {
        filename,
        ext,
        base64: STANDARD.encode(&bytes),
    })
}

pub fn load_ext_links_value(data_dir: &Path) -> Result<Value, String> {
    let loaded = load_ext_links(data_dir)?;
    Ok(json!(loaded))
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
    use std::io::Cursor;

    struct TestDir(std::path::PathBuf);
    impl TestDir {
        fn new(tag: &str) -> Self {
            let p = std::env::temp_dir().join(format!(
                "dayrep_extlinks_{}_{}",
                tag,
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            let _ = std::fs::create_dir_all(&p);
            Self(p)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn sample_item(id: &str, kind: &str, target: &str, tab: &str) -> ExtLinkItem {
        ExtLinkItem {
            id: id.to_string(),
            label: "테스트".to_string(),
            kind: kind.to_string(),
            target: target.to_string(),
            args: String::new(),
            tab: tab.to_string(),
        }
    }

    #[test]
    fn validate_item_and_tabs_rejects_invalid_fields() {
        let custom: HashSet<String> = ["tab_work".to_string()].into_iter().collect();
        assert!(validate_item(&sample_item("el_1", "bad", "C:\\a.exe", "daily"), &custom).is_err());
        assert!(validate_item(&sample_item("el_1", "app", "C:\\a.exe", "missing_tab"), &custom).is_err());
        assert!(validate_item(&sample_item("el_1", "url", "file:///c:/a.txt", "daily"), &custom).is_err());
        assert!(validate_item(&sample_item("el_1", "url", "javascript:alert(1)", "daily"), &custom).is_err());
        assert!(validate_item(&sample_item("el_1", "url", "https://example.com", "daily"), &custom).is_ok());
        assert!(validate_item(&sample_item("el_1", "url", "https://example.com", "periodic"), &custom).is_ok());
        assert!(validate_item(&sample_item("el_1", "url", "https://example.com", "tab_work"), &custom).is_ok());

        let mut long_label = sample_item("el_1", "url", "https://example.com", "daily");
        long_label.label = "가".repeat(41);
        assert!(validate_item(&long_label, &custom).is_err());
        long_label.label = " ".to_string();
        assert!(validate_item(&long_label, &custom).is_err());

        let long_target = "a".repeat(1001);
        assert!(validate_item(&sample_item("el_1", "file", &long_target, "daily"), &custom).is_err());

        // 사용자 탭 검증: 최대 8개, 라벨 1~12자, 중복 불가, 내장 ID 불가
        assert!(validate_tabs(&[ExtTab { id: "daily".into(), label: "커스텀".into() }]).is_err());
        assert!(validate_tabs(&[ExtTab { id: "tab_1".into(), label: "".into() }]).is_err());
        assert!(validate_tabs(&[ExtTab { id: "tab_1".into(), label: "가".repeat(13) }]).is_err());
        assert!(validate_tabs(&[
            ExtTab { id: "tab_1".into(), label: "업무도구".into() },
            ExtTab { id: "tab_2".into(), label: "업무도구".into() },
        ])
        .is_err());
        let nine_tabs: Vec<ExtTab> = (0..9)
            .map(|i| ExtTab { id: format!("tab_{}", i), label: format!("탭{}", i) })
            .collect();
        assert!(validate_tabs(&nine_tabs).is_err());
    }

    #[test]
    fn split_args_handles_quotes_and_errors() {
        assert_eq!(split_args("").unwrap(), Vec::<String>::new());
        assert_eq!(
            split_args(r#"--port 8080 --name "my site" 'single quoted'"#).unwrap(),
            vec!["--port", "8080", "--name", "my site", "single quoted"]
        );
        assert!(split_args(r#"--name "unclosed"#).is_err());
    }

    #[test]
    fn v1_migration_and_save_load_roundtrip_and_corrupt_backup() {
        let tmp = TestDir::new("roundtrip");
        assert!(load_ext_links(tmp.path()).unwrap().items.is_empty());

        // v1 파일 자동 이전: doc1~guide -> daily, sc-cost -> periodic
        let v1_json = json!({
            "version": 1,
            "items": [
                { "id": "el_a", "label": "교육링크", "kind": "url", "target": "https://a.com", "args": "", "tab": "doc1" },
                { "id": "el_b", "label": "안전비링크", "kind": "url", "target": "https://b.com", "args": "", "tab": "sc-cost" }
            ]
        });
        std::fs::write(tmp.path().join(EXT_LINKS_FILE), v1_json.to_string()).unwrap();
        let migrated = load_ext_links(tmp.path()).unwrap();
        assert_eq!(migrated.version, 2);
        assert_eq!(migrated.items[0].tab, "daily");
        assert_eq!(migrated.items[1].tab, "periodic");

        let tabs = vec![ExtTab { id: "tab_tools".into(), label: "업무도구".into() }];
        let items = vec![
            sample_item("el_1", "url", "https://example.com", "daily"),
            sample_item("el_2", "folder", "C:\\Windows", "tab_tools"),
        ];
        save_ext_links(tmp.path(), tabs.clone(), items.clone()).unwrap();
        let loaded = load_ext_links(tmp.path()).unwrap();
        assert_eq!(loaded.tabs, tabs);
        assert_eq!(loaded.items, items);

        // 사용자 보고 입력 그대로(한글·괄호·공백 경로, kind=app, .xlsx, tab=daily) 저장·로드 통과 확인
        let xlsx_app_item = ExtLinkItem {
            id: "el_user_xlsx".to_string(),
            label: "작업일보".to_string(),
            kind: "app".to_string(),
            target: r"D:\카톡\작업일보(웹하드 발주처 보고).xlsx".to_string(),
            args: String::new(),
            tab: "daily".to_string(),
        };
        save_ext_links(tmp.path(), tabs.clone(), vec![xlsx_app_item.clone()]).unwrap();
        let loaded_xlsx = load_ext_links(tmp.path()).unwrap();
        assert_eq!(loaded_xlsx.items, vec![xlsx_app_item]);

        // 존재하지 않는 탭 참조 거부
        assert!(save_ext_links(
            tmp.path(),
            tabs.clone(),
            vec![sample_item("el_x", "url", "https://example.com", "tab_deleted")]
        )
        .is_err());

        // 101개 거부
        let too_many: Vec<ExtLinkItem> = (0..101)
            .map(|i| sample_item(&format!("el_{}", i), "url", "https://example.com", "daily"))
            .collect();
        assert!(save_ext_links(tmp.path(), tabs, too_many).is_err());

        // 손상된 파일 로드 시 빈 목록 + .bak 보관
        std::fs::write(tmp.path().join(EXT_LINKS_FILE), b"{not valid json").unwrap();
        let recovered = load_ext_links(tmp.path()).unwrap();
        assert!(recovered.items.is_empty());
        assert!(recovered.tabs.is_empty());
        assert!(tmp.path().join(EXT_LINKS_BAK_FILE).is_file());
    }

    #[test]
    fn launch_missing_target_and_read_image() {
        let tmp = TestDir::new("launch");
        let img_path = tmp.path().join("sample.png");
        let img = RgbaImage::from_pixel(4, 4, Rgba([10, 20, 30, 255]));
        let mut buf = Vec::new();
        DynamicImage::ImageRgba8(img)
            .write_to(&mut Cursor::new(&mut buf), ImageFormat::Png)
            .unwrap();
        std::fs::write(&img_path, &buf).unwrap();

        let bad_app = tmp.path().join("not_exists.exe");
        let bad_txt = tmp.path().join("not_img.txt");
        std::fs::write(&bad_txt, b"hello").unwrap();

        save_ext_links(
            tmp.path(),
            vec![],
            vec![
                sample_item("el_missing", "app", &bad_app.to_string_lossy(), "daily"),
                sample_item("el_img", "image", &img_path.to_string_lossy(), "periodic"),
                sample_item("el_badimg", "image", &bad_txt.to_string_lossy(), "daily"),
            ],
        )
        .unwrap();

        let err = launch_ext_link(tmp.path(), "el_missing").unwrap_err();
        assert!(err.contains("대상을 찾을 수 없습니다"));
        assert!(launch_ext_link(tmp.path(), "no_such_id").is_err());

        let photo = read_ext_link_image(tmp.path(), "el_img").unwrap();
        assert_eq!(photo.filename, "sample.png");
        assert_eq!(photo.ext, "png");
        assert!(!photo.base64.is_empty());

        assert!(read_ext_link_image(tmp.path(), "el_badimg").is_err());
    }

    #[test]
    fn open_guide_url_allows_only_three_exact_urls() {
        assert_eq!(
            validate_guide_url("https://opencode.ai/auth").unwrap(),
            "https://opencode.ai/auth"
        );
        assert_eq!(
            validate_guide_url("https://openrouter.ai/keys").unwrap(),
            "https://openrouter.ai/keys"
        );
        assert_eq!(
            validate_guide_url("https://aistudio.google.com/apikey").unwrap(),
            "https://aistudio.google.com/apikey"
        );

        let rejected = [
            "",
            "http://opencode.ai/auth",
            "https://opencode.ai/auth?x=1",
            "https://opencode.ai/auth & calc.exe",
            "file:///C:/Windows/System32/calc.exe",
            "javascript:alert(1)",
            "https://example.com",
        ];
        for bad in rejected {
            assert!(validate_guide_url(bad).is_err(), "should reject: {}", bad);
            assert!(open_guide_url(bad).is_err(), "should reject open: {}", bad);
        }
    }
}
