(function (global) {
  "use strict";

  var EULJI_LABELS = [
    [1, "1. 안전관리자등 인건비 및 각종업무수당 등"],
    [2, "2. 안전시설비 등"],
    [3, "3. 개인보호구 및 안전장구 구입비 등"],
    [4, "4. 안전진단비 등"],
    [5, "5. 안전보건 교육비 및 행사비 등"],
    [6, "6. 근로자 건강진단비 등"],
    [7, "7. 건설재해예방기술지도비"],
    [8, "8. 본사 사용비"],
    [9, "9. 위험성 평가 등에 따른 소요비용"]
  ];

  function calcItemAmount(qty, unitPrice) {
    var q = parseFloat(qty);
    var p = parseInt(unitPrice, 10);
    if (!Number.isFinite(q)) q = 0;
    if (!Number.isFinite(p)) p = 0;
    return Math.round(q * p);
  }

  function normalizeItemPayload(raw) {
    raw = raw || {};
    var q = parseFloat(raw.qty);
    if (!Number.isFinite(q)) q = 1.0;
    var p = parseInt(raw.unit_price, 10);
    if (!Number.isFinite(p)) p = 0;
    var a = parseInt(raw.amount, 10);
    if (!Number.isFinite(a)) a = 0;
    return {
      used_date: raw.used_date !== undefined && raw.used_date !== null ? String(raw.used_date) : "",
      description: raw.description !== undefined && raw.description !== null ? String(raw.description) : "",
      qty: q,
      unit_price: p,
      amount: a
    };
  }

  function buildNewItemDefaults(category, monthData) {
    var defaultDate = "";
    if (monthData) {
      if (monthData.written_date) {
        defaultDate = String(monthData.written_date);
      } else if (monthData.ym) {
        defaultDate = String(monthData.ym) + "-01";
      }
    }
    return {
      category: Number(category),
      used_date: defaultDate,
      description: "새 사용내역",
      qty: 1.0,
      unit_price: 0,
      amount: 0
    };
  }

  function groupItemsByCategory(items) {
    var byCat = {};
    var subtotals = {};
    for (var c = 1; c <= 9; c++) {
      byCat[c] = [];
      subtotals[c] = 0;
    }
    var totalAmount = 0;
    (items || []).forEach(function (it) {
      var cat = Number(it.category);
      if (byCat[cat]) {
        byCat[cat].push(it);
        var amt = parseInt(it.amount || 0, 10);
        if (!Number.isFinite(amt)) amt = 0;
        subtotals[cat] += amt;
        totalAmount += amt;
      }
    });
    return { byCat: byCat, subtotals: subtotals, totalAmount: totalAmount };
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  var ctx = null;
  var container = null;
  var lastRenderedMonthId = null;
  var openCats = new Set();
  var itemDebouncers = new Map();
  var isReloading = false;
  var reloadToken = 0;

  function makeDebouncer(fn, delayMs) {
    var timer = null;
    var lastArgs = null;
    var pending = false;
    function run() {
      if (!pending) return Promise.resolve();
      var args = lastArgs;
      pending = false;
      lastArgs = null;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      return Promise.resolve(fn.apply(null, args));
    }
    return {
      schedule: function () {
        lastArgs = Array.prototype.slice.call(arguments);
        pending = true;
        if (timer) clearTimeout(timer);
        timer = setTimeout(run, delayMs);
      },
      flush: function () {
        return run();
      },
      cancel: function () {
        pending = false;
        lastArgs = null;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      }
    };
  }

  function flush() {
    var promises = [];
    itemDebouncers.forEach(function (deb) {
      promises.push(deb.flush());
    });
    return Promise.all(promises);
  }

  function cancelAll() {
    itemDebouncers.forEach(function (deb) {
      deb.cancel();
    });
    itemDebouncers.clear();
  }

  function readCardPayload(card) {
    return normalizeItemPayload({
      used_date: card.querySelector(".sc-item-date").value,
      description: card.querySelector(".sc-item-desc").value,
      qty: card.querySelector(".sc-item-qty").value,
      unit_price: card.querySelector(".sc-item-price").value,
      amount: card.querySelector(".sc-item-amount").value
    });
  }

  function updateBadgesFromDom() {
    if (!container) return;
    var grandTotal = 0;
    for (var c = 1; c <= 9; c++) {
      var listEl = container.querySelector('#sc-item-list-' + c);
      var badgeEl = container.querySelector('#sc-cat-badge-' + c);
      var sub = 0;
      if (listEl) {
        listEl.querySelectorAll(".sc-item-amount").forEach(function (inp) {
          var v = parseInt(inp.value, 10);
          if (Number.isFinite(v)) sub += v;
        });
      }
      grandTotal += sub;
      if (badgeEl) badgeEl.textContent = "₩" + sub.toLocaleString("ko-KR");
    }
    var totalEl = document.getElementById("sc-items-total");
    if (totalEl) totalEl.textContent = "₩" + grandTotal.toLocaleString("ko-KR");
  }

  async function reloadMonth(opts) {
    if (!ctx) return;
    var monthId = ctx.getMonthId();
    if (!monthId) return;
    var token = ++reloadToken;
    isReloading = true;
    try {
      var fresh = await ctx.scApi("GET", "/api/months/" + monthId);
      if (token !== reloadToken || ctx.getMonthId() !== monthId) return;
      ctx.onMonthDataUpdated(fresh);
      if (!opts || !opts.keepEditing) {
        render(fresh);
      }
    } finally {
      if (token === reloadToken) {
        isReloading = false;
      }
    }
  }

  function ensureItemDebouncer(monthId, itemId) {
    var key = monthId + ":" + itemId;
    if (itemDebouncers.has(key)) return itemDebouncers.get(key);
    var deb = makeDebouncer(async function (payload) {
      if (!ctx || ctx.getMonthId() !== monthId) return;
      ctx.setSaveStatus("saving", "저장 중…");
      try {
        await ctx.scApi("PUT", "/api/months/" + monthId + "/items/" + itemId, payload);
        if (ctx.getMonthId() !== monthId) return;
        ctx.setSaveStatus("saved", "저장됨 ✓");
        var activeInCard = document.activeElement && document.activeElement.closest && document.activeElement.closest(".sc-item-card");
        await reloadMonth({ keepEditing: !!activeInCard });
      } catch (err) {
        if (ctx.getMonthId() !== monthId) return;
        ctx.setSaveStatus("error", "저장 실패(재시도)", function () {
          deb.schedule(payload);
          deb.flush();
        });
      }
    }, 300);
    itemDebouncers.set(key, deb);
    return deb;
  }

  async function handleAddItem(cat, btnEl) {
    if (!ctx) return;
    var monthId = ctx.getMonthId();
    var monthData = ctx.getMonthData();
    if (!monthId || !monthData) return;
    if (btnEl) btnEl.disabled = true;
    await flush();
    if (ctx.getMonthId() !== monthId) {
      if (btnEl) btnEl.disabled = false;
      return;
    }
    ctx.setSaveStatus("saving", "저장 중…");
    try {
      var payload = buildNewItemDefaults(cat, monthData);
      var created = await ctx.scApi("POST", "/api/months/" + monthId + "/items", payload);
      if (ctx.getMonthId() !== monthId) return;
      openCats.add(Number(cat));
      ctx.setSaveStatus("saved", "저장됨 ✓");
      await reloadMonth();
      var card = container ? container.querySelector('.sc-item-card[data-item-id="' + created.id + '"]') : null;
      if (card) {
        var desc = card.querySelector(".sc-item-desc");
        if (desc) {
          desc.focus();
          desc.select();
        }
      }
    } catch (err) {
      ctx.setSaveStatus("error", "항목 추가 실패");
    } finally {
      if (btnEl) btnEl.disabled = false;
    }
  }

  async function handleDeleteItem(itemId, btnEl) {
    if (!ctx) return;
    var monthId = ctx.getMonthId();
    if (!monthId) return;
    var key = monthId + ":" + itemId;
    if (itemDebouncers.has(key)) {
      itemDebouncers.get(key).cancel();
      itemDebouncers.delete(key);
    }
    if (btnEl) btnEl.disabled = true;
    ctx.setSaveStatus("saving", "삭제 중…");
    try {
      await ctx.scApi("DELETE", "/api/months/" + monthId + "/items/" + itemId);
      if (ctx.getMonthId() !== monthId) return;
      ctx.setSaveStatus("saved", "저장됨 ✓");
      await reloadMonth();
    } catch (err) {
      if (btnEl) btnEl.disabled = false;
      ctx.setSaveStatus("error", "항목 삭제 실패");
    }
  }

  function buildItemCard(it, cat) {
    var card = el("div", "sc-item-card");
    card.setAttribute("data-item-id", String(it.id));
    card.setAttribute("data-category", String(cat));

    var row1 = el("div", "sc-item-row1");
    var dateInp = el("input", "sc-input sc-item-date");
    dateInp.type = "date";
    dateInp.value = it.used_date || "";
    dateInp.title = "사용일자";

    var descInp = el("input", "sc-input sc-item-desc");
    descInp.type = "text";
    descInp.value = it.description || "";
    descInp.placeholder = "사용내역";
    descInp.title = "사용내역";

    var delBtn = el("button", "sc-btn-item-del", "×");
    delBtn.type = "button";
    delBtn.setAttribute("data-item-id", String(it.id));
    delBtn.title = "항목 삭제";

    row1.appendChild(dateInp);
    row1.appendChild(descInp);
    row1.appendChild(delBtn);

    var row2 = el("div", "sc-item-row2");
    row2.appendChild(el("span", "sc-item-lbl", "수량"));
    var qtyInp = el("input", "sc-input sc-num sc-item-qty");
    qtyInp.type = "number";
    qtyInp.step = "any";
    qtyInp.value = String(it.qty !== undefined && it.qty !== null ? it.qty : 1);
    qtyInp.title = "수량";

    row2.appendChild(qtyInp);
    row2.appendChild(el("span", "sc-item-lbl", "단가"));
    var priceInp = el("input", "sc-input sc-num sc-item-price");
    priceInp.type = "number";
    priceInp.step = "1";
    priceInp.value = String(it.unit_price || 0);
    priceInp.title = "단가";

    row2.appendChild(priceInp);
    row2.appendChild(el("span", "sc-item-lbl", "금액"));
    var amtInp = el("input", "sc-input sc-num sc-item-amount");
    amtInp.type = "number";
    amtInp.step = "1";
    amtInp.value = String(it.amount || 0);
    amtInp.title = "금액";

    row2.appendChild(amtInp);
    card.appendChild(row1);
    card.appendChild(row2);
    return card;
  }

  function render(monthData) {
    if (!container) return;
    container.textContent = "";

    var totalEl = document.getElementById("sc-items-total");
    if (!monthData) {
      lastRenderedMonthId = null;
      cancelAll();
      if (totalEl) totalEl.textContent = "₩0";
      container.appendChild(el("div", "muted sc-center", "월을 선택하면 을지 항목을 입력할 수 있습니다."));
      return;
    }

    if (lastRenderedMonthId !== monthData.id) {
      cancelAll();
      lastRenderedMonthId = monthData.id;
      openCats.clear();
      var groupedInit = groupItemsByCategory(monthData.items || []);
      var firstCat = 1;
      for (var k = 1; k <= 9; k++) {
        if (groupedInit.byCat[k].length > 0) {
          firstCat = k;
          break;
        }
      }
      openCats.add(firstCat);
    }

    var grouped = groupItemsByCategory(monthData.items || []);
    if (totalEl) totalEl.textContent = "₩" + grouped.totalAmount.toLocaleString("ko-KR");

    EULJI_LABELS.forEach(function (pair) {
      var cat = pair[0];
      var label = pair[1];
      var catItems = grouped.byCat[cat] || [];
      var subtotal = grouped.subtotals[cat] || 0;
      var isOpen = openCats.has(cat);

      var acc = el("div", "sc-cat-accordion" + (isOpen ? " open" : ""));
      acc.setAttribute("data-cat", String(cat));

      var header = el("div", "sc-cat-header");
      var title = el("div", "sc-cat-title");
      title.appendChild(el("span", "sc-cat-arrow", "▶"));
      title.appendChild(el("span", "", label));
      var badge = el("span", "sc-cat-badge", "₩" + subtotal.toLocaleString("ko-KR"));
      badge.id = "sc-cat-badge-" + cat;
      header.appendChild(title);
      header.appendChild(badge);
      header.addEventListener("click", function () {
        if (acc.classList.toggle("open")) {
          openCats.add(cat);
        } else {
          openCats.delete(cat);
        }
      });

      var body = el("div", "sc-cat-body");
      var listEl = el("div", "sc-item-list");
      listEl.id = "sc-item-list-" + cat;
      catItems.forEach(function (it) {
        listEl.appendChild(buildItemCard(it, cat));
      });

      var addBtn = el("button", "btn-secondary sc-btn sc-btn-add-item", "+ 행 추가");
      addBtn.type = "button";
      addBtn.setAttribute("data-cat", String(cat));
      addBtn.addEventListener("click", function () {
        handleAddItem(cat, addBtn);
      });

      body.appendChild(listEl);
      body.appendChild(addBtn);
      acc.appendChild(header);
      acc.appendChild(body);
      container.appendChild(acc);
    });
  }

  function bindContainerEvents() {
    if (!container) return;

    container.addEventListener("click", function (e) {
      var delBtn = e.target.closest && e.target.closest(".sc-btn-item-del");
      if (delBtn) {
        var itemId = Number(delBtn.getAttribute("data-item-id"));
        if (itemId) handleDeleteItem(itemId, delBtn);
      }
    });

    container.addEventListener("input", function (e) {
      var card = e.target.closest && e.target.closest(".sc-item-card");
      if (!card || !ctx) return;
      var monthId = ctx.getMonthId();
      var itemId = Number(card.getAttribute("data-item-id"));
      if (!monthId || !itemId) return;

      if (e.target.classList.contains("sc-item-qty") || e.target.classList.contains("sc-item-price")) {
        var qty = card.querySelector(".sc-item-qty").value;
        var price = card.querySelector(".sc-item-price").value;
        card.querySelector(".sc-item-amount").value = String(calcItemAmount(qty, price));
      }
      updateBadgesFromDom();

      var payload = readCardPayload(card);
      ensureItemDebouncer(monthId, itemId).schedule(payload);
    });

    container.addEventListener("focusout", async function (e) {
      if (isReloading || !ctx) return;
      var card = e.target.closest && e.target.closest(".sc-item-card");
      if (!card) return;

      var nextEl = e.relatedTarget || (document.activeElement !== document.body ? document.activeElement : null);
      if (nextEl && card.contains(nextEl)) return;

      var monthId = ctx.getMonthId();
      var itemId = Number(card.getAttribute("data-item-id"));
      if (!monthId || !itemId) return;

      var key = monthId + ":" + itemId;
      if (itemDebouncers.has(key)) {
        await itemDebouncers.get(key).flush();
      }

      var targetItemId = null;
      var targetClass = null;
      if (nextEl && container.contains(nextEl)) {
        var nextCard = nextEl.closest && nextEl.closest(".sc-item-card");
        if (nextCard) {
          targetItemId = nextCard.getAttribute("data-item-id");
          ["sc-item-date", "sc-item-desc", "sc-item-qty", "sc-item-price", "sc-item-amount"].forEach(function (cls) {
            if (nextEl.classList && nextEl.classList.contains(cls)) {
              targetClass = cls;
            }
          });
        }
      }

      await reloadMonth();
      if (targetItemId && targetClass && container) {
        var newCard = container.querySelector('.sc-item-card[data-item-id="' + targetItemId + '"]');
        var targetInp = newCard ? newCard.querySelector("." + targetClass) : null;
        if (targetInp) targetInp.focus();
      }
    });
  }

  function mount(containerEl, options) {
    container = containerEl;
    ctx = options;
    bindContainerEvents();
  }

  global.scItems = {
    EULJI_LABELS: EULJI_LABELS,
    mount: mount,
    render: render,
    flush: flush,
    cancelAll: cancelAll,
    calcItemAmount: calcItemAmount,
    normalizeItemPayload: normalizeItemPayload,
    buildNewItemDefaults: buildNewItemDefaults,
    groupItemsByCategory: groupItemsByCategory
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = global.scItems;
  }
})(typeof window !== "undefined" ? window : globalThis);
