const assert = require("assert");
const ext = require("../src/js/extlinks.js");

const customTabs = [
  { id: "tab_tools", label: "업무도구" }
];

// 1. v1 -> v2 탭 이전
assert.strictEqual(ext.migrateV1Tab("doc1"), "daily");
assert.strictEqual(ext.migrateV1Tab("doc5"), "daily");
assert.strictEqual(ext.migrateV1Tab("guide"), "daily");
assert.strictEqual(ext.migrateV1Tab("sc-cost"), "periodic");
assert.strictEqual(ext.migrateV1Tab("tab_tools"), "tab_tools");

// 2. validateExtTabDraft 검증 (1~12자, 중복/내장 이름 거부, 최대 8개)
assert.strictEqual(ext.validateExtTabDraft({ label: "" }, []).ok, false);
assert.strictEqual(ext.validateExtTabDraft({ label: "가".repeat(13) }, []).ok, false);
assert.strictEqual(ext.validateExtTabDraft({ label: "일일 서류" }, []).ok, false);
assert.strictEqual(ext.validateExtTabDraft({ label: "업무도구" }, customTabs).ok, false);
assert.strictEqual(ext.validateExtTabDraft({ label: "업무도구" }, customTabs, "tab_tools").ok, true);
const eightTabs = Array.from({ length: 8 }, (_, i) => ({ id: "tab_" + i, label: "탭" + i }));
assert.strictEqual(ext.validateExtTabDraft({ label: "추가탭" }, eightTabs).ok, false);

// 3. validateExtLinkDraft 검증
assert.strictEqual(ext.validateExtLinkDraft({ label: "", kind: "url", tab: "daily", target: "https://example.com" }, customTabs).ok, false);
assert.strictEqual(ext.validateExtLinkDraft({ label: "잘못된종류", kind: "bad", tab: "daily", target: "https://example.com" }, customTabs).ok, false);
assert.strictEqual(ext.validateExtLinkDraft({ label: "없는탭", kind: "url", tab: "tab_missing", target: "https://example.com" }, customTabs).ok, false);
assert.strictEqual(ext.validateExtLinkDraft({ label: "fileURL거부", kind: "url", tab: "daily", target: "file:///C:/a.txt" }, customTabs).ok, false);

const okCustom = ext.validateExtLinkDraft({ label: "공단", kind: "url", tab: "tab_tools", target: "https://kosha.or.kr" }, customTabs);
assert.strictEqual(okCustom.ok, true);
assert.strictEqual(okCustom.item.tab, "tab_tools");

// 4. groupExtLinksByTab 검증 (v1 호환 + 사용자 탭 포함)
const grouped = ext.groupExtLinksByTab([
  { id: "el_1", label: "A", kind: "url", tab: "daily", target: "https://a.com" },
  { id: "el_2", label: "B", kind: "folder", tab: "doc2", target: "C:\\b" },
  { id: "el_3", label: "C", kind: "image", tab: "sc-cost", target: "C:\\c.png" },
  { id: "el_4", label: "D", kind: "app", tab: "tab_tools", target: "C:\\d.exe" },
  { id: "el_5", label: "무시", kind: "url", tab: "unknown", target: "https://x.com" }
], customTabs);
assert.strictEqual(grouped.daily.length, 2);
assert.strictEqual(grouped.periodic.length, 1);
assert.strictEqual(grouped.tab_tools.length, 1);

// 5. removeTabAndItems: 탭 삭제 시 해당 탭 항목도 함께 정리
const removed = ext.removeTabAndItems(
  customTabs,
  [
    { id: "el_1", tab: "daily" },
    { id: "el_2", tab: "tab_tools" },
    { id: "el_3", tab: "tab_tools" }
  ],
  "tab_tools"
);
assert.strictEqual(removed.tabs.length, 0);
assert.strictEqual(removed.items.length, 1);
assert.strictEqual(removed.removedCount, 2);

// 6. DR-113: 사용자 보고 입력(한글·괄호·공백 .xlsx + kind=app) 저장 허용 + 비실행 확장자 경고 문구
const xlsxDraft = ext.validateExtLinkDraft({
  label: "작업일보",
  kind: "app",
  tab: "daily",
  target: "D:\\카톡\\작업일보(웹하드 발주처 보고).xlsx",
  args: ""
}, customTabs);
assert.strictEqual(xlsxDraft.ok, true);
assert.ok(ext.checkAppExtWarning("app", "D:\\카톡\\작업일보(웹하드 발주처 보고).xlsx").includes("‘파일’ 종류"));
assert.strictEqual(ext.checkAppExtWarning("app", "C:\\Windows\\notepad.exe"), "");
assert.strictEqual(ext.checkAppExtWarning("file", "D:\\카톡\\작업일보(웹하드 발주처 보고).xlsx"), "");

// 7. DR-138: 빈 이름 탭 추가 거부 및 손상된 빈 이름/기본ID 탭 자동 필터링
assert.strictEqual(ext.validateExtTabDraft({ label: "" }, []).ok, false);
assert.strictEqual(ext.validateExtTabDraft({ label: "   " }, []).ok, false);
const sanitized = ext.sanitizeCustomTabs([
  { id: "daily", name: "일일서류" },
  { id: "tab_empty", label: "   " },
  { id: "tab_ok", label: "현장자료" }
]);
assert.deepStrictEqual(sanitized, [{ id: "tab_ok", label: "현장자료" }]);

console.log("extlinks.test.js: all tests passed");
