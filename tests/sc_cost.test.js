const assert = require("assert");
const scCost = require("../src/js/sc_cost.js");

async function runTests() {
  // 1. 금액 서식 (0/null/빈값 -> '-', 양수 -> 콤마)
  assert.strictEqual(scCost.formatCurrency(0), "-");
  assert.strictEqual(scCost.formatCurrency(null), "-");
  assert.strictEqual(scCost.formatCurrency(""), "-");
  assert.strictEqual(scCost.formatCurrency(1250000), "1,250,000");
  assert.strictEqual(scCost.formatCurrencyZero(0), "0");
  assert.strictEqual(scCost.formatCurrencyZero(1250000), "1,250,000");

  // 2. % <-> 0~1 변환 (부동소수점 반올림 오차 방지 + 경계)
  assert.strictEqual(scCost.ratioToPercent(0.15), 15);
  assert.strictEqual(scCost.ratioToPercent(0.1602), 16.02);
  assert.strictEqual(scCost.percentToRatio(15), 0.15);
  assert.strictEqual(scCost.percentToRatio("16.02"), 0.1602);
  assert.strictEqual(scCost.percentToRatio(""), 0);
  assert.strictEqual(scCost.percentToRatio(-1), null);
  assert.strictEqual(scCost.percentToRatio(101), null);

  // 3. 디바운스 마지막 값만 실행 + flush 즉시 실행
  const calls = [];
  const deb = scCost.createDebouncer((v) => calls.push(v), 30);
  deb.schedule("a");
  deb.schedule("b");
  deb.schedule("c");
  assert.strictEqual(calls.length, 0);
  await new Promise((r) => setTimeout(r, 60));
  assert.deepStrictEqual(calls, ["c"]);

  deb.schedule("flushed");
  assert.strictEqual(deb.hasPending(), true);
  deb.flush();
  assert.strictEqual(deb.hasPending(), false);
  assert.deepStrictEqual(calls, ["c", "flushed"]);

  // DR-106: stepZoom 경계값·부동소수 반올림·휠 방향
  assert.strictEqual(scCost.stepZoom(0.6, -120, 0.3, 1.2, 0.1), 0.7);
  assert.strictEqual(scCost.stepZoom(0.6, 120, 0.3, 1.2, 0.1), 0.5);
  assert.strictEqual(scCost.stepZoom(0.1 + 0.2, -120, 0.3, 1.2, 0.1), 0.4); // 0.30000000000000004 -> 0.4
  assert.strictEqual(scCost.stepZoom(1.2, -120, 0.3, 1.2, 0.1), 1.2);
  assert.strictEqual(scCost.stepZoom(0.3, 120, 0.3, 1.2, 0.1), 0.3);
  assert.strictEqual(scCost.stepZoom(1.0, 0, 0.7, 1.5, 0.1), 1.0);
  assert.strictEqual(scCost.stepZoom(1.5, -100, 0.7, 1.5, 0.1), 1.5);
  assert.strictEqual(scCost.stepZoom(0.7, 100, 0.7, 1.5, 0.1), 0.7);

  // loadSavedZoom / saveZoom (node 환경 localStorage 없음 예외 무시 포함)
  assert.strictEqual(scCost.loadSavedZoom("k", 0.6, 0.3, 1.2), 0.6);

  // DR-130: 현장사진/증빙사진 탭 버튼 title 툴팁 존재 확인
  const fs = require("fs");
  const path = require("path");
  const costSrc = fs.readFileSync(path.join(__dirname, "../src/js/sc_cost.js"), "utf8");
  assert.ok(costSrc.includes("tabSiteBtn.title = \"연결 증빙을 선택하면 날짜·내용이 증빙 기준으로 동기화됩니다\""), "tabSiteBtn title missing");
  assert.ok(costSrc.includes("tabEvBtn.title = \"증빙사진 카드의 '현장사진 연결' 버튼으로 현장사진(검수)을 연결하면, 현장사진의 날짜·내용이 증빙 내용 기준으로 자동 맞춰집니다.\""), "tabEvBtn title missing");

  // DR-134: 개시누계 저장 시 state.currentSite.opening 갱신, 미리보기 재렌더, blur flush 존재 확인
  assert.ok(costSrc.includes("state.currentSite.opening = updatedOpening"), "openingDebouncer must update state.currentSite.opening");
  assert.ok(costSrc.includes("renderGapjiSummary();\n          renderPreviewPages();") || costSrc.includes("renderGapjiSummary();\r\n          renderPreviewPages();"), "openingDebouncer must refresh preview pages");
  assert.ok(costSrc.includes("openingDebouncer.flush()"), "opening input blur must flush debouncer");

  console.log("sc_cost.test.js: all tests passed");
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
