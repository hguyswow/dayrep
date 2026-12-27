const assert = require("assert");
const {
  DEFAULT_EDU_TEMPLATE,
  createDefaultSettings,
  makeDefaultTbmWorkers,
  clampSignRows,
  countHiddenTbmWorkers,
  findNearestPreviousDate,
  weekStartKey,
  buildDayFromCarryover,
  fillMissingDaySections
} = require("../src/js/carryover.js");

function runTests() {
  // 1. 가장 가까운 이전 날짜 탐색
  const days = [
    { date: "2026-11-20", hasPdf: false, photoCount: 0 },
    { date: "2026-11-15", hasPdf: true, photoCount: 6 },
    { date: "2026-11-17", hasPdf: true, photoCount: 4 },
    { date: "2026-11-18", hasPdf: false, photoCount: 0 }
  ];
  assert.strictEqual(findNearestPreviousDate("2026-11-18", days), "2026-11-17");
  assert.strictEqual(findNearestPreviousDate("2026-11-16", ["2026-11-15", "2026-11-18"]), "2026-11-15");
  assert.strictEqual(findNearestPreviousDate("2026-11-15", days), null);
  assert.strictEqual(findNearestPreviousDate("invalid", days), null);

  // 2. 전일 데이터 이월 및 사진/점검체크 초기화 확인
  const settings = createDefaultSettings({
    siteName: "검암역세권 공사",
    safetyOfficerName: "강민호",
    defaultEduPlace: "현장"
  });
  const prevDay = {
    schemaVersion: 1,
    date: "2026-11-17",
    eduLog: {
      categories: [
        { name: "장비기사", count: 2 },
        { name: "기공", count: 5 },
        { name: "일반공", count: 3 },
        { name: "현장관리자", count: 8 }
      ],
      mode: "sum",
      absorbIdx: 2,
      performed: 18,
      femaleCount: 1,
      workType: "보도육교 앙카설치",
      contents: "1. 커스텀 교육내용",
      duration: "20분",
      materials: "-",
      place: "현장",
      instructorRole: "안전관리자",
      instructorName: "강민호",
      absentReason: "전날 병가 1명",
      extraEduCheck: "완료"
    },
    tbmPhotos: {
      place: "현장내",
      photos: ["01.jpg", "02.jpg"]
    },
    patrol: {
      weather: "비",
      weeklyFocus: "장비 협착 예방",
      checks: ["미흡", "양호"],
      zeroAccidentPrev: 1200,
      zeroAccidentToday: 8,
      notes: "전날 특이사항"
    },
    crane: {
      checks: ["불량"],
      actionNotes: "전날 조치사항"
    },
    tbmLog: {
      workSection: "A구간",
      riskRows: [{ no: 1 }],
      workers: [{ name: "홍길동" }],
      opinion: "의견 있음"
    }
  };

  const carried = buildDayFromCarryover("2026-11-18", prevDay, settings);
  assert.strictEqual(carried.date, "2026-11-18");
  assert.strictEqual(carried.carriedFrom, "2026-11-17");
  // 이월 항목 검증
  assert.strictEqual(carried.eduLog.workType, "보도육교 앙카설치");
  assert.strictEqual(carried.eduLog.contents, "1. 커스텀 교육내용");
  assert.strictEqual(carried.eduLog.performed, 18);
  assert.strictEqual(carried.eduLog.categories[0].count, 2);
  assert.strictEqual(carried.patrol.weeklyFocus, "장비 협착 예방");
  assert.strictEqual(carried.patrol.weeklyFocusPrev, "");
  assert.strictEqual(carried.patrol.zeroAccidentPrev, 1208);

  // 초기화 항목 검증
  assert.deepStrictEqual(carried.tbmPhotos.photos, []);
  assert.strictEqual(carried.patrol.checks.length, 20);
  assert.strictEqual(carried.patrol.checks[0].result, "good");
  assert.strictEqual(carried.patrol.zeroAccidentToday, 0);
  assert.strictEqual(carried.patrol.notes, "");
  assert.strictEqual(carried.crane.checks.length, 20);
  assert.strictEqual(carried.crane.checks[0].result, "good");
  assert.strictEqual(carried.tbmLog.workers.length, 30);
  assert.strictEqual(carried.tbmLog.workers[0].name, "");
  assert.strictEqual(carried.tbmLog.riskRows.length, 4);
  assert.strictEqual(carried.eduLog.absentReason, "");

  // 4. settings.workers 명단 기본값 및 유지
  assert.deepStrictEqual(settings.workers, []);
  const sWithWorkers = createDefaultSettings({
    workers: [{ role: "철근공", name: "김철수" }]
  });
  assert.strictEqual(sWithWorkers.workers.length, 1);
  assert.strictEqual(sWithWorkers.workers[0].name, "김철수");

  // 5. siteContext 이월 (작업일보 초기화, 장비메모 이월) 및 ai/construction 기본값
  assert.strictEqual(settings.ai.engine, "hermes");
  assert.strictEqual(settings.ai.hermesEndpoint, "http://127.0.0.1:7860/api/generate");
  assert.strictEqual(settings.ai.endpoints.lmstudio.baseUrl, "http://localhost:1234/v1");
  const prevWithCtx = {
    ...prevDay,
    siteContext: {
      dailyReportText: "어제 작업일보 내용(이월 안됨)",
      workEquipmentMemo: "25톤 크레인(이월됨)"
    }
  };
  const carriedCtx = buildDayFromCarryover("2026-11-18", {
    ...prevWithCtx,
    eduLog: { ...prevWithCtx.eduLog, absent: { total: 3, male: 3, female: 0, manual: true } }
  }, settings);
  assert.strictEqual(carriedCtx.siteContext.dailyReportText, "");
  assert.strictEqual(carriedCtx.siteContext.workEquipmentMemo, "25톤 크레인(이월됨)");
  assert.deepStrictEqual(carriedCtx.eduLog.absent, { total: 0, male: 0, female: 0, manual: false });

  // 3. 전일 데이터가 없을 때 settings 기본값 적용
  const fresh = buildDayFromCarryover("2026-11-10", null, settings);
  assert.strictEqual(fresh.carriedFrom, null);
  assert.strictEqual(fresh.eduLog.performed, 15);
  assert.strictEqual(fresh.eduLog.contents, DEFAULT_EDU_TEMPLATE);
  assert.strictEqual(fresh.eduLog.instructorName, "강민호");

  // 4. printDocs 정규화 (DR-21)
  assert.deepStrictEqual(settings.printDocs, {
    doc1: true,
    doc2: true,
    doc3: true,
    doc4: true,
    doc5: true
  });
  const partialPrint = createDefaultSettings({ printDocs: { doc4: false, doc2: "invalid" } });
  assert.deepStrictEqual(partialPrint.printDocs, {
    doc1: true,
    doc2: true,
    doc3: true,
    doc4: false,
    doc5: true
  });
  const allFalsePrint = createDefaultSettings({
    printDocs: { doc1: false, doc2: false, doc3: false, doc4: false, doc5: false }
  });
  assert.deepStrictEqual(allFalsePrint.printDocs, {
    doc1: true,
    doc2: true,
    doc3: true,
    doc4: true,
    doc5: true
  });

  // 5. patrolDefaultResult (DR-26)
  assert.strictEqual(settings.patrolDefaultResult, "good");
  const invalidPatrolDef = createDefaultSettings({ patrolDefaultResult: "unknown" });
  assert.strictEqual(invalidPatrolDef.patrolDefaultResult, "good");
  const blankPatrolSettings = createDefaultSettings({ patrolDefaultResult: "blank" });
  assert.strictEqual(blankPatrolSettings.patrolDefaultResult, "blank");
  const blankDay = buildDayFromCarryover("2026-11-19", prevDay, blankPatrolSettings);
  assert.strictEqual(blankDay.patrol.checks.length, 20);
  assert.ok(blankDay.patrol.checks.every((c) => c.result === ""));
  const goodDay = buildDayFromCarryover("2026-11-19", prevDay, settings);
  assert.strictEqual(goodDay.patrol.checks.filter((c) => c.result === "good").length, 18);

  // 6. riskLibraryAssist (DR-31)
  assert.strictEqual(settings.riskLibraryAssist, true);
  assert.strictEqual(createDefaultSettings({ riskLibraryAssist: false }).riskLibraryAssist, false);

  // 7. fillMissingDaySections (DR-45: 포커스 재로딩/부분 저장 파일 자동 복구)
  const templateDay = buildDayFromCarryover("2026-11-26", prevDay, settings);

  // 손상된 파일 형태: date, schemaVersion, tbmLog, tbmPhotos만 있고 나머지 없음
  const partialDay = {
    schemaVersion: 1,
    date: "2026-11-26",
    tbmLog: {
      workSection: "기존 작업구간 B",
      riskRows: [{ item: "기존 위험성평가" }],
      workers: [{ role: "반장", name: "김철수", note: "" }],
      opinion: "기존 의견"
    },
    tbmPhotos: {
      place: "기존 장소 C",
      photos: ["today_01.jpg"]
    }
  };

  const res = fillMissingDaySections(partialDay, templateDay);
  assert.strictEqual(res.day, partialDay); // 동일 객체 반환

  // (1) 빠진 섹션 채워짐 검증 (eduLog, patrol, crane, siteContext 등)
  assert.ok(partialDay.eduLog && typeof partialDay.eduLog === "object", "eduLog 채워짐");
  assert.ok(Array.isArray(partialDay.eduLog.categories), "eduLog.categories 채워짐");
  assert.ok(partialDay.patrol && typeof partialDay.patrol === "object", "patrol 채워짐");
  assert.ok(partialDay.crane && typeof partialDay.crane === "object", "crane 채워짐");
  assert.ok(partialDay.siteContext && typeof partialDay.siteContext === "object", "siteContext 채워짐");

  // (2) 있는 섹션 불변(내용 동일)
  assert.strictEqual(partialDay.tbmLog.workSection, "기존 작업구간 B");
  assert.strictEqual(partialDay.tbmLog.opinion, "기존 의견");
  assert.strictEqual(partialDay.tbmLog.workers[0].name, "김철수");
  assert.strictEqual(partialDay.tbmPhotos.place, "기존 장소 C");
  assert.deepStrictEqual(partialDay.tbmPhotos.photos, ["today_01.jpg"]);

  // (3) filled 목록 정확 (eduLog, patrol, crane, siteContext 포함, tbmLog/tbmPhotos 미포함)
  assert.ok(res.filled.includes("eduLog"));
  assert.ok(res.filled.includes("patrol"));
  assert.ok(res.filled.includes("crane"));
  assert.ok(res.filled.includes("siteContext"));
  assert.ok(!res.filled.includes("tbmLog"));
  assert.ok(!res.filled.includes("tbmPhotos"));
  assert.ok(!res.filled.includes("date"));
  assert.ok(!res.filled.includes("schemaVersion"));

  // (4) date / schemaVersion 미변경
  assert.strictEqual(partialDay.date, "2026-11-26");
  assert.strictEqual(partialDay.schemaVersion, 1);

  // 이미 온전한 객체에 적용 시 filled는 빈 배열
  const fullDayRes = fillMissingDaySections(partialDay, templateDay);
  assert.deepStrictEqual(fullDayRes.filled, []);

  // 깊은 복사 검증: 채워진 객체 수정이 template에 영향 주지 않음
  partialDay.eduLog.workType = "새 작업";
  assert.notStrictEqual(templateDay.eduLog.workType, "새 작업");

  // DR-54: weekStartKey (월~일 경계, 월·연 경계) 및 주 바뀜 시 weeklyFocus 비움 + weeklyFocusPrev 저장
  assert.strictEqual(weekStartKey("2026-12-07"), "2026-12-07"); // 월요일
  assert.strictEqual(weekStartKey("2026-12-13"), "2026-12-07"); // 일요일
  assert.strictEqual(weekStartKey("2026-12-01"), "2026-11-30"); // 월 경계
  assert.strictEqual(weekStartKey("2026-01-01"), "2025-12-29"); // 연 경계
  assert.strictEqual(weekStartKey("invalid"), "");

  const nextWeekCarried = buildDayFromCarryover("2026-12-14", {
    date: "2026-12-13",
    patrol: { weeklyFocus: "지난주 중점사항" }
  }, settings);
  assert.strictEqual(nextWeekCarried.patrol.weeklyFocus, "");
  assert.strictEqual(nextWeekCarried.patrol.weeklyFocusPrev, "지난주 중점사항");

  // DR-55: clampSignRows, countHiddenTbmWorkers, 이월(bottomMode/signRows만, safetyEdu/opinion 제외, 전일 없으면 미생성)
  assert.strictEqual(clampSignRows(undefined), 15);
  assert.strictEqual(clampSignRows(5), 10);
  assert.strictEqual(clampSignRows(20), 15);
  assert.strictEqual(clampSignRows(12), 12);

  const workers30 = makeDefaultTbmWorkers();
  workers30[0] = { role: "반장", name: "김일", note: "" };
  workers30[13] = { role: "비계", name: "박십사", note: "" }; // 14번(좌 12행 초과 -> 숨김)
  workers30[28] = { role: "용접", name: "최이구", note: "" }; // 29번(우 12행 초과 -> 숨김)
  assert.strictEqual(countHiddenTbmWorkers(workers30, 15), 0);
  assert.strictEqual(countHiddenTbmWorkers(workers30, 12), 2);

  const noPrevTbm = buildDayFromCarryover("2026-12-10", null, settings);
  assert.strictEqual(noPrevTbm.tbmLog.bottomMode, undefined);
  assert.strictEqual(noPrevTbm.tbmLog.signRows, undefined);

  const withPrevTbm = buildDayFromCarryover("2026-12-10", {
    date: "2026-12-09",
    tbmLog: {
      bottomMode: "safetyEdu",
      signRows: 12,
      opinion: "전날 의견",
      safetyEdu: {
        understanding: "전날 내용",
        hazards: { fall: true },
        labels: { title: "■ 현장 맞춤 교육", row1: "공법 안내" }
      }
    }
  }, settings);
  assert.strictEqual(withPrevTbm.tbmLog.bottomMode, "safetyEdu");
  assert.strictEqual(withPrevTbm.tbmLog.signRows, 12);
  assert.strictEqual(withPrevTbm.tbmLog.opinion, "");
  assert.strictEqual(withPrevTbm.tbmLog.safetyEdu.understanding, undefined);
  assert.strictEqual(withPrevTbm.tbmLog.safetyEdu.hazards, undefined);
  assert.deepStrictEqual(withPrevTbm.tbmLog.safetyEdu.labels, { title: "■ 현장 맞춤 교육", row1: "공법 안내" });

  assert.deepStrictEqual(withPrevTbm.tbmLog.safetyEdu.labels, { title: "■ 현장 맞춤 교육", row1: "공법 안내" });

  // DR-93: createDefaultSettings featureEngines 정규화 + resolveAiEngine 회귀/오버라이드 검증
  const { resolveAiEngine } = require("../src/js/carryover.js");
  const legacyCfg = createDefaultSettings({
    ai: {
      engine: "ollama",
      endpoints: { ollama: { baseUrl: "http://localhost:11434", model: "llama3.1" } }
    }
  });
  assert.deepStrictEqual(legacyCfg.ai.featureEngines, {});
  const resLegacy = resolveAiEngine(legacyCfg, "risk");
  assert.strictEqual(resLegacy.engine, "ollama");
  assert.strictEqual(resLegacy.model, "llama3.1");
  assert.strictEqual(resLegacy.isOverride, false);

  const multiCfg = createDefaultSettings({
    ai: {
      engine: "hermes",
      endpoints: {
        gemini: { baseUrl: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-2.0-flash" }
      },
      featureEngines: {
        edu: "gemini",
        risk: "",
        batch: "unknown_engine",
        periodic_ai: "openrouter",
        unknown_feature: "gemini"
      }
    }
  });
  assert.deepStrictEqual(multiCfg.ai.featureEngines, { edu: "gemini", periodic_ai: "openrouter" });
  assert.strictEqual(resolveAiEngine(multiCfg, "edu").engine, "gemini");
  assert.strictEqual(resolveAiEngine(multiCfg, "edu").model, "gemini-2.0-flash");
  assert.strictEqual(resolveAiEngine(multiCfg, "edu").isOverride, true);
  assert.strictEqual(resolveAiEngine(multiCfg, "risk").engine, "hermes");
  assert.strictEqual(resolveAiEngine(multiCfg, "batch").engine, "hermes");
  assert.strictEqual(resolveAiEngine(multiCfg, "periodic_ai").engine, "openrouter");
  assert.strictEqual(resolveAiEngine({}, "edu").engine, "hermes");

  console.log("carryover.test.js: all tests passed");
}

runTests();
