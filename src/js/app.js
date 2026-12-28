(function () {
  "use strict";

  var TAB_TITLES = {
    doc1: "① 안전교육일지",
    doc2: "② T.B.M 사진대지",
    doc3: "③ 안전 순회 점검표",
    doc4: "④ 무인 타워크레인 점검일지",
    doc5: "② T.B.M 일지",
    archive: "보관함",
    guide: "사용 가이드",
    "sc-cost": "산업안전보건관리비"
  };

  var APP_MODE_STORAGE_KEY = "dayrep_app_mode";

  function loadSavedAppMode() {
    try {
      var v = localStorage.getItem(APP_MODE_STORAGE_KEY);
      return v ? String(v) : "daily";
    } catch (_) {
      return "daily";
    }
  }

  function saveAppMode(mode) {
    try {
      localStorage.setItem(APP_MODE_STORAGE_KEY, mode ? String(mode) : "daily");
    } catch (_) {}
  }

  var ZOOM_STORAGE_KEY = "dayrep_sheet_zoom";
  var ZOOM_MIN = 50;
  var ZOOM_MAX = 200;
  var ZOOM_STEP = 10;

  function clampZoom(val) {
    var n = Number(val);
    if (!Number.isFinite(n)) return 100;
    n = Math.round(n);
    if (n < ZOOM_MIN) return ZOOM_MIN;
    if (n > ZOOM_MAX) return ZOOM_MAX;
    return n;
  }

  function loadSavedZoom() {
    try {
      var raw = localStorage.getItem(ZOOM_STORAGE_KEY);
      if (raw === null || raw === "") return 100;
      return clampZoom(raw);
    } catch (_) {
      return 100;
    }
  }

  var state = {
    appMode: loadSavedAppMode(),
    lastDailyTab: "doc1",
    activeTab: "doc1",
    currentDate: todayIso(),
    dataDir: "",
    settings: null,
    currentDay: null,
    daysIndex: [],
    stamps: {},
    prevEduContents: "",
    prevRiskRows: [],
    prevRiskDate: "",
    riskLibrary: window.DayrepRiskLibrary ? window.DayrepRiskLibrary.normalizeLibrary(null) : { schemaVersion: 1, entries: [] },
    sheetZoom: loadSavedZoom()
  };

  function isDocTab(tabId) {
    return ["doc1", "doc2", "doc3", "doc4", "doc5"].indexOf(tabId) !== -1;
  }

  function applySheetZoom(pct, persist) {
    state.sheetZoom = clampZoom(pct);
    document.documentElement.style.setProperty("--sheet-zoom", String(state.sheetZoom / 100));
    var resetBtn = document.getElementById("btn-zoom-reset");
    if (resetBtn) {
      resetBtn.textContent = state.sheetZoom + "%";
    }
    if (persist) {
      try {
        localStorage.setItem(ZOOM_STORAGE_KEY, String(state.sheetZoom));
      } catch (_) {}
    }
  }

  function fitSheetWidth() {
    var pane = document.querySelector(".content-pane");
    if (!pane) return;
    var cs = window.getComputedStyle(pane);
    var padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    var avail = pane.clientWidth - padX - 16;
    if (avail <= 0) return;
    var pct = Math.floor((avail / 793.7) * 100);
    applySheetZoom(pct, true);
  }

  var doc1Ctrl = window.DayrepDoc1UI.createDoc1Controller();
  var doc2Ctrl = window.DayrepDoc2UI.createDoc2Controller();
  var doc3Ctrl = window.DayrepDoc3UI.createDoc3Controller();
  var doc4Ctrl = window.DayrepDoc4UI.createDoc4Controller();
  var doc5Ctrl = window.DayrepDoc5UI.createDoc5Controller();
  var archiveCtrl = window.DayrepArchiveUI.createArchiveController();
  var saveTimer = null;
  var libSaveQueue = Promise.resolve();
  var manualRiskTimer = null;
  var manualRiskBaseline = new Set();
  var manualRiskFailNotified = false;

  function setManualRiskBaseline(dayData) {
    var rows = dayData && dayData.tbmLog && Array.isArray(dayData.tbmLog.riskRows)
      ? dayData.tbmLog.riskRows
      : [];
    if (window.DayrepRiskLibrary && typeof window.DayrepRiskLibrary.collectCompleteSignatures === "function") {
      manualRiskBaseline = window.DayrepRiskLibrary.collectCompleteSignatures(rows);
    } else {
      manualRiskBaseline = new Set();
    }
  }

  function flushManualRiskAccumulation() {
    if (manualRiskTimer) {
      clearTimeout(manualRiskTimer);
      manualRiskTimer = null;
    }
    var day = state.currentDay;
    if (!day || !day.tbmLog || !Array.isArray(day.tbmLog.riskRows)) return;
    if (!window.DayrepRiskLibrary || typeof window.DayrepRiskLibrary.diffChangedCompleteRows !== "function") return;
    var diff = window.DayrepRiskLibrary.diffChangedCompleteRows(day.tbmLog.riskRows, manualRiskBaseline);
    if (!diff.changedRows || diff.changedRows.length === 0) return;
    manualRiskBaseline = diff.nextBaseline;
    accumulateRiskLibrary(diff.changedRows, {
      category: String((day.eduLog && day.eduLog.workType) || "").trim(),
      source: "manual",
      quiet: true
    }).then(function (res) {
      if (res && res.error && !manualRiskFailNotified) {
        manualRiskFailNotified = true;
        showToast("라이브러리 자동 저장 실패(서류 저장은 정상): " + String(res.error), true);
      }
    });
  }

  function enqueueRiskLibrarySave(nextLib) {
    var normalized = window.DayrepRiskLibrary
      ? window.DayrepRiskLibrary.normalizeLibrary(nextLib)
      : nextLib;
    state.riskLibrary = normalized;
    var runSave = async function () {
      var invoke = getInvoke();
      if (!invoke) return;
      await invoke("save_risk_library", { library: state.riskLibrary });
    };
    var p = libSaveQueue.then(runSave, runSave);
    libSaveQueue = p.catch(function () {});
    return p;
  }

  async function accumulateRiskLibrary(rows, meta) {
    if (!window.DayrepRiskLibrary) {
      return { added: 0, merged: 0, saved: false };
    }
    meta = meta || {};
    var res = window.DayrepRiskLibrary.addRows(state.riskLibrary, rows, {
      category: meta.category || "",
      source: meta.source || "ai"
    });
    if (res.added === 0 && res.merged === 0) {
      if (meta.source === "manual" && !meta.quiet) {
        showToast("보관하려면 장비·유해위험요인·감소대책을 모두 입력해 주세요.", true);
      }
      return { added: 0, merged: 0, saved: false };
    }
    if (state.currentDay) {
      setManualRiskBaseline(state.currentDay);
    }
    state.riskLibrary = res.library;
    if (window.DayrepSettingsUI && typeof window.DayrepSettingsUI.renderRiskLibrarySection === "function") {
      window.DayrepSettingsUI.renderRiskLibrarySection();
    }
    try {
      await enqueueRiskLibrarySave(state.riskLibrary);
      if (!meta.quiet) {
        showToast(
          "위험성평가 라이브러리에 보관했습니다. (신규 " + res.added + "건, 갱신 " + res.merged + "건)",
          false
        );
      }
      return { added: res.added, merged: res.merged, saved: true };
    } catch (err) {
      console.warn("[risk_library] save failed:", err);
      if (!meta.quiet) {
        showToast("라이브러리 저장 실패: " + String(err), true);
      }
      return { added: res.added, merged: res.merged, saved: false, error: err };
    }
  }

  async function bumpRiskLibraryUsage(ids) {
    if (!window.DayrepRiskLibrary || !Array.isArray(ids) || ids.length === 0) return;
    if (state.currentDay) {
      setManualRiskBaseline(state.currentDay);
    }
    state.riskLibrary = window.DayrepRiskLibrary.bumpUsage(state.riskLibrary, ids);
    if (window.DayrepSettingsUI && typeof window.DayrepSettingsUI.renderRiskLibrarySection === "function") {
      window.DayrepSettingsUI.renderRiskLibrarySection();
    }
    try {
      await enqueueRiskLibrarySave(state.riskLibrary);
    } catch (err) {
      console.warn("[risk_library] bump usage save failed:", err);
    }
  }

  function getInvoke() {
    if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) {
      return window.__TAURI__.core.invoke;
    }
    return null;
  }

  function todayIso() {
    var d = new Date();
    var y = d.getFullYear();
    var m = String(d.getMonth() + 1).padStart(2, "0");
    var day = String(d.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + day;
  }

  function shiftDate(dateStr, deltaDays) {
    var parts = dateStr.split("-").map(Number);
    var dt = new Date(parts[0], parts[1] - 1, parts[2] + deltaDays);
    var y = dt.getFullYear();
    var m = String(dt.getMonth() + 1).padStart(2, "0");
    var day = String(dt.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + day;
  }

  function showToast(msg, isError) {
    var el = document.getElementById("global-toast");
    if (!el) return;
    el.textContent = msg;
    el.className = isError ? "global-toast error" : "global-toast";
  }

  async function persistCurrentDay() {
    var invoke = getInvoke();
    if (!invoke || !state.currentDay) return;
    try {
      await invoke("save_day", {
        date: state.currentDate,
        json: state.currentDay
      });
      var badge = document.getElementById("day-status-badge");
      if (badge) badge.textContent = "저장됨";
      showToast("자동 저장됨 (" + state.currentDate + ")", false);
    } catch (err) {
      showToast("저장 실패: " + String(err), true);
    }
  }

  function scheduleSaveDay(dayData) {
    state.currentDay = dayData;
    var badge = document.getElementById("day-status-badge");
    if (badge) badge.textContent = "수정 중...";
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      saveTimer = null;
      persistCurrentDay();
    }, 1000);
    if (state.activeTab === "doc5") {
      if (manualRiskTimer) clearTimeout(manualRiskTimer);
      manualRiskTimer = setTimeout(function () {
        manualRiskTimer = null;
        flushManualRiskAccumulation();
      }, 10000);
    }
  }

  async function flushPendingSave() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      await persistCurrentDay();
    }
  }

  function openBatchModal(mode) {
    if (!window.DayrepBatchUI) return;
    window.DayrepBatchUI.open({
      mode: mode || "generate",
      invoke: getInvoke(),
      getSettings: function () { return state.settings; },
      getStamps: function () { return state.stamps; },
      getCurrentDate: function () { return state.currentDate; },
      hasPendingEdit: function () { return Boolean(saveTimer); },
      flushPendingSave: flushPendingSave,
      refreshAfterBatch: async function (appliedDates) {
        var invoke = getInvoke();
        if (invoke) {
          try {
            state.daysIndex = await invoke("list_days");
          } catch (_) {}
        }
        if (Array.isArray(appliedDates) && appliedDates.indexOf(state.currentDate) !== -1) {
          await openDate(state.currentDate);
        } else {
          renderActiveView();
        }
      },
      onAccumulateRiskLibrary: accumulateRiskLibrary,
      getRiskLibrary: function () { return state.riskLibrary; },
      onBumpRiskLibraryUsage: bumpRiskLibraryUsage,
      showToast: showToast
    });
  }

  function renderActiveView() {
    var doc1View = document.getElementById("view-doc1");
    var doc2View = document.getElementById("view-doc2");
    var doc3View = document.getElementById("view-doc3");
    var doc4View = document.getElementById("view-doc4");
    var doc5View = document.getElementById("view-doc5");
    var archiveView = document.getElementById("view-archive");
    var guideView = document.getElementById("view-guide");
    var scCostView = document.getElementById("view-sc-cost");
    var extLauncherView = document.getElementById("view-ext-launcher");
    var placeholderView = document.getElementById("view-placeholder");
    var settingsView = document.getElementById("view-settings");

    doc1View.classList.add("hidden");
    doc2View.classList.add("hidden");
    doc3View.classList.add("hidden");
    doc4View.classList.add("hidden");
    doc5View.classList.add("hidden");
    archiveView.classList.add("hidden");
    if (guideView) guideView.classList.add("hidden");
    if (scCostView) scCostView.classList.add("hidden");
    if (extLauncherView) extLauncherView.classList.add("hidden");
    placeholderView.classList.add("hidden");
    settingsView.classList.add("hidden");

    if (state.activeTab === "settings") {
      settingsView.classList.remove("hidden");
    } else if (state.activeTab === "ext-launcher") {
      if (extLauncherView) {
        extLauncherView.classList.remove("hidden");
        if (window.DayrepExtLinks && typeof window.DayrepExtLinks.renderLauncherView === "function") {
          window.DayrepExtLinks.renderLauncherView(state.appMode);
        }
      }
    } else if (state.activeTab === "sc-cost") {
      if (scCostView) scCostView.classList.remove("hidden");
    } else if (state.activeTab === "guide") {
      if (guideView) {
        guideView.classList.remove("hidden");
        if (window.DayrepGuideUI && typeof window.DayrepGuideUI.render === "function") {
          window.DayrepGuideUI.render(guideView, {
            invoke: getInvoke(),
            showToast: showToast
          });
        }
      }
    } else if (state.activeTab === "archive") {
      archiveView.classList.remove("hidden");
      archiveCtrl.render(archiveView, {
        invoke: getInvoke(),
        showToast: showToast,
        onSelectDate: async function (dateStr) {
          await openDate(dateStr);
          switchTab("doc1");
        }
      });
    } else if (state.activeTab === "doc1") {
      doc1View.classList.remove("hidden");
      if (state.currentDay) {
        doc1Ctrl.render(doc1View, {
          invoke: getInvoke(),
          dayData: state.currentDay,
          settings: state.settings,
          stamps: state.stamps,
          prevEduContents: state.prevEduContents || "",
          onDayChange: scheduleSaveDay,
          showToast: showToast
        });
      }
    } else if (state.activeTab === "doc2") {
      doc2View.classList.remove("hidden");
      if (state.currentDay) {
        doc2Ctrl.render(doc2View, {
          invoke: getInvoke(),
          dayData: state.currentDay,
          onDayChange: scheduleSaveDay,
          showToast: showToast
        });
      }
    } else if (state.activeTab === "doc3") {
      doc3View.classList.remove("hidden");
      if (state.currentDay) {
        doc3Ctrl.render(doc3View, {
          invoke: getInvoke(),
          dayData: state.currentDay,
          settings: state.settings,
          stamps: state.stamps,
          onDayChange: scheduleSaveDay,
          showToast: showToast
        });
      }
    } else if (state.activeTab === "doc4") {
      doc4View.classList.remove("hidden");
      if (state.currentDay) {
        doc4Ctrl.render(doc4View, {
          dayData: state.currentDay,
          settings: state.settings,
          stamps: state.stamps,
          onDayChange: scheduleSaveDay
        });
      }
    } else if (state.activeTab === "doc5") {
      doc5View.classList.remove("hidden");
      if (state.currentDay) {
        doc5Ctrl.render(doc5View, {
          invoke: getInvoke(),
          dayData: state.currentDay,
          settings: state.settings,
          stamps: state.stamps,
          onDayChange: scheduleSaveDay,
          onOpenBatch: function () { openBatchModal("generate"); },
          onOpenManage: function () { openBatchModal("manage"); },
          onAccumulateRiskLibrary: accumulateRiskLibrary,
          getRiskLibrary: function () { return state.riskLibrary; },
          onBumpRiskLibraryUsage: bumpRiskLibraryUsage,
          onBeforePrint: flushManualRiskAccumulation,
          prevRiskRows: state.prevRiskRows || [],
          prevRiskDate: state.prevRiskDate || "",
          showToast: showToast
        });
      }
    } else {
      placeholderView.classList.remove("hidden");
      renderPlaceholder();
    }
  }

  function renderPlaceholder() {
    var titleEl = document.getElementById("placeholder-title");
    var descEl = document.getElementById("placeholder-desc");
    if (titleEl) {
      titleEl.textContent = TAB_TITLES[state.activeTab] || "안전서류 도우미";
    }
    if (descEl) {
      descEl.textContent = state.activeTab === "archive"
        ? "보관함 화면은 DR-6 단계에서 구현됩니다."
        : "준비 중입니다. (DR-4~5 단계에서 서류 양식 및 편집 기능이 구현됩니다.)";
    }

    var day = state.currentDay;
    var cfg = window.DayrepCarryover.createDefaultSettings(state.settings);
    document.getElementById("ph-date").textContent = state.currentDate;
    document.getElementById("ph-carried").textContent = day && day.carriedFrom
      ? day.carriedFrom + " 에서 이월됨"
      : "기본값 (신규/기존 저장)";
    document.getElementById("ph-site").textContent = cfg.siteName || "(설정에서 현장명 입력)";

    var sum = 0;
    if (day && day.eduLog && Array.isArray(day.eduLog.categories)) {
      day.eduLog.categories.forEach(function (c) {
        sum += Number(c.count) || 0;
      });
    }
    document.getElementById("ph-headcount").textContent = String(sum) + "명";
  }

  function getSelectedPrintCount() {
    var pd = (state.settings && state.settings.printDocs) || {};
    var keys = ["doc1", "doc2", "doc3", "doc4", "doc5"];
    var cnt = 0;
    keys.forEach(function (k) {
      if (pd[k] !== false) cnt += 1;
    });
    return cnt > 0 ? cnt : 5;
  }

  function updatePrintButtonLabel() {
    var btn = document.getElementById("btn-print-all");
    if (btn) {
      btn.textContent = getSelectedPrintCount() + "종 일괄 인쇄";
    }
  }

  var TBM_SUB_STORAGE_KEY = "dayrep_tbm_sub";

  function loadSavedTbmSub() {
    try {
      var v = localStorage.getItem(TBM_SUB_STORAGE_KEY);
      if (v === "doc2" || v === "doc5") return v;
    } catch (e) {
      // ignore storage errors
    }
    return "doc5";
  }

  function saveTbmSub(subId) {
    if (subId !== "doc2" && subId !== "doc5") return;
    try {
      localStorage.setItem(TBM_SUB_STORAGE_KEY, subId);
    } catch (e) {
      // ignore storage errors
    }
  }

  function renderTbmSwitch(tabId) {
    var box = document.getElementById("tbm-switch");
    if (!box) return;
    if (tabId !== "doc2" && tabId !== "doc5") {
      box.classList.add("hidden");
      box.textContent = "";
      return;
    }
    box.classList.remove("hidden");
    box.textContent = "";
    var tabs = [
      { id: "doc5", label: "T.B.M 일지" },
      { id: "doc2", label: "사진대지" }
    ];
    tabs.forEach(function (item) {
      var isActive = tabId === item.id;
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tbm-switch-btn" + (isActive ? " active" : "");
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", isActive ? "true" : "false");
      btn.setAttribute("data-tbm-sub", item.id);
      btn.textContent = item.label;
      btn.addEventListener("click", function () {
        saveTbmSub(item.id);
        switchTab(item.id);
      });
      box.appendChild(btn);
    });
  }

  function applyAppModeUI(mode) {
    var isDaily = mode === "daily";
    var isPeriodic = mode === "periodic";
    document.querySelectorAll(".app-mode-btn").forEach(function (btn) {
      var active = btn.getAttribute("data-mode") === mode;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    var quickBox = document.getElementById("sidebar-quick");
    if (quickBox) quickBox.classList.toggle("hidden", !isDaily);
    document.querySelectorAll("[data-mode-group=\"daily\"]").forEach(function (el) {
      el.classList.toggle("hidden", !isDaily);
    });
    document.querySelectorAll("[data-mode-group=\"periodic\"]").forEach(function (el) {
      el.classList.toggle("hidden", !isPeriodic);
    });
    var dateControls = document.getElementById("date-controls");
    if (dateControls) dateControls.classList.toggle("hidden", !isDaily);
    var exportBtn = document.getElementById("btn-export-pdf");
    if (exportBtn) exportBtn.classList.toggle("hidden", !isDaily);
    var printAllBtn = document.getElementById("btn-print-all");
    if (printAllBtn) printAllBtn.classList.toggle("hidden", !isDaily);
    var statusBadge = document.getElementById("day-status-badge");
    if (statusBadge) statusBadge.classList.toggle("hidden", !isDaily);
  }

  function setAppMode(mode, options) {
    var nextMode = mode ? String(mode) : "daily";
    if (
      nextMode !== "daily" &&
      nextMode !== "periodic" &&
      window.DayrepExtLinks &&
      typeof window.DayrepExtLinks.isLoaded === "function" &&
      window.DayrepExtLinks.isLoaded() &&
      typeof window.DayrepExtLinks.hasTab === "function" &&
      !window.DayrepExtLinks.hasTab(nextMode)
    ) {
      nextMode = "daily";
    }
    var prevMode = state.appMode;
    if (prevMode === "daily" && nextMode !== "daily") {
      if (isDocTab(state.activeTab) || state.activeTab === "archive") {
        state.lastDailyTab = state.activeTab;
      }
    }
    state.appMode = nextMode;
    if (!options || options.persist !== false) {
      saveAppMode(nextMode);
    }
    applyAppModeUI(nextMode);
    if (window.DayrepExtLinks && typeof window.DayrepExtLinks.setActiveMode === "function") {
      window.DayrepExtLinks.setActiveMode(nextMode);
    }
    if (nextMode === "periodic") {
      switchTab("sc-cost");
    } else if (nextMode === "daily") {
      switchTab(state.lastDailyTab || "doc1");
    } else {
      switchTab("ext-launcher");
    }
  }

  var periodicImportArmed = false;

  async function refreshPeriodicStatus() {
    var statusEl = document.getElementById("sc-storage-status");
    var actionsEl = document.getElementById("sc-import-actions");
    var btnEl = document.getElementById("btn-sc-import");
    var hintEl = document.getElementById("sc-import-hint");
    if (!statusEl) return;

    periodicImportArmed = false;
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = "기존 SafetyCash 데이터 가져오기";
    }

    var invoke = getInvoke();
    if (!invoke) {
      statusEl.textContent = "주기별 저장소: Tauri 런타임 없음";
      if (actionsEl) actionsEl.classList.add("hidden");
      return;
    }

    try {
      var res = await invoke("periodic_status");
      if (res && res.ready) {
        statusEl.textContent = "주기별 저장소: 준비됨 · 현장 " + Number(res.siteCount || 0) + " · 월 " + Number(res.monthCount || 0);
      } else {
        statusEl.textContent = "주기별 저장소: 아직 만들어지지 않았습니다";
      }
      var canImport = !!(res && res.importSourceFound && Number(res.siteCount || 0) === 0);
      if (actionsEl) actionsEl.classList.toggle("hidden", !canImport);
      if (hintEl && canImport) {
        hintEl.textContent = res.importSourcePath ? ("원본: " + res.importSourcePath) : "";
      }
    } catch (err) {
      statusEl.textContent = "주기별 저장소 상태 조회 실패: " + String(err);
      if (actionsEl) actionsEl.classList.add("hidden");
    }
  }

  async function handlePeriodicImportClick() {
    var btnEl = document.getElementById("btn-sc-import");
    var resultEl = document.getElementById("sc-import-result");
    if (!btnEl) return;

    if (!periodicImportArmed) {
      periodicImportArmed = true;
      btnEl.textContent = "원본은 그대로 두고 복사합니다 — 다시 눌러 시작";
      return;
    }

    var invoke = getInvoke();
    if (!invoke) {
      showToast("Tauri 런타임이 필요합니다.", true);
      return;
    }

    periodicImportArmed = false;
    btnEl.disabled = true;
    btnEl.textContent = "가져오는 중...";
    try {
      var r = await invoke("periodic_import_safetycash");
      if (resultEl) {
        resultEl.textContent = "가져오기 완료: 현장 " + r.sites + " · 월 " + r.months + " · 항목 " + r.items + " · 사진 " + r.photos + " · 파일 " + r.files + "개 (경로 보정 " + r.rewrittenPaths + "건)";
        resultEl.classList.remove("hidden");
      }
      showToast("기존 SafetyCash 데이터를 가져왔습니다.", false);
      await refreshPeriodicStatus();
      if (window.scCost && typeof window.scCost.refresh === "function") {
        await window.scCost.refresh();
      }
    } catch (err) {
      btnEl.disabled = false;
      btnEl.textContent = "기존 SafetyCash 데이터 가져오기";
      showToast("가져오기 실패: " + String(err), true);
    }
  }

  function switchTab(tabId) {
    if (state.activeTab === "doc5" && tabId !== "doc5") {
      flushManualRiskAccumulation();
    }
    if (state.activeTab === "sc-cost" && tabId !== "sc-cost") {
      if (window.scCost && typeof window.scCost.flush === "function") {
        window.scCost.flush();
      }
    }
    if (isDocTab(tabId) || tabId === "archive") {
      state.lastDailyTab = tabId;
    }
    state.activeTab = tabId;
    document.querySelectorAll(".nav-item").forEach(function (btn) {
      var dataTabs = btn.getAttribute("data-tabs");
      var isActive = dataTabs
        ? dataTabs.split(/\s+/).indexOf(tabId) !== -1
        : btn.getAttribute("data-tab") === tabId;
      btn.classList.toggle("active", isActive);
    });
    var zoomBox = document.getElementById("zoom-controls");
    if (zoomBox) {
      zoomBox.classList.toggle("hidden", !isDocTab(tabId));
    }
    renderActiveView();
    renderTbmSwitch(tabId);
    if (tabId === "sc-cost") {
      refreshPeriodicStatus();
      if (window.scCost && typeof window.scCost.init === "function") {
        window.scCost.init();
      }
    }
  }

  async function loadStampsCache(invoke) {
    if (!invoke) return;
    var slots = ["staff", "director", "chief", "crane_staff"];
    var map = {};
    for (var i = 0; i < slots.length; i++) {
      try {
        var res = await invoke("read_stamp", { slot: slots[i] });
        if (res && res.base64) map[slots[i]] = res;
      } catch (e) {
        // ignore missing stamp
      }
    }
    state.stamps = map;
  }

  var dashAutoInFlightDate = "";
  var dashAutoLastFailedDate = "";
  var dashAutoErrorToastShown = false;

  function maybeAutoImportDashboard(dateStr) {
    var invoke = getInvoke();
    if (!invoke || !window.DayrepWorkNote || !window.DayrepWorkNote.shouldAutoImportDashboard) return;
    var cfg = state.settings || {};
    var baseUrl = String(cfg.dashboardUrl || "http://localhost:3000").trim().replace(/\/+$/, "");
    if (!window.DayrepWorkNote.shouldAutoImportDashboard({
      enabled: cfg.dashboardAutoImport === true,
      dateStr: dateStr,
      todayStr: todayIso(),
      dayData: state.currentDay,
      dashboardUrl: baseUrl
    })) {
      return;
    }
    if (dashAutoInFlightDate === dateStr || dashAutoLastFailedDate === dateStr) return;
    dashAutoInFlightDate = dateStr;
    (async function () {
      try {
        var res = await invoke("fetch_dashboard_day", { baseUrl: baseUrl, date: dateStr });
        if (state.currentDate !== dateStr || !state.currentDay) return;
        var scPrev = state.currentDay.siteContext;
        if (scPrev && String(scPrev.dailyReportText || "").trim()) return;
        var rep = res && res.reportText ? String(res.reportText) : "";
        var crew = res && res.crewSummary ? String(res.crewSummary) : "";
        var combined = rep;
        if (crew) {
          combined = combined ? (combined + "\n\n[투입인원] " + crew) : ("[투입인원] " + crew);
        }
        if (!combined.trim()) return;
        if (!state.currentDay.siteContext || typeof state.currentDay.siteContext !== "object") {
          state.currentDay.siteContext = { dailyReportText: "", workEquipmentMemo: "", aiNote: "" };
        }
        state.currentDay.siteContext.dailyReportText = combined;
        if (!String(state.currentDay.siteContext.workEquipmentMemo || "").trim() && res && res.equipMemo) {
          state.currentDay.siteContext.workEquipmentMemo = String(res.equipMemo);
        }
        state.currentDay.siteContext.dashAutoDate = dateStr;
        scheduleSaveDay(state.currentDay);
        if (window.DayrepWorkNote.isOpen() && window.DayrepWorkNote.syncFromDay) {
          window.DayrepWorkNote.syncFromDay(state.currentDay);
        }
        renderActiveView();
        showToast("작업현황 서버에서 오늘 작업을 불러왔습니다", false);
      } catch (_) {
        dashAutoLastFailedDate = dateStr;
        if (!dashAutoErrorToastShown) {
          dashAutoErrorToastShown = true;
          showToast("작업현황 서버에 연결하지 못해 자동 불러오기를 건너뜁니다", true);
        }
      } finally {
        if (dashAutoInFlightDate === dateStr) {
          dashAutoInFlightDate = "";
        }
      }
    })();
  }

  async function openDate(dateStr) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return;
    if (dashAutoLastFailedDate && dashAutoLastFailedDate !== dateStr) {
      dashAutoLastFailedDate = "";
    }
    if (window.DayrepWorkNote && window.DayrepWorkNote.isOpen()) {
      window.DayrepWorkNote.close({ silent: true });
    }
    flushManualRiskAccumulation();
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      await persistCurrentDay();
    }

    state.currentDate = dateStr;
    doc2Ctrl.resetDateCache();
    var picker = document.getElementById("date-picker");
    if (picker) picker.value = dateStr;

    var badge = document.getElementById("day-status-badge");
    var invoke = getInvoke();
    if (!invoke) {
      state.currentDay = window.DayrepCarryover.buildDayFromCarryover(dateStr, null, state.settings);
      setManualRiskBaseline(state.currentDay);
      if (badge) badge.textContent = "오프라인 미리보기";
      renderActiveView();
      return;
    }

    try {
      state.daysIndex = await invoke("list_days");
      var exists = state.daysIndex.some(function (item) {
        return item.date === dateStr;
      });

      state.prevRiskRows = [];
      state.prevRiskDate = "";

      if (exists) {
        state.currentDay = await invoke("load_day", { date: dateStr });
        var prevForCtx = window.DayrepCarryover.findNearestPreviousDate(dateStr, state.daysIndex);
        var prevDataForRepair = null;
        if (prevForCtx) {
          try {
            var pData = await invoke("load_day", { date: prevForCtx });
            prevDataForRepair = pData;
            state.prevEduContents = pData && pData.eduLog ? (pData.eduLog.contents || "") : "";
            state.prevRiskDate = prevForCtx;
            state.prevRiskRows = window.DayrepRiskLibrary ? window.DayrepRiskLibrary.pickPrevRiskRows(pData, 8) : [];
          } catch (e) {
            state.prevEduContents = "";
            state.prevRiskRows = [];
            state.prevRiskDate = "";
          }
        } else {
          state.prevEduContents = "";
        }

        var tpl = window.DayrepCarryover.buildDayFromCarryover(dateStr, prevDataForRepair, state.settings);
        var repairResult = window.DayrepCarryover.fillMissingDaySections(state.currentDay, tpl);
        state.currentDay = repairResult.day;
        if (repairResult.filled && repairResult.filled.length > 0) {
          scheduleSaveDay(state.currentDay);
          showToast("빠진 서류 항목을 전일 기준으로 복구했습니다", false);
        }

        if (badge) badge.textContent = "저장된 날짜";
      } else {
        var prevDate = window.DayrepCarryover.findNearestPreviousDate(dateStr, state.daysIndex);
        var prevData = null;
        if (prevDate) {
          try {
            prevData = await invoke("load_day", { date: prevDate });
          } catch (e) {
            prevData = null;
          }
        }
        state.prevEduContents = prevData && prevData.eduLog ? (prevData.eduLog.contents || "") : "";
        state.prevRiskDate = prevDate || "";
        state.prevRiskRows = (prevData && window.DayrepRiskLibrary) ? window.DayrepRiskLibrary.pickPrevRiskRows(prevData, 8) : [];
        state.currentDay = window.DayrepCarryover.buildDayFromCarryover(
          dateStr,
          prevData,
          state.settings
        );
        if (badge) {
          badge.textContent = prevDate ? ("전일(" + prevDate + ") 이월") : "새 날짜";
        }
      }
      setManualRiskBaseline(state.currentDay);
      renderActiveView();
      maybeAutoImportDashboard(dateStr);
    } catch (err) {
      showToast("날짜 불러오기 실패: " + String(err), true);
    }
  }

  async function loadInitialState() {
    var invoke = getInvoke();
    if (!invoke) {
      state.settings = window.DayrepCarryover.createDefaultSettings({});
      updatePrintButtonLabel();
      window.DayrepSettingsUI.renderSettingsForm(state.settings, "Tauri 런타임 없음");
      await openDate(state.currentDate);
      return;
    }

    try {
      state.dataDir = await invoke("get_data_dir");
      var rawSettings = await invoke("load_settings");
      state.settings = window.DayrepCarryover.createDefaultSettings(rawSettings);
      var maskedSecrets = {};
      try {
        maskedSecrets = await invoke("load_secrets_masked");
      } catch (e) {
        maskedSecrets = {};
      }

      var sidebarDir = document.getElementById("sidebar-data-dir");
      if (sidebarDir) sidebarDir.textContent = state.dataDir;

      await loadStampsCache(invoke);
      try {
        var rawLib = await invoke("load_risk_library");
        state.riskLibrary = window.DayrepRiskLibrary
          ? window.DayrepRiskLibrary.normalizeLibrary(rawLib)
          : rawLib;
      } catch (libErr) {
        console.warn("[risk_library] load failed:", libErr);
        state.riskLibrary = window.DayrepRiskLibrary
          ? window.DayrepRiskLibrary.normalizeLibrary(null)
          : { schemaVersion: 1, entries: [] };
      }
      updatePrintButtonLabel();
      window.DayrepSettingsUI.renderSettingsForm(state.settings, state.dataDir, maskedSecrets);
      if (window.DayrepSettingsUI && typeof window.DayrepSettingsUI.renderRiskLibrarySection === "function") {
        window.DayrepSettingsUI.renderRiskLibrarySection();
      }
      await window.DayrepSettingsUI.renderStampGrid(invoke, showToast);
      await openDate(state.currentDate);
      showToast("준비 완료", false);
    } catch (err) {
      showToast("초기화 오류: " + String(err), true);
    }
  }

  document.addEventListener("DOMContentLoaded", function () {
    var invoke = getInvoke();
    if (window.DayrepExtLinks && typeof window.DayrepExtLinks.init === "function") {
      window.DayrepExtLinks.init({
        invoke: invoke,
        showToast: showToast,
        onModeSelect: function (modeId) {
          setAppMode(modeId);
        },
        onTabsChanged: function () {
          if (state.appMode !== "daily" && state.appMode !== "periodic") {
            if (!window.DayrepExtLinks.hasTab(state.appMode)) {
              setAppMode("daily");
            } else {
              applyAppModeUI(state.appMode);
              if (state.activeTab === "ext-launcher") {
                window.DayrepExtLinks.renderLauncherView(state.appMode);
              }
            }
          }
        }
      });
    }

    document.querySelectorAll(".app-mode-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        setAppMode(btn.getAttribute("data-mode"));
      });
    });

    var scImportBtn = document.getElementById("btn-sc-import");
    if (scImportBtn) {
      scImportBtn.addEventListener("click", handlePeriodicImportClick);
    }

    document.querySelectorAll(".nav-item").forEach(function (btn) {
      btn.addEventListener("click", function () {
        if (btn.getAttribute("data-tabs")) {
          switchTab(loadSavedTbmSub());
        } else {
          switchTab(btn.getAttribute("data-tab"));
        }
      });
    });

    var picker = document.getElementById("date-picker");
    if (picker) {
      picker.addEventListener("change", function () {
        if (picker.value) openDate(picker.value);
      });
    }

    document.getElementById("btn-prev-day").addEventListener("click", function () {
      openDate(shiftDate(state.currentDate, -1));
    });
    document.getElementById("btn-next-day").addEventListener("click", function () {
      openDate(shiftDate(state.currentDate, 1));
    });
    document.getElementById("btn-today").addEventListener("click", function () {
      openDate(todayIso());
    });
    document.getElementById("btn-sidebar-today").addEventListener("click", function () {
      openDate(todayIso());
    });
    var btnWorknote = document.getElementById("btn-sidebar-worknote");
    if (btnWorknote && window.DayrepWorkNote) {
      btnWorknote.addEventListener("click", function () {
        window.DayrepWorkNote.open({
          date: state.currentDate,
          invoke: getInvoke(),
          getSettings: function () { return state.settings; },
          getDay: function () { return state.currentDay; },
          onChange: scheduleSaveDay,
          onClose: renderActiveView,
          showToast: showToast
        });
      });
    }

    async function runBackupIfConfigured(dirOverride) {
      var invoke = getInvoke();
      var backupDir = dirOverride !== undefined
        ? dirOverride
        : (state.settings && state.settings.backupDir ? state.settings.backupDir : "");
      if (!invoke || !backupDir) return;
      try {
        await invoke("backup_day", {
          date: state.currentDate,
          backupDir: backupDir
        });
      } catch (err) {
        showToast("추가 백업 폴더 복사 실패 (본 저장은 완료됨): " + String(err), true);
      }
    }

    document.getElementById("btn-export-pdf").addEventListener("click", async function () {
      var invoke = getInvoke();
      if (!state.currentDay) return;
      flushManualRiskAccumulation();
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      await persistCurrentDay();

      if (!invoke) {
        showToast("Tauri 환경이 아니어서 시스템 인쇄(Ctrl+P)를 실행합니다.", false);
        await window.DayrepExport.printAllFive({
          invoke: null,
          dayData: state.currentDay,
          settings: state.settings,
          stamps: state.stamps
        });
        return;
      }

      try {
        var docCnt = getSelectedPrintCount();
        showToast(docCnt + "장 PDF 생성 중...", false);
        var html = await window.DayrepExport.buildBundleHtml({
          invoke: invoke,
          dayData: state.currentDay,
          settings: state.settings,
          stamps: state.stamps
        });
        var savedPath = await invoke("export_pdf", {
          date: state.currentDate,
          html: html
        });
        showToast("PDF 저장 완료: " + savedPath, false);
        await runBackupIfConfigured();
      } catch (err) {
        showToast("PDF 생성 실패(" + String(err) + ") → 시스템 인쇄 창을 엽니다.", true);
        await window.DayrepExport.printAllFive({
          invoke: invoke,
          dayData: state.currentDay,
          settings: state.settings,
          stamps: state.stamps
        });
      }
    });

    document.getElementById("btn-print-all").addEventListener("click", async function () {
      if (!state.currentDay) return;
      flushManualRiskAccumulation();
      await window.DayrepExport.printAllFive({
        invoke: getInvoke(),
        dayData: state.currentDay,
        settings: state.settings,
        stamps: state.stamps
      });
    });

    window.DayrepSettingsUI.bindSettingsEvents({
      invoke: invoke,
      getSettings: function () {
        return state.settings;
      },
      setSettings: function (next) {
        state.settings = next;
        updatePrintButtonLabel();
      },
      onSaved: async function () {
        updatePrintButtonLabel();
        await loadStampsCache(invoke);
        await openDate(state.currentDate);
      },
      onDataDirChanged: async function () {
        await loadInitialState();
        showToast("데이터 폴더가 변경되었습니다.", false);
      },
      onRunBackupNow: async function (backupDir) {
        if (!backupDir) {
          showToast("추가 백업 폴더를 먼저 선택해 주세요.", true);
          return;
        }
        await persistCurrentDay();
        try {
          var dst = await invoke("backup_day", {
            date: state.currentDate,
            backupDir: backupDir
          });
          showToast("백업 완료: " + dst, false);
        } catch (err) {
          showToast("백업 실패: " + String(err), true);
        }
      },
      getRiskLibrary: function () {
        return state.riskLibrary;
      },
      onSaveRiskLibrary: async function (nextLib) {
        await enqueueRiskLibrarySave(nextLib);
        if (window.DayrepSettingsUI && typeof window.DayrepSettingsUI.renderRiskLibrarySection === "function") {
          window.DayrepSettingsUI.renderRiskLibrarySection();
        }
      },
      showToast: showToast
    });

    document.addEventListener("paste", function (e) {
      if (state.activeTab === "doc2") {
        doc2Ctrl.handlePaste(e);
      }
    });

    function extractGuideSummary() {
      if (window.DayrepGuideUI && Array.isArray(window.DayrepGuideUI.GUIDE_SECTIONS)) {
        var lines = [];
        window.DayrepGuideUI.GUIDE_SECTIONS.forEach(function (sec) {
          if (sec.title) lines.push("[" + sec.title + "]");
          (sec.subsections || []).forEach(function (sub) {
            if (sub.title) lines.push("- " + sub.title);
            (sub.blocks || []).forEach(function (blk) {
              if (Array.isArray(blk.items)) {
                blk.items.forEach(function (item) {
                  lines.push("  * " + String(item).replace(/\*\*/g, ""));
                });
              }
            });
          });
        });
        return lines.join("\n");
      }
      return "건설현장 일일 안전서류 앱 사용 가이드 요약";
    }

    // ===== 도우미(DR-120): 확장 작업 실행 =====
    function waitForVisibleElement(id, ms) {
      return new Promise(function (resolve) {
        var started = Date.now();
        (function poll() {
          var el = document.getElementById(id);
          if (el && !el.classList.contains("hidden") && !el.disabled) { resolve(el); return; }
          if (Date.now() - started >= ms) { resolve(null); return; }
          setTimeout(poll, 100);
        })();
      });
    }

    async function assistantNavigate(a) {
      if (a.date) {
        await openDate(a.date);
      }
      if (a.tab) {
        if (a.tab === "sc-cost") {
          setAppMode("periodic");
        } else {
          setAppMode("daily");
          switchTab(a.tab);
        }
      }
    }

    async function assistantExport(kind) {
      var map = { pdf: "btn-export-pdf", print_all: "btn-print-all", sc_pdf: "btn-sc-export-pdf", sc_xlsx: "btn-sc-export-xlsx" };
      var id = map[kind];
      if (!id) throw new Error("지원하지 않는 내보내기입니다.");
      if (kind.indexOf("sc_") === 0) {
        if (state.appMode !== "periodic") setAppMode("periodic");
      } else if (state.appMode !== "daily") {
        setAppMode("daily");
      }
      var el = await waitForVisibleElement(id, 2500);
      if (!el) throw new Error("해당 버튼을 사용할 수 없는 상태입니다(현장·월 선택 여부를 확인하세요).");
      el.click();
    }

    async function assistantScOp(a) {
      var sc = window.scCost && typeof window.scCost.getAssistantContext === "function" ? window.scCost.getAssistantContext() : null;
      if (!sc || !sc.monthId || typeof window.scApi !== "function") {
        throw new Error("산업안전관리비 현장·월이 선택되어 있지 않습니다.");
      }
      var base = "/api/months/" + sc.monthId + "/items";
      var fields = ["category", "used_date", "description", "qty", "unit_price", "amount"];
      if (a.op === "sc_item_add") {
        var body = {};
        fields.forEach(function (k) { if (a[k] !== undefined) body[k] = a[k]; });
        await window.scApi("POST", base, body);
      } else if (a.op === "sc_item_update") {
        var cur = null;
        sc.items.forEach(function (it) { if (Number(it.id) === a.id) cur = it; });
        if (!cur) throw new Error("항목 #" + a.id + " 을(를) 찾을 수 없습니다.");
        var merged = {};
        fields.forEach(function (k) { merged[k] = a[k] !== undefined ? a[k] : cur[k]; });
        await window.scApi("PUT", base + "/" + a.id, merged);
      } else if (a.op === "sc_item_delete") {
        await window.scApi("DELETE", base + "/" + a.id);
      }
    }

    var ASSISTANT_PHASE = { set: 0, sc_item_add: 1, sc_item_update: 1, sc_item_delete: 1, navigate: 2, export: 3 };

    async function runAssistantActions(actions) {
      var core = window.DayrepAssistantCore;
      var list = (Array.isArray(actions) ? actions : []).map(function (a, i) { return { a: a, i: i }; });
      list.sort(function (x, y) {
        var d = (ASSISTANT_PHASE[x.a.op] || 0) - (ASSISTANT_PHASE[y.a.op] || 0);
        return d !== 0 ? d : x.i - y.i;
      });
      var results = new Array(list.length);
      var dayChanged = false;
      var scChanged = false;
      for (var k = 0; k < list.length; k++) {
        var act = list[k].a;
        var slot = list[k].i;
        try {
          if (act.op === "set") {
            if (!state.currentDay) throw new Error("서류 데이터가 없습니다.");
            var r = core.applySetAction(state.currentDay, act);
            if (!r.ok) throw new Error(r.error);
            results[slot] = { ok: true, before: r.before };
            dayChanged = true;
          } else if (act.op === "navigate") {
            if (dayChanged) { scheduleSaveDay(state.currentDay); dayChanged = false; }
            await assistantNavigate(act);
            results[slot] = { ok: true };
          } else if (act.op === "export") {
            await assistantExport(act.kind);
            results[slot] = { ok: true };
          } else {
            await assistantScOp(act);
            scChanged = true;
            results[slot] = { ok: true };
          }
        } catch (err) {
          results[slot] = { ok: false, error: String((err && err.message) || err) };
        }
      }
      if (dayChanged) {
        scheduleSaveDay(state.currentDay);
        renderActiveView();
      }
      if (scChanged && window.scCost && typeof window.scCost.reloadMonth === "function") {
        try { await window.scCost.reloadMonth(); } catch (_) {}
      }
      return results;
    }

    function revertAssistantActions(actions, results) {
      var core = window.DayrepAssistantCore;
      if (!state.currentDay) return false;
      var any = false;
      for (var i = actions.length - 1; i >= 0; i--) {
        var a = actions[i];
        var r = results && results[i];
        if (a.op === "set" && r && r.ok) {
          if (core.revertSetAction(state.currentDay, a, r.before)) any = true;
        }
      }
      if (any) {
        scheduleSaveDay(state.currentDay);
        renderActiveView();
      }
      return any;
    }

    if (window.DayrepAssistant && typeof window.DayrepAssistant.init === "function") {
      window.DayrepAssistant.init({
        invoke: getInvoke(),
        getSettings: function () { return state.settings; },
        showToast: showToast,
        getState: function () {
          return {
            tab: state.activeTab,
            date: state.currentDate,
            day: state.currentDay
          };
        },
        guideText: extractGuideSummary(),
        getExtraContext: function () {
          if (!window.scCost || typeof window.scCost.getAssistantContext !== "function") return "";
          var c = window.scCost.getAssistantContext();
          return c ? c.text : "";
        },
        getScItems: function () {
          if (!window.scCost || typeof window.scCost.getAssistantContext !== "function") return [];
          var c = window.scCost.getAssistantContext();
          return c && Array.isArray(c.items) ? c.items : [];
        },
        runActions: runAssistantActions,
        revertActions: revertAssistantActions,
        applyEdit: function (target, value) {
          if (!state.currentDay) return false;
          var day = state.currentDay;
          if (target === "edu_contents") {
            if (!day.eduLog) day.eduLog = {};
            day.eduLog.contentsBackup = day.eduLog.contents || "";
            day.eduLog.contents = value;
          } else if (target === "work_section") {
            if (!day.tbmLog) day.tbmLog = {};
            day.tbmLog.workSection = value;
          } else if (target === "risk_rows") {
            if (!day.tbmLog) day.tbmLog = {};
            day.tbmLog.riskRowsBackup = Array.isArray(day.tbmLog.riskRows)
              ? day.tbmLog.riskRows.map(function (r) { return Object.assign({}, r); })
              : [];
            day.tbmLog.riskRows = value.map(function (r) {
              return {
                item: r.item || "",
                hazard: r.hazard || "",
                type: r.type || "",
                level: r.level || "중",
                measure: r.measure || ""
              };
            });
          } else {
            return false;
          }
          scheduleSaveDay(day);
          renderActiveView();
          return true;
        }
      });
    }

    document.addEventListener("visibilitychange", function () {
      if (document.hidden) {
        flushManualRiskAccumulation();
      }
    });
    window.addEventListener("beforeunload", function () {
      flushManualRiskAccumulation();
    });

    applySheetZoom(state.sheetZoom, false);
    var zoomBoxInit = document.getElementById("zoom-controls");
    if (zoomBoxInit) zoomBoxInit.classList.toggle("hidden", !isDocTab(state.activeTab));

    var btnZoomOut = document.getElementById("btn-zoom-out");
    if (btnZoomOut) {
      btnZoomOut.addEventListener("click", function () {
        applySheetZoom(state.sheetZoom - ZOOM_STEP, true);
      });
    }
    var btnZoomIn = document.getElementById("btn-zoom-in");
    if (btnZoomIn) {
      btnZoomIn.addEventListener("click", function () {
        applySheetZoom(state.sheetZoom + ZOOM_STEP, true);
      });
    }
    var btnZoomReset = document.getElementById("btn-zoom-reset");
    if (btnZoomReset) {
      btnZoomReset.addEventListener("click", function () {
        applySheetZoom(100, true);
      });
    }
    var btnZoomFit = document.getElementById("btn-zoom-fit");
    if (btnZoomFit) {
      btnZoomFit.addEventListener("click", fitSheetWidth);
    }

    var contentPane = document.querySelector(".content-pane");
    if (contentPane) {
      contentPane.addEventListener(
        "wheel",
        function (e) {
          if (!e.ctrlKey) return;
          if (!isDocTab(state.activeTab)) return;
          e.preventDefault();
          var delta = e.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP;
          applySheetZoom(state.sheetZoom + delta, true);
        },
        { passive: false }
      );
    }

    window.addEventListener("focus", async function () {
      var invoke = getInvoke();
      if (!invoke || !state.currentDate || !state.currentDay) return;
      if (saveTimer !== null) {
        showToast("외부 변경 감지(편집 중이라 자동 반영 생략)", false);
        return;
      }
      var isSaved = Array.isArray(state.daysIndex) && state.daysIndex.some(function (item) {
        return item.date === state.currentDate;
      });
      if (!isSaved) return;

      try {
        var fresh = await invoke("load_day", { date: state.currentDate });
        if (fresh) {
          var prevDate = window.DayrepCarryover.findNearestPreviousDate(state.currentDate, state.daysIndex);
          var prevData = null;
          if (prevDate) {
            try {
              prevData = await invoke("load_day", { date: prevDate });
            } catch (_) {}
          }
          var tpl = window.DayrepCarryover.buildDayFromCarryover(state.currentDate, prevData, state.settings);
          var repairResult = window.DayrepCarryover.fillMissingDaySections(fresh, tpl);
          fresh = repairResult.day;
          var changed = (repairResult.filled && repairResult.filled.length > 0) || JSON.stringify(fresh) !== JSON.stringify(state.currentDay);
          if (changed) {
            state.currentDay = fresh;
            setManualRiskBaseline(state.currentDay);
            renderActiveView();
            if (repairResult.filled && repairResult.filled.length > 0) {
              scheduleSaveDay(state.currentDay);
              showToast("빠진 서류 항목을 전일 기준으로 복구했습니다", false);
            } else {
              showToast("외부 변경이 반영되었습니다.", false);
            }
          }
        }
      } catch (e) {
        // ignore focus refresh failure
      }
    });

    applyAppModeUI(state.appMode);
    if (state.appMode === "periodic") {
      switchTab("sc-cost");
    }

    loadInitialState();
  });
})();
