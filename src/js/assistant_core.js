(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.DayrepAssistantCore = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var MAX_GUIDE_LENGTH = 3000;
  var MAX_HISTORY_TURNS = 6;
  var MAX_HISTORY_CHARS = 4000;
  var MAX_VALUE_CHARS = 3000;
  var VALID_LEVELS = ["상", "중", "하"];

  function normalizeRiskLevel(lvl) {
    var s = String(lvl || "").trim();
    if (VALID_LEVELS.indexOf(s) !== -1) return s;
    return "중";
  }

  function extractWhitelistSnapshot(tab, day) {
    if (!day) return null;
    if (tab === "doc1") {
      var contents = (day.eduLog && day.eduLog.contents) || "";
      return { edu_contents: contents };
    }
    if (tab === "doc5") {
      var workSection = (day.tbmLog && day.tbmLog.workSection) || "";
      var rawRows = (day.tbmLog && Array.isArray(day.tbmLog.riskRows)) ? day.tbmLog.riskRows : [];
      var riskRows = rawRows.map(function (r) {
        return {
          item: String(r.item || "").trim(),
          hazard: String(r.hazard || "").trim(),
          type: String(r.type || "").trim(),
          level: normalizeRiskLevel(r.level),
          measure: String(r.measure || "").trim()
        };
      });
      return {
        work_section: workSection,
        risk_rows: riskRows
      };
    }
    // 그 외 탭은 서류 필드 미포함 (개인정보 보호 및 화이트리스트 유지)
    return null;
  }

  // ===== 확장 도우미(DR-120): 전체 서류 데이터 전달 + actions 프로토콜 =====
  var BLOCKED_KEY_RE = /photo|stamp|signature|image|base64|backup|thumb/i;
  var MAX_ACTIONS = 40;
  var MAX_ACTION_STRING = 6000;
  var VALID_TABS = ["doc1", "doc2", "doc3", "doc4", "doc5", "archive", "sc-cost"];
  var VALID_EXPORTS = ["pdf", "print_all", "sc_pdf", "sc_xlsx"];
  var ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  function sanitizeForPrompt(value, depth) {
    depth = depth || 0;
    if (value === null || value === undefined) return value;
    if (typeof value === "string") {
      if (value.indexOf("data:") === 0 || value.length > 6000) return "(생략)";
      return value;
    }
    if (typeof value !== "object") return value;
    if (depth > 8) return "(생략)";
    if (Array.isArray(value)) {
      return value.slice(0, 200).map(function (v) { return sanitizeForPrompt(v, depth + 1); });
    }
    var out = {};
    Object.keys(value).forEach(function (k) {
      if (BLOCKED_KEY_RE.test(k)) return;
      out[k] = sanitizeForPrompt(value[k], depth + 1);
    });
    return out;
  }

  function splitPath(path) {
    var p = String(path || "").trim();
    if (!p) return null;
    var segs = p.split(".");
    for (var i = 0; i < segs.length; i++) {
      if (!segs[i] || BLOCKED_KEY_RE.test(segs[i]) || segs[i] === "__proto__" || segs[i] === "constructor" || segs[i] === "prototype") {
        return null;
      }
    }
    return segs;
  }

  function typeTag(v) {
    if (v === null || v === undefined) return "null";
    if (Array.isArray(v)) return "array";
    return typeof v;
  }

  // path 해석: 부모가 존재해야 하며, 리프는 기존 키이거나 객체의 새 키(배열은 기존 인덱스만)
  function resolveSetTarget(day, segs) {
    if (!day || typeof day !== "object") return { ok: false, error: "서류 데이터가 없습니다." };
    var cur = day;
    for (var i = 0; i < segs.length - 1; i++) {
      if (cur === null || typeof cur !== "object") return { ok: false, error: "경로를 찾을 수 없습니다: " + segs.join(".") };
      if (Array.isArray(cur)) {
        var idx = Number(segs[i]);
        if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return { ok: false, error: "배열 번호가 올바르지 않습니다: " + segs.join(".") };
        cur = cur[idx];
      } else {
        if (!Object.prototype.hasOwnProperty.call(cur, segs[i])) return { ok: false, error: "경로를 찾을 수 없습니다: " + segs.join(".") };
        cur = cur[segs[i]];
      }
    }
    if (cur === null || typeof cur !== "object") return { ok: false, error: "경로를 찾을 수 없습니다: " + segs.join(".") };
    var leaf = segs[segs.length - 1];
    if (Array.isArray(cur)) {
      var li = Number(leaf);
      if (!Number.isInteger(li) || li < 0 || li > cur.length) return { ok: false, error: "배열 번호가 올바르지 않습니다: " + segs.join(".") };
      return { ok: true, parent: cur, key: li, exists: li < cur.length };
    }
    return { ok: true, parent: cur, key: leaf, exists: Object.prototype.hasOwnProperty.call(cur, leaf) };
  }

  function cloneJson(v) {
    return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  }

  function previewText(v) {
    if (v === undefined) return "(없음)";
    var t = typeof v === "string" ? v : JSON.stringify(v, null, 1);
    t = String(t);
    if (!t.trim()) return "(빈 값)";
    return t.length > 600 ? t.slice(0, 600) + "…" : t;
  }

  function toNonNegInt(v) {
    var n = Number(String(v === undefined || v === null ? "" : v).replace(/,/g, ""));
    if (!Number.isFinite(n) || n < 0 || !Number.isSafeInteger(Math.round(n))) return null;
    return Math.round(n);
  }

  function normalizeScFields(src, requireAll) {
    var out = {};
    var errors = [];
    if (src.category !== undefined || requireAll) {
      var cat = parseInt(src.category, 10);
      if (!(cat >= 1 && cat <= 9)) errors.push("항목 분류(category)는 1~9여야 합니다.");
      else out.category = cat;
    }
    if (src.used_date !== undefined || requireAll) {
      var d = String(src.used_date || "").trim();
      if (d && !ISO_DATE_RE.test(d)) errors.push("사용일은 YYYY-MM-DD 형식이어야 합니다.");
      else out.used_date = d;
    }
    if (src.description !== undefined || requireAll) {
      out.description = String(src.description || "").trim().slice(0, 300);
    }
    ["qty", "unit_price", "amount"].forEach(function (k) {
      if (src[k] !== undefined || requireAll) {
        var n = toNonNegInt(src[k]);
        if (n === null) errors.push(k + " 값이 올바르지 않습니다.");
        else out[k] = n;
      }
    });
    return { fields: out, errors: errors };
  }

  // actions 배열 검증·정규화. day 는 set 검증에 사용(없으면 set 은 무시)
  function normalizeActions(rawActions, day) {
    var warnings = [];
    var actions = [];
    if (!Array.isArray(rawActions)) return { actions: actions, warnings: warnings };
    var list = rawActions.slice(0, MAX_ACTIONS);
    if (rawActions.length > MAX_ACTIONS) warnings.push("작업이 " + MAX_ACTIONS + "개를 넘어 앞의 " + MAX_ACTIONS + "개만 처리합니다.");
    list.forEach(function (a, i) {
      var n = i + 1;
      if (!a || typeof a !== "object") return;
      var op = String(a.op || "").trim();
      if (op === "set") {
        var segs = splitPath(a.path);
        if (!segs) { warnings.push(n + "번: 수정할 수 없는 경로입니다(" + String(a.path || "") + ")."); return; }
        var tgt = resolveSetTarget(day, segs);
        if (!tgt.ok) { warnings.push(n + "번: " + tgt.error); return; }
        var value = a.value;
        if (typeof value === "string" && value.length > MAX_ACTION_STRING) {
          value = value.slice(0, MAX_ACTION_STRING);
          warnings.push(n + "번: 값이 길어 " + MAX_ACTION_STRING + "자로 잘랐습니다.");
        }
        if (tgt.exists) {
          var oldV = tgt.parent[tgt.key];
          var ot = typeTag(oldV);
          if (ot !== "null" && ot !== typeTag(value)) {
            warnings.push(n + "번: 값 형식이 기존(" + ot + ")과 달라 무시했습니다(" + segs.join(".") + ").");
            return;
          }
        }
        actions.push({ op: "set", path: segs.join("."), value: cloneJson(value) });
      } else if (op === "navigate") {
        var nav = { op: "navigate" };
        if (a.tab !== undefined && a.tab !== null && a.tab !== "") {
          var tab = String(a.tab).trim();
          if (VALID_TABS.indexOf(tab) === -1) { warnings.push(n + "번: 이동할 수 없는 화면입니다(" + tab + ")."); return; }
          nav.tab = tab;
        }
        if (a.date !== undefined && a.date !== null && a.date !== "") {
          var dt = String(a.date).trim();
          if (!ISO_DATE_RE.test(dt)) { warnings.push(n + "번: 날짜 형식이 올바르지 않습니다(" + dt + ")."); return; }
          nav.date = dt;
        }
        if (!nav.tab && !nav.date) return;
        actions.push(nav);
      } else if (op === "export") {
        var kind = String(a.kind || "").trim();
        if (VALID_EXPORTS.indexOf(kind) === -1) { warnings.push(n + "번: 지원하지 않는 내보내기입니다(" + kind + ")."); return; }
        actions.push({ op: "export", kind: kind });
      } else if (op === "sc_item_add") {
        var addNorm = normalizeScFields(a, true);
        if (addNorm.errors.length) { warnings.push(n + "번: " + addNorm.errors.join(" ")); return; }
        actions.push(Object.assign({ op: "sc_item_add" }, addNorm.fields));
      } else if (op === "sc_item_update") {
        var uid = parseInt(a.id, 10);
        if (!(uid > 0)) { warnings.push(n + "번: 수정할 항목 번호(id)가 없습니다."); return; }
        var upNorm = normalizeScFields(a, false);
        if (upNorm.errors.length) { warnings.push(n + "번: " + upNorm.errors.join(" ")); return; }
        if (Object.keys(upNorm.fields).length === 0) return;
        actions.push(Object.assign({ op: "sc_item_update", id: uid }, upNorm.fields));
      } else if (op === "sc_item_delete") {
        var did = parseInt(a.id, 10);
        if (!(did > 0)) { warnings.push(n + "번: 삭제할 항목 번호(id)가 없습니다."); return; }
        actions.push({ op: "sc_item_delete", id: did });
      } else {
        warnings.push(n + "번: 알 수 없는 작업(" + op + ")이라 무시했습니다.");
      }
    });
    return { actions: actions, warnings: warnings };
  }

  function isNavigateOnly(actions) {
    return Array.isArray(actions) && actions.length > 0 && actions.every(function (a) { return a.op === "navigate"; });
  }

  function hasDataChange(actions) {
    return Array.isArray(actions) && actions.some(function (a) { return a.op === "set"; });
  }

  // set 작업 적용. before 는 되돌리기용
  function applySetAction(day, action) {
    var segs = splitPath(action.path);
    if (!segs) return { ok: false, error: "경로 오류" };
    var tgt = resolveSetTarget(day, segs);
    if (!tgt.ok) return { ok: false, error: tgt.error };
    var before = { exists: tgt.exists, value: tgt.exists ? cloneJson(tgt.parent[tgt.key]) : undefined };
    tgt.parent[tgt.key] = cloneJson(action.value);
    return { ok: true, before: before };
  }

  function revertSetAction(day, action, before) {
    var segs = splitPath(action.path);
    if (!segs) return false;
    var tgt = resolveSetTarget(day, segs);
    if (!tgt.ok) return false;
    if (before && before.exists) {
      tgt.parent[tgt.key] = cloneJson(before.value);
    } else if (!Array.isArray(tgt.parent)) {
      delete tgt.parent[tgt.key];
    } else {
      return false;
    }
    return true;
  }

  var SC_FIELD_LABELS = { category: "분류", used_date: "사용일", description: "내용", qty: "수량", unit_price: "단가", amount: "금액" };

  function describeAction(action, day, scItems) {
    if (action.op === "set") {
      var segs = splitPath(action.path) || [];
      var tgt = resolveSetTarget(day, segs);
      var before = tgt.ok && tgt.exists ? tgt.parent[tgt.key] : undefined;
      return { title: "서류 수정: " + action.path, before: previewText(before), after: previewText(action.value) };
    }
    if (action.op === "navigate") {
      var parts = [];
      if (action.tab) parts.push("화면 " + action.tab);
      if (action.date) parts.push("날짜 " + action.date);
      return { title: "이동: " + parts.join(", ") };
    }
    if (action.op === "export") {
      var labels = { pdf: "오늘 서류 PDF 만들기", print_all: "5종 일괄 인쇄", sc_pdf: "산업안전관리비 PDF 내보내기", sc_xlsx: "산업안전관리비 엑셀 내보내기" };
      return { title: "실행: " + (labels[action.kind] || action.kind) };
    }
    function fieldsText(a) {
      return Object.keys(SC_FIELD_LABELS).filter(function (k) { return a[k] !== undefined; })
        .map(function (k) { return SC_FIELD_LABELS[k] + " " + a[k]; }).join(" / ");
    }
    if (action.op === "sc_item_add") {
      return { title: "을지 항목 추가", after: fieldsText(action) };
    }
    var found = null;
    (Array.isArray(scItems) ? scItems : []).forEach(function (it) { if (it && Number(it.id) === action.id) found = it; });
    var foundText = found ? fieldsText(found) : "(항목 #" + action.id + ")";
    if (action.op === "sc_item_update") {
      return { title: "을지 항목 수정 #" + action.id, before: foundText, after: fieldsText(action) };
    }
    if (action.op === "sc_item_delete") {
      return { title: "을지 항목 삭제 #" + action.id, before: foundText };
    }
    return { title: String(action.op) };
  }

  function trimHistory(history) {
    if (!Array.isArray(history) || history.length === 0) return [];
    var recent = history.slice(-MAX_HISTORY_TURNS);
    var totalChars = 0;
    var result = [];
    for (var i = recent.length - 1; i >= 0; i--) {
      var turn = recent[i];
      if (!turn) continue;
      var textLen = String(turn.text || "").length;
      if (totalChars + textLen > MAX_HISTORY_CHARS && result.length > 0) {
        break;
      }
      totalChars += textLen;
      result.unshift({
        role: turn.role === "assistant" ? "assistant" : "user",
        text: String(turn.text || "")
      });
    }
    return result;
  }

  function buildAssistantPrompt(params) {
    params = params || {};
    var question = String(params.question || "").trim();
    var history = trimHistory(params.history);
    var tab = String(params.tab || "doc1");
    var date = String(params.date || "");
    var guideText = String(params.guideText || "").slice(0, MAX_GUIDE_LENGTH);

    var parts = [];
    parts.push("당신은 건설현장 일일·주기별 안전서류 작성 앱 \"안전서류 도우미\"의 도우미입니다.");
    parts.push("사용자의 질문에 한국어로 간결하고 명확하게 답변하십시오.");
    parts.push("");
    parts.push("[현재 화면 정보]");
    parts.push("- 서류 탭: " + tab);
    if (date) parts.push("- 작성 일자: " + date);
    parts.push("");

    if (guideText) {
      parts.push("[앱 사용법 요약]");
      parts.push(guideText);
      parts.push("");
    }

    parts.push("[현재 일자 서류 전체 데이터 (JSON, 사진·도장·서명 이미지 제외)]");
    if (params.day) {
      parts.push(JSON.stringify(sanitizeForPrompt(params.day), null, 1));
    } else {
      parts.push("(서류 데이터 없음)");
    }
    parts.push("");

    if (params.extraContext) {
      parts.push("[산업안전관리비(주기별 서류) 현재 상태]");
      parts.push(String(params.extraContext).slice(0, 8000));
      parts.push("");
    }

    if (history.length > 0) {
      parts.push("[이전 대화 이력]");
      history.forEach(function (turn) {
        var roleName = turn.role === "assistant" ? "도우미" : "사용자";
        parts.push(roleName + ": " + String(turn.text || ""));
      });
      parts.push("");
    }

    parts.push("[사용자 새 질문]");
    parts.push(question);
    parts.push("");

    parts.push("[응답 규약 - 필수 준수]");
    parts.push("반드시 아래 형식의 JSON 객체 단 하나만 출력하십시오. 코드펜스(```)나 추가 설명 문장 없이 오직 JSON 텍스트만 출력해야 합니다.");
    parts.push('{"reply":"사용자에게 보여줄 설명","actions":[ ...작업들... ]}');
    parts.push("질문 답변·조언만 필요하면 actions 는 빈 배열 [] 입니다. 사용자는 작업 목록을 미리보기로 확인한 뒤 직접 '적용'을 누릅니다(이동만 하는 작업은 바로 실행).");
    parts.push("사용 가능한 작업(op):");
    parts.push('1. 서류 내용 수정: {"op":"set","path":"eduLog.contents","value":"새 값"}');
    parts.push("   - path 는 위 JSON 의 점(.) 경로이고 배열은 숫자 인덱스입니다(예: tbmLog.riskRows.0.measure). 위 JSON 에 있는 항목만, 기존과 같은 값 형식(문자열/숫자/배열/객체)으로 수정합니다.");
    parts.push("   - 위험성평가 행 전체 교체는 tbmLog.riskRows 에 [{\"item\":\"장비\",\"hazard\":\"요인\",\"type\":\"재해형태\",\"level\":\"상|중|하\",\"measure\":\"대책\"}] 배열을 value 로 지정합니다.");
    parts.push("   - 사진·도장·서명·백업 필드는 존재하지 않으며 수정할 수 없습니다.");
    parts.push('2. 화면/날짜 이동: {"op":"navigate","tab":"doc1|doc2|doc3|doc4|doc5|archive|sc-cost","date":"YYYY-MM-DD"} (필요한 것만 포함)');
    parts.push('3. 내보내기/인쇄: {"op":"export","kind":"pdf|print_all|sc_pdf|sc_xlsx"} (pdf=오늘 서류 PDF, print_all=5종 일괄 인쇄, sc_pdf/sc_xlsx=산업안전관리비)');
    parts.push('4. 산업안전관리비 을지 항목(위 [산업안전관리비 현재 상태]가 있을 때만): {"op":"sc_item_add","category":1~9,"used_date":"YYYY-MM-DD","description":"내용","qty":수량,"unit_price":단가,"amount":금액}, {"op":"sc_item_update","id":항목번호,...바꿀 필드}, {"op":"sc_item_delete","id":항목번호}');
    parts.push("규칙:");
    parts.push("- 프로그램 자체(코드·설정·API 키·앱 동작 방식)를 바꾸는 요청은 거절하고 reply 로 안내하십시오. 서류 내용·화면 이동·산업안전관리비 항목·내보내기만 가능합니다.");
    parts.push("- 요청이 모호하거나 위험(삭제 등)하면 actions 를 비우고 reply 로 먼저 확인 질문을 하십시오.");
    parts.push("- 없는 정보를 지어내지 말고, 근거 없는 수치는 만들지 마십시오.");

    return parts.join("\n");
  }

  function parseAssistantResponseLegacy(rawText, tab) {
    var text = String(rawText || "").trim();
    var warnings = [];

    // 코드펜스 제거 (```json ... ``` 또는 ``` ... ```)
    text = text.replace(/^```[a-zA-Z]*\s*/, "").replace(/\s*```$/, "").trim();

    // 첫 JSON 객체 추출 시도: { ... }
    var startIdx = text.indexOf("{");
    var endIdx = text.lastIndexOf("}");
    var parsed = null;

    if (startIdx !== -1 && endIdx > startIdx) {
      var candidate = text.slice(startIdx, endIdx + 1);
      try {
        parsed = JSON.parse(candidate);
      } catch (err) {
        warnings.push("JSON 파싱 실패: " + err.message);
      }
    } else {
      warnings.push("응답에서 JSON 객체를 찾지 못했습니다.");
    }

    // JSON 파싱 실패 시 원문 전체를 reply로 반환
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        reply: rawText || "",
        edit: null,
        warnings: warnings
      };
    }

    var reply = String(parsed.reply || "").trim();
    var edit = parsed.edit;

    if (!edit || typeof edit !== "object" || Array.isArray(edit)) {
      return {
        reply: reply || rawText || "",
        edit: null,
        warnings: warnings
      };
    }

    var target = String(edit.target || "").trim();
    var value = edit.value;

    // target 허용 여부 검사
    var allowedTargets = [];
    if (tab === "doc1") allowedTargets = ["edu_contents"];
    else if (tab === "doc5") allowedTargets = ["work_section", "risk_rows"];

    if (allowedTargets.indexOf(target) === -1) {
      warnings.push("현재 탭('" + tab + "')에서 지원되지 않거나 알 수 없는 edit target('" + target + "')이므로 수정을 무시합니다.");
      return {
        reply: reply,
        edit: null,
        warnings: warnings
      };
    }

    // value 검사
    if (target === "edu_contents" || target === "work_section") {
      if (typeof value !== "string") {
        value = String(value || "");
      }
      if (value.length > MAX_VALUE_CHARS) {
        value = value.slice(0, MAX_VALUE_CHARS);
        warnings.push("수정 내용이 " + MAX_VALUE_CHARS + "자를 초과하여 초과분을 잘라냈습니다.");
      }
      return {
        reply: reply,
        edit: { target: target, value: value },
        warnings: warnings
      };
    }

    if (target === "risk_rows") {
      if (!Array.isArray(value)) {
        warnings.push("risk_rows의 value가 배열이 아닙니다. 수정을 무시합니다.");
        return { reply: reply, edit: null, warnings: warnings };
      }

      var rows = [];
      for (var i = 0; i < value.length; i++) {
        var r = value[i];
        if (!r || typeof r !== "object") continue;
        var item = String(r.item || "").trim();
        var hazard = String(r.hazard || "").trim();
        var type = String(r.type || "").trim();
        var level = normalizeRiskLevel(r.level);
        var measure = String(r.measure || "").trim();

        if (!item && !hazard && !measure) continue;

        rows.push({
          item: item.slice(0, 200),
          hazard: hazard.slice(0, 300),
          type: type.slice(0, 100),
          level: level,
          measure: measure.slice(0, 500)
        });
      }

      if (rows.length < 3) {
        warnings.push("유효한 위험성평가 행이 3행 미만(" + rows.length + "행)이어서 수정을 취소했습니다.");
        return { reply: reply, edit: null, warnings: warnings };
      }

      if (rows.length > 8) {
        rows = rows.slice(0, 8);
        warnings.push("위험성평가 행이 8행을 초과하여 상위 8행만 반영했습니다.");
      }

      return {
        reply: reply,
        edit: { target: target, value: rows },
        warnings: warnings
      };
    }

    return {
      reply: reply,
      edit: null,
      warnings: warnings
    };
  }

  function extractJsonObject(rawText) {
    var text = String(rawText || "").trim();
    text = text.replace(/^```[a-zA-Z]*\s*/, "").replace(/\s*```$/, "").trim();
    var startIdx = text.indexOf("{");
    var endIdx = text.lastIndexOf("}");
    if (startIdx === -1 || endIdx <= startIdx) return null;
    try {
      var obj = JSON.parse(text.slice(startIdx, endIdx + 1));
      return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : null;
    } catch (_) {
      return null;
    }
  }

  // 응답 해석: 기존 edit(호환) + 확장 actions
  function parseAssistantResponse(rawText, tab, day) {
    var base = parseAssistantResponseLegacy(rawText, tab);
    var obj = extractJsonObject(rawText);
    var normalized = { actions: [], warnings: [] };
    if (obj && Array.isArray(obj.actions)) {
      normalized = normalizeActions(obj.actions, day);
    }
    base.actions = normalized.actions;
    base.warnings = (base.warnings || []).concat(normalized.warnings);
    return base;
  }

  function snapshotForCompare(target, day) {
    if (!day) return "(서류 데이터 없음)";
    if (target === "edu_contents") {
      var contents = (day.eduLog && day.eduLog.contents) || "";
      return contents.trim() ? contents : "(내용 없음)";
    }
    if (target === "work_section") {
      var ws = (day.tbmLog && day.tbmLog.workSection) || "";
      return ws.trim() ? ws : "(내용 없음)";
    }
    if (target === "risk_rows") {
      var rows = (day.tbmLog && Array.isArray(day.tbmLog.riskRows)) ? day.tbmLog.riskRows : [];
      if (rows.length === 0) return "(위험성평가 행 없음)";
      return rows.map(function (r, idx) {
        return (idx + 1) + ". [" + (r.item || "-") + "] " + (r.hazard || "-") + " (위험도: " + (r.level || "중") + ") → " + (r.measure || "-");
      }).join("\n");
    }
    return "(비교 대상 없음)";
  }

  function formatEditValue(target, value) {
    if (target === "edu_contents" || target === "work_section") {
      return String(value || "").trim() || "(내용 없음)";
    }
    if (target === "risk_rows" && Array.isArray(value)) {
      return value.map(function (r, idx) {
        return (idx + 1) + ". [" + (r.item || "-") + "] " + (r.hazard || "-") + " (위험도: " + (r.level || "중") + ") → " + (r.measure || "-");
      }).join("\n");
    }
    return String(value || "");
  }

  return {
    MAX_GUIDE_LENGTH: MAX_GUIDE_LENGTH,
    MAX_HISTORY_TURNS: MAX_HISTORY_TURNS,
    MAX_HISTORY_CHARS: MAX_HISTORY_CHARS,
    MAX_VALUE_CHARS: MAX_VALUE_CHARS,
    normalizeRiskLevel: normalizeRiskLevel,
    extractWhitelistSnapshot: extractWhitelistSnapshot,
    trimHistory: trimHistory,
    buildAssistantPrompt: buildAssistantPrompt,
    parseAssistantResponse: parseAssistantResponse,
    snapshotForCompare: snapshotForCompare,
    formatEditValue: formatEditValue,
    sanitizeForPrompt: sanitizeForPrompt,
    normalizeActions: normalizeActions,
    isNavigateOnly: isNavigateOnly,
    hasDataChange: hasDataChange,
    applySetAction: applySetAction,
    revertSetAction: revertSetAction,
    describeAction: describeAction
  };
});
