(function (global) {
  "use strict";

  var MAX_FILE_BYTES = 20 * 1024 * 1024;
  var MAX_PDF_BYTES = 50 * 1024 * 1024;
  var ALLOWED_EXT_RE = /\.(jpe?g|png|webp|bmp|pdf)$/i;
  var VISION_ENGINES = ["gemini", "openrouter", "opencode", "lmstudio", "openai_compat"];
  var KEY_REQUIRED_ENGINES = ["gemini", "openrouter", "opencode"];

  var CATEGORIES = [
    [1, "1. 안전관리자 임금 등"],
    [2, "2. 안전시설비 등"],
    [3, "3. 개인보호구·안전장구"],
    [4, "4. 안전진단비 등"],
    [5, "5. 안전보건교육·행사비"],
    [6, "6. 근로자 건강장해 예방비"],
    [7, "7. 건설재해예방 기술지도비"],
    [8, "8. 본사사용비"],
    [9, "9. 위험성 평가 소요비용"]
  ];

  function buildPdfPageSafeFileName(fileName, page) {
    var stem = String(fileName || "document")
      .replace(/\.[^.\/\\]+$/, "")
      .replace(/[^a-zA-Z0-9가-힣_-]+/g, "_")
      .replace(/^_+|_+$/g, "");
    if (!stem) stem = "document";
    return stem + "_p" + String(page || 1) + ".png";
  }

  function validateAiImageFile(file) {
    if (!file || !file.name) {
      return { ok: false, reason: "유효하지 않은 파일입니다." };
    }
    if (!ALLOWED_EXT_RE.test(file.name)) {
      return { ok: false, reason: file.name + ": 이미지(JPG, PNG, WEBP, BMP) 또는 PDF만 분석할 수 있습니다." };
    }
    var isPdf = /\.pdf$/i.test(file.name);
    var limit = isPdf ? MAX_PDF_BYTES : MAX_FILE_BYTES;
    if (typeof file.size === "number" && file.size > limit) {
      return {
        ok: false,
        reason: file.name + ": 파일 크기가 " + (isPdf ? "50MB" : "20MB") + "를 초과합니다."
      };
    }
    return { ok: true, reason: "" };
  }

  function checkVisionEngineStatus(settings, maskedSecrets) {
    var carryover = global.DayrepCarryover;
    if (!carryover && typeof require === "function") {
      try { carryover = require("./carryover.js"); } catch (_) {}
    }
    var resolved = (carryover && typeof carryover.resolveAiEngine === "function")
      ? carryover.resolveAiEngine(settings, "vision")
      : null;
    var ai = (settings && settings.ai) || {};
    var engine = resolved ? resolved.engine : String(ai.engine || "hermes").trim().toLowerCase();
    var ep = (ai.endpoints && ai.endpoints[engine]) || {};
    var model = resolved ? resolved.model : String(ep.model || "");
    var baseUrl = resolved ? resolved.baseUrl : String(ep.baseUrl || "");
    var hermesEp = resolved ? resolved.endpoint : (ai.hermesEndpoint || "");
    var secrets = maskedSecrets || {};

    if (KEY_REQUIRED_ENGINES.indexOf(engine) !== -1) {
      var masked = String(secrets[engine] || "").trim();
      if (!masked) {
        return {
          ready: false,
          textReady: false,
          engine: engine,
          model: model,
          options: { endpoint: hermesEp, baseUrl: baseUrl, model: model, temperature: 0.2 },
          reason: "AI 인식용 엔진(" + engine + ")의 API 키가 등록되어 있지 않습니다. 일일서류 설정에서 API 키를 등록하세요."
        };
      }
    }

    if (VISION_ENGINES.indexOf(engine) === -1) {
      return {
        ready: false,
        textReady: true,
        engine: engine,
        model: model,
        options: { endpoint: hermesEp, baseUrl: baseUrl, model: model, temperature: 0.2 },
        reason: "AI 인식용 엔진(" + engine + ")은 이미지/스캔 PDF 인식을 지원하지 않습니다(텍스트 PDF만 가능). 일일서류 설정에서 Gemini/OpenRouter/OpenCode/LM Studio로 변경하세요."
      };
    }

    return {
      ready: true,
      textReady: true,
      engine: engine,
      model: model,
      options: {
        endpoint: hermesEp,
        baseUrl: baseUrl,
        model: model,
        temperature: 0.2
      },
      reason: ""
    };
  }

  function formatDefaultEvidenceContent(lines) {
    var names = (lines || [])
      .map(function (ln) { return String((ln && ln.description) || "").trim(); })
      .filter(Boolean);
    if (names.length === 0) return "";
    if (names.length === 1) return names[0] + " 구입";
    return names[0] + " 외 " + (names.length - 1) + "건 구입";
  }

  function validateCandidateNumbers(lines, totalWithVat) {
    var errs = [];
    if (typeof totalWithVat === "number" && totalWithVat < 0) {
      errs.push("부가세포함 합계는 음수일 수 없습니다.");
    }
    (lines || []).forEach(function (ln, idx) {
      if (Number(ln.qty) <= 0 || !Number.isFinite(Number(ln.qty))) {
        errs.push((idx + 1) + "번 항목 수량은 0보다 커야 합니다.");
      }
      if (Number(ln.unit_price) < 0 || Number(ln.amount) < 0) {
        errs.push((idx + 1) + "번 항목 단가/공급가는 음수일 수 없습니다.");
      }
    });
    return errs;
  }

  function buildApplyPayloadFromCards(cardsData) {
    var candidates = [];
    var errors = [];
    (cardsData || []).forEach(function (c) {
      if (!c || !c.checked || c.applied || c.error) return;
      if (c.kind === "site_photo") {
        candidates.push({
          kind: "site_photo",
          file_name: c.file_name || "site_photo.jpg",
          data: c.data || "",
          sha256: c.sha256 || "",
          force: Boolean(c.force),
          location: String(c.location || ""),
          taken_date: String(c.taken_date || "").trim(),
          content: String(c.content || ""),
          stamp: true
        });
      } else {
        var activeLines = (c.lines || []).filter(function (ln) { return ln && ln.checked; }).map(function (ln) {
          return {
            category: Math.min(9, Math.max(1, parseInt(ln.category, 10) || 2)),
            used_date: String(ln.used_date || "").trim(),
            description: String(ln.description || "").trim(),
            qty: Number(ln.qty) || 1,
            unit_price: Math.round(Number(ln.unit_price) || 0),
            amount: Math.round(Number(ln.amount) || 0)
          };
        });
        var vatTot = Math.round(Number(c.total_with_vat) || 0);
        var numErrs = validateCandidateNumbers(activeLines, vatTot);
        if (numErrs.length > 0) {
          errors = errors.concat(numErrs);
          return;
        }
        var attachEv = Boolean(c.attach_evidence);
        if (activeLines.length === 0 && !attachEv) return;
        var firstDate = (activeLines[0] && activeLines[0].used_date) || String(c.receipt_date || "");
        candidates.push({
          kind: "receipt",
          file_name: c.file_name || "receipt.jpg",
          data: c.data || "",
          sha256: c.sha256 || "",
          force: Boolean(c.force),
          lines: activeLines,
          evidence: {
            attach: attachEv,
            date: firstDate,
            amount: vatTot,
            content: formatDefaultEvidenceContent(activeLines)
          }
        });
      }
    });
    return { candidates: candidates, errors: errors };
  }

  function el(tag, cls, txt) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (txt !== undefined && txt !== null) node.textContent = String(txt);
    return node;
  }

  function readFileAsBase64(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        var res = String(reader.result || "");
        var idx = res.indexOf("base64,");
        resolve(idx >= 0 ? res.slice(idx + 7) : res);
      };
      reader.onerror = function () {
        reject(new Error("파일 읽기 실패: " + (file && file.name ? file.name : "")));
      };
      reader.readAsDataURL(file);
    });
  }

  function getInvoke() {
    if (global.__TAURI__ && global.__TAURI__.core && typeof global.__TAURI__.core.invoke === "function") {
      return global.__TAURI__.core.invoke;
    }
    if (global.__TAURI__ && typeof global.__TAURI__.invoke === "function") {
      return global.__TAURI__.invoke;
    }
    return null;
  }

  var state = {
    root: null,
    opts: {},
    monthId: null,
    monthGen: 0,
    engineStatus: { ready: false, engine: "hermes", model: "", options: {}, reason: "확인 중..." },
    lanes: { site: [], receipt: [] },
    analyzing: false,
    cancelRequested: false,
    applying: false,
    results: []
  };

  function revokeAllObjectUrls() {
    state.results.forEach(function (r) {
      if (r && r.previewUrl) {
        try { URL.revokeObjectURL(r.previewUrl); } catch (_) {}
      }
    });
  }

  function resetForMonth(newMonthId) {
    var targetId = newMonthId || null;
    if (state.monthId === targetId) return;
    state.monthGen += 1;
    state.monthId = targetId;
    state.cancelRequested = true;
    state.analyzing = false;
    state.applying = false;
    state.lanes.site = [];
    state.lanes.receipt = [];
    revokeAllObjectUrls();
    state.results = [];
    renderAll();
  }

  async function refreshEngineStatus() {
    var invoke = getInvoke();
    if (!invoke) {
      state.engineStatus = { ready: false, engine: "-", model: "", options: {}, reason: "Tauri 런타임에서만 AI 분석을 사용할 수 있습니다." };
      renderEngineBar();
      return;
    }
    try {
      var settings = await invoke("load_settings");
      var masked = await invoke("load_secrets_masked");
      state.engineStatus = checkVisionEngineStatus(settings, masked);
    } catch (err) {
      state.engineStatus = { ready: false, engine: "-", model: "", options: {}, reason: "AI 설정 조회 실패: " + String(err) };
    }
    renderEngineBar();
  }

  function renderEngineBar() {
    var bar = document.getElementById("sc-ai-engine-bar");
    if (!bar) return;
    while (bar.firstChild) bar.removeChild(bar.firstChild);
    var st = state.engineStatus;
    var badge = el("span", st.ready ? "sc-ai-badge sc-ai-badge-ok" : "sc-ai-badge sc-ai-badge-warn",
      st.ready ? ("AI 인식용 엔진 · " + st.engine + (st.model ? " (" + st.model + ")" : "")) : ("AI 인식용 엔진 불가 · " + st.engine));
    bar.appendChild(badge);
    if (!st.ready && st.reason) {
      bar.appendChild(el("span", "sc-ai-engine-reason muted", st.reason));
    }
    updateAnalyzeButtons();
  }

  function updateAnalyzeButtons() {
    ["site", "receipt"].forEach(function (lane) {
      var btn = document.getElementById("btn-sc-ai-analyze-" + lane);
      var cancelBtn = document.getElementById("btn-sc-ai-cancel-" + lane);
      var files = state.lanes[lane] || [];
      var hasPdf = files.some(function (f) { return f && /\.pdf$/i.test(f.name || ""); });
      var canRun = Boolean(state.engineStatus.ready || (hasPdf && state.engineStatus.textReady));
      if (btn) {
        btn.disabled = !state.monthId || !canRun || state.analyzing || files.length === 0;
      }
      if (cancelBtn) {
        cancelBtn.classList.toggle("hidden", !state.analyzing);
      }
    });
    var applyBtn = document.getElementById("btn-sc-ai-apply");
    if (applyBtn) {
      var hasPending = state.results.some(function (r) { return r && !r.error && !r.applied; });
      applyBtn.disabled = !state.monthId || state.analyzing || state.applying || !hasPending;
    }
  }

  function handleLaneFiles(lane, incoming) {
    var list = Array.prototype.slice.call(incoming || []);
    var valid = [];
    var errs = [];
    list.forEach(function (f) {
      var chk = validateAiImageFile(f);
      if (chk.ok) valid.push(f);
      else errs.push(chk.reason);
    });
    state.lanes[lane] = valid;
    var msgEl = document.getElementById("sc-ai-lane-msg-" + lane);
    if (msgEl) {
      if (errs.length > 0) msgEl.textContent = errs.join(" / ");
      else if (valid.length > 0) msgEl.textContent = valid.length + "개 파일 선택됨 (PDF는 쪽마다 증빙 1건으로 분석, 최대 20쪽)";
      else msgEl.textContent = "";
    }
    updateAnalyzeButtons();
  }

  async function runLaneAnalyze(lane) {
    var files = (state.lanes[lane] || []).slice();
    if (!state.monthId || state.analyzing || files.length === 0) return;
    var hasPdf = files.some(function (f) { return f && /\.pdf$/i.test(f.name || ""); });
    if (!state.engineStatus.ready && !(hasPdf && state.engineStatus.textReady)) return;
    var invoke = getInvoke();
    if (!invoke) return;

    var myMonthId = state.monthId;
    var myGen = state.monthGen;
    state.analyzing = true;
    state.cancelRequested = false;
    updateAnalyzeButtons();

    var progEl = document.getElementById("sc-ai-progress-" + lane);
    var hintKind = lane === "site" ? "site_photo" : "receipt";
    var tasks = [];

    for (var fi = 0; fi < files.length; fi++) {
      if (state.cancelRequested || state.monthId !== myMonthId || state.monthGen !== myGen) break;
      var file = files[fi];
      if (/\.pdf$/i.test(file.name || "")) {
        if (progEl) progEl.textContent = "PDF 페이지 추출 중: " + file.name;
        try {
          var pdfB64 = await readFileAsBase64(file);
          if (state.monthId !== myMonthId || state.monthGen !== myGen) break;
          var pdfRes = await invoke("periodic_pdf_pages", { data: pdfB64 });
          var pages = (pdfRes && Array.isArray(pdfRes.pages)) ? pdfRes.pages : [];
          if (pages.length === 0) {
            state.results.push({
              id: "err_" + Date.now() + "_" + fi,
              error: true,
              errorMessage: "PDF에서 페이지를 추출하지 못했습니다.",
              file_name: file.name,
              checked: false,
              applied: false
            });
          } else {
            pages.forEach(function (p) {
              tasks.push({
                kind: "pdf_page",
                file: file,
                page: p.page,
                displayName: file.name + " (p." + p.page + ")",
                safeFileName: buildPdfPageSafeFileName(file.name, p.page),
                text: String(p.text || ""),
                readableRatio: Number(p.readable_ratio || 0),
                imageDataUrl: String(p.image_data_url || ""),
                sha256Page: String(p.sha256_page || "")
              });
            });
          }
        } catch (pdfErr) {
          var pdfErrMsg = global.scApi && typeof global.scApi.parseTauriError === "function"
            ? global.scApi.parseTauriError(pdfErr).detail
            : (pdfErr && pdfErr.message ? pdfErr.message : String(pdfErr));
          state.results.push({
            id: "err_" + Date.now() + "_" + fi,
            error: true,
            errorMessage: pdfErrMsg,
            file_name: file.name,
            checked: false,
            applied: false
          });
          renderCandidates();
        }
      } else {
        tasks.push({ kind: "image", file: file, displayName: file.name });
      }
    }

    for (var i = 0; i < tasks.length; i++) {
      if (state.cancelRequested || state.monthId !== myMonthId || state.monthGen !== myGen) break;
      var task = tasks[i];
      if (progEl) progEl.textContent = "분석 중 (" + (i + 1) + " / " + tasks.length + "): " + task.displayName;

      try {
        if (task.kind === "pdf_page") {
          var compactLen = task.text.replace(/\s+/g, "").length;
          var useTextMode = compactLen >= 40 && task.readableRatio >= 0.5;
          if (!useTextMode) {
            if (!state.engineStatus.ready) {
              throw new Error("비전 미지원 엔진에서는 스캔/이미지 PDF 페이지를 분석할 수 없습니다.");
            }
            if (!task.imageDataUrl) {
              throw new Error("PDF 페이지 이미지 렌더링에 실패했고 추출 가능한 텍스트도 부족합니다.");
            }
          }
          var analyzeParams = {
            monthId: myMonthId,
            fileName: task.safeFileName,
            data: useTextMode ? "" : task.imageDataUrl,
            hintKind: hintKind,
            engine: state.engineStatus.engine,
            options: state.engineStatus.options,
            sha256Key: task.sha256Page
          };
          if (useTextMode) {
            analyzeParams.textContent = task.text;
          }
          var pdfPageRes = await invoke("periodic_ai_analyze", analyzeParams);
          if (state.monthId !== myMonthId || state.monthGen !== myGen) break;
          var pdfPreview = task.imageDataUrl || "";
          var pdfCand = normalizeAnalyzeResponse(pdfPageRes, task.safeFileName, pdfPreview, pdfPreview);
          pdfCand.display_name = task.displayName;
          state.results.push(pdfCand);
        } else {
          if (!state.engineStatus.ready) {
            throw new Error(state.engineStatus.reason || "이미지 분석을 지원하지 않는 AI 엔진입니다.");
          }
          var b64 = await readFileAsBase64(task.file);
          if (state.monthId !== myMonthId || state.monthGen !== myGen) break;

          var res = await invoke("periodic_ai_analyze", {
            monthId: myMonthId,
            fileName: task.file.name,
            data: b64,
            hintKind: hintKind,
            engine: state.engineStatus.engine,
            options: state.engineStatus.options
          });
          if (state.monthId !== myMonthId || state.monthGen !== myGen) break;

          var previewUrl = "";
          try { previewUrl = URL.createObjectURL(task.file); } catch (_) {}

          state.results.push(normalizeAnalyzeResponse(res, task.file.name, b64, previewUrl));
        }
      } catch (err) {
        if (state.monthId !== myMonthId || state.monthGen !== myGen) break;
        var errMsg = global.scApi && typeof global.scApi.parseTauriError === "function"
          ? global.scApi.parseTauriError(err).detail
          : (err && err.message ? err.message : String(err));
        state.results.push({
          id: "err_" + Date.now() + "_" + i,
          error: true,
          errorMessage: errMsg,
          file_name: task.displayName,
          checked: false,
          applied: false
        });
      }
      renderCandidates();
    }

    if (state.monthId === myMonthId && state.monthGen === myGen) {
      state.analyzing = false;
      if (progEl) {
        progEl.textContent = state.cancelRequested ? "분석이 취소되었습니다." : "분석 완료 (" + tasks.length + "건)";
      }
      updateAnalyzeButtons();
    }
  }

  function normalizeAnalyzeResponse(res, fallbackName, b64, previewUrl) {
    var r = (res && res.result) || {};
    var kind = r.kind === "site_photo" ? "site_photo" : "receipt";
    var already = res && res.already_applied ? res.already_applied : null;
    var base = {
      id: "cand_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
      error: false,
      applied: false,
      checked: !already,
      force: Boolean(already),
      already_applied: already,
      file_name: (res && res.filename) || fallbackName || "image.jpg",
      sha256: (res && res.sha256) || "",
      data: b64 || "",
      previewUrl: previewUrl || "",
      warnings: Array.isArray(res && res.warnings) ? res.warnings : [],
      kind: kind
    };
    if (kind === "site_photo") {
      base.location = String(r.location || "");
      base.taken_date = String(r.taken_date || "");
      base.content = String(r.content || "");
    } else {
      base.vendor = String(r.vendor || "");
      base.receipt_date = String(r.date || "");
      base.total_with_vat = Math.round(Number(r.total_with_vat) || 0);
      base.attach_evidence = true;
      base.lines = (Array.isArray(r.lines) ? r.lines : []).map(function (ln) {
        return {
          checked: true,
          category: Math.min(9, Math.max(1, parseInt(ln.category, 10) || 2)),
          used_date: String(ln.used_date || r.date || ""),
          description: String(ln.description || ""),
          qty: Number(ln.qty) || 1,
          unit_price: Math.round(Number(ln.unit_price) || 0),
          amount: Math.round(Number(ln.supply_amount !== undefined ? ln.supply_amount : (ln.amount || 0))),
          warnings: Array.isArray(ln.warnings) ? ln.warnings : []
        };
      });
    }
    return base;
  }

  function renderCandidates() {
    var box = document.getElementById("sc-ai-candidates");
    if (!box) return;
    while (box.firstChild) box.removeChild(box.firstChild);

    if (state.results.length === 0) {
      box.appendChild(el("div", "muted sc-ai-empty", "분석된 후보가 없습니다. 위에서 이미지를 선택하고 분석을 실행하세요."));
      updateAnalyzeButtons();
      return;
    }

    var errorCount = state.results.filter(function (r) { return Boolean(r && r.error); }).length;
    if (errorCount > 0) {
      var errToolbar = el("div", "sc-ai-err-toolbar");
      errToolbar.style.display = "flex";
      errToolbar.style.justifyContent = "flex-end";
      errToolbar.style.marginBottom = "8px";
      var clearAllBtn = el("button", "btn-secondary sc-btn sc-btn-xs", "실패 항목 모두 지우기 (" + errorCount + ")");
      clearAllBtn.type = "button";
      clearAllBtn.id = "btn-sc-ai-clear-errors";
      clearAllBtn.addEventListener("click", function () {
        state.results = state.results.filter(function (r) { return !r || !r.error; });
        renderCandidates();
      });
      errToolbar.appendChild(clearAllBtn);
      box.appendChild(errToolbar);
    }

    state.results.forEach(function (item, idx) {
      var card = el("div", "sc-ai-card" + (item.applied ? " sc-ai-card-applied" : "") + (item.error ? " sc-ai-card-error" : ""));
      card.dataset.idx = String(idx);

      var head = el("div", "sc-ai-card-head");
      if (!item.error) {
        var chk = document.createElement("input");
        chk.type = "checkbox";
        chk.className = "sc-ai-cand-chk";
        chk.checked = Boolean(item.checked);
        chk.disabled = Boolean(item.applied);
        chk.addEventListener("change", function () { item.checked = chk.checked; });
        head.appendChild(chk);
      }
      head.appendChild(el("span", "sc-ai-card-title", item.display_name || item.file_name || "이미지"));
      if (item.applied) {
        head.appendChild(el("span", "sc-ai-badge sc-ai-badge-ok", "반영됨"));
      } else if (item.error) {
        head.appendChild(el("span", "sc-ai-badge sc-ai-badge-err", "실패"));
        var delBtn = el("button", "btn-secondary sc-btn sc-btn-xs sc-ai-err-del", "×");
        delBtn.type = "button";
        delBtn.title = "지우기";
        delBtn.setAttribute("aria-label", "실패 항목 지우기");
        delBtn.style.marginLeft = "auto";
        delBtn.addEventListener("click", function () {
          state.results.splice(idx, 1);
          renderCandidates();
        });
        head.appendChild(delBtn);
      } else {
        head.appendChild(el("span", "sc-ai-badge", item.kind === "site_photo" ? "현장사진" : "영수증/증빙"));
      }
      card.appendChild(head);

      if (item.error) {
        card.appendChild(el("div", "sc-modal-err", item.errorMessage || "분석 실패"));
        box.appendChild(card);
        return;
      }

      if (item.already_applied) {
        var dupBar = el("div", "sc-ai-dup-warn");
        dupBar.appendChild(el("span", "", "이미 반영된 파일 (" + (item.already_applied.ym || "") + " / " + (item.already_applied.applied_at || "") + ")"));
        var fLbl = el("label", "sc-check-inline");
        var fChk = document.createElement("input");
        fChk.type = "checkbox";
        fChk.checked = Boolean(item.force);
        fChk.disabled = Boolean(item.applied);
        fChk.addEventListener("change", function () { item.force = fChk.checked; });
        fLbl.appendChild(fChk);
        fLbl.appendChild(document.createTextNode(" 강제 재반영"));
        dupBar.appendChild(fLbl);
        card.appendChild(dupBar);
      }

      if (item.warnings && item.warnings.length > 0) {
        var wBox = el("div", "sc-ai-warnings");
        item.warnings.forEach(function (w) {
          wBox.appendChild(el("span", "sc-ai-warn-chip", w));
        });
        card.appendChild(wBox);
      }

      var body = el("div", "sc-ai-card-body");
      if (item.previewUrl) {
        var img = document.createElement("img");
        img.className = "sc-ai-thumb";
        img.src = item.previewUrl;
        img.alt = "미리보기";
        body.appendChild(img);
      }

      var fields = el("div", "sc-ai-fields");
      if (item.kind === "site_photo") {
        [["location", "위치", "text"], ["taken_date", "촬영일자 (YYYY.MM.DD)", "text"], ["content", "내용", "text"]].forEach(function (def) {
          var row = el("label", "sc-ai-field-row");
          row.appendChild(el("span", "sc-ai-field-lbl", def[1]));
          var inp = el("input", "sc-input sc-ai-sp-" + def[0]);
          inp.type = def[2];
          inp.value = item[def[0]] || "";
          inp.disabled = Boolean(item.applied);
          inp.addEventListener("input", function () { item[def[0]] = inp.value; });
          row.appendChild(inp);
          fields.appendChild(row);
        });
      } else {
        var metaRow = el("div", "sc-ai-rc-meta");
        if (item.vendor) {
          metaRow.appendChild(el("span", "muted", "거래처: " + item.vendor));
        }
        var vatLbl = el("label", "sc-ai-inline-field");
        vatLbl.appendChild(el("span", "", "부가세포함 합계(원)"));
        var vatInp = el("input", "sc-input sc-ai-rc-vat");
        vatInp.type = "number";
        vatInp.min = "0";
        vatInp.value = String(item.total_with_vat || 0);
        vatInp.disabled = Boolean(item.applied);
        vatInp.addEventListener("input", function () { item.total_with_vat = Math.round(Number(vatInp.value) || 0); });
        vatLbl.appendChild(vatInp);
        metaRow.appendChild(vatLbl);

        var evLbl = el("label", "sc-check-inline");
        var evChk = document.createElement("input");
        evChk.type = "checkbox";
        evChk.className = "sc-ai-rc-attach";
        evChk.checked = Boolean(item.attach_evidence);
        evChk.disabled = Boolean(item.applied);
        evChk.addEventListener("change", function () { item.attach_evidence = evChk.checked; });
        evLbl.appendChild(evChk);
        evLbl.appendChild(document.createTextNode(" 영수증을 증빙으로 첨부"));
        metaRow.appendChild(evLbl);
        fields.appendChild(metaRow);

        (item.lines || []).forEach(function (ln) {
          var lRow = el("div", "sc-ai-line-row");
          var lChk = document.createElement("input");
          lChk.type = "checkbox";
          lChk.checked = Boolean(ln.checked);
          lChk.disabled = Boolean(item.applied);
          lChk.addEventListener("change", function () { ln.checked = lChk.checked; });
          lRow.appendChild(lChk);

          var sel = el("select", "sc-input sc-ai-ln-cat");
          CATEGORIES.forEach(function (cat) {
            var opt = document.createElement("option");
            opt.value = String(cat[0]);
            opt.textContent = cat[1];
            if (cat[0] === ln.category) opt.selected = true;
            sel.appendChild(opt);
          });
          sel.disabled = Boolean(item.applied);
          sel.addEventListener("change", function () { ln.category = parseInt(sel.value, 10) || 2; });
          lRow.appendChild(sel);

          var dInp = el("input", "sc-input sc-ai-ln-date");
          dInp.type = "text";
          dInp.placeholder = "YYYY-MM-DD";
          dInp.value = ln.used_date || "";
          dInp.disabled = Boolean(item.applied);
          dInp.addEventListener("input", function () { ln.used_date = dInp.value; });
          lRow.appendChild(dInp);

          var descInp = el("input", "sc-input sc-ai-ln-desc");
          descInp.type = "text";
          descInp.placeholder = "내역";
          descInp.value = ln.description || "";
          descInp.disabled = Boolean(item.applied);
          descInp.addEventListener("input", function () { ln.description = descInp.value; });
          lRow.appendChild(descInp);

          var qInp = el("input", "sc-input sc-ai-ln-qty");
          qInp.type = "text";
          qInp.inputMode = "decimal";
          qInp.title = "1/2처럼 분수로 입력할 수 있습니다";
          qInp.value = (global.scItems && typeof global.scItems.formatQtyFraction === "function")
            ? global.scItems.formatQtyFraction(ln.qty || 1)
            : String(ln.qty || 1);
          qInp.disabled = Boolean(item.applied);
          qInp.addEventListener("input", function () {
            if (global.scItems && typeof global.scItems.parseQtyInput === "function") {
              var pq = global.scItems.parseQtyInput(qInp.value);
              if (pq.ok) ln.qty = pq.value;
            } else {
              ln.qty = Number(qInp.value) || 1;
            }
          });
          lRow.appendChild(qInp);

          var pInp = el("input", "sc-input sc-ai-ln-price");
          pInp.type = "number";
          pInp.min = "0";
          pInp.value = String(ln.unit_price || 0);
          pInp.disabled = Boolean(item.applied);
          pInp.addEventListener("input", function () { ln.unit_price = Math.round(Number(pInp.value) || 0); });
          lRow.appendChild(pInp);

          var aInp = el("input", "sc-input sc-ai-ln-supply");
          aInp.type = "number";
          aInp.min = "0";
          aInp.value = String(ln.amount || 0);
          aInp.disabled = Boolean(item.applied);
          aInp.addEventListener("input", function () { ln.amount = Math.round(Number(aInp.value) || 0); });
          lRow.appendChild(aInp);

          if (ln.warnings && ln.warnings.length > 0) {
            lRow.appendChild(el("span", "sc-ai-warn-chip", ln.warnings.join(", ")));
          }
          fields.appendChild(lRow);
        });
      }
      body.appendChild(fields);
      card.appendChild(body);
      box.appendChild(card);
    });

    updateAnalyzeButtons();
  }

  async function handleApplySelected() {
    if (!state.monthId || state.applying) return;
    var invoke = getInvoke();
    if (!invoke) return;

    var built = buildApplyPayloadFromCards(state.results);
    var msgEl = document.getElementById("sc-ai-apply-msg");
    if (built.errors.length > 0) {
      if (msgEl) msgEl.textContent = built.errors.join(" / ");
      return;
    }
    if (built.candidates.length === 0) {
      if (msgEl) msgEl.textContent = "반영할 후보를 선택하세요.";
      return;
    }

    var myMonthId = state.monthId;
    var myGen = state.monthGen;
    state.applying = true;
    updateAnalyzeButtons();
    if (msgEl) msgEl.textContent = "선택 항목 반영 중…";

    try {
      if (typeof state.opts.flush === "function") state.opts.flush();
      var res = await invoke("periodic_ai_apply", {
        monthId: myMonthId,
        payload: { candidates: built.candidates }
      });
      if (state.monthId !== myMonthId || state.monthGen !== myGen) return;

      state.results.forEach(function (r) {
        if (r && r.checked && !r.error && !r.applied) {
          r.applied = true;
        }
      });
      var ci = (res && Array.isArray(res.created_items)) ? res.created_items.length : 0;
      var cp = (res && Array.isArray(res.created_photos)) ? res.created_photos.length : 0;
      if (msgEl) msgEl.textContent = "반영 완료: 을지 " + ci + "건 · 사진/증빙 " + cp + "건";
      renderCandidates();
      if (typeof state.opts.onApplied === "function") {
        await state.opts.onApplied();
      }
    } catch (err) {
      var errMsg = global.scApi && typeof global.scApi.parseTauriError === "function"
        ? global.scApi.parseTauriError(err).detail
        : (err && err.message ? err.message : String(err));
      if (msgEl) msgEl.textContent = "반영 실패: " + errMsg;
    } finally {
      state.applying = false;
      updateAnalyzeButtons();
    }
  }

  function renderAll() {
    renderEngineBar();
    renderCandidates();
    var msgEl = document.getElementById("sc-ai-apply-msg");
    if (msgEl && state.results.length === 0) msgEl.textContent = "";
    ["site", "receipt"].forEach(function (lane) {
      var lm = document.getElementById("sc-ai-lane-msg-" + lane);
      var pm = document.getElementById("sc-ai-progress-" + lane);
      if (lm && state.lanes[lane].length === 0) lm.textContent = "";
      if (pm && !state.analyzing) pm.textContent = "";
    });
  }

  function buildLaneBox(lane, title, hint) {
    var wrap = el("div", "sc-ai-lane");
    wrap.appendChild(el("div", "sc-ai-lane-title", title));
    var dz = el("div", "sc-ai-dropzone");
    dz.id = "sc-ai-drop-" + lane;
    dz.appendChild(el("div", "sc-ai-drop-txt", hint));

    var fin = document.createElement("input");
    fin.type = "file";
    fin.accept = ".jpg,.jpeg,.png,.webp,.bmp,.pdf";
    fin.multiple = true;
    fin.className = "hidden";
    fin.id = "sc-ai-file-" + lane;

    var selBtn = el("button", "btn-secondary sc-btn sc-btn-xs", "파일 선택");
    selBtn.type = "button";
    selBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      fin.click();
    });
    dz.appendChild(fin);
    dz.appendChild(selBtn);
    dz.addEventListener("click", function () { fin.click(); });
    fin.addEventListener("change", function () { handleLaneFiles(lane, fin.files); });
    dz.addEventListener("dragover", function (e) { e.preventDefault(); dz.classList.add("drag-over"); });
    dz.addEventListener("dragleave", function () { dz.classList.remove("drag-over"); });
    dz.addEventListener("drop", function (e) {
      e.preventDefault();
      dz.classList.remove("drag-over");
      handleLaneFiles(lane, e.dataTransfer ? e.dataTransfer.files : []);
    });
    wrap.appendChild(dz);

    var actRow = el("div", "sc-ai-lane-actions");
    var anBtn = el("button", "btn-primary sc-btn sc-btn-xs", "AI 분석 시작");
    anBtn.type = "button";
    anBtn.id = "btn-sc-ai-analyze-" + lane;
    anBtn.disabled = true;
    anBtn.addEventListener("click", function () { runLaneAnalyze(lane); });

    var cnlBtn = el("button", "btn-secondary sc-btn sc-btn-xs hidden", "취소");
    cnlBtn.type = "button";
    cnlBtn.id = "btn-sc-ai-cancel-" + lane;
    cnlBtn.addEventListener("click", function () { state.cancelRequested = true; });

    actRow.appendChild(anBtn);
    actRow.appendChild(cnlBtn);
    wrap.appendChild(actRow);

    var lMsg = el("div", "sc-ai-lane-msg muted");
    lMsg.id = "sc-ai-lane-msg-" + lane;
    var pMsg = el("div", "sc-ai-lane-msg muted");
    pMsg.id = "sc-ai-progress-" + lane;
    wrap.appendChild(lMsg);
    wrap.appendChild(pMsg);
    return wrap;
  }

  function mount(container, opts) {
    if (!container) return;
    state.root = container;
    state.opts = opts || {};
    while (container.firstChild) container.removeChild(container.firstChild);

    var head = el("div", "sc-items-head");
    head.appendChild(el("h3", "sc-panel-title", "AI 인식 (영수증 · 현장사진 후보 추출)"));
    var engRefresh = el("button", "btn-secondary sc-btn sc-btn-xs", "엔진 확인");
    engRefresh.type = "button";
    engRefresh.addEventListener("click", refreshEngineStatus);
    head.appendChild(engRefresh);
    container.appendChild(head);

    var engBar = el("div", "sc-ai-engine-bar");
    engBar.id = "sc-ai-engine-bar";
    container.appendChild(engBar);

    var lanesRow = el("div", "sc-ai-lanes");
    lanesRow.appendChild(buildLaneBox("receipt", "영수증 / 증빙자료 (이미지·PDF)", "영수증·거래명세서 이미지 또는 PDF를 끌어다 놓거나 선택하세요 (PDF는 쪽마다 증빙 1건으로 분석, 최대 20쪽)"));
    lanesRow.appendChild(buildLaneBox("site", "현장사진 (이미지·PDF)", "안전시설·보호구 현장사진 이미지 또는 PDF를 끌어다 놓거나 선택하세요 (PDF는 쪽마다 증빙 1건으로 분석, 최대 20쪽)"));
    container.appendChild(lanesRow);

    var candBox = el("div", "sc-ai-candidates");
    candBox.id = "sc-ai-candidates";
    container.appendChild(candBox);

    var footer = el("div", "sc-ai-footer");
    var applyBtn = el("button", "btn-primary sc-btn", "선택 항목 일괄 반영");
    applyBtn.type = "button";
    applyBtn.id = "btn-sc-ai-apply";
    applyBtn.disabled = true;
    applyBtn.addEventListener("click", handleApplySelected);
    var applyMsg = el("span", "sc-ai-apply-msg muted");
    applyMsg.id = "sc-ai-apply-msg";
    footer.appendChild(applyBtn);
    footer.appendChild(applyMsg);
    container.appendChild(footer);

    refreshEngineStatus();
    renderAll();
  }

  function normalizeDotDate(raw) {
    var s = String(raw || "").trim();
    var m = s.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
    if (!m) return s;
    var mm = m[2].length === 1 ? "0" + m[2] : m[2];
    var dd = m[3].length === 1 ? "0" + m[3] : m[3];
    return m[1] + "." + mm + "." + dd;
  }

  function parseSafeNum(raw, fallback) {
    if (typeof raw === "number") return Number.isFinite(raw) ? raw : fallback;
    if (typeof raw === "string") {
      var cleaned = raw.replace(/,/g, "").trim();
      if (!cleaned) return fallback;
      var n = Number(cleaned);
      return Number.isFinite(n) ? n : fallback;
    }
    return fallback;
  }

  function normalizeSuggestionLine(ln, fallbackDate) {
    var o = ln && typeof ln === "object" ? ln : {};
    var cat = parseInt(o.category, 10);
    if (!Number.isFinite(cat) || cat < 1 || cat > 9) cat = 2;

    var qty = parseSafeNum(o.qty, 1);
    if (!(qty > 0)) qty = 1;

    var rawPrice = parseSafeNum(o.unit_price, 0);
    var unitPrice = (Number.isFinite(rawPrice) && rawPrice >= 0 && Number.isSafeInteger(Math.round(rawPrice)))
      ? Math.round(rawPrice)
      : 0;

    var rawAmt = o.supply_amount !== undefined ? o.supply_amount : o.amount;
    var parsedAmt = parseSafeNum(rawAmt, NaN);
    var amountValid = Number.isFinite(parsedAmt) && parsedAmt >= 0 && Number.isSafeInteger(Math.round(parsedAmt));
    var amount = amountValid ? Math.round(parsedAmt) : null;

    var usedDate = String(o.used_date || fallbackDate || "").trim();
    var desc = String(o.description || "").trim();
    return {
      description: desc,
      qty: qty,
      unit_price: unitPrice,
      amount: amount,
      amountValid: amountValid,
      category: cat,
      used_date: usedDate,
      confidence: Number.isFinite(Number(o.confidence)) ? Number(o.confidence) : 0.8
    };
  }

  function extractEvidenceSuggestion(analyzeRes) {
    var r = (analyzeRes && analyzeRes.result) || {};
    var receiptDate = String(r.date || "").trim();
    var takenDate = normalizeDotDate(receiptDate);
    var rawVat = r.total_with_vat;
    var numVat = (rawVat === null || rawVat === undefined || rawVat === "") ? NaN : parseSafeNum(rawVat, NaN);
    var amountValid = Number.isFinite(numVat) && numVat >= 0 && Number.isSafeInteger(Math.round(numVat));
    var amount = amountValid ? Math.round(numVat) : null;
    var rawLines = Array.isArray(r.lines) ? r.lines : [];
    var lines = rawLines.map(function (ln) {
      return normalizeSuggestionLine(ln, receiptDate);
    });
    var content = formatDefaultEvidenceContent(lines);
    if (!content && r.vendor) content = String(r.vendor).trim();
    if (!content && r.notes) content = String(r.notes).trim();
    return {
      receipt_date: receiptDate,
      taken_date: takenDate,
      amount: amount,
      amountValid: amountValid,
      content: content,
      vendor: String(r.vendor || "").trim(),
      lines: lines,
      warnings: Array.isArray(analyzeRes && analyzeRes.warnings) ? analyzeRes.warnings : []
    };
  }

  function buildEvidenceApplyPlan(opts) {
    var o = opts || {};
    var photo = o.photo || {};
    var fc = o.fieldChecks || {};
    var lineItems = Array.isArray(o.lineItems) ? o.lineItems : [];
    var fallbackDate = String(o.fallbackDate || "").trim();

    var photoPatch = {};
    var hasPhotoPatch = false;
    if (fc.taken_date && fc.taken_date.checked) {
      photoPatch.taken_date = String(fc.taken_date.value || "");
      hasPhotoPatch = true;
    }
    if (fc.amount && fc.amount.checked) {
      photoPatch.amount = fc.amount.value;
      hasPhotoPatch = true;
    }
    if (fc.content && fc.content.checked) {
      photoPatch.content = String(fc.content.value || "");
      hasPhotoPatch = true;
    }

    var errors = [];
    var itemPayloads = [];
    lineItems.forEach(function (ln, idx) {
      if (!ln || !ln.checked) return;
      var cat = parseInt(ln.category, 10);
      if (!Number.isFinite(cat) || cat < 1 || cat > 9) cat = 2;
      var qty = parseSafeNum(ln.qty, NaN);
      if (!Number.isFinite(qty) || qty <= 0) {
        errors.push((idx + 1) + "번 품목 수량은 0보다 커야 합니다.");
        return;
      }
      var up = parseSafeNum(ln.unit_price, 0);
      if (!Number.isFinite(up) || up < 0 || !Number.isSafeInteger(Math.round(up))) {
        errors.push((idx + 1) + "번 품목 단가가 올바르지 않습니다.");
        return;
      }
      var amt = parseSafeNum(ln.amount, NaN);
      if (!Number.isFinite(amt) || amt < 0 || !Number.isSafeInteger(Math.round(amt))) {
        errors.push((idx + 1) + "번 품목 금액이 올바르지 않습니다.");
        return;
      }
      var usedDate = String(ln.used_date || fallbackDate || photoPatch.taken_date || photo.taken_date || "").trim();
      itemPayloads.push({
        category: cat,
        used_date: usedDate,
        description: String(ln.description || "").trim(),
        qty: qty,
        unit_price: Math.round(up),
        amount: Math.round(amt)
      });
    });

    var alreadyLinked = Boolean(photo.item_id);
    return {
      photoPatch: hasPhotoPatch ? photoPatch : null,
      itemPayloads: itemPayloads,
      alreadyLinked: alreadyLinked,
      shouldLinkItem: !alreadyLinked && itemPayloads.length > 0,
      errors: errors
    };
  }

  async function executeEvidenceApplyPlan(opts) {
    var o = opts || {};
    var monthId = o.monthId;
    var photoId = o.photoId;
    var plan = o.plan || {};
    var scApi = o.scApi || global.scApi;
    if (!monthId || !photoId || !scApi) {
      throw new Error("반영 환경이 준비되지 않았습니다.");
    }

    if (plan.photoPatch) {
      await scApi("PUT", "/api/photos/" + photoId, plan.photoPatch);
    }

    var createdIds = [];
    try {
      var payloads = Array.isArray(plan.itemPayloads) ? plan.itemPayloads : [];
      for (var i = 0; i < payloads.length; i++) {
        var itemBody = Object.assign({}, payloads[i], { source_photo_id: photoId });
        var created = await scApi("POST", "/api/months/" + monthId + "/items", itemBody);
        if (!created || !created.id) {
          throw new Error("을지 항목 생성 응답이 올바르지 않습니다.");
        }
        createdIds.push(created.id);
      }
      if (plan.shouldLinkItem && createdIds.length > 0) {
        await scApi("PUT", "/api/photos/" + photoId, { item_id: createdIds[0] });
      }
      return {
        createdItemIds: createdIds,
        linkedItemId: (plan.shouldLinkItem && createdIds.length > 0) ? createdIds[0] : null
      };
    } catch (err) {
      for (var j = createdIds.length - 1; j >= 0; j--) {
        try {
          await scApi("DELETE", "/api/months/" + monthId + "/items/" + createdIds[j]);
        } catch (_) {}
      }
      throw err;
    }
  }

  async function analyzeStoredEvidence(photoId, opts) {
    var o = opts || {};
    var mid = o.monthId;
    var scApi = o.scApi || global.scApi;
    var invokeFn = o.invokeFn || getInvoke();
    if (!mid || !scApi || !invokeFn) {
      return { ok: false, error: "AI 분석 환경이 준비되지 않았습니다." };
    }

    var engStatus = state.engineStatus;
    try {
      var settings = await invokeFn("load_settings");
      var masked = await invokeFn("load_secrets_masked");
      engStatus = checkVisionEngineStatus(settings, masked);
      state.engineStatus = engStatus;
    } catch (_) {
      // 설정 조회 실패 시 기존 state.engineStatus 폴백
    }

    if (!engStatus || !engStatus.ready) {
      return {
        ok: false,
        error: (engStatus && engStatus.reason) || "AI 인식용 엔진이 설정되지 않았습니다."
      };
    }

    try {
      var imgRes = await scApi("GET", "/api/photos/" + photoId + "/image?mode=print");
      if (!imgRes || !imgRes.data) {
        return { ok: false, error: "증빙 이미지를 불러오지 못했습니다." };
      }

      var analyzeRes = await invokeFn("periodic_ai_analyze", {
        monthId: mid,
        fileName: "evidence.jpg",
        data: imgRes.data,
        hintKind: "receipt",
        engine: engStatus.engine,
        options: engStatus.options
      });

      return {
        ok: true,
        suggestion: extractEvidenceSuggestion(analyzeRes)
      };
    } catch (err) {
      var errMsg = "";
      if (scApi && typeof scApi.parseTauriError === "function") {
        errMsg = scApi.parseTauriError(err).detail;
      } else if (global.scApi && typeof global.scApi.parseTauriError === "function") {
        errMsg = global.scApi.parseTauriError(err).detail;
      } else if (typeof err === "string" && err.trim().charAt(0) === "{") {
        try {
          var parsedErr = JSON.parse(err);
          errMsg = parsedErr && parsedErr.detail ? String(parsedErr.detail) : err;
        } catch (_) {
          errMsg = err;
        }
      } else {
        errMsg = err && err.message ? err.message : String(err);
      }
      return { ok: false, error: errMsg || "AI 인식에 실패했습니다." };
    }
  }

  function injectMockResults(mockResponses) {
    revokeAllObjectUrls();
    state.results = (mockResponses || []).map(function (m) {
      return normalizeAnalyzeResponse(m.response || m, m.file_name || "mock.png", m.data || "", "");
    });
    renderCandidates();
  }

  global.scAi = {
    CATEGORIES: CATEGORIES,
    mount: mount,
    setMonth: resetForMonth,
    refreshEngineStatus: refreshEngineStatus,
    injectMockResults: injectMockResults,
    analyzeStoredEvidence: analyzeStoredEvidence,
    extractEvidenceSuggestion: extractEvidenceSuggestion,
    buildEvidenceApplyPlan: buildEvidenceApplyPlan,
    executeEvidenceApplyPlan: executeEvidenceApplyPlan,
    buildPdfPageSafeFileName: buildPdfPageSafeFileName,
    validateAiImageFile: validateAiImageFile,
    checkVisionEngineStatus: checkVisionEngineStatus,
    formatDefaultEvidenceContent: formatDefaultEvidenceContent,
    validateCandidateNumbers: validateCandidateNumbers,
    buildApplyPayloadFromCards: buildApplyPayloadFromCards
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = global.scAi;
  }
})(typeof window !== "undefined" ? window : globalThis);
