const assert = require("assert");
const fs = require("fs");
const path = require("path");
const scAi = require("../src/js/sc_ai.js");

// 1. 파일 확장자/크기 검증
assert.strictEqual(scAi.validateAiImageFile({ name: "a.jpg", size: 1000 }).ok, true);
assert.strictEqual(scAi.validateAiImageFile({ name: "b.PNG", size: 1000 }).ok, true);
assert.strictEqual(scAi.validateAiImageFile({ name: "c.pdf", size: 1000 }).ok, true);
assert.strictEqual(scAi.validateAiImageFile({ name: "big.pdf", size: 51 * 1024 * 1024 }).ok, false);
assert.strictEqual(scAi.validateAiImageFile({ name: "d.xlsx", size: 1000 }).ok, false);
assert.strictEqual(scAi.validateAiImageFile({ name: "big.jpg", size: 21 * 1024 * 1024 }).ok, false);

// 2. 비전 엔진 상태 점검
const noVision = scAi.checkVisionEngineStatus({ ai: { engine: "hermes", endpoints: {} } }, {});
assert.strictEqual(noVision.ready, false);
assert.ok(noVision.reason.includes("지원하지 않습니다"));

const noKey = scAi.checkVisionEngineStatus({ ai: { engine: "gemini", endpoints: {} } }, {});
assert.strictEqual(noKey.ready, false);
assert.ok(noKey.reason.includes("API 키"));

const readyGem = scAi.checkVisionEngineStatus(
  { ai: { engine: "gemini", endpoints: { gemini: { model: "gemini-2.0-flash" } } } },
  { gemini: "AIza...1234" }
);
assert.strictEqual(readyGem.ready, true);
assert.strictEqual(readyGem.model, "gemini-2.0-flash");

// DR-93: 기본 엔진이 hermes 여도 periodic_ai 가 gemini 이면 사용 가능, 키 없으면 사유 안내
const multiReady = scAi.checkVisionEngineStatus(
  {
    ai: {
      engine: "hermes",
      featureEngines: { periodic_ai: "gemini" },
      endpoints: { gemini: { model: "gemini-2.0-flash" } }
    }
  },
  { gemini: "AIza...9999" }
);
assert.strictEqual(multiReady.ready, true);
assert.strictEqual(multiReady.engine, "gemini");

const multiNoKey = scAi.checkVisionEngineStatus(
  {
    ai: {
      engine: "hermes",
      featureEngines: { periodic_ai: "gemini" }
    }
  },
  {}
);
assert.strictEqual(multiNoKey.ready, false);
assert.ok(multiNoKey.reason.includes("API 키"));

// 3. 증빙 기본 내용 포맷 및 payload 구성
assert.strictEqual(scAi.formatDefaultEvidenceContent([]), "");
assert.strictEqual(scAi.formatDefaultEvidenceContent([{ description: "안전화" }]), "안전화 구입");
assert.strictEqual(
  scAi.formatDefaultEvidenceContent([{ description: "안전화" }, { description: "안전모" }]),
  "안전화 외 1건 구입"
);

const built = scAi.buildApplyPayloadFromCards([
  {
    checked: true,
    applied: false,
    kind: "receipt",
    file_name: "r1.png",
    data: "AAAA",
    sha256: "abc",
    force: false,
    total_with_vat: 132000,
    attach_evidence: true,
    receipt_date: "2026-10-02",
    lines: [
      { checked: true, category: 3, used_date: "2026-10-02", description: "안전화", qty: 1, unit_price: 120000, amount: 120000 },
      { checked: false, category: 2, used_date: "2026-10-02", description: "제외항목", qty: 1, unit_price: 10000, amount: 10000 }
    ]
  },
  {
    checked: false,
    applied: false,
    kind: "site_photo",
    file_name: "s1.png",
    data: "BBBB"
  }
]);
assert.strictEqual(built.errors.length, 0);
assert.strictEqual(built.candidates.length, 1);
assert.strictEqual(built.candidates[0].lines.length, 1);
assert.strictEqual(built.candidates[0].evidence.amount, 132000);
assert.strictEqual(built.candidates[0].evidence.content, "안전화 구입");

