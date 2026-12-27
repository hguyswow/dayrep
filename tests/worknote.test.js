const assert = require("assert");
const { shouldAutoImportDashboard } = require("../src/js/worknote.js");

function runTests() {
  const baseOpts = {
    enabled: true,
    dateStr: "2026-12-10",
    todayStr: "2026-12-10",
    dashboardUrl: "http://localhost:3000",
    dayData: { siteContext: { dailyReportText: "" } }
  };

  // 1. 스위치 ON + 오늘 + 빈 칸 + 표식 없음 -> true
  assert.strictEqual(shouldAutoImportDashboard(baseOpts), true);

  // 2. 스위치 OFF -> false
  assert.strictEqual(shouldAutoImportDashboard({ ...baseOpts, enabled: false }), false);

  // 3. 과거/미래 날짜 -> false
  assert.strictEqual(shouldAutoImportDashboard({ ...baseOpts, dateStr: "2026-12-09" }), false);
  assert.strictEqual(shouldAutoImportDashboard({ ...baseOpts, dateStr: "2026-12-11" }), false);

  // 4. 이미 입력된 내용 존재 -> false (덮어쓰기 금지)
  assert.strictEqual(
    shouldAutoImportDashboard({ ...baseOpts, dayData: { siteContext: { dailyReportText: "기존 작업" } } }),
    false
  );

  // 5. 같은 날 이미 자동 연동 표식 존재 -> false (비운 뒤 재삽입 방지)
  assert.strictEqual(
    shouldAutoImportDashboard({ ...baseOpts, dayData: { siteContext: { dailyReportText: "  ", dashAutoDate: "2026-12-10" } } }),
    false
  );

  // 6. 잘못된 URL -> false
  assert.strictEqual(shouldAutoImportDashboard({ ...baseOpts, dashboardUrl: "javascript:alert(1)" }), false);

  console.log("worknote.test.js: all tests passed");
}

runTests();
