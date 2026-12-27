const assert = require("assert");
const Core = require("../src/js/assistant_core.js");

function makeDay() {
  return {
    date: "2026-12-14",
    eduLog: { contents: "기존 교육내용", duration: "20분", femaleCount: 0, contentsBackup: "x" },
    tbmLog: { workSection: "1공구", riskRows: [{ item: "a", hazard: "b", type: "c", level: "중", measure: "d" }] },
    patrol: { weather: "맑음", checks: [{ ok: true }] },
    tbmPhotos: { photos: [{ base64: "data:image/png;base64,AAAA" }] }
  };
}

// set: 정상 / 새 키 / 배열 인덱스
{
  const day = makeDay();
  const r = Core.normalizeActions([
    { op: "set", path: "eduLog.contents", value: "새 내용" },
    { op: "set", path: "tbmLog.riskRows.0.measure", value: "새 대책" },
    { op: "set", path: "patrol.notes", value: "메모" }
  ], day);
  assert.strictEqual(r.actions.length, 3, JSON.stringify(r));
  const a = Core.applySetAction(day, r.actions[0]);
  assert.ok(a.ok);
  assert.strictEqual(day.eduLog.contents, "새 내용");
  Core.revertSetAction(day, r.actions[0], a.before);
  assert.strictEqual(day.eduLog.contents, "기존 교육내용");
  const b = Core.applySetAction(day, r.actions[2]);
  assert.strictEqual(day.patrol.notes, "메모");
  Core.revertSetAction(day, r.actions[2], b.before);
  assert.ok(!("notes" in day.patrol), "새 키는 되돌리면 제거");
}

// set: 거부 (차단 키, 없는 경로, 타입 불일치, 프로토타입)
{
  const day = makeDay();
  const r = Core.normalizeActions([
    { op: "set", path: "tbmPhotos.photos.0.base64", value: "x" },
    { op: "set", path: "eduLog.contentsBackup", value: "x" },
    { op: "set", path: "nope.deep.key", value: "x" },
    { op: "set", path: "eduLog.femaleCount", value: "많음" },
    { op: "set", path: "__proto__.polluted", value: "x" },
    { op: "set", path: "eduLog.constructor.x", value: "x" },
    { op: "set", path: "tbmLog.riskRows.5.item", value: "x" },
    { op: "bogus" }
  ], day);
  assert.strictEqual(r.actions.length, 0, JSON.stringify(r.actions));
  assert.ok(r.warnings.length >= 6);
  assert.strictEqual({}.polluted, undefined);
}

// navigate / export / isNavigateOnly / hasDataChange
{
  const r = Core.normalizeActions([
    { op: "navigate", tab: "sc-cost" },
    { op: "navigate", date: "2026-12-01" },
    { op: "navigate", tab: "settings" },
    { op: "navigate", date: "12/01" },
    { op: "export", kind: "pdf" },
    { op: "export", kind: "rm -rf" }
  ], makeDay());
  assert.strictEqual(r.actions.length, 3);
  assert.ok(Core.isNavigateOnly(r.actions.slice(0, 2)));
  assert.ok(!Core.isNavigateOnly(r.actions));
  assert.ok(!Core.hasDataChange(r.actions));
  assert.ok(Core.hasDataChange([{ op: "set", path: "a", value: 1 }]));
}

// 산업안전관리비 op
{
  const r = Core.normalizeActions([
    { op: "sc_item_add", category: 2, used_date: "2026-12-10", description: "안전화", qty: "3", unit_price: "10,000", amount: 30000 },
    { op: "sc_item_add", category: 12, description: "x", qty: 1, unit_price: 1, amount: 1 },
    { op: "sc_item_update", id: 7, amount: 50000 },
    { op: "sc_item_update", id: 0, amount: 1 },
    { op: "sc_item_delete", id: 9 },
    { op: "sc_item_delete" }
  ], makeDay());
  assert.strictEqual(r.actions.length, 3, JSON.stringify(r));
  assert.strictEqual(r.actions[0].unit_price, 10000);
  assert.strictEqual(r.actions[1].id, 7);
}

// parseAssistantResponse: actions 포함 + 레거시 호환
{
  const day = makeDay();
  const raw = '{"reply":"수정합니다","actions":[{"op":"set","path":"eduLog.duration","value":"30분"}]}';
  const p = Core.parseAssistantResponse(raw, "doc1", day);
  assert.strictEqual(p.reply, "수정합니다");
  assert.strictEqual(p.actions.length, 1);
  const legacy = Core.parseAssistantResponse('{"reply":"ok","edit":{"target":"edu_contents","value":"v"}}', "doc1", day);
  assert.ok(legacy.edit);
  assert.deepStrictEqual(legacy.actions, []);
  const broken = Core.parseAssistantResponse("그냥 텍스트", "doc1", day);
  assert.deepStrictEqual(broken.actions, []);
}

// 프롬프트: 전체 데이터 포함·이미지 제외·sc 컨텍스트
{
  const p = Core.buildAssistantPrompt({ question: "q", tab: "doc1", day: makeDay(), extraContext: "현장 A / 2026-12\n#7 안전화" });
  assert.ok(p.includes("patrol"));
  assert.ok(!p.includes("base64"));
  assert.ok(!p.includes("tbmPhotos"));
  assert.ok(!p.includes("contentsBackup"));
  assert.ok(p.includes("#7 안전화"));
  assert.ok(p.includes("sc_item_add"));
}

// describeAction
{
  const day = makeDay();
  const d = Core.describeAction({ op: "set", path: "eduLog.contents", value: "n" }, day);
  assert.strictEqual(d.before, "기존 교육내용");
  const d2 = Core.describeAction({ op: "sc_item_delete", id: 7 }, day, [{ id: 7, category: 2, amount: 100 }]);
  assert.ok(d2.before.includes("100"));
}

console.log("assistant_actions.test.js: all tests passed");
