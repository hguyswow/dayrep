const assert = require("assert");
const Core = require("../src/js/assistant_core.js");

console.log("Running tests/assistant.test.js...");

// Test 1: 프롬프트에 서류 전체 데이터 포함(사용자 결정 2026-12-14: 개인정보 전송 허용), 도장·서명·사진 이미지는 제외
{
  const day = {
    workers: [
      { name: "홍길동", job: "철근공" },
      { name: "김철수", job: "형틀목공" }
    ],
    stamps: {
      slot1: "base64-stamp-data-12345",
      slot2: "base64-stamp-data-67890"
    },
    eduLog: {
      contents: "1. 작업 전 안전보호구 착용 철저\n2. 이동식 사다리 아웃트리거 설치",
      attendees: ["홍길동", "김철수"]
    },
    tbmLog: {
      workSection: "지하 1층 기계실 타설구간",
      riskRows: [
        { item: "이동식 사다리", hazard: "작업 중 전도", type: "떨어짐", level: "상", measure: "2인 1조 작업 및 아웃트리거 설치" },
        { item: "고소작업대", hazard: "상부 구조물 협착", type: "끼임", level: "중", measure: "과상승 방지장치 작동 확인" },
        { item: "핸드그라인더", hazard: "덮개 미부착", type: "베임", level: "하", measure: "안전덮개 및 방진마스크 착용" }
      ],
      signatures: ["홍길동 서명", "김철수 서명"]
    }
  };

  // doc1 프롬프트 검증
  const promptDoc1 = Core.buildAssistantPrompt({
    question: "교육내용을 더 보강해줘",
    tab: "doc1",
    date: "2026-11-20",
    day: day,
    guideText: "일일서류 시작 가이드 요약"
  });

  assert.ok(promptDoc1.includes("doc1"), "doc1 탭 정보 포함");
  assert.ok(promptDoc1.includes("2026-11-20"), "작성 일자 포함");
  assert.ok(promptDoc1.includes("이동식 사다리 아웃트리거"), "교육내용 본문 포함");
  assert.ok(promptDoc1.includes("홍길동"), "근로자 정보도 전체 데이터에 포함(사용자 허용)");
  assert.ok(promptDoc1.includes("attendees"), "참석자 키 포함");
  assert.ok(!promptDoc1.includes("base64-stamp"), "도장 이미지 데이터 제외");
  assert.ok(!promptDoc1.includes("stamps"), "도장 키 제외");
  assert.ok(!promptDoc1.includes("signatures"), "서명 키 제외");

  // doc5 프롬프트 검증
  const promptDoc5 = Core.buildAssistantPrompt({
    question: "위험성평가 행들을 점검해줘",
    tab: "doc5",
    date: "2026-11-20",
    day: day
  });

  assert.ok(promptDoc5.includes("doc5"), "doc5 탭 정보 포함");
  assert.ok(promptDoc5.includes("지하 1층 기계실 타설구간"), "작업구간 포함");
  assert.ok(promptDoc5.includes("이동식 사다리"), "위험성평가 장비 포함");
  assert.ok(promptDoc5.includes("과상승 방지장치"), "감소대책 포함");
  assert.ok(!promptDoc5.includes("base64-stamp"), "도장 데이터 제외");

  // 비서류 탭(settings) 프롬프트 검증
  const promptSettings = Core.buildAssistantPrompt({
    question: "설정 저장 어떻게 하나요?",
    tab: "settings",
    day: day
  });
  assert.ok(promptSettings.includes("settings"), "비서류 탭 정보 포함");
  assert.ok(!promptSettings.includes("base64-stamp"), "도장 데이터 제외");

  console.log("  ✓ Test 1: 프롬프트 전체 데이터 포함 및 이미지/서명 제외 통과");
}

