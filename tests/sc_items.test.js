const assert = require("assert");
const scItems = require("../src/js/sc_items.js");

function runTests() {
  // 1. 수량 * 단가 금액 자동계산 (반올림, 소수, 잘못된 입력)
  assert.strictEqual(scItems.calcItemAmount(3, 5000), 15000);
  assert.strictEqual(scItems.calcItemAmount("2.5", "333"), 833);
  assert.strictEqual(scItems.calcItemAmount("invalid", 5000), 0);
  assert.strictEqual(scItems.calcItemAmount(2, ""), 0);

  // 2. 잘못된 숫자 입력 정규화
  assert.deepStrictEqual(
    scItems.normalizeItemPayload({ used_date: "2026-10-05", description: "안전모", qty: "abc", unit_price: "", amount: null }),
    { used_date: "2026-10-05", description: "안전모", qty: 1.0, unit_price: 0, amount: 0 }
  );

  // 3. 기본값 생성
  assert.deepStrictEqual(
    scItems.buildNewItemDefaults(2, { ym: "2026-10", written_date: "" }),
    { category: 2, used_date: "2026-10-01", description: "새 사용내역", qty: 1.0, unit_price: 0, amount: 0 }
  );
  assert.deepStrictEqual(
    scItems.buildNewItemDefaults(1, { ym: "2026-10", written_date: "2026-10-28" }),
    { category: 1, used_date: "2026-10-28", description: "새 사용내역", qty: 1.0, unit_price: 0, amount: 0 }
  );

  // 4. 카테고리별 분류 / 소계 / 총합
  const grouped = scItems.groupItemsByCategory([
    { id: 1, category: 1, amount: 100000 },
    { id: 2, category: 1, amount: 50000 },
    { id: 3, category: 3, amount: -10000 },
    { id: 4, category: 99, amount: 999 }
  ]);
  assert.strictEqual(grouped.byCat[1].length, 2);
  assert.strictEqual(grouped.subtotals[1], 150000);
  assert.strictEqual(grouped.subtotals[3], -10000);
  assert.strictEqual(grouped.totalAmount, 140000);

  console.log("sc_items.test.js: all tests passed");
  // DR-135: 분수 파서 및 표시 변환 왕복 검증
  assert.deepStrictEqual(scItems.parseQtyInput("1/2"), { ok: true, value: 0.5 });
  assert.deepStrictEqual(scItems.parseQtyInput("1 1/2"), { ok: true, value: 1.5 });
  assert.deepStrictEqual(scItems.parseQtyInput("0.5"), { ok: true, value: 0.5 });
  assert.strictEqual(scItems.parseQtyInput("abc").ok, false);
  assert.strictEqual(scItems.parseQtyInput("1/0").ok, false);
  assert.strictEqual(scItems.parseQtyInput("0").ok, false);

  assert.strictEqual(scItems.formatQtyFraction(0.5), "1/2");
  assert.strictEqual(scItems.formatQtyFraction(1.5), "1 1/2");
  assert.strictEqual(scItems.formatQtyFraction(1 / 3), "1/3");
  assert.strictEqual(scItems.formatQtyFraction(2), "2");
  assert.strictEqual(scItems.formatQtyFraction(0.37), "0.37");
  assert.strictEqual(scItems.calcItemAmount("1/2", 3000000), 1500000);
}

runTests();
