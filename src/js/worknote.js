(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.DayrepWorkNote = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var activeOpts = null;
  var keydownHandler = null;

  function shouldAutoImportDashboard(opts) {
    if (!opts || opts.enabled !== true) return false;
    var dateStr = String(opts.dateStr || "");
    var todayStr = String(opts.todayStr || "");
    if (!dateStr || !todayStr || dateStr !== todayStr) return false;
    var url = String(opts.dashboardUrl || "").trim().replace(/\/+$/, "");
    if (!/^https?:\/\/[^/@\s]+$/.test(url)) return false;
    var day = opts.dayData;
    if (!day || typeof day !== "object") return false;
    var sc = day.siteContext && typeof day.siteContext === "object" ? day.siteContext : null;
    if (sc && String(sc.dailyReportText || "").trim()) return false;
    if (sc && sc.dashAutoDate === dateStr) return false;
    return true;
  }

  function ensureSiteContext(day) {
    if (!day || typeof day !== "object") return null;
    if (!day.siteContext || typeof day.siteContext !== "object") {
      day.siteContext = { dailyReportText: "", workEquipmentMemo: "", aiNote: "" };
    } else {
      if (day.siteContext.dailyReportText === undefined) day.siteContext.dailyReportText = "";
      if (day.siteContext.workEquipmentMemo === undefined) day.siteContext.workEquipmentMemo = "";
    }
    return day.siteContext;
  }

  function makeEl(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function isOpen() {
    var rootEl = document.getElementById("worknote-root");
    return Boolean(rootEl && !rootEl.classList.contains("hidden"));
  }

  function close(closeOpts) {
    if (keydownHandler) {
      document.removeEventListener("keydown", keydownHandler);
      keydownHandler = null;
    }
    var rootEl = document.getElementById("worknote-root");
    if (rootEl) {
      rootEl.classList.add("hidden");
      rootEl.textContent = "";
    }
    var opts = activeOpts;
    activeOpts = null;
    var silent = closeOpts && closeOpts.silent;
    if (!silent && opts && typeof opts.onClose === "function") {
      opts.onClose();
    }
  }

  function open(opts) {
    close({ silent: true });
    activeOpts = opts || {};
    var rootEl = document.getElementById("worknote-root");
    if (!rootEl) return;

    var day = typeof activeOpts.getDay === "function" ? activeOpts.getDay() : null;
    var ctxData = ensureSiteContext(day);
    var dateStr = String(activeOpts.date || (day && day.date) || "");

    rootEl.textContent = "";
    rootEl.classList.remove("hidden");

    var backdrop = makeEl("div", "worknote-backdrop no-print");
    var dialog = makeEl("div", "worknote-dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "worknote-modal-title");

    // Header
    var header = makeEl("div", "worknote-header");
    var title = makeEl("h3", "worknote-title", "작업사항 입력 — " + dateStr);
    title.id = "worknote-modal-title";
    var btnX = makeEl("button", "btn-secondary worknote-close-x", "×");
    btnX.type = "button";
    btnX.setAttribute("aria-label", "닫기");
    btnX.addEventListener("click", function () { close(); });
    header.appendChild(title);
    header.appendChild(btnX);
    dialog.appendChild(header);

    // Body
    var body = makeEl("div", "worknote-body");

    // 0. 작업현황 대시보드에서 불러오기 (DR-56)
    var dashBar = makeEl("div", "worknote-dash-bar");
    var btnDashFetch = makeEl("button", "btn-secondary", "작업현황 서버에서 불러오기");
    btnDashFetch.type = "button";
    btnDashFetch.id = "btn-worknote-dash-fetch";
    var dashStatus = makeEl("span", "worknote-dash-status", "");
    dashBar.appendChild(btnDashFetch);
    dashBar.appendChild(dashStatus);
    body.appendChild(dashBar);

    var dashPreviewBox = makeEl("div", "worknote-dash-preview hidden");
    var dashPreviewTa = document.createElement("textarea");
    dashPreviewTa.id = "worknote-dash-preview-ta";
    dashPreviewTa.className = "worknote-dash-preview-ta";
    dashPreviewTa.rows = 6;
    dashPreviewTa.readOnly = true;
    dashPreviewBox.appendChild(dashPreviewTa);

    var dashActions = makeEl("div", "worknote-dash-actions");
    var btnApplyOverwrite = makeEl("button", "btn-primary", "작업일보 칸에 넣기(덮어쓰기)");
    btnApplyOverwrite.type = "button";
    var btnApplyAppend = makeEl("button", "btn-secondary", "뒤에 추가");
    btnApplyAppend.type = "button";
    var btnPreviewClose = makeEl("button", "btn-secondary", "미리보기 닫기");
    btnPreviewClose.type = "button";
    dashActions.appendChild(btnApplyOverwrite);
    dashActions.appendChild(btnApplyAppend);
    dashActions.appendChild(btnPreviewClose);
    dashPreviewBox.appendChild(dashActions);
    body.appendChild(dashPreviewBox);

    var pendingDashEquip = "";
    var overwriteArmed = false;

    function resetOverwriteArm() {
      overwriteArmed = false;
      btnApplyOverwrite.textContent = "작업일보 칸에 넣기(덮어쓰기)";
    }

    function applyDashEquipIfEmpty() {
      if (!pendingDashEquip) return;
      var curDay = typeof activeOpts.getDay === "function" ? activeOpts.getDay() : null;
      var sc = ensureSiteContext(curDay);
      if (sc && !String(inpEquip.value || "").trim()) {
        inpEquip.value = pendingDashEquip;
        sc.workEquipmentMemo = pendingDashEquip;
      }
    }

    btnPreviewClose.addEventListener("click", function () {
      dashPreviewBox.classList.add("hidden");
      resetOverwriteArm();
    });

    btnApplyOverwrite.addEventListener("click", function () {
      if (taReport.value.trim() && !overwriteArmed) {
        overwriteArmed = true;
        btnApplyOverwrite.textContent = "기존 내용이 사라집니다 — 다시 클릭해 덮어쓰기";
        return;
      }
      var curDay = typeof activeOpts.getDay === "function" ? activeOpts.getDay() : null;
      var sc = ensureSiteContext(curDay);
      if (sc) {
        taReport.value = dashPreviewTa.value;
        sc.dailyReportText = taReport.value;
        reportMeta.textContent = taReport.value.length + "자 · AI에는 앞 1,500자까지 반영됩니다";
        applyDashEquipIfEmpty();
        if (typeof activeOpts.onChange === "function") activeOpts.onChange(curDay);
      }
      dashPreviewBox.classList.add("hidden");
      resetOverwriteArm();
    });

    btnApplyAppend.addEventListener("click", function () {
      var curDay = typeof activeOpts.getDay === "function" ? activeOpts.getDay() : null;
      var sc = ensureSiteContext(curDay);
      if (sc) {
        var cur = taReport.value.trim();
        taReport.value = cur ? (taReport.value.replace(/\s+$/, "") + "\n\n" + dashPreviewTa.value) : dashPreviewTa.value;
        sc.dailyReportText = taReport.value;
        reportMeta.textContent = taReport.value.length + "자 · AI에는 앞 1,500자까지 반영됩니다";
        applyDashEquipIfEmpty();
        if (typeof activeOpts.onChange === "function") activeOpts.onChange(curDay);
      }
      dashPreviewBox.classList.add("hidden");
      resetOverwriteArm();
    });

    btnDashFetch.addEventListener("click", async function () {
      if (typeof activeOpts.invoke !== "function") {
        dashStatus.textContent = "오프라인 미리보기에서는 불러올 수 없습니다.";
        if (typeof activeOpts.showToast === "function") {
          activeOpts.showToast("오프라인 미리보기에서는 작업현황 서버를 불러올 수 없습니다.", true);
        }
        return;
      }
      var cfg = typeof activeOpts.getSettings === "function" ? (activeOpts.getSettings() || {}) : {};
      var baseUrl = String(cfg.dashboardUrl || "http://localhost:3000");
      btnDashFetch.disabled = true;
      btnDashFetch.textContent = "불러오는 중…";
      dashStatus.textContent = "";
      resetOverwriteArm();
      try {
        var res = await activeOpts.invoke("fetch_dashboard_day", { baseUrl: baseUrl, date: dateStr });
        var rep = res && res.reportText ? String(res.reportText) : "";
        var crew = res && res.crewSummary ? String(res.crewSummary) : "";
        var combined = rep;
        if (crew) {
          combined = combined ? (combined + "\n\n[투입인원] " + crew) : ("[투입인원] " + crew);
        }
        if (!combined) {
          dashStatus.textContent = "해당 날짜의 작업 내용이 비어 있습니다.";
          dashPreviewBox.classList.add("hidden");
          return;
        }
        pendingDashEquip = res && res.equipMemo ? String(res.equipMemo) : "";
        dashPreviewTa.value = combined;
        dashPreviewBox.classList.remove("hidden");
        dashStatus.textContent = "미리보기를 확인 후 적용 버튼을 누르세요.";
      } catch (err) {
        var errMsg = String(err || "작업현황 불러오기 실패");
        dashStatus.textContent = errMsg;
        dashPreviewBox.classList.add("hidden");
        if (typeof activeOpts.showToast === "function") activeOpts.showToast(errMsg, true);
      } finally {
        btnDashFetch.disabled = false;
        btnDashFetch.textContent = "작업현황 서버에서 불러오기";
      }
    });

    // 1. 당일 작업일보 텍스트
    var reportField = makeEl("label", "field");
    var reportHead = makeEl("div", "worknote-field-head");
    reportHead.appendChild(makeEl("span", "", "당일 작업일보 텍스트 (붙여넣기)"));
    var initialReport = ctxData ? String(ctxData.dailyReportText || "") : "";
    var reportMeta = makeEl(
      "span",
      "worknote-char-meta",
      initialReport.length + "자 · AI에는 앞 1,500자까지 반영됩니다"
    );
    reportHead.appendChild(reportMeta);
    reportField.appendChild(reportHead);

    var taReport = document.createElement("textarea");
    taReport.id = "worknote-daily-report";
    taReport.rows = 8;
    taReport.value = initialReport;
    taReport.placeholder = "금일 작업일보 또는 작업지시 내용을 붙여넣으세요.";
    taReport.addEventListener("input", function () {
      var curDay = typeof activeOpts.getDay === "function" ? activeOpts.getDay() : null;
      var sc = ensureSiteContext(curDay);
      if (sc) {
        sc.dailyReportText = taReport.value;
        reportMeta.textContent = taReport.value.length + "자 · AI에는 앞 1,500자까지 반영됩니다";
        if (typeof activeOpts.onChange === "function") activeOpts.onChange(curDay);
      }
    });
    reportField.appendChild(taReport);
    body.appendChild(reportField);

    // 2. 당일 투입공종/장비 메모
    var equipField = makeEl("label", "field");
    equipField.appendChild(makeEl("span", "", "당일 투입공종/장비 메모"));
    var inpEquip = document.createElement("input");
    inpEquip.id = "worknote-equip-memo";
    inpEquip.type = "text";
    inpEquip.value = ctxData ? String(ctxData.workEquipmentMemo || "") : "";
    inpEquip.placeholder = "예: 25톤 카고크레인, 고소작업대, 용접기";
    inpEquip.addEventListener("input", function () {
      var curDay = typeof activeOpts.getDay === "function" ? activeOpts.getDay() : null;
      var sc = ensureSiteContext(curDay);
      if (sc) {
        sc.workEquipmentMemo = inpEquip.value;
        if (typeof activeOpts.onChange === "function") activeOpts.onChange(curDay);
      }
    });
    equipField.appendChild(inpEquip);
    body.appendChild(equipField);

    // 3. 금일 작업구간 및 내용 (day.tbmLog 가 이미 있을 때만 표시, 부분 객체 생성 금지)
    if (day && day.tbmLog && typeof day.tbmLog === "object") {
      var sectionField = makeEl("label", "field");
      sectionField.appendChild(makeEl("span", "", "금일 작업구간 및 내용 (T.B.M 일지 연동)"));
      var taSection = document.createElement("textarea");
      taSection.id = "worknote-tbm-section";
      taSection.rows = 3;
      taSection.value = String(day.tbmLog.workSection || "");
      taSection.placeholder = "금일 작업구간 및 주요 작업내용";
      taSection.addEventListener("input", function () {
        var curDay = typeof activeOpts.getDay === "function" ? activeOpts.getDay() : null;
        if (curDay && curDay.tbmLog && typeof curDay.tbmLog === "object") {
          curDay.tbmLog.workSection = taSection.value;
          if (typeof activeOpts.onChange === "function") activeOpts.onChange(curDay);
        }
      });
      sectionField.appendChild(taSection);
      body.appendChild(sectionField);
    }

    var hintEl = makeEl(
      "p",
      "worknote-hint",
      "여기 입력한 내용은 교육내용·위험성평가 AI 생성 때 '당일 작업일보·작업구간' 옵션이 켜져 있으면 참고됩니다."
    );
    body.appendChild(hintEl);
    dialog.appendChild(body);

    // Footer
    var footer = makeEl("div", "worknote-footer");
    var btnClose = makeEl("button", "btn-primary", "닫기");
    btnClose.type = "button";
    btnClose.addEventListener("click", function () { close(); });
    footer.appendChild(btnClose);
    dialog.appendChild(footer);

    backdrop.appendChild(dialog);
    backdrop.addEventListener("click", function (e) {
      if (e.target === backdrop) close();
    });
    rootEl.appendChild(backdrop);

    keydownHandler = function (e) {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
        return;
      }
      if (e.key === "Tab") {
        var focusables = dialog.querySelectorAll("button, input, textarea, select, [tabindex]:not([tabindex='-1'])");
        if (!focusables.length) return;
        var first = focusables[0];
        var last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", keydownHandler);

    taReport.focus();
  }

  function syncFromDay(day) {
    if (!isOpen() || !day || !day.siteContext) return;
    var ta = document.getElementById("worknote-daily-report");
    var inp = document.getElementById("worknote-equip-memo");
    if (ta && !String(ta.value || "").trim() && day.siteContext.dailyReportText) {
      ta.value = String(day.siteContext.dailyReportText);
      var meta = document.querySelector("#worknote-root .worknote-char-meta");
      if (meta) {
        meta.textContent = ta.value.length + "자 · AI에는 앞 1,500자까지 반영됩니다";
      }
    }
    if (inp && !String(inp.value || "").trim() && day.siteContext.workEquipmentMemo) {
      inp.value = String(day.siteContext.workEquipmentMemo);
    }
  }

  return {
    open: open,
    close: close,
    isOpen: isOpen,
    syncFromDay: syncFromDay,
    shouldAutoImportDashboard: shouldAutoImportDashboard
  };
});
