(function (global) {
  "use strict";

  var BUILTIN_TABS = [
    { id: "daily", label: "일일 서류" },
    { id: "periodic", label: "주기별 서류" }
  ];
  var BUILTIN_TAB_IDS = ["daily", "periodic"];
  var MAX_TABS = 8;
  var MAX_TAB_LABEL = 12;

  var ALLOWED_KINDS = ["app", "file", "folder", "url", "image"];
  var KIND_LABELS = {
    app: "앱",
    file: "파일",
    folder: "폴더",
    url: "URL",
    image: "이미지"
  };

  var APP_EXEC_EXTS = ["exe", "lnk", "bat", "cmd", "com"];

  function checkAppExtWarning(kind, target) {
    if (String(kind || "").trim() !== "app") return "";
    var t = String(target || "").trim();
    if (!t) return "";
    var base = t.split(/[\\/]/).pop() || "";
    var dot = base.lastIndexOf(".");
    if (dot === -1) return "";
    var ext = base.slice(dot + 1).trim().toLowerCase();
    if (!ext || APP_EXEC_EXTS.indexOf(ext) !== -1) return "";
    return "앱 종류는 실행 파일용입니다. 문서는 ‘파일’ 종류를 쓰세요";
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function generateExtLinkId() {
    return "el_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
  }

  function generateExtTabId() {
    return "tab_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6);
  }

  function migrateV1Tab(tab) {
    var t = String(tab || "").trim();
    if (
      t === "doc1" || t === "doc2" || t === "doc3" || t === "doc4" || t === "doc5" ||
      t === "archive" || t === "settings" || t === "guide"
    ) {
      return "daily";
    }
    if (t === "sc-cost") {
      return "periodic";
    }
    return t;
  }

  function sanitizeCustomTabs(tabs) {
    var seen = {};
    var out = [];
    (Array.isArray(tabs) ? tabs : []).forEach(function (t) {
      if (!t || typeof t !== "object") return;
      var id = String(t.id || "").trim();
      var label = String(t.label || "").trim();
      if (!id || !label || BUILTIN_TAB_IDS.indexOf(id) !== -1 || seen[id]) return;
      seen[id] = true;
      out.push({ id: id, label: label.slice(0, MAX_TAB_LABEL) });
    });
    return out;
  }

  function getAllTabOptions(customTabs) {
    var list = BUILTIN_TABS.slice();
    (Array.isArray(customTabs) ? customTabs : []).forEach(function (t) {
      if (t && t.id && t.label) {
        list.push({ id: t.id, label: t.label, custom: true });
      }
    });
    return list;
  }

  function validateExtTabDraft(draft, existingTabs, ignoreTabId) {
    var d = draft && typeof draft === "object" ? draft : {};
    var label = String(d.label || "").trim();
    if (!label || label.length > MAX_TAB_LABEL) {
      return { ok: false, error: "탭 이름은 1~" + MAX_TAB_LABEL + "자로 입력해 주세요." };
    }
    var list = Array.isArray(existingTabs) ? existingTabs : [];
    if (!ignoreTabId && list.length >= MAX_TABS) {
      return { ok: false, error: "사용자 탭은 최대 " + MAX_TABS + "개까지 만들 수 있습니다." };
    }
    var key = label.toLowerCase();
    if (key === "일일 서류" || key === "주기별 서류") {
      return { ok: false, error: "기본 탭 이름과 중복될 수 없습니다." };
    }
    for (var i = 0; i < list.length; i++) {
      if (ignoreTabId && list[i].id === ignoreTabId) continue;
      if (String(list[i].label || "").trim().toLowerCase() === key) {
        return { ok: false, error: "이미 존재하는 탭 이름입니다." };
      }
    }
    var id = String(d.id || "").trim() || generateExtTabId();
    if (BUILTIN_TAB_IDS.indexOf(id) !== -1) {
      return { ok: false, error: "사용할 수 없는 탭 ID입니다." };
    }
    return { ok: true, tab: { id: id, label: label } };
  }

  function validateExtLinkDraft(draft, customTabs) {
    var d = draft && typeof draft === "object" ? draft : {};
    var label = String(d.label || "").trim();
    if (!label || label.length > 40) {
      return { ok: false, error: "라벨은 1~40자로 입력해 주세요." };
    }
    var kind = String(d.kind || "").trim();
    if (ALLOWED_KINDS.indexOf(kind) === -1) {
      return { ok: false, error: "올바른 종류를 선택해 주세요." };
    }
    var rawTab = migrateV1Tab(d.tab);
    var validTabs = BUILTIN_TAB_IDS.slice();
    (Array.isArray(customTabs) ? customTabs : []).forEach(function (t) {
      if (t && t.id) validTabs.push(t.id);
    });
    if (validTabs.indexOf(rawTab) === -1) {
      return { ok: false, error: "표시할 탭을 선택해 주세요." };
    }
    var target = String(d.target || "").trim();
    if (!target || target.length > 1000) {
      return { ok: false, error: "대상 경로 또는 URL을 1~1000자로 입력해 주세요." };
    }
    if (kind === "url") {
      var lower = target.toLowerCase();
      if (lower.indexOf("http://") !== 0 && lower.indexOf("https://") !== 0) {
        return { ok: false, error: "URL은 http:// 또는 https:// 로 시작해야 합니다." };
      }
    }
    var args = kind === "app" ? String(d.args || "").trim() : "";
    if (args.length > 1000) {
      return { ok: false, error: "실행 인수는 최대 1000자까지 가능합니다." };
    }
    return {
      ok: true,
      item: {
        id: String(d.id || "").trim() || generateExtLinkId(),
        label: label,
        kind: kind,
        target: target,
        args: args,
        tab: rawTab
      }
    };
  }

  function groupExtLinksByTab(items, customTabs) {
    var map = {};
    BUILTIN_TAB_IDS.forEach(function (t) { map[t] = []; });
    (Array.isArray(customTabs) ? customTabs : []).forEach(function (t) {
      if (t && t.id) map[t.id] = [];
    });
    (Array.isArray(items) ? items : []).forEach(function (it) {
      if (!it) return;
      var t = migrateV1Tab(it.tab);
      if (map[t]) {
        map[t].push(it);
      }
    });
    return map;
  }

  function removeTabAndItems(tabs, items, tabId) {
    var nextTabs = (Array.isArray(tabs) ? tabs : []).filter(function (t) { return t && t.id !== tabId; });
    var prevItems = Array.isArray(items) ? items : [];
    var nextItems = prevItems.filter(function (it) { return it && it.tab !== tabId; });
    return {
      tabs: nextTabs,
      items: nextItems,
      removedCount: prevItems.length - nextItems.length
    };
  }

  var state = {
    invoke: null,
    showToast: null,
    onModeSelect: null,
    onTabsChanged: null,
    tabs: [],
    items: [],
    activeMode: "daily",
    loaded: false,
    editingId: null,
    initialized: false
  };

  function tabLabelOf(tabValue) {
    var all = getAllTabOptions(state.tabs);
    for (var i = 0; i < all.length; i++) {
      if (all[i].id === tabValue) return all[i].label;
    }
    return tabValue || "";
  }

  function hasTab(tabId) {
    if (BUILTIN_TAB_IDS.indexOf(tabId) !== -1) return true;
    for (var i = 0; i < state.tabs.length; i++) {
      if (state.tabs[i].id === tabId) return true;
    }
    return false;
  }

  function setInlineError(elId, msg) {
    if (typeof document === "undefined") return;
    var node = document.getElementById(elId);
    if (!node) return;
    var text = String(msg || "").trim();
    node.textContent = text;
    node.classList.toggle("hidden", !text);
  }

  function notify(msg, isError) {
    if (typeof state.showToast === "function") {
      state.showToast(msg, Boolean(isError));
    }
  }

  async function launchOrPreview(item) {
    if (!item) return;
    if (!state.invoke) {
      notify("앱에서만 사용 가능합니다.", true);
      return;
    }
    try {
      if (item.kind === "image") {
        var photo = await state.invoke("ext_links_read_image", { id: item.id });
        var ext = (photo && photo.ext) ? String(photo.ext).toLowerCase() : "png";
        var mime = ext === "jpg" ? "jpeg" : ext;
        var dataUrl = "data:image/" + mime + ";base64," + ((photo && photo.base64) || "");
        openImageLightbox(item.label, dataUrl);
      } else {
        await state.invoke("ext_links_launch", { id: item.id });
      }
    } catch (err) {
      notify(String(err), true);
    }
  }

  function renderModeSwitch() {
    if (typeof document === "undefined") return;
    var sw = document.getElementById("app-mode-switch");
    if (!sw) return;

    sw.querySelectorAll('.app-mode-btn[data-ext-mode="1"]').forEach(function (n) { n.remove(); });
    state.tabs.forEach(function (t) {
      var label = t && String(t.label || "").trim();
      if (!t || !t.id || !label || BUILTIN_TAB_IDS.indexOf(t.id) !== -1) return;
      var btn = el("button", "app-mode-btn" + (state.activeMode === t.id ? " active" : ""), label);
      btn.type = "button";
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", state.activeMode === t.id ? "true" : "false");
      btn.setAttribute("data-mode", t.id);
      btn.setAttribute("data-ext-mode", "1");
      btn.addEventListener("click", function () {
        if (typeof state.onModeSelect === "function") {
          state.onModeSelect(t.id);
        }
      });
      sw.appendChild(btn);
    });
  }

  function renderSidebarLinks() {
    if (typeof document === "undefined") return;
    var groupEl = document.getElementById("extlinks-nav-group");
    if (!groupEl) return;

    groupEl.textContent = "";
    var grouped = groupExtLinksByTab(state.items, state.tabs);
    var list = grouped[state.activeMode] || [];
    if (list.length === 0) {
      groupEl.classList.add("hidden");
      return;
    }

    groupEl.classList.remove("hidden");
    groupEl.appendChild(el("div", "nav-group-label", "바로가기"));
    list.forEach(function (item) {
      var btn = el("button", "nav-ext-item");
      btn.type = "button";
      btn.setAttribute("data-ext-id", item.id);
      btn.title = (KIND_LABELS[item.kind] || item.kind) + ": " + item.target;
      btn.appendChild(el("span", "nav-ext-kind", "[" + (KIND_LABELS[item.kind] || item.kind) + "]"));
      btn.appendChild(document.createTextNode(" " + item.label));
      btn.addEventListener("click", function () {
        launchOrPreview(item);
      });
      groupEl.appendChild(btn);
    });
  }

  function renderLauncherView(tabId) {
    if (typeof document === "undefined") return;
    var view = document.getElementById("view-ext-launcher");
    if (!view) return;

    view.textContent = "";
    var targetTab = tabId || state.activeMode;
    var tabObj = null;
    for (var i = 0; i < state.tabs.length; i++) {
      if (state.tabs[i].id === targetTab) { tabObj = state.tabs[i]; break; }
    }
    var card = el("div", "card extlinks-launcher-card");
    var head = el("div", "extlinks-launcher-head");
    head.appendChild(el("h2", "extlinks-launcher-title", tabObj ? tabObj.label : "외부앱 바로가기"));
    if (state.invoke) {
      var addBtn = el("button", "btn-primary sc-btn", "+ 바로가기 추가");
      addBtn.type = "button";
      addBtn.addEventListener("click", function () { openEditModal(null, targetTab); });
      head.appendChild(addBtn);
    }
    card.appendChild(head);

    var grouped = groupExtLinksByTab(state.items, state.tabs);
    var list = grouped[targetTab] || [];
    if (list.length === 0) {
      card.appendChild(el("p", "muted extlinks-launcher-empty", "등록된 바로가기가 없습니다. 우측 버튼 또는 ‘외부앱’에서 추가하세요."));
    } else {
      var grid = el("div", "extlinks-launcher-grid");
      list.forEach(function (item) {
        var tile = el("button", "extlinks-launcher-item");
        tile.type = "button";
        tile.title = item.target;
        tile.appendChild(el("span", "extlinks-badge", KIND_LABELS[item.kind] || item.kind));
        tile.appendChild(el("span", "extlinks-launcher-label", item.label));
        tile.appendChild(el("span", "extlinks-launcher-target muted", item.target));
        tile.addEventListener("click", function () { launchOrPreview(item); });
        grid.appendChild(tile);
      });
      card.appendChild(grid);
    }
    view.appendChild(card);
  }

  function setActiveMode(mode) {
    state.activeMode = mode || "daily";
    renderSidebarLinks();
  }

  function ensureImageLightbox() {
    var existing = document.getElementById("extlinks-image-modal");
    if (existing) return existing;

    var backdrop = el("div", "sc-modal-backdrop hidden");
    backdrop.id = "extlinks-image-modal";
    var box = el("div", "sc-modal-box extlinks-lightbox-box");
    var head = el("div", "extlinks-modal-head");
    var titleEl = el("h3", "extlinks-modal-title", "이미지 보기");
    titleEl.id = "extlinks-image-title";
    var closeBtn = el("button", "btn-secondary sc-btn", "닫기");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", closeImageLightbox);
    head.appendChild(titleEl);
    head.appendChild(closeBtn);

    var body = el("div", "extlinks-lightbox-body");
    var img = document.createElement("img");
    img.id = "extlinks-image-preview";
    img.className = "extlinks-lightbox-img";
    img.alt = "외부 바로가기 이미지";
    body.appendChild(img);

    box.appendChild(head);
    box.appendChild(body);
    backdrop.appendChild(box);
    backdrop.addEventListener("click", function (e) {
      if (e.target === backdrop) closeImageLightbox();
    });
    document.body.appendChild(backdrop);
    return backdrop;
  }

  function openImageLightbox(title, dataUrl) {
    var modal = ensureImageLightbox();
    var titleEl = document.getElementById("extlinks-image-title");
    var img = document.getElementById("extlinks-image-preview");
    if (titleEl) titleEl.textContent = title || "이미지";
    if (img) img.src = dataUrl || "";
    modal.classList.remove("hidden");
  }

  function closeImageLightbox() {
    var modal = document.getElementById("extlinks-image-modal");
    if (modal) modal.classList.add("hidden");
    var img = document.getElementById("extlinks-image-preview");
    if (img) img.removeAttribute("src");
  }

  async function saveAll(nextTabs, nextItems) {
    var saved = await state.invoke("ext_links_save", { tabs: nextTabs, items: nextItems });
    state.tabs = sanitizeCustomTabs((saved && Array.isArray(saved.tabs)) ? saved.tabs : nextTabs);
    state.items = (saved && Array.isArray(saved.items)) ? saved.items : nextItems;
    renderModeSwitch();
    renderSidebarLinks();
    renderModalTabs();
    renderModalList();
    if (typeof state.onTabsChanged === "function") {
      state.onTabsChanged(state.tabs);
    }
  }

  function renderModalTabs() {
    var wrap = document.getElementById("extlinks-tabs-list");
    if (!wrap) return;
    wrap.textContent = "";
    if (!state.tabs || state.tabs.length === 0) {
      wrap.appendChild(el("span", "muted extlinks-tabs-empty", "추가된 사용자 탭 없음 (기본: 일일 서류 · 주기별 서류)"));
      return;
    }
    state.tabs.forEach(function (t) {
      var chip = el("div", "extlinks-tab-chip");
      chip.appendChild(el("span", "extlinks-tab-chip-label", t.label));

      var renBtn = el("button", "btn-secondary sc-btn sc-btn-xs", "이름변경");
      renBtn.type = "button";
      renBtn.addEventListener("click", async function () {
        if (typeof global.prompt !== "function") return;
        var nextLabel = global.prompt("새 탭 이름 (1~" + MAX_TAB_LABEL + "자):", t.label);
        if (nextLabel === null) return;
        var chk = validateExtTabDraft({ id: t.id, label: nextLabel }, state.tabs, t.id);
        if (!chk.ok) {
          setInlineError("extlinks-manage-error", chk.error);
          notify(chk.error, true);
          return;
        }
        var nextTabs = state.tabs.map(function (x) { return x.id === t.id ? chk.tab : x; });
        try {
          setInlineError("extlinks-manage-error", "");
          await saveAll(nextTabs, state.items);
          notify("탭 이름을 변경했습니다.", false);
        } catch (err) {
          setInlineError("extlinks-manage-error", "탭 변경 실패: " + String(err));
          notify("탭 변경 실패: " + String(err), true);
        }
      });

      var delBtn = el("button", "btn-danger sc-btn sc-btn-xs", "삭제");
      delBtn.type = "button";
      delBtn.addEventListener("click", async function () {
        var count = state.items.filter(function (it) { return it && it.tab === t.id; }).length;
        var msg = count > 0
          ? "탭 '" + t.label + "'과(와) 이 탭의 바로가기 " + count + "개를 모두 삭제하시겠습니까?"
          : "탭 '" + t.label + "'을(를) 삭제하시겠습니까?";
        if (typeof global.confirm === "function" && !global.confirm(msg)) return;
        var res = removeTabAndItems(state.tabs, state.items, t.id);
        try {
          setInlineError("extlinks-manage-error", "");
          await saveAll(res.tabs, res.items);
          notify("탭을 삭제했습니다.", false);
        } catch (err) {
          setInlineError("extlinks-manage-error", "탭 삭제 실패: " + String(err));
          notify("탭 삭제 실패: " + String(err), true);
        }
      });

      chip.appendChild(renBtn);
      chip.appendChild(delBtn);
      wrap.appendChild(chip);
    });
  }

  function ensureManageModal() {
    var existing = document.getElementById("extlinks-modal");
    if (existing) return existing;

    var backdrop = el("div", "sc-modal-backdrop hidden");
    backdrop.id = "extlinks-modal";
    var box = el("div", "sc-modal-box extlinks-modal-box");

    var head = el("div", "extlinks-modal-head");
    head.appendChild(el("h3", "extlinks-modal-title", "외부앱 바로가기 관리"));
    var headBtns = el("div", "extlinks-head-btns");
    var addBtn = el("button", "btn-primary sc-btn", "+ 새 바로가기");
    addBtn.type = "button";
    addBtn.id = "extlinks-btn-add";
    addBtn.addEventListener("click", function () { openEditModal(null); });
    var closeBtn = el("button", "btn-secondary sc-btn", "닫기");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", closeManageModal);
    headBtns.appendChild(addBtn);
    headBtns.appendChild(closeBtn);
    head.appendChild(headBtns);
    box.appendChild(head);

    var tabsSec = el("div", "extlinks-tabs-sec");
    var tabsHead = el("div", "extlinks-tabs-head");
    tabsHead.appendChild(el("strong", "", "상위 탭 관리"));
    var tabAddRow = el("div", "extlinks-tab-add-row");
    var inpTabName = el("input", "sc-input");
    inpTabName.type = "text";
    inpTabName.id = "extlinks-inp-newtab";
    inpTabName.maxLength = MAX_TAB_LABEL;
    inpTabName.placeholder = "새 탭 이름 (예: 업무도구)";
    var btnAddTab = el("button", "btn-secondary sc-btn sc-btn-xs", "+ 새 탭");
    btnAddTab.type = "button";
    btnAddTab.id = "extlinks-btn-addtab";
    btnAddTab.addEventListener("click", async function () {
      var chk = validateExtTabDraft({ label: inpTabName.value }, state.tabs, null);
      if (!chk.ok) {
        setInlineError("extlinks-manage-error", chk.error);
        notify(chk.error, true);
        return;
      }
      var nextTabs = state.tabs.concat([chk.tab]);
      try {
        setInlineError("extlinks-manage-error", "");
        await saveAll(nextTabs, state.items);
        inpTabName.value = "";
        notify("새 상위 탭을 추가했습니다.", false);
      } catch (err) {
        setInlineError("extlinks-manage-error", "탭 추가 실패: " + String(err));
        notify("탭 추가 실패: " + String(err), true);
      }
    });
    inpTabName.addEventListener("input", function () {
      setInlineError("extlinks-manage-error", "");
    });
    tabAddRow.appendChild(inpTabName);
    tabAddRow.appendChild(btnAddTab);
    tabsHead.appendChild(tabAddRow);
    tabsSec.appendChild(tabsHead);
    var tabsList = el("div", "extlinks-tabs-list");
    tabsList.id = "extlinks-tabs-list";
    tabsSec.appendChild(tabsList);
    box.appendChild(tabsSec);

    var manageErr = el("div", "extlinks-inline-error hidden");
    manageErr.id = "extlinks-manage-error";
    box.appendChild(manageErr);

    var listWrap = el("div", "extlinks-list");
    listWrap.id = "extlinks-list";
    box.appendChild(listWrap);

    backdrop.appendChild(box);
    backdrop.addEventListener("click", function (e) {
      if (e.target === backdrop) closeManageModal();
    });
    document.body.appendChild(backdrop);
    return backdrop;
  }

  function populateTabSelect(selTab, selectedValue) {
    if (!selTab) return;
    selTab.textContent = "";
    var opts = getAllTabOptions(state.tabs);
    opts.forEach(function (t) {
      var opt = el("option", "", t.label);
      opt.value = t.id;
      selTab.appendChild(opt);
    });
    if (selectedValue && hasTab(selectedValue)) {
      selTab.value = selectedValue;
    } else {
      selTab.value = "daily";
    }
  }

  function ensureEditModal() {
    var existing = document.getElementById("extlinks-edit-modal");
    if (existing) return existing;

    var backdrop = el("div", "sc-modal-backdrop extlinks-edit-backdrop hidden");
    backdrop.id = "extlinks-edit-modal";
    var box = el("div", "sc-modal-box extlinks-edit-box");

    var head = el("div", "extlinks-modal-head");
    var titleEl = el("h3", "extlinks-modal-title", "새 바로가기 추가");
    titleEl.id = "extlinks-form-title";
    var closeBtn = el("button", "btn-secondary sc-btn", "닫기");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", closeEditModal);
    head.appendChild(titleEl);
    head.appendChild(closeBtn);
    box.appendChild(head);

    var form = el("form", "extlinks-form");
    form.id = "extlinks-form";

    var rowLabel = el("div", "extlinks-form-row");
    rowLabel.appendChild(el("label", "", "라벨 (1~40자)"));
    var inpLabel = el("input", "sc-input");
    inpLabel.type = "text";
    inpLabel.id = "extlinks-inp-label";
    inpLabel.maxLength = 40;
    inpLabel.placeholder = "예: 안전보건공단, 공종표 폴더";
    rowLabel.appendChild(inpLabel);
    form.appendChild(rowLabel);

    var rowKindTab = el("div", "extlinks-form-grid2");
    var colKind = el("div", "extlinks-form-row");
    colKind.appendChild(el("label", "", "종류"));
    var selKind = el("select", "sc-select");
    selKind.id = "extlinks-inp-kind";
    ALLOWED_KINDS.forEach(function (k) {
      var opt = el("option", "", KIND_LABELS[k]);
      opt.value = k;
      selKind.appendChild(opt);
    });
    colKind.appendChild(selKind);

    var colTab = el("div", "extlinks-form-row");
    colTab.appendChild(el("label", "", "표시할 탭"));
    var selTab = el("select", "sc-select");
    selTab.id = "extlinks-inp-tab";
    populateTabSelect(selTab, "daily");
    colTab.appendChild(selTab);
    rowKindTab.appendChild(colKind);
    rowKindTab.appendChild(colTab);
    form.appendChild(rowKindTab);

    var rowTarget = el("div", "extlinks-form-row");
    rowTarget.appendChild(el("label", "", "대상 경로 / URL"));
    var targetWrap = el("div", "extlinks-target-wrap");
    var inpTarget = el("input", "sc-input");
    inpTarget.type = "text";
    inpTarget.id = "extlinks-inp-target";
    inpTarget.placeholder = "예: C:\\Program Files\\... 또는 https://...";
    var btnPick = el("button", "btn-secondary sc-btn", "찾아보기");
    btnPick.type = "button";
    btnPick.id = "extlinks-btn-pick";
    btnPick.addEventListener("click", async function () {
      if (!state.invoke) {
        notify("앱에서만 사용 가능합니다.", true);
        return;
      }
      try {
        var picked = await state.invoke("ext_links_pick", { kind: selKind.value });
        if (picked) inpTarget.value = picked;
      } catch (err) {
        notify(String(err), true);
      }
    });
    targetWrap.appendChild(inpTarget);
    targetWrap.appendChild(btnPick);
    rowTarget.appendChild(targetWrap);
    form.appendChild(rowTarget);

    var rowArgs = el("div", "extlinks-form-row");
    rowArgs.id = "extlinks-row-args";
    rowArgs.appendChild(el("label", "", "실행 인수 (앱 선택 시, 선택사항)"));
    var inpArgs = el("input", "sc-input");
    inpArgs.type = "text";
    inpArgs.id = "extlinks-inp-args";
    inpArgs.placeholder = "예: --profile default";
    rowArgs.appendChild(inpArgs);
    form.appendChild(rowArgs);

    function syncKindFields() {
      var k = selKind.value;
      btnPick.classList.toggle("hidden", k === "url");
      rowArgs.classList.toggle("hidden", k !== "app");
      syncAppWarn();
    }
    function syncAppWarn() {
      var warn = checkAppExtWarning(selKind.value, inpTarget.value);
      setInlineError("extlinks-edit-warn", warn);
    }
    function clearEditErr() {
      setInlineError("extlinks-edit-error", "");
    }
    selKind.addEventListener("change", function () {
      clearEditErr();
      syncKindFields();
    });
    inpLabel.addEventListener("input", clearEditErr);
    selTab.addEventListener("change", clearEditErr);
    inpTarget.addEventListener("input", function () {
      clearEditErr();
      syncAppWarn();
    });
    inpArgs.addEventListener("input", clearEditErr);

    var editWarn = el("div", "extlinks-inline-warn hidden");
    editWarn.id = "extlinks-edit-warn";
    form.appendChild(editWarn);

    var editErr = el("div", "extlinks-inline-error hidden");
    editErr.id = "extlinks-edit-error";
    form.appendChild(editErr);

    var formActions = el("div", "extlinks-form-actions");
    var btnSave = el("button", "btn-primary sc-btn", "저장");
    btnSave.type = "submit";
    var btnCancel = el("button", "btn-secondary sc-btn", "취소");
    btnCancel.type = "button";
    btnCancel.addEventListener("click", closeEditModal);
    formActions.appendChild(btnSave);
    formActions.appendChild(btnCancel);
    form.appendChild(formActions);

    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      clearEditErr();
      if (!state.invoke) {
        setInlineError("extlinks-edit-error", "앱에서만 사용 가능합니다.");
        notify("앱에서만 사용 가능합니다.", true);
        return;
      }
      var check = validateExtLinkDraft({
        id: state.editingId || undefined,
        label: inpLabel.value,
        kind: selKind.value,
        tab: selTab.value,
        target: inpTarget.value,
        args: inpArgs.value
      }, state.tabs);
      if (!check.ok) {
        setInlineError("extlinks-edit-error", check.error);
        notify(check.error, true);
        return;
      }
      var nextItems = state.items.slice();
      if (state.editingId) {
        var idx = -1;
        for (var i = 0; i < nextItems.length; i++) {
          if (nextItems[i].id === state.editingId) { idx = i; break; }
        }
        if (idx >= 0) nextItems[idx] = check.item;
        else nextItems.push(check.item);
      } else {
        nextItems.push(check.item);
      }
      try {
        await saveAll(state.tabs, nextItems);
        closeEditModal();
        notify("바로가기를 저장했습니다.", false);
      } catch (err) {
        var errMsg = "저장 실패: " + String(err);
        setInlineError("extlinks-edit-error", errMsg);
        notify(errMsg, true);
      }
    });

    box.appendChild(form);
    backdrop.appendChild(box);
    backdrop.addEventListener("click", function (e) {
      if (e.target === backdrop) closeEditModal();
    });
    document.body.appendChild(backdrop);
    syncKindFields();
    return backdrop;
  }

  function openEditModal(item, defaultTab) {
    var modal = ensureEditModal();
    setInlineError("extlinks-edit-error", "");
    var selTab = document.getElementById("extlinks-inp-tab");
    if (item) {
      populateTabSelect(selTab, item.tab);
      fillFormForEdit(item);
    } else {
      resetForm(defaultTab || state.activeMode || "daily");
    }
    var selKind = document.getElementById("extlinks-inp-kind");
    var inpTarget = document.getElementById("extlinks-inp-target");
    setInlineError("extlinks-edit-warn", checkAppExtWarning(selKind && selKind.value, inpTarget && inpTarget.value));
    modal.classList.remove("hidden");
  }

  function closeEditModal() {
    var modal = document.getElementById("extlinks-edit-modal");
    if (modal) modal.classList.add("hidden");
    resetForm("daily");
  }

  function resetForm(defaultTab) {
    state.editingId = null;
    var title = document.getElementById("extlinks-form-title");
    if (title) title.textContent = "새 바로가기 추가";
    var l = document.getElementById("extlinks-inp-label");
    var k = document.getElementById("extlinks-inp-kind");
    var t = document.getElementById("extlinks-inp-tab");
    var g = document.getElementById("extlinks-inp-target");
    var a = document.getElementById("extlinks-inp-args");
    if (l) l.value = "";
    if (k) {
      k.value = "app";
      k.dispatchEvent(new Event("change"));
    }
    populateTabSelect(t, defaultTab && hasTab(defaultTab) ? defaultTab : "daily");
    if (g) g.value = "";
    if (a) a.value = "";
  }

  function fillFormForEdit(item) {
    state.editingId = item.id;
    var title = document.getElementById("extlinks-form-title");
    if (title) title.textContent = "바로가기 수정";
    var l = document.getElementById("extlinks-inp-label");
    var k = document.getElementById("extlinks-inp-kind");
    var t = document.getElementById("extlinks-inp-tab");
    var g = document.getElementById("extlinks-inp-target");
    var a = document.getElementById("extlinks-inp-args");
    if (l) l.value = item.label || "";
    if (k) {
      k.value = item.kind || "app";
      k.dispatchEvent(new Event("change"));
    }
    populateTabSelect(t, item.tab);
    if (g) g.value = item.target || "";
    if (a) a.value = item.args || "";
  }

  function renderModalList() {
    var listEl = document.getElementById("extlinks-list");
    if (!listEl) return;
    listEl.textContent = "";
    if (!state.items || state.items.length === 0) {
      listEl.appendChild(el("div", "extlinks-empty muted", "‘+ 새 바로가기’ 로 추가해 주세요."));
      return;
    }
    state.items.forEach(function (item) {
      var row = el("div", "extlinks-item-row");
      var info = el("div", "extlinks-item-info");
      var top = el("div", "extlinks-item-top");
      top.appendChild(el("strong", "", item.label));
      top.appendChild(el("span", "extlinks-badge", KIND_LABELS[item.kind] || item.kind));
      top.appendChild(el("span", "extlinks-badge extlinks-badge-tab", tabLabelOf(item.tab)));
      info.appendChild(top);
      info.appendChild(el("div", "extlinks-item-target muted", item.target));

      var btns = el("div", "extlinks-item-btns");
      var runBtn = el("button", "btn-secondary sc-btn sc-btn-xs", "실행");
      runBtn.type = "button";
      runBtn.addEventListener("click", function () { launchOrPreview(item); });

      var editBtn = el("button", "btn-secondary sc-btn sc-btn-xs", "수정");
      editBtn.type = "button";
      editBtn.addEventListener("click", function () { openEditModal(item); });

      var delBtn = el("button", "btn-danger sc-btn sc-btn-xs", "삭제");
      delBtn.type = "button";
      delBtn.addEventListener("click", async function () {
        if (typeof global.confirm === "function" && !global.confirm("바로가기 '" + item.label + "'을(를) 삭제하시겠습니까?")) return;
        var next = state.items.filter(function (x) { return x.id !== item.id; });
        try {
          setInlineError("extlinks-manage-error", "");
          await saveAll(state.tabs, next);
          notify("바로가기를 삭제했습니다.", false);
        } catch (err) {
          setInlineError("extlinks-manage-error", "삭제 실패: " + String(err));
          notify("삭제 실패: " + String(err), true);
        }
      });

      btns.appendChild(runBtn);
      btns.appendChild(editBtn);
      btns.appendChild(delBtn);
      row.appendChild(info);
      row.appendChild(btns);
      listEl.appendChild(row);
    });
  }

  async function openManageModal() {
    if (!state.invoke) {
      notify("앱에서만 사용 가능합니다.", true);
      return;
    }
    var modal = ensureManageModal();
    setInlineError("extlinks-manage-error", "");
    await reload();
    renderModalTabs();
    renderModalList();
    modal.classList.remove("hidden");
  }

  function closeManageModal() {
    var modal = document.getElementById("extlinks-modal");
    if (modal) modal.classList.add("hidden");
  }

  async function reload() {
    if (!state.invoke) return { tabs: [], items: [] };
    try {
      var res = await state.invoke("ext_links_load");
      state.tabs = sanitizeCustomTabs(res && res.tabs);
      state.items = (res && Array.isArray(res.items)) ? res.items : [];
    } catch (_) {
      state.tabs = [];
      state.items = [];
    }
    state.loaded = true;
    renderModeSwitch();
    renderSidebarLinks();
    if (typeof state.onTabsChanged === "function") {
      state.onTabsChanged(state.tabs);
    }
    return { tabs: state.tabs, items: state.items };
  }

  function init(opts) {
    var o = opts || {};
    state.invoke = o.invoke || null;
    state.showToast = o.showToast || null;
    state.onModeSelect = o.onModeSelect || null;
    state.onTabsChanged = o.onTabsChanged || null;
    if (typeof document === "undefined") return;

    var openBtn = document.getElementById("btn-sidebar-extlinks");
    if (openBtn) {
      if (!state.invoke) {
        openBtn.classList.add("hidden");
      } else {
        openBtn.classList.remove("hidden");
      }
      if (!openBtn.dataset.bound) {
        openBtn.dataset.bound = "1";
        openBtn.addEventListener("click", openManageModal);
      }
    }

    if (!state.initialized) {
      state.initialized = true;
      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape") {
          var imgModal = document.getElementById("extlinks-image-modal");
          if (imgModal && !imgModal.classList.contains("hidden")) {
            closeImageLightbox();
            return;
          }
          var editModal = document.getElementById("extlinks-edit-modal");
          if (editModal && !editModal.classList.contains("hidden")) {
            closeEditModal();
            return;
          }
          closeManageModal();
        }
      });
    }
    reload();
  }

  var api = {
    BUILTIN_TABS: BUILTIN_TABS,
    MAX_TABS: MAX_TABS,
    ALLOWED_KINDS: ALLOWED_KINDS,
    migrateV1Tab: migrateV1Tab,
    sanitizeCustomTabs: sanitizeCustomTabs,
    getAllTabOptions: getAllTabOptions,
    validateExtTabDraft: validateExtTabDraft,
    validateExtLinkDraft: validateExtLinkDraft,
    checkAppExtWarning: checkAppExtWarning,
    groupExtLinksByTab: groupExtLinksByTab,
    removeTabAndItems: removeTabAndItems,
    generateExtLinkId: generateExtLinkId,
    generateExtTabId: generateExtTabId,
    hasTab: hasTab,
    isLoaded: function () { return state.loaded; },
    setActiveMode: setActiveMode,
    renderLauncherView: renderLauncherView,
    init: init,
    reload: reload,
    openManageModal: openManageModal,
    closeManageModal: closeManageModal
  };

  global.DayrepExtLinks = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
