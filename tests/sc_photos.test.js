const assert = require("assert");
const scPhotos = require("../src/js/sc_photos.js");

// 1. 파일 선검사
assert.strictEqual(scPhotos.validatePhotoFile({ name: "photo.JPG", size: 1024 }).ok, true);
assert.strictEqual(scPhotos.validatePhotoFile({ name: "photo.png", size: 20 * 1024 * 1024 }).ok, true);
assert.strictEqual(scPhotos.validatePhotoFile({ name: "evil.txt", size: 100 }).ok, false);
assert.strictEqual(scPhotos.validatePhotoFile({ name: "empty.jpg", size: 0 }).ok, false);
assert.strictEqual(scPhotos.validatePhotoFile({ name: "huge.jpg", size: 20 * 1024 * 1024 + 1 }).ok, false);

// 2. 회전 정규화 및 캐시 키
assert.strictEqual(scPhotos.normalizeRotation(-90), 270);
assert.strictEqual(scPhotos.normalizeRotation(450), 90);
assert.strictEqual(scPhotos.makeThumbCacheKey(12, -90), "12:270");

// 3. 카드 payload 정규화
assert.deepStrictEqual(
  scPhotos.normalizePhotoPayload({ location: "1층", taken_date: "2026.10.05", rotation: -90, stamp: false }),
  { location: "1층", taken_date: "2026.10.05", rotation: 270, stamp: 0 }
);

// 4. 순서 이동 계산 (현장사진만 대상, 경계 처리)
const sample = [
  { id: 1, kind: "site" },
  { id: 2, kind: "site" },
  { id: 3, kind: "evidence" },
  { id: 4, kind: "site" }
];
assert.strictEqual(scPhotos.computeReorderIds(sample, 1, -1).moved, false);
assert.strictEqual(scPhotos.computeReorderIds(sample, 4, 1).moved, false);

const upRes = scPhotos.computeReorderIds(sample, 2, -1);
assert.strictEqual(upRes.moved, true);
assert.deepStrictEqual(upRes.ids, [2, 1, 4]);

const downRes = scPhotos.computeReorderIds(sample, 2, 1);
assert.strictEqual(downRes.moved, true);
assert.deepStrictEqual(downRes.ids, [1, 4, 2]);

// DR-103: 현장사진 Ctrl+V 붙여넣기 허용 조건 & setTabActive
assert.strictEqual(typeof scPhotos.setTabActive, "function");
assert.strictEqual(scPhotos.canHandleSitePaste({ isActiveTab: true, hasMonth: true, activeElement: { tagName: "DIV" } }), true);
assert.strictEqual(scPhotos.canHandleSitePaste({ isActiveTab: false, hasMonth: true, activeElement: { tagName: "DIV" } }), false);
assert.strictEqual(scPhotos.canHandleSitePaste({ isActiveTab: true, hasMonth: false, activeElement: { tagName: "DIV" } }), false);
assert.strictEqual(scPhotos.canHandleSitePaste({ isActiveTab: true, hasMonth: true, activeElement: { tagName: "INPUT" } }), false);
assert.strictEqual(scPhotos.canHandleSitePaste({ isActiveTab: true, hasMonth: true, activeElement: { tagName: "TEXTAREA" } }), false);
assert.strictEqual(scPhotos.canHandleSitePaste({ isActiveTab: true, hasMonth: true, activeElement: { tagName: "SELECT" } }), false);
assert.strictEqual(scPhotos.canHandleSitePaste({ isActiveTab: true, hasMonth: true, activeElement: { tagName: "DIV", isContentEditable: true } }), false);

// 6. 연결 증빙 옵션 라벨 포맷 검증
const lbl = scPhotos.formatEvidenceOptionLabel(
  { id: 10, taken_date: "2026.04.05", content: "안전모 10개 및 안전화 5켤레 일괄 구입 내역서", amount: 150000 },
  0
);
assert.strictEqual(lbl.includes("1번"), true);
assert.strictEqual(lbl.includes("2026.04.05"), true);
assert.strictEqual(lbl.includes("150,000원"), true);
assert.strictEqual(lbl.includes("…"), true);

console.log("sc_photos.test.js: all tests passed");
