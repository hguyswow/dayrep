const assert = require("assert");
const scPages = require("../src/js/sc_pages.js");

function runTests() {
  // 1. 금액/비율 서식 (원본 pdf_doc.py format_currency / format_percent)
  assert.strictEqual(scPages.formatPdfCurrency(0), "-");
  assert.strictEqual(scPages.formatPdfCurrency(null), "-");
  assert.strictEqual(scPages.formatPdfCurrency(0, true, "₩"), "₩0");
  assert.strictEqual(scPages.formatPdfCurrency(1234567, false), "1,234,567");
  assert.strictEqual(scPages.formatPdfPercent(0.1602), "16.02%");
  assert.strictEqual(scPages.formatPdfPercent(0), "0.00%");

  // 2. 한국식 날짜 서식
  assert.strictEqual(scPages.formatYmKorean("2026-10"), "2026년 10월");
  assert.strictEqual(scPages.formatWrittenDateKorean("2026-10-31", "2026-10"), "2026 년   10월   31일");
  assert.strictEqual(scPages.formatWrittenDateKorean("", "2026-02"), "2026 년   2월   28일");
  assert.strictEqual(scPages.formatItemDate("2026-10-05"), "10월 5일");
  assert.strictEqual(scPages.singleLineName("인천\n  물류센터   공사"), "인천 물류센터 공사");

  // 3. 을지 페이지 분할: 빈 달 -> 1페이지 (9카테고리*2행 + 총합계 = 19행)
  const emptyPages = scPages.paginateEuljiRows([], 0);
  assert.strictEqual(emptyPages.length, 1);
  assert.strictEqual(emptyPages[0].length, 19);
  assert.strictEqual(emptyPages[0][18].type, "total");

  // 4. 을지 대량 항목(카테고리 1에 45행) -> 2페이지 이상으로 분할
  const manyItems = [];
  for (let i = 1; i <= 45; i++) {
    manyItems.push({
      id: i,
      category: 1,
      used_date: "2026-10-01",
      description: "항목 " + i,
      qty: 1,
      unit_price: 10000,
      amount: 10000
    });
  }
  const multiPages = scPages.paginateEuljiRows(manyItems, 450000);
  assert.ok(multiPages.length >= 2, "45 rows must split across multiple pages");
  const lastPage = multiPages[multiPages.length - 1];
  assert.strictEqual(lastPage[lastPage.length - 1].type, "total");
  assert.strictEqual(lastPage[lastPage.length - 1].cells[1], "₩450,000");

  // 5. 사진대지 날짜 규칙
  assert.strictEqual(scPages.formatPhotoDate("2026-10-05"), "2026.10.05");
  assert.strictEqual(
    scPages.effectivePhotoDate({ taken_date: "2026-10-01", shot_date: "2026.09.28" }, "shot"),
    "2026.09.28"
  );
  assert.strictEqual(
    scPages.effectivePhotoDate({ taken_date: "2026-10-01", ev_photo_id: 99 }, "receipt", { 99: "2026-10-03" }),
    "2026.10.03"
  );

  // 6. 사진대지 페이지/슬롯/스탬프 DOM 생성 (합성 데이터 + 최소 mock document)
  function makeFakeDoc() {
    function Node(tag) {
      this.tagName = tag.toUpperCase();
      this.className = "";
      this.textContent = "";
      this.style = {};
      this.children = [];
      this.colSpan = 1;
    }
    Node.prototype.appendChild = function (c) { this.children.push(c); return c; };
    Node.prototype.findAll = function (cls, out) {
      out = out || [];
      if (this.className && this.className.split(/\s+/).indexOf(cls) !== -1) out.push(this);
      for (let i = 0; i < this.children.length; i++) {
        if (typeof this.children[i].findAll === "function") this.children[i].findAll(cls, out);
      }
      return out;
    };
    return {
      createElement: (t) => new Node(t),
      createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt || "") })
    };
  }

  const fakeDoc = makeFakeDoc();
  const emptyPb = scPages.buildScPhotoPages({ photos: [] }, { name: "합성현장" }, { document: fakeDoc });
  assert.strictEqual(emptyPb.pages.length, 0);
  assert.strictEqual(emptyPb.imgSlots.length, 0);

  const synthPhotos = [1, 2, 3, 4, 5].map((n) => ({
    id: n,
    kind: "site",
    location: "위치" + n,
    taken_date: "2026.10.0" + n,
    content: "내용" + n,
    stamp: n % 2 === 1 ? 1 : 0,
    rotation: 0
  }));
  const pb5 = scPages.buildScPhotoPages({ photos: synthPhotos, site_date_mode: "user" }, { name: "합성현장" }, { document: fakeDoc });
  assert.strictEqual(pb5.pages.length, 3);
  assert.strictEqual(pb5.imgSlots.length, 5);
  assert.strictEqual(pb5.pages[2].findAll("sc-pb-slot").length, 2);
  assert.strictEqual(pb5.pages[2].findAll("sc-pb-img").length, 1);
  // 스탬프 ON 인 1, 3, 5번만 .sc-pb-stamp 생성
  const totalStamps = pb5.pages.reduce((acc, p) => acc + p.findAll("sc-pb-stamp").length, 0);
  assert.strictEqual(totalStamps, 3);

  // 7. 서명 adj 클램프/변환식 및 갑지 서명 슬롯 조건
  assert.deepStrictEqual(scPages.parseSigAdj({ dx: 999, dy: -200, scale: 5, rot: -300 }), {
    dx: 150, dy: -150, scale: 3, rot: -180
  });
  assert.ok(scPages.formatSigTransform({ dx: 10, dy: -5, scale: 1.2, rot: 15 }).includes("translate(calc(-50% + 10pt), calc(-50% + -5pt)) scale(1.2) rotate(15deg)"));

  const sigSite = { id: 1, name: "합성", sig_safety: "signatures/1/safety_abcd.png", sig_site: "" };
  const gapjiOn = scPages.buildScPagesWithSlots(
    { ym: "2026-10", show_signature: 1, gapji: { items: [], total: {} } },
    sigSite,
    { parts: ["gapji"], document: fakeDoc }
  );
  assert.strictEqual(gapjiOn.sigSlots.length, 1);
  assert.strictEqual(gapjiOn.sigSlots[0].role, "safety");

  const gapjiOff = scPages.buildScPagesWithSlots(
    { ym: "2026-10", show_signature: 0, gapji: { items: [], total: {} } },
    sigSite,
    { parts: ["gapji"], document: fakeDoc }
  );
  assert.strictEqual(gapjiOff.sigSlots.length, 0);

  // 8. 증빙 금액/날짜/그룹화/1up·2up 페이지 생성
  assert.strictEqual(scPages.formatEvidenceAmount(null), "");
  assert.strictEqual(scPages.formatEvidenceAmount(0), "₩0");
  assert.strictEqual(scPages.formatEvidenceAmount(150000), "₩150,000");
  assert.strictEqual(
    scPages.effectivePhotoDate({ kind: "evidence", item_id: 7, taken_date: "2026.10.01" }, "receipt", null, { 7: "2026-10-15" }),
    "2026.10.15"
  );

  const evMonth = {
    ym: "2026-10",
    evidence_per_page: 2,
    evidence_fit: "fit",
    evidence_date_mode: "user",
    evidence_boards: [
      { id: 10, name: "추가대지", per_page: 1, fit_mode: "cover", date_mode: "user" },
      { id: 11, name: "빈대지", per_page: 1, fit_mode: "fit", date_mode: "user" }
    ],
    photos: [
      { id: 1, kind: "evidence", board_id: null, taken_date: "2026.10.01", amount: 150000, content: "증빙1" },
      { id: 2, kind: "evidence", board_id: 999, taken_date: "2026.10.02", amount: null, content: "삭제보드증빙" },
      { id: 3, kind: "evidence", board_id: 10, taken_date: "2026.10.03", amount: 50000, content: "추가1" },
      { id: 4, kind: "evidence", board_id: 10, taken_date: "2026.10.04", amount: 60000, content: "추가2" },
      { id: 5, kind: "evidence", board_id: 10, taken_date: "2026.10.05", amount: 70000, content: "추가3" }
    ]
  };
  const groups = scPages.groupEvidenceBoards(evMonth);
  assert.strictEqual(groups.length, 2); // 빈대지 생략, 삭제된 보드 999는 기본대지 편입
  assert.strictEqual(groups[0].photos.length, 2);
  assert.strictEqual(groups[1].photos.length, 3);

  const evRes = scPages.buildScEvidencePages(evMonth, { name: "합성현장" }, { document: fakeDoc });
  assert.strictEqual(evRes.pages.length, 4); // 기본 1쪽(2장/쪽) + 추가 3쪽(1장/쪽)
  assert.strictEqual(evRes.imgSlots.length, 5);
  assert.strictEqual(evRes.pages[0].findAll("sc-pb-img-fit").length, 2);
  assert.strictEqual(evRes.pages[1].findAll("sc-ev-slot-one").length, 1);
  assert.strictEqual(evRes.pages[1].findAll("sc-pb-proj-sub")[0].textContent, "구분 : 추가대지");

  console.log("sc_pages.test.js: all tests passed");
}

runTests();
