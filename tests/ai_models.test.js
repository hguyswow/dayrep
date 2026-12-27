const assert = require("assert");
const aiModels = require("../src/js/ai_models.js");

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); }
  };
}

(async () => {
  const T0 = 1_700_000_000_000;

  // 1. 캐시 없음 → 자동 호출 1회·캐시 저장
  {
    const storage = makeMemoryStorage();
    let callCount = 0;
    const res = await aiModels.refreshModelsIfStale("gemini", {
      nowMs: T0,
      storage,
      maskedSecrets: { gemini: "AIza***" },
      failAtMap: {},
      invoke: async () => {
        callCount++;
        return ["gemini-2.5-flash", "gemini-2.5-pro"];
      }
    });
    assert.strictEqual(callCount, 1);
    assert.strictEqual(res.status, "fetched");
    assert.deepStrictEqual(res.models, ["gemini-2.5-flash", "gemini-2.5-pro"]);
    const cached = aiModels.getCachedModels("gemini", storage, T0 + 1000);
    assert.strictEqual(cached.fresh, true);
    assert.deepStrictEqual(cached.models, ["gemini-2.5-flash", "gemini-2.5-pro"]);
  }

  // 2. 캐시 신선(TTL 내) → 호출 0회
  {
    const storage = makeMemoryStorage({
      "dayrep.aiModels.gemini": JSON.stringify({ at: T0, models: ["gemini-2.5-flash"] })
    });
    let callCount = 0;
    const res = await aiModels.refreshModelsIfStale("gemini", {
      nowMs: T0 + 60 * 60 * 1000,
      storage,
      maskedSecrets: { gemini: "AIza***" },
      failAtMap: {},
      invoke: async () => { callCount++; return []; }
    });
    assert.strictEqual(callCount, 0);
    assert.strictEqual(res.status, "cached");
    assert.deepStrictEqual(res.models, ["gemini-2.5-flash"]);
  }

  // 3. TTL 경과 → 호출 1회 + 캐시 갱신
  {
    const storage = makeMemoryStorage({
      "dayrep.aiModels.gemini": JSON.stringify({ at: T0, models: ["gemini-2.0-flash"] })
    });
    let callCount = 0;
    const res = await aiModels.refreshModelsIfStale("gemini", {
      nowMs: T0 + aiModels.AI_MODELS_TTL_MS + 1000,
      storage,
      maskedSecrets: { gemini: "AIza***" },
      failAtMap: {},
      invoke: async () => { callCount++; return ["gemini-2.5-flash"]; }
    });
    assert.strictEqual(callCount, 1);
    assert.strictEqual(res.status, "fetched");
    assert.deepStrictEqual(res.models, ["gemini-2.5-flash"]);
  }

  // 4. 현재 모델이 목록에 없을 때 단종 판정 + 손상된 JSON 방어 + 30분 쿨다운
  assert.strictEqual(aiModels.checkDeprecatedModel("gemini-2.0-flash", ["gemini-2.5-flash"]), true);
  assert.strictEqual(aiModels.checkDeprecatedModel("gemini-2.5-flash", ["gemini-2.5-flash"]), false);
  assert.strictEqual(aiModels.checkDeprecatedModel("", ["gemini-2.5-flash"]), false);

  const corruptStorage = makeMemoryStorage({ "dayrep.aiModels.gemini": "{broken json" });
  const parsedCorrupt = aiModels.getCachedModels("gemini", corruptStorage, T0);
  assert.strictEqual(parsedCorrupt.fresh, false);
  assert.deepStrictEqual(parsedCorrupt.models, []);

  {
    const storage = makeMemoryStorage();
    const failMap = {};
    let callCount = 0;
    const failInvoke = async () => { callCount++; throw new Error("network down"); };
    const r1 = await aiModels.refreshModelsIfStale("ollama", {
      nowMs: T0, storage, maskedSecrets: {}, failAtMap: failMap, invoke: failInvoke
    });
    assert.strictEqual(r1.status, "error");
    assert.strictEqual(callCount, 1);
    const r2 = await aiModels.refreshModelsIfStale("ollama", {
      nowMs: T0 + 5 * 60 * 1000, storage, maskedSecrets: {}, failAtMap: failMap, invoke: failInvoke
    });
    assert.strictEqual(r2.status, "cooldown");
    assert.strictEqual(callCount, 1);
  }

  // 5. 키 없는 엔진(gemini) 호출 0회
  {
    const storage = makeMemoryStorage();
    let callCount = 0;
    const res = await aiModels.refreshModelsIfStale("gemini", {
      nowMs: T0,
      storage,
      maskedSecrets: {},
      failAtMap: {},
      invoke: async () => { callCount++; return ["x"]; }
    });
    assert.strictEqual(callCount, 0);
    assert.strictEqual(res.status, "skipped");
  }

  // 6. collectTargetEngines 중복 제거 및 featureEngines 포함
  const targets = aiModels.collectTargetEngines(
    {
      engine: "hermes",
      featureEngines: { edu: "ollama", risk: "gemini", periodic_ai: "gemini", batch: "openrouter" }
    },
    { gemini: "AIza***" }
  );
  assert.deepStrictEqual(targets, ["ollama", "gemini"]);

  // 7. DR-98: 무료만 필터 지원 엔진 제한 (gemini+체크=전체, openrouter+체크=free만)
  assert.strictEqual(aiModels.supportsFreeModelFilter("gemini"), false);
  assert.strictEqual(aiModels.supportsFreeModelFilter("ollama"), false);
  assert.strictEqual(aiModels.supportsFreeModelFilter("lmstudio"), false);
  assert.strictEqual(aiModels.supportsFreeModelFilter("openrouter"), true);
  assert.strictEqual(aiModels.supportsFreeModelFilter("opencode"), true);

  const gemList = ["gemini-2.5-flash", "gemini-2.5-pro"];
  assert.deepStrictEqual(aiModels.filterModelSuggestions(gemList, "gemini", true), gemList);
  const orList = ["openai/gpt-4o", "meta/llama:free", "qwen/qwen-free"];
  assert.deepStrictEqual(aiModels.filterModelSuggestions(orList, "openrouter", true), ["meta/llama:free", "qwen/qwen-free"]);
  assert.deepStrictEqual(aiModels.filterModelSuggestions(orList, "openrouter", false), orList);

  console.log("ai_models.test.js: all tests passed");
})();
