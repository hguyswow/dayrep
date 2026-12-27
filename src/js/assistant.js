(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(root);
  } else {
    root.DayrepAssistant = factory(root);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  root = root || (typeof globalThis !== "undefined" ? globalThis : window);

  var WELCOME_TEXT = "안녕하세요! 안전서류 작성 앱 '일일서류' 도우미입니다. 사용법 질문, 모든 일일서류 내용 수정, 화면·날짜 이동, 산업안전관리비 항목 등록·수정·삭제, PDF·엑셀 내보내기·인쇄를 말로 요청하실 수 있습니다. 서류를 바꾸는 작업은 미리보기에서 '모두 적용'을 눌러야 반영됩니다.";

  function getAiConfig(ctx) {
    var rawSettings = (ctx && typeof ctx.getSettings === "function") ? ctx.getSettings() : null;
    var settings = (root.DayrepCarryover && typeof root.DayrepCarryover.createDefaultSettings === "function")
      ? root.DayrepCarryover.createDefaultSettings(rawSettings)
      : (rawSettings || {});
    var resolved = (root.DayrepCarryover && typeof root.DayrepCarryover.resolveAiEngine === "function")
      ? root.DayrepCarryover.resolveAiEngine(settings, "assistant")
      : null;
    var aiCfg = settings.ai || {};
    var engine = resolved ? resolved.engine : (aiCfg.engine || "hermes");
    var ep = resolved
      ? { baseUrl: resolved.baseUrl, model: resolved.model }
      : ((aiCfg.endpoints && aiCfg.endpoints[engine]) || {});
    return {
      settings: settings,
      aiCfg: aiCfg,
      engine: engine,
      ep: ep
    };
  }

  function init(ctx) {
    ctx = ctx || {};
    var core = root.DayrepAssistantCore;
    if (!core) {
      console.error("DayrepAssistantCore is required for DayrepAssistant.");
      return;
    }

    var rootEl = document.getElementById("assistant-root");
    if (!rootEl) {
      rootEl = document.createElement("div");
      rootEl.id = "assistant-root";
      rootEl.className = "assistant-root no-print";
      document.body.appendChild(rootEl);
    }

    // 기존 DOM 정리
    rootEl.textContent = "";

    // 토글 버튼 ("도우미" 텍스트만, 이모지 💬 금지)
    var btnToggle = document.createElement("button");
    btnToggle.id = "btn-assistant-toggle";
    btnToggle.type = "button";
    btnToggle.className = "assistant-toggle-btn no-print";
    btnToggle.setAttribute("aria-label", "도우미 열기");
    btnToggle.textContent = "도우미";
    rootEl.appendChild(btnToggle);

    // 패널 컨테이너
    var panel = document.createElement("div");
    panel.id = "assistant-panel";
    panel.className = "assistant-panel hidden no-print";
    panel.setAttribute("role", "region");
    panel.setAttribute("aria-label", "채팅 도우미");
    rootEl.appendChild(panel);

    // 1. 헤더
    var header = document.createElement("div");
    header.className = "assistant-header";

    var title = document.createElement("span");
    title.className = "assistant-title";
    title.textContent = "도우미";
    header.appendChild(title);

    var headerActions = document.createElement("div");
    headerActions.className = "assistant-header-actions";

    var btnClear = document.createElement("button");
    btnClear.id = "btn-assistant-clear";
    btnClear.type = "button";
    btnClear.className = "btn-assistant-head-action";
    btnClear.title = "대화 지우기";
    btnClear.textContent = "대화 지우기";
    headerActions.appendChild(btnClear);

    var btnClose = document.createElement("button");
    btnClose.id = "btn-assistant-close";
    btnClose.type = "button";
    btnClose.className = "btn-assistant-close";
    btnClose.title = "닫기";
    btnClose.setAttribute("aria-label", "도우미 닫기");
    btnClose.textContent = "✕";
    headerActions.appendChild(btnClose);

    header.appendChild(headerActions);
    panel.appendChild(header);

    // 2. 메시지 목록
    var messagesEl = document.createElement("div");
    messagesEl.id = "assistant-messages";
    messagesEl.className = "assistant-messages";
    panel.appendChild(messagesEl);

    // 3. 입력 영역
    var inputArea = document.createElement("div");
    inputArea.className = "assistant-input-area";

    var textarea = document.createElement("textarea");
    textarea.id = "assistant-input";
    textarea.className = "assistant-textarea";
    textarea.placeholder = "질문이나 서류 수정 요청을 입력하세요...";
    textarea.rows = 3;
    inputArea.appendChild(textarea);

    var inputControls = document.createElement("div");
    inputControls.className = "assistant-input-controls";

    var statusIndicator = document.createElement("div");
    statusIndicator.id = "assistant-status";
    statusIndicator.className = "assistant-status-indicator hidden";
    statusIndicator.textContent = "생각 중…";
    inputControls.appendChild(statusIndicator);

    var btnCancel = document.createElement("button");
    btnCancel.id = "btn-assistant-cancel";
    btnCancel.type = "button";
    btnCancel.className = "btn-secondary hidden";
    btnCancel.textContent = "취소";
    inputControls.appendChild(btnCancel);

    var btnSend = document.createElement("button");
    btnSend.id = "btn-assistant-send";
    btnSend.type = "button";
    btnSend.className = "btn-primary";
    btnSend.textContent = "보내기";
    inputControls.appendChild(btnSend);

    inputArea.appendChild(inputControls);
    panel.appendChild(inputArea);

    // 4. 푸터 안내
    var footerNotice = document.createElement("div");
    footerNotice.className = "assistant-footer-notice";
    footerNotice.textContent = "대화와 현재 서류 내용이 선택한 AI로 전송됩니다(근로자 성명·명단·도장 제외).";
    panel.appendChild(footerNotice);

    // 대화 이력 (오직 JS 메모리에만 보관, 저장소 영속화 금지)
    var conversationHistory = [];
    var isCalling = false;
    var isAborted = false;

    function scrollToBottom() {
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }

    function appendMessage(role, text) {
      var msg = document.createElement("div");
      msg.className = "assistant-msg " + role;
      msg.textContent = text;
      messagesEl.appendChild(msg);
      scrollToBottom();
      return msg;
    }

    function appendSystemNotice(text) {
      var msg = document.createElement("div");
      msg.className = "assistant-msg system";
      msg.textContent = text;
      messagesEl.appendChild(msg);
      scrollToBottom();
    }

    function appendErrorMessage(text) {
      var msg = document.createElement("div");
      msg.className = "assistant-msg error";
      msg.textContent = text;
      messagesEl.appendChild(msg);
      scrollToBottom();
    }

    function appendPreviewCard(cardData) {
      var card = document.createElement("div");
      card.className = "assistant-card";

      var cTitle = document.createElement("div");
      cTitle.className = "assistant-card-title";
      var targetLabel = cardData.target;
      if (cardData.target === "edu_contents") targetLabel = "교육내용 (doc1)";
      else if (cardData.target === "work_section") targetLabel = "작업구간 (doc5)";
      else if (cardData.target === "risk_rows") targetLabel = "위험성평가 (doc5)";
      cTitle.textContent = "서류 수정 제안: " + targetLabel;
      card.appendChild(cTitle);

      // 변경 전
      var fieldBefore = document.createElement("div");
      fieldBefore.className = "assistant-card-field";
      var labelBefore = document.createElement("strong");
      labelBefore.textContent = "변경 전:";
      fieldBefore.appendChild(labelBefore);
      var preBefore = document.createElement("pre");
      preBefore.className = "assistant-card-text";
      preBefore.textContent = cardData.snapshotBefore;
      fieldBefore.appendChild(preBefore);
      card.appendChild(fieldBefore);

      // 변경 후
      var fieldAfter = document.createElement("div");
      fieldAfter.className = "assistant-card-field";
      var labelAfter = document.createElement("strong");
      labelAfter.textContent = "변경 후:";
      fieldAfter.appendChild(labelAfter);
      var preAfter = document.createElement("pre");
      preAfter.className = "assistant-card-text";
      preAfter.textContent = cardData.formattedAfter;
      fieldAfter.appendChild(preAfter);
      card.appendChild(fieldAfter);

      // 상태 문구
      var statusText = document.createElement("div");
      statusText.className = "assistant-card-status hidden";
      card.appendChild(statusText);

      // 버튼 영역
      var actions = document.createElement("div");
      actions.className = "assistant-card-actions";

      var btnApply = document.createElement("button");
      btnApply.type = "button";
      btnApply.className = "btn-primary btn-sm";
      btnApply.textContent = "적용";
      actions.appendChild(btnApply);

      var btnDismiss = document.createElement("button");
      btnDismiss.type = "button";
      btnDismiss.className = "btn-secondary btn-sm";
      btnDismiss.textContent = "무시";
      actions.appendChild(btnDismiss);

      var btnUndo = document.createElement("button");
      btnUndo.type = "button";
      btnUndo.className = "btn-secondary btn-sm hidden";
      btnUndo.textContent = "되돌리기";
      actions.appendChild(btnUndo);

      card.appendChild(actions);
      messagesEl.appendChild(card);
      scrollToBottom();

      // 적용 핸들러
      btnApply.addEventListener("click", function () {
        var cur = (typeof ctx.getState === "function") ? ctx.getState() : {};
        if (cur.date !== cardData.date || cur.tab !== cardData.tab) {
          statusText.textContent = "날짜/서류가 바뀌어 적용할 수 없습니다.";
          statusText.classList.remove("hidden");
          btnApply.disabled = true;
          btnDismiss.disabled = true;
          return;
        }

        if (typeof ctx.applyEdit === "function") {
          var ok = ctx.applyEdit(cardData.target, cardData.value);
          if (ok) {
            btnApply.classList.add("hidden");
            btnDismiss.classList.add("hidden");
            btnUndo.classList.remove("hidden");
            statusText.textContent = "적용됨";
            statusText.classList.remove("hidden");
            if (typeof ctx.showToast === "function") {
              ctx.showToast("서류 내용이 적용되었습니다.", false);
            }
          } else {
            statusText.textContent = "적용에 실패했습니다.";
            statusText.classList.remove("hidden");
          }
        }
      });

      // 되돌리기 핸들러
      btnUndo.addEventListener("click", function () {
        var cur = (typeof ctx.getState === "function") ? ctx.getState() : {};
        if (cur.date !== cardData.date || cur.tab !== cardData.tab) {
          statusText.textContent = "날짜/서류가 바뀌어 되돌릴 수 없습니다.";
          btnUndo.disabled = true;
          return;
        }

        if (typeof ctx.applyEdit === "function") {
          var ok = ctx.applyEdit(cardData.target, cardData.rawPreviousValue);
          if (ok) {
            btnUndo.disabled = true;
            statusText.textContent = "되돌림";
            if (typeof ctx.showToast === "function") {
              ctx.showToast("이전 내용으로 되돌렸습니다.", false);
            }
          }
        }
      });

      // 무시 핸들러
      btnDismiss.addEventListener("click", function () {
        btnApply.disabled = true;
        btnDismiss.disabled = true;
        statusText.textContent = "무시됨";
        statusText.classList.remove("hidden");
      });
    }

    function appendActionsCard(actions, curDate, curTab, curDay) {
      var scItems = (typeof ctx.getScItems === "function") ? ctx.getScItems() : [];
      var card = document.createElement("div");
      card.className = "assistant-card";

      var cTitle = document.createElement("div");
      cTitle.className = "assistant-card-title";
      cTitle.textContent = "도우미 제안 작업 " + actions.length + "건 (적용 전에는 아무것도 바뀌지 않습니다)";
      card.appendChild(cTitle);

      actions.forEach(function (a, i) {
        var d = core.describeAction(a, curDay, scItems);
        var box = document.createElement("div");
        box.className = "assistant-card-field";
        var strong = document.createElement("strong");
        strong.textContent = (i + 1) + ". " + d.title;
        box.appendChild(strong);
        if (d.before !== undefined) {
          var pb = document.createElement("pre");
          pb.className = "assistant-card-text";
          pb.textContent = "변경 전: " + d.before;
          box.appendChild(pb);
        }
        if (d.after !== undefined) {
          var pa = document.createElement("pre");
          pa.className = "assistant-card-text";
          pa.textContent = "변경 후: " + d.after;
          box.appendChild(pa);
        }
        card.appendChild(box);
      });

      var statusText = document.createElement("div");
      statusText.className = "assistant-card-status hidden";
      card.appendChild(statusText);

      var btns = document.createElement("div");
      btns.className = "assistant-card-actions";
      var btnApply = document.createElement("button");
      btnApply.type = "button";
      btnApply.className = "btn-primary btn-sm";
      btnApply.textContent = "모두 적용";
      btns.appendChild(btnApply);
      var btnDismiss = document.createElement("button");
      btnDismiss.type = "button";
      btnDismiss.className = "btn-secondary btn-sm";
      btnDismiss.textContent = "무시";
      btns.appendChild(btnDismiss);
      var btnUndo = document.createElement("button");
      btnUndo.type = "button";
      btnUndo.className = "btn-secondary btn-sm hidden";
      btnUndo.textContent = "서류 수정 되돌리기";
      btns.appendChild(btnUndo);
      card.appendChild(btns);
      messagesEl.appendChild(card);
      scrollToBottom();

      var lastResults = null;
      var hasSet = actions.some(function (a) { return a.op === "set"; });

      btnApply.addEventListener("click", async function () {
        var cur = (typeof ctx.getState === "function") ? ctx.getState() : {};
        if (hasSet && (cur.date !== curDate || cur.tab !== curTab)) {
          statusText.textContent = "날짜/서류가 바뀌어 적용할 수 없습니다. 다시 요청해 주세요.";
          statusText.classList.remove("hidden");
          btnApply.disabled = true;
          btnDismiss.disabled = true;
          return;
        }
        if (typeof ctx.runActions !== "function") return;
        btnApply.disabled = true;
        btnDismiss.disabled = true;
        statusText.textContent = "적용 중...";
        statusText.classList.remove("hidden");
        var results;
        try {
          results = await ctx.runActions(actions);
        } catch (err) {
          statusText.textContent = "적용 실패: " + String((err && err.message) || err);
          return;
        }
        lastResults = results;
        var okCount = results.filter(function (r) { return r && r.ok; }).length;
        var failed = [];
        results.forEach(function (r, i) {
          if (!r || !r.ok) failed.push((i + 1) + "번: " + ((r && r.error) || "실패"));
        });
        statusText.textContent = okCount + "/" + actions.length + "건 적용됨" + (failed.length ? " — 실패: " + failed.join(" / ") : "");
        btnApply.classList.add("hidden");
        btnDismiss.classList.add("hidden");
        if (hasSet && results.some(function (r, i) { return actions[i].op === "set" && r && r.ok; })) {
          btnUndo.classList.remove("hidden");
        }
        if (typeof ctx.showToast === "function") {
          ctx.showToast(failed.length ? "일부 작업이 실패했습니다." : "도우미 작업이 적용되었습니다.", failed.length > 0);
        }
      });

      btnUndo.addEventListener("click", function () {
        var cur = (typeof ctx.getState === "function") ? ctx.getState() : {};
        if (cur.date !== curDate) {
          statusText.textContent = "날짜가 바뀌어 되돌릴 수 없습니다.";
          btnUndo.disabled = true;
          return;
        }
        if (typeof ctx.revertActions === "function" && ctx.revertActions(actions, lastResults)) {
          btnUndo.disabled = true;
          statusText.textContent = "서류 수정을 되돌렸습니다(산업안전관리비·이동·내보내기는 되돌리지 않습니다).";
        }
      });

      btnDismiss.addEventListener("click", function () {
        btnApply.disabled = true;
        btnDismiss.disabled = true;
        statusText.textContent = "무시됨";
        statusText.classList.remove("hidden");
      });
    }

    function initWelcome() {
      messagesEl.textContent = "";
      conversationHistory = [];
      appendMessage("assistant", WELCOME_TEXT);
    }

    initWelcome();

    // 토글 열기/닫기
    btnToggle.addEventListener("click", function () {
      var isHidden = panel.classList.contains("hidden");
      if (isHidden) {
        panel.classList.remove("hidden");
        btnToggle.textContent = "닫기";
        textarea.focus();
      } else {
        panel.classList.add("hidden");
        btnToggle.textContent = "도우미";
      }
    });

    btnClose.addEventListener("click", function () {
      panel.classList.add("hidden");
      btnToggle.textContent = "도우미";
    });

    btnClear.addEventListener("click", function () {
      if (isCalling) return;
      initWelcome();
    });

    // 취소 버튼
    btnCancel.addEventListener("click", function () {
      if (!isCalling) return;
      isAborted = true;
      appendSystemNotice("요청이 취소되었습니다.");
      finishCalling();
    });

    function setCallingState(calling) {
      isCalling = calling;
      textarea.disabled = calling;
      btnSend.disabled = calling;
      if (calling) {
        statusIndicator.classList.remove("hidden");
        btnCancel.classList.remove("hidden");
      } else {
        statusIndicator.classList.add("hidden");
        btnCancel.classList.add("hidden");
      }
    }

    function finishCalling() {
      setCallingState(false);
      textarea.focus();
    }

    async function handleSend() {
      if (isCalling) return;
      var text = textarea.value.trim();
      if (!text) return;

      textarea.value = "";
      appendMessage("user", text);
      conversationHistory.push({ role: "user", text: text });

      setCallingState(true);
      isAborted = false;

      var curState = (typeof ctx.getState === "function") ? ctx.getState() : {};
      var curTab = curState.tab || "doc1";
      var curDate = curState.date || "";
      var curDay = curState.day || null;

      // 이전 값 백업 객체
      var rawPreviousValue = null;
      if (curDay) {
        if (curTab === "doc1") {
          rawPreviousValue = (curDay.eduLog && curDay.eduLog.contents) || "";
        } else if (curTab === "doc5") {
          rawPreviousValue = {
            workSection: (curDay.tbmLog && curDay.tbmLog.workSection) || "",
            riskRows: (curDay.tbmLog && Array.isArray(curDay.tbmLog.riskRows))
              ? curDay.tbmLog.riskRows.map(function (r) { return Object.assign({}, r); })
              : []
          };
        }
      }

      var prompt = core.buildAssistantPrompt({
        question: text,
        history: conversationHistory,
        tab: curTab,
        date: curDate,
        day: curDay,
        extraContext: (typeof ctx.getExtraContext === "function") ? ctx.getExtraContext() : "",
        guideText: ctx.guideText || ""
      });

      var cfg = getAiConfig(ctx);
      if (typeof ctx.invoke !== "function") {
        appendErrorMessage("AI 호출 환경이 준비되지 않았습니다(invoke 누락).");
        finishCalling();
        return;
      }

      try {
        var res = await ctx.invoke("ai_generate", {
          engine: cfg.engine,
          prompt: prompt,
          options: {
            endpoint: cfg.aiCfg.hermesEndpoint || "",
            baseUrl: cfg.ep.baseUrl || "",
            model: cfg.ep.model || "",
            temperature: 0.3
          }
        });

        if (isAborted) return;

        var rawText = (res && res.text) ? res.text : "";
        var parsed = core.parseAssistantResponse(rawText, curTab, curDay);

        if (parsed.reply) {
          appendMessage("assistant", parsed.reply);
          conversationHistory.push({ role: "assistant", text: parsed.reply });
        }

        if (parsed.actions && parsed.actions.length > 0) {
          if (core.isNavigateOnly(parsed.actions) && typeof ctx.runActions === "function") {
            var navResults = await ctx.runActions(parsed.actions);
            var navFail = navResults.filter(function (r) { return !r || !r.ok; });
            appendMessage("assistant", navFail.length ? "이동에 실패했습니다: " + (navFail[0].error || "") : "요청하신 화면으로 이동했습니다.");
          } else {
            appendActionsCard(parsed.actions, curDate, curTab, curDay);
          }
        }
        if (parsed.warnings && parsed.warnings.length > 0 && parsed.actions && parsed.actions.length === 0 && /번:/.test(parsed.warnings.join(" "))) {
          appendMessage("assistant", "일부 요청은 처리할 수 없었습니다: " + parsed.warnings.join(" / "));
        }

        if (parsed.edit) {
          var target = parsed.edit.target;
          var specificPrev = "";
          if (target === "edu_contents") {
            specificPrev = typeof rawPreviousValue === "string" ? rawPreviousValue : "";
          } else if (target === "work_section") {
            specificPrev = (rawPreviousValue && rawPreviousValue.workSection) || "";
          } else if (target === "risk_rows") {
            specificPrev = (rawPreviousValue && rawPreviousValue.riskRows) || [];
          }

          appendPreviewCard({
            date: curDate,
            tab: curTab,
            target: target,
            value: parsed.edit.value,
            rawPreviousValue: specificPrev,
            snapshotBefore: core.snapshotForCompare(target, curDay),
            formattedAfter: core.formatEditValue(target, parsed.edit.value)
          });
        }
      } catch (err) {
        if (isAborted) return;
        var errStr = String((err && err.message) || err);
        appendErrorMessage("AI 응답 오류: " + errStr);
      } finally {
        if (!isAborted) {
          finishCalling();
        }
      }
    }

    btnSend.addEventListener("click", handleSend);

    textarea.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        handleSend();
      }
    });

    return {
      open: function () {
        panel.classList.remove("hidden");
        btnToggle.textContent = "닫기";
        textarea.focus();
      },
      close: function () {
        panel.classList.add("hidden");
        btnToggle.textContent = "도우미";
      },
      clear: initWelcome
    };
  }

  return {
    init: init
  };
});
