const assert = require("assert");
const scEv = require("../src/js/sc_evidence.js");

// 1. PDF 허용(50MB 이하) 및 이미지 선검사
const pdfRes = scEv.validateEvidenceFile({ name: "receipt.PDF", size: 1024 });
assert.strictEqual(pdfRes.ok, true);
assert.strictEqual(pdfRes.isPdf, true);

const pdfTooBig = scEv.validateEvidenceFile({ name: "big.pdf", size: 50 * 1024 * 1024 + 1 });
assert.strictEqual(pdfTooBig.ok, false);
assert.strictEqual(pdfTooBig.isPdf, true);

assert.strictEqual(scEv.buildPdfPageSafeFileName("증빙(4월).pdf", 2), "증빙_4월_p2.png");

// 1-1. 대지 일괄 이동 대상 및 라벨 포맷 검증
const sampleMonth = {
  evidence_boards: [
    { id: 10, name: "안전시설 대지", per_page: 2, fit_mode: "cover" },
    { id: 20, name: "보호구 대지", per_page: 1, fit_mode: "contain" }
  ],
  photos: [
    { id: 1, kind: "evidence", board_id: null },
    { id: 2, kind: "evidence", board_id: 10 },
    { id: 3, kind: "evidence", board_id: 10 }
  ]
};
const targetsFromBasic = scEv.buildMoveTargetBoards(sampleMonth, null);
assert.strictEqual(targetsFromBasic.length, 2);
assert.strictEqual(targetsFromBasic[0].label, "안전시설 대지 (2장 · 2장/쪽 · 채우기)");
assert.strictEqual(targetsFromBasic[1].label, "보호구 대지 (0장 · 1장/쪽 · 맞춤)");

const targetsFrom10 = scEv.buildMoveTargetBoards(sampleMonth, 10);
assert.strictEqual(targetsFrom10.length, 2);
assert.strictEqual(targetsFrom10[0].id, null);
assert.strictEqual(targetsFrom10[0].label, "기본 대지 (1장)");
assert.strictEqual(targetsFrom10[1].id, 20);

assert.strictEqual(scEv.validateEvidenceFile({ name: "receipt.png", size: 2048 }).ok, true);
assert.strictEqual(scEv.validateEvidenceFile({ name: "receipt.jpg", size: 20 * 1024 * 1024 + 1 }).ok, false);

// 2. 금액 파싱 및 서식
assert.deepStrictEqual(scEv.parseAmountInput(""), { ok: true, value: null });
assert.deepStrictEqual(scEv.parseAmountInput(" 12,500 "), { ok: true, value: 12500 });
assert.strictEqual(scEv.parseAmountInput("-100").ok, false);
assert.strictEqual(scEv.parseAmountInput("12.5").ok, false);
assert.strictEqual(scEv.parseAmountInput("abc").ok, false);
assert.strictEqual(scEv.formatAmountInput(12500), "12,500");
assert.strictEqual(scEv.formatAmountInput(null), "");

// 3. 클립보드 붙여넣기 허용 조건
assert.strictEqual(scEv.canHandleEvidencePaste({ isActiveTab: true, hasMonth: true, activeElement: { tagName: "DIV" } }), true);
assert.strictEqual(scEv.canHandleEvidencePaste({ isActiveTab: false, hasMonth: true, activeElement: { tagName: "DIV" } }), false);
assert.strictEqual(scEv.canHandleEvidencePaste({ isActiveTab: true, hasMonth: false, activeElement: { tagName: "DIV" } }), false);
assert.strictEqual(scEv.canHandleEvidencePaste({ isActiveTab: true, hasMonth: true, activeElement: { tagName: "INPUT" } }), false);
assert.strictEqual(scEv.canHandleEvidencePaste({ isActiveTab: true, hasMonth: true, activeElement: { tagName: "TEXTAREA" } }), false);

// 4. 순서 이동 계산 (evidence 만 대상)
const photos = [
  { id: 1, kind: "site" },
  { id: 10, kind: "evidence" },
  { id: 11, kind: "evidence" }
];
assert.strictEqual(scEv.computeEvidenceReorderIds(photos, 10, -1).moved, false);
assert.deepStrictEqual(scEv.computeEvidenceReorderIds(photos, 10, 1).ids, [11, 10]);

// 5. DR-102: 삭제 확인창 문구 공통 헬퍼 (출처 항목 개수·합계 계산)
const msgWithItems = scEv.buildDeleteConfirmMessage(
  { id: 10, kind: "evidence" },
  [
    { id: 1, source_photo_id: 10, amount: 12000 },
    { id: 2, source_photo_id: 10, amount: 8000 },
    { id: 3, source_photo_id: 99, amount: 50000 },
    { id: 4, source_photo_id: null, amount: 30000 }
  ]
);
assert.ok(msgWithItems.includes("2개"));
assert.ok(msgWithItems.includes("20,000원"));
assert.strictEqual(
  scEv.buildDeleteConfirmMessage({ id: 10, kind: "evidence" }, [{ id: 4, source_photo_id: null, amount: 30000 }]),
  "이 증빙사진을 삭제하시겠습니까?"
);
assert.strictEqual(
  scEv.buildDeleteConfirmMessage({ id: 1, kind: "site" }, [{ id: 1, source_photo_id: 1, amount: 1000 }]),
  "이 현장사진을 삭제하시겠습니까?"
);

console.log("sc_evidence.test.js: all tests passed");
