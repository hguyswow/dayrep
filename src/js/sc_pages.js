(function (global) {
  "use strict";

  var PAGE_W = 595.27;
  var PAGE_H = 841.89;
  var MARGIN_X = 36.5;
  var EULJI_TABLE_W = 522.0;

  var GAPJI_CATEGORIES = {
    1: "1.안전.보건관리자 임금등",
    2: "2. 안전시설비 등",
    3: "3. 개인보호구 및 안전장구 구입비 등",
    4: "4. 안전진단비 등",
    5: "5. 안전보건교육 및 행사비",
    6: "6. 근로자 건강장해 예방비 등",
    7: "7. 건설재해예방 기술지도비",
    8: "8. 본사사용비",
    9: "9.위험성 평가 등에 따른 소요비용"
  };

  var EULJI_CATEGORIES = {
    1: "1. 안전관리자등 인건비 및 각종업무수당 등",
    2: "2. 안전시설비 등",
    3: "3. 개인보호구 및 안전장구 구입비 등",
    4: "4. 안전진단비 등",
    5: "5. 안전보건 교육비 및 행사비 등",
    6: "6. 근로자 건강진단비 등",
    7: "7. 건설재해예방기술지도비",
    8: "8. 본사 사용비",
    9: "9. 위험성 평가 등에 따른 소요비용"
  };

  function formatPdfCurrency(val, showZero, prefix) {
    if (val === null || val === undefined || val === "") return "-";
    var num = Math.round(Number(val));
    if (!Number.isFinite(num)) return "-";
    if (num === 0 && !showZero) return "-";
    return (prefix || "") + num.toLocaleString("ko-KR");
  }

  function formatPdfPercent(val) {
    if (val === null || val === undefined || val === "") return "0.00%";
    var num = Number(val);
    if (!Number.isFinite(num)) return "0.00%";
    return (num * 100.0).toFixed(2) + "%";
  }

  function formatYmKorean(ym) {
    var parts = String(ym || "").split("-");
    if (parts.length === 2) {
      var y = parseInt(parts[0], 10);
      var m = parseInt(parts[1], 10);
      if (Number.isFinite(y) && Number.isFinite(m)) {
        return y + "년 " + String(m).padStart(2, "0") + "월";
      }
    }
    return String(ym || "");
  }

  function lastDayOfMonth(year, month) {
    if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) return 30;
    return new Date(year, month, 0).getDate();
  }

  function formatWrittenDateKorean(writtenDate, ym) {
    var s = String(writtenDate || "").trim();
    if (!s) {
      var parts = String(ym || "").split("-");
      var y = parseInt(parts[0], 10) || 2026;
      var m = parseInt(parts[1], 10) || 10;
      var d = lastDayOfMonth(y, m);
      return y + " 년   " + m + "월   " + d + "일";
    }
    var wParts = s.split("-");
    if (wParts.length === 3) {
      var wy = parseInt(wParts[0], 10);
      var wm = parseInt(wParts[1], 10);
      var wd = parseInt(wParts[2], 10);
      if (Number.isFinite(wy) && Number.isFinite(wm) && Number.isFinite(wd)) {
        return wy + " 년   " + wm + "월   " + wd + "일";
      }
    }
    return s;
  }

  function formatItemDate(dateStr) {
    var s = String(dateStr || "").trim();
    if (!s) return "";
    var parts = s.split("-");
    if (parts.length === 3) {
      var m = parseInt(parts[1], 10);
      var d = parseInt(parts[2], 10);
      if (Number.isFinite(m) && Number.isFinite(d)) {
        return m + "월 " + d + "일";
      }
    }
    return s;
  }

  function singleLineName(name) {
    return String(name || "").replace(/\s+/g, " ").trim();
  }

  function estimateCatRowHeight(catName) {
    // 115pt width at 8.5pt font (~13 full-width Korean chars or ~22 weighted units per line)
    var units = 0;
    for (var i = 0; i < catName.length; i++) {
      var ch = catName.charCodeAt(i);
      units += ch > 127 ? 1.0 : 0.55;
    }
    var lines = Math.max(1, Math.ceil(units / 13.0));
    var ph = lines * 10.5;
    return Math.max(16.0, ph + 4.0);
  }

  function paginateEuljiRows(items, totalItemsAmount) {
    var itemsByCat = {};
    for (var c = 1; c <= 9; c++) itemsByCat[c] = [];
    (items || []).forEach(function (it) {
      var cat = Number(it.category);
      if (itemsByCat[cat]) itemsByCat[cat].push(it);
    });

    var allRows = [];
    for (var catId = 1; catId <= 9; catId++) {
      var catName = EULJI_CATEGORIES[catId] || ("  " + catId + ". 항목");
      var catItems = itemsByCat[catId];
      var catRowH = estimateCatRowHeight(catName);

      if (!catItems || catItems.length === 0) {
        allRows.push({
          type: "item",
          cells: [catName, "", "", "", "", "-"],
          height: catRowH
        });
        allRows.push({
          type: "subtotal",
          cells: ["", "₩0", "", "", "", ""],
          height: 15.0
        });
      } else {
        var subtotal = 0;
        for (var idx = 0; idx < catItems.length; idx++) {
          var it = catItems[idx];
          var amt = Math.round(Number(it.amount || 0)) || 0;
          subtotal += amt;
          var qtyNum = parseFloat(it.qty);
          var qtyStr = (global.scItems && typeof global.scItems.formatQtyFraction === "function")
            ? global.scItems.formatQtyFraction(qtyNum)
            : (function (q) {
                if (!Number.isFinite(q) || q <= 0) return "1";
                var ri = Math.round(q);
                if (Math.abs(q - ri) < 1e-6) return String(ri);
                var w = Math.floor(q + 1e-9);
                var f = q - w;
                for (var d = 2; d <= 12; d++) {
                  var n = Math.round(f * d);
                  if (n >= 1 && n < d && Math.abs(f - n / d) <= 1e-6) {
                    return w > 0 ? (w + " " + n + "/" + d) : (n + "/" + d);
                  }
                }
                return String(Math.round(q * 10000) / 10000);
              })(qtyNum);
          var priceNum = Math.round(Number(it.unit_price || 0)) || 0;
          allRows.push({
            type: "item",
            cells: [
              idx === 0 ? catName : "",
              formatItemDate(it.used_date),
              String(it.description || ""),
              qtyStr,
              priceNum.toLocaleString("ko-KR"),
              amt.toLocaleString("ko-KR")
            ],
            height: idx === 0 ? catRowH : 15.0
          });
        }
        allRows.push({
          type: "subtotal",
          cells: ["", "₩" + subtotal.toLocaleString("ko-KR"), "", "", "", ""],
          height: 15.0
        });
      }
    }

    var totalAmt = totalItemsAmount !== undefined
      ? Math.round(Number(totalItemsAmount) || 0)
      : (items || []).reduce(function (s, it) { return s + (Math.round(Number(it.amount || 0)) || 0); }, 0);

    allRows.push({
      type: "total",
      cells: ["총  합  계", "₩" + totalAmt.toLocaleString("ko-KR"), "", "", "", ""],
      height: 18.0
    });

    var TOP_MARGIN = 45.0;
    var BOTTOM_MARGIN = 40.0;
    var AVAILABLE_H = PAGE_H - TOP_MARGIN - BOTTOM_MARGIN; // ~756.89 pt
    var HEADER_H = 22.0;
    var TITLE_H = 30.0;
    var currentYLimit = AVAILABLE_H - TITLE_H - HEADER_H;

    var pages = [];
    var currentIdx = 0;
    while (currentIdx < allRows.length) {
      var pageRows = [];
      var pageH = 0.0;
      while (currentIdx < allRows.length) {
        var r = allRows[currentIdx];
        if (pageH + r.height > currentYLimit && pageRows.length > 0) {
          break;
        }
        pageRows.push(r);
        pageH += r.height;
        currentIdx++;
      }
      pages.push(pageRows);
    }
    return pages;
  }

  function makeEl(doc, tag, className, text) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function renderCoverPage(doc, monthData, site) {
    var page = makeEl(doc, "section", "sc-a4 sc-a4-cover");
    var ym = String((monthData && monthData.ym) || "");
    var parts = ym.split("-");
    var monthNum = parseInt(parts[1], 10) || 1;
    var ymKo = formatYmKorean(ym);
    var projName = singleLineName(site && site.name);

    var l1 = makeEl(doc, "div", "sc-cover-line sc-cover-line1", monthNum + "월 산업안전관리비 사용내역");
    var l2 = makeEl(doc, "div", "sc-cover-line sc-cover-line2", ymKo);
    var l3 = makeEl(doc, "div", "sc-cover-line sc-cover-line3", projName);
    page.appendChild(l1);
    page.appendChild(l2);
    page.appendChild(l3);
    return page;
  }

  function parseSigAdj(val) {
    var def = { dx: 0, dy: 0, scale: 1, rot: 0 };
    if (!val) return def;
    var obj = val;
    if (typeof val === "string") {
      try { obj = JSON.parse(val); } catch (_) { return def; }
    }
    if (!obj || typeof obj !== "object") return def;
    var dx = Number(obj.dx);
    var dy = Number(obj.dy);
    var scale = Number(obj.scale);
    var rot = Number(obj.rot);
    if (!Number.isFinite(dx)) dx = 0;
    if (!Number.isFinite(dy)) dy = 0;
    if (!Number.isFinite(scale)) scale = 1;
    if (!Number.isFinite(rot)) rot = 0;
    return {
      dx: Math.round(Math.max(-150, Math.min(150, dx)) * 100) / 100,
      dy: Math.round(Math.max(-150, Math.min(150, dy)) * 100) / 100,
      scale: Math.round(Math.max(0.3, Math.min(3.0, scale)) * 10000) / 10000,
      rot: Math.round(Math.max(-180, Math.min(180, rot)) * 100) / 100
    };
  }

  function formatSigTransform(adj) {
    var a = parseSigAdj(adj);
    return "translate(calc(-50% + " + a.dx + "pt), calc(-50% + " + a.dy + "pt)) scale(" + a.scale + ") rotate(" + a.rot + "deg)";
  }

  function renderGapjiPage(doc, monthData, site, sigSlots) {
    var page = makeEl(doc, "section", "sc-a4 sc-a4-gapji");
    var s = site || {};
    var m = monthData || {};
    var gapji = m.gapji || { categories: [], total: {}, base_amount: 0, used: 0, unused: 0 };
    var ymKo = formatYmKorean(m.ym);

    var frame = makeEl(doc, "div", "sc-gapji-frame");
    var titleBar = makeEl(doc, "div", "sc-gapji-title", ymKo + " 산업안전보건관리비 사용내역서");
    frame.appendChild(titleBar);

    // Info table (colWidths [65, 127, 79.5, 79.5, 134.5] = 485.5pt)
    var infoTable = makeEl(doc, "table", "sc-gapji-info-table");
    var colgroup = makeEl(doc, "colgroup");
    [65.0, 127.0, 79.5, 79.5, 134.5].forEach(function (w) {
      var col = doc.createElement("col");
      col.style.width = w + "pt";
      colgroup.appendChild(col);
    });
    infoTable.appendChild(colgroup);

    var contractStr = "₩" + (Math.round(Number(s.contract_amount || 0)) || 0).toLocaleString("ko-KR");
    var budgetStr = "₩" + (Math.round(Number(s.safety_budget || 0)) || 0).toLocaleString("ko-KR");
    var prStr = formatPdfPercent(m.progress_rate || 0);
    var baseStr = "₩" + (Math.round(Number(gapji.base_amount || 0)) || 0).toLocaleString("ko-KR");
    var usedStr = "₩" + (Math.round(Number(gapji.used || 0)) || 0).toLocaleString("ko-KR");
    var unusedStr = "₩" + (Math.round(Number(gapji.unused || 0)) || 0).toLocaleString("ko-KR");

    var tbody = makeEl(doc, "tbody");
    var rowHeights = [44.0, 32.0, 31.0, 32.0, 23.0, 23.0, 23.3];

    function addTd(tr, text, cls, attrs) {
      var td = makeEl(doc, "td", cls || "", text);
      if (attrs) {
        if (attrs.colspan) td.colSpan = attrs.colspan;
        if (attrs.rowspan) td.rowSpan = attrs.rowspan;
      }
      tr.appendChild(td);
      return td;
    }

    // Row 0
    var tr0 = makeEl(doc, "tr");
    tr0.style.height = rowHeights[0] + "pt";
    addTd(tr0, "건설업체명", "sc-g-hdr");
    addTd(tr0, s.company || "", "sc-g-left");
    addTd(tr0, "공    사    명", "sc-g-hdr");
    addTd(tr0, String(s.name || "").trim(), "sc-g-center", { colspan: 2 });
    tbody.appendChild(tr0);

    // Row 1
    var tr1 = makeEl(doc, "tr");
    tr1.style.height = rowHeights[1] + "pt";
    addTd(tr1, "소  재  지", "sc-g-hdr");
    addTd(tr1, s.address || "", "sc-g-left");
    addTd(tr1, "대    표    자", "sc-g-hdr");
    addTd(tr1, s.ceo || "", "sc-g-center", { colspan: 2 });
    tbody.appendChild(tr1);

    // Row 2
    var tr2 = makeEl(doc, "tr");
    tr2.style.height = rowHeights[2] + "pt";
    addTd(tr2, "공 사 금 액", "sc-g-hdr");
    addTd(tr2, contractStr, "sc-g-right");
    addTd(tr2, "공  사  기  간", "sc-g-hdr");
    addTd(tr2, s.period || "", "sc-g-center", { colspan: 2 });
    tbody.appendChild(tr2);

    // Row 3
    var tr3 = makeEl(doc, "tr");
    tr3.style.height = rowHeights[3] + "pt";
    addTd(tr3, "발  주  자", "sc-g-hdr");
    addTd(tr3, s.client || "", "sc-g-left");
    addTd(tr3, "누 계 공 정 율", "sc-g-hdr");
    addTd(tr3, prStr, "sc-g-center", { colspan: 2 });
    tbody.appendChild(tr3);

    // Row 4
    var tr4 = makeEl(doc, "tr");
    tr4.style.height = rowHeights[4] + "pt";
    addTd(tr4, "계  상  된\n안전관리비", "sc-g-hdr sc-pre", { rowspan: 3 });
    addTd(tr4, budgetStr, "sc-g-right", { rowspan: 3 });
    addTd(tr4, "공 사 진 척 에\n따  른  사  용\n기  준  금  액", "sc-g-hdr sc-pre", { rowspan: 3 });
    addTd(tr4, "사용기준금액:", "sc-g-hdr sc-g-left");
    addTd(tr4, baseStr, "sc-g-right");
    tbody.appendChild(tr4);

    // Row 5
    var tr5 = makeEl(doc, "tr");
    tr5.style.height = rowHeights[5] + "pt";
    addTd(tr5, "실 사용 금액:", "sc-g-hdr sc-g-left");
    addTd(tr5, usedStr, "sc-g-right");
    tbody.appendChild(tr5);

    // Row 6
    var tr6 = makeEl(doc, "tr");
    tr6.style.height = rowHeights[6] + "pt";
    addTd(tr6, "미 사용 금액:", "sc-g-hdr sc-g-left");
    addTd(tr6, unusedStr, "sc-g-right");
    tbody.appendChild(tr6);

    infoTable.appendChild(tbody);
    frame.appendChild(infoTable);

    // Item table (colWidths [192.5, 79.5, 79.5, 85.5, 48.5] = 485.5pt)
    var itemTable = makeEl(doc, "table", "sc-gapji-item-table");
    var iColgroup = makeEl(doc, "colgroup");
    [192.5, 79.5, 79.5, 85.5, 48.5].forEach(function (w) {
      var col = doc.createElement("col");
      col.style.width = w + "pt";
      iColgroup.appendChild(col);
    });
    itemTable.appendChild(iColgroup);

    var iTbody = makeEl(doc, "tbody");
    var iHeights = [31.9, 25.4, 27.6, 25.5, 39.5, 25.4, 25.4, 25.4, 25.5, 25.5, 25.4, 25.4];

    // Header row
    var itr0 = makeEl(doc, "tr", "sc-gi-hdr");
    itr0.style.height = iHeights[0] + "pt";
    addTd(itr0, "항        목", "sc-g-center");
    addTd(itr0, "전월누계\n사용금액", "sc-g-center sc-pre");
    addTd(itr0, "당    월\n사용금액", "sc-g-center sc-pre");
    addTd(itr0, "누    계\n사용금액", "sc-g-center sc-pre");
    addTd(itr0, "누계사용\n비율(%)", "sc-g-center sc-pre");
    iTbody.appendChild(itr0);

    // Budget row
    var itr1 = makeEl(doc, "tr", "sc-gi-budget");
    itr1.style.height = iHeights[1] + "pt";
    addTd(itr1, "예   산   총   액", "sc-g-center sc-bold", { colspan: 5 });
    iTbody.appendChild(itr1);

    // Category rows 1~9
    var cats = gapji.categories || [];
    for (var i = 0; i < 9; i++) {
      var cat = cats[i] || { category: i + 1, name: GAPJI_CATEGORIES[i + 1], prev: 0, cur: 0, cum: 0, ratio: 0 };
      var catId = cat.category || (i + 1);
      var catLabel = catId === 3
        ? " 3. 개인보호구 및\n    안전장구 구입비 등"
        : " " + (GAPJI_CATEGORIES[catId] || cat.name || "");
      var ctr = makeEl(doc, "tr");
      ctr.style.height = iHeights[i + 2] + "pt";
      addTd(ctr, catLabel, "sc-g-left sc-pre");
      addTd(ctr, formatPdfCurrency(cat.prev), "sc-g-right");
      addTd(ctr, formatPdfCurrency(cat.cur), "sc-g-right sc-g-red");
      addTd(ctr, formatPdfCurrency(cat.cum), "sc-g-right");
      addTd(ctr, formatPdfPercent(cat.ratio), "sc-g-right");
      iTbody.appendChild(ctr);
    }

    // Total row
    var tot = gapji.total || { prev: 0, cur: 0, cum: 0, ratio: 0 };
    var ttr = makeEl(doc, "tr", "sc-gi-total");
    ttr.style.height = iHeights[11] + "pt";
    addTd(ttr, "합       계", "sc-g-center sc-bold");
    addTd(ttr, formatPdfCurrency(tot.prev), "sc-g-right sc-bold");
    addTd(ttr, formatPdfCurrency(tot.cur), "sc-g-right sc-bold sc-g-red");
    addTd(ttr, formatPdfCurrency(tot.cum), "sc-g-right sc-bold");
    addTd(ttr, formatPdfPercent(tot.ratio), "sc-g-right sc-bold");
    iTbody.appendChild(ttr);

    itemTable.appendChild(iTbody);
    frame.appendChild(itemTable);

    // Footer text & signatures
    var safeMgr = String(s.safety_manager || "").trim() || " ";
    var siteMgr = String(s.site_manager || "").trim() || " ";
    var showSig = m.show_signature === undefined || m.show_signature === null || Number(m.show_signature) !== 0;

    function buildSigLine(cls, prefix, role, sigPath, sigAdj) {
      var line = makeEl(doc, "div", cls);
      line.appendChild(doc.createTextNode(prefix));
      var anchor = makeEl(doc, "span", "sc-sig-anchor", "(서 명 또는 인)");
      if (showSig && sigPath && s.id) {
        var img = doc.createElement("img");
        img.className = "sc-sig-overlay-img";
        img.alt = role === "safety" ? "안전관리자 서명" : "현장소장 서명";
        img.style.transform = formatSigTransform(sigAdj);
        anchor.appendChild(img);
        if (Array.isArray(sigSlots)) {
          sigSlots.push({
            imgEl: img,
            siteId: s.id,
            role: role,
            sigPath: String(sigPath)
          });
        }
      }
      line.appendChild(anchor);
      return line;
    }

    frame.appendChild(makeEl(doc, "div", "sc-gapji-law1", "건설업 산업안전보건관리비 계상 및 사용기준 제10조 제1항의 규정에 의하여"));
    frame.appendChild(makeEl(doc, "div", "sc-gapji-law2", "위와 같이 사용내역서를 작성하였습니다."));
    frame.appendChild(makeEl(doc, "div", "sc-gapji-wdate", formatWrittenDateKorean(m.written_date, m.ym)));
    frame.appendChild(buildSigLine("sc-gapji-sig1", "안전관리자   " + safeMgr + " ", "safety", s.sig_safety, s.sig_safety_adj));
    frame.appendChild(buildSigLine("sc-gapji-sig2", "현장소장     " + siteMgr + " ", "site", s.sig_site, s.sig_site_adj));

    page.appendChild(frame);
    return page;
  }

  function renderEuljiPages(doc, monthData) {
    var m = monthData || {};
    var ymKo = formatYmKorean(m.ym);
    var paged = paginateEuljiRows(m.items || []);
    var result = [];

    paged.forEach(function (pageRows) {
      var page = makeEl(doc, "section", "sc-a4 sc-a4-eulji");
      page.appendChild(makeEl(doc, "div", "sc-eulji-title", ymKo + " 항목별 사용내역"));

      var table = makeEl(doc, "table", "sc-eulji-table");
      var colgroup = makeEl(doc, "colgroup");
      [125.0, 55.0, 162.0, 35.0, 70.0, 75.0].forEach(function (w) {
        var col = doc.createElement("col");
        col.style.width = w + "pt";
        colgroup.appendChild(col);
      });
      table.appendChild(colgroup);

      var thead = makeEl(doc, "thead");
      var htr = makeEl(doc, "tr");
      htr.style.height = "22pt";
      ["항        목", "사용일자", "사  용  내  역", "수 량", "단 가", "금   액"].forEach(function (h) {
        htr.appendChild(makeEl(doc, "th", "", h));
      });
      thead.appendChild(htr);
      table.appendChild(thead);

      var tbody = makeEl(doc, "tbody");
      pageRows.forEach(function (r) {
        var tr = makeEl(doc, "tr", "sc-e-row-" + r.type);
        tr.style.height = r.height + "pt";
        if (r.type === "subtotal") {
          tr.appendChild(makeEl(doc, "td", "sc-e-left", r.cells[0]));
          var std = makeEl(doc, "td", "sc-e-right sc-e-sub", r.cells[1]);
          std.colSpan = 5;
          tr.appendChild(std);
        } else if (r.type === "total") {
          var ttd0 = makeEl(doc, "td", "sc-e-center sc-bold sc-e-tot", r.cells[0]);
          var ttd1 = makeEl(doc, "td", "sc-e-right sc-bold sc-e-tot", r.cells[1]);
          ttd1.colSpan = 5;
          tr.appendChild(ttd0);
          tr.appendChild(ttd1);
        } else {
          tr.appendChild(makeEl(doc, "td", "sc-e-left sc-e-cat", r.cells[0]));
          tr.appendChild(makeEl(doc, "td", "sc-e-center", r.cells[1]));
          tr.appendChild(makeEl(doc, "td", "sc-e-left", r.cells[2]));
          tr.appendChild(makeEl(doc, "td", "sc-e-center", r.cells[3]));
          tr.appendChild(makeEl(doc, "td", "sc-e-right", r.cells[4]));
          tr.appendChild(makeEl(doc, "td", "sc-e-right", r.cells[5]));
        }
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      page.appendChild(table);
      result.push(page);
    });

    return result;
  }

  function formatPhotoDate(dateStr) {
    var s = String(dateStr || "").trim();
    if (!s) return "";
    var m = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/.exec(s);
    if (m) {
      return m[1] + "." + m[2].padStart(2, "0") + "." + m[3].padStart(2, "0");
    }
    return s;
  }

  function effectivePhotoDate(photo, siteDateMode, evDateMap, itemDateMap) {
    if (!photo) return "";
    var mode = siteDateMode || "user";
    var raw = "";
    if (mode === "shot") {
      raw = photo.shot_date || photo.taken_date || "";
    } else if (mode === "receipt") {
      if (photo.kind === "evidence") {
        var iid = photo.item_id;
        if (iid && itemDateMap && itemDateMap[iid]) {
          raw = itemDateMap[iid];
        } else {
          raw = photo.taken_date || "";
        }
      } else {
        var evId = photo.ev_photo_id;
        if (evId && evDateMap && evDateMap[evId]) {
          raw = evDateMap[evId];
        } else {
          raw = photo.taken_date || "";
        }
      }
    } else {
      raw = photo.taken_date || "";
    }
    return formatPhotoDate(raw);
  }

  function formatEvidenceAmount(amt) {
    if (amt === null || amt === undefined || amt === "") return "";
    var n = Math.round(Number(amt));
    if (!Number.isFinite(n)) return "";
    return "₩" + n.toLocaleString("ko-KR");
  }

  function groupEvidenceBoards(monthData) {
    var m = monthData || {};
    var allPhotos = Array.isArray(m.photos) ? m.photos : [];
    var evPhotos = allPhotos.filter(function (p) { return p && p.kind === "evidence"; });
    var boards = Array.isArray(m.evidence_boards) ? m.evidence_boards : [];
    var validBoardIds = {};
    boards.forEach(function (b) { if (b && b.id !== undefined) validBoardIds[b.id] = true; });

    var groups = [];
    var basicPhotos = evPhotos.filter(function (p) {
      return p.board_id === null || p.board_id === undefined || !validBoardIds[p.board_id];
    });
    groups.push({
      name: "",
      perPage: Number(m.evidence_per_page) === 1 ? 1 : 2,
      fitMode: m.evidence_fit === "cover" ? "cover" : "fit",
      dateMode: m.evidence_date_mode || "receipt",
      photos: basicPhotos
    });
    boards.forEach(function (b) {
      var bPhotos = evPhotos.filter(function (p) { return Number(p.board_id) === Number(b.id); });
      groups.push({
        name: b.name || "",
        perPage: Number(b.per_page) === 1 ? 1 : 2,
        fitMode: b.fit_mode === "cover" ? "cover" : "fit",
        dateMode: b.date_mode || "receipt",
        photos: bPhotos
      });
    });
    return groups.filter(function (g) { return g.photos.length > 0; });
  }

  function buildPhotoSlotEl(doc, photo, dateStr, isTop, imgSlots) {
    var slot = makeEl(doc, "div", "sc-pb-slot " + (isTop ? "sc-pb-slot1" : "sc-pb-slot2"));
    var imgBox = makeEl(doc, "div", "sc-pb-img-box");

    if (photo) {
      var img = doc.createElement("img");
      img.className = "sc-pb-img";
      img.alt = "현장사진";
      imgBox.appendChild(img);
      if (Array.isArray(imgSlots)) {
        imgSlots.push({
          imgEl: img,
          imgBoxEl: imgBox,
          photoId: photo.id,
          rotation: Number(photo.rotation || 0)
        });
      }
      var showStamp = photo.stamp === undefined || photo.stamp === null || Number(photo.stamp) !== 0;
      if (showStamp) {
        var stamp = makeEl(doc, "div", "sc-pb-stamp");
        stamp.appendChild(makeEl(doc, "div", "", "위 치 : " + String(photo.location || "")));
        stamp.appendChild(makeEl(doc, "div", "", "일 자 : " + String(dateStr || "")));
        imgBox.appendChild(stamp);
      }
    }
    slot.appendChild(imgBox);

    var tbl = makeEl(doc, "table", "sc-pb-table");
    var colgroup = makeEl(doc, "colgroup");
    [75, 160, 75, 160].forEach(function (w) {
      var col = doc.createElement("col");
      col.style.width = w + "pt";
      colgroup.appendChild(col);
    });
    tbl.appendChild(colgroup);

    var tbody = makeEl(doc, "tbody");
    var tr1 = makeEl(doc, "tr");
    tr1.appendChild(makeEl(doc, "th", "", "위    치"));
    tr1.appendChild(makeEl(doc, "td", "", photo ? String(photo.location || "") : ""));
    tr1.appendChild(makeEl(doc, "th", "", "촬 영 일 자"));
    tr1.appendChild(makeEl(doc, "td", "", photo ? String(dateStr || "") : ""));
    tbody.appendChild(tr1);

    var tr2 = makeEl(doc, "tr");
    tr2.appendChild(makeEl(doc, "th", "", "내       용"));
    var tdContent = makeEl(doc, "td", "sc-pb-content", photo ? String(photo.content || "") : "");
    tdContent.colSpan = 3;
    tr2.appendChild(tdContent);
    tbody.appendChild(tr2);

    tbl.appendChild(tbody);
    slot.appendChild(tbl);
    return slot;
  }

  function buildScPhotoPages(monthData, site, opts) {
    var doc = (opts && opts.document) || global.document;
    if (!doc) throw new Error("document is required for buildScPhotoPages");
    var m = monthData || {};
    var s = site || {};
    var allPhotos = Array.isArray(m.photos) ? m.photos : [];
    var sitePhotos = allPhotos.filter(function (p) { return p && p.kind === "site"; });
    if (sitePhotos.length === 0) {
      return { pages: [], imgSlots: [] };
    }

    var evDateMap = {};
    allPhotos.forEach(function (p) {
      if (p && p.kind === "evidence" && p.id) {
        evDateMap[p.id] = p.taken_date || "";
      }
    });

    var siteDateMode = m.site_date_mode || "user";
    var projName = singleLineName(s.name || "");
    var pages = [];
    var imgSlots = [];

    for (var i = 0; i < sitePhotos.length; i += 2) {
      var p1 = sitePhotos[i];
      var p2 = i + 1 < sitePhotos.length ? sitePhotos[i + 1] : null;

      var page = makeEl(doc, "section", "sc-a4 sc-a4-photos");
      var titleDiv = makeEl(doc, "div", "sc-pb-title");
      titleDiv.appendChild(makeEl(doc, "span", "sc-pb-title-text", "사  진  대  지"));
      page.appendChild(titleDiv);
      page.appendChild(makeEl(doc, "div", "sc-pb-proj", "공사명 : " + projName));

      page.appendChild(buildPhotoSlotEl(doc, p1, effectivePhotoDate(p1, siteDateMode, evDateMap), true, imgSlots));
      page.appendChild(buildPhotoSlotEl(doc, p2, p2 ? effectivePhotoDate(p2, siteDateMode, evDateMap) : "", false, imgSlots));
      pages.push(page);
    }

    return { pages: pages, imgSlots: imgSlots };
  }

  function buildEvidenceSlotEl(doc, photo, dateStr, slotType, fitMode, imgSlots) {
    var slotCls = slotType === "one" ? "sc-ev-slot-one" : (slotType === "slot1" ? "sc-pb-slot1" : "sc-pb-slot2");
    var slot = makeEl(doc, "div", "sc-pb-slot sc-ev-slot " + slotCls);
    var imgBox = makeEl(doc, "div", "sc-pb-img-box" + (slotType === "one" ? " sc-ev-img-box-one" : ""));

    if (photo) {
      var img = doc.createElement("img");
      img.className = "sc-pb-img" + (fitMode === "fit" ? " sc-pb-img-fit" : "");
      img.alt = "증빙사진";
      imgBox.appendChild(img);
      if (Array.isArray(imgSlots)) {
        imgSlots.push({
          imgEl: img,
          imgBoxEl: imgBox,
          photoId: photo.id,
          rotation: Number(photo.rotation || 0)
        });
      }
    }
    slot.appendChild(imgBox);

    var tbl = makeEl(doc, "table", "sc-pb-table");
    var colgroup = makeEl(doc, "colgroup");
    [75, 160, 75, 160].forEach(function (w) {
      var col = doc.createElement("col");
      col.style.width = w + "pt";
      colgroup.appendChild(col);
    });
    tbl.appendChild(colgroup);

    var tbody = makeEl(doc, "tbody");
    var tr1 = makeEl(doc, "tr");
    tr1.appendChild(makeEl(doc, "th", "", "거 래 일 자"));
    tr1.appendChild(makeEl(doc, "td", "", photo ? String(dateStr || "") : ""));
    tr1.appendChild(makeEl(doc, "th", "", "금    액"));
    tr1.appendChild(makeEl(doc, "td", "", photo ? formatEvidenceAmount(photo.amount) : ""));
    tbody.appendChild(tr1);

    var tr2 = makeEl(doc, "tr");
    tr2.appendChild(makeEl(doc, "th", "", "내       용"));
    var tdContent = makeEl(doc, "td", "sc-pb-content", photo ? String(photo.content || "") : "");
    tdContent.colSpan = 3;
    tr2.appendChild(tdContent);
    tbody.appendChild(tr2);

    tbl.appendChild(tbody);
    slot.appendChild(tbl);
    return slot;
  }

  function buildProjHeaderEl(doc, projName, subtitle) {
    var row = makeEl(doc, "div", "sc-pb-proj-row");
    row.appendChild(makeEl(doc, "span", "sc-pb-proj-name", "공사명 : " + projName));
    if (subtitle) {
      row.appendChild(makeEl(doc, "span", "sc-pb-proj-sub", "구분 : " + subtitle));
    }
    return row;
  }

  function buildScEvidencePages(monthData, site, opts) {
    var doc = (opts && opts.document) || global.document;
    if (!doc) throw new Error("document is required for buildScEvidencePages");
    var m = monthData || {};
    var s = site || {};
    var groups = groupEvidenceBoards(m);
    if (groups.length === 0) {
      return { pages: [], imgSlots: [] };
    }

    var itemDateMap = {};
    (Array.isArray(m.items) ? m.items : []).forEach(function (it) {
      if (it && it.id) itemDateMap[it.id] = it.used_date || "";
    });

    var projName = singleLineName(s.name || "");
    var pages = [];
    var imgSlots = [];

    groups.forEach(function (g) {
      if (g.perPage === 1) {
        g.photos.forEach(function (p) {
          var page = makeEl(doc, "section", "sc-a4 sc-a4-evidence");
          var titleDiv = makeEl(doc, "div", "sc-pb-title");
          titleDiv.appendChild(makeEl(doc, "span", "sc-pb-title-text", "사  진  대  지"));
          page.appendChild(titleDiv);
          page.appendChild(buildProjHeaderEl(doc, projName, g.name));
          var dStr = effectivePhotoDate(p, g.dateMode, null, itemDateMap);
          page.appendChild(buildEvidenceSlotEl(doc, p, dStr, "one", g.fitMode, imgSlots));
          pages.push(page);
        });
      } else {
        for (var i = 0; i < g.photos.length; i += 2) {
          var p1 = g.photos[i];
          var p2 = i + 1 < g.photos.length ? g.photos[i + 1] : null;
          var page = makeEl(doc, "section", "sc-a4 sc-a4-evidence");
          var titleDiv = makeEl(doc, "div", "sc-pb-title");
          titleDiv.appendChild(makeEl(doc, "span", "sc-pb-title-text", "사  진  대  지"));
          page.appendChild(titleDiv);
          page.appendChild(buildProjHeaderEl(doc, projName, g.name));
          page.appendChild(buildEvidenceSlotEl(doc, p1, effectivePhotoDate(p1, g.dateMode, null, itemDateMap), "slot1", g.fitMode, imgSlots));
          page.appendChild(buildEvidenceSlotEl(doc, p2, p2 ? effectivePhotoDate(p2, g.dateMode, null, itemDateMap) : "", "slot2", g.fitMode, imgSlots));
          pages.push(page);
        }
      }
    });

    return { pages: pages, imgSlots: imgSlots };
  }

  function buildScPagesWithSlots(monthData, site, opts) {
    var doc = (opts && opts.document) || global.document;
    if (!doc) throw new Error("document is required for buildScPagesDom");
    var parts = opts && Array.isArray(opts.parts) ? opts.parts : ["cover", "gapji", "eulji", "photos", "evidence"];
    var pages = [];
    var imgSlots = [];
    var sigSlots = [];
    if (parts.indexOf("cover") !== -1) {
      pages.push(renderCoverPage(doc, monthData, site));
    }
    if (parts.indexOf("gapji") !== -1) {
      pages.push(renderGapjiPage(doc, monthData, site, sigSlots));
    }
    if (parts.indexOf("eulji") !== -1) {
      var ePages = renderEuljiPages(doc, monthData);
      for (var i = 0; i < ePages.length; i++) pages.push(ePages[i]);
    }
    if (parts.indexOf("photos") !== -1) {
      var pb = buildScPhotoPages(monthData, site, { document: doc });
      for (var j = 0; j < pb.pages.length; j++) pages.push(pb.pages[j]);
      for (var k = 0; k < pb.imgSlots.length; k++) imgSlots.push(pb.imgSlots[k]);
    }
    if (parts.indexOf("evidence") !== -1) {
      var eb = buildScEvidencePages(monthData, site, { document: doc });
      for (var x = 0; x < eb.pages.length; x++) pages.push(eb.pages[x]);
      for (var y = 0; y < eb.imgSlots.length; y++) imgSlots.push(eb.imgSlots[y]);
    }
    return { pages: pages, imgSlots: imgSlots, sigSlots: sigSlots };
  }

  function buildScPagesDom(monthData, site, opts) {
    return buildScPagesWithSlots(monthData, site, opts).pages;
  }

  var PAGE_BASE_CSS = [
    "@page { size: A4 portrait; margin: 0; }",
    "* { box-sizing: border-box; }",
    "html, body { margin: 0; padding: 0; background: #ffffff; color: #000000; }",
    ".sc-a4 {",
    "  width: 595.27pt; height: 841.89pt; position: relative; overflow: hidden;",
    "  background: #ffffff; color: #000000;",
    "  font-family: \"Gulim\", \"굴림\", \"GulimChe\", \"굴림체\", \"Malgun Gothic\", sans-serif;",
    "  page-break-after: always; break-after: page;",
    "}",
    ".sc-a4:last-child { page-break-after: auto; break-after: auto; }",
    ".sc-cover-line { position: absolute; left: 0; right: 0; text-align: center; font-family: \"Malgun Gothic\", \"맑은 고딕\", \"Gulim\", \"굴림\", sans-serif; font-weight: 700; letter-spacing: 0; }",
    ".sc-cover-line1 { top: 152pt; font-size: 28pt; }",
    ".sc-cover-line2 { top: 430pt; font-size: 24pt; }",
    ".sc-cover-line3 { top: 656pt; font-size: 22pt; padding: 0 32pt; }",
    ".sc-gapji-frame { position: absolute; left: 54.5pt; top: 53.2pt; width: 485.5pt; height: 734.5pt; border: 1pt solid #000000; }",
    ".sc-gapji-title { position: absolute; left: -1pt; top: 0.8pt; width: 485.5pt; height: 45.1pt; background: rgb(208,206,206); border: 1pt solid #000000; display: flex; align-items: center; justify-content: center; font-family: \"Malgun Gothic\", \"맑은 고딕\", \"Gulim\", \"굴림\", sans-serif; font-size: 16pt; font-weight: 700; letter-spacing: 0; }",
    ".sc-gapji-info-table { position: absolute; left: 0; top: 45.9pt; width: 485.5pt; border-collapse: collapse; table-layout: fixed; font-size: 9.6pt; }",
    ".sc-gapji-info-table td, .sc-gapji-item-table td { border: 0.5pt solid #000000; padding: 1pt 3.5pt; vertical-align: middle; line-height: 1.15; }",
    ".sc-gapji-item-table { position: absolute; left: 0; top: 265.9pt; width: 485.5pt; border-collapse: collapse; table-layout: fixed; font-size: 9.6pt; }",
    ".sc-g-hdr { background: #f2f2f2; text-align: center; }",
    ".sc-gi-hdr td { background: rgb(208,206,206); text-align: center; }",
    ".sc-gi-budget td { background: #fafafa; white-space: pre; }",
    ".sc-gi-total td { background: #f2f2f2; }",
    ".sc-g-left { text-align: left; }",
    ".sc-g-center { text-align: center; }",
    ".sc-g-right { text-align: right; }",
    ".sc-g-red { color: #d32f2f; }",
    ".sc-bold { font-family: \"Malgun Gothic\", \"맑은 고딕\", \"Gulim\", \"굴림\", sans-serif; font-weight: 700; letter-spacing: -0.01em; }",
    ".sc-pre { white-space: pre-wrap; }",
    ".sc-gapji-law1 { position: absolute; left: 0; right: 0; top: 608pt; text-align: center; font-size: 9.6pt; }",
    ".sc-gapji-law2 { position: absolute; left: 0; right: 0; top: 620.5pt; text-align: center; font-size: 9.6pt; }",
    ".sc-gapji-wdate { position: absolute; left: 0; right: 0; top: 649pt; text-align: center; font-size: 10pt; white-space: pre; }",
    ".sc-gapji-sig1 { position: absolute; left: 0; right: 0; top: 678pt; text-align: center; font-size: 10pt; white-space: pre; }",
    ".sc-gapji-sig2 { position: absolute; left: 0; right: 0; top: 702pt; text-align: center; font-size: 10pt; white-space: pre; }",
    ".sc-sig-anchor { position: relative; display: inline-block; }",
    ".sc-sig-overlay-img { position: absolute; left: 50%; top: 50%; height: 22pt; width: auto; max-width: 75pt; pointer-events: none; }",
    ".sc-eulji-title { position: absolute; left: 0; right: 0; top: 34pt; text-align: center; font-family: \"Malgun Gothic\", \"맑은 고딕\", \"Gulim\", \"굴림\", sans-serif; font-size: 15pt; font-weight: 700; letter-spacing: 0; }",
    ".sc-eulji-table { position: absolute; left: 36.5pt; top: 68pt; width: 522pt; border-collapse: collapse; table-layout: fixed; font-size: 8.5pt; }",
    ".sc-eulji-table th, .sc-eulji-table td { border: 0.5pt solid #000000; padding: 1pt 3pt; vertical-align: middle; line-height: 1.2; }",
    ".sc-eulji-table th { background: #f2f2f2; text-align: center; font-weight: normal; }",
    ".sc-e-left { text-align: left; }",
    ".sc-e-center { text-align: center; }",
    ".sc-e-right { text-align: right; }",
    ".sc-e-cat { word-break: keep-all; overflow-wrap: break-word; }",
    ".sc-e-sub { background: #fafafa; }",
    ".sc-e-tot { background: #eeeeee; }",
    ".sc-pb-title { position: absolute; left: 0; right: 0; top: 58pt; text-align: center; font-family: \"Malgun Gothic\", \"맑은 고딕\", \"Gulim\", \"굴림\", sans-serif; font-size: 20pt; font-weight: 700; }",
    ".sc-pb-title-text { display: inline-block; border-bottom: 0.8pt solid #000000; padding-bottom: 2pt; white-space: pre; }",
    ".sc-pb-proj { position: absolute; left: 64pt; right: 61pt; top: 93pt; font-size: 10.5pt; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }",
    ".sc-pb-proj-row { position: absolute; left: 64pt; width: 470pt; top: 93pt; font-size: 10.5pt; display: flex; justify-content: space-between; align-items: baseline; }",
    ".sc-pb-proj-name { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }",
    ".sc-pb-proj-sub { flex: 0 0 auto; margin-left: 15pt; white-space: nowrap; }",
    ".sc-pb-slot { position: absolute; left: 64pt; width: 470pt; height: 318pt; border: 1.2pt solid #000000; background: #ffffff; }",
    ".sc-pb-slot1 { top: 118pt; }",
    ".sc-pb-slot2 { top: 446pt; }",
    ".sc-ev-slot-one { top: 118pt; height: 646pt; }",
    ".sc-pb-img-box { position: relative; width: 100%; height: 277pt; overflow: hidden; border-bottom: 1pt solid #000000; background: #ffffff; }",
    ".sc-ev-img-box-one { height: 605pt; }",
    ".sc-pb-img { width: 100%; height: 100%; object-fit: cover; display: block; }",
    ".sc-pb-img-fit { object-fit: contain; background: #ffffff; }",
    ".sc-pb-stamp { position: absolute; right: 8pt; bottom: 8pt; background: rgba(0, 0, 0, 0.65); color: #ffffff; border: 1px solid rgba(255, 255, 255, 0.7); padding: 3pt 6pt; font-size: 8.5pt; line-height: 1.3; text-align: left; -webkit-print-color-adjust: exact; print-color-adjust: exact; }",
    ".sc-pb-table { width: 100%; height: 41pt; border-collapse: collapse; table-layout: fixed; font-size: 9.5pt; }",
    ".sc-pb-table th, .sc-pb-table td { border: 0.8pt solid #000000; padding: 0 4pt; text-align: center; vertical-align: middle; height: 20.5pt; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }",
    ".sc-pb-table th { font-family: \"Malgun Gothic\", \"맑은 고딕\", \"Gulim\", \"굴림\", sans-serif; font-weight: 700; }",
    ".sc-pb-table tr:first-child th, .sc-pb-table tr:first-child td { border-top: none; }",
    ".sc-pb-table tr:last-child th, .sc-pb-table tr:last-child td { border-bottom: none; }",
    ".sc-pb-table th:first-child { border-left: none; }",
    ".sc-pb-table td:last-child { border-right: none; }"
  ].join("\n");

  function buildStandalonePdfHtml(pages) {
    var bodyHtml = (pages || []).map(function (p) { return p.outerHTML; }).join("\n");
    return "<!DOCTYPE html>\n<html lang=\"ko\">\n<head>\n<meta charset=\"UTF-8\">\n<title>산업안전보건관리비</title>\n<style>\n"
      + PAGE_BASE_CSS
      + "\n</style>\n</head>\n<body>\n"
      + bodyHtml
      + "\n</body>\n</html>";
  }

  global.scPages = {
    PAGE_W: PAGE_W,
    PAGE_H: PAGE_H,
    MARGIN_X: MARGIN_X,
    EULJI_TABLE_W: EULJI_TABLE_W,
    PAGE_BASE_CSS: PAGE_BASE_CSS,
    formatPdfCurrency: formatPdfCurrency,
    formatPdfPercent: formatPdfPercent,
    formatYmKorean: formatYmKorean,
    formatWrittenDateKorean: formatWrittenDateKorean,
    formatItemDate: formatItemDate,
    singleLineName: singleLineName,
    paginateEuljiRows: paginateEuljiRows,
    parseSigAdj: parseSigAdj,
    formatSigTransform: formatSigTransform,
    formatPhotoDate: formatPhotoDate,
    effectivePhotoDate: effectivePhotoDate,
    formatEvidenceAmount: formatEvidenceAmount,
    groupEvidenceBoards: groupEvidenceBoards,
    buildScPhotoPages: buildScPhotoPages,
    buildScEvidencePages: buildScEvidencePages,
    buildScPagesWithSlots: buildScPagesWithSlots,
    buildScPagesDom: buildScPagesDom,
    buildStandalonePdfHtml: buildStandalonePdfHtml
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = global.scPages;
  }
})(typeof window !== "undefined" ? window : globalThis);