// Test 2: 대화 이력 6턴·4000자 상한 검증
{
  const historyLong = [];
  for (let i = 1; i <= 10; i++) {
    historyLong.push({
      role: i % 2 === 1 ? "user" : "assistant",
      text: `턴 ${i}: 내용 ${"A".repeat(100)}`
    });
  }

  const trimmed = Core.trimHistory(historyLong);
  assert.strictEqual(trimmed.length, 6, "최대 6턴으로 제한");
  assert.strictEqual(trimmed[0].text.startsWith("턴 5:"), true, "오래된 턴 버리고 5~10턴 유지");

  // 글자 수 4000자 초과 시 추가 단축
  const hugeHistory = [
    { role: "user", text: "X".repeat(2500) },
    { role: "assistant", text: "Y".repeat(2500) }
  ];
  const trimmedHuge = Core.trimHistory(hugeHistory);
  assert.strictEqual(trimmedHuge.length, 1, "4000자 초과 시 가장 최근 턴만 유지");
  assert.strictEqual(trimmedHuge[0].text[0], "Y");

  console.log("  ✓ Test 2: 대화 이력 6턴/4000자 상한 통과");
}

// Test 3: 정상 JSON / 코드펜스 / 깨진 JSON 폴백 검증
{
  // 1. 정상 JSON
  const normalJson = JSON.stringify({
    reply: "교육내용을 보강했습니다.",
    edit: {
      target: "edu_contents",
      value: "1. 안전모 착용\n2. 2인 1조 작업"
    }
  });
  const res1 = Core.parseAssistantResponse(normalJson, "doc1");
  assert.strictEqual(res1.reply, "교육내용을 보강했습니다.");
  assert.ok(res1.edit !== null);
  assert.strictEqual(res1.edit.target, "edu_contents");
  assert.strictEqual(res1.edit.value, "1. 안전모 착용\n2. 2인 1조 작업");

  // 2. 마크다운 코드펜스 감싸임
  const fenced = "```json\n" + normalJson + "\n```";
  const res2 = Core.parseAssistantResponse(fenced, "doc1");
  assert.strictEqual(res2.reply, "교육내용을 보강했습니다.");
  assert.ok(res2.edit !== null);

  // 3. 앞뒤에 설명 문구가 섞인 JSON
  const mixed = "답변 드립니다:\n" + normalJson + "\n도움이 되었길 바랍니다.";
  const res3 = Core.parseAssistantResponse(mixed, "doc1");
  assert.strictEqual(res3.reply, "교육내용을 보강했습니다.");
  assert.ok(res3.edit !== null);

  // 4. 깨진 JSON -> 원문 전체 reply 폴백, edit = null
  const broken = "이것은 JSON이 아닌 일반 답변입니다. { reply: 깨짐";
  const res4 = Core.parseAssistantResponse(broken, "doc1");
  assert.strictEqual(res4.reply, broken);
  assert.strictEqual(res4.edit, null);
  assert.ok(res4.warnings.length > 0);

  console.log("  ✓ Test 3: 정상/코드펜스/깨진 JSON 폴백 통과");
}

// Test 4: 탭-target 불일치 거절 검증
{
  // doc1 탭인데 work_section 또는 risk_rows 수정 제안 -> edit 버림
  const invalidTargetJson = JSON.stringify({
    reply: "작업구간을 수정합니다.",
    edit: {
      target: "work_section",
      value: "지하 2층"
    }
  });
  const res1 = Core.parseAssistantResponse(invalidTargetJson, "doc1");
  assert.strictEqual(res1.reply, "작업구간을 수정합니다.");
  assert.strictEqual(res1.edit, null, "doc1에서 work_section 수정 제안 거절");
  assert.ok(res1.warnings.some(w => w.includes("지원되지 않거나 알 수 없는 edit target")));

  // settings 탭에서 edu_contents 수정 제안 -> edit 버림
  const res2 = Core.parseAssistantResponse(JSON.stringify({
    reply: "내용 수정",
    edit: { target: "edu_contents", value: "테스트" }
  }), "settings");
  assert.strictEqual(res2.edit, null, "settings 탭에서 수정 제안 거절");

  console.log("  ✓ Test 4: 탭-target 불일치 거절 통과");
}

