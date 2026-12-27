(function (global) {
  "use strict";

  var ROUTES = [
    { method: "GET", re: /^\/api\/sites$/, cmd: "periodic_list_sites", args: function () { return {}; } },
    { method: "POST", re: /^\/api\/sites$/, cmd: "periodic_create_site", args: function (m, body) { return { payload: body || {} }; } },
    { method: "GET", re: /^\/api\/sites\/(\d+)$/, cmd: "periodic_get_site", args: function (m) { return { id: Number(m[1]) }; } },
    { method: "PUT", re: /^\/api\/sites\/(\d+)$/, cmd: "periodic_update_site", args: function (m, body) { return { id: Number(m[1]), payload: body || {} }; } },
    { method: "DELETE", re: /^\/api\/sites\/(\d+)$/, cmd: "periodic_delete_site", args: function (m) { return { id: Number(m[1]) }; } },
    { method: "PUT", re: /^\/api\/sites\/(\d+)\/opening$/, cmd: "periodic_update_opening", args: function (m, body) { return { id: Number(m[1]), payload: body || {} }; } },
    { method: "GET", re: /^\/api\/sites\/(\d+)\/months$/, cmd: "periodic_list_months", args: function (m) { return { siteId: Number(m[1]) }; } },
    { method: "POST", re: /^\/api\/sites\/(\d+)\/months$/, cmd: "periodic_create_month", args: function (m, body) { return { siteId: Number(m[1]), payload: body || {} }; } },
    { method: "GET", re: /^\/api\/months\/(\d+)$/, cmd: "periodic_get_month", args: function (m) { return { id: Number(m[1]) }; } },
    { method: "PUT", re: /^\/api\/months\/(\d+)$/, cmd: "periodic_update_month", args: function (m, body) { return { id: Number(m[1]), payload: body || {} }; } },
    { method: "DELETE", re: /^\/api\/months\/(\d+)$/, cmd: "periodic_delete_month", args: function (m) { return { id: Number(m[1]) }; } },
    { method: "POST", re: /^\/api\/months\/(\d+)\/items$/, cmd: "periodic_create_item", args: function (m, body) { return { monthId: Number(m[1]), payload: body || {} }; } },
    { method: "PUT", re: /^\/api\/months\/(\d+)\/items\/(\d+)$/, cmd: "periodic_update_item", args: function (m, body) { return { monthId: Number(m[1]), itemId: Number(m[2]), payload: body || {} }; } },
    { method: "DELETE", re: /^\/api\/months\/(\d+)\/items\/(\d+)$/, cmd: "periodic_delete_item", args: function (m) { return { monthId: Number(m[1]), itemId: Number(m[2]) }; } },
    { method: "POST", re: /^\/api\/months\/(\d+)\/pull-previous$/, cmd: "periodic_pull_previous", args: function (m, body) { return { monthId: Number(m[1]), payload: body || {} }; } },
    // 사진 API (원본 multipart 대신 JSON/base64 전달: { kind, board_id, file_name, data, last_modified_ms })
    { method: "POST", re: /^\/api\/months\/(\d+)\/photos$/, cmd: "periodic_upload_photo", args: function (m, body) { return { monthId: Number(m[1]), payload: body || {} }; } },
    { method: "PUT", re: /^\/api\/photos\/(\d+)$/, cmd: "periodic_update_photo", args: function (m, body) { return { pid: Number(m[1]), payload: body || {} }; } },
    { method: "DELETE", re: /^\/api\/photos\/(\d+)$/, cmd: "periodic_delete_photo", args: function (m) { return { pid: Number(m[1]) }; } },
    { method: "PUT", re: /^\/api\/photos\/(\d+)\/site-links$/, cmd: "periodic_photo_site_links", args: function (m, body) { return { evId: Number(m[1]), payload: body || {} }; } },
    { method: "PUT", re: /^\/api\/months\/(\d+)\/photos\/order$/, cmd: "periodic_photos_order", args: function (m, body) { return { monthId: Number(m[1]), payload: body || {} }; } },
    { method: "GET", re: /^\/api\/photos\/(\d+)\/image$/, cmd: "periodic_photo_image", args: function (m, _body, query) { return { pid: Number(m[1]), mode: (query && query.mode) ? String(query.mode) : "original" }; } },
    // 서명 API (원본 multipart 대신 JSON/base64 전달: { file_name, data })
    { method: "POST", re: /^\/api\/sites\/(\d+)\/signature\/([^/]+)$/, cmd: "periodic_upload_signature", args: function (m, body) { return { siteId: Number(m[1]), role: m[2], payload: body || {} }; } },
    { method: "DELETE", re: /^\/api\/sites\/(\d+)\/signature\/([^/]+)$/, cmd: "periodic_delete_signature", args: function (m) { return { siteId: Number(m[1]), role: m[2] }; } },
    { method: "PUT", re: /^\/api\/sites\/(\d+)\/signature\/([^/]+)\/adjust$/, cmd: "periodic_adjust_signature", args: function (m, body) { return { siteId: Number(m[1]), role: m[2], payload: body || {} }; } },
    { method: "GET", re: /^\/api\/sites\/(\d+)\/signature\/([^/]+)$/, cmd: "periodic_get_signature", args: function (m) { return { siteId: Number(m[1]), role: m[2] }; } },
    // 증빙보드 API
    { method: "POST", re: /^\/api\/months\/(\d+)\/evidence-boards$/, cmd: "periodic_create_evidence_board", args: function (m, body) { return { monthId: Number(m[1]), payload: body || {} }; } },
    { method: "PUT", re: /^\/api\/evidence-boards\/(\d+)$/, cmd: "periodic_update_evidence_board", args: function (m, body) { return { bid: Number(m[1]), payload: body || {} }; } },
    { method: "DELETE", re: /^\/api\/evidence-boards\/(\d+)$/, cmd: "periodic_delete_evidence_board", args: function (m) { return { bid: Number(m[1]) }; } },
    // 인쇄 전 점검
    { method: "GET", re: /^\/api\/months\/(\d+)\/checklist$/, cmd: "periodic_checklist", args: function (m) { return { monthId: Number(m[1]) }; } }
  ];

  function getInvokeFn() {
    if (global.__TAURI__ && global.__TAURI__.core && typeof global.__TAURI__.core.invoke === "function") {
      return global.__TAURI__.core.invoke;
    }
    if (global.__TAURI__ && typeof global.__TAURI__.invoke === "function") {
      return global.__TAURI__.invoke;
    }
    return null;
  }

  function parseQuery(path) {
    var idx = String(path || "").indexOf("?");
    if (idx === -1) return {};
    var qs = String(path).slice(idx + 1);
    var out = {};
    var pairs = qs.split("&");
    for (var i = 0; i < pairs.length; i++) {
      if (!pairs[i]) continue;
      var eq = pairs[i].indexOf("=");
      var k = eq === -1 ? pairs[i] : pairs[i].slice(0, eq);
      var v = eq === -1 ? "" : pairs[i].slice(eq + 1);
      try { out[decodeURIComponent(k)] = decodeURIComponent(v); } catch (_) { out[k] = v; }
    }
    return out;
  }

  function matchRoute(method, path) {
    var upper = String(method || "GET").toUpperCase();
    var cleanPath = String(path || "").split("?")[0];
    var query = parseQuery(path);
    for (var i = 0; i < ROUTES.length; i++) {
      var r = ROUTES[i];
      if (r.method !== upper) continue;
      var m = r.re.exec(cleanPath);
      if (m) {
        return { cmd: r.cmd, match: m, query: query, buildArgs: r.args };
      }
    }
    return null;
  }

  function parseTauriError(err) {
    var raw = typeof err === "string" ? err : (err && err.message ? String(err.message) : String(err));
    try {
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.status !== undefined) {
        return {
          status: Number(parsed.status) || 500,
          detail: parsed.detail !== undefined ? parsed.detail : raw
        };
      }
    } catch (_) {}
    return { status: 500, detail: raw };
  }

  function makeApiError(status, detail) {
    var msg = typeof detail === "string"
      ? detail
      : (detail && typeof detail === "object" && detail.msg ? String(detail.msg) : JSON.stringify(detail));
    var e = new Error(msg);
    e.status = status;
    e.detail = detail;
    return e;
  }

  async function scApi(method, path, body, invokeOverride) {
    var route = matchRoute(method, path);
    if (!route) {
      throw makeApiError(501, "준비 중");
    }
    var invoke = typeof invokeOverride === "function" ? invokeOverride : getInvokeFn();
    if (!invoke) {
      throw makeApiError(503, "Tauri 런타임이 필요합니다.");
    }
    var args = route.buildArgs(route.match, body, route.query);
    try {
      return await invoke(route.cmd, args);
    } catch (err) {
      var parsed = parseTauriError(err);
      throw makeApiError(parsed.status, parsed.detail);
    }
  }

  scApi.matchRoute = matchRoute;
  scApi.parseTauriError = parseTauriError;
  scApi.ROUTES = ROUTES;

  global.scApi = scApi;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = scApi;
  }
})(typeof window !== "undefined" ? window : globalThis);
