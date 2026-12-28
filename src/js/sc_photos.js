(function (global) {
  "use strict";

  var MAX_PHOTO_BYTES = 20 * 1024 * 1024;
  var ALLOWED_EXTS = ["jpg", "jpeg", "png", "webp", "bmp", "gif"];
  var MAX_THUMB_CONCURRENCY = 3;

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function validatePhotoFile(file) {
    if (!file) return { ok: false, reason: "파일이 없습니다." };
    var name = String(file.name || "");
    var dot = name.lastIndexOf(".");
    var ext = dot !== -1 ? name.slice(dot + 1).trim().toLowerCase() : "";
    if (!ext || ALLOWED_EXTS.indexOf(ext) === -1) {
      return { ok: false, reason: "지원하지 않는 확장자입니다: " + (ext || "없음") };
    }
    var size = Number(file.size || 0);
    if (size <= 0) {
      return { ok: false, reason: "빈 파일입니다." };
    }
    if (size > MAX_PHOTO_BYTES) {
      return { ok: false, reason: "파일 크기가 20MB를 초과합니다." };
    }
    return { ok: true, ext: ext };
  }

  function normalizeRotation(rot) {
    var n = parseInt(rot, 10);
    if (!Number.isFinite(n)) n = 0;
    return ((n % 360) + 360) % 360;
  }

  function normalizePhotoPayload(raw) {
    raw = raw || {};
    var out = {};
    if (raw.location !== undefined) out.location = String(raw.location || "");
    if (raw.taken_date !== undefined) out.taken_date = String(raw.taken_date || "");
    if (raw.content !== undefined) out.content = String(raw.content || "");
    if (raw.rotation !== undefined) out.rotation = normalizeRotation(raw.rotation);
    if (raw.stamp !== undefined) out.stamp = raw.stamp ? 1 : 0;
    return out;
  }

  function makeThumbCacheKey(id, rotation) {
    return String(id) + ":" + String(normalizeRotation(rotation));
  }

  function computeReorderIds(photos, photoId, direction) {
    var siteList = (photos || []).filter(function (p) { return p && p.kind === "site"; });
    var idx = -1;
    for (var i = 0; i < siteList.length; i++) {
      if (Number(siteList[i].id) === Number(photoId)) {
        idx = i;
        break;
      }
    }
    if (idx === -1) {
      return {
        moved: false,
        ids: siteList.map(function (p) { return Number(p.id); }),
        reordered: siteList.slice()
      };
    }
    var target = direction < 0 ? idx - 1 : idx + 1;
    if (target < 0 || target >= siteList.length) {
      return {
        moved: false,
        ids: siteList.map(function (p) { return Number(p.id); }),
        reordered: siteList.slice()
      };
    }
    var copy = siteList.slice();
    var tmp = copy[idx];
    copy[idx] = copy[target];
    copy[target] = tmp;
    return {
      moved: true,
      ids: copy.map(function (p) { return Number(p.id); }),
      reordered: copy
    };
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
    if (typeof err.detail === "string") return err.detail;
    if (err.detail && typeof err.detail === "object" && err.detail.msg) return String(err.detail.msg);
    if (err.message) return String(err.message);
    return String(err);
  }

  function canHandleSitePaste(opts) {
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

  var ctx = null;
  var container = null;
  var lastRenderedMonthId = null;
  var currentPhotos = [];
  var currentEvidencePhotos = [];
  var debouncers = {};
  var thumbCache = {};
  var thumbQueue = [];
  var activeThumbCount = 0;
  var ioObserver = null;
  var listEl = null;
  var statusEl = null;
  var countEl = null;
  var uploadBtn = null;
  var fileInput = null;
  var uploading = false;
  var isTabActive = true;
  var pasteBound = false;

  function clearDebouncers() {
    Object.keys(debouncers).forEach(function (k) {
      if (debouncers[k] && debouncers[k].timer) {
        clearTimeout(debouncers[k].timer);
      }
    });
    debouncers = {};
  }

  function cancelPhotoDebouncer(pid) {
    var prefix = String(pid) + ":";
    Object.keys(debouncers).forEach(function (k) {
      if (k.indexOf(prefix) === 0 && debouncers[k]) {
        if (debouncers[k].timer) clearTimeout(debouncers[k].timer);
        delete debouncers[k];
      }
    });
  }

  function scheduleFieldSave(pid, field, getValueFn) {
    var key = String(pid) + ":" + field;
    if (debouncers[key] && debouncers[key].timer) {
      clearTimeout(debouncers[key].timer);
    }
    var capturedMonthId = ctx && ctx.getMonthId ? ctx.getMonthId() : null;
    var run = async function () {
      delete debouncers[key];
      if (!ctx || !ctx.scApi) return;
      var payload = {};
      payload[field] = getValueFn();
      var norm = normalizePhotoPayload(payload);
      if (ctx.setSaveStatus) ctx.setSaveStatus("saving", "저장 중…");
      try {
        var updated = await ctx.scApi("PUT", "/api/photos/" + pid, norm);
        for (var i = 0; i < currentPhotos.length; i++) {
          if (Number(currentPhotos[i].id) === Number(pid)) {
            currentPhotos[i] = updated;
            break;
          }
        }
        if (ctx.getMonthId && ctx.getMonthId() === capturedMonthId) {
          if (ctx.setSaveStatus) ctx.setSaveStatus("saved", "저장됨");
          var md = ctx.getMonthData ? ctx.getMonthData() : null;
          if (md && Array.isArray(md.photos)) {
            for (var j = 0; j < md.photos.length; j++) {
              if (Number(md.photos[j].id) === Number(pid)) {
                md.photos[j] = updated;
                break;
              }
            }
          }
        }
      } catch (err) {
        if (ctx.getMonthId && ctx.getMonthId() === capturedMonthId) {
          if (ctx.setSaveStatus) ctx.setSaveStatus("error", "저장 실패: " + formatErr(err));
        }
      }
    };
    debouncers[key] = {
      run: run,
      timer: setTimeout(run, 300)
    };
  }

  function flushPhotoField(pid, field) {
    var key = String(pid) + ":" + field;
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

  function cancelAll() {
    clearDebouncers();
    thumbQueue = [];
    thumbCache = {};
    if (ioObserver && typeof ioObserver.disconnect === "function") {
      ioObserver.disconnect();
    }
  }

  function pumpThumbQueue() {
    while (activeThumbCount < MAX_THUMB_CONCURRENCY && thumbQueue.length > 0) {
      var task = thumbQueue.shift();
      (function (t) {
        activeThumbCount++;
        var key = makeThumbCacheKey(t.pid, t.rotation);
        if (thumbCache[key]) {
          activeThumbCount--;
          applyThumbToImg(t.imgEl, thumbCache[key]);
          pumpThumbQueue();
          return;
        }
        if (!ctx || !ctx.scApi) {
          activeThumbCount--;
          pumpThumbQueue();
          return;
        }
        ctx.scApi("GET", "/api/photos/" + t.pid + "/image?mode=thumb")
          .then(function (res) {
            if (res && res.data) {
              var url = "data:" + (res.mime || "image/jpeg") + ";base64," + res.data;
              thumbCache[key] = url;
              if (t.monthId === (ctx && ctx.getMonthId ? ctx.getMonthId() : null)) {
                applyThumbToImg(t.imgEl, url);
              }
            }
          })
          .catch(function () {
            if (t.imgEl && t.imgEl.parentNode) {
              t.imgEl.alt = "미리보기 실패";
            }
          })
          .finally(function () {
            activeThumbCount--;
            pumpThumbQueue();
          });
      })(task);
    }
  }

  function applyThumbToImg(imgEl, url) {
    if (!imgEl || !imgEl.isConnected) return;
    imgEl.src = url;
    imgEl.classList.add("loaded");
  }

  function enqueueThumbLoad(pid, rotation, imgEl) {
    var key = makeThumbCacheKey(pid, rotation);
    if (thumbCache[key]) {
      applyThumbToImg(imgEl, thumbCache[key]);
      return;
    }
    var mid = ctx && ctx.getMonthId ? ctx.getMonthId() : null;
    thumbQueue.push({ pid: pid, rotation: rotation, imgEl: imgEl, monthId: mid });
    pumpThumbQueue();
  }

  async function refreshCurrentMonth(targetMonthId) {
    if (!ctx || !ctx.scApi || !targetMonthId) return;
    try {
      var fresh = await ctx.scApi("GET", "/api/months/" + targetMonthId);
      if (ctx.getMonthId && ctx.getMonthId() !== targetMonthId) return;
      if (ctx.onMonthDataUpdated) ctx.onMonthDataUpdated(fresh);
      render(fresh);
    } catch (_) {}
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

    var warnMsg = files.length > 50 ? "한 번에 50장을 초과해 업로드합니다(" + files.length + "장). " : "";
    uploading = true;
    if (uploadBtn) uploadBtn.disabled = true;

    var failures = [];
    var uploadedCount = 0;
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      if (statusEl) {
        statusEl.textContent = warnMsg + (i + 1) + "/" + files.length + " 업로드 중…";
      }
      var v = validatePhotoFile(f);
      if (!v.ok) {
        failures.push(f.name + " (" + v.reason + ")");
        continue;
      }
      try {
        var dataUrl = await readFileAsDataUrl(f);
        await ctx.scApi("POST", "/api/months/" + mid + "/photos", {
          kind: "site",
          file_name: f.name,
          data: dataUrl,
          last_modified_ms: Number(f.lastModified || 0)
        });
        uploadedCount++;
      } catch (err) {
        failures.push(f.name + " (" + formatErr(err) + ")");
      }
      // 대량 업로드 시 UI 응답성 유지를 위해 이벤트 루프 양보
      await new Promise(function (r) { setTimeout(r, 0); });
    }

    uploading = false;
    if (uploadBtn) uploadBtn.disabled = false;
    if (fileInput) fileInput.value = "";

    var sameMonth = ctx.getMonthId && ctx.getMonthId() === mid;
    if (sameMonth) {
      if (failures.length > 0) {
        if (statusEl) {
          statusEl.textContent = warnMsg + uploadedCount + "장 업로드, 실패 " + failures.length + "건: " + failures.join("; ");
        }
      } else {
        if (statusEl) statusEl.textContent = warnMsg + uploadedCount + "장 업로드 완료";
      }
      if (uploadedCount > 0) {
        await refreshCurrentMonth(mid);
      }
    }
  }

  async function handleRotate(photo, delta) {
    if (!ctx || !ctx.scApi) return;
    var mid = ctx.getMonthId ? ctx.getMonthId() : null;
    var nextRot = normalizeRotation((photo.rotation || 0) + delta);
    photo.rotation = nextRot;
    if (ctx.setSaveStatus) ctx.setSaveStatus("saving", "회전 저장 중…");
    try {
      var updated = await ctx.scApi("PUT", "/api/photos/" + photo.id, { rotation: nextRot });
      photo.rotation = updated.rotation;
      if (ctx.getMonthId && ctx.getMonthId() === mid) {
        if (ctx.setSaveStatus) ctx.setSaveStatus("saved", "저장됨");
        var card = listEl && listEl.querySelector('[data-photo-id="' + photo.id + '"]');
        var imgEl = card && card.querySelector("img.sc-photo-thumb");
        if (imgEl) {
          enqueueThumbLoad(photo.id, updated.rotation, imgEl);
        }
      }
    } catch (err) {
      if (ctx.setSaveStatus) ctx.setSaveStatus("error", "회전 실패: " + formatErr(err));
    }
  }

  async function handleReorder(photo, direction) {
    if (!ctx || !ctx.scApi) return;
    var mid = ctx.getMonthId ? ctx.getMonthId() : null;
    if (!mid) return;
    var prev = currentPhotos.slice();
    var res = computeReorderIds(currentPhotos, photo.id, direction);
    if (!res.moved) return;

    currentPhotos = res.reordered;
    renderCards();
    if (ctx.setSaveStatus) ctx.setSaveStatus("saving", "순서 저장 중…");
    try {
      await ctx.scApi("PUT", "/api/months/" + mid + "/photos/order", {
        kind: "site",
        ids: res.ids
      });
      if (ctx.getMonthId && ctx.getMonthId() === mid) {
        if (ctx.setSaveStatus) ctx.setSaveStatus("saved", "저장됨");
        await refreshCurrentMonth(mid);
      }
    } catch (err) {
      currentPhotos = prev;
      renderCards();
      if (ctx.setSaveStatus) ctx.setSaveStatus("error", "순서 저장 실패: " + formatErr(err));
    }
  }

  async function handleDelete(photo) {
    if (!ctx || !ctx.scApi) return;
    if (typeof global.confirm === "function") {
      if (!global.confirm("이 현장사진을 삭제하시겠습니까?")) return;
    }
    var mid = ctx.getMonthId ? ctx.getMonthId() : null;
    cancelPhotoDebouncer(photo.id);
    if (ctx.setSaveStatus) ctx.setSaveStatus("saving", "삭제 중…");
    try {
      await ctx.scApi("DELETE", "/api/photos/" + photo.id);
      if (ctx.getMonthId && ctx.getMonthId() === mid) {
        if (ctx.setSaveStatus) ctx.setSaveStatus("saved", "삭제됨");
        await refreshCurrentMonth(mid);
      }
    } catch (err) {
      if (ctx.setSaveStatus) ctx.setSaveStatus("error", "삭제 실패: " + formatErr(err));
    }
  }

  function formatEvidenceOptionLabel(ev, index) {
    var num = String((index || 0) + 1) + "번";
    var date = (ev && ev.taken_date) ? String(ev.taken_date) : "-";
    var rawContent = (ev && ev.content) ? String(ev.content).trim() : "";
    var shortContent = rawContent.length > 20 ? rawContent.slice(0, 20) + "…" : (rawContent || "내용없음");
    var amt = (ev && ev.amount !== null && ev.amount !== undefined && ev.amount !== "")
      ? Number(ev.amount).toLocaleString("ko-KR") + "원"
      : "-";
    return num + " · " + date + " · " + shortContent + " · " + amt;
  }

  async function openEvidencePreviewModal(evId) {
    if (!evId || !ctx || !ctx.scApi) return;
    var prev = document.getElementById("sc-photo-ev-lightbox");
    if (prev) prev.remove();

    var evObj = currentEvidencePhotos.find(function (e) { return Number(e.id) === Number(evId); }) || {};
    var backdrop = el("div", "sc-modal-backdrop");
    backdrop.id = "sc-photo-ev-lightbox";
    var onKey = function (e) {
      if (e.key === "Escape") closeIt();
    };
    function closeIt() {
      document.removeEventListener("keydown", onKey);
      backdrop.remove();
    }
    backdrop.addEventListener("click", function (e) {
      if (e.target === backdrop) closeIt();
    });
    document.addEventListener("keydown", onKey);

    var box = el("div", "sc-modal-box sc-ev-lightbox-box");
    var head = el("div", "sc-ev-lightbox-head");
    head.appendChild(el("h3", "sc-modal-title", "연결 증빙 미리보기"));
    var closeBtn = el("button", "btn-secondary sc-btn sc-btn-xs", "×");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "닫기");
    closeBtn.addEventListener("click", closeIt);
    head.appendChild(closeBtn);
    box.appendChild(head);

    var metaTxt = (evObj.taken_date || "일자 미입력") + (evObj.content ? " · " + evObj.content : "");
    var metaEl = el("div", "muted sc-ev-lightbox-meta", metaTxt);
    metaEl.style.marginBottom = "8px";
    box.appendChild(metaEl);

    var body = el("div", "sc-ev-lightbox-body");
    var statusTxt = el("div", "muted", "이미지를 불러오는 중…");
    var fullImg = el("img", "sc-ev-lightbox-img hidden");
    fullImg.alt = "연결 증빙 미리보기";
    body.appendChild(statusTxt);
    body.appendChild(fullImg);
    box.appendChild(body);
    backdrop.appendChild(box);
    (document.body || container).appendChild(backdrop);

    try {
      var res = await ctx.scApi("GET", "/api/photos/" + evId + "/image?mode=print");
      if (!backdrop.isConnected) return;
      if (res && res.data) {
        fullImg.src = "data:" + (res.mime || "image/jpeg") + ";base64," + res.data;
        fullImg.classList.remove("hidden");
        statusTxt.remove();
      } else {
        statusTxt.textContent = "이미지를 불러오지 못했습니다.";
      }
    } catch (_) {
      if (backdrop.isConnected) statusTxt.textContent = "이미지를 불러오지 못했습니다.";
    }
  }

  async function refreshCurrentMonth(mid) {
    if (!mid || !ctx || !ctx.scApi) return;
    var fresh = await ctx.scApi("GET", "/api/months/" + mid);
    if (ctx.getMonthId && ctx.getMonthId() !== mid) return;
    render(fresh);
    if (typeof ctx.onMonthDataUpdated === "function") {
      ctx.onMonthDataUpdated(fresh);
    }
  }

  function buildPhotoCard(photo, idx, total) {
    var card = el("div", "sc-photo-card");
    card.setAttribute("data-photo-id", String(photo.id));
    var isLinked = Boolean(photo.ev_photo_id);

    var thumbBox = el("div", "sc-photo-thumb-box");
    var img = el("img", "sc-photo-thumb");
    img.alt = "현장사진 " + (idx + 1);
    thumbBox.appendChild(img);

    if (ioObserver) {
      img._photoMeta = { id: photo.id, rotation: photo.rotation || 0 };
      ioObserver.observe(img);
    } else {
      enqueueThumbLoad(photo.id, photo.rotation || 0, img);
    }

    var body = el("div", "sc-photo-fields");

    var row1 = el("div", "sc-photo-field-row");
    var locWrap = el("label", "sc-photo-field");
    locWrap.appendChild(el("span", "", "위치"));
    var locIn = el("input", "sc-input sc-photo-location");
    locIn.type = "text";
    locIn.value = photo.location || "";
    locIn.placeholder = "예: 지상 1층";
    locIn.addEventListener("input", function () {
      photo.location = locIn.value;
      scheduleFieldSave(photo.id, "location", function () { return locIn.value; });
    });
    locIn.addEventListener("blur", function () { flushPhotoField(photo.id, "location"); });
    locWrap.appendChild(locIn);

    var dateWrap = el("label", "sc-photo-field");
    dateWrap.appendChild(el("span", "", "촬영일자"));
    var dateIn = el("input", "sc-input sc-photo-date" + (isLinked ? " sc-input-linked" : ""));
    dateIn.type = "text";
    dateIn.value = photo.taken_date || "";
    dateIn.placeholder = "YYYY.MM.DD";
    dateIn.readOnly = isLinked;
    if (isLinked) dateIn.title = "증빙을 수정하면 자동으로 바뀝니다";
    dateIn.addEventListener("input", function () {
      if (isLinked) return;
      photo.taken_date = dateIn.value;
      scheduleFieldSave(photo.id, "taken_date", function () { return dateIn.value; });
    });
    dateIn.addEventListener("blur", function () {
      if (!isLinked) flushPhotoField(photo.id, "taken_date");
    });
    dateWrap.appendChild(dateIn);

    row1.appendChild(locWrap);
    row1.appendChild(dateWrap);

    var contentWrap = el("label", "sc-photo-field sc-photo-field-wide");
    contentWrap.appendChild(el("span", "", "내용"));
    var contentIn = el("input", "sc-input sc-photo-content" + (isLinked ? " sc-input-linked" : ""));
    contentIn.type = "text";
    contentIn.value = photo.content || "";
    contentIn.placeholder = "작업 및 안전조치 내용";
    contentIn.readOnly = isLinked;
    if (isLinked) contentIn.title = "증빙을 수정하면 자동으로 바뀝니다";
    contentIn.addEventListener("input", function () {
      if (isLinked) return;
      photo.content = contentIn.value;
      scheduleFieldSave(photo.id, "content", function () { return contentIn.value; });
    });
    contentIn.addEventListener("blur", function () {
      if (!isLinked) flushPhotoField(photo.id, "content");
    });
    contentWrap.appendChild(contentIn);

    var evLinkRow = el("div", "sc-photo-field-row sc-photo-ev-row");
    var evWrap = el("label", "sc-photo-field sc-photo-field-wide");
    var evLblRow = el("span", "sc-photo-ev-lbl");
    evLblRow.appendChild(document.createTextNode("연결 증빙"));
    if (isLinked) {
      var syncBadge = el("span", "sc-ai-badge sc-ai-badge-ok sc-photo-linked-badge", "증빙 연동");
      syncBadge.title = "증빙을 수정하면 자동으로 바뀝니다";
      syncBadge.style.marginLeft = "6px";
      evLblRow.appendChild(syncBadge);
    }
    evWrap.appendChild(evLblRow);

    var evSelRow = el("div", "sc-photo-ev-sel-row");
    evSelRow.style.display = "flex";
    evSelRow.style.gap = "6px";
    evSelRow.style.alignItems = "center";

    var evSel = el("select", "sc-select sc-photo-ev-sel");
    evSel.style.flex = "1";
    var noneOpt = el("option", "", "연결 없음");
    noneOpt.value = "";
    evSel.appendChild(noneOpt);
    currentEvidencePhotos.forEach(function (ev, eIdx) {
      var opt = el("option", "", formatEvidenceOptionLabel(ev, eIdx));
      opt.value = String(ev.id);
      evSel.appendChild(opt);
    });
    evSel.value = photo.ev_photo_id ? String(photo.ev_photo_id) : "";

    var evViewBtn = el("button", "btn-secondary sc-btn sc-btn-xs sc-photo-ev-view", "크게 보기");
    evViewBtn.type = "button";
    evViewBtn.disabled = !evSel.value;
    evViewBtn.addEventListener("click", function () {
      if (evSel.value) openEvidencePreviewModal(Number(evSel.value));
    });

    evSel.addEventListener("change", async function () {
      var mid = ctx && ctx.getMonthId ? ctx.getMonthId() : null;
      var nextEvId = evSel.value ? Number(evSel.value) : null;
      evViewBtn.disabled = !nextEvId;
      evSel.disabled = true;
      try {
        await ctx.scApi("PUT", "/api/photos/" + photo.id, { ev_photo_id: nextEvId });
        if (ctx.setSaveStatus) ctx.setSaveStatus("saved", "저장됨");
        await refreshCurrentMonth(mid);
      } catch (err) {
        evSel.disabled = false;
        evSel.value = photo.ev_photo_id ? String(photo.ev_photo_id) : "";
        evViewBtn.disabled = !evSel.value;
        if (ctx.setSaveStatus) ctx.setSaveStatus("error", "연결 실패: " + formatErr(err));
      }
    });
    evSelRow.appendChild(evSel);
    evSelRow.appendChild(evViewBtn);
    evWrap.appendChild(evSelRow);
    evLinkRow.appendChild(evWrap);

    var actions = el("div", "sc-photo-actions");
    var stampLabel = el("label", "sc-check-label");
    var stampChk = el("input");
    stampChk.type = "checkbox";
    stampChk.checked = Number(photo.stamp !== undefined ? photo.stamp : 1) !== 0;
    stampChk.addEventListener("change", function () {
      photo.stamp = stampChk.checked ? 1 : 0;
      scheduleFieldSave(photo.id, "stamp", function () { return stampChk.checked ? 1 : 0; });
      flushPhotoField(photo.id, "stamp");
    });
    stampLabel.title = "PDF 인쇄에서는 사진 우하단에 위치·일자를 표시합니다. 엑셀(.xlsx)에서의 스탬프는 플러그인 추가 시 동작합니다.";
    stampLabel.appendChild(stampChk);
    stampLabel.appendChild(el("span", "", "스탬프"));
    actions.appendChild(stampLabel);

    var btnGroup = el("div", "sc-photo-btn-group");
    var btnRotL = el("button", "btn-secondary sc-btn sc-btn-xs", "↺");
    btnRotL.type = "button";
    btnRotL.title = "반시계 90° 회전";
    btnRotL.addEventListener("click", function () { handleRotate(photo, -90); });

    var btnRotR = el("button", "btn-secondary sc-btn sc-btn-xs", "↻");
    btnRotR.type = "button";
    btnRotR.title = "시계 90° 회전";
    btnRotR.addEventListener("click", function () { handleRotate(photo, 90); });

    var btnUp = el("button", "btn-secondary sc-btn sc-btn-xs", "▲");
    btnUp.type = "button";
    btnUp.title = "위로 이동";
    btnUp.disabled = idx === 0;
    btnUp.addEventListener("click", function () { handleReorder(photo, -1); });

    var btnDown = el("button", "btn-secondary sc-btn sc-btn-xs", "▼");
    btnDown.type = "button";
    btnDown.title = "아래로 이동";
    btnDown.disabled = idx === total - 1;
    btnDown.addEventListener("click", function () { handleReorder(photo, 1); });

    var btnDel = el("button", "btn-danger sc-btn sc-btn-xs", "삭제");
    btnDel.type = "button";
    btnDel.addEventListener("click", function () { handleDelete(photo); });

    btnGroup.appendChild(btnRotL);
    btnGroup.appendChild(btnRotR);
    btnGroup.appendChild(btnUp);
    btnGroup.appendChild(btnDown);
    btnGroup.appendChild(btnDel);
    actions.appendChild(btnGroup);

    body.appendChild(row1);
    body.appendChild(contentWrap);
    body.appendChild(evLinkRow);
    body.appendChild(actions);

    card.appendChild(thumbBox);
    card.appendChild(body);
    return card;
  }

  function renderCards() {
    if (!listEl) return;
    if (ioObserver) ioObserver.disconnect();
    listEl.textContent = "";
    if (countEl) countEl.textContent = currentPhotos.length + "장";
    if (currentPhotos.length === 0) {
      listEl.appendChild(
        el("div", "sc-photo-empty", "등록된 현장사진이 없습니다. 위 버튼이나 드래그&드롭으로 사진을 추가하세요.")
      );
      return;
    }
    for (var i = 0; i < currentPhotos.length; i++) {
      listEl.appendChild(buildPhotoCard(currentPhotos[i], i, currentPhotos.length));
    }
  }

  function mount(containerEl, options) {
    container = containerEl;
    ctx = options;
    container.textContent = "";

    if (typeof global.IntersectionObserver === "function") {
      ioObserver = new global.IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            var img = entry.target;
            ioObserver.unobserve(img);
            if (img._photoMeta) {
              enqueueThumbLoad(img._photoMeta.id, img._photoMeta.rotation, img);
            }
          }
        });
      }, { rootMargin: "120px" });
    }

    var head = el("div", "sc-photo-head");
    var titleWrap = el("div", "sc-topbar-group");
    titleWrap.appendChild(el("h3", "sc-panel-title", "현장사진 (사진대지)"));
    countEl = el("span", "sc-photo-count", "0장");
    titleWrap.appendChild(countEl);

    var ctrlWrap = el("div", "sc-topbar-group");
    fileInput = el("input", "hidden");
    fileInput.type = "file";
    fileInput.accept = "image/*";
    fileInput.multiple = true;
    fileInput.id = "sc-photo-file-input";
    fileInput.addEventListener("change", function () {
      if (fileInput.files && fileInput.files.length > 0) {
        handleFiles(fileInput.files);
      }
    });

    uploadBtn = el("button", "btn-primary sc-btn", "+ 사진 추가");
    uploadBtn.type = "button";
    uploadBtn.id = "btn-sc-photo-upload";
    uploadBtn.addEventListener("click", function () {
      if (fileInput) fileInput.click();
    });
    ctrlWrap.appendChild(fileInput);
    ctrlWrap.appendChild(uploadBtn);

    head.appendChild(titleWrap);
    head.appendChild(ctrlWrap);

    statusEl = el("div", "sc-photo-status");
    statusEl.id = "sc-photo-status";

    var dropZone = el("div", "sc-photo-dropzone");
    dropZone.textContent = "여기에 현장사진 파일을 끌어다 놓거나 Ctrl+V 로 붙여넣으세요 (jpg, png, webp, bmp, gif / 최대 20MB)";
    dropZone.addEventListener("dragover", function (e) {
      e.preventDefault();
      dropZone.classList.add("dragover");
    });
    dropZone.addEventListener("dragleave", function () {
      dropZone.classList.remove("dragover");
    });
    dropZone.addEventListener("drop", function (e) {
      e.preventDefault();
      dropZone.classList.remove("dragover");
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        handleFiles(e.dataTransfer.files);
      }
    });

    listEl = el("div", "sc-photo-list");
    listEl.id = "sc-photo-list";

    container.appendChild(head);
    container.appendChild(statusEl);
    container.appendChild(dropZone);
    container.appendChild(listEl);

    if (!pasteBound && typeof document !== "undefined") {
      pasteBound = true;
      document.addEventListener("paste", function (e) {
        var view = document.getElementById("view-sc-cost");
        var viewVisible = Boolean(view && !view.classList.contains("hidden"));
        var ok = canHandleSitePaste({
          isActiveTab: isTabActive && viewVisible,
          activeElement: document.activeElement,
          hasMonth: Boolean(ctx && ctx.getMonthId && ctx.getMonthId())
        });
        if (!ok || !e.clipboardData || !e.clipboardData.items) return;
        var pastedFiles = [];
        for (var i = 0; i < e.clipboardData.items.length; i++) {
          var item = e.clipboardData.items[i];
          if (item.kind === "file" && item.type && item.type.indexOf("image/") === 0) {
            var f = item.getAsFile();
            if (f) {
              var ext = item.type.split("/")[1] === "jpeg" ? "jpg" : (item.type.split("/")[1] || "png");
              var named = new File([f], "pasted_" + Date.now() + "_" + i + "." + ext, { type: item.type });
              pastedFiles.push(named);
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

  function setTabActive(active) {
    isTabActive = Boolean(active);
  }

  function render(monthData) {
    if (!container) return;
    var nextMid = monthData && monthData.id ? monthData.id : null;
    if (nextMid !== lastRenderedMonthId) {
      cancelAll();
      lastRenderedMonthId = nextMid;
      if (statusEl) statusEl.textContent = "";
    }
    var photos = (monthData && Array.isArray(monthData.photos)) ? monthData.photos : [];
    currentPhotos = photos.filter(function (p) { return p && p.kind === "site"; });
    currentEvidencePhotos = photos.filter(function (p) { return p && p.kind === "evidence"; });
    renderCards();
  }

  var api = {
    mount: mount,
    render: render,
    flush: flush,
    cancelAll: cancelAll,
    setTabActive: setTabActive,
    formatEvidenceOptionLabel: formatEvidenceOptionLabel,
    validatePhotoFile: validatePhotoFile,
    normalizeRotation: normalizeRotation,
    normalizePhotoPayload: normalizePhotoPayload,
    makeThumbCacheKey: makeThumbCacheKey,
    computeReorderIds: computeReorderIds,
    canHandleSitePaste: canHandleSitePaste
  };

  global.scPhotos = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