// Test 5: risk_rows 정규화 (레벨·3~8행·빈 행) 검증
{
  const inputRows = [
    { item: "사다리", hazard: "떨어짐", type: "추락", level: "상", measure: "고정" },
    { item: "", hazard: "", type: "", level: "중", measure: "" }, // 빈 행 -> 제거되어야 함
    { item: "크레인", hazard: "와이어 끊어짐", type: "낙하", level: "최상급위험", measure: "점검" }, // 레벨 "중" 정규화
    { item: "그라인더", hazard: "불꽃 튐", type: "화재", level: "하", measure: "소화기 비치" }
  ];

  const payload = JSON.stringify({
    reply: "위험성평가 3행 정리",
    edit: {
      target: "risk_rows",
      value: inputRows
    }
  });

  const res = Core.parseAssistantResponse(payload, "doc5");
  assert.ok(res.edit !== null);
  assert.strictEqual(res.edit.target, "risk_rows");
  assert.strictEqual(res.edit.value.length, 3, "빈 행 제거 후 3행 유지");
  assert.strictEqual(res.edit.value[0].level, "상");
  assert.strictEqual(res.edit.value[1].level, "중", "알 수 없는 레벨은 '중'으로 정규화");
  assert.strictEqual(res.edit.value[2].level, "하");

  // 3행 미만인 경우 거절 검증
  const tooFew = JSON.stringify({
    reply: "2행만 제공",
    edit: {
      target: "risk_rows",
      value: [
        { item: "사다리", hazard: "낙하", level: "상", measure: "안전대" },
        { item: "비계", hazard: "붕괴", level: "상", measure: "보강" }
      ]
    }
  });
  const resTooFew = Core.parseAssistantResponse(tooFew, "doc5");
  assert.strictEqual(resTooFew.edit, null, "3행 미만 시 수정 취소");
  assert.ok(resTooFew.warnings.some(w => w.includes("3행 미만")));

  // 8행 초과 시 8행으로 자름 검증
  const nineRows = [];
  for (let i = 1; i <= 9; i++) {
    nineRows.push({ item: `도구${i}`, hazard: `위험${i}`, level: "중", measure: `대책${i}` });
  }
  const tooMany = JSON.stringify({
    reply: "9행 제공",
    edit: { target: "risk_rows", value: nineRows }
  });
  const resTooMany = Core.parseAssistantResponse(tooMany, "doc5");
  assert.strictEqual(resTooMany.edit.value.length, 8, "8행으로 제한");
  assert.ok(resTooMany.warnings.some(w => w.includes("8행을 초과")));

  console.log("  ✓ Test 5: risk_rows 정규화/필터링/범위 검증 통과");
}

// Test 6: 3000자 초과 자름 및 비교 스냅샷 검증
{
  const longText = "A".repeat(3500);
  const payload = JSON.stringify({
    reply: "긴 교육내용",
    edit: {
      target: "edu_contents",
      value: longText
    }
  });
  const res = Core.parseAssistantResponse(payload, "doc1");
  assert.strictEqual(res.edit.value.length, 3000, "3000자로 잘림");
  assert.ok(res.warnings.some(w => w.includes("3000자를 초과")));

  // snapshotForCompare 및 formatEditValue 검증
  const day = {
    eduLog: { contents: "기존 교육 내용" },
    tbmLog: {
      workSection: "기존 작업 구간",
      riskRows: [
        { item: "사다리", hazard: "추락", level: "상", measure: "고정" }
      ]
    }
  };

  const snapEdu = Core.snapshotForCompare("edu_contents", day);
  assert.strictEqual(snapEdu, "기존 교육 내용");

  const snapWs = Core.snapshotForCompare("work_section", day);
  assert.strictEqual(snapWs, "기존 작업 구간");

  const snapRisk = Core.snapshotForCompare("risk_rows", day);
  assert.ok(snapRisk.includes("사다리") && snapRisk.includes("추락"));

  const fmtRisk = Core.formatEditValue("risk_rows", [
    { item: "크레인", hazard: "낙하", level: "상", measure: "점검" }
  ]);
  assert.ok(fmtRisk.includes("크레인") && fmtRisk.includes("낙하"));

  console.log("  ✓ Test 6: 3000자 제한 및 스냅샷/포맷팅 통과");
}

console.log("assistant.test.js: all tests passed");
