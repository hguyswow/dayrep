(function (global) {
  "use strict";

  var AI_MODELS_TTL_MS = 24 * 60 * 60 * 1000;
  var AI_MODELS_FAIL_COOLDOWN_MS = 30 * 60 * 1000;
  var CACHE_PREFIX = "dayrep.aiModels.";
  var CAN_FETCH_ENGINES = ["lmstudio", "ollama", "openrouter", "opencode", "gemini"];
  var KEY_REQUIRED_FOR_FETCH = ["openrouter", "opencode", "gemini"];
  var FREE_FILTER_ENGINES = ["openrouter", "opencode"];

  function supportsFreeModelFilter(engine) {
    var eng = String(engine || "").trim().toLowerCase();
    return FREE_FILTER_ENGINES.indexOf(eng) !== -1;
  }

  function filterModelSuggestions(models, engine, freeOnly) {
    var list = Array.isArray(models) ? models : [];
    if (!freeOnly || !supportsFreeModelFilter(engine)) {
      return list;
    }
    return list.filter(function (m) {
      return typeof m === "string" && (m.endsWith(":free") || m.endsWith("-free"));
    });
  }

  function getDefaultStorage() {
    try {
      if (typeof global !== "undefined" && global.localStorage) return global.localStorage;
    } catch (_) {}
    return null;
  }

  function canFetchEngine(engine, maskedSecrets) {
    var eng = String(engine || "").trim().toLowerCase();
    if (CAN_FETCH_ENGINES.indexOf(eng) === -1) return false;
    if (KEY_REQUIRED_FOR_FETCH.indexOf(eng) !== -1) {
      var masked = maskedSecrets && maskedSecrets[eng];
      if (!masked || !String(masked).trim()) return false;
    }
    return true;
  }

  function sanitizeModelsArray(arr) {
    if (!Array.isArray(arr)) return [];
    var seen = {};
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var s = typeof arr[i] === "string" ? arr[i].trim() : "";
      if (s && !seen[s]) {
        seen[s] = true;
        out.push(s);
      }
    }
    return out;
  }

  function getCachedModels(engine, storage, nowMs) {
    var eng = String(engine || "").trim().toLowerCase();
    var st = storage || getDefaultStorage();
    var now = typeof nowMs === "number" ? nowMs : Date.now();
    if (!eng || !st || typeof st.getItem !== "function") {
      return { fresh: false, models: [], at: 0 };
    }
    try {
      var raw = st.getItem(CACHE_PREFIX + eng);
      if (!raw) return { fresh: false, models: [], at: 0 };
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.models)) {
        return { fresh: false, models: [], at: 0 };
      }
      var at = typeof parsed.at === "number" && Number.isFinite(parsed.at) ? parsed.at : 0;
      var models = sanitizeModelsArray(parsed.models);
      var fresh = models.length > 0 && at > 0 && (now - at) < AI_MODELS_TTL_MS && (now >= at);
      return { fresh: fresh, models: models, at: at };
    } catch (_) {
      return { fresh: false, models: [], at: 0 };
    }
  }

  function setCachedModels(engine, models, storage, nowMs) {
    var eng = String(engine || "").trim().toLowerCase();
    var st = storage || getDefaultStorage();
    var now = typeof nowMs === "number" ? nowMs : Date.now();
    if (!eng || !st || typeof st.setItem !== "function") return false;
    try {
      var clean = sanitizeModelsArray(models);
      st.setItem(CACHE_PREFIX + eng, JSON.stringify({ at: now, models: clean }));
      return true;
    } catch (_) {
      return false;
    }
  }

  function isFetchCooldownActive(engine, failAtMap, nowMs) {
    var eng = String(engine || "").trim().toLowerCase();
    var now = typeof nowMs === "number" ? nowMs : Date.now();
    var at = failAtMap && typeof failAtMap[eng] === "number" ? failAtMap[eng] : 0;
    return at > 0 && (now - at) < AI_MODELS_FAIL_COOLDOWN_MS && (now >= at);
  }

  function checkDeprecatedModel(currentModel, models) {
    var cur = String(currentModel || "").trim();
    if (!cur || !Array.isArray(models) || models.length === 0) return false;
    return models.indexOf(cur) === -1;
  }

  function collectTargetEngines(aiSettings, maskedSecrets) {
    var ai = aiSettings || {};
    var seen = {};
    var list = [];
    function add(eng) {
      var e = String(eng || "").trim().toLowerCase();
      if (!e || seen[e]) return;
      if (canFetchEngine(e, maskedSecrets)) {
        seen[e] = true;
        list.push(e);
      }
    }
    add(ai.engine);
    if (ai.featureEngines && typeof ai.featureEngines === "object") {
      Object.keys(ai.featureEngines).forEach(function (k) {
        add(ai.featureEngines[k]);
      });
    }
    return list;
  }

  async function refreshModelsIfStale(engine, opts) {
    var o = opts || {};
    var eng = String(engine || "").trim().toLowerCase();
    var force = Boolean(o.force);
    var now = typeof o.nowMs === "number" ? o.nowMs : Date.now();
    var storage = o.storage || getDefaultStorage();
    var failAtMap = o.failAtMap || {};
    var maskedSecrets = o.maskedSecrets || {};

    if (!canFetchEngine(eng, maskedSecrets)) {
      return { status: "skipped", models: [], called: false };
    }

    var cached = getCachedModels(eng, storage, now);
    if (!force && cached.fresh) {
      return { status: "cached", models: cached.models, called: false };
    }
    if (!force && isFetchCooldownActive(eng, failAtMap, now)) {
      return { status: "cooldown", models: cached.models, called: false };
    }
    if (typeof o.invoke !== "function") {
      return { status: "skipped", models: cached.models, called: false };
    }

    var ep = o.endpointCfg || {};
    try {
      var list = await o.invoke("ai_list_models", {
        engine: eng,
        options: {
          baseUrl: ep.baseUrl || "",
          endpoint: ep.baseUrl || ""
        }
      });
      var clean = sanitizeModelsArray(list);
      setCachedModels(eng, clean, storage, now);
      if (failAtMap && failAtMap[eng]) delete failAtMap[eng];
      return { status: "fetched", models: clean, called: true };
    } catch (err) {
      if (failAtMap) failAtMap[eng] = now;
      return {
        status: "error",
        models: cached.models,
        error: err && err.message ? err.message : String(err),
        called: true
      };
    }
  }

  var api = {
    AI_MODELS_TTL_MS: AI_MODELS_TTL_MS,
    AI_MODELS_FAIL_COOLDOWN_MS: AI_MODELS_FAIL_COOLDOWN_MS,
    CAN_FETCH_ENGINES: CAN_FETCH_ENGINES,
    KEY_REQUIRED_FOR_FETCH: KEY_REQUIRED_FOR_FETCH,
    FREE_FILTER_ENGINES: FREE_FILTER_ENGINES,
    supportsFreeModelFilter: supportsFreeModelFilter,
    filterModelSuggestions: filterModelSuggestions,
    canFetchEngine: canFetchEngine,
    getCachedModels: getCachedModels,
    setCachedModels: setCachedModels,
    isFetchCooldownActive: isFetchCooldownActive,
    checkDeprecatedModel: checkDeprecatedModel,
    collectTargetEngines: collectTargetEngines,
    refreshModelsIfStale: refreshModelsIfStale
  };

  global.DayrepAiModels = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