// 4. 음수 금액 차단
const badBuilt = scAi.buildApplyPayloadFromCards([
  {
    checked: true,
    kind: "receipt",
    total_with_vat: -100,
    lines: [{ checked: true, category: 2, qty: 1, unit_price: 100, amount: -50 }]
  }
]);
assert.ok(badBuilt.errors.length >= 1);

// 5. DR-95 extractEvidenceSuggestion & analyzeStoredEvidence 단위 검증
const sug1 = scAi.extractEvidenceSuggestion({
  result: {
    vendor: "합성안전",
    date: "2026-10-05",
    total_with_vat: 132000,
    lines: [{ description: "안전화" }]
  },
  warnings: []
});
assert.strictEqual(sug1.taken_date, "2026.10.05");
assert.strictEqual(sug1.amount, 132000);
assert.strictEqual(sug1.amountValid, true);
assert.strictEqual(sug1.content, "안전화 구입");

const sugBadAmt = scAi.extractEvidenceSuggestion({
  result: { date: "2026-10-05", total_with_vat: "invalid", lines: [] }
});
assert.strictEqual(sugBadAmt.amountValid, false);
assert.strictEqual(sugBadAmt.amount, null);

(async () => {
  const noEng = await scAi.analyzeStoredEvidence(1, {
    monthId: 10,
    scApi: async () => ({ data: "AA==" }),
    invokeFn: async (cmd) => (cmd === "load_settings" ? { ai: { engine: "hermes" } } : {})
  });
  assert.strictEqual(noEng.ok, false);
  assert.ok(noEng.error.includes("지원하지 않습니다"));

  let analyzedArgs = null;
  const okEv = await scAi.analyzeStoredEvidence(77, {
    monthId: 10,
    scApi: async () => ({ mime: "image/jpeg", data: "QUJD" }),
    invokeFn: async (cmd, args) => {
      if (cmd === "load_settings") return { ai: { engine: "gemini" } };
      if (cmd === "load_secrets_masked") return { gemini: "AIza***" };
      if (cmd === "periodic_ai_analyze") {
        analyzedArgs = args;
        return {
          ok: true,
          result: { date: "2026-10-07", total_with_vat: 55000, lines: [{ description: "안전모" }] },
          warnings: []
        };
      }
      return {};
    }
  });
  assert.strictEqual(okEv.ok, true);
  assert.strictEqual(analyzedArgs.fileName, "evidence.jpg");
  assert.strictEqual(okEv.suggestion.amount, 55000);
  assert.strictEqual(okEv.suggestion.taken_date, "2026.10.07");

  // DR-96: 502 JSON 문자열 오류 → 한국어 detail 만 반환 확인
  const scApiMock = async () => ({ mime: "image/jpeg", data: "QUJD" });
  scApiMock.parseTauriError = (e) => {
    const p = JSON.parse(String(e));
    return { status: p.status, detail: p.detail };
  };
  const err502 = await scAi.analyzeStoredEvidence(77, {
    monthId: 10,
    scApi: scApiMock,
    invokeFn: async (cmd) => {
      if (cmd === "load_settings") return { ai: { engine: "gemini" } };
      if (cmd === "load_secrets_masked") return { gemini: "AIza***" };
      if (cmd === "periodic_ai_analyze") {
        throw '{"detail":"Gemini HTTP 404: 모델을 찾을 수 없습니다.","status":502}';
      }
      return {};
    }
  });
  assert.strictEqual(err502.ok, false);
  assert.strictEqual(err502.error, "Gemini HTTP 404: 모델을 찾을 수 없습니다.");
  assert.strictEqual(err502.error.includes("status"), false);

  // DR-99: extractEvidenceSuggestion lines 정규화 (카테고리 클램프·금액 숫자화)
  const sugLines = scAi.extractEvidenceSuggestion({
    result: {
      date: "2026-10-15",
      total_with_vat: "154,000",
      lines: [
        { description: "안전모", qty: "2", unit_price: "50,000", supply_amount: "100,000", category: 3 },
        { description: "범위외분류", qty: 1, unit_price: 40000, supply_amount: 40000, category: 99 }
      ]
    }
  });
  assert.strictEqual(sugLines.lines.length, 2);
  assert.strictEqual(sugLines.lines[0].category, 3);
  assert.strictEqual(sugLines.lines[0].amount, 100000);
  assert.strictEqual(sugLines.lines[1].category, 2);

  // DR-99: buildEvidenceApplyPlan (이미 연결된 증빙은 item_id 덮어쓰기 금지)
  const planNew = scAi.buildEvidenceApplyPlan({
    photo: { id: 10, item_id: null },
    fallbackDate: "2026-10-15",
    fieldChecks: {
      taken_date: { checked: true, value: "2026.10.15" },
      amount: { checked: true, value: 154000 },
      content: { checked: false, value: "" }
    },
    lineItems: [
      { checked: true, category: 3, description: "안전모", qty: 2, unit_price: 50000, amount: 100000 },
      { checked: true, category: 5, description: "교육교재", qty: 1, unit_price: 40000, amount: 40000 }
    ]
  });
  assert.strictEqual(planNew.errors.length, 0);
  assert.strictEqual(planNew.itemPayloads.length, 2);
  assert.strictEqual(planNew.shouldLinkItem, true);

  const planAlready = scAi.buildEvidenceApplyPlan({
    photo: { id: 10, item_id: 55 },
    fallbackDate: "2026-10-15",
    fieldChecks: {},
    lineItems: [{ checked: true, category: 3, description: "추가", qty: 1, unit_price: 1000, amount: 1000 }]
  });
  assert.strictEqual(planAlready.alreadyLinked, true);
  assert.strictEqual(planAlready.shouldLinkItem, false);

  // DR-99: executeEvidenceApplyPlan 호출 순서 (PUT photo -> POST items x2 -> PUT photo item_id=첫 항목) & 실패 시 DELETE 롤백
  const calls = [];
  let nextId = 301;
  const execOk = await scAi.executeEvidenceApplyPlan({
    monthId: 10,
    photoId: 77,
    plan: planNew,
    scApi: async (method, url, body) => {
      calls.push({ method, url, body });
      if (method === "POST" && url.endsWith("/items")) return { id: nextId++ };
      return { ok: true };
    }
  });
  assert.deepStrictEqual(execOk.createdItemIds, [301, 302]);
  assert.strictEqual(execOk.linkedItemId, 301);
  assert.strictEqual(calls[0].method, "PUT");
  assert.strictEqual(calls[1].method, "POST");
  assert.strictEqual(calls[1].body.source_photo_id, 77);
  assert.strictEqual(calls[2].method, "POST");
  assert.strictEqual(calls[2].body.source_photo_id, 77);
  assert.strictEqual(calls[3].method, "PUT");
  assert.deepStrictEqual(calls[3].body, { item_id: 301 });

  const rollbackCalls = [];
  await assert.rejects(async () => {
    await scAi.executeEvidenceApplyPlan({
      monthId: 10,
      photoId: 77,
      plan: planNew,
      scApi: async (method, url) => {
        rollbackCalls.push({ method, url });
        if (method === "POST" && url.endsWith("/items")) {
          if (rollbackCalls.filter((c) => c.method === "POST").length === 2) {
            throw new Error("2번째 항목 실패");
          }
          return { id: 401 };
        }
        return { ok: true };
      }
    });
  });
  assert.ok(rollbackCalls.some((c) => c.method === "DELETE" && c.url.endsWith("/items/401")));

  // 6. PDF 페이지 안전 파일명 생성 검증
  assert.strictEqual(scAi.buildPdfPageSafeFileName("영수증(4월).pdf", 2), "영수증_4월_p2.png");
  assert.strictEqual(scAi.buildPdfPageSafeFileName("receipt.PDF", 1), "receipt_p1.png");

  // 7. innerHTML 사용 0건 정적 검증
  const src = fs.readFileSync(path.join(__dirname, "../src/js/sc_ai.js"), "utf8");
  assert.strictEqual(src.includes("innerHTML"), false, "sc_ai.js must not use innerHTML");
  const evSrc = fs.readFileSync(path.join(__dirname, "../src/js/sc_evidence.js"), "utf8");
  assert.strictEqual(evSrc.includes("innerHTML"), false, "sc_evidence.js must not use innerHTML");

  console.log("sc_ai.test.js: all tests passed");
})();
