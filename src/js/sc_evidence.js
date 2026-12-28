(function (global) {
  "use strict";

  var MAX_PHOTO_BYTES = 20 * 1024 * 1024;
  var MAX_PDF_BYTES = 50 * 1024 * 1024;
  var ALLOWED_EXTS = ["jpg", "jpeg", "png", "webp", "bmp", "gif"];
  var MAX_THUMB_CONCURRENCY = 3;

  function buildPdfPageSafeFileName(fileName, page) {
    var stem = String(fileName || "document")
      .replace(/\.[^.\/\\]+$/, "")
      .replace(/[^a-zA-Z0-9가-힣_-]+/g, "_")
      .replace(/^_+|_+$/g, "");
    if (!stem) stem = "document";
    return stem + "_p" + String(page || 1) + ".png";
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function validateEvidenceFile(file) {
    if (!file) return { ok: false, reason: "파일이 없습니다." };
    var name = String(file.name || "");
    var dot = name.lastIndexOf(".");
    var ext = dot !== -1 ? name.slice(dot + 1).trim().toLowerCase() : "";
    var size = Number(file.size || 0);
    if (ext === "pdf") {
      if (size <= 0) return { ok: false, isPdf: true, reason: "빈 PDF 파일입니다." };
      if (size > MAX_PDF_BYTES) {
        return { ok: false, isPdf: true, reason: "PDF 파일 크기가 50MB를 초과합니다." };
      }
      return { ok: true, ext: "pdf", isPdf: true };
    }
    if (!ext || ALLOWED_EXTS.indexOf(ext) === -1) {
      return { ok: false, reason: "지원하지 않는 확장자입니다: " + (ext || "없음") };
    }
    if (size <= 0) return { ok: false, reason: "빈 파일입니다." };
    if (size > MAX_PHOTO_BYTES) return { ok: false, reason: "파일 크기가 20MB를 초과합니다." };
    return { ok: true, ext: ext };
  }

  function parseAmountInput(raw) {
    var s = String(raw === undefined || raw === null ? "" : raw).replace(/[,\s]/g, "");
    if (!s) return { ok: true, value: null };
    if (!/^\d+$/.test(s)) {
      return { ok: false, error: "금액은 0 이상의 정수여야 합니다." };
    }
    var n = Number(s);
    if (!Number.isSafeInteger(n) || n < 0) {
      return { ok: false, error: "금액이 허용 범위를 초과했습니다." };
    }
    return { ok: true, value: n };
  }

  function formatAmountInput(val) {
    if (val === null || val === undefined || val === "") return "";
    var n = Number(val);
    if (!Number.isFinite(n)) return "";
    return n.toLocaleString("ko-KR");
  }

  function normalizeRotation(rot) {
    var n = parseInt(rot, 10);
    if (!Number.isFinite(n)) n = 0;
    return ((n % 360) + 360) % 360;
  }

  function canHandleEvidencePaste(opts) {
    if (!opts || !opts.isActiveTab || !opts.hasMonth) return false;
    var act = opts.activeElement;
    if (act) {
      var tag = String(act.tagName || "").toUpperCase();
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || act.isContentEditable) {
        return false;
      }
    }
    return true;
  }

  function computeEvidenceReorderIds(photos, photoId, direction) {
    var evList = (photos || []).filter(function (p) { return p && p.kind === "evidence"; });
    var idx = -1;
    for (var i = 0; i < evList.length; i++) {
      if (Number(evList[i].id) === Number(photoId)) { idx = i; break; }
    }
    if (idx === -1) return { moved: false, ids: evList.map(function (p) { return Number(p.id); }) };
    var target = direction < 0 ? idx - 1 : idx + 1;
    if (target < 0 || target >= evList.length) {
      return { moved: false, ids: evList.map(function (p) { return Number(p.id); }) };
    }
    var copy = evList.slice();
    var tmp = copy[idx];
    copy[idx] = copy[target];
    copy[target] = tmp;
    return { moved: true, ids: copy.map(function (p) { return Number(p.id); }), reordered: copy };
  }

  function readFileAsDataUrl(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || "")); };
      reader.onerror = function () { reject(new Error("파일 읽기 실패")); };
      reader.readAsDataURL(file);
    });
  }

  function formatErr(err) {
    if (!err) return "알 수 없는 오류";
    if (typeof err === "string") {
      var trimmed = err.trim();
      if (trimmed.charAt(0) === "{") {
        try {
          var parsed = JSON.parse(trimmed);
          if (parsed && typeof parsed.detail === "string") return parsed.detail;
          if (parsed && parsed.detail && typeof parsed.detail === "object" && parsed.detail.msg) return String(parsed.detail.msg);
        } catch (_) {}
      }
      return err;
    }
    if (typeof err.detail === "string") return err.detail;
    if (err.detail && typeof err.detail === "object" && err.detail.msg) return String(err.detail.msg);
    if (err.message) return String(err.message);
    return String(err);
  }

  var ctx = null;
  var container = null;
  var lastRenderedMonthId = null;
  var selectedBoardId = null;
  var selectedPhotoIds = {};
  var isTabActive = false;
  var currentMonthData = null;
  var debouncers = {};
  var thumbCache = {};
  var thumbQueue = [];
  var activeThumbCount = 0;
  var uploading = false;

  var boardsBarEl = null;
  var boardSettingsEl = null;
  var bulkToolbarEl = null;
  var statusEl = null;
  var countEl = null;
  var listEl = null;
  var fileInput = null;
  var uploadBtn = null;
  var pasteBound = false;

  function clearDebouncers() {
    Object.keys(debouncers).forEach(function (k) {
      if (debouncers[k] && debouncers[k].timer) clearTimeout(debouncers[k].timer);
    });
    debouncers = {};
  }

  function cancelKeyDebouncers(prefix) {
    Object.keys(debouncers).forEach(function (k) {
      if (k.indexOf(prefix) === 0 && debouncers[k]) {
        if (debouncers[k].timer) clearTimeout(debouncers[k].timer);
        delete debouncers[k];
      }
    });
  }

  function scheduleSave(key, fn) {
    if (debouncers[key] && debouncers[key].timer) clearTimeout(debouncers[key].timer);
    debouncers[key] = {
      run: async function () {
        delete debouncers[key];
        await fn();
      },
      timer: setTimeout(async function () {
        var entry = debouncers[key];
        delete debouncers[key];
        if (entry) await fn();
      }, 300)
    };
  }

  function flushKey(key) {
    var entry = debouncers[key];
    if (entry) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.run();
    }
  }

  function flush() {
    Object.keys(debouncers).forEach(function (k) {
      var entry = debouncers[k];
      if (entry) {
        if (entry.timer) clearTimeout(entry.timer);
        entry.run();
      }
    });
  }

  function getModalParent() {
    return (typeof document !== "undefined" && document.getElementById("view-sc-cost")) || (typeof document !== "undefined" ? document.body : null);
  }

  function closeEvidenceModals() {
    if (typeof document === "undefined") return;
    ["sc-ev-links-modal", "sc-ev-lightbox-modal"].forEach(function (id) {
      var m = document.getElementById(id);
      if (m) {
        if (typeof m._cleanupModal === "function") m._cleanupModal();
        m.remove();
      }
    });
  }

  function cancelAll() {
    clearDebouncers();
    thumbQueue = [];
    thumbCache = {};
    closeEvidenceModals();
  }

  function markThumbFailed(imgEl) {
    if (!imgEl) return;
    imgEl.classList.add("sc-photo-thumb-failed");
    imgEl.classList.add("hidden");
    var box = imgEl.parentElement;
    if (box) {
      var ld = box.querySelector(".sc-thumb-loading");
      if (ld) ld.remove();
      if (!box.querySelector(".sc-thumb-fail")) {
        var failSpan = el("span", "sc-thumb-fail", "미리보기 실패");
        if (imgEl._thumbMeta) {
          failSpan.title = "클릭하여 다시 불러오기";
          failSpan.style.cursor = "pointer";
          failSpan.addEventListener("click", function (e) {
            e.preventDefault();
            e.stopPropagation();
            clearThumbFailed(imgEl);
            if (!box.querySelector(".sc-thumb-loading")) {
              box.appendChild(el("span", "sc-thumb-loading muted", "불러오는 중"));
            }
            enqueueThumbLoad(imgEl._thumbMeta.pid, imgEl._thumbMeta.rotation, imgEl);
          });
        }
        box.appendChild(failSpan);
      }
    }
  }

  function clearThumbFailed(imgEl) {
    if (!imgEl) return;
    imgEl.classList.remove("sc-photo-thumb-failed");
    var box = imgEl.parentElement;
    if (box) {
      var ld = box.querySelector(".sc-thumb-loading");
      if (ld) ld.remove();
      var failEl = box.querySelector(".sc-thumb-fail");
      if (failEl) failEl.remove();
    }
  }

  function applyThumbUrl(task, url) {
    clearThumbFailed(task.imgEl);
    if (task.imgEl) {
      task.imgEl.classList.remove("hidden");
      task.imgEl.src = url;
    }
    if (listEl) {
      var cards = listEl.querySelectorAll('.sc-ev-card[data-photo-id="' + task.pid + '"] .sc-photo-thumb');
      for (var i = 0; i < cards.length; i++) {
        clearThumbFailed(cards[i]);
        cards[i].classList.remove("hidden");
        if (!cards[i].getAttribute("src")) cards[i].src = url;
      }
    }
  }

  function pumpThumbQueue() {
    while (activeThumbCount < MAX_THUMB_CONCURRENCY && thumbQueue.length > 0) {
      var t = thumbQueue.shift();
      (function (task) {
        activeThumbCount++;
        var key = task.pid + ":" + normalizeRotation(task.rotation);
        if (thumbCache[key]) {
          activeThumbCount--;
          applyThumbUrl(task, thumbCache[key]);
          pumpThumbQueue();
          return;
        }
        if (!ctx || !ctx.scApi) {
          activeThumbCount--;
          pumpThumbQueue();
          return;
        }
        ctx.scApi("GET", "/api/photos/" + task.pid + "/image?mode=thumb")
          .then(function (res) {
            if (res && res.data) {
              var url = "data:" + (res.mime || "image/jpeg") + ";base64," + res.data;
              if (task.monthId === (ctx && ctx.getMonthId ? ctx.getMonthId() : null)) {
                thumbCache[key] = url;
                applyThumbUrl(task, url);
              }
            } else {
              throw new Error("empty thumb data");
            }
          })
          .catch(function () {
            if (task.monthId !== (ctx && ctx.getMonthId ? ctx.getMonthId() : null)) return;
            if (!task.retried) {
              task.retried = true;
              thumbQueue.push(task);
            } else {
              markThumbFailed(task.imgEl);
            }
          })
          .finally(function () {
            activeThumbCount--;
            pumpThumbQueue();
          });
      })(t);
    }
  }

  function enqueueThumbLoad(pid, rotation, imgEl) {
    if (imgEl) imgEl._thumbMeta = { pid: pid, rotation: rotation };
    var key = pid + ":" + normalizeRotation(rotation);
    if (thumbCache[key]) {
      clearThumbFailed(imgEl);
      if (imgEl) {
        imgEl.classList.remove("hidden");
        imgEl.src = thumbCache[key];
      }
      return;
    }
    var mid = ctx && ctx.getMonthId ? ctx.getMonthId() : null;
    thumbQueue.push({ pid: pid, rotation: rotation, imgEl: imgEl, monthId: mid, retried: false });
    pumpThumbQueue();
  }

  async function refreshCurrentMonth(targetMonthId) {
    if (!ctx || !ctx.scApi || !targetMonthId) return;
    try {
      var fresh = await ctx.scApi("GET", "/api/months/" + targetMonthId);
      if (ctx.getMonthId && ctx.getMonthId() !== targetMonthId) return;
      if (ctx.onMonthDataUpdated) ctx.onMonthDataUpdated(fresh);
      render(fresh);
    } catch (err) {
      if (ctx.setSaveStatus) ctx.setSaveStatus("error", "새로고침 실패: " + formatErr(err));
    }
  }

  async function handleFiles(fileList) {
    if (!ctx || !ctx.scApi || uploading) return;
    var mid = ctx.getMonthId ? ctx.getMonthId() : null;
    if (!mid) {
      if (statusEl) statusEl.textContent = "먼저 월을 선택하거나 생성하세요.";
      return;
    }
    var files = Array.prototype.slice.call(fileList || []);
    if (files.length === 0) return;

    uploading = true;
    if (uploadBtn) uploadBtn.disabled = true;

    var failures = [];
    var uploadedCount = 0;
    var targetBoardId = selectedBoardId;
    var invoke = (global.__TAURI__ && global.__TAURI__.core && global.__TAURI__.core.invoke)
      || (global.__TAURI__ && global.__TAURI__.invoke)
      || (global.__TAURI_INTERNALS__ && global.__TAURI_INTERNALS__.invoke)
      || null;

    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      var v = validateEvidenceFile(f);
      if (!v.ok) {
        failures.push(f.name ? (f.name + " (" + v.reason + ")") : v.reason);
        continue;
      }
      if (v.isPdf) {
        if (!invoke) {
          failures.push(f.name + " (PDF 변환 기능은 데스크톱 앱에서만 사용할 수 있습니다)");
          continue;
        }
        try {
          if (statusEl) statusEl.textContent = "PDF 페이지 추출 중… (" + f.name + ")";
          var pdfDataUrl = await readFileAsDataUrl(f);
          var pdfRes = await invoke("periodic_pdf_pages", { data: pdfDataUrl, maxSide: 2400 });
          var pages = (pdfRes && Array.isArray(pdfRes.pages)) ? pdfRes.pages : [];
          if (pages.length === 0) {
            failures.push(f.name + " (PDF에 페이지가 없습니다.)");
            continue;
          }
          for (var pi = 0; pi < pages.length; pi++) {
            var pg = pages[pi];
            if (statusEl) statusEl.textContent = "PDF 처리 중 (" + (pi + 1) + "/" + pages.length + ")";
            if (!pg || !pg.image_data_url) {
              failures.push(f.name + " " + (pg && pg.page ? pg.page : pi + 1) + "쪽 (렌더링 실패)");
              continue;
            }
            try {
              await ctx.scApi("POST", "/api/months/" + mid + "/photos", {
                kind: "evidence",
                board_id: targetBoardId,
                file_name: buildPdfPageSafeFileName(f.name, pg.page || (pi + 1)),
                data: pg.image_data_url,
                last_modified_ms: Number(f.lastModified || 0)
              });
              uploadedCount++;
            } catch (upErr) {
              failures.push(f.name + " " + (pg.page || (pi + 1)) + "쪽 (" + formatErr(upErr) + ")");
            }
            await new Promise(function (r) { setTimeout(r, 0); });
          }
        } catch (pdfErr) {
          failures.push(f.name + " (" + formatErr(pdfErr) + ")");
        }
        continue;
      }

      if (statusEl) statusEl.textContent = (i + 1) + "/" + files.length + " 업로드 중…";
      try {
        var dataUrl = await readFileAsDataUrl(f);
        await ctx.scApi("POST", "/api/months/" + mid + "/photos", {
          kind: "evidence",
          board_id: targetBoardId,
          file_name: f.name,
          data: dataUrl,
          last_modified_ms: Number(f.lastModified || 0)
        });
        uploadedCount++;
      } catch (err) {
        failures.push(f.name + " (" + formatErr(err) + ")");
      }
      await new Promise(function (r) { setTimeout(r, 0); });
    }

    uploading = false;
    if (uploadBtn) uploadBtn.disabled = false;
    if (fileInput) fileInput.value = "";

    if (ctx.getMonthId && ctx.getMonthId() === mid) {
      if (failures.length > 0) {
        if (statusEl) statusEl.textContent = (uploadedCount > 0 ? uploadedCount + "장 업로드, " : "") + failures.join("; ");
      } else {
        if (statusEl) statusEl.textContent = uploadedCount + "장 업로드 완료";
      }
      if (uploadedCount > 0) await refreshCurrentMonth(mid);
    }
  }

  function getFilteredEvidencePhotos() {
    var m = currentMonthData || {};
    var all = Array.isArray(m.photos) ? m.photos : [];
    var boards = Array.isArray(m.evidence_boards) ? m.evidence_boards : [];
    var validBoardIds = {};
    boards.forEach(function (b) { validBoardIds[b.id] = true; });
    var evs = all.filter(function (p) { return p && p.kind === "evidence"; });
    if (selectedBoardId === null) {
      return evs.filter(function (p) { return p.board_id === null || p.board_id === undefined || !validBoardIds[p.board_id]; });
    }
    return evs.filter(function (p) { return Number(p.board_id) === Number(selectedBoardId); });
  }

  function buildDeleteConfirmMessage(photo, items) {
    if (!photo) return "이 사진을 삭제합니다.";
    if (photo.kind === "site") return "이 현장사진을 삭제하시겠습니까?";
    if (photo.kind && photo.kind !== "evidence") return "이 사진을 삭제합니다.";
    var list = Array.isArray(items) ? items : [];
    var matched = list.filter(function (it) {
      return it && it.source_photo_id !== null && it.source_photo_id !== undefined &&
        Number(it.source_photo_id) === Number(photo.id);
    });
    if (matched.length > 0) {
      var sum = matched.reduce(function (acc, it) { return acc + (Number(it.amount) || 0); }, 0);
      return "이 증빙과 이 증빙에서 AI로 만든 을지 항목 " + matched.length + "개(합계 " +
        sum.toLocaleString("ko-KR") + "원)도 함께 삭제됩니다.";
    }
    return "이 증빙사진을 삭제하시겠습니까?";
  }

  function renderBoardsBar() {
    if (!boardsBarEl || !boardSettingsEl) return;
    boardsBarEl.textContent = "";
    boardSettingsEl.textContent = "";

    var m = currentMonthData;
    var boards = (m && Array.isArray(m.evidence_boards)) ? m.evidence_boards : [];
    var allPhotos = (m && Array.isArray(m.photos)) ? m.photos : [];
    var evPhotos = allPhotos.filter(function (p) { return p && p.kind === "evidence"; });
    var validBoardIds = {};
    boards.forEach(function (b) { validBoardIds[b.id] = true; });
    if (selectedBoardId !== null && !boards.some(function (b) { return Number(b.id) === Number(selectedBoardId); })) {
      selectedBoardId = null;
    }

    var basicCount = evPhotos.filter(function (p) {
      return p.board_id === null || p.board_id === undefined || !validBoardIds[p.board_id];
    }).length;
    var defBtn = el("button", "sc-ev-board-chip" + (selectedBoardId === null ? " active" : ""), "기본 대지 (" + basicCount + ")");
    defBtn.type = "button";
    defBtn.addEventListener("click", function () {
      selectedBoardId = null;
      selectedPhotoIds = {};
      renderBoardsBar();
      renderCards();
    });
    boardsBarEl.appendChild(defBtn);

    boards.forEach(function (b) {
      var bCount = evPhotos.filter(function (p) { return Number(p.board_id) === Number(b.id); }).length;
      var btn = el("button", "sc-ev-board-chip" + (Number(selectedBoardId) === Number(b.id) ? " active" : ""), b.name + " (" + bCount + ")");
      btn.type = "button";
      btn.setAttribute("data-board-id", String(b.id));
      btn.addEventListener("click", function () {
        selectedBoardId = b.id;
        selectedPhotoIds = {};
        renderBoardsBar();
        renderCards();
      });
      boardsBarEl.appendChild(btn);
    });

    var addBtn = el("button", "btn-secondary sc-btn sc-btn-xs", "+ 사진대지 추가");
    addBtn.type = "button";
    addBtn.id = "btn-sc-ev-add-board";
    addBtn.disabled = !m;
    addBtn.addEventListener("click", async function () {
      var mid = ctx && ctx.getMonthId ? ctx.getMonthId() : null;
      if (!mid || !ctx.scApi) return;
      try {
        var created = await ctx.scApi("POST", "/api/months/" + mid + "/evidence-boards", { name: "" });
        selectedBoardId = created.id;
        await refreshCurrentMonth(mid);
      } catch (err) {
        if (ctx.setSaveStatus) ctx.setSaveStatus("error", formatErr(err));
      }
    });
    boardsBarEl.appendChild(addBtn);

    if (selectedBoardId !== null) {
      var curBoard = boards.find(function (b) { return Number(b.id) === Number(selectedBoardId); });
      if (curBoard) {
        boardSettingsEl.classList.remove("hidden");
        var nameIn = el("input", "sc-input sc-ev-board-name");
        nameIn.type = "text";
        nameIn.value = curBoard.name || "";
        nameIn.id = "sc-ev-board-name-input";
        nameIn.addEventListener("input", function () {
          var mid = ctx && ctx.getMonthId ? ctx.getMonthId() : null;
          var bid = curBoard.id;
          var val = nameIn.value;
          scheduleSave("board:" + bid, async function () {
            await ctx.scApi("PUT", "/api/evidence-boards/" + bid, { name: val });
            if (ctx.getMonthId && ctx.getMonthId() === mid) await refreshCurrentMonth(mid);
          });
        });
        nameIn.addEventListener("blur", function () { flushKey("board:" + curBoard.id); });

        var ppSel = el("select", "sc-select sc-ev-board-pp");
        [[1, "1장/쪽"], [2, "2장/쪽"]].forEach(function (pair) {
          var o = el("option", "", pair[1]);
          o.value = String(pair[0]);
          ppSel.appendChild(o);
        });
        ppSel.value = String(curBoard.per_page || 1);
        ppSel.addEventListener("change", async function () {
          var mid = ctx && ctx.getMonthId ? ctx.getMonthId() : null;
          await ctx.scApi("PUT", "/api/evidence-boards/" + curBoard.id, { per_page: Number(ppSel.value) });
          await refreshCurrentMonth(mid);
        });

        var fitSel = el("select", "sc-select sc-ev-board-fit");
        [["fit", "맞춤(fit)"], ["cover", "채우기(cover)"]].forEach(function (pair) {
          var o = el("option", "", pair[1]);
          o.value = pair[0];
          fitSel.appendChild(o);
        });
        fitSel.value = curBoard.fit_mode || "fit";
        fitSel.addEventListener("change", async function () {
          var mid = ctx && ctx.getMonthId ? ctx.getMonthId() : null;
          await ctx.scApi("PUT", "/api/evidence-boards/" + curBoard.id, { fit_mode: fitSel.value });
          await refreshCurrentMonth(mid);
        });

        var dmSel = el("select", "sc-select sc-ev-board-dm");
        [["receipt", "증빙 일자"], ["user", "사용자 일자"], ["shot", "실제 촬영일"]].forEach(function (pair) {
          var o = el("option", "", pair[1]);
          o.value = pair[0];
          dmSel.appendChild(o);
        });
        dmSel.value = curBoard.date_mode || "receipt";
        dmSel.addEventListener("change", async function () {
          var mid = ctx && ctx.getMonthId ? ctx.getMonthId() : null;
          await ctx.scApi("PUT", "/api/evidence-boards/" + curBoard.id, { date_mode: dmSel.value });
          await refreshCurrentMonth(mid);
        });

        var delB = el("button", "btn-danger sc-btn sc-btn-xs", "대지 삭제");
        delB.type = "button";
        delB.id = "btn-sc-ev-del-board";
        delB.addEventListener("click", async function () {
          if (typeof global.confirm === "function") {
            if (!global.confirm("이 보드의 증빙은 기본 대지로 이동합니다. 삭제하시겠습니까?")) return;
          }
          var mid = ctx && ctx.getMonthId ? ctx.getMonthId() : null;
          cancelKeyDebouncers("board:" + curBoard.id);
          await ctx.scApi("DELETE", "/api/evidence-boards/" + curBoard.id);
          selectedBoardId = null;
          await refreshCurrentMonth(mid);
        });

        boardSettingsEl.appendChild(nameIn);
        boardSettingsEl.appendChild(ppSel);
        boardSettingsEl.appendChild(fitSel);
        boardSettingsEl.appendChild(dmSel);
        boardSettingsEl.appendChild(delB);
      }
    } else {
      boardSettingsEl.classList.add("hidden");
    }
  }

  function attachModalDismiss(backdrop) {
    var onKey = function (e) {
      if (e.key === "Escape") {
        var overlayEl = document.getElementById("sc-ev-lightbox-overlay");
        if (overlayEl && backdrop.id !== "sc-ev-lightbox-overlay") return;
        cleanup();
        backdrop.remove();
      }
    };
    var cleanup = function () {
      document.removeEventListener("keydown", onKey);
    };
    backdrop._cleanupModal = cleanup;
    backdrop.addEventListener("click", function (e) {
      if (e.target === backdrop) {
        cleanup();
        backdrop.remove();
      }
    });
    document.addEventListener("keydown", onKey);
    return cleanup;
  }

  function openPreviewLightbox(evPhoto, opts) {
    if (!evPhoto || !ctx || !ctx.scApi) return;
    var options = opts || {};
    var isOverlay = Boolean(options.overlay);
    if (!isOverlay) {
      closeEvidenceModals();
    } else {
      var prevOverlay = document.getElementById("sc-ev-lightbox-overlay");
      if (prevOverlay) {
        if (typeof prevOverlay._cleanupModal === "function") prevOverlay._cleanupModal();
        prevOverlay.remove();
      }
    }

    var backdrop = el("div", "sc-modal-backdrop");
    backdrop.id = isOverlay ? "sc-ev-lightbox-overlay" : "sc-ev-lightbox-modal";
    if (isOverlay) backdrop.style.zIndex = "10020";
    var cleanup = attachModalDismiss(backdrop);

    var box = el("div", "sc-modal-box sc-ev-lightbox-box");
    var head = el("div", "sc-ev-lightbox-head");
    head.appendChild(el("h3", "sc-modal-title", options.title || "증빙사진 미리보기"));
    var closeBtn = el("button", "btn-secondary sc-btn sc-btn-xs", "×");
    closeBtn.type = "button";
    closeBtn.id = isOverlay ? "btn-sc-ev-lightbox-overlay-close" : "btn-sc-ev-lightbox-close";
    closeBtn.setAttribute("aria-label", "닫기");
    closeBtn.addEventListener("click", function () {
      cleanup();
      backdrop.remove();
    });
    head.appendChild(closeBtn);
    box.appendChild(head);

    if (options.metaText) {
      var metaEl = el("div", "muted sc-ev-lightbox-meta", options.metaText);
      metaEl.style.marginBottom = "8px";
      box.appendChild(metaEl);
    }

    var body = el("div", "sc-ev-lightbox-body");
    var statusTxt = el("div", "muted", "이미지를 불러오는 중…");
    var fullImg = el("img", "sc-ev-lightbox-img hidden");
    fullImg.alt = options.title || "증빙사진 미리보기";
    body.appendChild(statusTxt);
    body.appendChild(fullImg);
    box.appendChild(body);
    backdrop.appendChild(box);
    getModalParent().appendChild(backdrop);

    var myMid = ctx.getMonthId ? ctx.getMonthId() : null;
    ctx.scApi("GET", "/api/photos/" + evPhoto.id + "/image?mode=print")
      .then(function (res) {
        if (!backdrop.isConnected || (ctx.getMonthId && ctx.getMonthId() !== myMid)) return;
        if (res && res.data) {
          fullImg.src = "data:" + (res.mime || "image/jpeg") + ";base64," + res.data;
          fullImg.classList.remove("hidden");
          statusTxt.remove();
        } else {
          statusTxt.textContent = "이미지를 불러오지 못했습니다.";
        }
      })
      .catch(function () {
        if (backdrop.isConnected) statusTxt.textContent = "이미지를 불러오지 못했습니다.";
      });
  }

  function openSiteLinksModal(evPhoto) {
    closeEvidenceModals();
    var m = currentMonthData || {};
    var allPhotos = Array.isArray(m.photos) ? m.photos : [];
    var sitePhotos = allPhotos.filter(function (p) { return p && p.kind === "site"; });

    var backdrop = el("div", "sc-modal-backdrop");
    backdrop.id = "sc-ev-links-modal";
    var cleanup = attachModalDismiss(backdrop);
    var card = el("div", "sc-modal-box sc-ev-links-card");
    card.appendChild(el("h3", "sc-modal-title", "현장사진 연결 선택"));
    var subNotice = el("div", "muted sc-ev-links-sub", "연결하면 현장사진의 날짜·내용이 증빙 기준으로 덮어써집니다.");
    card.appendChild(subNotice);
    var countNotice = el("div", "sc-ev-links-count muted", "");
    countNotice.style.marginBottom = "8px";
    card.appendChild(countNotice);

    var listBox = el("div", "sc-ev-links-list");
    function updateLinkCountNotice() {
      var cnt = listBox.querySelectorAll('input[type="checkbox"]:checked').length;
      countNotice.textContent = cnt > 0
        ? ("선택된 " + cnt + "장의 현장사진 날짜·내용이 증빙 기준으로 덮어써집니다.")
        : "선택된 현장사진이 없습니다 (저장 시 기존 연결이 해제됩니다).";
    }
    var pendingThumbLoads = [];
    if (sitePhotos.length === 0) {
      listBox.appendChild(el("div", "muted", "이 월에 등록된 현장사진이 없습니다."));
    } else {
      sitePhotos.forEach(function (sp, idx) {
        var row = el("label", "sc-ev-link-row");
        var chk = document.createElement("input");
        chk.type = "checkbox";
        chk.value = String(sp.id);
        chk.checked = Number(sp.ev_photo_id) === Number(evPhoto.id);
        chk.addEventListener("change", updateLinkCountNotice);
        row.appendChild(chk);

        var infoTxt = (sp.location || "위치 미입력") + " · " + (sp.taken_date || "일자 미입력") + (sp.content ? " · " + sp.content : "");
        var thumbBox = el("span", "sc-ev-link-thumb-box");
        thumbBox.title = "클릭하여 크게 보기";
        thumbBox.style.position = "relative";
        thumbBox.style.display = "inline-flex";
        thumbBox.style.alignItems = "center";
        thumbBox.style.justifyContent = "center";
        thumbBox.style.minWidth = "48px";
        thumbBox.style.minHeight = "36px";
        thumbBox.style.cursor = "zoom-in";

        var loadingSpan = el("span", "sc-thumb-loading muted", "불러오는 중");
        loadingSpan.style.fontSize = "11px";
        thumbBox.appendChild(loadingSpan);

        var thumb = el("img", "sc-ev-link-thumb hidden");
        thumb.alt = "현장 " + (idx + 1);
        thumbBox.appendChild(thumb);
        thumbBox.addEventListener("click", function (e) {
          e.preventDefault();
          e.stopPropagation();
          openPreviewLightbox(sp, {
            overlay: true,
            title: "현장사진 미리보기 (" + (idx + 1) + ")",
            metaText: infoTxt
          });
        });
        row.appendChild(thumbBox);
        pendingThumbLoads.push({ pid: sp.id, rotation: sp.rotation || 0, img: thumb });

        row.appendChild(el("span", "sc-ev-link-txt", infoTxt));

        var zoomBtn = el("button", "btn-secondary sc-btn sc-btn-xs sc-ev-link-zoom", "크게 보기");
        zoomBtn.type = "button";
        zoomBtn.style.marginLeft = "auto";
        zoomBtn.addEventListener("click", function (e) {
          e.preventDefault();
          e.stopPropagation();
          openPreviewLightbox(sp, {
            overlay: true,
            title: "현장사진 미리보기 (" + (idx + 1) + ")",
            metaText: infoTxt
          });
        });
        row.appendChild(zoomBtn);

        listBox.appendChild(row);
      });
    }
    card.appendChild(listBox);
    updateLinkCountNotice();

    var footer = el("div", "sc-modal-actions");
    var cancelBtn = el("button", "btn-secondary sc-btn", "취소");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", function () { cleanup(); backdrop.remove(); });
    var saveBtn = el("button", "btn-primary sc-btn", "연결 저장");
    saveBtn.type = "button";
    saveBtn.id = "btn-sc-ev-links-save";
    saveBtn.addEventListener("click", async function () {
      var mid = ctx && ctx.getMonthId ? ctx.getMonthId() : null;
      var checkedIds = Array.prototype.slice.call(listBox.querySelectorAll('input[type="checkbox"]:checked'))
        .map(function (c) { return Number(c.value); });
      saveBtn.disabled = true;
      try {
        await ctx.scApi("PUT", "/api/photos/" + evPhoto.id + "/site-links", { site_ids: checkedIds });
        cleanup();
        backdrop.remove();
        await refreshCurrentMonth(mid);
      } catch (err) {
        saveBtn.disabled = false;
        if (ctx.setSaveStatus) ctx.setSaveStatus("error", formatErr(err));
      }
    });
    footer.appendChild(cancelBtn);
    footer.appendChild(saveBtn);
    card.appendChild(footer);
    backdrop.appendChild(card);
    getModalParent().appendChild(backdrop);

    pendingThumbLoads.forEach(function (item) {
      enqueueThumbLoad(item.pid, item.rotation, item.img);
    });
  }

  function buildEvidenceCard(photo, idx, total) {
    var m = currentMonthData || {};
    var allPhotos = Array.isArray(m.photos) ? m.photos : [];
    var items = Array.isArray(m.items) ? m.items : [];
    var boards = Array.isArray(m.evidence_boards) ? m.evidence_boards : [];
    var linkedCount = allPhotos.filter(function (p) {
      return p && p.kind === "site" && Number(p.ev_photo_id) === Number(photo.id);
    }).length;

    var card = el("div", "sc-photo-card sc-ev-card");
    card.setAttribute("data-photo-id", String(photo.id));

    var thumbCol = el("div", "sc-ev-thumb-col");
    var chkRow = el("label", "sc-check-inline sc-ev-card-chk-row");
    chkRow.style.marginBottom = "4px";
    var cardChk = document.createElement("input");
    cardChk.type = "checkbox";
    cardChk.className = "sc-ev-card-chk";
    cardChk.value = String(photo.id);
    cardChk.checked = Boolean(selectedPhotoIds[photo.id]);
    cardChk.addEventListener("change", function () {
      if (cardChk.checked) selectedPhotoIds[photo.id] = true;
      else delete selectedPhotoIds[photo.id];
      renderBulkToolbar();
    });
    chkRow.appendChild(cardChk);
    chkRow.appendChild(el("span", "muted", "선택"));
    thumbCol.appendChild(chkRow);

    var thumbBox = el("div", "sc-photo-thumb-box sc-ev-thumb-clickable");
    thumbBox.tabIndex = 0;
    thumbBox.setAttribute("role", "button");
    thumbBox.setAttribute("aria-label", "증빙사진 크게 보기");
    thumbBox.title = "클릭하여 크게 보기";
    var img = el("img", "sc-photo-thumb");
    img.alt = "증빙사진 " + (idx + 1);
    thumbBox.appendChild(img);
    thumbBox.addEventListener("click", function () { openPreviewLightbox(photo); });
    thumbBox.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openPreviewLightbox(photo);
      }
    });
    enqueueThumbLoad(photo.id, photo.rotation || 0, img);
    thumbCol.appendChild(thumbBox);

    var aiInlineHost = el("div", "sc-ev-ai-host");
    var aiBtn = null;
    if (global.scAi && typeof global.scAi.analyzeStoredEvidence === "function") {
      aiBtn = el("button", "btn-secondary sc-btn sc-btn-xs sc-ev-ai-btn", "AI 인식");
      aiBtn.type = "button";
      thumbCol.appendChild(aiBtn);
    }

    var body = el("div", "sc-photo-fields");
    var row1 = el("div", "sc-ev-field-row");

    var dateWrap = el("label", "sc-photo-field");
    dateWrap.appendChild(el("span", "", "거래일자"));
    var dateIn = el("input", "sc-input sc-ev-date");
    dateIn.type = "text";
    dateIn.value = photo.taken_date || "";
    dateIn.placeholder = "YYYY.MM.DD";
    dateIn.addEventListener("input", function () {
      var mid = ctx && ctx.getMonthId ? ctx.getMonthId() : null;
      photo.taken_date = dateIn.value;
      scheduleSave("ev:" + photo.id + ":taken_date", async function () {
        var upd = await ctx.scApi("PUT", "/api/photos/" + photo.id, { taken_date: dateIn.value });
        if (ctx.getMonthId && ctx.getMonthId() === mid && ctx.setSaveStatus) ctx.setSaveStatus("saved", "저장됨");
        if (upd && Array.isArray(upd.synced_site_ids) && upd.synced_site_ids.length > 0) {
          await refreshCurrentMonth(mid);
        }
      });
    });
    dateIn.addEventListener("blur", function () { flushKey("ev:" + photo.id + ":taken_date"); });
    dateWrap.appendChild(dateIn);

    var amtWrap = el("label", "sc-photo-field");
    amtWrap.appendChild(el("span", "", "금액(원)"));
    var amtIn = el("input", "sc-input sc-ev-amount");
    amtIn.type = "text";
    amtIn.value = formatAmountInput(photo.amount);
    amtIn.placeholder = "빈칸=없음";
    amtIn.addEventListener("input", function () {
      var parsed = parseAmountInput(amtIn.value);
      if (!parsed.ok) {
        if (ctx.setSaveStatus) ctx.setSaveStatus("error", parsed.error);
        return;
      }
      var mid = ctx && ctx.getMonthId ? ctx.getMonthId() : null;
      photo.amount = parsed.value;
      scheduleSave("ev:" + photo.id + ":amount", async function () {
        await ctx.scApi("PUT", "/api/photos/" + photo.id, { amount: parsed.value });
        if (ctx.getMonthId && ctx.getMonthId() === mid && ctx.setSaveStatus) ctx.setSaveStatus("saved", "저장됨");
      });
    });
    amtIn.addEventListener("blur", function () {
      var parsed = parseAmountInput(amtIn.value);
      if (parsed.ok) amtIn.value = formatAmountInput(parsed.value);
      flushKey("ev:" + photo.id + ":amount");
    });
    amtWrap.appendChild(amtIn);

    row1.appendChild(dateWrap);
    row1.appendChild(amtWrap);

    var contentWrap = el("label", "sc-photo-field sc-photo-field-wide");
    contentWrap.appendChild(el("span", "", "내용"));
    var contentIn = el("input", "sc-input sc-ev-content");
    contentIn.type = "text";
    contentIn.value = photo.content || "";
    contentIn.placeholder = "증빙 품목/거래 내용";
    contentIn.addEventListener("input", function () {
      var mid = ctx && ctx.getMonthId ? ctx.getMonthId() : null;
      photo.content = contentIn.value;
      scheduleSave("ev:" + photo.id + ":content", async function () {
        var upd = await ctx.scApi("PUT", "/api/photos/" + photo.id, { content: contentIn.value });
        if (ctx.getMonthId && ctx.getMonthId() === mid && ctx.setSaveStatus) ctx.setSaveStatus("saved", "저장됨");
        if (upd && Array.isArray(upd.synced_site_ids) && upd.synced_site_ids.length > 0) {
          await refreshCurrentMonth(mid);
        }
      });
    });
    contentIn.addEventListener("blur", function () { flushKey("ev:" + photo.id + ":content"); });
    contentWrap.appendChild(contentIn);

    var row2 = el("div", "sc-ev-field-row");
    var itemWrap = el("label", "sc-photo-field");
    itemWrap.appendChild(el("span", "", "을지 항목"));
    var itemSel = el("select", "sc-select sc-ev-item-sel");
    var noneOpt = el("option", "", "미지정");
    noneOpt.value = "";
    itemSel.appendChild(noneOpt);
    items.forEach(function (it) {
      var o = el("option", "", (it.used_date ? it.used_date + " · " : "") + (it.description || "항목"));
      o.value = String(it.id);
      itemSel.appendChild(o);
    });
    itemSel.value = photo.item_id ? String(photo.item_id) : "";
    itemSel.addEventListener("change", async function () {
      var iid = itemSel.value ? Number(itemSel.value) : null;
      await ctx.scApi("PUT", "/api/photos/" + photo.id, { item_id: iid });
      photo.item_id = iid;
      if (ctx.setSaveStatus) ctx.setSaveStatus("saved", "저장됨");
    });
    itemWrap.appendChild(itemSel);

    var boardWrap = el("label", "sc-photo-field");
    boardWrap.appendChild(el("span", "", "소속 대지"));
    var boardSel = el("select", "sc-select sc-ev-board-sel");
    var defOpt = el("option", "", "기본 대지");
    defOpt.value = "";
    boardSel.appendChild(defOpt);
    boards.forEach(function (b) {
      var o = el("option", "", b.name);
      o.value = String(b.id);
      boardSel.appendChild(o);
    });
    boardSel.value = photo.board_id ? String(photo.board_id) : "";
    boardSel.addEventListener("change", async function () {
      var mid = ctx && ctx.getMonthId ? ctx.getMonthId() : null;
      var bid = boardSel.value ? Number(boardSel.value) : null;
      await ctx.scApi("PUT", "/api/photos/" + photo.id, { board_id: bid });
      await refreshCurrentMonth(mid);
    });
    boardWrap.appendChild(boardSel);

    row2.appendChild(itemWrap);
    row2.appendChild(boardWrap);

    var actions = el("div", "sc-photo-actions");
    var linkBtn = el("button", "btn-secondary sc-btn sc-btn-xs sc-ev-link-btn", "현장사진 연결 (" + linkedCount + ")");
    linkBtn.type = "button";
    linkBtn.addEventListener("click", function () { openSiteLinksModal(photo); });
    actions.appendChild(linkBtn);

    var btnGroup = el("div", "sc-photo-btn-group");
    var btnRotL = el("button", "btn-secondary sc-btn sc-btn-xs", "↺");
    btnRotL.type = "button";
    btnRotL.addEventListener("click", async function () {
      var nextRot = normalizeRotation((photo.rotation || 0) - 90);
      var updated = await ctx.scApi("PUT", "/api/photos/" + photo.id, { rotation: nextRot });
      photo.rotation = updated.rotation;
      enqueueThumbLoad(photo.id, updated.rotation, img);
    });
    var btnRotR = el("button", "btn-secondary sc-btn sc-btn-xs", "↻");
    btnRotR.type = "button";
    btnRotR.addEventListener("click", async function () {
      var nextRot = normalizeRotation((photo.rotation || 0) + 90);
      var updated = await ctx.scApi("PUT", "/api/photos/" + photo.id, { rotation: nextRot });
      photo.rotation = updated.rotation;
      enqueueThumbLoad(photo.id, updated.rotation, img);
    });
    var btnUp = el("button", "btn-secondary sc-btn sc-btn-xs", "▲");
    btnUp.type = "button";
    btnUp.disabled = idx === 0;
    btnUp.addEventListener("click", async function () {
      var mid = ctx && ctx.getMonthId ? ctx.getMonthId() : null;
      var res = computeEvidenceReorderIds(m.photos || [], photo.id, -1);
      if (!res.moved) return;
      await ctx.scApi("PUT", "/api/months/" + mid + "/photos/order", { kind: "evidence", ids: res.ids });
      await refreshCurrentMonth(mid);
    });
    var btnDown = el("button", "btn-secondary sc-btn sc-btn-xs", "▼");
    btnDown.type = "button";
    btnDown.disabled = idx === total - 1;
    btnDown.addEventListener("click", async function () {
      var mid = ctx && ctx.getMonthId ? ctx.getMonthId() : null;
      var res = computeEvidenceReorderIds(m.photos || [], photo.id, 1);
      if (!res.moved) return;
      await ctx.scApi("PUT", "/api/months/" + mid + "/photos/order", { kind: "evidence", ids: res.ids });
      await refreshCurrentMonth(mid);
    });
    var btnDel = el("button", "btn-danger sc-btn sc-btn-xs", "삭제");
    btnDel.type = "button";
    btnDel.addEventListener("click", async function () {
      var curItems = (currentMonthData && Array.isArray(currentMonthData.items)) ? currentMonthData.items : [];
      var confirmMsg = buildDeleteConfirmMessage(photo, curItems);
      if (typeof global.confirm === "function" && !global.confirm(confirmMsg)) return;
      var mid = ctx && ctx.getMonthId ? ctx.getMonthId() : null;
      cancelKeyDebouncers("ev:" + photo.id + ":");
      if (ctx.setSaveStatus) ctx.setSaveStatus("saving", "삭제 중…");
      try {
        var delRes = await ctx.scApi("DELETE", "/api/photos/" + photo.id);
        Object.keys(thumbCache).forEach(function (k) {
          if (k.indexOf(String(photo.id) + ":") === 0) delete thumbCache[k];
        });
        if (ctx.onPhotoDeleted) ctx.onPhotoDeleted(photo.id);
        if (ctx.setSaveStatus) ctx.setSaveStatus("saved", "삭제됨");
        var deletedItems = (delRes && Number(delRes.deleted_items) > 0);
        if (deletedItems && ctx && typeof ctx.onItemsChanged === "function") {
          if (!ctx.getMonthId || ctx.getMonthId() === mid) {
            await ctx.onItemsChanged();
          }
        } else {
          await refreshCurrentMonth(mid);
        }
      } catch (err) {
        if (ctx.setSaveStatus) ctx.setSaveStatus("error", "삭제 실패: " + formatErr(err));
      }
    });

    btnGroup.appendChild(btnRotL);
    btnGroup.appendChild(btnRotR);
    btnGroup.appendChild(btnUp);
    btnGroup.appendChild(btnDown);
    btnGroup.appendChild(btnDel);
    actions.appendChild(btnGroup);

    body.appendChild(row1);
    body.appendChild(contentWrap);
    body.appendChild(row2);
    body.appendChild(actions);
    body.appendChild(aiInlineHost);

    if (aiBtn) {
      aiBtn.addEventListener("click", async function () {
        if (aiBtn.disabled) return;
        var myMid = ctx && ctx.getMonthId ? ctx.getMonthId() : null;
        if (!myMid) return;
        aiBtn.disabled = true;
        aiBtn.textContent = "분석 중…";
        aiInlineHost.textContent = "";
        try {
          var res = await global.scAi.analyzeStoredEvidence(photo.id, {
            monthId: myMid,
            scApi: ctx.scApi
          });
          if (!card.isConnected || (ctx.getMonthId && ctx.getMonthId() !== myMid)) return;
          if (!res || !res.ok) {
            var errBox = el("div", "sc-ev-ai-box sc-ev-ai-err");
            errBox.textContent = (res && res.error) || "AI 인식에 실패했습니다.";
            aiInlineHost.appendChild(errBox);
            return;
          }

          var sug = res.suggestion || {};
          var box = el("div", "sc-ev-ai-box");
          box.appendChild(el("div", "sc-ev-ai-head", "AI 인식 제안 (체크한 항목만 반영)"));

          if (Array.isArray(sug.warnings) && sug.warnings.length > 0) {
            sug.warnings.forEach(function (w) {
              box.appendChild(el("div", "sc-ev-ai-warn", String(w)));
            });
          }

          var fieldDefs = [
            { key: "taken_date", label: "거래일자", val: sug.taken_date || "", cur: String(photo.taken_date || "").trim(), valid: Boolean(sug.taken_date) },
            { key: "amount", label: "금액(원)", val: sug.amountValid ? String(sug.amount) : "", cur: photo.amount !== null && photo.amount !== undefined ? String(photo.amount) : "", valid: Boolean(sug.amountValid) },
            { key: "content", label: "내용", val: sug.content || "", cur: String(photo.content || "").trim(), valid: Boolean(sug.content) }
          ];
          var checks = {};
          fieldDefs.forEach(function (fd) {
            var row = el("label", "sc-ev-ai-row");
            var chk = document.createElement("input");
            chk.type = "checkbox";
            chk.disabled = !fd.valid;
            chk.checked = fd.valid && !fd.cur;
            checks[fd.key] = { chk: chk, fd: fd };
            row.appendChild(chk);
            var disp = fd.key === "amount" && fd.valid ? formatAmountInput(Number(fd.val)) + "원" : (fd.val || "추출 안 됨");
            row.appendChild(el("span", "", fd.label + ": " + disp + (fd.cur ? " (기존값 있음)" : "")));
            box.appendChild(row);
          });

          if (!sug.amountValid) {
            box.appendChild(el("div", "sc-ev-ai-warn", "금액을 숫자로 인식하지 못했습니다."));
          }

          var sugLines = Array.isArray(sug.lines) ? sug.lines : [];
          var alreadyLinked = Boolean(photo.item_id);
          var lineStates = [];
          if (sugLines.length > 0) {
            var linesWrap = el("div", "sc-ev-ai-lines");
            linesWrap.appendChild(el("div", "sc-ev-ai-head", "을지 품목 추가 (" + sugLines.length + "건)"));
            if (alreadyLinked) {
              linesWrap.appendChild(el("div", "sc-ev-ai-warn", "이미 을지 항목에 연결된 증빙입니다 (중복 방지를 위해 기본 해제)."));
            }
            var cats = (global.scAi && Array.isArray(global.scAi.CATEGORIES)) ? global.scAi.CATEGORIES : [];
            sugLines.forEach(function (ln) {
              var lState = {
                checked: !alreadyLinked && Boolean(ln.amountValid),
                category: ln.category || 2,
                used_date: ln.used_date || sug.receipt_date || "",
                description: ln.description || "",
                qty: ln.qty || 1,
                unit_price: ln.unit_price || 0,
                amount: ln.amountValid ? ln.amount : ""
              };
              lineStates.push(lState);

              var lRow = el("div", "sc-ev-ai-line-row");
              var lChk = document.createElement("input");
              lChk.type = "checkbox";
              lChk.checked = lState.checked;
              lChk.addEventListener("change", function () {
                lState.checked = lChk.checked;
                updateApplyDisabled();
              });
              lRow.appendChild(lChk);

              var catSel = el("select", "sc-select sc-ev-ai-ln-cat");
              cats.forEach(function (pair) {
                var opt = el("option", "", pair[1]);
                opt.value = String(pair[0]);
                if (pair[0] === lState.category) opt.selected = true;
                catSel.appendChild(opt);
              });
              catSel.addEventListener("change", function () {
                lState.category = parseInt(catSel.value, 10) || 2;
              });
              lRow.appendChild(catSel);

              var descIn = el("input", "sc-input sc-ev-ai-ln-desc");
              descIn.type = "text";
              descIn.value = lState.description;
              descIn.placeholder = "품명/내역";
              descIn.addEventListener("input", function () { lState.description = descIn.value; });
              lRow.appendChild(descIn);

              var qtyIn = el("input", "sc-input sc-ev-ai-ln-qty");
              qtyIn.type = "number";
              qtyIn.step = "0.1";
              qtyIn.min = "0.1";
              qtyIn.value = String(lState.qty);
              qtyIn.addEventListener("input", function () {
                lState.qty = qtyIn.value;
                updateApplyDisabled();
              });
              lRow.appendChild(qtyIn);

              var priceIn = el("input", "sc-input sc-ev-ai-ln-price");
              priceIn.type = "number";
              priceIn.min = "0";
              priceIn.value = String(lState.unit_price);
              priceIn.addEventListener("input", function () {
                lState.unit_price = priceIn.value;
                updateApplyDisabled();
              });
              lRow.appendChild(priceIn);

              var amtLnIn = el("input", "sc-input sc-ev-ai-ln-amt");
              amtLnIn.type = "number";
              amtLnIn.min = "0";
              amtLnIn.value = lState.amount === "" ? "" : String(lState.amount);
              amtLnIn.placeholder = "금액";
              amtLnIn.addEventListener("input", function () {
                lState.amount = amtLnIn.value;
                updateApplyDisabled();
              });
              lRow.appendChild(amtLnIn);

              linesWrap.appendChild(lRow);
            });
            box.appendChild(linesWrap);
          }

          var lineErrBox = el("div", "sc-ev-ai-warn hidden");
          box.appendChild(lineErrBox);

          var actRow = el("div", "sc-ev-ai-actions");
          var applyBtn = el("button", "btn-primary sc-btn sc-btn-xs", "반영");
          applyBtn.type = "button";
          function buildPlanFromUi() {
            return global.scAi.buildEvidenceApplyPlan({
              photo: photo,
              fallbackDate: sug.receipt_date || "",
              fieldChecks: {
                taken_date: { checked: checks.taken_date.chk.checked, value: sug.taken_date },
                amount: { checked: checks.amount.chk.checked, value: sug.amount },
                content: { checked: checks.content.chk.checked, value: sug.content }
              },
              lineItems: lineStates
            });
          }
          var updateApplyDisabled = function () {
            var plan = buildPlanFromUi();
            if (plan.errors.length > 0) {
              lineErrBox.textContent = plan.errors.join(" / ");
              lineErrBox.classList.remove("hidden");
              applyBtn.disabled = true;
              return;
            }
            lineErrBox.textContent = "";
            lineErrBox.classList.add("hidden");
            applyBtn.disabled = !plan.photoPatch && plan.itemPayloads.length === 0;
          };
          Object.keys(checks).forEach(function (k) {
            checks[k].chk.addEventListener("change", updateApplyDisabled);
          });
          updateApplyDisabled();

          applyBtn.addEventListener("click", async function () {
            var plan = buildPlanFromUi();
            if (plan.errors.length > 0 || (!plan.photoPatch && plan.itemPayloads.length === 0)) return;
            applyBtn.disabled = true;
            try {
              var execRes = await global.scAi.executeEvidenceApplyPlan({
                monthId: myMid,
                photoId: photo.id,
                plan: plan,
                scApi: ctx.scApi
              });
              if (plan.photoPatch) {
                if (plan.photoPatch.taken_date !== undefined) {
                  photo.taken_date = plan.photoPatch.taken_date;
                  dateIn.value = plan.photoPatch.taken_date;
                }
                if (plan.photoPatch.amount !== undefined) {
                  photo.amount = plan.photoPatch.amount;
                  amtIn.value = formatAmountInput(plan.photoPatch.amount);
                }
                if (plan.photoPatch.content !== undefined) {
                  photo.content = plan.photoPatch.content;
                  contentIn.value = plan.photoPatch.content;
                }
              }
              if (execRes && execRes.linkedItemId) {
                photo.item_id = execRes.linkedItemId;
              }
              if (ctx.setSaveStatus) ctx.setSaveStatus("saved", "AI 인식 반영됨");
              aiInlineHost.textContent = "";
              if (plan.itemPayloads.length > 0 && ctx && typeof ctx.onItemsChanged === "function") {
                if (!ctx.getMonthId || ctx.getMonthId() === myMid) {
                  await ctx.onItemsChanged();
                }
              } else {
                await refreshCurrentMonth(myMid);
              }
            } catch (putErr) {
              applyBtn.disabled = false;
              var errLine = el("div", "sc-ev-ai-err", formatErr(putErr) + " (새로 만든 을지 항목은 되돌렸습니다)");
              box.appendChild(errLine);
            }
          });

          var cancelBtn = el("button", "btn-secondary sc-btn sc-btn-xs", "취소");
          cancelBtn.type = "button";
          cancelBtn.addEventListener("click", function () { aiInlineHost.textContent = ""; });
          actRow.appendChild(applyBtn);
          actRow.appendChild(cancelBtn);
          box.appendChild(actRow);
          aiInlineHost.appendChild(box);
        } catch (err) {
          if (!card.isConnected || (ctx.getMonthId && ctx.getMonthId() !== myMid)) return;
          var errBox2 = el("div", "sc-ev-ai-box sc-ev-ai-err");
          errBox2.textContent = formatErr(err);
          aiInlineHost.appendChild(errBox2);
        } finally {
          if (card.isConnected) {
            aiBtn.disabled = false;
            aiBtn.textContent = "AI 인식";
          }
        }
      });
    }

    card.appendChild(thumbCol);
    card.appendChild(body);
    return card;
  }

  function formatBoardOptionLabel(board, count) {
    var cnt = Number(count || 0);
    if (!board) {
      return "기본 대지 (" + cnt + "장)";
    }
    var perPage = Number(board.per_page) === 2 ? "2장/쪽" : "1장/쪽";
    var fit = board.fit_mode === "cover" ? "채우기" : "맞춤";
    return (board.name || "증빙보드") + " (" + cnt + "장 · " + perPage + " · " + fit + ")";
  }

  function buildMoveTargetBoards(monthData, currentBoardId) {
    var m = monthData || {};
    var boards = Array.isArray(m.evidence_boards) ? m.evidence_boards : [];
    var allPhotos = Array.isArray(m.photos) ? m.photos : [];
    var evPhotos = allPhotos.filter(function (p) { return p && p.kind === "evidence"; });
    var validBoardIds = {};
    boards.forEach(function (b) { validBoardIds[b.id] = true; });

    var targets = [];
    if (currentBoardId !== null && currentBoardId !== undefined) {
      var basicCount = evPhotos.filter(function (p) {
        return p.board_id === null || p.board_id === undefined || !validBoardIds[p.board_id];
      }).length;
      targets.push({ id: null, label: formatBoardOptionLabel(null, basicCount) });
    }
    boards.forEach(function (b) {
      if (currentBoardId !== null && currentBoardId !== undefined && Number(b.id) === Number(currentBoardId)) {
        return;
      }
      var bCount = evPhotos.filter(function (p) { return Number(p.board_id) === Number(b.id); }).length;
      targets.push({ id: b.id, label: formatBoardOptionLabel(b, bCount) });
    });
    return targets;
  }

  function renderBulkToolbar() {
    if (!bulkToolbarEl) return;
    bulkToolbarEl.textContent = "";
    var list = getFilteredEvidencePhotos();
    if (list.length === 0) {
      bulkToolbarEl.classList.add("hidden");
      return;
    }
    bulkToolbarEl.classList.remove("hidden");

    var visibleIds = {};
    list.forEach(function (p) { visibleIds[p.id] = true; });
    Object.keys(selectedPhotoIds).forEach(function (k) {
      if (!visibleIds[k]) delete selectedPhotoIds[k];
    });
    var selectedList = list.filter(function (p) { return Boolean(selectedPhotoIds[p.id]); });
    var selectedCount = selectedList.length;

    var toggleAllBtn = el("button", "btn-secondary sc-btn sc-btn-xs", "전체 선택/해제");
    toggleAllBtn.type = "button";
    toggleAllBtn.id = "btn-sc-ev-select-all";
    toggleAllBtn.addEventListener("click", function () {
      var allSelected = list.length > 0 && selectedCount === list.length;
      if (allSelected) {
        selectedPhotoIds = {};
      } else {
        list.forEach(function (p) { selectedPhotoIds[p.id] = true; });
      }
      renderCards();
    });
    bulkToolbarEl.appendChild(toggleAllBtn);

    var cntSpan = el("span", "sc-ev-selected-count muted", "선택 " + selectedCount + "장");
    cntSpan.id = "sc-ev-selected-count";
    bulkToolbarEl.appendChild(cntSpan);

    var targets = buildMoveTargetBoards(currentMonthData, selectedBoardId);
    var targetSel = el("select", "sc-select sc-ev-move-board-sel");
    targetSel.id = "sc-ev-move-board-sel";
    if (targets.length === 0) {
      var noOpt = el("option", "", "이동할 대지 없음");
      noOpt.value = "";
      targetSel.appendChild(noOpt);
      targetSel.disabled = true;
    } else {
      targets.forEach(function (t) {
        var opt = el("option", "", t.label);
        opt.value = t.id === null ? "" : String(t.id);
        targetSel.appendChild(opt);
      });
    }
    bulkToolbarEl.appendChild(targetSel);

    var moveBtn = el("button", "btn-primary sc-btn sc-btn-xs", "선택 이동");
    moveBtn.type = "button";
    moveBtn.id = "btn-sc-ev-move-apply";
    moveBtn.disabled = selectedCount === 0 || targets.length === 0;
    moveBtn.addEventListener("click", async function () {
      var mid = ctx && ctx.getMonthId ? ctx.getMonthId() : null;
      if (!mid || !ctx || !ctx.scApi || selectedCount === 0 || targets.length === 0) return;
      var targetBoardId = targetSel.value === "" ? null : Number(targetSel.value);
      moveBtn.disabled = true;
      toggleAllBtn.disabled = true;
      targetSel.disabled = true;
      var moved = 0;
      var failed = 0;
      for (var i = 0; i < selectedList.length; i++) {
        if (statusEl) statusEl.textContent = "이동 중 (" + (i + 1) + "/" + selectedList.length + ")";
        try {
          await ctx.scApi("PUT", "/api/photos/" + selectedList[i].id, { board_id: targetBoardId });
          moved++;
        } catch (_) {
          failed++;
        }
      }
      selectedPhotoIds = {};
      if (ctx.getMonthId && ctx.getMonthId() === mid) {
        if (statusEl) {
          statusEl.textContent = failed > 0
            ? (moved + "장 이동, " + failed + "장 실패")
            : (moved + "장 이동 완료");
        }
        await refreshCurrentMonth(mid);
      }
    });
    bulkToolbarEl.appendChild(moveBtn);
  }

  function renderCards() {
    if (!listEl) return;
    listEl.textContent = "";
    var list = getFilteredEvidencePhotos();
    if (countEl) countEl.textContent = list.length + "장";
    renderBulkToolbar();
    if (list.length === 0) {
      listEl.appendChild(el("div", "sc-photo-empty", "이 대지에 등록된 증빙사진이 없습니다. 파일 선택, 드래그&드롭 또는 Ctrl+V로 추가하세요."));
      return;
    }
    for (var i = 0; i < list.length; i++) {
      listEl.appendChild(buildEvidenceCard(list[i], i, list.length));
    }
  }

  function mount(containerEl, options) {
    container = containerEl;
    ctx = options;
    container.textContent = "";

    var head = el("div", "sc-photo-head");
    var titleWrap = el("div", "sc-topbar-group");
    titleWrap.appendChild(el("h3", "sc-panel-title", "증빙자료 (이미지·PDF)"));
    countEl = el("span", "sc-photo-count", "0장");
    titleWrap.appendChild(countEl);

    var ctrlWrap = el("div", "sc-topbar-group");
    fileInput = el("input", "hidden");
    fileInput.type = "file";
    fileInput.accept = "image/*,.pdf";
    fileInput.multiple = true;
    fileInput.id = "sc-ev-file-input";
    fileInput.addEventListener("change", function () {
      if (fileInput.files && fileInput.files.length > 0) handleFiles(fileInput.files);
    });

    uploadBtn = el("button", "btn-primary sc-btn", "+ 증빙 추가");
    uploadBtn.type = "button";
    uploadBtn.id = "btn-sc-ev-upload";
    uploadBtn.addEventListener("click", function () { if (fileInput) fileInput.click(); });
    ctrlWrap.appendChild(fileInput);
    ctrlWrap.appendChild(uploadBtn);

    head.appendChild(titleWrap);
    head.appendChild(ctrlWrap);

    boardsBarEl = el("div", "sc-ev-boards-bar");
    boardsBarEl.id = "sc-ev-boards-bar";
    boardSettingsEl = el("div", "sc-ev-board-settings hidden");
    boardSettingsEl.id = "sc-ev-board-settings";

    statusEl = el("div", "sc-photo-status");
    statusEl.id = "sc-ev-status";

    var dropZone = el("div", "sc-photo-dropzone");
    dropZone.textContent = "여기에 증빙 이미지 또는 PDF를 끌어다 놓거나 Ctrl+V 로 붙여넣으세요 (이미지 또는 PDF(쪽마다 증빙 1장) / 이미지 20MB · PDF 50MB, 최대 20쪽)";
    dropZone.addEventListener("dragover", function (e) { e.preventDefault(); dropZone.classList.add("dragover"); });
    dropZone.addEventListener("dragleave", function () { dropZone.classList.remove("dragover"); });
    dropZone.addEventListener("drop", function (e) {
      e.preventDefault();
      dropZone.classList.remove("dragover");
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) handleFiles(e.dataTransfer.files);
    });

    bulkToolbarEl = el("div", "sc-ev-bulk-toolbar hidden");
    bulkToolbarEl.id = "sc-ev-bulk-toolbar";
    bulkToolbarEl.style.display = "flex";
    bulkToolbarEl.style.gap = "8px";
    bulkToolbarEl.style.alignItems = "center";
    bulkToolbarEl.style.flexWrap = "wrap";
    bulkToolbarEl.style.marginBottom = "8px";

    listEl = el("div", "sc-photo-list");
    listEl.id = "sc-ev-list";

    container.appendChild(head);
    container.appendChild(boardsBarEl);
    container.appendChild(boardSettingsEl);
    container.appendChild(statusEl);
    container.appendChild(dropZone);
    container.appendChild(bulkToolbarEl);
    container.appendChild(listEl);

    if (!pasteBound && typeof document !== "undefined") {
      pasteBound = true;
      document.addEventListener("paste", function (e) {
        var view = document.getElementById("view-sc-cost");
        var viewVisible = Boolean(view && !view.classList.contains("hidden"));
        var ok = canHandleEvidencePaste({
          isActiveTab: isTabActive && viewVisible,
          activeElement: document.activeElement,
          hasMonth: Boolean(ctx && ctx.getMonthId && ctx.getMonthId())
        });
        if (!ok || !e.clipboardData || !e.clipboardData.items) return;
        var pastedFiles = [];
        for (var i = 0; i < e.clipboardData.items.length; i++) {
          var item = e.clipboardData.items[i];
          if (item.kind === "file") {
            var f = item.getAsFile();
            var isImg = item.type && item.type.indexOf("image/") === 0;
            var isPdf = (item.type === "application/pdf") || (f && /\.pdf$/i.test(f.name || ""));
            if (isImg && f) {
              var ext = item.type.split("/")[1] === "jpeg" ? "jpg" : (item.type.split("/")[1] || "png");
              pastedFiles.push(new File([f], "pasted_" + Date.now() + "_" + i + "." + ext, { type: item.type }));
            } else if (isPdf && f) {
              var pdfName = (f.name && /\.pdf$/i.test(f.name)) ? f.name : ("pasted_" + Date.now() + "_" + i + ".pdf");
              pastedFiles.push(new File([f], pdfName, { type: "application/pdf" }));
            }
          }
        }
        if (pastedFiles.length > 0) {
          e.preventDefault();
          handleFiles(pastedFiles);
        }
      });
    }
    render(null);
  }

  function render(monthData) {
    currentMonthData = monthData;
    if (!container) return;
    var nextMid = monthData && monthData.id ? monthData.id : null;
    if (nextMid !== lastRenderedMonthId) {
      cancelAll();
      selectedPhotoIds = {};
      lastRenderedMonthId = nextMid;
      selectedBoardId = null;
      if (statusEl) statusEl.textContent = "";
    }
    renderBoardsBar();
    renderCards();
  }

  function setTabActive(active) {
    isTabActive = Boolean(active);
  }

  var api = {
    mount: mount,
    render: render,
    flush: flush,
    cancelAll: cancelAll,
    setTabActive: setTabActive,
    buildPdfPageSafeFileName: buildPdfPageSafeFileName,
    formatBoardOptionLabel: formatBoardOptionLabel,
    buildMoveTargetBoards: buildMoveTargetBoards,
    validateEvidenceFile: validateEvidenceFile,
    parseAmountInput: parseAmountInput,
    formatAmountInput: formatAmountInput,
    canHandleEvidencePaste: canHandleEvidencePaste,
    computeEvidenceReorderIds: computeEvidenceReorderIds,
    buildDeleteConfirmMessage: buildDeleteConfirmMessage
  };

  global.scEvidence = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
