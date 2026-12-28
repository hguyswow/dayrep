(function (global) {
  "use strict";

  var LAST_STORAGE_KEY = "dayrep_sc_last";
  var GAPJI_LABELS = [
    [1, "1.안전.보건관리자 임금등"],
    [2, "2. 안전시설비 등"],
    [3, "3. 개인보호구 및 안전장구 구입비 등"],
    [4, "4. 안전진단비 등"],
    [5, "5. 안전보건교육 및 행사비"],
    [6, "6. 근로자 건강장해 예방비 등"],
    [7, "7. 건설재해예방 기술지도비"],
    [8, "8. 본사사용비"],
    [9, "9.위험성 평가 등에 따른 소요비용"]
  ];

  function formatCurrency(val) {
    if (val === null || val === undefined || val === "") return "-";
    var num = Math.round(Number(val));
    if (!Number.isFinite(num) || num === 0) return "-";
    return num.toLocaleString("ko-KR");
  }

  function formatCurrencyZero(val) {
    if (val === null || val === undefined || val === "") return "0";
    var num = Math.round(Number(val));
    if (!Number.isFinite(num)) return "0";
    return num.toLocaleString("ko-KR");
  }

  function ratioToPercent(rate) {
    var num = Number(rate);
    if (!Number.isFinite(num)) return 0;
    return Math.round(num * 10000) / 100;
  }

  function percentToRatio(pct) {
    if (pct === null || pct === undefined || String(pct).trim() === "") return 0;
    var num = Number(pct);
    if (!Number.isFinite(num)) return null;
    if (num < 0 || num > 100) return null;
    return Math.round(num * 100) / 10000;
  }

  function createDebouncer(fn, delayMs) {
    var timer = null;
    var lastArgs = null;
    var hasPending = false;
    var delay = typeof delayMs === "number" ? delayMs : 400;

    function runNow() {
      if (!hasPending) return undefined;
      var args = lastArgs;
      hasPending = false;
      lastArgs = null;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      return fn.apply(null, args);
    }

    return {
      schedule: function () {
        lastArgs = Array.prototype.slice.call(arguments);
        hasPending = true;
        if (timer) clearTimeout(timer);
        timer = setTimeout(runNow, delay);
      },
      flush: function () {
        return runNow();
      },
      cancel: function () {
        hasPending = false;
        lastArgs = null;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      },
      hasPending: function () {
        return hasPending;
      }
    };
  }

  function formatErrorDetail(err) {
    if (!err) return "알 수 없는 오류";
    if (err.detail && typeof err.detail === "object" && err.detail.msg) {
      return String(err.detail.msg);
    }
    return String(err.message || err.detail || err);
  }

  function loadLastSelection() {
    try {
      var raw = localStorage.getItem(LAST_STORAGE_KEY);
      if (!raw) return {};
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function saveLastSelection(siteId, monthId) {
    try {
      localStorage.setItem(LAST_STORAGE_KEY, JSON.stringify({
        siteId: siteId || null,
        monthId: monthId || null
      }));
    } catch (_) {}
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  var state = {
    initialized: false,
    sites: [],
    months: [],
    currentSiteId: null,
    currentSite: null,
    currentMonthId: null,
    currentMonth: null,
    siteReqToken: 0,
    monthReqToken: 0,
    lastRetryFn: null,
    debouncers: []
  };

  function setSaveStatus(kind, text, retryFn) {
    var badge = document.getElementById("sc-save-status");
    if (!badge) return;
    badge.className = "sc-save-status sc-save-" + kind;
    badge.textContent = text;
    state.lastRetryFn = kind === "error" && typeof retryFn === "function" ? retryFn : null;
    badge.style.cursor = state.lastRetryFn ? "pointer" : "default";
    badge.title = state.lastRetryFn ? "클릭하여 다시 시도" : "";
  }

  function flushAllPending() {
    for (var i = 0; i < state.debouncers.length; i++) {
      state.debouncers[i].flush();
    }
    if (global.scItems && typeof global.scItems.flush === "function") {
      global.scItems.flush();
    }
    if (global.scPhotos && typeof global.scPhotos.flush === "function") {
      global.scPhotos.flush();
    }
    if (global.scEvidence && typeof global.scEvidence.flush === "function") {
      global.scEvidence.flush();
    }
  }

  function renderSiteSelect() {
    var sel = document.getElementById("sc-site-select");
    if (!sel) return;
    sel.textContent = "";
    if (state.sites.length === 0) {
      var opt = el("option", "", "현장이 없습니다 (+ 새 현장)");
      opt.value = "";
      sel.appendChild(opt);
      sel.value = "";
      return;
    }
    state.sites.forEach(function (s) {
      var opt = el("option", "", s.name);
      opt.value = String(s.id);
      sel.appendChild(opt);
    });
    if (state.currentSiteId) {
      sel.value = String(state.currentSiteId);
    }
  }

  function renderMonthSelect() {
    var sel = document.getElementById("sc-month-select");
    if (!sel) return;
    sel.textContent = "";
    if (!state.currentSiteId || state.months.length === 0) {
      var opt = el("option", "", "월 없음 (+ 새 달)");
      opt.value = "";
      sel.appendChild(opt);
      sel.value = "";
      return;
    }
    state.months.forEach(function (m) {
      var opt = el("option", "", m.ym);
      opt.value = String(m.id);
      sel.appendChild(opt);
    });
    if (state.currentMonthId) {
      sel.value = String(state.currentMonthId);
    }
  }

  function renderSiteFields() {
    var s = state.currentSite;
    var panel = document.getElementById("sc-site-panel");
    if (!panel) return;
    var fields = ["name", "company", "address", "ceo", "contract_amount", "period", "client", "safety_budget", "safety_manager", "site_manager"];
    fields.forEach(function (f) {
      var inp = document.getElementById("sc-site-" + f);
      if (!inp) return;
      inp.disabled = !s;
      inp.value = s ? (s[f] !== null && s[f] !== undefined ? String(s[f]) : "") : "";
    });
    var op = s && s.opening ? s.opening : {};
    for (var c = 1; c <= 9; c++) {
      var opInp = document.getElementById("sc-opening-" + c);
      if (opInp) {
        opInp.disabled = !s;
        opInp.value = s ? String(op[String(c)] || 0) : "0";
      }
    }
    renderSignatureSection(s);
    var delBtn = document.getElementById("btn-sc-delete-site");
    if (delBtn) delBtn.disabled = !s;
  }

  function renderMonthFields() {
    var m = state.currentMonth;
    var wd = document.getElementById("sc-written-date");
    var pr = document.getElementById("sc-progress-pct");
    var pullBtn = document.getElementById("btn-sc-pull-prev");
    var delBtn = document.getElementById("btn-sc-delete-month");
    var newMonthBtn = document.getElementById("btn-sc-new-month");
    if (newMonthBtn) newMonthBtn.disabled = !state.currentSiteId;
    if (wd) {
      wd.disabled = !m;
      wd.value = m ? (m.written_date || "") : "";
    }
    if (pr) {
      pr.disabled = !m;
      pr.value = m ? String(ratioToPercent(m.progress_rate)) : "";
    }
    if (pullBtn) pullBtn.disabled = !m;
    if (delBtn) delBtn.disabled = !m;
    var dm = document.getElementById("sc-site-date-mode");
    if (dm) {
      dm.disabled = !m;
      dm.value = m && m.site_date_mode ? m.site_date_mode : "user";
    }
    var sigChk = document.getElementById("sc-show-signature");
    if (sigChk) {
      sigChk.disabled = !m;
      sigChk.checked = !m || m.show_signature === undefined || m.show_signature === null || Number(m.show_signature) !== 0;
    }
    var epp = document.getElementById("sc-evidence-per-page");
    if (epp) {
      epp.disabled = !m;
      epp.value = m && m.evidence_per_page ? String(m.evidence_per_page) : "2";
    }
    var efit = document.getElementById("sc-evidence-fit");
    if (efit) {
      efit.disabled = !m;
      efit.value = m && m.evidence_fit ? m.evidence_fit : "fit";
    }
    var edm = document.getElementById("sc-evidence-date-mode");
    if (edm) {
      edm.disabled = !m;
      edm.value = m && m.evidence_date_mode ? m.evidence_date_mode : "receipt";
    }
    var expBtn = document.getElementById("btn-sc-export-pdf");
    if (expBtn) expBtn.disabled = !m;
    var chkBtn = document.getElementById("btn-sc-checklist");
    if (chkBtn) chkBtn.disabled = !m;
    var xlsxBtn = document.getElementById("btn-sc-export-xlsx");
    if (xlsxBtn) xlsxBtn.disabled = !m;
  }

  var PREVIEW_ZOOM_KEY = "dayrep.sc.previewZoom";
  var EDIT_ZOOM_KEY = "dayrep.sc.editZoom";

  function stepZoom(current, deltaY, min, max, step) {
    var cur = Number(current);
    var st = Number(step) || 0.1;
    var lo = Number(min);
    var hi = Number(max);
    if (!Number.isFinite(cur)) cur = lo;
    var d = Number(deltaY) || 0;
    if (d === 0) {
      return Math.min(hi, Math.max(lo, Math.round(cur * 100) / 100));
    }
    var dir = d < 0 ? 1 : -1;
    var next = Math.round((cur + dir * st) * 100) / 100;
    if (next < lo) next = lo;
    if (next > hi) next = hi;
    return next;
  }

  function loadSavedZoom(key, defaultVal, min, max) {
    try {
      if (typeof localStorage === "undefined") return defaultVal;
      var raw = localStorage.getItem(key);
      if (raw === null || raw === "") return defaultVal;
      var num = Number(raw);
      if (!Number.isFinite(num) || num < min || num > max) return defaultVal;
      return Math.round(num * 100) / 100;
    } catch (_) {
      return defaultVal;
    }
  }

  function saveZoom(key, val) {
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(key, String(val));
      }
    } catch (_) {}
  }

  var previewZoom = loadSavedZoom(PREVIEW_ZOOM_KEY, 0.6, 0.3, 1.2);
  var editZoom = loadSavedZoom(EDIT_ZOOM_KEY, 1.0, 0.7, 1.5);
  var previewCollapsed = false;
  var previewZoomRaf = 0;

  function schedulePreviewZoomRender() {
    if (typeof requestAnimationFrame !== "function") {
      renderPreviewPages();
      return;
    }
    if (previewZoomRaf) return;
    previewZoomRaf = requestAnimationFrame(function () {
      previewZoomRaf = 0;
      renderPreviewPages();
    });
  }

  var previewImageCache = {};
  var previewSigCache = {};
  var previewRenderToken = 0;
  var sigRenderToken = 0;

  function renderSignatureSection(s) {
    ["safety", "site"].forEach(function (role) {
      var thumbBox = document.getElementById("sc-sig-thumb-" + role);
      var upBtn = document.getElementById("btn-sc-sig-upload-" + role);
      var delBtn = document.getElementById("btn-sc-sig-del-" + role);
      var resetBtn = document.getElementById("btn-sc-sig-reset-" + role);
      var adjInputs = ["dx", "dy", "scale", "rot"].map(function (k) {
        return document.getElementById("sc-sig-" + role + "-" + k);
      });
      var sigPath = s ? (role === "safety" ? s.sig_safety : s.sig_site) : "";
      var hasSig = Boolean(s && sigPath);
      if (upBtn) upBtn.disabled = !s;
      if (delBtn) delBtn.disabled = !hasSig;
      if (resetBtn) resetBtn.disabled = !hasSig;

      var adj = global.scPages && typeof global.scPages.parseSigAdj === "function"
        ? global.scPages.parseSigAdj(s ? (role === "safety" ? s.sig_safety_adj : s.sig_site_adj) : "")
        : { dx: 0, dy: 0, scale: 1, rot: 0 };
      ["dx", "dy", "scale", "rot"].forEach(function (k, i) {
        if (adjInputs[i]) {
          adjInputs[i].disabled = !hasSig;
          adjInputs[i].value = String(adj[k]);
        }
      });

      if (!thumbBox) return;
      thumbBox.textContent = "";
      if (!hasSig) {
        thumbBox.appendChild(el("span", "muted", "서명 없음"));
        return;
      }
      var cacheKey = String(s.id) + ":" + role + ":" + sigPath;
      if (previewSigCache[cacheKey]) {
        var cachedImg = el("img", "sc-sig-thumb-img");
        cachedImg.alt = role + " 서명";
        cachedImg.src = previewSigCache[cacheKey];
        thumbBox.appendChild(cachedImg);
        return;
      }
      var tok = ++sigRenderToken;
      var loadingSpan = el("span", "muted", "불러오는 중…");
      thumbBox.appendChild(loadingSpan);
      if (global.scApi) {
        global.scApi("GET", "/api/sites/" + s.id + "/signature/" + role)
          .then(function (res) {
            if (!res || !res.data) return;
            var url = "data:" + (res.mime || "image/png") + ";base64," + res.data;
            previewSigCache[cacheKey] = url;
            if (!state.currentSite || state.currentSite.id !== s.id) return;
            if (tok !== sigRenderToken && thumbBox.querySelector("img")) return;
            thumbBox.textContent = "";
            var img = el("img", "sc-sig-thumb-img");
            img.alt = role + " 서명";
            img.src = url;
            thumbBox.appendChild(img);
          })
          .catch(function () {
            if (thumbBox) {
              thumbBox.textContent = "";
              thumbBox.appendChild(el("span", "muted", "로드 실패"));
            }
          });
      }
    });
  }

  async function populateSigSlots(sigSlots, cacheObj) {
    if (!Array.isArray(sigSlots) || sigSlots.length === 0 || !global.scApi) return;
    await Promise.all(sigSlots.map(async function (slot) {
      var key = String(slot.siteId) + ":" + slot.role + ":" + (slot.sigPath || "");
      try {
        var url = cacheObj ? cacheObj[key] : null;
        if (!url) {
          var res = await global.scApi("GET", "/api/sites/" + slot.siteId + "/signature/" + slot.role);
          if (res && res.data) {
            url = "data:" + (res.mime || "image/png") + ";base64," + res.data;
            if (cacheObj) cacheObj[key] = url;
          }
        }
        if (url && slot.imgEl) {
          slot.imgEl.src = url;
        }
      } catch (_) {}
    }));
  }

  function evictPreviewImageCache(photoId) {
    if (photoId === null || photoId === undefined) return;
    var prefix = String(photoId) + ":";
    Object.keys(previewImageCache).forEach(function (k) {
      if (k.indexOf(prefix) === 0) {
        delete previewImageCache[k];
      }
    });
  }

  function selectedPdfParts() {
    var parts = [];
    ["cover", "gapji", "eulji", "photos", "evidence"].forEach(function (p) {
      var chk = document.getElementById("sc-part-" + p);
      if (!chk || chk.checked) parts.push(p);
    });
    return parts;
  }

  async function populatePhotoSlots(imgSlots, mode, cacheObj, onProgress) {
    if (!Array.isArray(imgSlots) || imgSlots.length === 0 || !global.scApi) return;
    var total = imgSlots.length;
    var done = 0;
    var idx = 0;
    var workers = [];
    var concurrency = Math.min(3, total);

    async function nextWorker() {
      while (idx < total) {
        var cur = imgSlots[idx++];
        var key = String(cur.photoId) + ":" + String(cur.rotation || 0) + ":" + mode;
        try {
          var url = cacheObj ? cacheObj[key] : null;
          if (!url) {
            var res = await global.scApi("GET", "/api/photos/" + cur.photoId + "/image?mode=" + mode);
            if (res && res.data) {
              url = "data:" + (res.mime || "image/jpeg") + ";base64," + res.data;
              if (cacheObj) cacheObj[key] = url;
            }
          }
          if (url && cur.imgEl) {
            cur.imgEl.src = url;
          } else if (cur.imgBoxEl) {
            cur.imgBoxEl.appendChild(el("div", "sc-pb-img-err", "이미지 로드 실패"));
          }
        } catch (_) {
          if (cur.imgBoxEl) {
            cur.imgBoxEl.appendChild(el("div", "sc-pb-img-err", "이미지 로드 실패"));
          }
        }
        done++;
        if (typeof onProgress === "function") onProgress(done, total);
      }
    }

    for (var w = 0; w < concurrency; w++) {
      workers.push(nextWorker());
    }
    await Promise.all(workers);
  }

  function renderPreviewPages() {
    var vp = document.getElementById("sc-preview-viewport");
    if (!vp || !global.scPages) return;
    var prevScrollTop = vp.scrollTop;
    var prevScrollLeft = vp.scrollLeft;
    vp.textContent = "";
    if (previewCollapsed || !state.currentMonth || !state.currentSite) {
      return;
    }
    var parts = selectedPdfParts();
    if (parts.length === 0) {
      vp.appendChild(el("div", "muted sc-center", "표시할 페이지 종류를 선택하세요."));
      return;
    }
    var token = ++previewRenderToken;
    var built = typeof global.scPages.buildScPagesWithSlots === "function"
      ? global.scPages.buildScPagesWithSlots(state.currentMonth, state.currentSite, { parts: parts })
      : { pages: global.scPages.buildScPagesDom(state.currentMonth, state.currentSite, { parts: parts }), imgSlots: [] };

    built.pages.forEach(function (pageEl) {
      var wrap = el("div", "sc-preview-page-wrap");
      wrap.style.width = Math.round(793.7 * previewZoom) + "px";
      wrap.style.height = Math.round(1122.5 * previewZoom) + "px";
      pageEl.style.transformOrigin = "top left";
      pageEl.style.transform = "scale(" + previewZoom + ")";
      wrap.appendChild(pageEl);
      vp.appendChild(wrap);
    });

    if (prevScrollTop > 0) {
      vp.scrollTop = Math.min(prevScrollTop, Math.max(0, vp.scrollHeight - vp.clientHeight));
    }
    if (prevScrollLeft > 0) {
      vp.scrollLeft = Math.min(prevScrollLeft, Math.max(0, vp.scrollWidth - vp.clientWidth));
    }

    if (built.imgSlots && built.imgSlots.length > 0) {
      built.imgSlots.forEach(function (slot) {
        if (!slot || !slot.imgBoxEl || !slot.photoId) return;
        var delBtn = el("button", "sc-pv-del", "삭제");
        delBtn.type = "button";
        delBtn.title = "미리보기에서 이 사진 삭제";
        delBtn.setAttribute("data-photo-id", String(slot.photoId));
        delBtn.addEventListener("click", async function (ev) {
          ev.stopPropagation();
          if (!global.scApi || !state.currentMonthId) return;
          var pid = slot.photoId;
          var curPhotos = (state.currentMonth && Array.isArray(state.currentMonth.photos)) ? state.currentMonth.photos : [];
          var curItems = (state.currentMonth && Array.isArray(state.currentMonth.items)) ? state.currentMonth.items : [];
          var photoObj = curPhotos.find(function (p) { return p && Number(p.id) === Number(pid); }) || { id: pid };
          var confirmMsg = (global.scEvidence && typeof global.scEvidence.buildDeleteConfirmMessage === "function")
            ? global.scEvidence.buildDeleteConfirmMessage(photoObj, curItems)
            : "이 사진을 삭제합니다.";
          if (typeof global.confirm === "function" && !global.confirm(confirmMsg)) return;
          var myMid = state.currentMonthId;
          delBtn.disabled = true;
          setSaveStatus("saving", "삭제 중…");
          try {
            await global.scApi("DELETE", "/api/photos/" + pid);
            evictPreviewImageCache(pid);
            if (state.currentMonthId === myMid) {
              setSaveStatus("saved", "삭제됨");
              await selectMonth(myMid);
            }
          } catch (err) {
            delBtn.disabled = false;
            setSaveStatus("error", "삭제 실패: " + formatErrorDetail(err));
          }
        });
        slot.imgBoxEl.appendChild(delBtn);
      });
      populatePhotoSlots(built.imgSlots, "thumb", previewImageCache, function () {
        if (token !== previewRenderToken) return;
      });
    }
    if (built.sigSlots && built.sigSlots.length > 0) {
      populateSigSlots(built.sigSlots, previewSigCache);
    }
  }

  var previewDebouncer = createDebouncer(renderPreviewPages, 300);

  var activePrintCleanup = null;

  function renderChecklistResult(data) {
    var box = document.getElementById("sc-checklist-box");
    if (!box) return;
    box.textContent = "";
    box.classList.remove("hidden");

    var head = el("div", "sc-chk-head");
    head.appendChild(el("span", "sc-chk-title", "🔍 인쇄 전 점검 결과"));
    var now = new Date();
    var ts = String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0") + ":" + String(now.getSeconds()).padStart(2, "0");
    head.appendChild(el("span", "muted sc-chk-time", ts + " 기준"));
    box.appendChild(head);

    var checks = (data && Array.isArray(data.checks)) ? data.checks : [];
    var warns = checks.filter(function (c) { return c && c.level === "warn"; });
    var infos = checks.filter(function (c) { return c && c.level === "info"; });

    if (warns.length === 0) {
      box.appendChild(el("div", "sc-chk-ok", "✓ 점검 결과 이상 없음"));
    } else {
      var list = el("div", "sc-chk-list");
      warns.forEach(function (w) {
        var det = el("details", "sc-chk-warn");
        det.open = true;
        det.appendChild(el("summary", "sc-chk-warn-sum", "⚠ " + w.title + " (" + w.count + ")"));
        if (Array.isArray(w.detail) && w.detail.length > 0) {
          var ul = el("ul", "sc-chk-ul");
          w.detail.forEach(function (d) { ul.appendChild(el("li", "", d)); });
          det.appendChild(ul);
        }
        list.appendChild(det);
      });
      box.appendChild(list);
    }

    if (infos.length > 0) {
      var ilist = el("div", "sc-chk-list");
      infos.forEach(function (info) {
        var det = el("details", "sc-chk-info");
        det.appendChild(el("summary", "sc-chk-info-sum", "ℹ " + info.title));
        if (Array.isArray(info.detail) && info.detail.length > 0) {
          var ul = el("ul", "sc-chk-ul");
          info.detail.forEach(function (d) { ul.appendChild(el("li", "", d)); });
          det.appendChild(ul);
        }
        ilist.appendChild(det);
      });
      box.appendChild(ilist);
    }
  }

  async function runChecklist() {
    if (!state.currentMonthId || !global.scApi) return null;
    flushAllPending();
    var mid = state.currentMonthId;
    var box = document.getElementById("sc-checklist-box");
    if (box) {
      box.textContent = "";
      box.classList.remove("hidden");
      box.appendChild(el("div", "muted", "🔍 인쇄 전 점검 확인 중…"));
    }
    try {
      var data = await global.scApi("GET", "/api/months/" + mid + "/checklist");
      if (state.currentMonthId === mid) {
        renderChecklistResult(data);
      }
      return data;
    } catch (err) {
      if (box) {
        box.textContent = "";
        box.appendChild(el("div", "sc-modal-err", "점검 실패: " + formatErrorDetail(err)));
      }
      return null;
    }
  }

  async function handleExportXlsx() {
    if (!state.currentMonthId || !state.currentMonth) return;
    var parts = selectedPdfParts();
    if (parts.length === 0) {
      setSaveStatus("error", "내보낼 페이지를 1개 이상 선택하세요.");
      return;
    }
    flushAllPending();
    var xlsxBtn = document.getElementById("btn-sc-export-xlsx");
    var msgEl = document.getElementById("sc-export-msg");
    if (xlsxBtn) xlsxBtn.disabled = true;
    try {
      var invokeFn = global.__TAURI__ && global.__TAURI__.core && typeof global.__TAURI__.core.invoke === "function"
        ? global.__TAURI__.core.invoke
        : (global.__TAURI__ && typeof global.__TAURI__.invoke === "function" ? global.__TAURI__.invoke : null);
      if (!invokeFn) {
        throw new Error("Tauri 런타임이 필요합니다.");
      }
      var res = await invokeFn("periodic_export_xlsx", {
        monthId: state.currentMonthId,
        parts: parts
      });
      if (res && res.status === "cancelled") {
        return;
      }
      if (msgEl && res && res.fileName) {
        msgEl.textContent = "엑셀 저장 완료: " + res.fileName;
      }
    } catch (err) {
      var parsed = global.scApi && typeof global.scApi.parseTauriError === "function"
        ? global.scApi.parseTauriError(err)
        : { detail: err && err.message ? err.message : String(err) };
      var msg = formatErrorDetail({ detail: parsed.detail });
      if (msgEl) msgEl.textContent = msg;
      setSaveStatus("error", msg);
    } finally {
      if (xlsxBtn) xlsxBtn.disabled = !state.currentMonth;
    }
  }

  async function handleExportPdf() {
    if (!state.currentMonthId || !state.currentMonth || !state.currentSite || !global.scPages) return;
    var parts = selectedPdfParts();
    if (parts.length === 0) {
      setSaveStatus("error", "인쇄할 페이지를 1개 이상 선택하세요.");
      return;
    }
    flushAllPending();
    var expBtn = document.getElementById("btn-sc-export-pdf");
    var msgEl = document.getElementById("sc-export-msg");
    if (expBtn) expBtn.disabled = true;

    try {
      var warnNotice = "";
      try {
        var chkData = await global.scApi("GET", "/api/months/" + state.currentMonthId + "/checklist");
        var warns = (chkData && Array.isArray(chkData.checks)) ? chkData.checks.filter(function (c) { return c && c.level === "warn"; }) : [];
        if (warns.length > 0) {
          renderChecklistResult(chkData);
          warnNotice = "⚠ 점검 경고 " + warns.length + "건 있음 — ";
        }
      } catch (_) {}

      var built = typeof global.scPages.buildScPagesWithSlots === "function"
        ? global.scPages.buildScPagesWithSlots(state.currentMonth, state.currentSite, { parts: parts })
        : { pages: global.scPages.buildScPagesDom(state.currentMonth, state.currentSite, { parts: parts }), imgSlots: [] };

      var printContainer = document.getElementById("print-all-container");
      if (!printContainer) {
        global.print();
        return;
      }
      if (activePrintCleanup) {
        window.removeEventListener("afterprint", activePrintCleanup);
        activePrintCleanup();
      }
      printContainer.textContent = "";
      built.pages.forEach(function (p) {
        printContainer.appendChild(p);
      });

      var allImageSlots = (built.imgSlots || []).concat(built.sigSlots || []);
      if (built.sigSlots && built.sigSlots.length > 0) {
        await populateSigSlots(built.sigSlots, previewSigCache);
      }
      if (built.imgSlots && built.imgSlots.length > 0) {
        var total = built.imgSlots.length;
        if (msgEl) msgEl.textContent = "이미지 준비 중 0/" + total;
        var printCache = {};
        await populatePhotoSlots(built.imgSlots, "print", printCache, function (done, tot) {
          if (msgEl) msgEl.textContent = "이미지 준비 중 " + done + "/" + tot;
        });
      }
      if (allImageSlots.length > 0) {
        var timedOut = false;
        await Promise.race([
          Promise.all(allImageSlots.map(function (s) {
            return s.imgEl && typeof s.imgEl.decode === "function"
              ? s.imgEl.decode().catch(function () {})
              : Promise.resolve();
          })),
          new Promise(function (resolve) {
            setTimeout(function () { timedOut = true; resolve(); }, 30000);
          })
        ]);
        if (timedOut && msgEl) {
          msgEl.textContent = warnNotice + "일부 이미지 준비 시간 초과 — 인쇄 창에서 'PDF로 저장'을 선택하세요";
        } else if (msgEl) {
          msgEl.textContent = warnNotice + "인쇄 창에서 'PDF로 저장'을 선택하세요";
        }
      } else if (msgEl) {
        msgEl.textContent = warnNotice + "인쇄 창에서 'PDF로 저장'을 선택하세요";
      }

      document.body.classList.add("printing-all");
      activePrintCleanup = function () {
        document.body.classList.remove("printing-all");
        printContainer.textContent = "";
        activePrintCleanup = null;
      };
      window.addEventListener("afterprint", activePrintCleanup, { once: true });
      global.print();
    } finally {
      if (expBtn) expBtn.disabled = !state.currentMonth;
    }
  }

  function renderGapjiSummary() {
    var tbody = document.getElementById("sc-gapji-tbody");
    var tfoot = document.getElementById("sc-gapji-tfoot");
    var cards = document.getElementById("sc-gapji-metrics");
    if (!tbody || !tfoot || !cards) return;

    tbody.textContent = "";
    tfoot.textContent = "";
    cards.textContent = "";

    var gapji = state.currentMonth && state.currentMonth.gapji ? state.currentMonth.gapji : null;
    if (!gapji) {
      var emptyTr = el("tr");
      var emptyTd = el("td", "muted sc-center", state.currentSiteId ? "월을 선택하거나 새 달을 만들어 주세요." : "현장을 선택하거나 새 현장을 만들어 주세요.");
      emptyTd.colSpan = 5;
      emptyTr.appendChild(emptyTd);
      tbody.appendChild(emptyTr);
      return;
    }

    var metricItems = [
      ["안전관리비 예산", formatCurrencyZero(gapji.safety_budget) + "원"],
      ["진행률", ratioToPercent(gapji.progress_rate) + "%"],
      ["공정률 기준액", formatCurrencyZero(gapji.base_amount) + "원"],
      ["실사용액(누계)", formatCurrencyZero(gapji.used) + "원"],
      ["잔액(미사용)", formatCurrencyZero(gapji.unused) + "원"]
    ];
    metricItems.forEach(function (pair) {
      var box = el("div", "sc-metric-box");
      box.appendChild(el("div", "sc-metric-label", pair[0]));
      box.appendChild(el("div", "sc-metric-value", pair[1]));
      cards.appendChild(box);
    });

    (gapji.categories || []).forEach(function (row) {
      var tr = el("tr");
      tr.appendChild(el("td", "", row.name));
      tr.appendChild(el("td", "sc-num", formatCurrency(row.prev)));
      tr.appendChild(el("td", "sc-num", formatCurrency(row.cur)));
      tr.appendChild(el("td", "sc-num", formatCurrency(row.cum)));
      tr.appendChild(el("td", "sc-num", ratioToPercent(row.ratio).toFixed(2) + "%"));
      tbody.appendChild(tr);
    });

    var tot = gapji.total || {};
    var ftr = el("tr");
    ftr.appendChild(el("th", "", "합 계"));
    ftr.appendChild(el("th", "sc-num", formatCurrency(tot.prev)));
    ftr.appendChild(el("th", "sc-num", formatCurrency(tot.cur)));
    ftr.appendChild(el("th", "sc-num", formatCurrency(tot.cum)));
    ftr.appendChild(el("th", "sc-num", ratioToPercent(tot.ratio).toFixed(2) + "%"));
    tfoot.appendChild(ftr);
    previewDebouncer.schedule();
  }

  async function selectMonth(monthId) {
    flushAllPending();
    previewImageCache = {};
    var chkBox = document.getElementById("sc-checklist-box");
    if (chkBox) { chkBox.textContent = ""; chkBox.classList.add("hidden"); }
    var token = ++state.monthReqToken;
    state.currentMonthId = monthId || null;
    if (!monthId) {
      state.currentMonth = null;
      saveLastSelection(state.currentSiteId, null);
      renderMonthSelect();
      renderMonthFields();
      renderGapjiSummary();
      if (global.scItems && typeof global.scItems.render === "function") {
        global.scItems.render(null);
      }
      if (global.scPhotos && typeof global.scPhotos.render === "function") {
        global.scPhotos.render(null);
      }
      if (global.scEvidence && typeof global.scEvidence.render === "function") {
        global.scEvidence.render(null);
      }
      if (global.scAi && typeof global.scAi.setMonth === "function") {
        global.scAi.setMonth(null);
      }
      return;
    }
    try {
      var m = await global.scApi("GET", "/api/months/" + monthId);
      if (token !== state.monthReqToken) return;
      state.currentMonth = m;
      state.currentMonthId = m.id;
      saveLastSelection(state.currentSiteId, m.id);
      renderMonthSelect();
      renderMonthFields();
      renderGapjiSummary();
      if (global.scItems && typeof global.scItems.render === "function") {
        global.scItems.render(m);
      }
      if (global.scPhotos && typeof global.scPhotos.render === "function") {
        global.scPhotos.render(m);
      }
      if (global.scEvidence && typeof global.scEvidence.render === "function") {
        global.scEvidence.render(m);
      }
      if (global.scAi && typeof global.scAi.setMonth === "function") {
        global.scAi.setMonth(m.id);
      }
    } catch (err) {
      if (token !== state.monthReqToken) return;
      setSaveStatus("error", "월 불러오기 실패");
    }
  }

  async function selectSite(siteId, preferredMonthId) {
    flushAllPending();
    var token = ++state.siteReqToken;
    state.currentSiteId = siteId || null;
    if (!siteId) {
      state.currentSite = null;
      state.months = [];
      await selectMonth(null);
      renderSiteSelect();
      renderSiteFields();
      return;
    }
    try {
      var site = await global.scApi("GET", "/api/sites/" + siteId);
      var months = await global.scApi("GET", "/api/sites/" + siteId + "/months");
      if (token !== state.siteReqToken) return;
      state.currentSite = site;
      state.months = Array.isArray(months) ? months : [];
      renderSiteSelect();
      renderSiteFields();

      var targetMonthId = null;
      if (preferredMonthId && state.months.some(function (m) { return m.id === preferredMonthId; })) {
        targetMonthId = preferredMonthId;
      } else if (state.months.length > 0) {
        targetMonthId = state.months[state.months.length - 1].id;
      }
      renderMonthSelect();
      await selectMonth(targetMonthId);
    } catch (err) {
      if (token !== state.siteReqToken) return;
      setSaveStatus("error", "현장 불러오기 실패");
    }
  }

  // 도우미(DR-120)용: 현재 현장·월·을지 항목 요약(텍스트) 및 월 다시 읽기
  function getAssistantContext() {
    var m = state.currentMonth;
    if (!state.currentSite || !m) return null;
    var items = Array.isArray(m.items) ? m.items : [];
    var lines = items.slice(0, 300).map(function (it) {
      return "#" + it.id + " 분류" + it.category + " | " + (it.used_date || "-") + " | " + (it.description || "-") +
        " | 수량 " + it.qty + " | 단가 " + it.unit_price + " | 금액 " + it.amount;
    });
    return {
      monthId: state.currentMonthId,
      items: items,
      text: "현장: " + (state.currentSite.name || "") + " / 월: " + (m.ym || "") + " (월 ID " + state.currentMonthId + ")\n" +
        "을지 항목 " + items.length + "건 (분류 1~9):\n" + (lines.join("\n") || "(항목 없음)")
    };
  }

  async function reloadMonth() {
    if (state.currentMonthId) await selectMonth(state.currentMonthId);
  }

  async function refresh() {
    var sites;
    try {
      sites = await global.scApi("GET", "/api/sites");
    } catch (err) {
      setSaveStatus("error", err && err.status === 503 ? "Tauri 런타임 없음" : "목록 조회 실패");
      return;
    }
    state.sites = Array.isArray(sites) ? sites : [];
    renderSiteSelect();

    if (state.sites.length === 0) {
      await selectSite(null);
      return;
    }

    var last = loadLastSelection();
    var targetSiteId = state.currentSiteId;
    if (!targetSiteId || !state.sites.some(function (s) { return s.id === targetSiteId; })) {
      targetSiteId = last.siteId && state.sites.some(function (s) { return s.id === last.siteId; })
        ? last.siteId
        : state.sites[0].id;
    }
    await selectSite(targetSiteId, last.monthId);
  }

  function closeModal(id) {
    var m = document.getElementById(id);
    if (m) m.classList.add("hidden");
  }

  function openNewSiteModal() {
    var modal = document.getElementById("sc-modal-new-site");
    if (!modal) return;
    var errEl = document.getElementById("sc-new-site-err");
    if (errEl) errEl.textContent = "";
    ["name", "company", "address", "ceo", "contract_amount", "period", "client", "safety_budget", "safety_manager", "site_manager"].forEach(function (f) {
      var inp = document.getElementById("sc-ns-" + f);
      if (inp) inp.value = "";
    });
    for (var c = 1; c <= 9; c++) {
      var op = document.getElementById("sc-ns-opening-" + c);
      if (op) op.value = "0";
    }
    modal.classList.remove("hidden");
    var nameInp = document.getElementById("sc-ns-name");
    if (nameInp) nameInp.focus();
  }

  async function submitNewSite() {
    var errEl = document.getElementById("sc-new-site-err");
    var name = (document.getElementById("sc-ns-name").value || "").trim();
    if (!name) {
      if (errEl) errEl.textContent = "현장명은 필수입니다.";
      return;
    }
    var opening = {};
    for (var c = 1; c <= 9; c++) {
      var v = Number((document.getElementById("sc-ns-opening-" + c) || {}).value || 0);
      opening[String(c)] = Number.isFinite(v) ? Math.round(v) : 0;
    }
    var payload = {
      name: name,
      company: document.getElementById("sc-ns-company").value || "",
      address: document.getElementById("sc-ns-address").value || "",
      ceo: document.getElementById("sc-ns-ceo").value || "",
      contract_amount: Math.round(Number(document.getElementById("sc-ns-contract_amount").value || 0)) || 0,
      period: document.getElementById("sc-ns-period").value || "",
      client: document.getElementById("sc-ns-client").value || "",
      safety_budget: Math.round(Number(document.getElementById("sc-ns-safety_budget").value || 0)) || 0,
      safety_manager: document.getElementById("sc-ns-safety_manager").value || "",
      site_manager: document.getElementById("sc-ns-site_manager").value || "",
      opening: opening
    };
    try {
      var created = await global.scApi("POST", "/api/sites", payload);
      closeModal("sc-modal-new-site");
      state.sites = await global.scApi("GET", "/api/sites");
      renderSiteSelect();
      await selectSite(created.id);
      setSaveStatus("saved", "저장됨 ✓");
    } catch (err) {
      if (errEl) errEl.textContent = formatErrorDetail(err);
    }
  }

  var pendingConflict = null;

  function openNewMonthModal() {
    if (!state.currentSiteId) return;
    var modal = document.getElementById("sc-modal-new-month");
    if (!modal) return;
    var errEl = document.getElementById("sc-new-month-err");
    if (errEl) errEl.textContent = "";

    var nextYm = "2026-11";
    if (state.months.length > 0) {
      var parts = state.months[state.months.length - 1].ym.split("-");
      if (parts.length === 2) {
        var y = parseInt(parts[0], 10);
        var m = parseInt(parts[1], 10) + 1;
        if (m > 12) { y += 1; m = 1; }
        nextYm = y + "-" + String(m).padStart(2, "0");
      }
    }
    document.getElementById("sc-nm-ym").value = nextYm;

    var copySel = document.getElementById("sc-nm-copy-from");
    copySel.textContent = "";
    copySel.appendChild(el("option", "", "복사 안 함 (0% 시작)")).value = "";
    state.months.forEach(function (m) {
      var opt = el("option", "", m.ym + " 정보 복사");
      opt.value = m.ym;
      copySel.appendChild(opt);
    });
    if (state.months.length > 0) {
      copySel.value = state.months[state.months.length - 1].ym;
    }
    modal.classList.remove("hidden");
  }

  async function submitNewMonth() {
    var errEl = document.getElementById("sc-new-month-err");
    var ym = (document.getElementById("sc-nm-ym").value || "").trim();
    var copyFrom = document.getElementById("sc-nm-copy-from").value || "";
    var payload = { ym: ym };
    if (copyFrom) payload.copy_from = copyFrom;

    try {
      var created = await global.scApi("POST", "/api/sites/" + state.currentSiteId + "/months", payload);
      closeModal("sc-modal-new-month");
      state.months = await global.scApi("GET", "/api/sites/" + state.currentSiteId + "/months");
      renderMonthSelect();
      await selectMonth(created.id);
      setSaveStatus("saved", "저장됨 ✓");
    } catch (err) {
      if (err && err.status === 409) {
        var existingId = err.detail && typeof err.detail === "object" ? err.detail.existing_month_id : null;
        pendingConflict = { ym: ym, copyFrom: copyFrom, existingMonthId: existingId };
        var msgEl = document.getElementById("sc-conflict-msg");
        if (msgEl) {
          msgEl.textContent = "'" + ym + "' 월이 이미 존재합니다. 덮어쓰면 기존 항목과 첨부 사진 파일이 모두 삭제되며 되돌릴 수 없습니다.";
        }
        document.getElementById("sc-modal-month-conflict").classList.remove("hidden");
        return;
      }
      if (errEl) errEl.textContent = formatErrorDetail(err);
    }
  }

  async function confirmOverwriteMonth() {
    if (!pendingConflict || !state.currentSiteId) return;
    var p = { ym: pendingConflict.ym, overwrite: true };
    if (pendingConflict.copyFrom) p.copy_from = pendingConflict.copyFrom;
    try {
      var created = await global.scApi("POST", "/api/sites/" + state.currentSiteId + "/months", p);
      pendingConflict = null;
      closeModal("sc-modal-month-conflict");
      closeModal("sc-modal-new-month");
      state.months = await global.scApi("GET", "/api/sites/" + state.currentSiteId + "/months");
      renderMonthSelect();
      await selectMonth(created.id);
      setSaveStatus("saved", "저장됨 ✓");
    } catch (err) {
      var errEl = document.getElementById("sc-new-month-err");
      if (errEl) errEl.textContent = formatErrorDetail(err);
      closeModal("sc-modal-month-conflict");
    }
  }

  function openPullPrevModal() {
    if (!state.currentMonthId) return;
    var modal = document.getElementById("sc-modal-pull-prev");
    if (!modal) return;
    document.getElementById("sc-pull-err").textContent = "";
    modal.classList.remove("hidden");
  }

  async function submitPullPrev() {
    if (!state.currentMonthId) return;
    var errEl = document.getElementById("sc-pull-err");
    try {
      await global.scApi("POST", "/api/months/" + state.currentMonthId + "/pull-previous", {
        progress: true
      });
      closeModal("sc-modal-pull-prev");
      await selectMonth(state.currentMonthId);
      setSaveStatus("saved", "저장됨 ✓");
    } catch (err) {
      if (errEl) errEl.textContent = formatErrorDetail(err);
    }
  }

  function openDeleteSiteModal() {
    if (!state.currentSite) return;
    var modal = document.getElementById("sc-modal-delete-site");
    if (!modal) return;
    document.getElementById("sc-del-site-msg").textContent =
      "'" + state.currentSite.name + "' 현장과 모든 월·항목 데이터가 영구 삭제됩니다. 되돌릴 수 없습니다. 삭제하려면 아래에 현장명을 정확히 입력하세요.";
    document.getElementById("sc-del-site-confirm-input").value = "";
    document.getElementById("sc-del-site-err").textContent = "";
    modal.classList.remove("hidden");
  }

  async function submitDeleteSite() {
    if (!state.currentSite) return;
    var typed = (document.getElementById("sc-del-site-confirm-input").value || "").trim();
    var errEl = document.getElementById("sc-del-site-err");
    if (typed !== state.currentSite.name) {
      if (errEl) errEl.textContent = "현장명이 일치하지 않습니다.";
      return;
    }
    if (global.scPhotos && typeof global.scPhotos.cancelAll === "function") {
      global.scPhotos.cancelAll();
    }
    if (global.scEvidence && typeof global.scEvidence.cancelAll === "function") {
      global.scEvidence.cancelAll();
    }
    try {
      await global.scApi("DELETE", "/api/sites/" + state.currentSite.id);
      closeModal("sc-modal-delete-site");
      state.currentSiteId = null;
      state.currentMonthId = null;
      await refresh();
      setSaveStatus("saved", "저장됨 ✓");
    } catch (err) {
      if (errEl) errEl.textContent = formatErrorDetail(err);
    }
  }

  async function handleDeleteMonth() {
    if (!state.currentMonthId || !state.currentMonth) return;
    if (!global.confirm("'" + state.currentMonth.ym + "' 월을 삭제하시겠습니까? 되돌릴 수 없습니다.")) return;
    if (global.scPhotos && typeof global.scPhotos.cancelAll === "function") {
      global.scPhotos.cancelAll();
    }
    if (global.scEvidence && typeof global.scEvidence.cancelAll === "function") {
      global.scEvidence.cancelAll();
    }
    try {
      await global.scApi("DELETE", "/api/months/" + state.currentMonthId);
      state.currentMonthId = null;
      await selectSite(state.currentSiteId);
      setSaveStatus("saved", "저장됨 ✓");
    } catch (err) {
      setSaveStatus("error", formatErrorDetail(err));
    }
  }

  function buildWorkspaceDom() {
    var root = document.getElementById("sc-workspace");
    if (!root) return;
    root.textContent = "";

    // Topbar
    var topbar = el("div", "sc-topbar");
    var left = el("div", "sc-topbar-group");
    var siteSel = el("select", "sc-select");
    siteSel.id = "sc-site-select";
    siteSel.setAttribute("aria-label", "현장 선택");
    var newSiteBtn = el("button", "btn-secondary sc-btn", "+ 새 현장");
    newSiteBtn.type = "button";
    newSiteBtn.id = "btn-sc-new-site";

    var monthSel = el("select", "sc-select");
    monthSel.id = "sc-month-select";
    monthSel.setAttribute("aria-label", "월 선택");
    var newMonthBtn = el("button", "btn-secondary sc-btn", "+ 새 달");
    newMonthBtn.type = "button";
    newMonthBtn.id = "btn-sc-new-month";

    left.appendChild(el("label", "sc-label", "현장"));
    left.appendChild(siteSel);
    left.appendChild(newSiteBtn);
    left.appendChild(el("label", "sc-label", "월"));
    left.appendChild(monthSel);
    left.appendChild(newMonthBtn);

    var saveBadge = el("span", "sc-save-status sc-save-saved", "저장됨 ✓");
    saveBadge.id = "sc-save-status";

    topbar.appendChild(left);
    topbar.appendChild(saveBadge);
    root.appendChild(topbar);

    var editZoomBar = el("div", "sc-edit-zoom-bar");
    var editZoomBadge = el("span", "sc-edit-zoom-badge", "편집 화면 " + Math.round(editZoom * 100) + "% (더블클릭=100%)");
    editZoomBadge.id = "sc-edit-zoom-badge";
    editZoomBadge.title = "Ctrl+마우스 휠로 편집 영역 확대/축소 · 더블클릭 시 100% 초기화";
    editZoomBar.appendChild(editZoomBadge);
    root.appendChild(editZoomBar);

    // Main grid
    var grid = el("div", "sc-grid");
    grid.id = "sc-edit-grid";
    grid.style.zoom = String(editZoom);

    function applyEditZoom() {
      grid.style.zoom = String(editZoom);
      editZoomBadge.textContent = "편집 화면 " + Math.round(editZoom * 100) + "% (더블클릭=100%)";
    }

    editZoomBadge.addEventListener("dblclick", function () {
      editZoom = 1.0;
      saveZoom(EDIT_ZOOM_KEY, editZoom);
      applyEditZoom();
    });

    if (!grid.dataset.wheelBound) {
      grid.dataset.wheelBound = "1";
      grid.addEventListener("wheel", function (e) {
        if (!e.ctrlKey) return;
        e.preventDefault();
        var next = stepZoom(editZoom, e.deltaY, 0.7, 1.5, 0.1);
        if (next === editZoom) return;
        editZoom = next;
        saveZoom(EDIT_ZOOM_KEY, editZoom);
        applyEditZoom();
      }, { passive: false });
    }

    // Left column: Month info + Site info
    var leftCol = el("div", "sc-col");

    // Month basic panel
    var monthPanel = el("div", "sc-panel");
    monthPanel.appendChild(el("h3", "sc-panel-title", "월 기본정보"));
    var mRow1 = el("div", "sc-form-row");
    mRow1.appendChild(el("label", "sc-field-label", "작성일"));
    var wdInp = el("input", "sc-input");
    wdInp.type = "text";
    wdInp.id = "sc-written-date";
    wdInp.placeholder = "예: 2026-10-31";
    mRow1.appendChild(wdInp);
    monthPanel.appendChild(mRow1);

    var mRow2 = el("div", "sc-form-row");
    mRow2.appendChild(el("label", "sc-field-label", "진행률 (%)"));
    var prInp = el("input", "sc-input");
    prInp.type = "number";
    prInp.id = "sc-progress-pct";
    prInp.min = "0";
    prInp.max = "100";
    prInp.step = "0.01";
    mRow2.appendChild(prInp);
    monthPanel.appendChild(mRow2);

    var mRow3 = el("div", "sc-form-row");
    mRow3.appendChild(el("label", "sc-field-label", "사진대지 날짜"));
    var dmSel = el("select", "sc-select");
    dmSel.id = "sc-site-date-mode";
    [["user", "사용자 일자 (기본)"], ["shot", "실제 촬영일"], ["receipt", "증빙 일자"]].forEach(function (optPair) {
      var o = el("option", "", optPair[1]);
      o.value = optPair[0];
      dmSel.appendChild(o);
    });
    mRow3.appendChild(dmSel);
    monthPanel.appendChild(mRow3);

    var mRow4 = el("div", "sc-form-row");
    mRow4.appendChild(el("label", "sc-field-label", "서명 표시"));
    var sigLbl = el("label", "sc-check-inline");
    var sigChk = document.createElement("input");
    sigChk.type = "checkbox";
    sigChk.id = "sc-show-signature";
    sigChk.checked = true;
    sigLbl.appendChild(sigChk);
    sigLbl.appendChild(document.createTextNode(" 갑지에 서명 이미지 겹치기"));
    mRow4.appendChild(sigLbl);
    monthPanel.appendChild(mRow4);

    var mRow5 = el("div", "sc-form-row");
    mRow5.appendChild(el("label", "sc-field-label", "증빙 기본 대지"));
    var evOptRow = el("div", "sc-ev-month-opts");
    var eppSel = el("select", "sc-select");
    eppSel.id = "sc-evidence-per-page";
    [[2, "2장/쪽"], [1, "1장/쪽"]].forEach(function (pair) {
      var o = el("option", "", pair[1]);
      o.value = String(pair[0]);
      eppSel.appendChild(o);
    });
    var efitSel = el("select", "sc-select");
    efitSel.id = "sc-evidence-fit";
    [["fit", "맞춤(fit)"], ["cover", "채우기(cover)"]].forEach(function (pair) {
      var o = el("option", "", pair[1]);
      o.value = pair[0];
      efitSel.appendChild(o);
    });
    var edmSel = el("select", "sc-select");
    edmSel.id = "sc-evidence-date-mode";
    [["receipt", "증빙 일자"], ["user", "사용자 일자"], ["shot", "실제 촬영일"]].forEach(function (pair) {
      var o = el("option", "", pair[1]);
      o.value = pair[0];
      edmSel.appendChild(o);
    });
    evOptRow.appendChild(eppSel);
    evOptRow.appendChild(efitSel);
    evOptRow.appendChild(edmSel);
    mRow5.appendChild(evOptRow);
    monthPanel.appendChild(mRow5);

    var mActions = el("div", "sc-panel-actions");
    var pullBtn = el("button", "btn-secondary sc-btn", "직전 달 진행률 가져오기");
    pullBtn.type = "button";
    pullBtn.id = "btn-sc-pull-prev";
    var delMonthBtn = el("button", "btn-secondary sc-btn sc-btn-danger", "월 삭제");
    delMonthBtn.type = "button";
    delMonthBtn.id = "btn-sc-delete-month";
    mActions.appendChild(pullBtn);
    mActions.appendChild(delMonthBtn);
    monthPanel.appendChild(mActions);
    leftCol.appendChild(monthPanel);

    // Site info & opening panel
    var sitePanel = el("div", "sc-panel");
    sitePanel.id = "sc-site-panel";
    sitePanel.appendChild(el("h3", "sc-panel-title", "현장 정보 및 개시누계"));
    var siteFieldDefs = [
      ["name", "현장명", "text"],
      ["company", "회사명", "text"],
      ["address", "현장주소", "text"],
      ["ceo", "대표자", "text"],
      ["contract_amount", "공사계약금액", "number"],
      ["period", "공사기간", "text"],
      ["client", "발주처", "text"],
      ["safety_budget", "안전관리비 예산", "number"],
      ["safety_manager", "안전관리자", "text"],
      ["site_manager", "현장소장", "text"]
    ];
    siteFieldDefs.forEach(function (def) {
      var r = el("div", "sc-form-row");
      r.appendChild(el("label", "sc-field-label", def[1]));
      var inp = el("input", "sc-input");
      inp.type = def[2];
      inp.id = "sc-site-" + def[0];
      r.appendChild(inp);
      sitePanel.appendChild(r);
    });

    sitePanel.appendChild(el("div", "sc-sub-title", "개시누계 (전월까지 기사용분)"));
    GAPJI_LABELS.forEach(function (pair) {
      var r = el("div", "sc-form-row");
      r.appendChild(el("label", "sc-field-label sc-field-label-wide", pair[1]));
      var inp = el("input", "sc-input sc-num");
      inp.type = "number";
      inp.id = "sc-opening-" + pair[0];
      r.appendChild(inp);
      sitePanel.appendChild(r);
    });

    sitePanel.appendChild(el("div", "sc-sub-title", "서명·도장 관리 (갑지 서명란 겹치기)"));
    [["safety", "안전관리자 서명"], ["site", "현장소장 서명"]].forEach(function (pair) {
      var role = pair[0];
      var box = el("div", "sc-sig-box");
      var topRow = el("div", "sc-sig-top");
      topRow.appendChild(el("span", "sc-sig-role-lbl", pair[1]));
      var btns = el("div", "sc-topbar-group");
      var fin = el("input", "hidden");
      fin.type = "file";
      fin.accept = "image/*";
      fin.id = "sc-sig-file-" + role;
      var upBtn = el("button", "btn-secondary sc-btn sc-btn-xs", "업로드");
      upBtn.type = "button";
      upBtn.id = "btn-sc-sig-upload-" + role;
      var delBtn = el("button", "btn-danger sc-btn sc-btn-xs", "삭제");
      delBtn.type = "button";
      delBtn.id = "btn-sc-sig-del-" + role;
      btns.appendChild(fin);
      btns.appendChild(upBtn);
      btns.appendChild(delBtn);
      topRow.appendChild(btns);
      box.appendChild(topRow);

      var thumb = el("div", "sc-sig-thumb");
      thumb.id = "sc-sig-thumb-" + role;
      box.appendChild(thumb);

      var adjRow = el("div", "sc-sig-adj");
      [["dx", "X(pt)", -150, 150, 1], ["dy", "Y(pt)", -150, 150, 1], ["scale", "배율", 0.3, 3.0, 0.05], ["rot", "회전°", -180, 180, 1]].forEach(function (def) {
        var wrap = el("label", "sc-sig-adj-field");
        wrap.appendChild(el("span", "", def[1]));
        var inp = el("input", "sc-input sc-sig-adj-inp");
        inp.type = "number";
        inp.id = "sc-sig-" + role + "-" + def[0];
        inp.min = String(def[2]);
        inp.max = String(def[3]);
        inp.step = String(def[4]);
        wrap.appendChild(inp);
        adjRow.appendChild(wrap);
      });
      var resetBtn = el("button", "btn-secondary sc-btn sc-btn-xs", "기본값");
      resetBtn.type = "button";
      resetBtn.id = "btn-sc-sig-reset-" + role;
      adjRow.appendChild(resetBtn);
      box.appendChild(adjRow);
      sitePanel.appendChild(box);
    });

    var sActions = el("div", "sc-panel-actions");
    var delSiteBtn = el("button", "btn-secondary sc-btn sc-btn-danger", "현장 삭제");
    delSiteBtn.type = "button";
    delSiteBtn.id = "btn-sc-delete-site";
    sActions.appendChild(delSiteBtn);
    sitePanel.appendChild(sActions);
    leftCol.appendChild(sitePanel);

    var backupDetails = document.createElement("details");
    backupDetails.className = "sc-panel sc-backup-panel";
    backupDetails.id = "sc-backup-panel";
    var backupSummary = document.createElement("summary");
    backupSummary.className = "sc-panel-title sc-backup-summary";
    backupSummary.textContent = "백업 / 복원 (폴더)";
    backupDetails.appendChild(backupSummary);

    var backupDesc = el("p", "muted", "주기별 서류 DB·현장사진·증빙사진·서명을 폴더 단위로 백업하거나 복원합니다.");
    backupDesc.style.fontSize = "12px";
    backupDesc.style.margin = "8px 0";
    backupDetails.appendChild(backupDesc);

    var backupBtns = el("div", "sc-panel-actions");
    var backupSaveBtn = el("button", "btn-secondary sc-btn", "백업 폴더에 저장");
    backupSaveBtn.type = "button";
    backupSaveBtn.id = "btn-sc-backup-export";
    var backupRestoreBtn = el("button", "btn-secondary sc-btn", "백업에서 복원…");
    backupRestoreBtn.type = "button";
    backupRestoreBtn.id = "btn-sc-backup-restore";
    backupBtns.appendChild(backupSaveBtn);
    backupBtns.appendChild(backupRestoreBtn);
    backupDetails.appendChild(backupBtns);

    var backupMsg = el("div", "sc-export-msg muted");
    backupMsg.id = "sc-backup-msg";
    backupDetails.appendChild(backupMsg);

    var orphanWrap = el("div", "sc-orphan-section");
    orphanWrap.style.marginTop = "12px";
    orphanWrap.style.paddingTop = "10px";
    orphanWrap.style.borderTop = "1px solid var(--border, #334155)";
    var orphanTitle = el("div", "sc-orphan-title", "사진 파일 정리");
    orphanTitle.style.fontWeight = "600";
    orphanTitle.style.fontSize = "13px";
    orphanTitle.style.marginBottom = "4px";
    orphanWrap.appendChild(orphanTitle);
    var orphanDesc = el("p", "muted", "DB에서 삭제되었으나 폴더에 남은 미사용 사진 파일(최근 10분 제외)을 찾아 정리합니다.");
    orphanDesc.style.fontSize = "12px";
    orphanDesc.style.margin = "4px 0 8px";
    orphanWrap.appendChild(orphanDesc);
    var orphanBtns = el("div", "sc-panel-actions");
    var orphanScanBtn = el("button", "btn-secondary sc-btn", "고아 파일 찾기");
    orphanScanBtn.type = "button";
    orphanScanBtn.id = "btn-sc-orphan-scan";
    var orphanDelBtn = el("button", "btn-danger sc-btn", "삭제");
    orphanDelBtn.type = "button";
    orphanDelBtn.id = "btn-sc-orphan-delete";
    orphanDelBtn.disabled = true;
    orphanBtns.appendChild(orphanScanBtn);
    orphanBtns.appendChild(orphanDelBtn);
    orphanWrap.appendChild(orphanBtns);
    var orphanMsg = el("div", "sc-export-msg muted");
    orphanMsg.id = "sc-orphan-msg";
    orphanWrap.appendChild(orphanMsg);
    backupDetails.appendChild(orphanWrap);
    leftCol.appendChild(backupDetails);

    // Right column: Gapji summary
    var rightCol = el("div", "sc-col");
    var gapjiPanel = el("div", "sc-panel sc-gapji-panel");
    gapjiPanel.appendChild(el("h3", "sc-panel-title", "갑지 요약표 (사용내역 집계)"));
    var metrics = el("div", "sc-gapji-metrics");
    metrics.id = "sc-gapji-metrics";
    gapjiPanel.appendChild(metrics);

    var table = el("table", "sc-table");
    var thead = el("thead");
    var htr = el("tr");
    ["항목", "전월까지 누계", "금회 사용액", "누계", "사용비율"].forEach(function (h, idx) {
      htr.appendChild(el("th", idx > 0 ? "sc-num" : "", h));
    });
    thead.appendChild(htr);
    var tbody = el("tbody");
    tbody.id = "sc-gapji-tbody";
    var tfoot = el("tfoot");
    tfoot.id = "sc-gapji-tfoot";
    table.appendChild(thead);
    table.appendChild(tbody);
    table.appendChild(tfoot);
    gapjiPanel.appendChild(table);
    rightCol.appendChild(gapjiPanel);

    var itemsPanel = el("div", "sc-panel sc-items-panel");
    var itemsHead = el("div", "sc-items-head");
    itemsHead.appendChild(el("h3", "sc-panel-title", "을지 항목 (카테고리별 사용내역)"));
    var totalSpan = el("span", "sc-items-total", "₩0");
    totalSpan.id = "sc-items-total";
    itemsHead.appendChild(totalSpan);
    itemsPanel.appendChild(itemsHead);

    var accordionsBox = el("div", "sc-accordions");
    accordionsBox.id = "sc-category-accordions";
    itemsPanel.appendChild(accordionsBox);
    rightCol.appendChild(itemsPanel);

    if (global.scItems && typeof global.scItems.mount === "function") {
      global.scItems.mount(accordionsBox, {
        scApi: global.scApi,
        getMonthId: function () { return state.currentMonthId; },
        getMonthData: function () { return state.currentMonth; },
        setSaveStatus: setSaveStatus,
        onMonthDataUpdated: function (fresh) {
          state.currentMonth = fresh;
          renderGapjiSummary();
        }
      });
    }

    var photosPanel = el("div", "sc-panel sc-photos-panel");
    photosPanel.id = "sc-photos-panel";

    var photoTabBar = el("div", "sc-photo-tabs");
    var tabSiteBtn = el("button", "sc-photo-tab active", "현장사진");
    tabSiteBtn.type = "button";
    tabSiteBtn.id = "sc-tab-site-photos";
    tabSiteBtn.title = "연결 증빙을 선택하면 날짜·내용이 증빙 기준으로 동기화됩니다";
    var tabEvBtn = el("button", "sc-photo-tab", "증빙사진");
    tabEvBtn.type = "button";
    tabEvBtn.id = "sc-tab-ev-photos";
    tabEvBtn.title = "증빙사진 카드의 '현장사진 연결' 버튼으로 현장사진(검수)을 연결하면, 현장사진의 날짜·내용이 증빙 내용 기준으로 자동 맞춰집니다.";
    photoTabBar.appendChild(tabSiteBtn);
    photoTabBar.appendChild(tabEvBtn);
    photosPanel.appendChild(photoTabBar);

    var siteBody = el("div");
    siteBody.id = "sc-photos-tab-body";
    var evBody = el("div", "hidden");
    evBody.id = "sc-ev-tab-body";
    photosPanel.appendChild(siteBody);
    photosPanel.appendChild(evBody);
    rightCol.appendChild(photosPanel);

    tabSiteBtn.addEventListener("click", function () {
      tabSiteBtn.classList.add("active");
      tabEvBtn.classList.remove("active");
      siteBody.classList.remove("hidden");
      evBody.classList.add("hidden");
      if (global.scPhotos && typeof global.scPhotos.setTabActive === "function") {
        global.scPhotos.setTabActive(true);
      }
      if (global.scEvidence && typeof global.scEvidence.setTabActive === "function") {
        global.scEvidence.setTabActive(false);
      }
    });
    tabEvBtn.addEventListener("click", function () {
      tabEvBtn.classList.add("active");
      tabSiteBtn.classList.remove("active");
      evBody.classList.remove("hidden");
      siteBody.classList.add("hidden");
      if (global.scPhotos && typeof global.scPhotos.setTabActive === "function") {
        global.scPhotos.setTabActive(false);
      }
      if (global.scEvidence && typeof global.scEvidence.setTabActive === "function") {
        global.scEvidence.setTabActive(true);
      }
    });

    if (global.scPhotos && typeof global.scPhotos.mount === "function") {
      global.scPhotos.mount(siteBody, {
        scApi: global.scApi,
        getMonthId: function () { return state.currentMonthId; },
        getMonthData: function () { return state.currentMonth; },
        setSaveStatus: setSaveStatus,
        onMonthDataUpdated: function (fresh) {
          state.currentMonth = fresh;
          if (global.scEvidence && typeof global.scEvidence.render === "function") {
            global.scEvidence.render(fresh);
          }
          previewDebouncer.schedule();
        }
      });
    }
    if (global.scEvidence && typeof global.scEvidence.mount === "function") {
      global.scEvidence.mount(evBody, {
        scApi: global.scApi,
        getMonthId: function () { return state.currentMonthId; },
        getMonthData: function () { return state.currentMonth; },
        setSaveStatus: setSaveStatus,
        onMonthDataUpdated: function (fresh) {
          state.currentMonth = fresh;
          if (global.scPhotos && typeof global.scPhotos.render === "function") {
            global.scPhotos.render(fresh);
          }
          previewDebouncer.schedule();
        },
        onPhotoDeleted: evictPreviewImageCache,
        onItemsChanged: async function () {
          if (state.currentMonthId) {
            await selectMonth(state.currentMonthId);
          }
        }
      });
    }

    var aiPanel = el("div", "sc-panel sc-ai-panel");
    aiPanel.id = "sc-ai-panel";
    rightCol.appendChild(aiPanel);
    if (global.scAi && typeof global.scAi.mount === "function") {
      global.scAi.mount(aiPanel, {
        flush: flushAllPending,
        onApplied: async function () {
          if (state.currentMonthId) {
            await selectMonth(state.currentMonthId);
          }
        }
      });
    }

    grid.appendChild(leftCol);
    grid.appendChild(rightCol);
    root.appendChild(grid);

    // Preview & PDF export panel
    var prevPanel = el("div", "sc-panel sc-preview-panel");
    var prevHead = el("div", "sc-preview-head");
    var prevLeft = el("div", "sc-topbar-group");
    prevLeft.appendChild(el("h3", "sc-panel-title", "A4 미리보기 · PDF 저장"));
    var toggleBtn = el("button", "btn-secondary sc-btn", "접기");
    toggleBtn.type = "button";
    toggleBtn.id = "btn-sc-preview-toggle";
    toggleBtn.addEventListener("click", function () {
      previewCollapsed = !previewCollapsed;
      toggleBtn.textContent = previewCollapsed ? "펼치기" : "접기";
      var vp = document.getElementById("sc-preview-viewport");
      if (vp) vp.classList.toggle("hidden", previewCollapsed);
      if (!previewCollapsed) renderPreviewPages();
    });
    prevLeft.appendChild(toggleBtn);

    var zoomOut = el("button", "btn-secondary sc-btn", "−");
    zoomOut.type = "button";
    zoomOut.id = "btn-sc-zoom-out";
    var zoomTxt = el("span", "sc-zoom-pct", Math.round(previewZoom * 100) + "%");
    zoomTxt.id = "sc-zoom-pct";
    var zoomIn = el("button", "btn-secondary sc-btn", "+");
    zoomIn.type = "button";
    zoomIn.id = "btn-sc-zoom-in";
    zoomOut.addEventListener("click", function () {
      previewZoom = stepZoom(previewZoom, 100, 0.3, 1.2, 0.1);
      saveZoom(PREVIEW_ZOOM_KEY, previewZoom);
      zoomTxt.textContent = Math.round(previewZoom * 100) + "%";
      renderPreviewPages();
    });
    zoomIn.addEventListener("click", function () {
      previewZoom = stepZoom(previewZoom, -100, 0.3, 1.2, 0.1);
      saveZoom(PREVIEW_ZOOM_KEY, previewZoom);
      zoomTxt.textContent = Math.round(previewZoom * 100) + "%";
      renderPreviewPages();
    });
    prevLeft.appendChild(zoomOut);
    prevLeft.appendChild(zoomTxt);
    prevLeft.appendChild(zoomIn);

    var prevRight = el("div", "sc-topbar-group");
    [["cover", "표지"], ["gapji", "갑지"], ["eulji", "을지"], ["photos", "사진대지"], ["evidence", "증빙"]].forEach(function (pair) {
      var lbl = el("label", "sc-check-inline");
      var chk = document.createElement("input");
      chk.type = "checkbox";
      chk.id = "sc-part-" + pair[0];
      chk.checked = true;
      chk.addEventListener("change", renderPreviewPages);
      lbl.appendChild(chk);
      lbl.appendChild(document.createTextNode(" " + pair[1]));
      prevRight.appendChild(lbl);
    });
    var chkBtn = el("button", "btn-secondary sc-btn", "인쇄 전 점검");
    chkBtn.type = "button";
    chkBtn.id = "btn-sc-checklist";
    chkBtn.disabled = true;
    chkBtn.addEventListener("click", runChecklist);
    prevRight.appendChild(chkBtn);

    var expBtn = el("button", "btn-primary sc-btn", "인쇄 / PDF 저장");
    expBtn.type = "button";
    expBtn.id = "btn-sc-export-pdf";
    expBtn.disabled = true;
    expBtn.addEventListener("click", handleExportPdf);
    prevRight.appendChild(expBtn);

    var xlsxBtn = el("button", "btn-secondary sc-btn", "엑셀(.xlsx) 저장");
    xlsxBtn.type = "button";
    xlsxBtn.id = "btn-sc-export-xlsx";
    xlsxBtn.disabled = true;
    xlsxBtn.addEventListener("click", handleExportXlsx);
    prevRight.appendChild(xlsxBtn);

    prevHead.appendChild(prevLeft);
    prevHead.appendChild(prevRight);
    prevPanel.appendChild(prevHead);

    var expMsg = el("div", "sc-export-msg muted");
    expMsg.id = "sc-export-msg";
    prevPanel.appendChild(expMsg);

    var chkBox = el("div", "sc-chk-box hidden");
    chkBox.id = "sc-checklist-box";
    prevPanel.appendChild(chkBox);

    var viewport = el("div", "sc-preview-viewport");
    viewport.id = "sc-preview-viewport";
    if (!viewport.dataset.wheelBound) {
      viewport.dataset.wheelBound = "1";
      viewport.addEventListener("wheel", function (e) {
        if (!e.ctrlKey) return;
        e.preventDefault();
        var next = stepZoom(previewZoom, e.deltaY, 0.3, 1.2, 0.1);
        if (next === previewZoom) return;
        previewZoom = next;
        saveZoom(PREVIEW_ZOOM_KEY, previewZoom);
        zoomTxt.textContent = Math.round(previewZoom * 100) + "%";
        schedulePreviewZoomRender();
      }, { passive: false });
    }
    prevPanel.appendChild(viewport);
    root.appendChild(prevPanel);

    // Modals
    root.appendChild(buildNewSiteModal());
    root.appendChild(buildNewMonthModal());
    root.appendChild(buildConflictModal());
    root.appendChild(buildPullPrevModal());
    root.appendChild(buildDeleteSiteModal());
    root.appendChild(buildRestoreBackupModal());
  }

  function makeModalShell(id, titleText) {
    var backdrop = el("div", "sc-modal-backdrop hidden");
    backdrop.id = id;
    var box = el("div", "sc-modal-box");
    box.appendChild(el("h3", "sc-modal-title", titleText));
    backdrop.appendChild(box);
    return { backdrop: backdrop, box: box };
  }

  function buildNewSiteModal() {
    var m = makeModalShell("sc-modal-new-site", "새 현장 등록");
    var defs = [
      ["name", "현장명 *", "text"],
      ["company", "회사명", "text"],
      ["address", "현장주소", "text"],
      ["ceo", "대표자", "text"],
      ["contract_amount", "공사계약금액", "number"],
      ["period", "공사기간", "text"],
      ["client", "발주처", "text"],
      ["safety_budget", "안전관리비 예산", "number"],
      ["safety_manager", "안전관리자", "text"],
      ["site_manager", "현장소장", "text"]
    ];
    defs.forEach(function (d) {
      var r = el("div", "sc-form-row");
      r.appendChild(el("label", "sc-field-label", d[1]));
      var inp = el("input", "sc-input");
      inp.type = d[2];
      inp.id = "sc-ns-" + d[0];
      r.appendChild(inp);
      m.box.appendChild(r);
    });
    m.box.appendChild(el("div", "sc-sub-title", "개시누계 1~9"));
    GAPJI_LABELS.forEach(function (pair) {
      var r = el("div", "sc-form-row");
      r.appendChild(el("label", "sc-field-label sc-field-label-wide", pair[1]));
      var inp = el("input", "sc-input sc-num");
      inp.type = "number";
      inp.id = "sc-ns-opening-" + pair[0];
      inp.value = "0";
      r.appendChild(inp);
      m.box.appendChild(r);
    });
    var err = el("div", "sc-modal-err");
    err.id = "sc-new-site-err";
    m.box.appendChild(err);
    var btns = el("div", "sc-modal-actions");
    var cancel = el("button", "btn-secondary sc-btn", "취소");
    cancel.type = "button";
    cancel.addEventListener("click", function () { closeModal("sc-modal-new-site"); });
    var ok = el("button", "btn-primary sc-btn", "등록");
    ok.type = "button";
    ok.id = "btn-sc-ns-submit";
    ok.addEventListener("click", submitNewSite);
    btns.appendChild(cancel);
    btns.appendChild(ok);
    m.box.appendChild(btns);
    return m.backdrop;
  }

  function buildNewMonthModal() {
    var m = makeModalShell("sc-modal-new-month", "새 달 생성");
    var r1 = el("div", "sc-form-row");
    r1.appendChild(el("label", "sc-field-label", "연월 (YYYY-MM)"));
    var ymInp = el("input", "sc-input");
    ymInp.type = "text";
    ymInp.id = "sc-nm-ym";
    ymInp.placeholder = "2026-11";
    r1.appendChild(ymInp);
    m.box.appendChild(r1);

    var r2 = el("div", "sc-form-row");
    r2.appendChild(el("label", "sc-field-label", "전월 설정 복사"));
    var sel = el("select", "sc-select");
    sel.id = "sc-nm-copy-from";
    r2.appendChild(sel);
    m.box.appendChild(r2);

    var r3 = el("p", "muted", "새 달은 비어 있는 상태로 시작하며 전월 누계가 자동으로 이월됩니다.");
    r3.style.fontSize = "12.5px";
    r3.style.margin = "8px 0 0";
    m.box.appendChild(r3);

    var err = el("div", "sc-modal-err");
    err.id = "sc-new-month-err";
    m.box.appendChild(err);

    var btns = el("div", "sc-modal-actions");
    var cancel = el("button", "btn-secondary sc-btn", "취소");
    cancel.type = "button";
    cancel.addEventListener("click", function () { closeModal("sc-modal-new-month"); });
    var ok = el("button", "btn-primary sc-btn", "생성");
    ok.type = "button";
    ok.id = "btn-sc-nm-submit";
    ok.addEventListener("click", submitNewMonth);
    btns.appendChild(cancel);
    btns.appendChild(ok);
    m.box.appendChild(btns);
    return m.backdrop;
  }

  function buildConflictModal() {
    var m = makeModalShell("sc-modal-month-conflict", "기존 월 덮어쓰기 확인");
    var msg = el("p", "sc-modal-warn");
    msg.id = "sc-conflict-msg";
    m.box.appendChild(msg);
    var btns = el("div", "sc-modal-actions");
    var cancel = el("button", "btn-secondary sc-btn", "취소");
    cancel.type = "button";
    cancel.addEventListener("click", function () {
      pendingConflict = null;
      closeModal("sc-modal-month-conflict");
    });
    var ok = el("button", "btn-primary sc-btn sc-btn-danger", "덮어쓰기 실행");
    ok.type = "button";
    ok.id = "btn-sc-overwrite-confirm";
    ok.addEventListener("click", confirmOverwriteMonth);
    btns.appendChild(cancel);
    btns.appendChild(ok);
    m.box.appendChild(btns);
    return m.backdrop;
  }

  function buildPullPrevModal() {
    var m = makeModalShell("sc-modal-pull-prev", "직전 달 진행률 가져오기");
    var note = el("p", "muted", "직전 달의 진행률을 현재 달에 적용합니다.");
    note.style.fontSize = "13px";
    note.style.margin = "0 0 8px";
    m.box.appendChild(note);

    var err = el("div", "sc-modal-err");
    err.id = "sc-pull-err";
    m.box.appendChild(err);

    var btns = el("div", "sc-modal-actions");
    var cancel = el("button", "btn-secondary sc-btn", "취소");
    cancel.type = "button";
    cancel.addEventListener("click", function () { closeModal("sc-modal-pull-prev"); });
    var ok = el("button", "btn-primary sc-btn", "가져오기");
    ok.type = "button";
    ok.id = "btn-sc-pull-submit";
    ok.addEventListener("click", submitPullPrev);
    btns.appendChild(cancel);
    btns.appendChild(ok);
    m.box.appendChild(btns);
    return m.backdrop;
  }

  function buildDeleteSiteModal() {
    var m = makeModalShell("sc-modal-delete-site", "현장 삭제 확인");
    var msg = el("p", "sc-modal-warn");
    msg.id = "sc-del-site-msg";
    m.box.appendChild(msg);
    var inp = el("input", "sc-input");
    inp.type = "text";
    inp.id = "sc-del-site-confirm-input";
    inp.placeholder = "현장명을 정확히 입력";
    m.box.appendChild(inp);
    var err = el("div", "sc-modal-err");
    err.id = "sc-del-site-err";
    m.box.appendChild(err);
    var btns = el("div", "sc-modal-actions");
    var cancel = el("button", "btn-secondary sc-btn", "취소");
    cancel.type = "button";
    cancel.addEventListener("click", function () { closeModal("sc-modal-delete-site"); });
    var ok = el("button", "btn-primary sc-btn sc-btn-danger", "영구 삭제");
    ok.type = "button";
    ok.id = "btn-sc-del-site-confirm";
    ok.addEventListener("click", submitDeleteSite);
    btns.appendChild(cancel);
    btns.appendChild(ok);
    m.box.appendChild(btns);
    return m.backdrop;
  }

  var pendingRestorePath = "";

  function buildRestoreBackupModal() {
    var m = makeModalShell("sc-modal-backup-restore", "백업에서 복원 확인");
    var preview = el("div", "sc-restore-preview");
    preview.id = "sc-restore-preview";
    m.box.appendChild(preview);

    var warn = el("p", "sc-modal-warn", "현재 주기별 서류 자료가 백업 내용으로 교체됩니다. 교체 직전 현재 자료는 자동으로 pre_restore 로 저장됩니다.");
    m.box.appendChild(warn);

    var err = el("div", "sc-modal-err");
    err.id = "sc-restore-err";
    m.box.appendChild(err);

    var btns = el("div", "sc-modal-actions");
    var cancel = el("button", "btn-secondary sc-btn", "취소");
    cancel.type = "button";
    cancel.id = "btn-sc-restore-cancel";
    cancel.addEventListener("click", function () {
      pendingRestorePath = "";
      closeModal("sc-modal-backup-restore");
    });
    var ok = el("button", "btn-primary sc-btn sc-btn-danger", "복원 실행");
    ok.type = "button";
    ok.id = "btn-sc-restore-confirm";
    ok.addEventListener("click", submitBackupRestore);
    btns.appendChild(cancel);
    btns.appendChild(ok);
    m.box.appendChild(btns);
    return m.backdrop;
  }

  function getTauriInvokeFn() {
    if (global.__TAURI__ && global.__TAURI__.core && typeof global.__TAURI__.core.invoke === "function") {
      return global.__TAURI__.core.invoke;
    }
    if (global.__TAURI__ && typeof global.__TAURI__.invoke === "function") {
      return global.__TAURI__.invoke;
    }
    return null;
  }

  var lastOrphanScan = null;

  function formatBytesMb(bytes) {
    var mb = Number(bytes || 0) / (1024 * 1024);
    return mb.toFixed(2) + " MB";
  }

  async function handleOrphanScan() {
    var scanBtn = document.getElementById("btn-sc-orphan-scan");
    var delBtn = document.getElementById("btn-sc-orphan-delete");
    var msgEl = document.getElementById("sc-orphan-msg");
    if (scanBtn) scanBtn.disabled = true;
    if (delBtn) delBtn.disabled = true;
    try {
      var invokeFn = getTauriInvokeFn();
      if (!invokeFn) throw new Error("Tauri 런타임이 필요합니다.");
      var res = await invokeFn("periodic_orphan_photos_scan", {});
      var count = Number((res && res.count) || 0);
      var totalBytes = Number((res && res.total_bytes) || 0);
      lastOrphanScan = { count: count, totalBytes: totalBytes };
      if (count <= 0) {
        if (msgEl) msgEl.textContent = "정리할 파일이 없습니다.";
        if (delBtn) delBtn.disabled = true;
      } else {
        if (msgEl) msgEl.textContent = count + "개 / " + formatBytesMb(totalBytes);
        if (delBtn) delBtn.disabled = false;
      }
    } catch (err) {
      var parsed = global.scApi && typeof global.scApi.parseTauriError === "function"
        ? global.scApi.parseTauriError(err)
        : { detail: err && err.message ? err.message : String(err) };
      var msg = formatErrorDetail({ detail: parsed.detail });
      if (msgEl) msgEl.textContent = msg;
      setSaveStatus("error", msg);
    } finally {
      if (scanBtn) scanBtn.disabled = false;
    }
  }

  async function handleOrphanDelete() {
    var delBtn = document.getElementById("btn-sc-orphan-delete");
    var scanBtn = document.getElementById("btn-sc-orphan-scan");
    var msgEl = document.getElementById("sc-orphan-msg");
    var info = lastOrphanScan || { count: 0, totalBytes: 0 };
    if (info.count <= 0) return;
    if (typeof global.confirm === "function") {
      var ok = global.confirm("미사용 사진 파일 " + info.count + "개 (" + formatBytesMb(info.totalBytes) + ")를 영구 삭제합니다. 되돌릴 수 없습니다.");
      if (!ok) return;
    }
    if (delBtn) delBtn.disabled = true;
    if (scanBtn) scanBtn.disabled = true;
    try {
      var invokeFn = getTauriInvokeFn();
      if (!invokeFn) throw new Error("Tauri 런타임이 필요합니다.");
      var res = await invokeFn("periodic_orphan_photos_delete", {});
      var deletedCount = Number((res && res.deleted_count) || 0);
      var deletedBytes = Number((res && res.deleted_bytes) || 0);
      lastOrphanScan = null;
      if (msgEl) {
        msgEl.textContent = deletedCount > 0
          ? "삭제 완료: " + deletedCount + "개 (" + formatBytesMb(deletedBytes) + ") 정리됨"
          : "정리할 파일이 없습니다.";
      }
      setSaveStatus("saved", "사진 파일 정리 완료");
    } catch (err) {
      var parsed = global.scApi && typeof global.scApi.parseTauriError === "function"
        ? global.scApi.parseTauriError(err)
        : { detail: err && err.message ? err.message : String(err) };
      var msg = formatErrorDetail({ detail: parsed.detail });
      if (msgEl) msgEl.textContent = msg;
      setSaveStatus("error", msg);
      if (delBtn) delBtn.disabled = false;
    } finally {
      if (scanBtn) scanBtn.disabled = false;
    }
  }

  async function handleBackupExport() {
    var btn = document.getElementById("btn-sc-backup-export");
    var msgEl = document.getElementById("sc-backup-msg");
    if (btn) btn.disabled = true;
    try {
      flushAllPending();
      var invokeFn = getTauriInvokeFn();
      if (!invokeFn) throw new Error("Tauri 런타임이 필요합니다.");
      var res = await invokeFn("periodic_backup_export", {});
      if (res && res.status === "cancelled") return;
      if (msgEl && res && res.status === "ok") {
        var c = res.counts || {};
        msgEl.textContent = "백업 완료: " + (res.path || "") +
          " (현장 " + (c.sites || 0) + " / 월 " + (c.months || 0) +
          " / 항목 " + (c.items || 0) + " / 사진 " + (c.photos || 0) + ")";
      }
    } catch (err) {
      var parsed = global.scApi && typeof global.scApi.parseTauriError === "function"
        ? global.scApi.parseTauriError(err)
        : { detail: err && err.message ? err.message : String(err) };
      var msg = formatErrorDetail({ detail: parsed.detail });
      if (msgEl) msgEl.textContent = msg;
      setSaveStatus("error", msg);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function openRestorePreviewModal(info) {
    pendingRestorePath = info.path || "";
    var preview = document.getElementById("sc-restore-preview");
    var errEl = document.getElementById("sc-restore-err");
    if (errEl) errEl.textContent = "";
    if (preview) {
      while (preview.firstChild) preview.removeChild(preview.firstChild);
      var c = info.counts || {};
      var lines = [
        "백업 폴더: " + (info.path || ""),
        "작성 시각: " + (info.created_at || "-"),
        "자료 건수: 현장 " + (c.sites || 0) + "개 · 월 " + (c.months || 0) + "개 · 항목 " + (c.items || 0) + "건 · 사진 " + (c.photos || 0) + "장"
      ];
      lines.forEach(function (txt) {
        var row = el("div", "sc-restore-preview-line", txt);
        preview.appendChild(row);
      });
    }
    var modal = document.getElementById("sc-modal-backup-restore");
    if (modal) modal.classList.remove("hidden");
  }

  async function handleBackupRestoreInspect() {
    var btn = document.getElementById("btn-sc-backup-restore");
    var msgEl = document.getElementById("sc-backup-msg");
    if (btn) btn.disabled = true;
    try {
      flushAllPending();
      var invokeFn = getTauriInvokeFn();
      if (!invokeFn) throw new Error("Tauri 런타임이 필요합니다.");
      var info = await invokeFn("periodic_backup_inspect", {});
      if (info && info.status === "cancelled") return;
      if (info && info.status === "ok") {
        openRestorePreviewModal(info);
      }
    } catch (err) {
      var parsed = global.scApi && typeof global.scApi.parseTauriError === "function"
        ? global.scApi.parseTauriError(err)
        : { detail: err && err.message ? err.message : String(err) };
      var msg = formatErrorDetail({ detail: parsed.detail });
      if (msgEl) msgEl.textContent = msg;
      setSaveStatus("error", msg);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function submitBackupRestore() {
    if (!pendingRestorePath) return;
    var okBtn = document.getElementById("btn-sc-restore-confirm");
    var cancelBtn = document.getElementById("btn-sc-restore-cancel");
    var errEl = document.getElementById("sc-restore-err");
    var msgEl = document.getElementById("sc-backup-msg");
    var wsEl = document.getElementById("sc-workspace");
    if (okBtn) okBtn.disabled = true;
    if (cancelBtn) cancelBtn.disabled = true;
    if (wsEl) wsEl.style.pointerEvents = "none";
    if (errEl) errEl.textContent = "";
    try {
      flushAllPending();
      var invokeFn = getTauriInvokeFn();
      if (!invokeFn) throw new Error("Tauri 런타임이 필요합니다.");
      var res = await invokeFn("periodic_backup_restore", { srcDir: pendingRestorePath });
      pendingRestorePath = "";
      closeModal("sc-modal-backup-restore");
      state.currentSiteId = null;
      state.currentMonthId = null;
      state.currentSite = null;
      state.currentMonth = null;
      await refresh();
      if (msgEl && res && res.status === "ok") {
        msgEl.textContent = "복원 완료 (사전 백업: " + (res.pre_restore_dir || "-") + ")";
      }
      setSaveStatus("saved", "복원 완료 ✓");
    } catch (err) {
      var parsed = global.scApi && typeof global.scApi.parseTauriError === "function"
        ? global.scApi.parseTauriError(err)
        : { detail: err && err.message ? err.message : String(err) };
      var msg = formatErrorDetail({ detail: parsed.detail });
      if (errEl) errEl.textContent = msg;
    } finally {
      if (wsEl) wsEl.style.pointerEvents = "";
      if (okBtn) okBtn.disabled = false;
      if (cancelBtn) cancelBtn.disabled = false;
    }
  }

  function bindEvents() {
    document.getElementById("sc-site-select").addEventListener("change", function (e) {
      var id = Number(e.target.value);
      if (id) selectSite(id);
    });
    document.getElementById("sc-month-select").addEventListener("change", function (e) {
      var id = Number(e.target.value);
      if (id) selectMonth(id);
    });
    document.getElementById("btn-sc-new-site").addEventListener("click", openNewSiteModal);
    document.getElementById("btn-sc-new-month").addEventListener("click", openNewMonthModal);
    document.getElementById("btn-sc-pull-prev").addEventListener("click", openPullPrevModal);
    document.getElementById("btn-sc-delete-month").addEventListener("click", handleDeleteMonth);
    document.getElementById("btn-sc-delete-site").addEventListener("click", openDeleteSiteModal);
    document.getElementById("btn-sc-backup-export").addEventListener("click", handleBackupExport);
    document.getElementById("btn-sc-backup-restore").addEventListener("click", handleBackupRestoreInspect);
    document.getElementById("btn-sc-orphan-scan").addEventListener("click", handleOrphanScan);
    document.getElementById("btn-sc-orphan-delete").addEventListener("click", handleOrphanDelete);
    document.getElementById("sc-save-status").addEventListener("click", function () {
      if (state.lastRetryFn) state.lastRetryFn();
    });

    // Debounced month update
    var monthDebouncer = createDebouncer(async function (monthId, payload) {
      if (!monthId) return;
      setSaveStatus("saving", "저장 중…");
      try {
        await global.scApi("PUT", "/api/months/" + monthId, payload);
        if (state.currentMonthId === monthId) {
          var refreshed = await global.scApi("GET", "/api/months/" + monthId);
          state.currentMonth = refreshed;
          renderGapjiSummary();
        }
        setSaveStatus("saved", "저장됨 ✓");
      } catch (err) {
        setSaveStatus("error", "저장 실패(재시도)", function () {
          monthDebouncer.schedule(monthId, payload);
          monthDebouncer.flush();
        });
      }
    }, 400);
    state.debouncers.push(monthDebouncer);

    function scheduleMonthPatch() {
      if (!state.currentMonthId) return;
      var wd = document.getElementById("sc-written-date").value || "";
      var pctRaw = document.getElementById("sc-progress-pct").value;
      var ratio = percentToRatio(pctRaw);
      var patch = { written_date: wd };
      if (ratio !== null) patch.progress_rate = ratio;
      monthDebouncer.schedule(state.currentMonthId, patch);
    }
    document.getElementById("sc-written-date").addEventListener("input", scheduleMonthPatch);
    document.getElementById("sc-progress-pct").addEventListener("input", scheduleMonthPatch);
    var dmEl = document.getElementById("sc-site-date-mode");
    if (dmEl) {
      dmEl.addEventListener("change", async function () {
        if (!state.currentMonthId) return;
        var mid = state.currentMonthId;
        var mode = dmEl.value || "user";
        setSaveStatus("saving", "저장 중…");
        try {
          await global.scApi("PUT", "/api/months/" + mid, { site_date_mode: mode });
          if (state.currentMonthId === mid) {
            var refreshed = await global.scApi("GET", "/api/months/" + mid);
            state.currentMonth = refreshed;
            renderMonthFields();
            if (global.scPhotos && typeof global.scPhotos.render === "function") {
              global.scPhotos.render(refreshed);
            }
            renderPreviewPages();
          }
          setSaveStatus("saved", "저장됨 ✓");
        } catch (err) {
          setSaveStatus("error", formatErrorDetail(err));
        }
      });
    }
    var sigShowEl = document.getElementById("sc-show-signature");
    if (sigShowEl) {
      sigShowEl.addEventListener("change", async function () {
        if (!state.currentMonthId) return;
        var mid = state.currentMonthId;
        var val = sigShowEl.checked ? 1 : 0;
        setSaveStatus("saving", "저장 중…");
        try {
          await global.scApi("PUT", "/api/months/" + mid, { show_signature: val });
          if (state.currentMonthId === mid && state.currentMonth) {
            state.currentMonth.show_signature = val;
            renderPreviewPages();
          }
          setSaveStatus("saved", "저장됨 ✓");
        } catch (err) {
          setSaveStatus("error", formatErrorDetail(err));
        }
      });
    }
    [["sc-evidence-per-page", "evidence_per_page", Number], ["sc-evidence-fit", "evidence_fit", String], ["sc-evidence-date-mode", "evidence_date_mode", String]].forEach(function (def) {
      var elOpt = document.getElementById(def[0]);
      if (!elOpt) return;
      elOpt.addEventListener("change", async function () {
        if (!state.currentMonthId) return;
        var mid = state.currentMonthId;
        var patch = {};
        patch[def[1]] = def[2](elOpt.value);
        setSaveStatus("saving", "저장 중…");
        try {
          await global.scApi("PUT", "/api/months/" + mid, patch);
          if (state.currentMonthId === mid) {
            var refreshed = await global.scApi("GET", "/api/months/" + mid);
            state.currentMonth = refreshed;
            renderMonthFields();
            if (global.scEvidence && typeof global.scEvidence.render === "function") {
              global.scEvidence.render(refreshed);
            }
            renderPreviewPages();
          }
          setSaveStatus("saved", "저장됨 ✓");
        } catch (err) {
          setSaveStatus("error", formatErrorDetail(err));
        }
      });
    });

    // 서명 업로드·삭제·미세조정 이벤트
    var sigAdjDebouncer = createDebouncer(async function (siteId, role, adjPayload) {
      if (!siteId) return;
      setSaveStatus("saving", "서명 위치 저장 중…");
      try {
        var updated = await global.scApi("PUT", "/api/sites/" + siteId + "/signature/" + role + "/adjust", adjPayload);
        if (state.currentSiteId === siteId) {
          state.currentSite = updated;
          renderPreviewPages();
        }
        setSaveStatus("saved", "저장됨 ✓");
      } catch (err) {
        setSaveStatus("error", formatErrorDetail(err));
      }
    }, 300);
    state.debouncers.push(sigAdjDebouncer);

    ["safety", "site"].forEach(function (role) {
      var fin = document.getElementById("sc-sig-file-" + role);
      var upBtn = document.getElementById("btn-sc-sig-upload-" + role);
      var delBtn = document.getElementById("btn-sc-sig-del-" + role);
      var resetBtn = document.getElementById("btn-sc-sig-reset-" + role);
      if (upBtn && fin) {
        upBtn.addEventListener("click", function () { fin.click(); });
        fin.addEventListener("change", async function () {
          if (!state.currentSiteId || !fin.files || !fin.files[0]) return;
          var file = fin.files[0];
          var sid = state.currentSiteId;
          var dot = String(file.name || "").lastIndexOf(".");
          var ext = dot !== -1 ? file.name.slice(dot + 1).toLowerCase() : "";
          if (["jpg", "jpeg", "png", "webp", "bmp"].indexOf(ext) === -1) {
            setSaveStatus("error", "지원하지 않는 서명 이미지 형식입니다.");
            fin.value = "";
            return;
          }
          if (file.size > 10 * 1024 * 1024) {
            setSaveStatus("error", "서명 파일 크기는 10MB 이하여야 합니다.");
            fin.value = "";
            return;
          }
          setSaveStatus("saving", "서명 업로드 중…");
          try {
            var dataUrl = await new Promise(function (resolve, reject) {
              var reader = new FileReader();
              reader.onload = function () { resolve(String(reader.result || "")); };
              reader.onerror = function () { reject(new Error("파일 읽기 실패")); };
              reader.readAsDataURL(file);
            });
            var updated = await global.scApi("POST", "/api/sites/" + sid + "/signature/" + role, {
              file_name: file.name,
              data: dataUrl
            });
            if (state.currentSiteId === sid) {
              state.currentSite = updated;
              renderSignatureSection(updated);
              renderPreviewPages();
            }
            setSaveStatus("saved", "저장됨 ✓");
          } catch (err) {
            setSaveStatus("error", formatErrorDetail(err));
          } finally {
            fin.value = "";
          }
        });
      }
      if (delBtn) {
        delBtn.addEventListener("click", async function () {
          if (!state.currentSiteId) return;
          if (!global.confirm("등록된 서명·도장을 삭제하시겠습니까?")) return;
          var sid = state.currentSiteId;
          setSaveStatus("saving", "서명 삭제 중…");
          try {
            var updated = await global.scApi("DELETE", "/api/sites/" + sid + "/signature/" + role);
            if (state.currentSiteId === sid) {
              state.currentSite = updated;
              renderSignatureSection(updated);
              renderPreviewPages();
            }
            setSaveStatus("saved", "삭제됨 ✓");
          } catch (err) {
            setSaveStatus("error", formatErrorDetail(err));
          }
        });
      }
      function readAdjFromInputs() {
        return {
          dx: Number((document.getElementById("sc-sig-" + role + "-dx") || {}).value || 0) || 0,
          dy: Number((document.getElementById("sc-sig-" + role + "-dy") || {}).value || 0) || 0,
          scale: Number((document.getElementById("sc-sig-" + role + "-scale") || {}).value || 1) || 1,
          rot: Number((document.getElementById("sc-sig-" + role + "-rot") || {}).value || 0) || 0
        };
      }
      ["dx", "dy", "scale", "rot"].forEach(function (k) {
        var inp = document.getElementById("sc-sig-" + role + "-" + k);
        if (inp) {
          inp.addEventListener("input", function () {
            if (!state.currentSiteId) return;
            var adj = readAdjFromInputs();
            if (state.currentSite) {
              var col = role === "safety" ? "sig_safety_adj" : "sig_site_adj";
              state.currentSite[col] = JSON.stringify(adj);
              renderPreviewPages();
            }
            sigAdjDebouncer.schedule(state.currentSiteId, role, adj);
          });
        }
      });
      if (resetBtn) {
        resetBtn.addEventListener("click", function () {
          if (!state.currentSiteId) return;
          var def = { dx: 0, dy: 0, scale: 1, rot: 0 };
          ["dx", "dy", "scale", "rot"].forEach(function (k) {
            var inp = document.getElementById("sc-sig-" + role + "-" + k);
            if (inp) inp.value = String(def[k]);
          });
          if (state.currentSite) {
            var col = role === "safety" ? "sig_safety_adj" : "sig_site_adj";
            state.currentSite[col] = "";
            renderPreviewPages();
          }
          sigAdjDebouncer.schedule(state.currentSiteId, role, def);
          sigAdjDebouncer.flush();
        });
      }
    });

    // Debounced site update
    var siteDebouncer = createDebouncer(async function (siteId, payload) {
      if (!siteId) return;
      setSaveStatus("saving", "저장 중…");
      try {
        var updated = await global.scApi("PUT", "/api/sites/" + siteId, payload);
        if (state.currentSiteId === siteId) {
          state.currentSite = updated;
          if (state.currentMonthId) {
            state.currentMonth = await global.scApi("GET", "/api/months/" + state.currentMonthId);
            renderGapjiSummary();
          }
          state.sites = await global.scApi("GET", "/api/sites");
          renderSiteSelect();
        }
        setSaveStatus("saved", "저장됨 ✓");
      } catch (err) {
        setSaveStatus("error", "저장 실패(재시도)", function () {
          siteDebouncer.schedule(siteId, payload);
          siteDebouncer.flush();
        });
      }
    }, 400);
    state.debouncers.push(siteDebouncer);

    var siteFields = ["name", "company", "address", "ceo", "contract_amount", "period", "client", "safety_budget", "safety_manager", "site_manager"];
    siteFields.forEach(function (f) {
      var inp = document.getElementById("sc-site-" + f);
      if (!inp) return;
      inp.addEventListener("input", function () {
        if (!state.currentSiteId) return;
        var patch = {};
        if (f === "contract_amount" || f === "safety_budget") {
          patch[f] = Math.round(Number(inp.value || 0)) || 0;
        } else {
          patch[f] = inp.value;
        }
        siteDebouncer.schedule(state.currentSiteId, patch);
      });
    });

    // Debounced opening update
    var openingDebouncer = createDebouncer(async function (siteId, openingPayload) {
      if (!siteId) return;
      setSaveStatus("saving", "저장 중…");
      try {
        var updatedOpening = await global.scApi("PUT", "/api/sites/" + siteId + "/opening", openingPayload);
        if (state.currentSite && Number(state.currentSite.id) === Number(siteId) && updatedOpening && typeof updatedOpening === "object") {
          state.currentSite.opening = updatedOpening;
        }
        if (Number(state.currentSiteId) === Number(siteId) && state.currentMonthId) {
          state.currentMonth = await global.scApi("GET", "/api/months/" + state.currentMonthId);
          renderGapjiSummary();
          renderPreviewPages();
        }
        setSaveStatus("saved", "저장됨 ✓");
      } catch (err) {
        setSaveStatus("error", "저장 실패(재시도)", function () {
          openingDebouncer.schedule(siteId, openingPayload);
          openingDebouncer.flush();
        });
      }
    }, 400);
    state.debouncers.push(openingDebouncer);

    for (var c = 1; c <= 9; c++) {
      (function (cat) {
        var inp = document.getElementById("sc-opening-" + cat);
        if (!inp) return;
        inp.addEventListener("input", function () {
          if (!state.currentSiteId) return;
          var patch = {};
          for (var k = 1; k <= 9; k++) {
            var v = Number((document.getElementById("sc-opening-" + k) || {}).value || 0);
            patch[String(k)] = Number.isFinite(v) ? Math.round(v) : 0;
          }
          openingDebouncer.schedule(state.currentSiteId, patch);
        });
        inp.addEventListener("blur", function () {
          openingDebouncer.flush();
        });
      })(c);
    }
  }

  async function init() {
    if (state.initialized) return;
    state.initialized = true;
    buildWorkspaceDom();
    bindEvents();
    await refresh();
  }

  global.scCost = {
    init: init,
    refresh: refresh,
    getAssistantContext: getAssistantContext,
    reloadMonth: reloadMonth,
    flush: flushAllPending,
    formatCurrency: formatCurrency,
    formatCurrencyZero: formatCurrencyZero,
    ratioToPercent: ratioToPercent,
    percentToRatio: percentToRatio,
    createDebouncer: createDebouncer,
    stepZoom: stepZoom,
    loadSavedZoom: loadSavedZoom,
    saveZoom: saveZoom
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = global.scCost;
  }
})(typeof window !== "undefined" ? window : globalThis);
